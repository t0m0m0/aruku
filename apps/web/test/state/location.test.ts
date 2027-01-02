import { describe, expect, it, vi } from 'vitest';

import { GeoPoint } from '@aruku/engine/models/geo-point';

import {
  locationAvailable,
  locationDenied,
  locationUnasked,
  locationUnavailable,
  type LocationState,
} from '../../src/location/location-state';
import type { LocationPermission } from '../../src/location/geolocation';
import { departureLabelText } from '../../src/state/derived';
import { createAppStore } from '../../src/state/store';

function serviceReturning(...results: LocationState[]) {
  const request = vi.fn(() => Promise.resolve(results.shift() ?? locationDenied));
  return { service: { permission: async () => 'granted' as const, request }, request };
}

describe('現在地', () => {
  it('取得するまでは loading', () => {
    const store = createAppStore();

    expect(store.getState().locationState.kind).toBe('loading');
  });

  it('refreshLocation の結果が状態へ入る', async () => {
    const { service } = serviceReturning(locationAvailable(new GeoPoint(35.68, 139.76)));
    const store = createAppStore({}, undefined, service);

    await store.getState().refreshLocation();

    expect(store.getState().locationState.kind).toBe('available');
  });

  it('取得中の再要求は同じ取得に相乗りする', async () => {
    const { service, request } = serviceReturning(locationDenied, locationUnavailable);
    const store = createAppStore({}, undefined, service);

    await Promise.all([store.getState().refreshLocation(), store.getState().refreshLocation()]);

    expect(request).toHaveBeenCalledOnce();
  });

  it('取得が終われば次の要求は新しく取りに行く', async () => {
    const { service, request } = serviceReturning(locationDenied, locationUnavailable);
    const store = createAppStore({}, undefined, service);

    await store.getState().refreshLocation();
    await store.getState().refreshLocation();

    expect(request).toHaveBeenCalledTimes(2);
    expect(store.getState().locationState.kind).toBe('unavailable');
  });

  it('取得が例外で終わっても unavailable へ落ちる', async () => {
    const service = {
      permission: async () => 'granted' as const,
      request: () => Promise.reject(new Error('boom')),
    };
    const store = createAppStore({}, undefined, service);

    await store.getState().refreshLocation();

    expect(store.getState().locationState.kind).toBe('unavailable');
  });
});

describe('開いた時点の現在地', () => {
  function opened(permission: () => Promise<LocationPermission>) {
    const request = vi.fn(async () => locationAvailable(new GeoPoint(35.68, 139.76)));
    return { store: createAppStore({}, undefined, { permission, request }), request };
  }

  it('許可済みなら、そのまま取りに行く', async () => {
    const { store, request } = opened(async () => 'granted');

    await store.getState().initializeLocation();

    expect(request).toHaveBeenCalledOnce();
    expect(store.getState().locationState.kind).toBe('available');
  });

  it('まだ許可を求めていなければ、取りに行かず unasked で待つ', async () => {
    const { store, request } = opened(async () => 'prompt');

    await store.getState().initializeLocation();

    expect(request).not.toHaveBeenCalled();
    expect(store.getState().locationState.kind).toBe('unasked');
  });

  it('拒否済みなら、取りに行かず denied にする', async () => {
    const { store, request } = opened(async () => 'denied');

    await store.getState().initializeLocation();

    expect(request).not.toHaveBeenCalled();
    expect(store.getState().locationState.kind).toBe('denied');
  });

  it('許可の確認が例外で終わっても、取りに行かず unasked で待つ', async () => {
    const { store, request } = opened(() => Promise.reject(new Error('boom')));

    await store.getState().initializeLocation();

    expect(request).not.toHaveBeenCalled();
    expect(store.getState().locationState.kind).toBe('unasked');
  });

  it('利用者が求めた取得の間は loading になる', async () => {
    const { store } = opened(async () => 'prompt');
    await store.getState().initializeLocation();

    const done = store.getState().refreshLocation();

    expect(store.getState().locationState.kind).toBe('loading');
    await done;
    expect(store.getState().locationState.kind).toBe('available');
  });
});

describe('departureLabelText', () => {
  it('出発地が指定されていればそれを出す', () => {
    expect(departureLabelText('新宿駅', locationDenied)).toBe('新宿駅');
  });

  it.each([
    ['unasked' as const, 'どこから歩く?'],
    ['loading' as const, '現在地 · 取得中...'],
    ['available' as const, '現在地'],
    ['denied' as const, '位置情報なし'],
    ['unavailable' as const, '現在地 · 取得失敗'],
  ])('出発地が無いとき %s は「%s」と出る', (kind, expected) => {
    const state: LocationState =
      kind === 'available'
        ? locationAvailable(new GeoPoint(0, 0))
        : kind === 'denied'
          ? locationDenied
          : kind === 'unavailable'
            ? locationUnavailable
            : kind === 'unasked'
              ? locationUnasked
              : { kind: 'loading' };

    expect(departureLabelText(null, state)).toBe(expected);
  });
});
