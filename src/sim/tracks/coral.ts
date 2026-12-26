import type { TrackDef } from '../types';
import { islandSplit } from './features';
import { BASE_ROAD_HALF_WIDTH, BASE_WALL_HALF_WIDTH } from './widths';

const base = { roadHalfWidth: BASE_ROAD_HALF_WIDTH, wallHalfWidth: BASE_WALL_HALF_WIDTH };
const reef = islandSplit({ from: 385, to: 465, islandHalf: 3, taper: 10,
  scenery: 'rock', risky: 'inner', bend: -1 });

export const coral: TrackDef = {
  id: 'coral', name: 'CORAL REEF', layoutVersion: 1, themeId: 'coral',
  physics: {},
  traits: { gripScale: 1.06, driftChargeScale: 1.12 },
  controlPoints: [
    [0, 0, 0], [90, 0, 0], [180, 0, 0], [260, 0, 0], [340, 0, 0],
    [410, 0, 15], [465, 0, 60], [495, 0, 125], [490, 0, 200],
    [455, 0, 265], [400, 0, 310], [330, 0, 330],
    // Three swells along the reef before the lagoon bends.
    [260, 7, 330], [190, 0, 330], [120, 7, 330], [50, 0, 330],
    [-20, 7, 330], [-90, 0, 330], [-155, 0, 355], [-210, 0, 410],
    [-275, 0, 435], [-345, 0, 420], [-395, 0, 370], [-410, 0, 300],
    [-385, 0, 230], [-325, 0, 180], [-270, 0, 130], [-230, 0, 65],
    [-180, 0, 15], [-120, 0, 0], [-60, 0, 0],
  ],
  scale: 1, samplesPerSegment: 16, spline: 'centripetal',
  ...base,
  checkpointCount: 8,
  boxRows: [0.04, 0.13, 0.25, 0.38, 0.48, 0.61, 0.74, 0.89],
  boxLanes: [-5.33, 0, 5.33],
  widthKeys: [
    { distance: 345, ...base },
    ...reef.widthKeys.map(key => ({ ...key, wallHalfWidth: Math.max(BASE_WALL_HALF_WIDTH, key.roadHalfWidth) })),
    { distance: 505, ...base },
  ],
  splits: reef.splits,
  barriers: reef.barriers,
  racingLine: [
    { distance: 350, offset: 0 }, { distance: 385, offset: 9 },
    { distance: 465, offset: 9 }, { distance: 500, offset: 0 },
  ],
  surfaces: [
    { kind: 'jump', from: 230, to: 234, duration: 0.85, height: 2.4 },
    { kind: 'boost', from: 1010, to: 1022 },
  ],
};
