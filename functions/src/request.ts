import type { Request } from 'firebase-functions/v2/https';

export function queryParam(query: Record<string, unknown>, name: string): string | undefined {
  const value = query[name];
  return typeof value === 'string' ? value : undefined;
}

const TRUSTED_PROXY_HOPS = 1;

export function clientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  const chain =
    typeof fwd === 'string'
      ? fwd.split(',')
      : Array.isArray(fwd)
        ? fwd.flatMap((v) => v.split(','))
        : [];
  const trusted = chain.map((s) => s.trim()).filter((s) => s.length > 0);
  if (trusted.length >= TRUSTED_PROXY_HOPS) {
    return trusted[trusted.length - TRUSTED_PROXY_HOPS];
  }
  return req.ip ?? 'unknown';
}
