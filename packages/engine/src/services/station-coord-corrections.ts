import { coordKey, GeoPoint } from '../models/geo-point';
import { stationCoordTable } from './station-coord-table';

const correctedByRawCoord = new Map<string, GeoPoint>(
  stationCoordTable.map((r) => [
    coordKey({ lat: r.from[0], lng: r.from[1] }),
    new GeoPoint(r.to[0], r.to[1]),
  ]),
);

export function correctStationCoord(p: GeoPoint): GeoPoint | null {
  return correctedByRawCoord.get(coordKey(p)) ?? null;
}
