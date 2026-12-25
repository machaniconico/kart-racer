import type { TrackDef } from '../types';
import { BASE_ROAD_HALF_WIDTH, BASE_WALL_HALF_WIDTH } from './widths';

export const aurora: TrackDef = {
  id: 'aurora', name: 'AURORA BRIDGE', layoutVersion: 1, themeId: 'aurora',
  physics: { maxRoll: 0.55 },
  // Keep the downhill boost chain below THUNDER OVAL’s average CPU speed.
  cpuPace: 0.96,
  traits: { jumpDurationScale: 1.25, topSpeedScale: 1.05, driftChargeScale: 1.15 },
  controlPoints: [
    [0, 0, 0], [60, 0, 0], [120, 0, 0], [180, 0, 0], [220, 2, 0],
    // Two opposing 80 m bends climb to the launch straight.
    [250.615, 5, 6.09], [276.569, 9, 23.431], [293.91, 13, 49.385], [300, 17, 80],
    [300, 21, 120], [306.09, 24, 150.615], [323.431, 27, 176.569], [349.385, 30, 193.91],
    [380, 32, 200], [420, 32, 200], [460, 32, 200], [500, 32, 200], [540, 32, 200],
    [582.5, 32, 211.388], [613.612, 32, 242.5], [625, 32, 285],
    [613.612, 32, 327.5], [582.5, 32, 358.612], [540, 32, 370],
    // Exposed span, then a downhill boost chain into the return.
    [490, 32, 370], [410, 32, 370], [330, 32, 370], [250, 32, 370], [210, 32, 370], [170, 32, 370],
    [100, 28, 370], [30, 19, 370], [-40, 10, 370], [-110, 6, 370],
    [-152.5, 4, 358.612], [-183.612, 2, 327.5], [-195, 0, 285],
    [-195, 0, 235], [-195, 0, 185], [-195, 0, 135], [-195, 0, 85],
    [-183.612, 0, 42.5], [-152.5, 0, 11.388], [-110, 0, 0], [-60, 0, 0],
  ],
  scale: 1, samplesPerSegment: 16, spline: 'centripetal',
  roadHalfWidth: BASE_ROAD_HALF_WIDTH, wallHalfWidth: BASE_WALL_HALF_WIDTH,
  checkpointCount: 8,
  boxRows: [0.04, 0.17, 0.25, 0.38, 0.48, 0.61, 0.74, 0.89],
  boxLanes: [-5.33, 0, 5.33],
  racingLine: [],
  bankKeys: [
    { distance: 190, roll: 0 }, { distance: 250, roll: 0.55 },
    { distance: 315, roll: 0.55 }, { distance: 415, roll: -0.55 },
    { distance: 480, roll: -0.55 }, { distance: 540, roll: 0 },
  ],
  decks: [{ from: 1120, to: 1250 }],
  surfaces: [
    { kind: 'jump', from: 565, to: 569, height: 3, duration: 1 },
    { kind: 'fall', from: 1120, to: 1250, respawnAt: 1095,
      offsetMin: -BASE_WALL_HALF_WIDTH, offsetMax: -BASE_ROAD_HALF_WIDTH },
    { kind: 'fall', from: 1120, to: 1250, respawnAt: 1095,
      offsetMin: BASE_ROAD_HALF_WIDTH, offsetMax: BASE_WALL_HALF_WIDTH },
    { kind: 'boost', from: 1340, to: 1352 },
    { kind: 'boost', from: 1380, to: 1392 },
    { kind: 'boost', from: 1420, to: 1432 },
    { kind: 'ice', from: 1740, to: 1860 },
  ],
};
