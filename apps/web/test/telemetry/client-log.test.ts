import { describe, expect, it, vi } from 'vitest';

import { RouteSearchMetrics } from '@aruku/engine/services/route-diagnostics';
import { RouteException } from '@aruku/engine/services/route-service';

import type { Fetch } from '../../src/http/fetch-http-client';
import {
  clientErrorEvent,
  createAppClientLog,
  createClientLog,
  routeMetricsEvent,
  type ClientLogEvent,
} from '../../src/telemetry/client-log';

const endpoint = new URL('https://proxy.test/clientLog');

const metricsEvent: ClientLogEvent = { event: 'route_metrics', metrics: { guidanceMs: 1 } };

function errorEvent(message: string): ClientLogEvent {
  return { event: 'client_error', source: 'window_error', kind: 'unknown', name: 'Error', message };
}

function okFetch() {
  return vi.fn<Fetch>(async () => new Response(null, { status: 204 }));
}

describe('createClientLog', () => {
  it('App Check のトークンを付けて JSON を POST する', async () => {
    const fetch = okFetch();
    const log = createClientLog({ endpoint, tokenProvider: async () => 'token', fetch });

    await log.send(metricsEvent);

    expect(fetch).toHaveBeenCalledWith('https://proxy.test/clientLog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': 'token' },
      body: JSON.stringify(metricsEvent),
      keepalive: true,
    });
  });

  it('トークンが取れなければ送らない（サーバーが 401 で拒むだけなので）', async () => {
    const fetch = okFetch();
    const log = createClientLog({ endpoint, tokenProvider: async () => null, fetch });

    await log.send(metricsEvent);

    expect(fetch).not.toHaveBeenCalled();
  });

  it('送信の失敗を外へ漏らさず、コンソールにも出さない', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const failing = createClientLog({
      endpoint,
      tokenProvider: async () => 'token',
      fetch: async () => Promise.reject(new TypeError('Failed to fetch')),
    });
    const tokenFails = createClientLog({
      endpoint,
      tokenProvider: async () => Promise.reject(new Error('attestation failed')),
      fetch: okFetch(),
    });

    await expect(failing.send(metricsEvent)).resolves.toBeUndefined();
    await expect(tokenFails.send(metricsEvent)).resolves.toBeUndefined();

    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('エラーは上限の件数までしか送らない（例外が繰り返すページで送り続けない）', async () => {
    const fetch = okFetch();
    const log = createClientLog({
      endpoint,
      tokenProvider: async () => 'token',
      fetch,
      errorLimit: 2,
    });

    for (let i = 0; i < 5; i += 1) await log.send(errorEvent(`e${i}`));
    await log.send(metricsEvent);

    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('routeMetricsEvent', () => {
  it('数値と真偽値のフィールドを、getter の値も含めて送る', () => {
    const metrics = new RouteSearchMetrics();
    metrics.guidanceMs = 321;
    metrics.boardSearchActivated = true;

    const event = routeMetricsEvent(metrics);

    expect(event.event).toBe('route_metrics');
    expect(event.metrics).toMatchObject({
      guidanceMs: 321,
      boardSearchActivated: true,
      httpRoundTrips: metrics.httpRoundTrips,
      coveredBase: metrics.coveredBase,
    });
  });

  it('配列や null のフィールドは送らない', () => {
    const metrics = new RouteSearchMetrics();
    metrics.boardSearchWalkByRound = [3, 5];

    const { metrics: fields } = routeMetricsEvent(metrics);

    expect(fields).not.toHaveProperty('boardSearchWalkByRound');
    expect(fields).not.toHaveProperty('arrivalWaveOutcome');
    expect(
      Object.values(fields).every((v) => typeof v === 'number' || typeof v === 'boolean'),
    ).toBe(true);
  });
});

describe('clientErrorEvent', () => {
  it('Error から name と message を取る', () => {
    expect(clientErrorEvent('window_error', new TypeError('x is undefined'))).toEqual({
      event: 'client_error',
      source: 'window_error',
      kind: 'unknown',
      name: 'TypeError',
      message: 'x is undefined',
    });
  });

  it('経路検索の失敗は kind に分類を入れる', () => {
    expect(clientErrorEvent('route_search', new RouteException('ZERO_RESULTS'))).toMatchObject({
      source: 'route_search',
      kind: 'noResults',
      name: 'RouteException',
    });
  });

  it('Error でない値は型名と、文字列ならその文字列を送る', () => {
    expect(clientErrorEvent('unhandled_rejection', 'boom')).toMatchObject({
      name: 'string',
      message: 'boom',
    });
    expect(clientErrorEvent('unhandled_rejection', undefined)).toMatchObject({
      name: 'undefined',
      message: '',
    });
  });

  it('message は500文字に切る（本文の上限を超えさせない）', () => {
    expect(clientErrorEvent('window_error', new Error('a'.repeat(2000))).message).toHaveLength(500);
  });
});

describe('createAppClientLog', () => {
  it('本番ビルドでは代理サーバーの clientLog へ送る', async () => {
    const fetch = okFetch();
    const log = createAppClientLog({
      production: true,
      proxyBaseUrl: 'https://proxy.test/base/',
      tokenProvider: async () => 'token',
      fetch,
    });

    await log.send(metricsEvent);

    expect(fetch).toHaveBeenCalledWith('https://proxy.test/base/clientLog', expect.anything());
  });

  it('開発中は送らない（手元の試行を本番のログに混ぜない）', async () => {
    const fetch = okFetch();
    const log = createAppClientLog({
      production: false,
      proxyBaseUrl: 'https://proxy.test',
      tokenProvider: async () => 'token',
      fetch,
    });

    await log.send(metricsEvent);

    expect(fetch).not.toHaveBeenCalled();
  });

  it('本番ビルドで代理サーバーの URL が使えなければ、起動時に分かる形で落ちる', () => {
    expect(() =>
      createAppClientLog({ production: true, proxyBaseUrl: '', tokenProvider: async () => null }),
    ).toThrow(/VITE_PROXY_BASE_URL/);
  });
});
