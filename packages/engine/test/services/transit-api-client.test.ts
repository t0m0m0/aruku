import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReplayingTransitApiClient } from '../../src/bench/replaying-transit-api-client';
import { GeoPoint } from '../../src/models/geo-point';
import { CancellationToken, SearchCanceledException } from '../../src/services/cancellation';
import {
  ClientException,
  TimeoutException,
  type HttpClient,
  type HttpResponse,
} from '../../src/services/http-client';
import { RouteException } from '../../src/services/route-service';
import { SearchDeadline } from '../../src/services/search-deadline';
import { TransitApiClient } from '../../src/services/transit-api-client';
import { dateTime, seconds } from '../../src/time';
import { delay } from '../support/delay';
import { expectThrowsA } from '../support/expect';
import { jsonResponse, mockClient } from '../support/mock-client';
import { inTimeZone } from '../support/time-zone';

const transitBase = 'https://transit.example';
const proxyBase = 'https://proxy.example';

const client = (c: HttpClient, o: { transitBase?: string; proxy?: string } = {}) =>
  new TransitApiClient({
    transitClient: c,
    proxyClient: c,
    transitBaseUrl: o.transitBase ?? transitBase,
    proxyBaseUrl: o.proxy ?? proxyBase,
  });

describe('fetchGuidanceAt', () => {
  it('/api/v1/guidance/plan へ from/to/date/time/type/numItineraries を渡す', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ ok: true });
      }),
    );
    const body = await c.fetchGuidanceAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 6, 27, 9, 5),
      { purpose: 'initial' },
    );
    expect(body).toEqual({ ok: true });
    expect(captured.pathname).toEqual('/api/v1/guidance/plan');
    expect(captured.searchParams.get('from')).toEqual('geo:35.1,139.2');
    expect(captured.searchParams.get('to')).toEqual('geo:35.3,139.4');
    expect(captured.searchParams.get('date')).toEqual('20260627');
    expect(captured.searchParams.get('time')).toEqual('09:05');
    expect(captured.searchParams.get('type')).toEqual('departure');
    expect(captured.searchParams.get('numItineraries')).toEqual('5');
    expect(captured.searchParams.get('avoidModes')).toEqual('bus,ferry,air');
  });

  it('allowBus: true では avoidModes からバスを外す (#250)', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ ok: true });
      }),
    );
    await c.fetchGuidanceAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 6, 27, 9, 5),
      { purpose: 'initial', allowBus: true },
    );
    expect(captured.searchParams.get('avoidModes')).toEqual('ferry,air');
  });

  it('同じ問い合わせは1検索の中で1本だけ発行し、2回目以降は同じ応答を返す', async () => {
    let calls = 0;
    const c = client(
      mockClient(() => {
        calls++;
        return jsonResponse({ ok: true });
      }),
    );
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    expect(await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' })).toEqual({ ok: true });
    expect(await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' })).toEqual({ ok: true });
    expect(await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' })).toEqual({ ok: true });

    expect(calls).toEqual(1);
    expect(c.guidanceCalls).toEqual(1);
    expect(c.guidanceCacheHits).toEqual(2);
    expect(c.guidanceDupCalls).toEqual(0);
  });

  it('応答待ちの問い合わせと同じ問い合わせは、発行せずにその応答を待つ', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const c = client(
      mockClient(async () => {
        calls++;
        await gate;
        return jsonResponse({ ok: true });
      }),
    );
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    const first = c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    const second = c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    release();

    expect(await Promise.all([first, second])).toEqual([{ ok: true }, { ok: true }]);
    expect(calls).toEqual(1);
    expect(c.guidanceCacheHits).toEqual(1);
  });

  it('呼び出し側が応答を書き換えても、次の呼び出しには元の応答を返す', async () => {
    const c = client(mockClient(() => jsonResponse({ plans: [1] })));
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    const first = await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    first['plans'] = [];

    expect(await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' })).toEqual({ plans: [1] });
  });

  it('条件が違う問い合わせ（目的地・時刻・バス可否・出発/到着の別）は別々に発行する', async () => {
    let calls = 0;
    const c = client(
      mockClient(() => {
        calls++;
        return jsonResponse({ ok: true });
      }),
    );
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    await c.fetchGuidanceAt(from, new GeoPoint(35.9, 139.9), at, { purpose: 'initial' });
    await c.fetchGuidanceAt(from, to, dateTime(2026, 6, 27, 9, 6), { purpose: 'initial' });
    await c.fetchGuidanceAt(from, to, at, { purpose: 'initial', allowBus: true });
    await c.fetchGuidanceArrivalAt(from, to, at, 0);

    expect(calls).toEqual(5);
    expect(c.guidanceCacheHits).toEqual(0);
  });

  it('失敗した問い合わせは覚えず、次に同じ問い合わせが来たら発行し直す', async () => {
    let calls = 0;
    const c = client(
      mockClient(() => {
        calls++;
        if (calls === 1) throw new TimeoutException('slow');
        return calls === 2 ? jsonResponse({}, 503) : jsonResponse({ ok: true });
      }),
    );
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    await expectThrowsA(
      () => c.fetchGuidanceAt(from, to, at, { purpose: 'boarding' }),
      RouteException,
    );
    await expectThrowsA(
      () => c.fetchGuidanceAt(from, to, at, { purpose: 'boarding' }),
      RouteException,
    );
    expect(await c.fetchGuidanceAt(from, to, at, { purpose: 'boarding' })).toEqual({ ok: true });

    expect(calls).toEqual(3);
    expect(c.guidanceCacheHits).toEqual(0);
    expect(c.guidanceDupCalls).toEqual(2);
  });

  it('200 でも本文が JSON のオブジェクトとして読めない応答は覚えず、次の同じ問い合わせで発行し直す', async () => {
    let calls = 0;
    const c = client(
      mockClient(() => {
        calls++;
        if (calls === 1) return { statusCode: 200, bodyBytes: new TextEncoder().encode('<html>') };
        if (calls === 2) return jsonResponse([1, 2]);
        return jsonResponse({ ok: true });
      }),
    );
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    await expect(c.fetchGuidanceAt(from, to, at, { purpose: 'initial' })).rejects.toThrow(
      SyntaxError,
    );
    await expect(c.fetchGuidanceAt(from, to, at, { purpose: 'initial' })).rejects.toThrow(
      'expected a JSON object',
    );
    expect(await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' })).toEqual({ ok: true });

    expect(calls).toEqual(3);
    expect(c.guidanceCacheHits).toEqual(0);
  });

  it('本文の読めない応答を待っていた同時の問い合わせにも、同じ失敗を返す', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const c = client(
      mockClient(async () => {
        calls++;
        await gate;
        return { statusCode: 200, bodyBytes: new TextEncoder().encode('<html>') };
      }),
    );
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    const first = c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    const second = c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    release();

    await expect(first).rejects.toThrow(SyntaxError);
    await expect(second).rejects.toThrow(SyntaxError);
    expect(calls).toEqual(1);
  });

  it('応答を覚えている問い合わせでも、キャンセル後は SearchCanceledException を投げる', async () => {
    const token = new CancellationToken();
    const c = new TransitApiClient({
      transitClient: mockClient(() => jsonResponse({ ok: true })),
      transitBaseUrl: transitBase,
      cancellation: token,
    });
    const from = new GeoPoint(35.1, 139.2);
    const to = new GeoPoint(35.3, 139.4);
    const at = dateTime(2026, 6, 27, 9, 5);

    await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    token.cancel();

    await expectThrowsA(
      () => c.fetchGuidanceAt(from, to, at, { purpose: 'initial' }),
      SearchCanceledException,
    );
  });

  it('非200は RouteException(HTTP <code>)', async () => {
    const c = client(mockClient(() => jsonResponse({}, 503)));
    const e = await expectThrowsA(
      () =>
        c.fetchGuidanceAt(new GeoPoint(0, 0), new GeoPoint(1, 1), dateTime(2026, 1, 1), {
          purpose: 'boarding',
        }),
      RouteException,
    );
    expect(e.status).toEqual('HTTP 503');
  });

  it('タイムアウトは RouteException(TIMEOUT) へ変換する', async () => {
    const c = client(
      mockClient(() => {
        throw new TimeoutException('slow');
      }),
    );
    const e = await expectThrowsA(
      () =>
        c.fetchGuidanceAt(new GeoPoint(0, 0), new GeoPoint(1, 1), dateTime(2026, 1, 1), {
          purpose: 'initial',
        }),
      RouteException,
    );
    expect(e.status).toEqual('TIMEOUT');
  });
});

describe('通信エラー (#361)', () => {
  const a = new GeoPoint(35.1, 139.2);
  const b = new GeoPoint(35.3, 139.4);
  const at = dateTime(2026, 6, 27, 9, 5);
  const unreachable = () =>
    client(
      mockClient(() => {
        throw new ClientException('Failed to fetch');
      }),
    );

  it('guidance の通信エラーは RouteException(NETWORK) へ変換する', async () => {
    const e = await expectThrowsA(
      () => unreachable().fetchGuidanceAt(a, b, at, { purpose: 'boarding' }),
      RouteException,
    );
    expect(e.status).toEqual('NETWORK');
  });

  it('徒歩経路の通信エラーも RouteException(NETWORK) へ変換する', async () => {
    const e = await expectThrowsA(() => unreachable().fetchWalkRoute(a, b), RouteException);
    expect(e.status).toEqual('NETWORK');
  });

  it('徒歩マトリクスの通信エラーは null（直線推定へフォールバック）', async () => {
    expect(await unreachable().fetchWalkMatrix([a], [b])).toBeNull();
  });
});

describe('初回照会の再試行 (#361)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const a = new GeoPoint(35.1, 139.2);
  const b = new GeoPoint(35.3, 139.4);
  const at = dateTime(2026, 6, 27, 9, 5);
  const longestBackoff = seconds(2);

  const failingTimes = (times: number, fail: () => HttpResponse) => {
    let calls = 0;
    const http = mockClient(() => {
      calls++;
      return calls <= times ? fail() : jsonResponse({ ok: true });
    });
    return { http, calls: () => calls };
  };
  const status = (code: number) => (): HttpResponse => jsonResponse({}, code);
  const unreachable = (): HttpResponse => {
    throw new ClientException('Failed to fetch');
  };
  const timedOut = (): HttpResponse => {
    throw new TimeoutException('slow');
  };

  const settle = async <T>(run: () => Promise<T>): Promise<PromiseSettledResult<T>> => {
    const outcome = Promise.allSettled([run()]);
    await vi.advanceTimersByTimeAsync(longestBackoff);
    return (await outcome)[0];
  };

  it.each([
    ['500', status(500)],
    ['503', status(503)],
    ['429', status(429)],
    ['CORS ヘッダが無く通信エラーに見える 5xx', unreachable],
  ])('%s が1回返っても、発行し直した応答で続ける', async (_, fail) => {
    const { http, calls } = failingTimes(1, fail);
    const c = client(http);
    const result = await settle(() => c.fetchGuidanceAt(a, b, at, { purpose: 'initial' }));
    expect(result).toEqual({ status: 'fulfilled', value: { ok: true } });
    expect(calls()).toEqual(2);
    expect(c.guidanceCallsByPurpose.initial, '発行し直した本数も計測に出る').toEqual(2);
  });

  it('続けて失敗したら、2本で打ち切って最後の失敗を返す', async () => {
    const { http, calls } = failingTimes(Infinity, status(503));
    const result = await settle(() =>
      client(http).fetchGuidanceAt(a, b, at, { purpose: 'initial' }),
    );
    expect(result).toEqual({ status: 'rejected', reason: new RouteException('HTTP 503') });
    expect(calls()).toEqual(2);
  });

  it.each([
    ['4xx', status(400)],
    ['1本の上限まで待ったタイムアウト', timedOut],
    ['200 でも本文が JSON として読めない応答', () => jsonResponse([])],
  ])('%s は発行し直さない', async (_, fail) => {
    const { http, calls } = failingTimes(1, fail);
    const result = await settle(() =>
      client(http).fetchGuidanceAt(a, b, at, { purpose: 'initial' }),
    );
    expect(result.status).toEqual('rejected');
    expect(calls()).toEqual(1);
  });

  it.each(['boarding', 'names', 'boardSearch', 'bus'] as const)(
    '縮退できる照会（%s）は、混んでいる上流へ発行し直さない',
    async (purpose) => {
      const { http, calls } = failingTimes(1, status(503));
      const result = await settle(() => client(http).fetchGuidanceAt(a, b, at, { purpose }));
      expect(result.status).toEqual('rejected');
      expect(calls()).toEqual(1);
    },
  );

  it('到着時刻照会は発行し直さない', async () => {
    const { http, calls } = failingTimes(1, status(503));
    const result = await settle(() => client(http).fetchGuidanceArrivalAt(a, b, at, 60));
    expect(result.status).toEqual('rejected');
    expect(calls()).toEqual(1);
  });

  it('すぐには発行し直さず、1〜2秒の間を空ける', async () => {
    for (const [random, backoff] of [
      [0, 1000],
      [0.5, 1500],
    ]) {
      vi.spyOn(Math, 'random').mockReturnValueOnce(random);
      const { http, calls } = failingTimes(1, status(503));
      const done = client(http).fetchGuidanceAt(a, b, at, { purpose: 'initial' });
      await vi.advanceTimersByTimeAsync(backoff - 1);
      expect(calls()).toEqual(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls()).toEqual(2);
      await done;
    }
  });

  it('間を空けると検索の締切に掛かるなら、待たずに元の失敗を返す', async () => {
    const { http, calls } = failingTimes(1, status(503));
    const c = new TransitApiClient({
      transitClient: http,
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      deadline: new SearchDeadline(seconds(120), { elapsed: () => seconds(119.5) }),
    });
    await expect(c.fetchGuidanceAt(a, b, at, { purpose: 'initial' })).rejects.toEqual(
      new RouteException('HTTP 503'),
    );
    expect(calls()).toEqual(1);
  });

  it('間を空けているあいだのキャンセルは、残りを待たずに発行もしない', async () => {
    const cancellation = new CancellationToken();
    const { http, calls } = failingTimes(1, status(503));
    const c = new TransitApiClient({
      transitClient: http,
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      cancellation,
    });
    const outcome = Promise.allSettled([c.fetchGuidanceAt(a, b, at, { purpose: 'initial' })]);
    await vi.advanceTimersByTimeAsync(100);
    cancellation.cancel();
    const [result] = await outcome;
    expect(result).toEqual({ status: 'rejected', reason: new SearchCanceledException() });
    expect(calls()).toEqual(1);
    expect(vi.getTimerCount()).toEqual(0);
  });
});

