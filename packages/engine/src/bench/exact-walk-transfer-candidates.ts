import { isRecord, type JsonMap } from '../json';
import {
  toRide,
  walk,
  walkSegment,
  withEndWalks,
  type ExactWalkEnds,
} from '../services/exact-walk-candidates';
import type { RouteCandidate } from '../services/hybrid-route-selector';

export function exactWalkTransferCandidates(body: JsonMap, ends: ExactWalkEnds): RouteCandidate[] {
  const raw = body['transferCandidates'];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c) => {
    const candidate = toTransferCandidate(c, ends);
    return candidate === null ? [] : [candidate];
  });
}

function toTransferCandidate(raw: unknown, ends: ExactWalkEnds): RouteCandidate | null {
  if (!isRecord(raw)) return null;
  const legs = raw['legs'];
  const sameStation = raw['sameStation'];
  if (!Array.isArray(legs) || legs.length !== 2 || typeof sameStation !== 'boolean') return null;
  const first = toRide(legs[0]);
  const second = toRide(legs[1]);
  const access = walk(raw['accessWalk']);
  const transfer = walk(raw['transferWalk']);
  const egress = walk(raw['egressWalk']);
  if (
    first === null ||
    second === null ||
    access === null ||
    transfer === null ||
    egress === null
  ) {
    return null;
  }
  const between = sameStation
    ? []
    : [
        walkSegment(
          first.alight.coord,
          second.board.coord,
          first.alight.name,
          second.board.name,
          transfer,
        ),
      ];
  return withEndWalks(
    ends,
    access,
    first,
    [first.segment, ...between, second.segment],
    second,
    egress,
  );
}
