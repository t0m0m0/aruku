import { parsePoint, type LatLng } from './geo';
import { asRecord } from './json';

export const ROUTES_COMPUTE_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
export const ROUTES_FIELD_MASK =
  'routes.polyline.encodedPolyline,routes.distanceMeters,routes.duration';

export const ROUTES_MATRIX_URL =
  'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
export const ROUTES_MATRIX_FIELD_MASK = 'originIndex,destinationIndex,duration,distanceMeters';
export const MATRIX_MAX_ELEMENTS = 25;

export interface Waypoint {
  latitude: number;
  longitude: number;
}

export const toWaypoint = ({ lat, lng }: LatLng): Waypoint => ({ latitude: lat, longitude: lng });

export function parseWaypoint(value: string | undefined): Waypoint | null {
  const point = parsePoint(value);
  return point === null ? null : toWaypoint(point);
}

export function buildRoutesWalkBody(start: Waypoint, goal: Waypoint): string {
  return JSON.stringify({
    origin: { location: { latLng: start } },
    destination: { location: { latLng: goal } },
    travelMode: 'WALK',
  });
}

export function parseLatLngList(value: string | undefined): Waypoint[] | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const out: Waypoint[] = [];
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

export function buildRoutesMatrixBody(origins: Waypoint[], destinations: Waypoint[]): string {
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

function coordKey(p: Waypoint): string {
  return `${roundCoordKey(p.latitude)},${roundCoordKey(p.longitude)}`;
}

export function walkCacheKey(start: Waypoint, goal: Waypoint): string {
  return `routes-walk:${coordKey(start)};${coordKey(goal)}`;
}

export function matrixCacheKey(origins: Waypoint[], destinations: Waypoint[]): string {
  return `routes-matrix:${origins.map(coordKey).join(';')}|${destinations.map(coordKey).join(';')}`;
}

export function isRoutesWalkSuccessBody(data: unknown): boolean {
  const record = asRecord(data);
  return record?.['error'] == null || record['routes'] != null;
}

export function isRoutesMatrixSuccessBody(data: unknown): data is unknown[] {
  return Array.isArray(data);
}