describe('fetchGuidanceArrivalAt (#376)', () => {
  it('/api/v1/guidance/plan へ type=arrival・departureAt のサービス日基準の time を渡す', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ ok: true });
      }),
    );
    const body = await c.fetchGuidanceArrivalAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 6, 27, 9, 5),
      95,
    );
    expect(body).toEqual({ ok: true });
    expect(captured.pathname).toEqual('/api/v1/guidance/plan');
    expect(captured.searchParams.get('from')).toEqual('geo:35.1,139.2');
    expect(captured.searchParams.get('to')).toEqual('geo:35.3,139.4');
    expect(captured.searchParams.get('date')).toEqual('20260627');
    expect(captured.searchParams.get('time')).toEqual('10:40');
    expect(captured.searchParams.get('type')).toEqual('arrival');
    expect(captured.searchParams.get('numItineraries')).toEqual('5');
    expect(captured.searchParams.get('avoidModes')).toEqual('bus,ferry,air');
  });

  it('日をまたぐ予算は date=出発サービス日・time=24時超で表す', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ ok: true });
      }),
    );
    await c.fetchGuidanceArrivalAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 8, 26, 23, 30),
      90,
    );
    expect(captured.searchParams.get('date')).toEqual('20260826');
    expect(captured.searchParams.get('time')).toEqual('25:00');
  });

  it('年境界をまたぐ予算も date=出発サービス日・time=24時超で表す', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ ok: true });
      }),
    );
    await c.fetchGuidanceArrivalAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 12, 31, 23, 30),
      90,
    );
    expect(captured.searchParams.get('date')).toEqual('20261231');
    expect(captured.searchParams.get('time')).toEqual('25:00');
  });

  it('複数日にまたがる予算は time=48時超で表す', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ ok: true });
      }),
    );
    await c.fetchGuidanceArrivalAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 8, 26, 9, 0),
      2430,
    );
    expect(captured.searchParams.get('date')).toEqual('20260826');
    expect(captured.searchParams.get('time')).toEqual('49:30');
  });

  it('allowBus: true では avoidModes からバスを外す', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ ok: true });
      }),
    );
    await c.fetchGuidanceArrivalAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 6, 27, 9, 5),
      95,
      { allowBus: true },
    );
    expect(captured.searchParams.get('avoidModes')).toEqual('ferry,air');
  });

  it('非200は RouteException(HTTP <code>)', async () => {
    const c = client(mockClient(() => jsonResponse({}, 503)));
    const e = await expectThrowsA(
      () =>
        c.fetchGuidanceArrivalAt(
          new GeoPoint(0, 0),
          new GeoPoint(1, 1),
          dateTime(2026, 6, 27, 9, 0),
          60,
        ),
      RouteException,
    );
    expect(e.status).toEqual('HTTP 503');
  });

  it('guidanceCalls を増やす（既存 fetchGuidanceAt と同じカウンタを共有）', async () => {
    const c = client(mockClient(() => jsonResponse({ ok: true })));
    await c.fetchGuidanceArrivalAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 6, 27, 9, 5),
      95,
    );
    expect(c.guidanceCalls).toEqual(1);
  });
});

