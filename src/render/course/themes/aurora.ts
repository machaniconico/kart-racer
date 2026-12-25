import * as THREE from 'three';
import type { CourseTheme } from '../buildCourse';
import { CourseMaterials } from '../courseMaterials';
import { buildOpenDeckEdges } from '../openDeckEdges';
import { auroraCurtain, crystals } from '../sceneryGeometry';
import { anchors } from '../sceneryPlacement';
import { neon } from './neon';

const emerald = 0x35ffaf;
const magenta = 0xff51d4;

export const aurora: CourseTheme = {
  colors: {
    ...neon.colors,
    sky: 0x08112b, skyTop: 0x050828, skyBottom: 0x254469,
    ground: 0x283c62, road: 0x445882, shoulder: 0x718dc4,
    deck: 0x8bdcff, pillar: 0x50749e, curb: [emerald, magenta], rail: 0x87ebff,
    bannerText: '#35ffaf', signText: '#ff91dc', dust: 0xacfffa,
    surfaces: { ice: 0x99ecff, boost: emerald, jump: magenta, fall: 0x101338 },
  },
  sky: { preset: 'night' },
  fog: { color: 0x121e40, near: 160, far: 550 },
  lighting: neon.lighting,
  signFractions: [0.08, 0.16, 0.29, 0.72, 0.86],
  atmosphere: { kind: 'stardust', color: 0xe2ffff, secondaryColor: emerald, count: 180,
    size: 0.42, fallSpeed: -0.2, driftSpeed: 0.65, opacity: 0.75 },
  budget: { trees: 0, rocks: 56, flowers: 0 },
  buildProps(track, scene, budget, materials = new CourseMaterials()) {
    const stations = (count: number) => Array.from({ length: count }, (_, i) => track.length * (i + 0.5) / count);
    const glow = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const curtains = anchors(track, scene, 'aurora:curtains', auroraCurtain(), stations(112), 1,
      i => 62 + 14 * Math.cos(i * 2), 1, glow, 0, true);
    for (let i = 0; i < curtains.count; i++)
      curtains.setColorAt(i, new THREE.Color(i % 4 < 2 ? emerald : magenta));
    anchors(track, scene, 'aurora:crystals', crystals(14).translate(0, 7, 0), stations(budget.rocks),
      -1, i => 7 + 5 * Math.sin(i * 3), 1, materials.get('ice', 0x89faff, THREE.FrontSide, true), 0, true);
  },
  buildLandmarks: (track, scene) => buildOpenDeckEdges(track, scene, 'aurora', emerald),
};
