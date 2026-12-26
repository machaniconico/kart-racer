import * as THREE from 'three';
import type { CourseTheme } from '../buildCourse';
import { CourseMaterials } from '../courseMaterials';
import { furnace, gear } from '../sceneryGeometry';
import { anchors } from '../sceneryPlacement';
import { volcano } from './volcano';

export const foundry: CourseTheme = {
  colors: {
    ...volcano.colors,
    ground: 0x392e38, road: 0x474956, shoulder: 0x966450,
    curb: [0xffac21, 0x202333], rail: 0xb4bac7, motionBarrier: 0xff5426,
    surfaces: { ...volcano.colors.surfaces, boost: 0xff9222 },
  },
  sky: { preset: 'dusk' },
  fog: { color: 0xa35640, near: 160, far: 510 },
  lighting: volcano.lighting,
  atmosphere: volcano.atmosphere,
  signFractions: [0.19, 0.42, 0.5, 0.66, 0.85],
  budget: { trees: 0, rocks: 40, flowers: 0 },
  buildProps(track, scene, budget, materials = new CourseMaterials()) {
    const stations = Array.from({ length: budget.rocks }, (_, i) => track.length * (i + 0.5) / budget.rocks);
    anchors(track, scene, 'foundry:gears', gear(), stations, 1, 3, 1.3,
      materials.get('metal', 0xffffff, THREE.FrontSide, true), Math.PI / 3, true);
    anchors(track, scene, 'foundry:furnaces', furnace(), stations, -1, i => 6 + i % 4 * 5, 1,
      materials.get('concrete', 0xffffff, THREE.FrontSide, true), 0, true);
  },
  buildLandmarks() {},
};
