import { isRecord } from '@aruku/engine/json';
import { GeoPoint } from '@aruku/engine/models/geo-point';
import { TimeoutException } from '@aruku/engine/services/http-client';

import { requireUsableBase } from '../http/base-url';
import type { AbortableHttpClient } from '../http/http';
import type { PlacePrediction } from './place-prediction';

export class PlacesException extends Error {
  constructor(readonly status: string) {
    super(`PlacesException(${status})`);
    this.name = 'PlacesException';
  }
}

export interface PlacesService {
  autocomplete(
    query: string,
    bias?: GeoPoint | null,
    signal?: AbortSignal,
  ): Promise<PlacePrediction[]>;

  fetchLatLng(placeId: string): Promise<GeoPoint | null>;

  close(): void;
}

export interface GooglePlacesServiceOptions {
  readonly client: AbortableHttpClient;
  readonly proxyBaseUrl: string;
}

export class GooglePlacesService implements PlacesService {
  constructor(options: GooglePlacesServiceOptions) {
    requireUsableBase(options.proxyBaseUrl, 'VITE_PROXY_BASE_URL', 'GooglePlacesService');
    this.client = options.client;
    this.proxyBaseUrl = options.proxyBaseUrl.replace(/\/+$/, '');
  }

  private readonly client: AbortableHttpClient;
  private readonly proxyBaseUrl: string;

  async autocomplete(
    query: string,
    bias: GeoPoint | null = null,
    signal?: AbortSignal,
  ): Promise<PlacePrediction[]> {
    const url = this.endpoint({
      action: 'autocomplete',
      input: query,
      language: 'ja',
      components: 'country:jp',
      ...(bias !== null ? { lat: `${bias.lat}`, lon: `${bias.lng}` } : {}),
    });

    const body = await this.getJson(url, signal);
    const suggestions = body['places'];
    if (!Array.isArray(suggestions)) throw new PlacesException('UNREADABLE');
    return suggestions.map(toPrediction);
  }

  async fetchLatLng(placeId: string): Promise<GeoPoint | null> {
    const url = this.endpoint({ action: 'details', place_id: placeId });

    const body = await this.getJson(url);
    const location = body['location'];
    if (!isRecord(location)) return null;
    const { lat, lng } = location;
    return typeof lat === 'number' && typeof lng === 'number' ? new GeoPoint(lat, lng) : null;
  }

  close(): void {
    this.client.close();
  }

  private endpoint(params: Record<string, string>): URL {
    const url = new URL(`${this.proxyBaseUrl}/placesProxy`);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    return url;
  }

  private async getJson(url: URL, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let response;
    try {
      response = await this.client.get(url, signal === undefined ? {} : { signal });
    } catch (error) {
      if (error instanceof TimeoutException) {
        throw new PlacesException('TIMEOUT');
      }
      throw error;
    }
    if (response.statusCode !== 200) {
      throw new PlacesException(`HTTP ${response.statusCode}`);
    }
    const text = new TextDecoder().decode(response.bodyBytes);
    const body: unknown = JSON.parse(text);
    return isRecord(body) ? body : {};
  }
}

function toPrediction(raw: unknown): PlacePrediction {
  const { placeId, name, address, distanceMeters } = isRecord(raw) ? raw : {};
  return {
    placeId: typeof placeId === 'string' ? placeId : '',
    name: typeof name === 'string' ? name : '',
    address: typeof address === 'string' ? address : '',
    distanceMeters: typeof distanceMeters === 'number' ? Math.trunc(distanceMeters) : null,
  };
}
