import type { DeferredPart } from './shared/deferred-part';

type Preloadable = Pick<DeferredPart<unknown>, 'load'>;

export function preloadParts(parts: readonly Preloadable[]): void {
  whenIdle(() => {
    for (const part of parts) part.load().catch(() => {});
  });
}

function whenIdle(run: () => void): void {
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run);
  } else {
    setTimeout(run, 1);
  }
}
