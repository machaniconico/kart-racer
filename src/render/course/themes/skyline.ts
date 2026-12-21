import { CourseMaterials } from '../courseMaterials';
import * as kit from '../sceneryGeometry';
import * as THREE from 'three';
import { bakeGeometry, tint } from '../../geometryBatch';
import { projectToTrack, sampleTrack } from '../../../sim';
import type { Track } from '../../../sim';
import { SKYLINE_TUBE } from '../../../sim/tracks/skyline';
import type { CourseTheme } from '../buildCourse';
import { material } from '../buildCourse';

export const skylinePalette = {
  sky: 0xdbe7ff, deck: 0x8d9bb5, glass: 0x62c6ff, fog: 0xc7d6f0, accent: 0xff4fa3,
} as const;

export const skyline: CourseTheme = {
  terrain: 'suspended',
  colors: {
    sky: skylinePalette.sky, skyTop: 0x72b5ed, skyBottom: 0xf0f6ff,
    ground: skylinePalette.fog, road: 0x53667d, deck: skylinePalette.deck,
    shoulder: 0xb6c8db, line: 0xf6fbff, curb: [0xffffff, skylinePalette.accent],
    rail: skylinePalette.glass, post: 0x687e99, dash: 0xb6cee3,
    gate: 0x526781, bannerBackground: '#384f6b', bannerText: '#ffffff',
    checker: [0xffffff, 0x31445b], signBackground: '#ffffff', signText: '#324c70',
    surfaces: { ice: 0xbdefff, boost: skylinePalette.glass, jump: 0xffd774,
      pit: skylinePalette.fog, spin: skylinePalette.accent },
    barrier: 0x849eb7, motionBarrier: skylinePalette.glass, motionSpin: skylinePalette.accent,
    dust: 0xaeb8c4,
  },
  sky: { preset: 'day' },
  fog: { color: skylinePalette.fog, near: 300, far: 1000 },
  lighting: {
    exposure: 1.02, environmentIntensity: 0.48,
    hemisphere: { sky: 0xf1f8ff, ground: 0x8daacb, intensity: 2.1 },
    sun: { color: 0xfff7e7, intensity: 2.3, position: [70, 100, 40], offset: [55, 85, 35] },
  },
  // Advance signs for the chicane, first gap, hairpin, island, second gap and wind gate.
  signFractions: [0.065, 0.15, 0.20, 0.44, 0.62, 0.79],
  budget: { trees: 64, rocks: 48, flowers: 72 },
  atmosphere: { kind: 'neonRain', color: 0xaad8ff, secondaryColor: 0xffe49e, count: 130, size: 0.42, fallSpeed: 5.5, driftSpeed: 2.0, opacity: 0.58 },
  buildProps,
  buildLandmarks,
};

function buildProps(track: Track, scene: THREE.Group, budget: CourseTheme['budget'], materials = new CourseMaterials()): void {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const glass = materials.get('facade', 0x92ceff, THREE.FrontSide, true).clone();
  glass.emissiveIntensity = 0.24;
  const tower = kit.cityBlocks(scene, budget.trees, ['trunks','skyline:frames','skyline:antennae'], [
    glass, materials.get('metal', 0xe5f2ff, THREE.FrontSide, true),
    new THREE.MeshStandardMaterial({ color: skylinePalette.accent, emissive: skylinePalette.accent, emissiveIntensity: 1.6 }),
  ], true);
  const platforms = new THREE.InstancedMesh(geometry, material(skylinePalette.deck), budget.rocks);
  const units = new THREE.InstancedMesh(kit.ashlar(), kit.finish(0xe5f2ff, 0.38, 0.52), budget.rocks);
  const clouds = new THREE.InstancedMesh(kit.crown().scale(0.18, 0.9, 0.18), kit.finish(0xf4f8ff), budget.flowers);
  const transform = new THREE.Object3D();
  const widest = Math.max(track.def.wallHalfWidth, ...(track.def.widthKeys ?? []).map(key => key.wallHalfWidth));
  // Height-free projection keeps the complete prop footprint clear of both crossing levels.
  const locations: { x: number; z: number; y: number }[] = [];
  for (let i = 0; i < 256; i++) {
    const point = sampleTrack(track, i / 256 * track.length);
    const offset = (widest + 35 + i % 5 * 9) * (i % 2 ? -1 : 1);
    const x = point.x + point.nx * offset, z = point.z + point.nz * offset;
    if (Math.abs(projectToTrack(track, x, z).offset) <= widest + 18) continue;
    locations.push({ x, z, y: point.y });
  }
  const set = (mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number,
    width: number, height: number, depth: number): void => {
    transform.position.set(x, y, z);
    transform.scale.set(width, height, depth);
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
  };
  for (let i = 0; i < budget.trees; i++) {
    const p = locations[Math.floor(i * locations.length / budget.trees)]!;
    const height = 28 + i % 7 * 6;
    transform.position.set(p.x, p.y - 18 + height / 2, p.z);
    transform.scale.set(7 + i % 3 * 2, height, 9);
    transform.updateMatrix();
    tower(i, transform.matrix, i % 5 ? 0xb1daff : 0xffe4c2);
  }
  for (let i = 0; i < platforms.count; i++) {
    const p = locations[Math.floor((i + 0.5) * locations.length / platforms.count)]!;
    // Service roofs are independent buildings, including those between towers.
    const roof = p.y - 7.4, bottom = -130;
    set(platforms, i, p.x, (roof + bottom) / 2, p.z, 20, roof - bottom, 16);
    set(units, i, p.x + 4, p.y - 5.5, p.z, 4, 3.8, 4);
  }
  for (let i = 0; i < clouds.count; i++) {
    const p = locations[Math.floor(i * locations.length / clouds.count)]!;
    set(clouds, i, p.x, -24 - i % 5 * 5, p.z, 35 + i % 4 * 7, 1.5, 22 + i % 3 * 6);
  }
  platforms.name = 'rocks';
  units.name = 'skyline:air-conditioning';
  clouds.name = 'flowers';
  scene.add(platforms, units, clouds);
}

