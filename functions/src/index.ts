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
import { toPlaceLocation, toPlaceSuggestions } from './places-response';
import { checkRateLimit, RATE_LIMIT, WALK_RATE_LIMIT } from './rate-limiter';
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
import { parsePoint, type LatLng } from './geo';
import { clientIp, queryParam } from './request';
import { withRequestLatency } from './request-latency';
import { callUpstream, fetchUpstream, UPSTREAM_FAILED, UpstreamError } from './upstream';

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

const mapsKeySecret = defineSecret('GOOGLE_MAPS_API_KEY');
const rateLimitHmacKeySecret = defineSecret('RATE_LIMIT_HMAC_KEY');

function getMapsApiKey(): string {
  if (process.env.FUNCTIONS_EMULATOR === 'true') {
    return process.env.GOOGLE_MAPS_API_KEY ?? '';
  }
  return mapsKeySecret.value();
}

const PLACES_AUTOCOMPLETE_NEW_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const PLACES_DETAILS_NEW_BASE = 'https://places.googleapis.com/v1/places';
const PLACES_BIAS_RADIUS_M = 50000;

const ROUTES_COMPUTE_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const ROUTES_FIELD_MASK = 'routes.polyline.encodedPolyline,routes.distanceMeters,routes.duration';

const ROUTES_MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
const ROUTES_MATRIX_FIELD_MASK = 'originIndex,destinationIndex,duration,distanceMeters';
export const MATRIX_MAX_ELEMENTS = 25;

function parseWaypoint(value: string | undefined): { latitude: number; longitude: number } | null {
  const point = parsePoint(value);
  return point === null ? null : toWaypoint(point);
}

export function buildRoutesWalkBody(
  start: { latitude: number; longitude: number },
  goal: { latitude: number; longitude: number },
): string {
  return JSON.stringify({
    origin: { location: { latLng: start } },
    destination: { location: { latLng: goal } },
    travelMode: 'WALK',
  });
}

export function parseLatLngList(
  value: string | undefined,
): { latitude: number; longitude: number }[] | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const out: { latitude: number; longitude: number }[] = [];
  for (const part of value.split(';')) {
    const point = parseWaypoint(part);
    if (!point) return null;
    out.push(point);
  }
  return out.length > 0 ? out : null;
}

export function matrixElementCount(originCount: number, destinationCount: number): number {
  return originCount * destinationCount;
}

export function buildRoutesMatrixBody(
  origins: { latitude: number; longitude: number }[],
  destinations: { latitude: number; longitude: number }[],
): string {
  return JSON.stringify({
    origins: origins.map((latLng) => ({
      waypoint: { location: { latLng } },
    })),
    destinations: destinations.map((latLng) => ({
      waypoint: { location: { latLng } },
    })),
    travelMode: 'WALK',
  });
}

const COORD_KEY_DECIMALS = 5;

function roundCoordKey(n: number): number {
  const factor = 10 ** COORD_KEY_DECIMALS;
  return Math.round(n * factor) / factor;
}

function coordKey(p: { latitude: number; longitude: number }): string {
  return `${roundCoordKey(p.latitude)},${roundCoordKey(p.longitude)}`;
}

function walkCacheKey(
  start: { latitude: number; longitude: number },
  goal: { latitude: number; longitude: number },
): string {
  return `routes-walk:${coordKey(start)};${coordKey(goal)}`;
}

function matrixCacheKey(
  origins: { latitude: number; longitude: number }[],
  destinations: { latitude: number; longitude: number }[],
): string {
  return `routes-matrix:${origins.map(coordKey).join(';')}|${destinations.map(coordKey).join(';')}`;
}

function isRoutesWalkSuccessBody(data: unknown): boolean {
  const record = asRecord(data);
  return record?.['error'] == null || record['routes'] != null;
}

function isRoutesMatrixSuccessBody(data: unknown): data is unknown[] {
  return Array.isArray(data);
}

