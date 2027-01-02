import type { JsonMap } from '../json';
import type { GeoPoint } from '../models/geo-point';
import type { CandidateMeasurer, Selection } from './candidate-measurer';
import type { ExactWalkEnds } from './exact-walk-candidates';
import type { RouteCandidate } from './hybrid-route-selector';
import type { RouteDiagnostics, RouteSearchMetrics } from './route-diagnostics';
import type { LastResortBus, SearchSession } from './search-session';
import type { TransitApiClient, TransitApiClientInit } from './transit-api-client';

export interface ExactTake {
  readonly candidates: RouteCandidate[];
  readonly body: JsonMap | null;
  readonly ends: ExactWalkEnds;
}

export interface VariantInput {
  readonly measurer: CandidateMeasurer;
  readonly diag: RouteDiagnostics;
  readonly session: SearchSession;
  readonly bus: LastResortBus;
  readonly origin: GeoPoint;
  readonly goal: GeoPoint;
  readonly budgetMin: number;
  readonly departureAt: Date;
  readonly metrics: RouteSearchMetrics;
  readonly selected: Selection;
  readonly pool: readonly RouteCandidate[];
  readonly collapse: boolean;
  readonly takeExact: () => Promise<ExactTake>;
  readonly isCollapse: (chosen: RouteCandidate) => boolean;
}

export interface VariantOutcome {
  readonly selected: Selection;
  readonly named: RouteCandidate;
}

export interface SearchVariant {
  createApi(init: TransitApiClientInit): TransitApiClient;
  compare(input: VariantInput): Promise<VariantOutcome>;
}
