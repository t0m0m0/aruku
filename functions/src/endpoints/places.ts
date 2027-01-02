import { verifyAppCheck } from '../app-check';
import { handleCors } from '../cors';
import type { Waypoint } from '../google-routes';
import { getMapsApiKey } from '../params';
import { toPlaceLocation, toPlaceSuggestions } from '../places-response';
import { checkRateLimit } from '../rate-limiter';
import { clientIp, queryParam } from '../request';
import { withRequestLatency } from '../request-latency';
import { fetchUpstream, UPSTREAM_FAILED } from '../upstream';

const PLACES_AUTOCOMPLETE_NEW_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const PLACES_DETAILS_NEW_BASE = 'https://places.googleapis.com/v1/places';
const PLACES_BIAS_RADIUS_M = 50000;

function parseLatLon(query: Record<string, unknown>): Waypoint | undefined {
  const lat = Number(queryParam(query, 'lat'));
  const lon = Number(queryParam(query, 'lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  return { latitude: lat, longitude: lon };
}

function buildLocationBias(
  query: Record<string, unknown>,
): { circle: { center: Waypoint; radius: number } } | undefined {
  const center = parseLatLon(query);
  if (!center) return undefined;
  return { circle: { center, radius: PLACES_BIAS_RADIUS_M } };
}

export const handlePlaces = withRequestLatency('placesProxy', async (req, res) => {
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
});
