import type { RouteSearchMetrics } from '@aruku/engine/services/route-diagnostics';

import type { AppCheckTokenProvider } from '../http/app-check-http-client';
import { requireUsableBase } from '../http/base-url';
import type { Fetch } from '../http/fetch-http-client';
import { classifyRouteError } from '../state/route-error';

export type ClientErrorSource = 'window_error' | 'unhandled_rejection' | 'route_search';

type MetricFields = Readonly<Record<string, number | boolean>>;

export type ClientLogEvent =
  | { readonly event: 'route_metrics'; readonly metrics: MetricFields }
  | {
      readonly event: 'client_error';
      readonly source: ClientErrorSource;
      readonly kind: string;
      readonly name: string;
      readonly message: string;
    };

export interface ClientLog {
  send(event: ClientLogEvent): Promise<void>;
}

const silentClientLog: ClientLog = {
  send: () => Promise.resolve(),
};

export interface ClientLogOptions {
  readonly endpoint: URL;
  readonly tokenProvider: AppCheckTokenProvider;
  readonly fetch?: Fetch;
  readonly errorLimit?: number;
}

const defaultErrorLimit = 10;

export function createClientLog(options: ClientLogOptions): ClientLog {
  const fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const errorLimit = options.errorLimit ?? defaultErrorLimit;
  let errorsSent = 0;

  async function deliver(event: ClientLogEvent): Promise<void> {
    const token = await options.tokenProvider();
    if (token === null) return;
    await fetch(options.endpoint.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': token },
      body: JSON.stringify(event),
      keepalive: true,
    });
  }

  return {
    async send(event) {
      if (event.event === 'client_error') {
        if (errorsSent >= errorLimit) return;
        errorsSent += 1;
      }
      await deliver(event).catch(() => undefined);
    },
  };
}

export interface AppClientLogOptions {
  readonly production: boolean;
  readonly proxyBaseUrl: string;
  readonly tokenProvider: AppCheckTokenProvider;
  readonly fetch?: Fetch;
}

export function createAppClientLog(options: AppClientLogOptions): ClientLog {
  if (!options.production) return silentClientLog;
  requireUsableBase(options.proxyBaseUrl, 'VITE_PROXY_BASE_URL', 'createAppClientLog');
  return createClientLog({
    endpoint: new URL(`${options.proxyBaseUrl.replace(/\/+$/, '')}/clientLog`),
    tokenProvider: options.tokenProvider,
    fetch: options.fetch,
  });
}

type EventOf<E extends ClientLogEvent['event']> = Extract<ClientLogEvent, { readonly event: E }>;

export function routeMetricsEvent(metrics: RouteSearchMetrics): EventOf<'route_metrics'> {
  const fields: Record<string, number | boolean> = {
    httpRoundTrips: metrics.httpRoundTrips,
    coveredBase: metrics.coveredBase,
  };
  for (const [key, value] of Object.entries(metrics)) {
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      fields[key] = value;
    }
  }
  return { event: 'route_metrics', metrics: fields };
}

const maxMessageLength = 500;

export function clientErrorEvent(
  source: ClientErrorSource,
  error: unknown,
): EventOf<'client_error'> {
  const isError = error instanceof Error;
  const message = isError ? error.message : typeof error === 'string' ? error : '';
  return {
    event: 'client_error',
    source,
    kind: source === 'route_search' ? classifyRouteError(error) : 'unknown',
    name: isError ? error.name : typeof error,
    message: message.slice(0, maxMessageLength),
  };
}
