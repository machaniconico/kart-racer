import * as kit from '../sceneryGeometry';
import * as THREE from 'three';
import { sampleTrack } from '../../../sim/track';
import type { Track } from '../../../sim/types';
import { widthAt } from '../../../sim/corridor';
import type { SceneryBudget } from '../CourseTheme';
import { terrainHeight, type CourseTheme } from '../buildCourse';

export const templePalette = {
  gold: 0xd8b65a, moss: 0x536d39, stone: 0x85877a,
  jungle: 0x244a32, sky: 0x9bb59a, fog: 0x9fb98a,
} as const;

export const temple: CourseTheme = {
  colors: {
    sky: templePalette.sky, skyTop: 0x426d63, skyBottom: 0xc5cdb0,
    ground: 0x3f6a3c, road: 0x8c8577, shoulder: 0x64704b,
    deck: 0x797f6d, pillar: 0x676e5c, line: 0xe9dfb5,
    curb: [templePalette.gold, 0x3d5136], rail: 0xa5a588, post: 0x676e5c,
    dash: 0xddd1a1, gate: 0x656e59, barrier: templePalette.stone,
    motionBarrier: templePalette.stone, motionSpin: templePalette.gold,
    bannerBackground: '#244a32', bannerText: '#efdaa0',
    checker: [0xefdaa0, 0x344c36], signBackground: '#d8b65a', signText: '#243a2b',
    surfaces: { ice: 0xb5dcd1, boost: templePalette.gold, jump: templePalette.gold,
      dirt: 0x536d39, pit: 0x253d34, spin: templePalette.gold },
    dust: 0xa8a682,
  },
  sky: { preset: 'day' },
  fog: { color: templePalette.fog, near: 121, far: 329 },
  lighting: {
    exposure: 1.12, environmentIntensity: 0.42,
    hemisphere: { sky: 0xe2edcc, ground: 0x354b35, intensity: 2.0 },
    sun: { color: 0xffe3a4, intensity: 2.0, position: [70, 100, 40], offset: [55, 85, 35] },
  },
  signFractions: [0.06, 0.115, 0.19, 0.36, 0.46, 0.55, 0.75, 0.88],
  budget: { trees: 120, rocks: 64, flowers: 72 },
  atmosphere: { kind: 'pollen', color: 0xffe699, secondaryColor: 0xa6e8b8, count: 120, size: 0.45, fallSpeed: -0.45, driftSpeed: 0.9, opacity: 0.68 },
  buildProps,
  buildLandmarks(_track, scene) {
    // Keep the shared island footprint and instance transforms, replacing its
    // city blocks with stepped stone columns entirely inside that footprint.
    const columns = scene.getObjectByName('island-scenery:building') as THREE.InstancedMesh | undefined;
    if (!columns) return;
    columns.geometry.dispose();
    columns.geometry = kit.column();
    const stone = columns.material as THREE.MeshStandardMaterial;
    stone.vertexColors = true;
    stone.color.setHex(0xe4d5b6);
  },
};

/** Clear every branch, including the lower road underneath the causeway. */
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
  let seed = 1406;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const trunks = new THREE.InstancedMesh(kit.trunk(7).translate(0, -3.5, 0),
    kit.finish(0x73573a), budget.trees);
  const crowns = new THREE.InstancedMesh(kit.crown().scale(0.29, 0.36, 0.31),
    kit.finish(0x447844), budget.trees);
  const stones = new THREE.InstancedMesh(kit.ashlar().scale(2.8, 2, 2.2),
    kit.finish(templePalette.stone), budget.rocks);
  const ferns = new THREE.InstancedMesh(kit.fan().translate(0, -0.7, 0), kit.finish(), budget.flowers);
  const relics = new THREE.InstancedMesh(kit.relic(), kit.finish(0xe9ce93, 0.51, 0.22), 24);
  trunks.name = 'temple:trunks'; crowns.name = 'temple:canopies';
  stones.name = 'temple:ruins'; ferns.name = 'temple:ferns'; relics.name = 'temple:relics';
  trunks.castShadow = true; stones.castShadow = true;
  for (const mesh of [trunks, stones, ferns, relics]) {
    const count = mesh.count;
    let placed = 0;
    mesh.geometry.computeBoundingSphere();
    for (let i = 0; i < count; i++) {
      const distance = (i + random()) / count * track.length;
      const point = sampleTrack(track, distance), side = i % 2 ? -1 : 1;
      const scale = 0.8 + random() * 0.65;
      // The canopy is wider than its trunk; reserve both with the same check.
      const radius = (mesh === trunks ? 5 : mesh.geometry.boundingSphere!.radius) * scale;
      for (let attempt = 0; attempt < 24; attempt++) {
        const offset = side * (widthAt(track, distance).wallHalfWidth + 14 + attempt * 6 + random() * 8);
        const x = point.x + point.nx * offset, z = point.z + point.nz * offset;
        if (!clearsRoads(track, x, z, radius)) continue;
        const ground = terrainHeight(track, { distance, offset, height: point.y, heading: Math.atan2(point.tx, point.tz) });
        const halfHeight = mesh === trunks ? 3.5 : mesh === stones ? 1 : mesh === ferns ? 0.7 : 1.5;
        transform.position.set(x, ground + halfHeight * scale, z);
        transform.rotation.set(0, random() * Math.PI * 2, 0);
        transform.scale.setScalar(scale);
        transform.updateMatrix();
        mesh.setMatrixAt(placed, transform.matrix);
        if (mesh === trunks) {
          transform.position.y = ground + 7.5 * scale;
          transform.scale.set(5 * scale, 2.8 * scale, 4 * scale);
          transform.updateMatrix();
          crowns.setMatrixAt(placed, transform.matrix);
        }
        placed++;
        break;
      }
    }
    mesh.count = placed;
  }
  crowns.count = trunks.count;
  scene.add(trunks, crowns, stones, ferns, relics);
  buildRuins(track, scene, random);
}