describe('guidance の用途別本数 (#546)', () => {
  const from = new GeoPoint(35.1, 139.2);
  const to = new GeoPoint(35.3, 139.4);
  const at = dateTime(2026, 6, 27, 9, 5);

  it('出発時刻の照会は渡した用途で、到着時刻の照会は到着時刻照会として数える', async () => {
    const c = client(mockClient(() => jsonResponse({ ok: true })));
    await c.fetchGuidanceAt(from, to, at, { purpose: 'initial' });
    await c.fetchGuidanceArrivalAt(from, to, at, 95);

    expect(c.guidanceCallsByPurpose).toEqual({
      initial: 1,
      arrival: 1,
      boarding: 0,
      names: 0,
      boardSearch: 0,
      bus: 0,
    });
  });

  it('指定した用途ごとに数え、合計は guidanceCalls と一致する', async () => {
    const c = client(mockClient(() => jsonResponse({ ok: true })));
    await c.fetchGuidanceAt(from, to, at, { purpose: 'boarding' });
    await c.fetchGuidanceAt(from, to, dateTime(2026, 6, 27, 9, 6), { purpose: 'boarding' });
    await c.fetchGuidanceAt(from, new GeoPoint(35.5, 139.5), at, { purpose: 'names' });
    await c.fetchGuidanceAt(new GeoPoint(35.2, 139.3), to, at, { purpose: 'boardSearch' });
    await c.fetchGuidanceAt(from, to, at, { purpose: 'bus', allowBus: true });

    const by = c.guidanceCallsByPurpose;
    expect(by).toEqual({
      initial: 0,
      arrival: 0,
      boarding: 2,
      names: 1,
      boardSearch: 1,
      bus: 1,
    });
    expect(Object.values(by).reduce((a, b) => a + b, 0)).toEqual(c.guidanceCalls);
  });

  it('キャッシュで済んだ呼び出しは、どの用途でも数えない', async () => {
    const c = client(mockClient(() => jsonResponse({ ok: true })));
    await c.fetchGuidanceAt(from, to, at, { purpose: 'boarding' });
    await c.fetchGuidanceAt(from, to, at, { purpose: 'names' });

    expect(c.guidanceCallsByPurpose.boarding).toEqual(1);
    expect(c.guidanceCallsByPurpose.names).toEqual(0);
    expect(c.guidanceCacheHits).toEqual(1);
  });

  it('失敗して発行し直した呼び出しは、発行した本数だけ数える', async () => {
    let calls = 0;
    const c = client(
      mockClient(() => {
        calls++;
        return calls === 1 ? jsonResponse({}, 503) : jsonResponse({ ok: true });
      }),
    );
    await expectThrowsA(
      () => c.fetchGuidanceAt(from, to, at, { purpose: 'names' }),
      RouteException,
    );
    await c.fetchGuidanceAt(from, to, at, { purpose: 'names' });

    expect(c.guidanceCallsByPurpose.names).toEqual(2);
    expect(c.guidanceCalls).toEqual(2);
  });
});

