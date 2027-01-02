const GENERATOR = 'packages/engine/scripts/station-coord-corrections.mjs';

/**
 * @typedef {object} StationCoordRow
 * @property {string} station
 * @property {string} name
 * @property {readonly number[]} from
 * @property {readonly number[]} to
 * @property {number} offsetM
 */

/**
 * @param {readonly StationCoordRow[]} rows
 * @param {string} commit
 * @returns {string}
 */
export function renderStationCoordTable(rows, commit) {
  const lines = rows.map((r) => `  { from: [${r.from.join(', ')}], to: [${r.to.join(', ')}] },`);
  return `// 生成物。手で直さず node ${GENERATOR} で作り直す（#515）。
//
// 正しい座標（to）は mini-tokyo-3d の data/stations.json（commit ${commit}）による。
// mini-tokyo-3d: The MIT License (MIT), Copyright (c) 2019-2026 Akihiko Kusanagi

import type { StationCoordCorrection } from '../models/station-coord-correction';

export const stationCoordTable: readonly StationCoordCorrection[] = [
${lines.join('\n')}
];
`;
}

/**
 * @param {readonly StationCoordRow[]} rows
 * @returns {string}
 */
export function renderStationCoordAudit(rows) {
  const entries = rows.map((r) =>
    [
      '    {',
      `      "station": ${JSON.stringify(r.station)},`,
      `      "name": ${JSON.stringify(r.name)},`,
      `      "from": [${r.from.join(', ')}],`,
      `      "offsetM": ${r.offsetM}`,
      '    }',
    ].join('\n'),
  );
  return `{
  "generatedBy": ${JSON.stringify(GENERATOR)},
  "rows": [
${entries.join(',\n')}
  ]
}
`;
}
