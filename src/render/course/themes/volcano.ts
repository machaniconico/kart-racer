import { cloneCourseMaterial } from '../courseMaterials';
import * as kit from '../sceneryGeometry';
import { anchors } from '../sceneryPlacement';
import * as THREE from 'three';
import { projectToTrack, sampleTrack } from '../../../sim/track';
import type { Track } from '../../../sim/types';
import { widthAt } from '../../../sim/corridor';
import type { SceneryBudget } from '../CourseTheme';
import type { CourseTheme } from '../buildCourse';
import { terrainHeight } from '../buildCourse';

export const volcanoPalette = {
  basalt: 0x2b2224, lava: 0xff4d1a, sky: 0x5a2b24, fog: 0x864432, accent: 0xffb347,
} as const;

export const volcano: CourseTheme = {
  sky: { preset: 'dusk' },
  colors: {
    sky: volcanoPalette.sky, skyTop: 0x241b25, skyBottom: 0xc34c28,
    ground: volcanoPalette.basalt, road: 0x514346, shoulder: 0x78605b,
    pillar: 0x39323a, line: 0xffd498,
    curb: [volcanoPalette.accent, 0x4c3434], rail: 0xb5917f, post: 0x463339,
    dash: 0xbba392, gate: 0x50323a, bannerBackground: '#38252b', bannerText: '#ffd498',
    checker: [0xffd498, 0x2b2224], signBackground: '#ffb347', signText: '#2b2224',
    surfaces: { ice: 0xbdefff, boost: 0xffb347, jump: 0xffb347, dirt: 0x655c60, pit: volcanoPalette.lava },
    dust: 0x8a5b4a,
  },
  fog: { color: volcanoPalette.fog, near: 145, far: 440 },
  lighting: {
    hemisphere: { sky: 0xffc6a0, ground: 0x5c3e38, intensity: 1.75 },
    sun: { color: 0xffd6b0, intensity: 2.25, position: [70, 100, 40], offset: [55, 85, 35] },
  },
  // Before the two switchbacks, ridge, downhill fissures, bank and western S bends.
  signFractions: [0.175, 0.35, 0.43, 0.565, 0.65, 0.78, 0.88],
  budget: { trees: 120, rocks: 72, flowers: 120 },
  atmosphere: { kind: 'embers', color: 0xff7b29, secondaryColor: 0xffd25a, count: 160, size: 0.34, fallSpeed: -2.8, driftSpeed: 1.5, opacity: 0.55 },
  buildProps,
  buildLandmarks(track, scene) {
    const rim = kit.caldera().scale(0.84, 1.35, 0.84);
    anchors(track, scene, 'volcano:caldera', rim, [90, 142, 206, track.length*0.49, track.length*0.55],
      -1, 17, 1, kit.volcanicRock(rim, 0x6c4650));
    // buildCourse owns the decal and its material; keep its actual pit cutouts emissive.
    const pit = scene.getObjectByName('surface:pit') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    if (pit) {
      pit.material = cloneCourseMaterial(pit.material);
      pit.material.emissive.setHex(volcanoPalette.lava);
    }
  },
};

/** Reserve the entire footprint against every branch, including the bridge below. */
function clearsRoads(track: Track, x: number, z: number, radius: number): boolean {
  return track.samples.every((a, i) => {
    const b = track.samples[(i + 1) % track.samples.length]!;
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
    const half = Math.max(widthAt(track, a.distance).wallHalfWidth, widthAt(track, b.distance).wallHalfWidth);
    return Math.hypot(x - a.x - t * dx, z - a.z - t * dz) > half + radius + 3;
  });
}

function buildProps(track: Track, scene: THREE.Group, budget: SceneryBudget): void {
  const transform = new THREE.Object3D();
  let seed = 683;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const glow = kit.finish(volcanoPalette.lava,0.46);
  glow.emissive.setHex(volcanoPalette.lava);
  glow.emissiveIntensity = 1.15;
  const trunks = new THREE.InstancedMesh(kit.charred(), kit.finish(0x382c30), budget.trees);
  const branches = new THREE.InstancedMesh(kit.emberRoots(), glow, budget.trees);
  const basalt = kit.basalt();
  const columns = new THREE.InstancedMesh(basalt, kit.volcanicRock(basalt, 0x574f5b), Math.ceil(budget.trees/2));
  const rocks = new THREE.InstancedMesh(kit.boulder(), kit.finish(0x615764), budget.rocks);
  const reflections = new THREE.InstancedMesh(kit.boulder().scale(0.38,0.13,0.68), glow, budget.flowers);
  trunks.name = 'trunks'; branches.name = 'volcano:dead-branches'; columns.name = 'volcano:lava-columns';
  rocks.name = 'rocks'; reflections.name = 'flowers';
  trunks.castShadow = true; columns.castShadow = true;
  const batches = [trunks, columns, rocks, reflections];
  for (const mesh of batches) {
    const count = mesh.count;
    let placed = 0;
    for (let i = 0; i < count; i++) {
      const distance = (i + random()) / count * track.length;
      const point = sampleTrack(track, distance);
      const side = i % 2 ? -1 : 1;
      const scale = 0.8 + random() * 0.65;
      const radius = 3.5 * scale;
      for (let attempt = 0; attempt < 24; attempt++) {
        const offset = side * (widthAt(track, distance).wallHalfWidth + 12 + attempt * 6 + random() * 8);
        const x = point.x + point.nx * offset, z = point.z + point.nz * offset;
        if (!clearsRoads(track, x, z, radius)) continue;
        // A retry can land on the opposite bank. Resolve the actual nearest
        // road and move out to the plain if the bank is too steep for the base.
        const projection = projectToTrack(track, x, z);
        const edge = widthAt(track, projection.distance).wallHalfWidth;
        const verge = Math.abs(projection.offset) - edge;
        const ground = terrainHeight(track, projection);
        const slope = (ground + 1.35) / Math.max(0.01, 22 - verge);
        if (verge < 22 && slope > (mesh === reflections ? 0.06 : 0.36)) continue;
        const base = mesh === columns ? 2.35 : mesh === rocks ? 0.24 : mesh === trunks ? -0.12 : 0;
        // The field plane sits 10 cm below the ends of the bank ribbons.
        const y = verge >= 22 ? -1.45 : ground - slope * scale * (mesh === rocks ? 1 : 1.35);
        transform.position.set(x, y + base * scale, z);
        transform.rotation.set(0, random() * Math.PI * 2, 0);
        transform.scale.set(scale, scale, scale);
        if (mesh === rocks) transform.scale.set(2 * scale, 0.6 * scale, 1.4 * scale);
        transform.updateMatrix();
        mesh.setMatrixAt(placed, transform.matrix);
        if (mesh === trunks) {
          branches.setMatrixAt(placed, transform.matrix);
        }
        placed++;
        break;
      }
    }
    mesh.count = placed;
  }
  branches.count = trunks.count;
  scene.add(trunks, branches, columns, rocks, reflections);
}
