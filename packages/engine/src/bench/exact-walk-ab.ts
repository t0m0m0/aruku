import { SegmentType } from '../models/route-plan';
import type { CandidateMeasurer, Selection } from '../services/candidate-measurer';
import type { RouteCandidate } from '../services/hybrid-route-selector';
import { BestEffortLedger, EnrichLatencyLedger } from '../services/route-diagnostics';
import type { WalkLegCache } from '../services/search-session';
import type { SearchVariant, VariantInput, VariantOutcome } from '../services/search-variant';
import type { TransitApiClient, TransitApiClientInit } from '../services/transit-api-client';
import { startedStopwatch } from '../stopwatch';
import { exactWalkTransferCandidates } from './exact-walk-transfer-candidates';
import { ReplayingTransitApiClient } from './replaying-transit-api-client';

export interface ExactWalkAbMeasurements {
  readonly walkA: number;
  readonly walkB: number;
  readonly walkBPrime: number;
  readonly transferCandidates: number;
  readonly transferDropped: number;
  readonly transferWon: boolean;
  readonly collapseB: boolean;
  readonly abMs: number;
}

export class ExactWalkAb implements SearchVariant {
  constructor(private readonly onMeasured: (measured: ExactWalkAbMeasurements) => void) {}

  private api: ReplayingTransitApiClient | null = null;

  createApi(init: TransitApiClientInit): TransitApiClient {
    this.api = new ReplayingTransitApiClient(init);
    return this.api;
  }

  async compare(x: VariantInput): Promise<VariantOutcome> {
    const { measurer, diag, session, metrics, budgetMin, departureAt } = x;
    const { provenance } = session;
    const reselect = (from: RouteCandidate[], rejected?: Set<RouteCandidate>): Promise<Selection> =>
      measurer.selectAndEnrich(from, budgetMin, departureAt, {
        origin: x.origin,
        goal: x.goal,
        session,
        enrichLedger: new EnrichLatencyLedger(),
        bestEffortLedger: new BestEffortLedger(),
        bus: x.bus,
        rejected,
      });

    const walkA = x.selected.enriched.walkMinutes;
    const finalizeASw = startedStopwatch();
    await measurer.finalizeStationNames(x.selected.enriched, departureAt);
    metrics.finalizeMs = finalizeASw.elapsedMilliseconds;

    const abSw = startedStopwatch();
    const exact = await x.takeExact();
    const transfers = new Set(
      exact.body === null ? [] : exactWalkTransferCandidates(exact.body, exact.ends),
    );
    for (const c of transfers) {
      diag.log(() => `exact transfer: ${diag.candLine(c, budgetMin, departureAt)}`);
    }
    this.api?.startReplay();
    let selected = await reselect([...x.pool, ...exact.candidates]);
    const walkB = selected.enriched.walkMinutes;
    metrics.exactWon = provenance.exact.has(selected.chosen);
    const collapseB = metrics.exactWon ? x.isCollapse(selected.chosen) : x.collapse;

    let walkBPrime = walkB;
    let transferWon = false;
    const measurable = await withMeasuredTransferWalks(measurer, [...transfers], session.walkCache);
    let transferDropped = transfers.size - measurable.length;
    if (measurable.length > 0) {
      const rejected = new Set<RouteCandidate>();
      selected = await reselect([selected.chosen, ...measurable], rejected);
      walkBPrime = selected.enriched.walkMinutes;
      transferWon = transfers.has(selected.chosen);
      transferDropped += [...rejected].filter((c) => transfers.has(c)).length;
    }
    const finalSelected = selected;
    diag.log(
      () =>
        `A/B: walkA=${walkA}m walkB=${walkB}m walkBPrime=${walkBPrime}m ` +
        `B'=${diag.candLine(finalSelected.enriched, budgetMin, departureAt)}`,
    );
    const named = await measurer.finalizeStationNames(selected.enriched, departureAt);
    this.onMeasured({
      walkA,
      walkB,
      walkBPrime,
      transferCandidates: metrics.exactCandidates < 0 ? -1 : transfers.size,
      transferDropped,
      transferWon,
      collapseB,
      abMs: abSw.elapsedMilliseconds,
    });
    return { selected, named };
  }
}

async function withMeasuredTransferWalks(
  measurer: CandidateMeasurer,
  candidates: RouteCandidate[],
  walkCache: WalkLegCache,
): Promise<RouteCandidate[]> {
  const measured = await Promise.all(
    candidates.map(async (c) => {
      const walks = c.segments.filter(
        (s, i, segs) =>
          s.type === SegmentType.walk &&
          i > 0 &&
          i < segs.length - 1 &&
          segs[i - 1].type !== SegmentType.walk &&
          segs[i + 1].type !== SegmentType.walk,
      );
      const legs = await Promise.all(
        walks.map((s) =>
          measurer.tryWalk(s.polyline[0], s.polyline[1], s.fromName, s.toName, walkCache),
        ),
      );
      return legs.every((leg) => leg !== null);
    }),
  );
  return candidates.filter((_, i) => measured[i]);
}
