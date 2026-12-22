import * as kit from '../sceneryGeometry';
import { anchors } from '../sceneryPlacement';
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { projectToTrack, sampleTrack } from '../../../sim';
import type { Track } from '../../../sim';
import { widthAt } from '../../../sim/corridor';
import type { SceneryBudget } from '../CourseTheme';
import type { CourseTheme } from '../buildCourse';
import { place, terrainHeight } from '../buildCourse';
import { CourseMaterials } from '../courseMaterials';

export const meadow: CourseTheme = {
  sky: { preset: 'day' },
  colors: {
    sky: 0xa3dce6, skyTop: 0x299dec, skyBottom: 0x9cdefd,
    ground: 0x629e4c, road: 0x455359, shoulder: 0x72ab4e, line: 0xf8f6d8,
    curb: [0xeb695f, 0xfff1d1], rail: 0xe9eee0, post: 0x547e6d, dash: 0xaab8b4,
    gate: 0x175c50, bannerBackground: '#175c50', bannerText: '#ffffff',
    checker: [0xffffee, 0x203a3d], signBackground: '#fff0aa', signText: '#184f43',
    surfaces: { ice: 0xbdefff, boost: 0x64e3a8, jump: 0xffbe62, dirt: 0x99683f, pit: 0x302724, spin: 0xb77ee0 },
    barrier: 0x927050,
    dust: 0xb8d48c,
  },
  fog: { color: 0xaed4dc, near: 210, far: 540 },
  lighting: {
    hemisphere: { sky: 0xd8f3ff, ground: 0x45633d, intensity: 1.35 },
    sun: { color: 0xfff1d4, intensity: 2.45, position: [70, 100, 40], offset: [55, 85, 35] },
  },
  // Approach signs sit between the 24 gates, ahead of the main bends.
  signFractions: [2.25 / 24, 5.25 / 24, 9.25 / 24, 13.25 / 24, 15.25 / 24, 18.25 / 24, 22.25 / 24],
  budget: { trees: 240, rocks: 72, flowers: 192 },
  atmosphere: { kind: 'pollen', color: 0xfff8c4, secondaryColor: 0xe8ffd1, count: 110, size: 0.26, fallSpeed: 0.5, driftSpeed: 1.4, opacity: 0.38 },
  buildProps,
  buildLandmarks(track, scene) {
    anchors(track, scene, 'meadow:field-arch', kit.arch(), [86, track.length * 0.54], 1, 4, 1.45);
    const runs = [32, 173, track.length * 0.48, track.length * 0.81];
    anchors(track, scene, 'meadow:fences', kit.fence(),
      runs.flatMap(d => [d, d+8, d+16, d+24]), -1, 2.2, 1, kit.finish(), Math.PI/2);
  },
};

function buildProps(track: Track, scene: THREE.Group, budget: SceneryBudget, materials = new CourseMaterials()): void {
  const transform = new THREE.Object3D();
  transform.rotation.order = 'YXZ';
  const minX = Math.min(...track.samples.map(point => point.x)) - 65;
  const maxX = Math.max(...track.samples.map(point => point.x)) + 65;
  const minZ = Math.min(...track.samples.map(point => point.z)) - 65;
  const maxZ = Math.max(...track.samples.map(point => point.z)) + 65;
  const centerX = (minX + maxX) / 2;
  const centerZ = (minZ + maxZ) / 2;
  // Scenery uses a local deterministic sequence and never consumes simulation RNG.
  let seed = 127;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const trees = budget.trees;
  const trunks = new THREE.InstancedMesh(kit.trunk().translate(0,-1,0), kit.finish(0x927050), trees);
  const crowns = new THREE.InstancedMesh(kit.crown(), kit.finish(), trees);
  const rocks = new THREE.InstancedMesh(kit.boulder().scale(1.5,1.5,1.5), kit.finish(0xa3b7a6), budget.rocks);
  const flowers = new THREE.InstancedMesh(kit.fan(true), kit.finish(), budget.flowers);
  for (let i = 0; i < trees; i++) {
    let x = 0, z = 0, projection = projectToTrack(track, 0, 0);
    for (let tries = 0; tries < 100; tries++) {
      x = minX + random() * (maxX - minX);
      z = minZ + random() * (maxZ - minZ);
      projection = projectToTrack(track, x, z);
      if (Math.abs(projection.offset) > widthAt(track, projection.distance).wallHalfWidth + 9) break;
    }
    const y = terrainHeight(track, projection);
    const scale = 0.75 + random() * 0.7;
    transform.position.set(x, y + scale, z);
    transform.rotation.set(0, random() * 6.28, 0);
    transform.scale.setScalar(scale);
    transform.updateMatrix();
    trunks.setMatrixAt(i, transform.matrix);
    transform.position.y = y + 4.5 * scale;
    transform.updateMatrix();
    crowns.setMatrixAt(i, transform.matrix);
    crowns.setColorAt(i, new THREE.Color().setHSL(0.24 + random() * 0.14, 0.58, 0.37 + random() * 0.12));
    if (i < rocks.count) {
      transform.position.set(x + 3.5, y + 0.25, z + 2);
      transform.scale.set(scale * 1.5, scale * 0.8, scale);
      transform.updateMatrix();
      rocks.setMatrixAt(i, transform.matrix);
    }
  }
  for (let i = 0; i < flowers.count; i++) {
    const p = sampleTrack(track, random() * track.length);
    const offset = (widthAt(track, p.distance).roadHalfWidth + 1.2 + random() * 1.2) * (i % 2 ? -1 : 1);
    place(track, transform, p, offset, 0);
    flowers.setMatrixAt(i, transform.matrix);
  }
  trunks.name = 'trunks';
  crowns.name = 'crowns';
  rocks.name = 'rocks';
  flowers.name = 'flowers';
  crowns.castShadow = true;
  trunks.receiveShadow = true;
  scene.add(trunks, crowns, rocks, flowers);
  const mountain = toCreasedNormals(kit.mountain().scale(45, 65, 45));
  const peaks = new THREE.InstancedMesh(mountain, materials.get('rock', 0x75b99d, THREE.FrontSide, true), 16);
  for (let i = 0; i < peaks.count; i++) {
    const angle = i / peaks.count * Math.PI * 2;
    transform.position.set(centerX + Math.cos(angle) * ((maxX - minX) / 2 + 110),
      10 + random() * 10, centerZ + Math.sin(angle) * ((maxZ - minZ) / 2 + 110));
    transform.rotation.set(0, random() * 3, 0);
    transform.scale.set(1 + random(), 0.7 + random() * 0.8, 1 + random());
    transform.updateMatrix();
    peaks.setMatrixAt(i, transform.matrix);
    peaks.setColorAt(i, new THREE.Color().setHSL(0.4, 0.26, 0.58 + random() * 0.08));
  }
  peaks.name = 'peaks';
  scene.add(peaks);
}
