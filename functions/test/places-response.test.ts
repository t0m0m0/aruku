import { describe, expect, it } from 'vitest';

import { toPlaceLocation, toPlaceSuggestions } from '../src/places-response';

function prediction(fields: Record<string, unknown>): unknown {
  return { placePrediction: fields };
}

describe('toPlaceSuggestions (#571)', () => {
  it('候補の ID・名前・住所・距離を返す', () => {
    const raw = {
      suggestions: [
        prediction({
          placeId: 'id_shibuya',
          text: { text: '日本、東京都渋谷区 渋谷駅' },
          structuredFormat: {
            mainText: { text: '渋谷駅' },
            secondaryText: { text: '日本、東京都渋谷区' },
          },
          distanceMeters: 1800,
        }),
      ],
    };

    expect(toPlaceSuggestions(raw)).toEqual([
      {
        placeId: 'id_shibuya',
        name: '渋谷駅',
        address: '日本、東京都渋谷区',
        distanceMeters: 1800,
      },
    ]);
  });

  it('距離の無い候補は distanceMeters を持たない', () => {
    const raw = {
      suggestions: [
        prediction({
          placeId: 'id_a',
          structuredFormat: { mainText: { text: 'Aビル' }, secondaryText: { text: '東京都' } },
        }),
      ],
    };

    expect(toPlaceSuggestions(raw)).toEqual([
      { placeId: 'id_a', name: 'Aビル', address: '東京都' },
    ]);
  });

  it('住所の無い候補は、名前を住所として繰り返さず空にする', () => {
    const raw = {
      suggestions: [
        prediction({
          placeId: 'id_b',
          text: { text: '東京タワー' },
          structuredFormat: { mainText: { text: '東京タワー' } },
        }),
      ],
    };

    expect(toPlaceSuggestions(raw)).toEqual([{ placeId: 'id_b', name: '東京タワー', address: '' }]);
  });

  it('名前と住所に分かれていない候補は、全体の文字列を名前にする', () => {
    const raw = { suggestions: [prediction({ placeId: 'id_c', text: { text: '東京駅' } })] };

    expect(toPlaceSuggestions(raw)).toEqual([{ placeId: 'id_c', name: '東京駅', address: '' }]);
  });

  it('Google の並び順を保ち、検索語の候補と ID の無い候補を除く', () => {
    const raw = {
      suggestions: [
        prediction({ placeId: 'id_far', text: { text: '遠い店' }, distanceMeters: 1800 }),
        { queryPrediction: { text: { text: 'ラーメン' } } },
        prediction({ text: { text: 'ID なし' } }),
        prediction({ placeId: 'id_near', text: { text: '近い店' }, distanceMeters: 160 }),
      ],
    };

    expect(toPlaceSuggestions(raw)?.map((p) => p.placeId)).toEqual(['id_far', 'id_near']);
  });

  it.each([{}, { suggestions: [] }, { error: null }])(
    '候補の無い応答 %j は空の配列にする',
    (raw) => {
      expect(toPlaceSuggestions(raw)).toEqual([]);
    },
  );

  it.each([null, 'x', { error: { code: 403 } }])('読めない応答 %j は null にする', (raw) => {
    expect(toPlaceSuggestions(raw)).toBeNull();
  });
});

describe('toPlaceLocation (#571)', () => {
  it('座標を返す', () => {
    expect(toPlaceLocation({ location: { latitude: 35.658, longitude: 139.701 } })).toEqual({
      lat: 35.658,
      lng: 139.701,
    });
  });

  it.each([null, {}, { location: {} }, { location: { latitude: '35', longitude: 139 } }])(
    '座標の無い応答 %j は null にする',
    (raw) => {
      expect(toPlaceLocation(raw)).toBeNull();
    },
  );
});