describe('fetchWalkMatrix', () => {
  it('googleWalkMatrixProxy から配列を返す', async () => {
    const c = client(
      mockClient((url) => {
        expect(url.pathname).toEqual('/googleWalkMatrixProxy');
        expect(url.searchParams.get('origins')).toEqual('35.0,139.0');
        expect(url.searchParams.get('destinations')).toEqual('35.1,139.1;35.2,139.2');
        return jsonResponse([{ originIndex: 0, destinationIndex: 0, duration: '600s' }]);
      }),
    );
    const rows = await c.fetchWalkMatrix(
      [new GeoPoint(35.0, 139.0)],
      [new GeoPoint(35.1, 139.1), new GeoPoint(35.2, 139.2)],
    );
    expect(rows).not.toBeNull();
    expect(rows!.length).toEqual(1);
  });

  it('非200は null（直線推定へフォールバック）', async () => {
    const c = client(mockClient(() => jsonResponse([], 500)));
    const rows = await c.fetchWalkMatrix([new GeoPoint(0, 0)], [new GeoPoint(1, 1)]);
    expect(rows).toBeNull();
  });

  it('配列でないレスポンスも null', async () => {
    const c = client(mockClient(() => jsonResponse({ not: 'array' })));
    const rows = await c.fetchWalkMatrix([new GeoPoint(0, 0)], [new GeoPoint(1, 1)]);
    expect(rows).toBeNull();
  });

  it('タイムアウトも null（直線推定へフォールバック）', async () => {
    const c = client(
      mockClient(() => {
        throw new TimeoutException('slow');
      }),
    );
    const rows = await c.fetchWalkMatrix([new GeoPoint(0, 0)], [new GeoPoint(1, 1)]);
    expect(rows).toBeNull();
  });
});

