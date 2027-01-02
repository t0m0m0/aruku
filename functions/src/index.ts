import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret, defineString } from 'firebase-functions/params';
import { logger } from 'firebase-functions';
import { initializeApp } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';

import { verifyAppCheck } from './app-check';
import { CLIENT_LOG_MAX_BYTES, parseClientLog } from './client-log';
import { asRecord, isRecord } from './json';
import { checkRateLimit, RATE_LIMIT } from './rate-limiter';
import { logClientLog, logExactWalkMax } from './metrics';
import { refreshTimetablePacks as refreshPacks } from './timetable-pack/refresh';
import { createScanDaySource } from './timetable-pack/load';
import {
  findExactWalkMax,
  parseExactWalkMaxQuery,
  type ScanStage,
  type MatrixElement,
} from './exact-walk-max';
import { handleCors } from './cors';
import { handleGoogleWalk } from './endpoints/google-walk';
import { handleGoogleWalkMatrix } from './endpoints/google-walk-matrix';
import { handlePlaces } from './endpoints/places';
import type { LatLng } from './geo';
import {
  buildRoutesMatrixBody,
  isRoutesMatrixSuccessBody,
  matrixCacheKey,
  ROUTES_MATRIX_FIELD_MASK,
  ROUTES_MATRIX_URL,
  toWaypoint,
} from './google-routes';
import { getMapsApiKey, mapsKeySecret, rateLimitHmacKeySecret } from './params';
import { clientIp } from './request';
import { withRequestLatency } from './request-latency';
import { callUpstream, UpstreamError } from './upstream';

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

const odptCenterKeySecret = defineSecret('ODPT_CENTER_KEY');
const odptChallengeKeySecret = defineSecret('ODPT_CHALLENGE_KEY');
const timetablePackBucket = defineString('TIMETABLE_PACK_BUCKET', {
  description: '時刻表パックを置く非公開の Cloud Storage バケット名',
});

export const refreshTimetablePacks = onSchedule(
  {
    schedule: '23 4 * * *',
    timeZone: 'Asia/Tokyo',
    secrets: [odptCenterKeySecret, odptChallengeKeySecret],
    memory: '2GiB',
    timeoutSeconds: 540,
    maxInstances: 1,
  },
  async () => {
    const bucket = getStorage().bucket(timetablePackBucket.value());
    const results = await refreshPacks({
      fetch: (url) => fetch(url),
      keys: {
        ODPT_CENTER_KEY: odptCenterKeySecret.value(),
        ODPT_CHALLENGE_KEY: odptChallengeKeySecret.value(),
      },
      now: () => new Date(),
      upload: (path, gzipped) =>
        bucket.file(path).save(Buffer.from(gzipped), {
          contentType: 'application/gzip',
          resumable: false,
        }),
      log: (event) => {
        if (event.status === 'failure' || event.status === 'skipped') {
          logger.write({ severity: 'WARNING', message: String(event.event), ...event });
        } else {
          logger.info(String(event.event), event);
        }
      },
    });
    const skipped = results.filter((r) => r.status === 'skipped').map((r) => r.group);
    if (skipped.length > 0) {
      throw new Error(`時刻表パックを更新できなかったグループ: ${skipped.join(', ')}`);
    }
  },
);

let scanDay = newScanDaySource();

function newScanDaySource() {
  return createScanDaySource({
    read: async (path) => {
      try {
        const [bytes] = await getStorage()
          .bucket(timetablePackBucket.value())
          .file(path)
          .download();
        return new Uint8Array(bytes);
      } catch (e) {
        if (isRecord(e) && e['code'] === 404) return null;
        throw e;
      }
    },
    log: (event) => {
      if (
        event.status === 'failure' ||
        event.status === 'missing' ||
        event.status === 'throttled'
      ) {
        logger.write({ severity: 'WARNING', message: String(event.event), ...event });
      } else {
        logger.info(String(event.event), event);
      }
    },
    now: () => Date.now(),
    heapUsed: () => process.memoryUsage().heapUsed,
  });
}

export function resetExactWalkMaxPacks(): void {
  scanDay = newScanDaySource();
}