function parseLatLon(
  query: Record<string, unknown>,
): { latitude: number; longitude: number } | undefined {
  const lat = Number(queryParam(query, 'lat'));
  const lon = Number(queryParam(query, 'lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  return { latitude: lat, longitude: lon };
}

function buildLocationBias(
  query: Record<string, unknown>,
): { circle: { center: { latitude: number; longitude: number }; radius: number } } | undefined {
  const center = parseLatLon(query);
  if (!center) return undefined;
  return { circle: { center, radius: PLACES_BIAS_RADIUS_M } };
}

export const placesProxy = onRequest(
  { secrets: [mapsKeySecret, rateLimitHmacKeySecret] },
  withRequestLatency('placesProxy', async (req, res) => {
    if (handleCors(req, res)) return;

    if (!(await verifyAppCheck(req, res, { endpoint: 'placesProxy' }))) return;

    if (!(await checkRateLimit(clientIp(req)))) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    const action = queryParam(req.query, 'action');

    if (action === 'autocomplete') {
      const input = queryParam(req.query, 'input');
      const language = queryParam(req.query, 'language') ?? 'ja';
      const components = queryParam(req.query, 'components') ?? 'country:jp';
      if (input === undefined || input === '') {
        res.status(400).json({ error: 'input is required' });
        return;
      }
      const regionCodes = components
        .split('|')
        .map((c) => c.trim())
        .filter((c) => c.startsWith('country:'))
        .map((c) => c.slice('country:'.length).toLowerCase())
        .filter((c) => c.length > 0);

      const locationBias = buildLocationBias(req.query);
      const origin = parseLatLon(req.query);

      const data = await fetchUpstream(
        res,
        'placesProxy.autocomplete',
        'places',
        PLACES_AUTOCOMPLETE_NEW_URL,
        'POST',
        {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': getMapsApiKey(),
        },
        JSON.stringify({
          input,
          languageCode: language,
          ...(regionCodes.length > 0 ? { includedRegionCodes: regionCodes } : {}),
          ...(locationBias ? { locationBias } : {}),
          ...(origin ? { origin } : {}),
        }),
      );
      if (data === UPSTREAM_FAILED) return;
      const places = toPlaceSuggestions(data);
      if (places === null) {
        res.status(502).json(data);
        return;
      }
      res.json({ places });
      return;
    }

    if (action === 'details') {
      const placeId = queryParam(req.query, 'place_id');
      if (placeId === undefined || placeId === '') {
        res.status(400).json({ error: 'place_id is required' });
        return;
      }
      const data = await fetchUpstream(
        res,
        'placesProxy.details',
        'places',
        `${PLACES_DETAILS_NEW_BASE}/${encodeURIComponent(placeId)}`,
        'GET',
        {
          'X-Goog-Api-Key': getMapsApiKey(),
          'X-Goog-FieldMask': 'location',
        },
      );
      if (data === UPSTREAM_FAILED) return;
      res.json({ location: toPlaceLocation(data) });
      return;
    }

    res.status(400).json({ error: 'action must be autocomplete or details' });
  }),
);

export const googleWalkProxy = onRequest(
  { secrets: [mapsKeySecret, rateLimitHmacKeySecret] },
  withRequestLatency('googleWalkProxy', async (req, res) => {
    if (handleCors(req, res)) return;

    if (!(await verifyAppCheck(req, res, { endpoint: 'googleWalkProxy' }))) return;

    if (!(await checkRateLimit(clientIp(req), WALK_RATE_LIMIT))) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    const start = parseWaypoint(queryParam(req.query, 'start'));
    const goal = parseWaypoint(queryParam(req.query, 'goal'));

    if (!start || !goal) {
      res.status(400).json({ error: "start and goal are required as 'lat,lng'" });
      return;
    }

    const data = await fetchUpstream(
      res,
      'googleWalkProxy',
      'routes-walk',
      ROUTES_COMPUTE_URL,
      'POST',
      {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': getMapsApiKey(),
        'X-Goog-FieldMask': ROUTES_FIELD_MASK,
      },
      buildRoutesWalkBody(start, goal),
      isRoutesWalkSuccessBody,
      walkCacheKey(start, goal),
    );
    if (data === UPSTREAM_FAILED) return;

    if (!isRoutesWalkSuccessBody(data)) {
      console.error(
        '[googleWalkProxy] Routes API error:',
        JSON.stringify(asRecord(data)?.['error']),
      );
      res.status(502).json(data);
      return;
    }

    res.json(data);
  }),
);

export const googleWalkMatrixProxy = onRequest(
  { secrets: [mapsKeySecret, rateLimitHmacKeySecret] },
  withRequestLatency('googleWalkMatrixProxy', async (req, res) => {
    if (handleCors(req, res)) return;

    if (!(await verifyAppCheck(req, res, { endpoint: 'googleWalkMatrixProxy' }))) return;

    if (!(await checkRateLimit(clientIp(req), WALK_RATE_LIMIT))) {
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    const origins = parseLatLngList(queryParam(req.query, 'origins'));
    const destinations = parseLatLngList(queryParam(req.query, 'destinations'));

    if (!origins || !destinations) {
      res.status(400).json({
        error: "origins and destinations are required as ';'-separated 'lat,lng'",
      });
      return;
    }

    const elements = matrixElementCount(origins.length, destinations.length);
    if (elements > MATRIX_MAX_ELEMENTS) {
      res.status(400).json({
        error: `too many elements: ${elements} > ${MATRIX_MAX_ELEMENTS}`,
      });
      return;
    }

    const data = await fetchUpstream(
      res,
      'googleWalkMatrixProxy',
      'routes-matrix',
      ROUTES_MATRIX_URL,
      'POST',
      {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': getMapsApiKey(),
        'X-Goog-FieldMask': ROUTES_MATRIX_FIELD_MASK,
      },
      buildRoutesMatrixBody(origins, destinations),
      isRoutesMatrixSuccessBody,
      matrixCacheKey(origins, destinations),
    );
    if (data === UPSTREAM_FAILED) return;

    if (!isRoutesMatrixSuccessBody(data)) {
      const record = asRecord(data);
      console.error(
        '[googleWalkMatrixProxy] Routes API non-array response:',
        JSON.stringify(record?.['error'] ?? data),
      );
      res.status(502).json(data);
      return;
    }

    res.json(data);
  }),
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

const toWaypoint = ({ lat, lng }: LatLng) => ({ latitude: lat, longitude: lng });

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
  { secrets: [mapsKeySecret, rateLimitHmacKeySecret], memory: '1GiB' },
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
