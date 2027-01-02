import * as https from 'https';
import type { Response } from 'express';

import { logRequestOutcome } from './metrics';
import { createUpstreamCache } from './upstream-cache';

const UPSTREAM_TIMEOUT_MS = 10_000;

export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

type UpstreamErrorKind = 'timeout' | 'too_large' | 'network' | 'parse' | 'status';

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly kind: UpstreamErrorKind,
  ) {
    super(message);
    this.name = 'UpstreamError';
  }
}

export const UPSTREAM_FAILED = Symbol('upstream_failed');

const upstreamAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 1000,
  timeout: 5_000,
});

function requestJsonNew(
  url: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body?: string,
): Promise<{ statusCode: number; data: unknown }> {
  return attemptRequestJsonNew(url, method, headers, body, false);
}

function attemptRequestJsonNew(
  url: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body: string | undefined,
  isRetry: boolean,
): Promise<{ statusCode: number; data: unknown }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      { method, headers, timeout: UPSTREAM_TIMEOUT_MS, agent: upstreamAgent },
      (res) => {
        const chunks: Buffer[] = [];
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            req.destroy(new UpstreamError('response too large', 'too_large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          let data: unknown;
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            reject(new UpstreamError('invalid JSON from upstream', 'parse'));
            return;
          }
          resolve({ statusCode: res.statusCode ?? 0, data });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new UpstreamError('upstream request timed out', 'timeout'));
    });
    req.on('error', (err) => {
      const canRetryStaleSocket =
        !isRetry && method === 'GET' && req.reusedSocket && !(err instanceof UpstreamError);
      if (canRetryStaleSocket) {
        resolve(attemptRequestJsonNew(url, method, headers, body, true));
        return;
      }
      reject(err instanceof UpstreamError ? err : new UpstreamError(err.message, 'network'));
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export async function fetchUpstream(
  res: Response,
  endpoint: string,
  upstream: string,
  url: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body?: string,
  validate?: (data: unknown) => boolean,
  cacheKey?: string,
): Promise<unknown> {
  try {
    const { statusCode, data } = await callUpstream(
      endpoint,
      upstream,
      url,
      method,
      headers,
      body,
      validate,
      cacheKey,
    );
    if (statusCode < 200 || statusCode >= 300) {
      res.status(502).json(data);
      return UPSTREAM_FAILED;
    }
    return data;
  } catch (e) {
    const timedOut = e instanceof UpstreamError && e.kind === 'timeout';
    res
      .status(timedOut ? 504 : 502)
      .json({ error: timedOut ? 'upstream timeout' : 'upstream error' });
    return UPSTREAM_FAILED;
  }
}

interface UpstreamResult {
  statusCode: number;
  data: unknown;
}

const upstreamCache = createUpstreamCache<UpstreamResult>();

export function resetUpstreamCache(): void {
  upstreamCache.reset();
}

export async function callUpstream(
  endpoint: string,
  upstream: string,
  url: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body?: string,
  validate?: (data: unknown) => boolean,
  cacheKey?: string,
): Promise<{ statusCode: number; data: unknown }> {
  const call = async (): Promise<{ statusCode: number; data: unknown }> => {
    const start = Date.now();
    try {
      const { statusCode, data } = await requestJsonNew(url, method, headers, body);
      if (statusCode < 200 || statusCode >= 300) {
        console.error(`[${endpoint}] upstream status ${statusCode}:`, JSON.stringify(data));
        logRequestOutcome({
          endpoint,
          upstream,
          status: 'failure',
          latencyMs: Date.now() - start,
          httpStatus: statusCode,
        });
      } else {
        const semanticallyValid = validate ? validate(data) : true;
        logRequestOutcome({
          endpoint,
          upstream,
          status: semanticallyValid ? 'success' : 'failure',
          latencyMs: Date.now() - start,
          httpStatus: statusCode,
          ...(semanticallyValid ? {} : { semanticFailure: true }),
        });
      }
      return { statusCode, data };
    } catch (e) {
      const timedOut = e instanceof UpstreamError && e.kind === 'timeout';
      console.error(`[${endpoint}] upstream ${timedOut ? 'timeout' : 'error'}:`, e);
      logRequestOutcome({
        endpoint,
        upstream,
        status: 'failure',
        latencyMs: Date.now() - start,
        httpStatus: timedOut ? 504 : undefined,
      });
      throw e;
    }
  };

  return cacheKey !== undefined
    ? upstreamCache.dedupe(cacheKey, call, isUpstreamCacheable(validate))
    : call();
}

function isUpstreamCacheable(
  validate: ((data: unknown) => boolean) | undefined,
): (result: { statusCode: number; data: unknown }) => boolean {
  return ({ statusCode, data }) =>
    statusCode >= 200 && statusCode < 300 && (validate ? validate(data) : true);
}
