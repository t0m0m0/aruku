import { describe, expect, it, vi } from 'vitest';

import { GeoPoint } from '@aruku/engine/models/geo-point';
import {
  ClientException,
  TimeoutException,
  type HttpResponse,
} from '@aruku/engine/services/http-client';

import type { AbortableHttpClient, RequestOptions } from '../../src/http/http';

import { GooglePlacesService, PlacesException } from '../../src/places/places-service';

const base = 'https://proxy.example';

function stubClient(
  respond: (url: URL) => HttpResponse | Promise<HttpResponse>,
): AbortableHttpClient & { calls: URL[]; signals: (AbortSignal | undefined)[] } {
  const calls: URL[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  return {
    calls,
    signals,
    async get(url: URL, options?: RequestOptions) {
      calls.push(url);
      signals.push(options?.signal);
      return respond(url);
    },
    close() {},
  };
}

function json(body: unknown, statusCode = 200): HttpResponse {
  return {
    statusCode,
    bodyBytes: new TextEncoder().encode(JSON.stringify(body)),
  };
}

function okPlaces(places: unknown[]): HttpResponse {
  return json({ places });
}

function service(respond: (url: URL) => HttpResponse | Promise<HttpResponse>, proxyBaseUrl = base) {
  const client = stubClient(respond);
  return { client, places: new GooglePlacesService({ client, proxyBaseUrl }) };
}

describe('autocomplete のリクエスト', () => {
  it('placesProxy を autocomplete として叩く', async () => {
    const { client, places } = service(() => okPlaces([]));

    await places.autocomplete('渋谷');

    const url = client.calls[0];
    expect(url.pathname).toBe('/placesProxy');
    expect(url.searchParams.get('action')).toBe('autocomplete');
    expect(url.searchParams.get('input')).toBe('渋谷');
  });

  it('日本語・日本国内に絞る', async () => {
    const { client, places } = service(() => okPlaces([]));

    await places.autocomplete('渋谷');

    const url = client.calls[0];
    expect(url.searchParams.get('language')).toBe('ja');
    expect(url.searchParams.get('components')).toBe('country:jp');
  });

  it('現在地が分かるときだけ位置バイアスを渡す', async () => {
    const { client, places } = service(() => okPlaces([]));

    await places.autocomplete('渋谷', new GeoPoint(35.6, 139.7));
    await places.autocomplete('渋谷');

    const withBias = client.calls[0];
    expect(withBias.searchParams.get('lat')).toBe('35.6');
    expect(withBias.searchParams.get('lon')).toBe('139.7');

    const without = client.calls[1];
    expect(without.searchParams.has('lat')).toBe(false);
    expect(without.searchParams.has('lon')).toBe(false);
  });

  it('ベース URL の末尾スラッシュを重ねない', async () => {
    const { client, places } = service(() => okPlaces([]), `${base}///`);

    await places.autocomplete('渋谷');

    expect(client.calls[0].pathname).toBe('/placesProxy');
  });
});

describe('autocomplete の中止 (#488)', () => {
  it('渡した signal を client へ渡す', async () => {
    const { client, places } = service(() => okPlaces([]));
    const aborter = new AbortController();

    await places.autocomplete('渋谷', null, aborter.signal);

    expect(client.signals).toEqual([aborter.signal]);
  });

  it('中止で倒れた要求は例外のまま伝える（候補なしへ畳まない）', async () => {
    const { places } = service(() => {
      throw new ClientException('Request was aborted');
    });

    await expect(places.autocomplete('渋谷', null, new AbortController().signal)).rejects.toThrow(
      ClientException,
    );
  });

  it('fetchLatLng には要求単位の中止を渡さない', async () => {
    const { client, places } = service(() => json({ location: null }));

    await places.fetchLatLng('p1');

    expect(client.signals).toEqual([undefined]);
  });
});

describe('autocomplete の応答', () => {
  it('候補の ID・名称・住所を取り込む', async () => {
    const { places } = service(() =>
      okPlaces([{ placeId: 'p1', name: 'ハチ公前', address: '日本、東京都渋谷区' }]),
    );

    await expect(places.autocomplete('ハチ')).resolves.toEqual([
      { placeId: 'p1', name: 'ハチ公前', address: '日本、東京都渋谷区', distanceMeters: null },
    ]);
  });

  it('住所の無い候補は、名称を繰り返さず空のまま渡す', async () => {
    const { places } = service(() => okPlaces([{ placeId: 'p1', name: '渋谷駅', address: '' }]));

    const [p] = await places.autocomplete('渋谷');

    expect(p.address).toBe('');
  });

  it('distanceMeters を整数の距離として取り込む', async () => {
    const { places } = service(() =>
      okPlaces([
        { placeId: 'p1', name: 'A', address: '東京', distanceMeters: 320.7 },
        { placeId: 'p2', name: 'B', address: '東京' },
      ]),
    );

    const list = await places.autocomplete('x');

    expect(list[0].distanceMeters).toBe(320);
    expect(list[1].distanceMeters).toBeNull();
  });

  it('空の候補は失敗ではない', async () => {
    const { places } = service(() => okPlaces([]));

    await expect(places.autocomplete('xyzzy')).resolves.toEqual([]);
  });

  it.each([{}, null, { places: 'x' }])(
    '候補の配列が無い応答 %j は、候補なしに見せず例外にする',
    async (body) => {
      const { places } = service(() => json(body));

      await expect(places.autocomplete('渋谷')).rejects.toThrow(new PlacesException('UNREADABLE'));
    },
  );

  it('HTTP が 200 でなければ例外にする', async () => {
    const { places } = service(() => json({}, 503));

    await expect(places.autocomplete('渋谷')).rejects.toThrow(new PlacesException('HTTP 503'));
  });

  it('タイムアウトを TIMEOUT として畳む', async () => {
    const { places } = service(() => {
      throw new TimeoutException('header timeout');
    });

    await expect(places.autocomplete('渋谷')).rejects.toThrow(new PlacesException('TIMEOUT'));
  });

  it('マルチバイトの応答を UTF-8 として読む', async () => {
    const { places } = service(() =>
      okPlaces([{ placeId: 'p1', name: '代々木公園', address: '東京都渋谷区' }]),
    );

    const [p] = await places.autocomplete('代々木');

    expect(p.name).toBe('代々木公園');
    expect(p.address).toBe('東京都渋谷区');
  });
});

describe('fetchLatLng', () => {
  it('placesProxy を details として叩く', async () => {
    const { client, places } = service(() => json({ location: { lat: 35.6, lng: 139.7 } }));

    await places.fetchLatLng('p1');

    const url = client.calls[0];
    expect(url.searchParams.get('action')).toBe('details');
    expect(url.searchParams.get('place_id')).toBe('p1');
  });

  it('座標を返す', async () => {
    const { places } = service(() => json({ location: { lat: 35.6, lng: 139.7 } }));

    await expect(places.fetchLatLng('p1')).resolves.toEqual(new GeoPoint(35.6, 139.7));
  });

  it('座標が見つからなければ null にする', async () => {
    const { places } = service(() => json({ location: null }));

    await expect(places.fetchLatLng('p1')).resolves.toBeNull();
  });

  it('座標が欠けていれば null にする', async () => {
    const { places } = service(() => json({ location: { lat: 35.6 } }));

    await expect(places.fetchLatLng('p1')).resolves.toBeNull();
  });

  it('オブジェクトでない応答は座標なしとして null にする', async () => {
    const { places } = service(() => json(null));

    await expect(places.fetchLatLng('p1')).resolves.toBeNull();
  });

  it('HTTP が 200 でなければ例外にする', async () => {
    const { places } = service(() => json({}, 500));

    await expect(places.fetchLatLng('p1')).rejects.toThrow(new PlacesException('HTTP 500'));
  });

  it('タイムアウトを TIMEOUT として畳む', async () => {
    const { places } = service(() => {
      throw new TimeoutException('header timeout');
    });

    await expect(places.fetchLatLng('p1')).rejects.toThrow(new PlacesException('TIMEOUT'));
  });
});

describe('ベース URL の検査', () => {
  it('空のベース URL では組み立てを拒む', () => {
    expect(
      () =>
        new GooglePlacesService({
          client: stubClient(() => json({})),
          proxyBaseUrl: '',
        }),
    ).toThrow(/VITE_PROXY_BASE_URL/);
  });

  it('連結するとパスが消えるベース URL を拒む', () => {
    expect(
      () =>
        new GooglePlacesService({
          client: stubClient(() => json({})),
          proxyBaseUrl: 'https://proxy.example?tenant=a',
        }),
    ).toThrow(/VITE_PROXY_BASE_URL/);
  });

  it('拒んだ時点では通信しない', () => {
    const client = stubClient(() => json({}));

    expect(() => new GooglePlacesService({ client, proxyBaseUrl: '' })).toThrow(
      'VITE_PROXY_BASE_URL',
    );
    expect(client.calls).toEqual([]);
  });
});

describe('close', () => {
  it('内側のクライアントを閉じる', () => {
    const close = vi.fn();
    const places = new GooglePlacesService({
      client: {
        async get() {
          return json({});
        },
        close,
      },
      proxyBaseUrl: base,
    });

    places.close();

    expect(close).toHaveBeenCalledOnce();
  });
});