/** Each tier, broken shaft and overgrown lintel stays in its own instance batch. */
function buildRuins(track: Track, scene: THREE.Group, random: () => number): void {
  const transform = new THREE.Object3D();
  const pyramids = new THREE.InstancedMesh(kit.templeTier(), kit.finish(0xd4c6a9), 6);
  const columns = new THREE.InstancedMesh(kit.column(true).scale(1, 4.5, 1), kit.finish(), 24);
  const arches = new THREE.InstancedMesh(kit.ashlar(), kit.finish(0xb6ab89), 18);
  const vines = new THREE.InstancedMesh(kit.vine(), kit.finish(), 40);
  pyramids.name = 'temple:pyramids'; columns.name = 'temple:mossColumns';
  arches.name = 'temple:arches'; vines.name = 'temple:vines';
  const counts = { pyramids: 0, columns: 0, arches: 0, vines: 0 };
  /** Find a spot beside the course at `fraction`, clear of every road branch. */
  const spot = (fraction: number, side: number, margin: number, radius: number) => {
    for (let attempt = 0; attempt < 240; attempt++) {
      // Every 48 attempts slide further along the course, in case the whole cross-section is blocked.
      const distance = (fraction + Math.floor(attempt / 48) * 0.013) % 1 * track.length;
      const point = sampleTrack(track, distance);
      // Alternate sides on retry: one side may be blocked by another road branch.
      const offset = (attempt % 2 ? -side : side) * (widthAt(track, distance).wallHalfWidth + margin + (attempt % 48 >> 1) * 5);
      const x = point.x + point.nx * offset, z = point.z + point.nz * offset;
      if (!clearsRoads(track, x, z, radius)) continue;
      const y = terrainHeight(track, { distance, offset, height: point.y, heading: Math.atan2(point.tx, point.tz) });
      return { x, y, z, heading: Math.atan2(point.tx, point.tz) };
    }
    return undefined;
  };
  const put = (mesh: THREE.InstancedMesh, key: keyof typeof counts, x: number, y: number, z: number,
    rotY: number, sx: number, sy: number, sz: number, rotZ = 0): void => {
    transform.position.set(x, y, z);
    transform.rotation.set(0, rotY, rotZ);
    transform.scale.set(sx, sy, sz);
    transform.updateMatrix();
    mesh.setMatrixAt(counts[key]++, transform.matrix);
  };
  for (let i = 0; i < 2; i++) {
    const at = spot(i ? 0.56 : 0.035, i ? -1 : 1, 40, 22);
    if (!at) continue;
    [[18, 5], [12, 5], [7, 5]].reduce((base, [size, height]) => {
      put(pyramids, 'pyramids', at.x, at.y + base + height / 2, at.z, at.heading, size, height, size);
      return base + height;
    }, 0);
  }
  for (let i = 0; i < 24; i++) {
    const at = spot((i + 0.5) / 24, i % 2 ? -1 : 1, 7 + random() * 3, 1);
    if (at) put(columns, 'columns', at.x, at.y + 2.25, at.z, 0, 1, 1, 1);
  }
  for (let i = 0; i < 6; i++) {
    const at = spot((i + 0.25) / 6, i % 2 ? 1 : -1, 16, 6);
    if (!at) continue;
    const gx = Math.cos(at.heading) * 3, gz = -Math.sin(at.heading) * 3;
    put(arches, 'arches', at.x - gx, at.y + 3, at.z - gz, at.heading, 1.2, 6, 1.2);
    put(arches, 'arches', at.x + gx, at.y + 2, at.z + gz, at.heading, 1.2, 4, 1.2); // broken stump
    put(arches, 'arches', at.x - gx * 0.3, at.y + 5.6, at.z - gz * 0.3, at.heading, 4.4, 0.9, 1.2, 0.25); // fallen lintel
    for (let j = 0; j < (i < 4 ? 7 : 6); j++) {
      const along = -2.85 + j * 0.63;
      const face = j % 2 ? 0.64 : -0.64;
      put(vines, 'vines', at.x + Math.cos(at.heading) * along + Math.sin(at.heading) * face,
        at.y + 5.7 + (along + 0.9) * 0.25, at.z - Math.sin(at.heading) * along + Math.cos(at.heading) * face,
        at.heading, 1, 0.55 + random(), 1);
    }
  }
  for (const [mesh, key] of [[pyramids, 'pyramids'], [columns, 'columns'], [arches, 'arches'], [vines, 'vines']] as const) {
    mesh.count = counts[key];
    mesh.computeBoundingSphere();
    scene.add(mesh);
  }
}
