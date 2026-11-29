import { SearchCanceledException } from '@aruku/engine/services/cancellation';
import type { RouteService } from '@aruku/engine/services/route-service';

import { clientErrorEvent, type ClientLog } from './client-log';

export function reportRouteFailures(inner: RouteService, log: ClientLog): RouteService {
  return {
    async plan(args) {
      try {
        return await inner.plan(args);
      } catch (error) {
        const canceled =
          error instanceof SearchCanceledException || args.cancellation?.isCanceled === true;
        if (!canceled) {
          void log.send(clientErrorEvent('route_search', error));
        }
        throw error;
      }
    },
  };
}

export function installErrorReporting(target: EventTarget, log: ClientLog): () => void {
  const onError = (event: Event): void => {
    if (!(event instanceof ErrorEvent)) return;
    const thrown: unknown = event.error;
    void log.send(clientErrorEvent('window_error', thrown ?? event.message));
  };
  const onRejection = (event: Event): void => {
    const reason = 'reason' in event ? event.reason : undefined;
    void log.send(clientErrorEvent('unhandled_rejection', reason));
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