const EXACT_MATRIX_FIELD_MASK = `${ROUTES_MATRIX_FIELD_MASK},status,condition`;

function isExactMatrixSuccessBody(data: unknown): data is unknown[] {
  return isRoutesMatrixSuccessBody(data) && !data.some(isFailedMatrixElement);
}

function isFailedMatrixElement(e: unknown): boolean {
  const code = asRecord(asRecord(e)?.['status'])?.['code'];
  return typeof code === 'number' && code !== 0;
}

async function measureWalks(origins: LatLng[], destinations: LatLng[]): Promise<MatrixElement[]> {
  const o = origins.map(toWaypoint);
  const d = destinations.map(toWaypoint);
  const { statusCode, data } = await callUpstream(
    'exactWalkMax',
    'routes-matrix',
    ROUTES_MATRIX_URL,
    'POST',
    {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': getMapsApiKey(),
      'X-Goog-FieldMask': EXACT_MATRIX_FIELD_MASK,
    },
    buildRoutesMatrixBody(o, d),
    isExactMatrixSuccessBody,
    `exact-${matrixCacheKey(o, d)}`,
  );
  if (statusCode < 200 || statusCode >= 300 || !isExactMatrixSuccessBody(data)) {
    throw new UpstreamError(`matrix status ${statusCode}`, 'status');
  }
  return data.flatMap(toMatrixElement);
}

export function toMatrixElement(e: unknown): MatrixElement[] {
  const r = asRecord(e) ?? {};
  const m = typeof r['duration'] === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(r['duration']) : null;
  if (m === null) return [];
  return [
    {
      originIndex: integerOrZero(r['originIndex']),
      destinationIndex: integerOrZero(r['destinationIndex']),
      durationSec: Number(m[1]),
      distanceMeters: typeof r['distanceMeters'] === 'number' ? r['distanceMeters'] : 0,
    },
  ];
}

function integerOrZero(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) ? v : 0;
}

export const exactWalkMax = onRequest(
  { secrets: googleProxySecrets, memory: '1GiB' },
  withRequestLatency('exactWalkMax', async (req, res) => {
    if (handleCors(req, res)) return;

    if (!(await verifyAppCheck(req, res, { endpoint: 'exactWalkMax' }))) return;

    if (!(await checkRateLimit(clientIp(req), RATE_LIMIT, 'exactWalkMax'))) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    const parsed = parseExactWalkMaxQuery(req.query, new Date());
    if ('error' in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }

    const start = Date.now();
    let dayMs = 0;
    let matrixMs = 0;
    const stageMs: Record<ScanStage, number> = { pick: 0, rides: 0, journeys: 0 };
    try {
      const body = await findExactWalkMax(parsed, {
        timed: (stage, run) => {
          const t0 = performance.now();
          try {
            return run();
          } finally {
            stageMs[stage] = Math.round((performance.now() - t0) * 10) / 10;
          }
        },
        day: async (serviceDate) => {
          const t0 = Date.now();
          try {
            return await scanDay(serviceDate);
          } finally {
            dayMs = Date.now() - t0;
          }
        },
        measure: async (origins, destinations) => {
          const t0 = Date.now();
          try {
            return await measureWalks(origins, destinations);
          } finally {
            matrixMs = Math.max(matrixMs, Date.now() - t0);
          }
        },
      });
      if (body === null) {
        res.status(503).json({ error: 'timetable unavailable' });
        return;
      }
      const totalMs = Date.now() - start;
      logExactWalkMax({
        dayMs,
        matrixMs,
        scanMs: totalMs - dayMs - matrixMs,
        pickMs: stageMs.pick,
        ridesMs: stageMs.rides,
        journeysMs: stageMs.journeys,
        transfers: parsed.transfers,
        candidates: body.candidates.length,
        ...body.stats,
      });
      res.json(body);
    } catch (e) {
      const timedOut = e instanceof UpstreamError && e.kind === 'timeout';
      res
        .status(timedOut ? 504 : 502)
        .json({ error: timedOut ? 'upstream timeout' : 'upstream error' });
    }
  }),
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
