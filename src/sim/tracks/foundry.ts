import type { TrackDef } from '../types';
import { BASE_ROAD_HALF_WIDTH, BASE_WALL_HALF_WIDTH } from './widths';

export const foundry: TrackDef = {
  id: 'foundry', name: 'IRON FOUNDRY', layoutVersion: 1, themeId: 'foundry',
  physics: {},
  traits: { boostScale: 1.06, topSpeedScale: 1.04 },
  controlPoints: [
    [0, 1.53, 0], [90, 0.765, 0], [180, 0, 0], [240, -0.51, 0],
    // Climb to the casting floor, then double back around the press line.
    [300, 12, 0], [360, 24, 0], [420, 24, 0], [480, 24, 0],
    [540, 24, 20], [580, 24, 70], [590, 24, 130], [570, 24, 190],
    [520, 24, 230], [450, 24, 240], [380, 24, 240], [310, 24, 240],
    [250, 22, 260], [210, 18, 310], [200, 14, 380], [175, 10, 440],
    [120, 6, 480], [50, 3, 490], [-30, 0, 490], [-110, 0, 490],
    [-180, 0, 470], [-230, 0, 420], [-250, 0, 350], [-250, 0, 260],
    [-250, 0, 180], [-250, 0, 110], [-235, 0, 55], [-190, 0, 15],
    [-140, 2.72, 0], [-80, 2.21, 0],
  ],
  scale: 1, samplesPerSegment: 16, spline: 'centripetal',
  roadHalfWidth: BASE_ROAD_HALF_WIDTH, wallHalfWidth: BASE_WALL_HALF_WIDTH,
  checkpointCount: 8,
  boxRows: [0.04, 0.17, 0.25, 0.36, 0.51, 0.61, 0.74, 0.89],
  boxLanes: [-5.33, 0, 5.33],
  racingLine: [],
  barriers: [
    { from: 950, to: 980, center: 6, halfWidth: 3, taper: 8, scenery: 'block',
      motion: { kind: 'gate', amplitude: 0, period: 5, phase: 0, minWidth: 0.8 } },
  ],
  surfaces: [
    { kind: 'boost', from: 225, to: 237 },
    { kind: 'boost', from: 265, to: 277 },
    { kind: 'spin', from: 1770, to: 1782, offsetMin: -9, offsetMax: 3, rate: 0.65 },
  ],
};
