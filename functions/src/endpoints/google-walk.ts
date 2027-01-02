import { verifyAppCheck } from '../app-check';
import { handleCors } from '../cors';
import {
  buildRoutesWalkBody,
  isRoutesWalkSuccessBody,
  parseWaypoint,
  ROUTES_COMPUTE_URL,
  ROUTES_FIELD_MASK,
  walkCacheKey,
} from '../google-routes';
import { asRecord } from '../json';
import { getMapsApiKey } from '../params';
import { checkRateLimit, WALK_RATE_LIMIT } from '../rate-limiter';
import { clientIp, queryParam } from '../request';
import { withRequestLatency } from '../request-latency';
import { fetchUpstream, UPSTREAM_FAILED } from '../upstream';

export const handleGoogleWalk = withRequestLatency('googleWalkProxy', async (req, res) => {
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
    console.error('[googleWalkProxy] Routes API error:', JSON.stringify(asRecord(data)?.['error']));
    res.status(502).json(data);
    return;
  }

  res.json(data);
});
