import { CourseMaterials } from '../courseMaterials';
import { tint } from '../../geometryBatch';
import * as kit from '../sceneryGeometry';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { projectToTrack, sampleTrack } from '../../../sim';
import type { Track } from '../../../sim';
import { NEON_TUNNEL } from '../../../sim/tracks/neon';
import type { CourseTheme } from '../buildCourse';

const cyan = 0x56efff;
const pink = 0xff58b9;

export const neon: CourseTheme = {
  colors: {
    sky: 0x090d20, skyTop: 0x040717, skyBottom: 0x392b50,
    ground: 0x111724, road: 0x303b50, shoulder: 0x192337, line: 0xb8e9f2,
    curb: [cyan, pink], rail: 0x4096aa, post: 0x253d59, dash: 0x89a6bc,
    gate: 0x18283d, bannerBackground: '#142035', bannerText: '#56efff',
    checker: [0xd6fcff, 0x132333], signBackground: '#172337', signText: '#ff78c8',
    surfaces: { ice: 0x9deaff, boost: cyan, jump: 0xffc76b, dirt: 0x80543d, pit: 0x302724, spin: 0xb77ee0 },
    barrier: 0x725dc2,
    motionBarrier: pink, motionSpin: cyan,
    dust: 0x59e6ff,
  },
  sky: { preset: 'night' },
  fog: { color: 0x27243e, near: 160, far: 450 },
  lighting: {
    exposure: 1.18, environmentIntensity: 0.84,
    hemisphere: { sky: 0x8ea4ff, ground: 0x1d3b52, intensity: 1.18 },
    sun: { color: 0xc3d7ff, intensity: 1.15, position: [-60, 75, 55], offset: [-52, 62, 48] },
  },
  // Advance notices for the rooftop hairpin, narrow street, island and chicane.
  signFractions: [0.19, 0.46, 0.59, 0.72],
  budget: { trees: 0, rocks: 0, flowers: 0 },
  atmosphere: { kind: 'neonRain', color: 0x52f2ff, secondaryColor: 0xff5fd2, count: 150, size: 0.28, fallSpeed: 7.5, driftSpeed: 0.9, opacity: 0.42 },
  buildProps,
  buildLandmarks,
};

function buildProps(track: Track, scene: THREE.Group, _budget: CourseTheme['budget'], materials = new CourseMaterials()): void {
  const candidates: { x: number; z: number; width: number; depth: number; height: number }[] = [];
  const xs = track.samples.map(point => point.x);
  const zs = track.samples.map(point => point.z);
  const minX = Math.min(...xs) - 50, maxX = Math.max(...xs) + 50;
  const minZ = Math.min(...zs) - 50, maxZ = Math.max(...zs) + 50;
  // Use the widest island lane for clearance, and project without a height hint
  // so buildings stay outside both branches of the overpass.
  const wallHalfWidth = Math.max(track.def.wallHalfWidth,
    ...(track.def.widthKeys ?? []).map(key => key.wallHalfWidth));
  for (let row = 0; row < 12; row++) {
    for (let column = 0; column < 12; column++) {
      const x = minX + column / 11 * (maxX - minX);
      const z = minZ + row / 11 * (maxZ - minZ);
      const width = 16 + (row * 7 + column * 3) % 9;
      const depth = 16 + (row * 3 + column * 7) % 9;
      const clearance = wallHalfWidth + Math.hypot(width, depth) * 0.56 + 5;
      if (Math.abs(projectToTrack(track, x, z).offset) < clearance) continue;
      candidates.push({ x, z, width, depth, height: 20 + (row * 17 + column * 11) % 49 });
    }
  }
  const count = Math.min(60, candidates.length);
  const blocks = Array.from({ length: count }, (_, i) => candidates[Math.floor(i * candidates.length / count)]!);
  // Twin beacon crowns mark the elevated grid boulevard and the tunnel district.
  for (const station of [110, NEON_TUNNEL.from]) {
    const p = sampleTrack(track, station);
    const distance = (block: typeof blocks[number]) => Math.hypot(block.x - p.x, block.z - p.z);
    const nearest = blocks.slice().sort((a, b) => distance(a) - distance(b));
    for (const block of nearest.slice(0, 2)) block.height = 92;
  }
  const glass = materials.get('facade', 0x63b4ff, THREE.FrontSide, true).clone();
  glass.emissiveIntensity = 0.72;
  const tower = kit.cityBlocks(scene, count, ['neon:buildings','neon:frames','neon:signs'], [
    glass, kit.finish(0x889bd8, 0.32, 0.72), new THREE.MeshBasicMaterial({ toneMapped: false }),
  ]);
  const transform = new THREE.Object3D();
  for (const [index, block] of blocks.entries()) {
    const { x, z, width, depth, height } = block;
    transform.position.set(x, height / 2 - 1.35, z);
    transform.scale.set(width, height, depth);
    transform.updateMatrix();
    tower(index, transform.matrix, index % 2 ? 0x829acf : 0xb987dc, index % 5 ? cyan : pink);
  }
}

