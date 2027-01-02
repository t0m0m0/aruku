import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';

const CORS_ALLOWED_HOST = 'aruku.pages.dev';
const CORS_ALLOWED_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);
const CORS_PREFLIGHT_MAX_AGE_S = 3600;

export function isAllowedOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (CORS_ALLOWED_DEV_HOSTS.has(url.hostname)) return true;
  if (url.protocol !== 'https:') return false;
  return url.hostname === CORS_ALLOWED_HOST || url.hostname.endsWith(`.${CORS_ALLOWED_HOST}`);
}

export function handleCors(req: Request, res: Response, method: 'GET' | 'POST' = 'GET'): boolean {
  res.set('Vary', 'Origin');
  const origin = req.header('Origin');
  if (origin !== undefined && isAllowedOrigin(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
  }

  if (req.method !== 'OPTIONS') return false;

  res.set('Access-Control-Allow-Methods', method);
  res.set('Access-Control-Allow-Headers', 'Content-Type, X-Firebase-AppCheck');
  res.set('Access-Control-Max-Age', String(CORS_PREFLIGHT_MAX_AGE_S));
  res.status(204).send('');
  return true;
}
