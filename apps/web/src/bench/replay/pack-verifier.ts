import { SegmentType, type RouteSegment } from '@aruku/engine/models/route-plan';
import { earliestArrival, isComparableOption } from '@aruku/engine/services/candidate-measurer';
import type { PackRide } from '@aruku/engine/services/pack-departures';
import type { TransitApiClient } from '@aruku/engine/services/transit-api-client';
import { parseGuidancePlan, type TransitOption } from '@aruku/engine/services/transit-plan-parser';

export interface PackMismatch {
  readonly line: string;
  readonly pack: PackRide;
  readonly transit: { from: string; to: string; dep: Date; arr: Date };
}

export interface PackVerification {
  readonly packVerifiedLegs: number;
  readonly packMismatchLegs: number;
  readonly packUnverifiedLegs: number;
}

export class PackVerifier {
  constructor(
    private readonly api: TransitApiClient,
    private readonly onMismatch: (mismatch: PackMismatch) => void = () => undefined,
  ) {}

  private readonly pending: Promise<void>[] = [];
  private verified = 0;
  private mismatched = 0;
  private unverified = 0;

  readonly onPackRide = (seg: RouteSegment, boardAt: Date, ride: PackRide): void => {
    this.pending.push(
      this.verify(seg, boardAt, ride).catch(() => {
        this.unverified++;
      }),
    );
  };

  async settle(): Promise<PackVerification> {
    await Promise.all(this.pending);
    return {
      packVerifiedLegs: this.verified,
      packMismatchLegs: this.mismatched,
      packUnverifiedLegs: this.unverified,
    };
  }

  private async verify(seg: RouteSegment, boardAt: Date, pack: PackRide): Promise<void> {
    const body = await this.api.fetchGuidanceAt(
      seg.polyline[0],
      seg.polyline[seg.polyline.length - 1],
      boardAt,
      { allowBus: seg.type === SegmentType.bus, purpose: 'boarding' },
    );
    const sameLine = parseGuidancePlan(body).filter(
      (o) => directRide(o, seg.type)?.line === seg.line && isComparableOption(o, boardAt),
    );
    const leastWalk = Math.min(...sameLine.map(walkMinutes));
    const best = earliestArrival(
      sameLine.filter((o) => walkMinutes(o) === leastWalk),
      boardAt,
    );
    const ride = best === null ? null : directRide(best, seg.type);
    const dep = ride?.depTime ?? null;
    const arr = ride?.arrTime ?? null;
    if (ride === null || dep === null || arr === null) {
      this.unverified++;
      return;
    }
    if (dep.getTime() === pack.dep.getTime() && arr.getTime() === pack.arr.getTime()) {
      this.verified++;
      return;
    }
    this.mismatched++;
    this.onMismatch({
      line: seg.line ?? '',
      pack,
      transit: { from: ride.fromName, to: ride.toName, dep, arr },
    });
  }
}

function directRide(o: TransitOption, type: SegmentType): RouteSegment | null {
  const rides = o.segments.filter((s) => s.type !== SegmentType.walk);
  return rides.length === 1 && rides[0].type === type ? rides[0] : null;
}

const walkMinutes = (o: TransitOption): number =>
  o.segments.filter((s) => s.type === SegmentType.walk).reduce((a, s) => a + s.minutes, 0);
