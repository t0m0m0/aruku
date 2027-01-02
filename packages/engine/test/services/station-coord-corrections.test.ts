import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import audit from '../../scripts/station-coord-audit.json';
import {
  renderStationCoordAudit,
  renderStationCoordTable,
} from '../../scripts/station-coord-output.mjs';
import { GeoPoint } from '../../src/models/geo-point';
import { haversineKm } from '../../src/services/hybrid-route-selector';
import { correctStationCoord } from '../../src/services/station-coord-corrections';
import { stationCoordTable } from '../../src/services/station-coord-table';

describe('correctStationCoord（#515）', () => {
  it('Transit API の宇都宮線の久喜（約1km 西南西にずれた座標）を実際の駅の座標へ置き換える', () => {
    const corrected = correctStationCoord(new GeoPoint(36.06301, 139.66734));
    expect(corrected).not.toBeNull();
    expect(haversineKm(corrected!, new GeoPoint(36.06555, 139.67761))).toBeLessThan(0.05);
  });

  it('表に無い座標は補正しない（null）', () => {
    expect(correctStationCoord(new GeoPoint(36.06555, 139.67761))).toBeNull();
    expect(correctStationCoord(new GeoPoint(35.681236, 139.767125))).toBeNull();
  });

  it('小数5桁で一致すれば補正する（上流の桁数の揺れを吸収する）', () => {
    expect(correctStationCoord(new GeoPoint(36.063011, 139.667342))).not.toBeNull();
  });

  it('補正しても元の点は変えない', () => {
    const raw = new GeoPoint(36.06301, 139.66734);
    expect(correctStationCoord(raw)).not.toBeNull();
    expect(raw.lat).toBe(36.06301);
    expect(raw.lng).toBe(139.66734);
  });
});

const auditedRows = () =>
  audit.rows.map((row, i) => ({ ...row, to: [...stationCoordTable[i].to] }));

describe('stationCoordTable', () => {
  it('補正の行と監査用の行は、同じ順で同じずれた座標を指す', () => {
    expect(audit.rows.map((r) => r.from)).toEqual(stationCoordTable.map((r) => [...r.from]));
  });

  it('コミットした補正表と監査表は、生成スクリプトの出力そのまま', () => {
    const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
    const table = read('../../src/services/station-coord-table.ts');
    const commit = /commit ([0-9a-f]{40})/.exec(table)![1];

    expect(renderStationCoordTable(auditedRows(), commit)).toEqual(table);
    expect(renderStationCoordAudit(auditedRows())).toEqual(
      read('../../scripts/station-coord-audit.json'),
    );
  });

  it('どの行も、ずれが補正の対象とする幅（500m 超・5km 以下）に収まり、offsetM と一致する', () => {
    for (const row of auditedRows()) {
      const m =
        haversineKm(new GeoPoint(row.from[0], row.from[1]), new GeoPoint(row.to[0], row.to[1])) *
        1000;
      expect(m, row.station).toBeGreaterThan(500);
      expect(m, row.station).toBeLessThanOrEqual(5000);
      expect(Math.abs(m - row.offsetM), row.station).toBeLessThan(1);
    }
  });

  it('同じずれた座標を2度載せない（どちらの補正先を採るかが曖昧になる）', () => {
    const keys = stationCoordTable.map((r) => r.from.join(','));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