function buildLandmarks(track: Track, scene: THREE.Group, materials = new CourseMaterials()): void {
  const road = scene.getObjectByName('road') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  if (road) {
    road.material = road.material.clone();
    road.material.roughness = 0.45;
    road.material.normalScale.setScalar(0.09);
  }
  const entrance = sampleTrack(track, NEON_TUNNEL.from);
  const exit = sampleTrack(track, NEON_TUNNEL.to);
  const direction = new THREE.Vector3(exit.x - entrance.x, 0, exit.z - entrance.z).normalize();
  const length = NEON_TUNNEL.to - NEON_TUNNEL.from;
  const radius = track.def.wallHalfWidth + 1.3;
  // The Y-to-X rotation puts the upper arch at pi..2pi. Cull its exterior
  // so a chase camera outside the shell can still see the kart and road.
  const tunnel = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 32, 1, true, Math.PI, Math.PI),
    materials.get('metal', 0x39496c, THREE.BackSide));
  tunnel.position.set((entrance.x + exit.x) / 2, entrance.y, (entrance.z + exit.z) / 2);
  tunnel.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  tunnel.name = 'neon:tunnel';
  // These lights belong to the tunnel below the deck. Batch them as static
  // geometry so the generic scenery-instance clearance pass preserves them.
  const parts: THREE.BufferGeometry[] = [];
  const ribs: THREE.BufferGeometry[] = [];
  const transform = new THREE.Object3D();
  transform.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
  for (let i = 0; i < 9; i++) {
    const point = sampleTrack(track, NEON_TUNNEL.from + i / 8 * length);
    transform.position.set(point.x, point.y, point.z);
    transform.updateMatrix();
    ribs.push(new THREE.TorusGeometry(radius, 0.29, 4, 24, Math.PI).applyMatrix4(transform.matrix));
    parts.push(tint(new THREE.TorusGeometry(radius - 0.27, 0.105, 5, 32)
      .applyMatrix4(transform.matrix), i % 2 ? pink : cyan));
  }
  for (let i = 0; i < 2; i++) {
    const offset = (i * 2 - 1) * (track.def.wallHalfWidth - 0.35);
    transform.position.set(tunnel.position.x + entrance.nx * offset, entrance.y + 1.2,
      tunnel.position.z + entrance.nz * offset);
    transform.rotation.set(0, Math.atan2(entrance.tx, entrance.tz), 0);
    transform.updateMatrix();
    parts.push(tint(new THREE.BoxGeometry(0.16, 0.16, length).applyMatrix4(transform.matrix), cyan));
  }
  const lights = new THREE.Mesh(mergeGeometries(parts)!,
    new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  parts.forEach(part => part.dispose());
  lights.name = 'neon:tunnel-lights';
  const frame = new THREE.Mesh(mergeGeometries(ribs)!, materials.get('metal', 0x829bc4));
  ribs.forEach(part => part.dispose());
  frame.name = 'neon:tunnel-ribs';
  scene.add(tunnel, lights, frame);
}