describe('fetchWalkRoute', () => {
  it('googleWalkProxy へ start/goal を渡し生ボディを返す', async () => {
    const c = client(
      mockClient((url) => {
        expect(url.pathname).toEqual('/googleWalkProxy');
        expect(url.searchParams.get('start')).toEqual('35.0,139.0');
        expect(url.searchParams.get('goal')).toEqual('35.5,139.5');
        return jsonResponse({ routes: [{ duration: '300s' }] });
      }),
    );
    const body = await c.fetchWalkRoute(new GeoPoint(35.0, 139.0), new GeoPoint(35.5, 139.5));
    expect((body['routes'] as unknown[]).length).toEqual(1);
  });

  it('非200は RouteException', async () => {
    const c = client(mockClient(() => jsonResponse({}, 404)));
    await expectThrowsA(
      () => c.fetchWalkRoute(new GeoPoint(0, 0), new GeoPoint(1, 1)),
      RouteException,
    );
  });
});

describe('fetchExactWalkMax (#460)', () => {
  it('exactWalkMax へ origin/goal/departAt（JST の時差つき ISO 8601）/budgetMin を渡し生ボディを返す', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ candidates: [] });
      }),
    );
    const departureAt = dateTime(2026, 6, 27, 9, 5);
    const body = await c.fetchExactWalkMax(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      departureAt,
      90,
    );
    expect(body).toEqual({ candidates: [] });
    expect(captured.origin).toEqual(proxyBase);
    expect(captured.pathname).toEqual('/exactWalkMax');
    expect(captured.searchParams.get('origin')).toEqual('35.1,139.2');
    expect(captured.searchParams.get('goal')).toEqual('35.3,139.4');
    expect(captured.searchParams.get('departAt')).toEqual('2026-06-27T09:05:00+09:00');
    expect(captured.searchParams.get('budgetMin')).toEqual('90');
    expect(captured.searchParams.has('transfers')).toBe(false);
  });

  it('JST 以外の端末でも、選んだ壁時計を JST の時刻として送る（§4 #121）', async () => {
    const departAt = await inTimeZone('UTC', async () => {
      let captured!: URL;
      const c = client(
        mockClient((url) => {
          captured = url;
          return jsonResponse({ candidates: [] });
        }),
      );
      await c.fetchExactWalkMax(
        new GeoPoint(35.1, 139.2),
        new GeoPoint(35.3, 139.4),
        dateTime(2026, 6, 27, 9, 5),
        90,
      );
      return captured.searchParams.get('departAt');
    });
    expect(departAt).toEqual('2026-06-27T09:05:00+09:00');
  });

  it('非200は RouteException(HTTP <code>)', async () => {
    const c = client(mockClient(() => jsonResponse({}, 503)));
    const error = await expectThrowsA(
      () =>
        c.fetchExactWalkMax(
          new GeoPoint(0, 0),
          new GeoPoint(1, 1),
          dateTime(2026, 6, 27, 9, 0),
          60,
        ),
      RouteException,
    );
    expect(error.status).toEqual('HTTP 503');
  });

  it('exactCalls に実際に発行した本数を数える', async () => {
    const c = client(mockClient(() => jsonResponse({}, 502)));
    expect(c.exactCalls).toEqual(0);
    await c
      .fetchExactWalkMax(new GeoPoint(0, 0), new GeoPoint(1, 1), dateTime(2026, 6, 27, 9, 0), 60)
      .catch(() => {});
    expect(c.exactCalls).toEqual(1);
  });

  it('キャンセル済みなら HTTP を発行せず SearchCanceledException を投げる', async () => {
    let calls = 0;
    const cancellation = new CancellationToken();
    cancellation.cancel();
    const c = new TransitApiClient({
      proxyClient: mockClient(() => {
        calls++;
        return jsonResponse({});
      }),
      proxyBaseUrl: proxyBase,
      cancellation,
    });
    await expectThrowsA(
      () =>
        c.fetchExactWalkMax(
          new GeoPoint(0, 0),
          new GeoPoint(1, 1),
          dateTime(2026, 6, 27, 9, 0),
          60,
        ),
      SearchCanceledException,
    );
    expect(calls).toEqual(0);
  });
});

