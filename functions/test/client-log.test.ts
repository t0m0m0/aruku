import { describe, expect, it } from 'vitest';

import { parseClientLog, redactClientMessage } from '../src/client-log';

describe('parseClientLog: route_metrics', () => {
  it('数値と真偽値のフィールドだけを通す', () => {
    const parsed = parseClientLog({
      event: 'route_metrics',
      metrics: {
        guidanceMs: 1234,
        boardSearchActivated: true,
        arrivalWaveOutcome: null,
        boardSearchWalkByRound: [3, 5],
        origin: '35.68,139.76',
        nested: { lat: 35.68 },
      },
    });

    expect(parsed).toEqual({
      event: 'route_metrics',
      metrics: { guidanceMs: 1234, boardSearchActivated: true },
    });
  });

  it('有限でない数は捨てる', () => {
    const parsed = parseClientLog({
      event: 'route_metrics',
      metrics: { a: Number.NaN, b: Number.POSITIVE_INFINITY, c: -1 },
    });

    expect(parsed).toEqual({ event: 'route_metrics', metrics: { c: -1 } });
  });

  it('英数字の名前でないフィールドは捨てる（ログの構造を書き換えさせない）', () => {
    const parsed = parseClientLog({
      event: 'route_metrics',
      metrics: JSON.parse(
        '{"__proto__": 1, "a.b": 2, "with space": 3, "日本語": 4, "1lead": 5, "ok": 6}',
      ) as unknown,
    });

    expect(parsed).toEqual({ event: 'route_metrics', metrics: { ok: 6 } });
  });

  it('フィールドは128個までに切る', () => {
    const metrics = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, i]));

    const parsed = parseClientLog({ event: 'route_metrics', metrics });

    expect('metrics' in parsed && Object.keys(parsed.metrics)).toHaveLength(128);
  });

  it('metrics がオブジェクトでなければ拒む', () => {
    expect(parseClientLog({ event: 'route_metrics', metrics: [1, 2] })).toHaveProperty('error');
    expect(parseClientLog({ event: 'route_metrics' })).toHaveProperty('error');
  });
});

describe('parseClientLog: client_error', () => {
  it('source・kind・name と伏せた message を返す', () => {
    const parsed = parseClientLog({
      event: 'client_error',
      source: 'route_search',
      kind: 'network',
      name: 'ClientException',
      message: 'Request was aborted: https://api.transit.ls8h.com/v1/route?from=35.68,139.76',
    });

    expect(parsed).toEqual({
      event: 'client_error',
      source: 'route_search',
      kind: 'network',
      name: 'ClientException',
      message: 'Request was aborted: <url>',
    });
  });

  it.each(['window_error', 'unhandled_rejection', 'route_search'])(
    'source %s を受け付ける',
    (source) => {
      expect(parseClientLog({ event: 'client_error', source })).toMatchObject({ source });
    },
  );

  it('知らない source は拒む', () => {
    expect(parseClientLog({ event: 'client_error', source: 'other' })).toHaveProperty('error');
  });

  it('kind と name が英数字の短い名前でなければ unknown にする', () => {
    const parsed = parseClientLog({
      event: 'client_error',
      source: 'window_error',
      kind: '渋谷駅',
      name: 'x'.repeat(65),
    });

    expect(parsed).toMatchObject({ kind: 'unknown', name: 'unknown', message: '' });
  });
});

describe('parseClientLog: 形の誤り', () => {
  it.each([
    ['null', null],
    ['配列', []],
    ['文字列', 'route_metrics'],
    ['知らない event', { event: 'other' }],
  ])('%s は拒む', (_name, body) => {
    expect(parseClientLog(body)).toHaveProperty('error');
  });
});

describe('redactClientMessage', () => {
  it('URL を伏せる', () => {
    expect(redactClientMessage('failed http://localhost:5173/a?b=1 then')).toBe(
      'failed <url> then',
    );
  });

  it('座標や時刻のような数字の並びを伏せる', () => {
    expect(redactClientMessage('at 35.681236,139.767125 on 2026-11-29 10:00')).toBe(
      'at <n> on <n> <n>',
    );
  });

  it('ASCII の外の文字（駅名・地名・検索語になり得る）を伏せる', () => {
    expect(redactClientMessage('Cannot find 渋谷駅 in list')).toBe('Cannot find <text> in list');
  });

  it('200文字に切る', () => {
    expect(redactClientMessage('a'.repeat(500))).toHaveLength(200);
  });
});
