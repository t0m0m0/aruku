import { describe, expect, it, vi } from 'vitest';

import { browserLocationService } from '../../src/location/geolocation';

const PERMISSION_DENIED = 1;
const POSITION_UNAVAILABLE = 2;
const TIMEOUT = 3;

function geolocation(
  behaviour: (onSuccess: PositionCallback, onError: PositionErrorCallback) => void,
): Geolocation {
  return {
    getCurrentPosition: (onSuccess, onError) => behaviour(onSuccess, onError ?? (() => {})),
    watchPosition: () => 0,
    clearWatch: () => {},
  };
}

function succeedsAt(latitude: number, longitude: number): Geolocation {
  return geolocation((onSuccess) =>
    onSuccess({
      coords: { latitude, longitude } as GeolocationCoordinates,
      timestamp: 0,
      toJSON: () => ({}),
    }),
  );
}

function failsWith(code: number): Geolocation {
  return geolocation((_onSuccess, onError) =>
    onError({ code, message: '' } as GeolocationPositionError),
  );
}

describe('browserLocationService', () => {
  it('取得できたら座標を available として返す', async () => {
    const state = await browserLocationService(succeedsAt(35.681, 139.767)).request();

    expect(state.kind).toBe('available');
    expect(state.kind === 'available' && state.position.lat).toBe(35.681);
    expect(state.kind === 'available' && state.position.lng).toBe(139.767);
  });

  it('権限を拒否されたら denied を返す', async () => {
    const state = await browserLocationService(failsWith(PERMISSION_DENIED)).request();

    expect(state.kind).toBe('denied');
  });

  it('測位できなかったら再試行可能な unavailable を返す', async () => {
    const state = await browserLocationService(failsWith(POSITION_UNAVAILABLE)).request();

    expect(state.kind).toBe('unavailable');
  });

  it('打ち切られたら再試行可能な unavailable を返す', async () => {
    const state = await browserLocationService(failsWith(TIMEOUT)).request();

    expect(state.kind).toBe('unavailable');
  });

  it('未知のエラーコードは再試行可能な unavailable へ寄せる', async () => {
    const state = await browserLocationService(failsWith(99)).request();

    expect(state.kind).toBe('unavailable');
  });

  it('呼び出し自体が例外を投げたら unavailable を返す', async () => {
    const throwing = {
      getCurrentPosition: () => {
        throw new Error('boom');
      },
      watchPosition: () => 0,
      clearWatch: () => {},
    } satisfies Geolocation;

    const state = await browserLocationService(throwing).request();

    expect(state.kind).toBe('unavailable');
  });

  it('Geolocation API が無い環境では denied を返す', async () => {
    const state = await browserLocationService(undefined).request();

    expect(state.kind).toBe('denied');
  });

  it('高精度を要求する（移植元の既定と揃える）', async () => {
    const getCurrentPosition = vi.fn<Geolocation['getCurrentPosition']>();
    const spy = {
      getCurrentPosition,
      watchPosition: () => 0,
      clearWatch: () => {},
    } satisfies Geolocation;

    void browserLocationService(spy).request();

    expect(getCurrentPosition.mock.calls[0]?.[2]?.enableHighAccuracy).toBe(true);
  });

  it('W3C の timeout はミリ秒で渡す', async () => {
    const getCurrentPosition = vi.fn<Geolocation['getCurrentPosition']>();
    const spy = {
      getCurrentPosition,
      watchPosition: () => 0,
      clearWatch: () => {},
    } satisfies Geolocation;

    void browserLocationService(spy, 10_000).request();

    expect(getCurrentPosition.mock.calls[0]?.[2]?.timeout).toBe(10_000);
  });
});

describe('許可の状態の確認', () => {
  function permissions(query: () => Promise<{ state: PermissionState }>): Permissions {
    return { query: query as unknown as Permissions['query'] };
  }

  const untouched = () => {
    const getCurrentPosition = vi.fn<Geolocation['getCurrentPosition']>();
    const service = { getCurrentPosition, watchPosition: () => 0, clearWatch: () => {} };
    return { service, getCurrentPosition };
  };

  it.each(['granted', 'denied', 'prompt'] as const)(
    'ブラウザが %s と答えたら、測位せずにそのまま返す',
    async (state) => {
      const { service, getCurrentPosition } = untouched();

      const answered = await browserLocationService(
        service,
        undefined,
        permissions(async () => ({ state })),
      ).permission();

      expect(answered).toBe(state);
      expect(getCurrentPosition).not.toHaveBeenCalled();
    },
  );

  it('Permissions API が無ければ、まだ求めていないものとして扱う', async () => {
    const { service } = untouched();

    expect(await browserLocationService(service, undefined, undefined).permission()).toBe('prompt');
  });

  it('geolocation を照会できないブラウザでは、まだ求めていないものとして扱う', async () => {
    const { service } = untouched();
    const rejecting = permissions(() => Promise.reject(new TypeError('unsupported')));

    expect(await browserLocationService(service, undefined, rejecting).permission()).toBe('prompt');
  });

  it('Geolocation API が無い環境では denied を返す', async () => {
    expect(await browserLocationService(undefined).permission()).toBe('denied');
  });
});
