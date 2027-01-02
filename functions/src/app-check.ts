import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';
import { getAppCheck } from 'firebase-admin/app-check';

import { logAppCheckDenied } from './metrics';

const DEFAULT_APP_CHECK_CONSUME_ENDPOINTS = [
  'placesProxy',
  'googleWalkMatrixProxy',
  'exactWalkMax',
];

export function shouldConsumeAppCheckToken(endpoint: string): boolean {
  const configured = process.env.APP_CHECK_CONSUME_ENDPOINTS;
  const endpoints =
    configured === undefined
      ? DEFAULT_APP_CHECK_CONSUME_ENDPOINTS
      : configured
          .split(',')
          .map((e) => e.trim())
          .filter((e) => e.length > 0);
  return endpoints.includes(endpoint);
}

const appCheckMsByRes = new WeakMap<object, number>();

export async function verifyAppCheck(
  req: Request,
  res: Response,
  opts: { endpoint?: string } = {},
): Promise<boolean> {
  if (process.env.FUNCTIONS_EMULATOR === 'true') return true;
  const endpoint = opts.endpoint ?? 'unknown';
  const consume = shouldConsumeAppCheckToken(endpoint);
  const token = req.header('X-Firebase-AppCheck');
  if (token === undefined || token === '') {
    console.warn('AppCheck: token missing');
    logAppCheckDenied({ endpoint, reason: 'missing' });
    res.status(401).json({ error: 'App Check token missing' });
    return false;
  }
  const start = Date.now();
  try {
    const result = consume
      ? await getAppCheck().verifyToken(token, { consume: true })
      : await getAppCheck().verifyToken(token);
    if (consume && result.alreadyConsumed === true) {
      console.warn('AppCheck: token already consumed (replay)');
      logAppCheckDenied({ endpoint, reason: 'replayed' });
      res.status(401).json({ error: 'App Check token already consumed' });
      return false;
    }
    return true;
  } catch (e) {
    console.warn('AppCheck: token invalid', e);
    logAppCheckDenied({ endpoint, reason: 'invalid' });
    res.status(401).json({ error: 'App Check token invalid' });
    return false;
  } finally {
    appCheckMsByRes.set(res, Date.now() - start);
  }
}

export function takeAppCheckMs(res: Response): number | undefined {
  const ms = appCheckMsByRes.get(res);
  appCheckMsByRes.delete(res);
  return ms;
}
