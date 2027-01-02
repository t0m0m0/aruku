import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';

const { verifyTokenMock, logClientLogSpy } = vi.hoisted(() => ({
  verifyTokenMock: vi.fn(),
  logClientLogSpy: vi.fn(),
}));

vi.mock('../src/metrics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/metrics')>()),
  logClientLog: logClientLogSpy,
}));

vi.mock('firebase-admin/app-check', () => ({
  getAppCheck: () => ({ verifyToken: verifyTokenMock }),
}));

import { clientLog } from '../src/index';
import { RATE_LIMIT, resetRateLimit } from '../src/rate-limiter';
import { CLIENT_LOG_MAX_BYTES } from '../src/client-log';

interface CapturedRes {
  statusCode?: number;
  body?: unknown;
  headers: Record<string, string>;
  status(code: number): CapturedRes;
  json(b: unknown): CapturedRes;
  send(b?: unknown): CapturedRes;
  set(name: string, value?: string): CapturedRes;
}

function makeRes(): CapturedRes {
  return {
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
    send(b) {
      this.body = b;
      return this;
    },
    set(name, value) {
      if (value !== undefined) this.headers[name] = value;
      return this;
    },
  };
}

const METRICS = { event: 'route_metrics', metrics: { guidanceMs: 120 } };

async function invoke(
  body: unknown,
  opts: { method?: string; token?: string; rawBytes?: number; origin?: string } = {},
): Promise<CapturedRes> {
  const raw = Buffer.from(body === undefined ? '' : JSON.stringify(body));
  const req = {
    method: opts.method ?? 'POST',
    query: {},
    body,
    rawBody: opts.rawBytes === undefined ? raw : Buffer.alloc(opts.rawBytes),
    headers: {},
    header: (name: string) => {
      const lower = name.toLowerCase();
      if (lower === 'x-firebase-appcheck') return opts.token;
      if (lower === 'origin') return opts.origin;
      return undefined;
    },
    ip: '127.0.0.1',
  };
  const res = makeRes();
  await clientLog(req as unknown as Request, res as unknown as Response);
  return res;
}

describe('clientLog (#562)', () => {
  beforeEach(() => {
    resetRateLimit();
    verifyTokenMock.mockReset();
    logClientLogSpy.mockReset();
    vi.stubEnv('FUNCTIONS_EMULATOR', 'true');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('読めた記録をログに書き、本文なしの 204 を返す', async () => {
    const res = await invoke(METRICS);

    expect(res.statusCode).toBe(204);
    expect(logClientLogSpy).toHaveBeenCalledWith({
      event: 'route_metrics',
      metrics: { guidanceMs: 120 },
    });
  });

  it('client_error の message は伏せてからログに書く', async () => {
    await invoke({
      event: 'client_error',
      source: 'window_error',
      kind: 'unknown',
      name: 'TypeError',
      message: 'bad 35.68,139.76 at https://aruku.pages.dev/assets/index.js',
    });

    expect(logClientLogSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'bad <n> at <url>' }),
    );
  });

  it('形の読めない本文は 400 を返し、ログに書かない', async () => {
    const res = await invoke({ event: 'other' });

    expect(res.statusCode).toBe(400);
    expect(logClientLogSpy).not.toHaveBeenCalled();
  });

  it('上限を超える本文は 413 を返し、ログに書かない', async () => {
    const res = await invoke(METRICS, { rawBytes: CLIENT_LOG_MAX_BYTES + 1 });

    expect(res.statusCode).toBe(413);
    expect(logClientLogSpy).not.toHaveBeenCalled();
  });

  it('POST 以外は 405 を返す', async () => {
    const res = await invoke(METRICS, { method: 'GET' });

    expect(res.statusCode).toBe(405);
    expect(logClientLogSpy).not.toHaveBeenCalled();
  });

  it('プリフライトに POST を許す', async () => {
    const res = await invoke(undefined, { method: 'OPTIONS', origin: 'https://aruku.pages.dev' });

    expect(res.statusCode).toBe(204);
    expect(res.headers['Access-Control-Allow-Methods']).toBe('POST');
    expect(res.headers['Access-Control-Allow-Origin']).toBe('https://aruku.pages.dev');
  });

  it('App Check のトークンが無ければ 401 を返し、ログに書かない', async () => {
    vi.stubEnv('FUNCTIONS_EMULATOR', '');

    const res = await invoke(METRICS);

    expect(res.statusCode).toBe(401);
    expect(logClientLogSpy).not.toHaveBeenCalled();
  });

  it('App Check のトークンを使い捨てにしない（検索のたびに送るので通常のトークンで足りる）', async () => {
    vi.stubEnv('FUNCTIONS_EMULATOR', '');
    verifyTokenMock.mockResolvedValue({});

    const res = await invoke(METRICS, { token: 't' });

    expect(verifyTokenMock).toHaveBeenCalledWith('t');
    expect(res.statusCode).toBe(204);
  });

  it('同じ IP から1分に上限を超えて送られたら 429 を返し、ログに書かない', async () => {
    for (let i = 0; i < RATE_LIMIT; i += 1) await invoke(METRICS);
    logClientLogSpy.mockReset();

    const res = await invoke(METRICS);

    expect(res.statusCode).toBe(429);
    expect(logClientLogSpy).not.toHaveBeenCalled();
  });

  it('レート制限の鍵を Secret Manager から受け取る（無いと本番で制限が効かない）', () => {
    const endpoint = (
      clientLog as unknown as {
        __endpoint?: { secretEnvironmentVariables?: { key: string }[] };
      }
    ).__endpoint;
    expect(endpoint?.secretEnvironmentVariables?.map((v) => v.key)).toContain(
      'RATE_LIMIT_HMAC_KEY',
    );
  });
});
