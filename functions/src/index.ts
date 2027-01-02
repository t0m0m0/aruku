import { onRequest } from 'firebase-functions/v2/https';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { initializeApp } from 'firebase-admin/app';

import { handleClientLog } from './endpoints/client-log';
import { handleExactWalkMax } from './endpoints/exact-walk-max';
import { handleGoogleWalk } from './endpoints/google-walk';
import { handleGoogleWalkMatrix } from './endpoints/google-walk-matrix';
import { handlePlaces } from './endpoints/places';
import { refreshPacksFromOdpt } from './endpoints/refresh-timetable-packs';
import {
  mapsKeySecret,
  odptCenterKeySecret,
  odptChallengeKeySecret,
  rateLimitHmacKeySecret,
} from './params';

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

export const clientLog = onRequest({ secrets: [rateLimitHmacKeySecret] }, handleClientLog);
