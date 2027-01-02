import { onRequest } from 'firebase-functions/v2/https';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { initializeApp } from 'firebase-admin/app';

import { verifyAppCheck } from './app-check';
import { CLIENT_LOG_MAX_BYTES, parseClientLog } from './client-log';
import { handleCors } from './cors';
import { handleExactWalkMax } from './endpoints/exact-walk-max';
import { handleGoogleWalk } from './endpoints/google-walk';
import { handleGoogleWalkMatrix } from './endpoints/google-walk-matrix';
import { handlePlaces } from './endpoints/places';
import { refreshPacksFromOdpt } from './endpoints/refresh-timetable-packs';
import { logClientLog } from './metrics';
import {
  mapsKeySecret,
  odptCenterKeySecret,
  odptChallengeKeySecret,
  rateLimitHmacKeySecret,
} from './params';
import { checkRateLimit, RATE_LIMIT } from './rate-limiter';
import { clientIp } from './request';
import { withRequestLatency } from './request-latency';

export {
  checkRateLimit,
  checkRateLimitInMemory,
  checkRateLimitFirestore,
  resetRateLimit,
  rateLimitMapSize,
  RATE_LIMIT,
  WALK_RATE_LIMIT,
} from './rate-limiter';

initializeApp();

setGlobalOptions({ region: 'asia-northeast1', maxInstances: 10 });

const googleProxySecrets = [mapsKeySecret, rateLimitHmacKeySecret];

export const placesProxy = onRequest({ secrets: googleProxySecrets }, handlePlaces);

export const googleWalkProxy = onRequest({ secrets: googleProxySecrets }, handleGoogleWalk);

export const googleWalkMatrixProxy = onRequest(
  { secrets: googleProxySecrets },
  handleGoogleWalkMatrix,
);

export const refreshTimetablePacks = onSchedule(
  {
    schedule: '23 4 * * *',
    timeZone: 'Asia/Tokyo',
    secrets: [odptCenterKeySecret, odptChallengeKeySecret],
    memory: '2GiB',
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  refreshPacksFromOdpt,
);

export const exactWalkMax = onRequest(
  { secrets: googleProxySecrets, memory: '1GiB' },
  handleExactWalkMax,
);

export const clientLog = onRequest(
  { secrets: [rateLimitHmacKeySecret] },
  withRequestLatency('clientLog', async (req, res) => {
    if (handleCors(req, res, 'POST')) return;

    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    if (!(await verifyAppCheck(req, res, { endpoint: 'clientLog' }))) return;

    if (!(await checkRateLimit(clientIp(req), RATE_LIMIT, 'clientLog'))) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    if (req.rawBody.byteLength > CLIENT_LOG_MAX_BYTES) {
      res.status(413).json({ error: 'Payload too large' });
      return;
    }

    const entry = parseClientLog(req.body);
    if ('error' in entry) {
      res.status(400).json({ error: entry.error });
      return;
    }

    logClientLog(entry);
    res.status(204).send('');
  }),
);
