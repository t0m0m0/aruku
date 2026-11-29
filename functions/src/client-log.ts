import { isRecord } from './json';

export const CLIENT_LOG_MAX_BYTES = 8 * 1024;

const MAX_METRIC_FIELDS = 128;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const LABEL = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const MAX_MESSAGE_LENGTH = 200;

const CLIENT_ERROR_SOURCES = ['window_error', 'unhandled_rejection', 'route_search'] as const;
export type ClientErrorSource = (typeof CLIENT_ERROR_SOURCES)[number];

export type ClientLogEntry =
  | { event: 'route_metrics'; metrics: Record<string, number | boolean> }
  | {
      event: 'client_error';
      source: ClientErrorSource;
      kind: string;
      name: string;
      message: string;
    };

type Parsed = ClientLogEntry | { error: string };

export function parseClientLog(body: unknown): Parsed {
  if (!isRecord(body)) return { error: 'body must be a JSON object' };
  switch (body['event']) {
    case 'route_metrics':
      return parseRouteMetrics(body['metrics']);
    case 'client_error':
      return parseClientError(body);
    default:
      return { error: 'unknown event' };
  }
}

function parseRouteMetrics(value: unknown): Parsed {
  if (!isRecord(value)) return { error: 'metrics must be a JSON object' };
  const metrics: Record<string, number | boolean> = {};
  let count = 0;
  for (const [key, field] of Object.entries(value)) {
    if (count >= MAX_METRIC_FIELDS) break;
    if (!FIELD_NAME.test(key)) continue;
    if (typeof field === 'boolean' || (typeof field === 'number' && Number.isFinite(field))) {
      metrics[key] = field;
      count += 1;
    }
  }
  return { event: 'route_metrics', metrics };
}

function parseClientError(body: Record<string, unknown>): Parsed {
  const source = CLIENT_ERROR_SOURCES.find((s) => s === body['source']);
  if (source === undefined) return { error: 'unknown source' };
  const message = body['message'];
  return {
    event: 'client_error',
    source,
    kind: label(body['kind']),
    name: label(body['name']),
    message: typeof message === 'string' ? redactClientMessage(message) : '',
  };
}

function label(value: unknown): string {
  return typeof value === 'string' && LABEL.test(value) ? value : 'unknown';
}

export function redactClientMessage(text: string): string {
  return text
    .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g, '<url>')
    .replace(/[^\x20-\x7E]+/g, '<text>')
    .replace(/\d+(?:[.,:/-]\d+)*/g, '<n>')
    .slice(0, MAX_MESSAGE_LENGTH);
}
