import { describe, expect, it } from 'vitest';

import * as index from '../src/index';

interface Endpoint {
  region?: string[];
  maxInstances?: number;
  availableMemoryMb?: unknown;
  secretEnvironmentVariables?: { key: string }[];
}

function endpoint(fn: unknown): Endpoint {
  return (fn as { __endpoint: Endpoint }).__endpoint;
}

const { clientLog, exactWalkMax, googleWalkMatrixProxy, googleWalkProxy, placesProxy } = index;

const ALL_PROXIES = [
  ['googleWalkProxy', googleWalkProxy],
  ['googleWalkMatrixProxy', googleWalkMatrixProxy],
  ['placesProxy', placesProxy],
  ['exactWalkMax', exactWalkMax],
  ['clientLog', clientLog],
] as const;

const EXPECTED_MAX_INSTANCES = 10;

describe('index が公開するもの（#575）', () => {
  it('配信する関数だけを export する', () => {
    expect(Object.keys(index).sort()).toEqual([
      'clientLog',
      'exactWalkMax',
      'googleWalkMatrixProxy',
      'googleWalkProxy',
      'placesProxy',
      'refreshTimetablePacks',
    ]);
  });
});

describe('deploy region', () => {
  it.each(ALL_PROXIES)('%s は asia-northeast1 にデプロイされる', (_name, fn) => {
    expect(endpoint(fn).region).toEqual(['asia-northeast1']);
  });
});

describe('maxInstances 上限', () => {
  it.each(ALL_PROXIES)('%s は maxInstances が設定される', (_name, fn) => {
    expect(endpoint(fn).maxInstances).toBe(EXPECTED_MAX_INSTANCES);
  });
});

describe('受け取るシークレット（#575）', () => {
  it.each([
    ['googleWalkProxy', googleWalkProxy],
    ['googleWalkMatrixProxy', googleWalkMatrixProxy],
    ['placesProxy', placesProxy],
    ['exactWalkMax', exactWalkMax],
  ] as const)('%s は Google のキーとレート制限のキーを受け取る', (_name, fn) => {
    expect(endpoint(fn).secretEnvironmentVariables).toEqual([
      { key: 'GOOGLE_MAPS_API_KEY' },
      { key: 'RATE_LIMIT_HMAC_KEY' },
    ]);
  });

  it('clientLog は Google のキーを受け取らない', () => {
    expect(endpoint(clientLog).secretEnvironmentVariables).toEqual([
      { key: 'RATE_LIMIT_HMAC_KEY' },
    ]);
  });
});

describe('メモリ（#575）', () => {
  it('exactWalkMax は時刻表パックを載せるために 1GiB を取る', () => {
    expect(endpoint(exactWalkMax).availableMemoryMb).toBe(1024);
  });
});
