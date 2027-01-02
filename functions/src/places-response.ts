import { asRecord } from './json';

export interface PlaceSuggestion {
  placeId: string;
  name: string;
  address: string;
  distanceMeters?: number;
}

export interface PlaceLocation {
  lat: number;
  lng: number;
}

export function toPlaceSuggestions(raw: unknown): PlaceSuggestion[] | null {
  const body = asRecord(raw);
  if (!body || body['error'] != null) return null;

  const suggestions = body['suggestions'];
  if (!Array.isArray(suggestions)) return [];
  return suggestions.flatMap((entry) => toPlaceSuggestion(asRecord(entry)?.['placePrediction']));
}

function toPlaceSuggestion(raw: unknown): PlaceSuggestion[] {
  const prediction = asRecord(raw);
  const placeId = prediction?.['placeId'];
  if (!prediction || typeof placeId !== 'string') return [];

  const structured = asRecord(prediction['structuredFormat']);
  const distanceMeters = prediction['distanceMeters'];
  return [
    {
      placeId,
      name: textOf(structured?.['mainText']) ?? textOf(prediction['text']) ?? '',
      address: textOf(structured?.['secondaryText']) ?? '',
      ...(typeof distanceMeters === 'number' ? { distanceMeters } : {}),
    },
  ];
}

function textOf(raw: unknown): string | undefined {
  const text = asRecord(raw)?.['text'];
  return typeof text === 'string' ? text : undefined;
}

export function toPlaceLocation(raw: unknown): PlaceLocation | null {
  const location = asRecord(asRecord(raw)?.['location']);
  const lat = location?.['latitude'];
  const lng = location?.['longitude'];
  return typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;
}
