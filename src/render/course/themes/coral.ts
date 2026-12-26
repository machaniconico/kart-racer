import * as THREE from 'three';
import type { CourseTheme } from '../buildCourse';
import { CourseMaterials } from '../courseMaterials';
import { reef, reefArch } from '../sceneryGeometry';
import { anchors } from '../sceneryPlacement';
import { harbor } from './harbor';

export const coral: CourseTheme = {
  colors: {
    ...harbor.colors,
    sky: 0x6ddede, skyTop: 0x148eb5, skyBottom: 0xb5fff0,
    ground: 0x23bba8, road: 0x497c89, shoulder: 0xf0cc96,
    curb: [0xff6373, 0xfff5dd], rail: 0x92f6e3, barrier: 0xff765f,
    surfaces: { ...harbor.colors.surfaces, boost: 0x22ffcd, jump: 0xff6373 },
  },
  sky: { preset: 'day' },
  fog: { color: 0x81e5d7, near: 135, far: 465 },
  lighting: harbor.lighting,
  atmosphere: harbor.atmosphere,
  signFractions: [0.14, 0.27, 0.55, 0.63, 0.76, 0.88],
  budget: { trees: 0, rocks: 58, flowers: 0 },
  buildProps(track, scene, budget, materials = new CourseMaterials()) {
    const stations = Array.from({ length: budget.rocks }, (_, i) => track.length * (i + 0.5) / budget.rocks);
    const stone = materials.get('rock', 0xffffff, THREE.FrontSide, true);
    anchors(track, scene, 'coral:reefs', reef(), stations, 1, i => 2 + i % 5, 1.35, stone, 0.8, true);
    anchors(track, scene, 'coral:arches', reefArch(), stations.filter((_, i) => i % 3 === 0),
      -1, 6, 1.8, stone, Math.PI / 3, true);
  },
  buildLandmarks() {},
};
