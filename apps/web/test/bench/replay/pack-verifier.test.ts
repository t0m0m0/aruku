import { describe, expect, it } from 'vitest';

import { GeoPoint } from '@aruku/engine/models/geo-point';
import { RouteSegment, SegmentType } from '@aruku/engine/models/route-plan';
import type { HttpClient } from '@aruku/engine/services/http-client';
import type { PackRide } from '@aruku/engine/services/pack-departures';
import { TransitApiClient } from '@aruku/engine/services/transit-api-client';
import { dateTime } from '@aruku/engine/time';

import { PackVerifier, type PackMismatch } from '../../../src/bench/replay/pack-verifier';

const at = (h: number, m: number): Date => dateTime(2026, 11, 26, h, m);
const secs = (d: Date): number => d.getHours() * 3600 + d.getMinutes() * 60;
const hm = (d: Date): string => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

const seg = new RouteSegment({
  type: SegmentType.train,
  fromName: '',
  toName: '',
  minutes: 10,
  line: '甲線',
  polyline: [new GeoPoint(35, 139), new GeoPoint(35, 139.05)],
});

const pack = (dep: Date, arr: Date): PackRide => ({ from: '甲線乗', to: '甲線降', dep, arr });

const direct = (line: string, dep: Date, arr: Date): object => ({
  journey: {
    departureSecs: secs(dep),
    arrivalSecs: secs(arr),
    durationSecs: secs(arr) - secs(dep),
    accessWalkSecs: 0,
    egressWalkSecs: 0,
    legs: [
      {
        kind: 'transit',
        mode: 'rail',
        routeName: line,
        from: { id: 'g0', name: 'G乗' },
        to: { id: 'g1', name: 'G降' },
        departureSecs: secs(dep),
        arrivalSecs: secs(arr),
      },
    ],
  },
  map: {
    points: [],
    segments: [
      {
        kind: 'transit',
        geometrySource: 'stopOrder',
        fromPointId: 'g0',
        toPointId: 'g1',
        polyline: [
          { lat: 35, lon: 139 },
          { lat: 35, lon: 139.05 },
        ],
      },
    ],
  },
});

const guidance = (options: object[]): object => ({
  date: '20261126',
  timezone: 'Asia/Tokyo',
  from: { id: 'origin', name: '地点(出発)' },
  to: { id: 'destination', name: '地点(目的)' },
  options,
});

const verify = async (
  ride: PackRide,
  respond: () => object | Promise<object>,
): Promise<{ counts: number[]; mismatches: PackMismatch[] }> => {
  const mismatches: PackMismatch[] = [];
  const client: HttpClient = {
    get: async () => ({
      statusCode: 200,
      bodyBytes: new TextEncoder().encode(JSON.stringify(await respond())),
    }),
    close: () => undefined,
  };
  const verifier = new PackVerifier(
    new TransitApiClient({ transitClient: client, transitBaseUrl: 'https://transit.example' }),
    (m) => mismatches.push(m),
  );
  verifier.onPackRide(seg, at(9, 5), ride);
  const v = await verifier.settle();
  return { counts: [v.packVerifiedLegs, v.packMismatchLegs, v.packUnverifiedLegs], mismatches };
};

describe('PackVerifier: パックの答えを Transit と突き合わせる（#553）', () => {
  it('パックと Transit が同じ発着なら一致として数える', async () => {
    const { counts, mismatches } = await verify(pack(at(9, 10), at(9, 21)), () =>
      guidance([direct('甲線', at(9, 10), at(9, 21))]),
    );

    expect(counts).toEqual([1, 0, 0]);
    expect(mismatches).toEqual([]);
  });

  it('発着が違えば食い違いとして数え、中身を渡す', async () => {
    const { counts, mismatches } = await verify(pack(at(9, 8), at(9, 18)), () =>
      guidance([direct('甲線', at(9, 10), at(9, 21))]),
    );

    expect(counts).toEqual([0, 1, 0]);
    expect(
      mismatches.map((m) => [m.line, hm(m.pack.dep), hm(m.transit.dep), m.transit.from]),
    ).toEqual([['甲線', '9:08', '9:10', 'G乗']]);
  });

  it('同じ路線の列車が複数あれば、到着が最も早いものと比べる', async () => {
    const { counts } = await verify(pack(at(9, 10), at(9, 21)), () =>
      guidance([
        direct('甲線', at(9, 20), at(9, 31)),
        direct('乙線', at(9, 6), at(9, 12)),
        direct('甲線', at(9, 10), at(9, 21)),
      ]),
    );

    expect(counts).toEqual([1, 0, 0]);
  });

  it('Transit に同じ路線の列車が無ければ、別の路線と比べず確定できずとして数える', async () => {
    const { counts } = await verify(pack(at(9, 10), at(9, 21)), () =>
      guidance([direct('乙線', at(9, 10), at(9, 21))]),
    );

    expect(counts).toEqual([0, 0, 1]);
  });

  it('Transit の便がその時刻に乗れないものだけなら、比べず確定できずとして数える', async () => {
    const { counts } = await verify(pack(at(9, 10), at(9, 21)), () =>
      guidance([direct('甲線', at(9, 0), at(9, 11))]),
    );

    expect(counts).toEqual([0, 0, 1]);
  });

  it('照会が失敗した区間は、一致とも食い違いとも数えない', async () => {
    const { counts } = await verify(pack(at(9, 8), at(9, 18)), () =>
      Promise.reject(new TypeError('network')),
    );

    expect(counts).toEqual([0, 0, 1]);
  });

  it('突き合わせの応答を待たずに呼び出し側へ返し、settle が揃うまで待つ', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let settled = false;
    const done = verify(pack(at(9, 10), at(9, 21)), async () => {
      await gate;
      return guidance([direct('甲線', at(9, 10), at(9, 21))]);
    }).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(settled).toBe(false);

    release();

    expect((await done).counts).toEqual([1, 0, 0]);
  });
});