describe('上流 HTTP 往復本数の計測 (#309)', () => {
  it('初期値はすべて 0', () => {
    const c = client(mockClient(() => jsonResponse({})));
    expect(c.guidanceCalls).toEqual(0);
    expect(c.walkCalls).toEqual(0);
    expect(c.matrixCalls).toEqual(0);
  });

  it('種別ごとに本数を数える', async () => {
    const c = client(
      mockClient((url) => {
        if (url.pathname === '/googleWalkMatrixProxy') {
          return jsonResponse([{ originIndex: 0, destinationIndex: 0, duration: '60s' }]);
        }
        if (url.pathname === '/googleWalkProxy') {
          return jsonResponse({ routes: [{ duration: '300s' }] });
        }
        return jsonResponse({ ok: true });
      }),
    );
    await c.fetchGuidanceAt(
      new GeoPoint(35.0, 139.0),
      new GeoPoint(35.5, 139.5),
      dateTime(2026, 6, 27, 9, 0),
      { purpose: 'initial' },
    );
    await c.fetchGuidanceAt(
      new GeoPoint(35.0, 139.0),
      new GeoPoint(35.6, 139.6),
      dateTime(2026, 6, 27, 9, 5),
      { purpose: 'initial' },
    );
    await c.fetchWalkRoute(new GeoPoint(35.0, 139.0), new GeoPoint(35.5, 139.5));
    await c.fetchWalkMatrix([new GeoPoint(35.0, 139.0)], [new GeoPoint(35.1, 139.1)]);

    expect(c.guidanceCalls).toEqual(2);
    expect(c.walkCalls).toEqual(1);
    expect(c.matrixCalls).toEqual(1);
  });

  it('マトリクスが非200で null 縮退しても往復本数は数える', async () => {
    const c = client(mockClient(() => jsonResponse([], 500)));
    const rows = await c.fetchWalkMatrix([new GeoPoint(0, 0)], [new GeoPoint(1, 1)]);
    expect(rows).toBeNull();
    expect(c.matrixCalls).toEqual(1);
  });

  it('マトリクスの発行要素数（origins × destinations）を合計する (#485)', async () => {
    const c = client(mockClient(() => jsonResponse([])));
    const p = (i: number): GeoPoint => new GeoPoint(35.0, 139.0 + i / 100);
    await c.fetchWalkMatrix([p(0)], [p(1), p(2), p(3)]);
    await c.fetchWalkMatrix([p(4), p(5)], [p(6)]);
    expect(c.matrixElements).toEqual(3 + 2);
  });
});

describe('baseUrl 正規化', () => {
  it('transitBaseUrl 末尾スラッシュを除去し二重スラッシュを防ぐ', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({});
      }),
      { transitBase: 'https://transit.example///' },
    );
    expect(c.hasTransitApi).toBe(true);
    await c.fetchGuidanceAt(
      new GeoPoint(35.1, 139.2),
      new GeoPoint(35.3, 139.4),
      dateTime(2026, 6, 27, 9, 5),
      { purpose: 'initial' },
    );
    expect(captured.origin).toEqual('https://transit.example');
    expect(captured.pathname).toEqual('/api/v1/guidance/plan');
  });

  it('空の transitBaseUrl は hasTransitApi=false', () => {
    const c = client(
      mockClient(() => jsonResponse({})),
      { transitBase: '' },
    );
    expect(c.hasTransitApi).toBe(false);
  });

  it('proxyBaseUrl 末尾スラッシュを除去し二重スラッシュを防ぐ', async () => {
    let captured!: URL;
    const c = client(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ routes: [] });
      }),
      { proxy: 'https://proxy.example///' },
    );
    await c.fetchWalkRoute(new GeoPoint(35.0, 139.0), new GeoPoint(35.5, 139.5));
    expect(captured.pathname).toEqual('/googleWalkProxy');
  });
});