function buildLandmarks(track: Track, scene: THREE.Group): void {
  // Edge paint must stop before a missing platform. Remove the complete
  // touching triangle, including triangles straddling either lip of the gap.
  for (const side of [-1, 1]) {
    const line = scene.getObjectByName(`line:${side}`) as THREE.Mesh | undefined;
    if (!line) continue;
    const positions = line.geometry.getAttribute('position');
    const index = line.geometry.getIndex()!;
    const kept: number[] = [];
    for (let i = 0; i < index.count; i += 3) {
      const vertices = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      const distances = vertices.map(v => projectToTrack(track,
        positions.getX(v), positions.getZ(v), undefined, positions.getY(v)).distance);
      const touchesPit = track.def.surfaces.some(zone => zone.kind === 'pit'
        && (side > 0 ? zone.offsetMax! >= track.def.roadHalfWidth : zone.offsetMin! <= -track.def.roadHalfWidth)
        && Math.min(...distances) <= zone.to && Math.max(...distances) >= zone.from
        && Math.max(...distances) - Math.min(...distances) < track.length / 2);
      if (!touchesPit) kept.push(...vertices);
    }
    line.geometry.setIndex(kept);
  }
  // Sparse open hoops form an air-current tube; daylight and the next platform
  // remain visible through it. The first hoop coincides with the boost entrance.
  const parts: THREE.BufferGeometry[] = [];
  const transform = new THREE.Object3D();
  for (let i = 0; i < 7; i++) {
    const p = sampleTrack(track, SKYLINE_TUBE.from + i / 6 * (SKYLINE_TUBE.to - SKYLINE_TUBE.from));
    transform.position.set(p.x, p.y + 2, p.z);
    transform.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(p.tx, 0, p.tz));
    transform.updateMatrix();
    const radius = track.def.wallHalfWidth + 1;
    const rim = new THREE.TorusGeometry(radius, i === 0 ? 0.42 : 0.22, 5, 32);
    parts.push(tint(rim.applyMatrix4(transform.matrix), i % 3 ? skylinePalette.glass : 0xffffff));
    for (let j = 0; j < 8; j++) {
      const fin = new THREE.BoxGeometry(0.72, 1.7, 2.1).translate(radius, 0, 0).rotateZ(j * Math.PI / 4);
      parts.push(tint(fin.applyMatrix4(transform.matrix), j % 2 ? 0x355484 : skylinePalette.accent));
    }
  }
  const tube = new THREE.Mesh(bakeGeometry(parts), kit.finish());
  tube.material.roughness = 0.23;
  tube.material.metalness = 0.47;
  tube.material.emissive.setHex(skylinePalette.glass);
  tube.material.emissiveIntensity = 0.27;
  tube.name = 'skyline:boost-tube';
  scene.add(tube);
}
