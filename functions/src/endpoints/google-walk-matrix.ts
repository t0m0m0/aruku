import { verifyAppCheck } from '../app-check';
import { handleCors } from '../cors';
import {
  buildRoutesMatrixBody,
  isRoutesMatrixSuccessBody,
  MATRIX_MAX_ELEMENTS,
  matrixCacheKey,
  matrixElementCount,
  parseLatLngList,
  ROUTES_MATRIX_FIELD_MASK,
  ROUTES_MATRIX_URL,
} from '../google-routes';
import { asRecord } from '../json';
import { getMapsApiKey } from '../params';
import { checkRateLimit, WALK_RATE_LIMIT } from '../rate-limiter';
import { clientIp, queryParam } from '../request';
import { withRequestLatency } from '../request-latency';
import { fetchUpstream, UPSTREAM_FAILED } from '../upstream';

export const handleGoogleWalkMatrix = withRequestLatency(
  'googleWalkMatrixProxy',
  async (req, res) => {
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
  },
);