describe('キャンセル (#259)', () => {
  it('キャンセル済みなら fetchGuidanceAt は HTTP を発行せず投げる', async () => {
    let calls = 0;
    const cancellation = new CancellationToken();
    cancellation.cancel();
    const c = new TransitApiClient({
      transitClient: mockClient(() => {
        calls++;
        return jsonResponse({ ok: true });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      cancellation,
    });

    await expectThrowsA(
      () =>
        c.fetchGuidanceAt(
          new GeoPoint(35.0, 139.0),
          new GeoPoint(35.5, 139.5),
          dateTime(2026, 6, 27, 9, 5),
          { purpose: 'initial' },
        ),
      SearchCanceledException,
    );
    expect(calls).toEqual(0);
  });

  it('キャンセル済みなら fetchWalkRoute は HTTP を発行せず投げる', async () => {
    let calls = 0;
    const cancellation = new CancellationToken();
    cancellation.cancel();
    const c = new TransitApiClient({
      proxyClient: mockClient(() => {
        calls++;
        return jsonResponse({ routes: [] });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      cancellation,
    });

    await expectThrowsA(
      () => c.fetchWalkRoute(new GeoPoint(35.0, 139.0), new GeoPoint(35.5, 139.5)),
      SearchCanceledException,
    );
    expect(calls).toEqual(0);
  });

  it('fetchWalkMatrix はキャンセルを null へ握り潰さない', async () => {
    let calls = 0;
    const cancellation = new CancellationToken();
    cancellation.cancel();
    const c = new TransitApiClient({
      proxyClient: mockClient(() => {
        calls++;
        return jsonResponse([]);
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      cancellation,
    });

    await expectThrowsA(
      () => c.fetchWalkMatrix([new GeoPoint(35.0, 139.0)], [new GeoPoint(35.5, 139.5)]),
      SearchCanceledException,
    );
    expect(calls).toEqual(0);
  });

  it('探索の途中でキャンセルすると以降の HTTP を発行しない', async () => {
    const cancellation = new CancellationToken();
    let calls = 0;
    const c = new TransitApiClient({
      transitClient: mockClient(() => {
        calls++;
        return jsonResponse({ ok: true });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      cancellation,
    });

    const fetch = () =>
      c.fetchGuidanceAt(
        new GeoPoint(35.0, 139.0),
        new GeoPoint(35.5, 139.5),
        dateTime(2026, 6, 27, 9, 5),
        { purpose: 'initial' },
      );

    await fetch();
    expect(calls).toEqual(1);

    cancellation.cancel();
    await expectThrowsA(() => fetch(), SearchCanceledException);
    expect(calls).toEqual(1);
  });

  it('発行後にキャンセルで閉じられた in-flight の client エラーはキャンセルへ昇格', async () => {
    const cancellation = new CancellationToken();
    const c = new TransitApiClient({
      transitClient: mockClient(() => {
        cancellation.cancel();
        throw new ClientException('Client is already closed');
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      cancellation,
    });

    await expectThrowsA(
      () =>
        c.fetchGuidanceAt(
          new GeoPoint(35.0, 139.0),
          new GeoPoint(35.5, 139.5),
          dateTime(2026, 6, 27, 9, 5),
          { purpose: 'initial' },
        ),
      SearchCanceledException,
    );
  });

  it('close は transit / proxy 双方のクライアントを閉じる', () => {
    const transit = new CountingClient();
    const proxy = new CountingClient();
    new TransitApiClient({
      transitClient: transit,
      proxyClient: proxy,
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
    }).close();

    expect(transit.closed).toEqual(1);
    expect(proxy.closed).toEqual(1);
  });
});

describe('照会を待つ時間の上限 (#503)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const a = new GeoPoint(35.0, 139.0);
  const b = new GeoPoint(35.5, 139.5);
  const at = dateTime(2026, 6, 27, 9, 5);

  const answeringAfter = (wait: number) => {
    let calls = 0;
    const client = new TransitApiClient({
      transitClient: mockClient(async () => {
        calls++;
        await delay(wait);
        return jsonResponse({ ok: true });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
    });
    return { client, calls: () => calls };
  };

  it('patience を過ぎても返らない照会は TIMEOUT になる', async () => {
    const { client } = answeringAfter(seconds(30));
    const outcome = Promise.allSettled([
      client.fetchGuidanceAt(a, b, at, { purpose: 'boarding', patience: seconds(15) }),
    ]);
    await vi.advanceTimersByTimeAsync(seconds(15));

    expect(await outcome).toEqual([{ status: 'rejected', reason: new RouteException('TIMEOUT') }]);
  });

  it('待つのをやめた照会も、あとから同じ照会をした側は発行し直さずに受け取る', async () => {
    const { client, calls } = answeringAfter(seconds(30));
    const impatient = Promise.allSettled([
      client.fetchGuidanceAt(a, b, at, { purpose: 'boarding', patience: seconds(15) }),
    ]);
    await vi.advanceTimersByTimeAsync(seconds(15));
    await impatient;

    const patient = client.fetchGuidanceAt(a, b, at, { purpose: 'boarding' });
    await vi.advanceTimersByTimeAsync(seconds(15));

    expect(await patient).toEqual({ ok: true });
    expect(calls()).toBe(1);
  });
});

describe('締切による残予算クランプ (#300)', () => {
  it('上流が残予算より遅ければ残予算で TIMEOUT になる', async () => {
    const c = new TransitApiClient({
      transitClient: mockClient(async () => {
        await delay(200);
        return jsonResponse({ ok: true });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      deadline: new SearchDeadline(seconds(120), {
        elapsed: () => seconds(120) - remaining,
      }),
    });

    const e = await expectThrowsA(
      () =>
        c.fetchGuidanceAt(
          new GeoPoint(35.0, 139.0),
          new GeoPoint(35.5, 139.5),
          dateTime(2026, 6, 27, 9, 5),
          { purpose: 'initial' },
        ),
      RouteException,
    );
    expect(e.status).toEqual('TIMEOUT');
  });

  it('残予算が上流の応答より長ければ透過する', async () => {
    const c = new TransitApiClient({
      transitClient: mockClient(() => jsonResponse({ ok: true })),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      deadline: new SearchDeadline(seconds(120), {
        elapsed: () => seconds(30),
      }),
    });

    expect(
      await c.fetchGuidanceAt(
        new GeoPoint(35.0, 139.0),
        new GeoPoint(35.5, 139.5),
        dateTime(2026, 6, 27, 9, 5),
        { purpose: 'initial' },
      ),
    ).toEqual({ ok: true });
  });

  it('期限切れ後は HTTP を発行せず即 TIMEOUT にする', async () => {
    let calls = 0;
    const c = new TransitApiClient({
      transitClient: mockClient(() => {
        calls++;
        return jsonResponse({ ok: true });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      deadline: new SearchDeadline(seconds(120), {
        elapsed: () => seconds(500),
      }),
    });

    const e = await expectThrowsA(
      () =>
        c.fetchGuidanceAt(
          new GeoPoint(35.0, 139.0),
          new GeoPoint(35.5, 139.5),
          dateTime(2026, 6, 27, 9, 5),
          { purpose: 'initial' },
        ),
      RouteException,
    );
    expect(e.status).toEqual('TIMEOUT');
    expect(calls).toEqual(0);
  });

  it('締切を渡さなければ残予算でクランプしない', async () => {
    const c = new TransitApiClient({
      transitClient: mockClient(async () => {
        await delay(50);
        return jsonResponse({ ok: true });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
    });

    expect(
      await c.fetchGuidanceAt(
        new GeoPoint(35.0, 139.0),
        new GeoPoint(35.5, 139.5),
        dateTime(2026, 6, 27, 9, 5),
        { purpose: 'initial' },
      ),
    ).toEqual({ ok: true });
  });

  it('徒歩プロキシには締切を適用しない（実測は検証であって改善ではない）', async () => {
    let calls = 0;
    const c = new TransitApiClient({
      proxyClient: mockClient(async () => {
        calls++;
        await delay(50);
        return jsonResponse({ routes: [] });
      }),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      deadline: new SearchDeadline(seconds(120), {
        elapsed: () => seconds(500),
      }),
    });

    expect(await c.fetchWalkRoute(new GeoPoint(35.0, 139.0), new GeoPoint(35.5, 139.5))).toEqual({
      routes: [],
    });
    expect(calls).toEqual(1);
  });

  it('徒歩マトリクスにも締切を適用しない', async () => {
    const c = new TransitApiClient({
      proxyClient: mockClient(() => jsonResponse([])),
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      deadline: new SearchDeadline(seconds(120), {
        elapsed: () => seconds(500),
      }),
    });

    expect(
      await c.fetchWalkMatrix([new GeoPoint(35.0, 139.0)], [new GeoPoint(35.5, 139.5)]),
    ).not.toBeNull();
  });
});

const remaining = 20;

class CountingClient implements HttpClient {
  closed = 0;

  get(url: URL): Promise<HttpResponse> {
    throw new Error(`UnimplementedError: ${url.href}`);
  }

  close(): void {
    this.closed++;
  }
}

describe('記録と再生 ReplayingTransitApiClient (#462)', () => {
  const a = new GeoPoint(35.1, 139.2);
  const b = new GeoPoint(35.3, 139.4);
  const replaying = (c: HttpClient, cancellation?: CancellationToken) =>
    new ReplayingTransitApiClient({
      transitClient: c,
      proxyClient: c,
      transitBaseUrl: transitBase,
      proxyBaseUrl: proxyBase,
      cancellation,
    });

  it('再生中は記録済みの要求を投げず、記録した失敗をそのまま返す', async () => {
    let calls = 0;
    const c = replaying(
      mockClient(() => (calls++ === 0 ? jsonResponse({}, 429) : jsonResponse({ routes: [] }))),
    );
    await expectThrowsA(() => c.fetchWalkRoute(a, b), RouteException);
    c.startReplay();
    await expectThrowsA(() => c.fetchWalkRoute(a, b), RouteException);
    expect(calls).toEqual(1);
    expect(c.walkCalls).toEqual(1);
  });

  it('記録の無い要求は再生中でも上流へ投げる', async () => {
    let calls = 0;
    const c = replaying(
      mockClient(() => {
        calls++;
        return jsonResponse({ routes: [] });
      }),
    );
    c.startReplay();
    await c.fetchWalkRoute(a, b);
    expect(calls).toEqual(1);
  });

  it('再生を始める前は、同じ要求も毎回投げる（A の挙動は変えない）', async () => {
    let calls = 0;
    const c = replaying(
      mockClient(() => {
        calls++;
        return jsonResponse({ routes: [] });
      }),
    );
    await c.fetchWalkRoute(a, b);
    await c.fetchWalkRoute(a, b);
    expect(calls).toEqual(2);
  });

  it('キャンセルは記録しない', async () => {
    let calls = 0;
    const c = replaying(
      mockClient(() => {
        if (calls++ === 0) throw new SearchCanceledException();
        return jsonResponse({ routes: [] });
      }),
    );
    await expectThrowsA(() => c.fetchWalkRoute(a, b), SearchCanceledException);
    c.startReplay();
    await c.fetchWalkRoute(a, b);
    expect(calls).toEqual(2);
  });

  it('厳密走査には乗換つきの候補も求める（#484）', async () => {
    let captured!: URL;
    const c = replaying(
      mockClient((url) => {
        captured = url;
        return jsonResponse({ candidates: [] });
      }),
    );
    await c.fetchExactWalkMax(a, b, dateTime(2026, 6, 27, 9, 5), 90);
    expect(captured.searchParams.get('transfers')).toEqual('1');
    expect(captured.searchParams.get('budgetMin')).toEqual('90');
  });
});
