import type { GeoPoint } from '../models/geo-point';
import { SearchCanceledException } from '../services/cancellation';
import type { HttpClient, HttpResponse } from '../services/http-client';
import { TransitApiClient, type RequestOptions } from '../services/transit-api-client';

export class ReplayingTransitApiClient extends TransitApiClient {
  private readonly recorded = new Map<string, Promise<HttpResponse>>();
  private replaying = false;

  startReplay(): void {
    this.replaying = true;
  }

  protected override getOrTimeout(
    client: HttpClient | null,
    uri: URL,
    options: RequestOptions,
  ): Promise<HttpResponse> {
    const key = uri.href;
    const replayed = this.replaying ? this.recorded.get(key) : undefined;
    if (replayed !== undefined) {
      this.cancellation?.throwIfCanceled();
      return replayed;
    }
    const outcome = super.getOrTimeout(client, uri, options);
    outcome.then(
      () => this.recorded.set(key, outcome),
      (error: unknown) => {
        if (!(error instanceof SearchCanceledException)) this.recorded.set(key, outcome);
      },
    );
    return outcome;
  }

  protected override exactWalkMaxParams(
    origin: GeoPoint,
    goal: GeoPoint,
    departureAt: Date,
    budgetMin: number,
  ): Record<string, string> {
    return {
      ...super.exactWalkMaxParams(origin, goal, departureAt, budgetMin),
      transfers: '1',
    };
  }
}
