import { describe, expect, it } from 'vitest';

import { CancellationToken, SearchCanceledException } from '@aruku/engine/services/cancellation';
import { ClientException } from '@aruku/engine/services/http-client';
import { RouteException, type RouteService } from '@aruku/engine/services/route-service';
import type { RoutePlan } from '@aruku/engine/models/route-plan';
import { TimeValue } from '@aruku/engine/models/time-value';

import type { ClientLog, ClientLogEvent } from '../../src/telemetry/client-log';
import { installErrorReporting, reportRouteFailures } from '../../src/telemetry/reporting';

function recordingLog(): ClientLog & { events: ClientLogEvent[] } {
  const events: ClientLogEvent[] = [];
  return {
    events,
    async send(event) {
      events.push(event);
    },
  };
}

const args: Parameters<RouteService['plan']>[0] = {
  destination: '渋谷',
  destinationLatLng: null,
  departure: new TimeValue({ h: 9, m: 0 }),
  arrival: new TimeValue({ h: 10, m: 0 }),
  origin: null,
  originName: null,
};

function failingService(error: unknown): RouteService {
  return {
    plan: async () => {
      throw error;
    },
  };
}

describe('reportRouteFailures', () => {
  it('成功した検索の結果をそのまま返し、何も送らない', async () => {
    const plan = { routes: [] } as unknown as RoutePlan;
    const log = recordingLog();

    const service = reportRouteFailures({ plan: async () => plan }, log);

    await expect(service.plan(args)).resolves.toBe(plan);
    expect(log.events).toEqual([]);
  });

  it('失敗した検索は分類して送り、同じ例外を投げ直す', async () => {
    const error = new RouteException('ZERO_RESULTS');
    const log = recordingLog();

    const service = reportRouteFailures(failingService(error), log);

    await expect(service.plan(args)).rejects.toBe(error);
    expect(log.events).toEqual([
      {
        event: 'client_error',
        source: 'route_search',
        kind: 'noResults',
        name: 'RouteException',
        message: 'RouteException(ZERO_RESULTS)',
      },
    ]);
  });

  it('利用者が取り消した検索は送らない', async () => {
    const log = recordingLog();

    const service = reportRouteFailures(failingService(new SearchCanceledException()), log);

    await expect(service.plan(args)).rejects.toBeInstanceOf(SearchCanceledException);
    expect(log.events).toEqual([]);
  });
  it('取り消した後の失敗は、例外の種類によらず送らない（中断した通信の失敗を障害と数えない）', async () => {
    const log = recordingLog();
    const cancellation = new CancellationToken();
    cancellation.cancel();

    const service = reportRouteFailures(
      failingService(new ClientException('Request was aborted')),
      log,
    );

    await expect(service.plan({ ...args, cancellation })).rejects.toBeInstanceOf(ClientException);
    expect(log.events).toEqual([]);
  });
});

describe('installErrorReporting', () => {
  it('未捕捉の例外を window_error として送る', () => {
    const log = recordingLog();
    const target = new EventTarget();
    installErrorReporting(target, log);

    target.dispatchEvent(
      new ErrorEvent('error', { error: new TypeError('x is undefined'), message: 'ignored' }),
    );

    expect(log.events).toEqual([
      expect.objectContaining({
        source: 'window_error',
        name: 'TypeError',
        message: 'x is undefined',
      }),
    ]);
  });

  it('例外オブジェクトの無いエラー（別オリジンのスクリプト）は message を送る', () => {
    const log = recordingLog();
    const target = new EventTarget();
    installErrorReporting(target, log);

    target.dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }));

    expect(log.events).toEqual([
      expect.objectContaining({ source: 'window_error', name: 'string', message: 'Script error.' }),
    ]);
  });

  it('処理されなかった Promise の拒否を unhandled_rejection として送る', () => {
    const log = recordingLog();
    const target = new EventTarget();
    installErrorReporting(target, log);

    const event = Object.assign(new Event('unhandledrejection'), { reason: new Error('lost') });
    target.dispatchEvent(event);

    expect(log.events).toEqual([
      expect.objectContaining({ source: 'unhandled_rejection', name: 'Error', message: 'lost' }),
    ]);
  });

  it('返した関数で外すと、以後は送らない', () => {
    const log = recordingLog();
    const target = new EventTarget();
    const uninstall = installErrorReporting(target, log);

    uninstall();
    target.dispatchEvent(new ErrorEvent('error', { error: new Error('after') }));

    expect(log.events).toEqual([]);
  });
});
