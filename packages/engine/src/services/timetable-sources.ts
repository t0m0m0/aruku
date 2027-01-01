import type { TimetableSource } from '../models/route-plan';

export function keepNewestSources(
  byFeed: Map<string, TimetableSource>,
  sources: readonly TimetableSource[],
): void {
  for (const source of sources) {
    const seen = byFeed.get(source.feedId);
    if (seen === undefined || seen.fetchedAt.getTime() < source.fetchedAt.getTime()) {
      byFeed.set(source.feedId, source);
    }
  }
}

export function mergeTimetableSources(...lists: (readonly TimetableSource[])[]): TimetableSource[] {
  const byFeed = new Map<string, TimetableSource>();
  for (const sources of lists) keepNewestSources(byFeed, sources);
  return [...byFeed.values()];
}
