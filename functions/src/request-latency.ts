import type { Request } from 'firebase-functions/v2/https';
import type { Response } from 'express';

import { takeAppCheckMs } from './app-check';
import { logRequestLatency } from './metrics';

type RawHandler = (req: Request, res: Response) => void | Promise<void>;

export function withRequestLatency(endpoint: string, handler: RawHandler): RawHandler {
  return async (req, res) => {
    const start = Date.now();
    let threw = false;
    try {
      await handler(req, res);
    } catch (e) {
      threw = true;
      throw e;
    } finally {
      if (req.method !== 'OPTIONS') {
        const written = typeof res.statusCode === 'number' ? res.statusCode : 200;
        const appCheckMs = takeAppCheckMs(res);
        logRequestLatency({
          endpoint,
          totalLatencyMs: Date.now() - start,
          httpStatus: threw && written < 400 ? 500 : written,
          appCheckMs,
        });
      }
    }
  };
}
