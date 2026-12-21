import * as kit from '../sceneryGeometry';
import * as THREE from 'three';
import { projectToTrack, sampleTrack } from '../../../sim/track';
import type { Track } from '../../../sim/types';
import type { CourseTheme } from '../buildCourse';

export const spire: CourseTheme = {
  terrain: 'plaza',
  colors: {
    sky: 0xc4eced, skyTop: 0x78cbd4, skyBottom: 0xf0f8f3,
    ground: 0x7aa8a0, road: 0x455b60, deck: 0xd8e8e5, pillar: 0xf1f7ee,
    shoulder: 0xb8cfcb, line: 0xf5fff8, curb: [0xf1f7ee, 0x168f91],
    rail: 0x23c9be, post: 0xd8e8e5, dash: 0xd2ebe4, gate: 0x168f91,
    bannerBackground: '#163f45', bannerText: '#f5fff8', checker: [0xf5fff8, 0x168f91],
    signBackground: '#f5fff8', signText: '#163f45',
    surfaces: { ice: 0xc5f6f3, boost: 0x23c9be, jump: 0xffd25c },
    dust: 0xe8f2fa,
  },
  sky: { preset: 'day' },
  fog: { color: 0xc4ded9, near: 320, far: 1100 },
  lighting: {
    exposure: 1.05, environmentIntensity: 0.44,
    hemisphere: { sky: 0xf4fffc, ground: 0x698f88, intensity: 2.0 },
    sun: { color: 0xfff2d2, intensity: 2.2, position: [70, 100, 40], offset: [55, 85, 35] },
  },
  signFractions: [0.12, 0.28, 0.46, 0.50, 0.55, 0.72],
  budget: { trees: 32, rocks: 24, flowers: 48 },
  atmosphere: { kind: 'wind', color: 0xffffff, secondaryColor: 0xd4ecff, count: 150, size: 0.52, fallSpeed: -0.6, driftSpeed: 5.0, opacity: 0.62 },
  buildProps,
  buildLandmarks,
};

function buildProps(track: Track, scene: THREE.Group, budget: CourseTheme['budget']): void {
  const transform = new THREE.Object3D();
  const columns = new THREE.InstancedMesh(kit.ashlar(), kit.finish(0xd8e8e5), budget.trees);
  const bases = new THREE.InstancedMesh(kit.foundation(), kit.finish(), budget.rocks);
  const lights = new THREE.InstancedMesh(kit.marker(), kit.finish(0x39ddc6, 0.27, 0.52), budget.flowers);
  columns.name = 'spire:columns'; bases.name = 'spire:foundations'; lights.name = 'spire:beacons';
  for (const mesh of [columns, bases, lights]) {
    const count = mesh.count;
    let placed = 0;
    for (let i = 0; i < count; i++) {
      const p = sampleTrack(track, (i + 0.5) / count * track.length);
      const offset = (track.def.wallHalfWidth + 40 + i % 4 * 10) * (i % 2 ? -1 : 1);
      const x = p.x + p.nx * offset, z = p.z + p.nz * offset;
      // Projection without a height hint also clears the other crossing levels.
      if (Math.abs(projectToTrack(track, x, z).offset) < track.def.wallHalfWidth + 12) continue;
      const height = mesh === columns ? 18 + i % 5 * 8 : mesh === bases ? 3 : 8;
      transform.position.set(x, -1.35 + height / 2, z);
      if (mesh === bases) transform.scale.setScalar(1);
      else if (mesh === lights) transform.scale.set(2, height / 1.8, 2);
      else transform.scale.set(4, height, 4);
      transform.updateMatrix();
      mesh.setMatrixAt(placed++, transform.matrix);
    }
    mesh.count = placed;
  }
  scene.add(columns, bases, lights);
}

function buildLandmarks(_track: Track, scene: THREE.Group): void {
  const tower = new THREE.Group();
  tower.name = 'spire:switchback-tower';
  const steel = kit.finish(0xffffff, 0.36, 0.48);
  for (const section of kit.switchback()) tower.add(new THREE.Mesh(section, steel));
  const beacon = new THREE.Mesh(kit.beacon(), new THREE.MeshStandardMaterial({
    color: 0xc4fff5, emissive: 0x1deeca, emissiveIntensity: 1.8, metalness: 0.35, roughness: 0.24 }));
  beacon.name = 'spire:crown';
  tower.add(beacon);
  scene.add(tower);
}
