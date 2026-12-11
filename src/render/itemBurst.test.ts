import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ItemBurstSystem, itemScreenFlash } from './itemBurst';
import type { RaceEvent } from '../sim/types';

function pool(scene: THREE.Scene, geometry: string): THREE.InstancedMesh {
  let found: THREE.InstancedMesh | undefined;
  scene.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh && obj.geometry.type === geometry) found = obj;
  });
  if (!found) throw new Error(`Missing burst pool: ${geometry}`);
  return found;
}

function instance(mesh: THREE.InstancedMesh, index = 0) {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  return { position: new THREE.Vector3().setFromMatrixPosition(matrix), scale: new THREE.Vector3().setFromMatrixScale(matrix) };
}

const opacity = (mesh: THREE.InstancedMesh, index = 0) => mesh.geometry.getAttribute('instanceOpacity').getX(index);

describe('itemScreenFlash', () => {
  it('ignores remote hits, remote boosts and weak local boosts', () => {
    expect(itemScreenFlash([], 2)).toBeNull();
    expect(itemScreenFlash([
      { type: 'hit', kartId: 0 }, { type: 'boost', kartId: 0, value: 4 },
      { type: 'boost', kartId: 2 }, { type: 'boost', kartId: 2, value: 1 },
    ], 2)).toBeNull();
  });

  it('uses a subtle gold or cyan flash for strong local boosts', () => {
    const fast: RaceEvent = { type: 'boost', kartId: 2, value: 2 };
    const faster: RaceEvent = { type: 'boost', kartId: 2, value: 4 };
    expect(itemScreenFlash([fast], 2)).toMatchObject({ color: '#ffd65c' });
    const flash = itemScreenFlash([faster, fast], 2);
    expect(flash).toMatchObject({ color: '#65e5ff' });
    expect(flash?.intensity).toBeLessThan(0.2);
  });

  it('prioritizes lightning over local damage and local damage over boosts', () => {
    const hit: RaceEvent = { type: 'hit', kartId: 2 };
    const boost: RaceEvent = { type: 'boost', kartId: 2, value: 3 };
    const storm: RaceEvent = { type: 'storm', kartId: 3, value: 1 << 2 };
    expect(itemScreenFlash([hit, boost], 2)).toMatchObject({ color: '#ff6545' });
    expect(itemScreenFlash([storm, hit, boost], 2)).toMatchObject({ color: '#c1e7ff' });
    expect(itemScreenFlash([boost, hit, storm], 2)).toEqual(itemScreenFlash([storm], 2));
  });
});

describe('ItemBurstSystem', () => {
  it('expands and fades a world-space shockwave and explosion core independently', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const rings = pool(scene, 'RingGeometry');
    const cores = pool(scene, 'IcosahedronGeometry');
    expect([rings.count, cores.count]).toEqual([0, 0]);
    bursts.spawn('explosion', 2, 6, 8, 0x52ddff);
    bursts.update(0, false);
    expect([rings.count, cores.count]).toEqual([1, 1]);
    const ringStart = instance(rings);
    const coreStart = instance(cores);
    const coreOpacity = opacity(cores);
    const ringOpacity = opacity(rings);
    const tint = new THREE.Color();
    cores.getColorAt(0, tint);
    expect(tint.getHex()).toBe(0x52ddff);
    expect(coreStart.position.toArray()).toEqual([2, 6, 8]);
    bursts.update(0.16, false);
    expect(instance(rings).scale.x).toBeGreaterThan(ringStart.scale.x);
    expect(instance(cores).scale.x).toBeGreaterThan(coreStart.scale.x);
    expect(opacity(rings)).toBeLessThan(ringOpacity);
    expect(opacity(cores)).toBeLessThan(coreOpacity);
    bursts.update(1, false);
    expect([rings.count, cores.count]).toEqual([0, 0]);
    bursts.dispose();
  });

  it('throws sparks in different directions before gravity pulls them down', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const sparks = pool(scene, 'OctahedronGeometry');
    bursts.spawn('use', 0, 0, 0);
    expect(sparks.count).toBeGreaterThan(1);
    const initial = instance(sparks).position;
    bursts.update(0.12, false);
    const early = instance(sparks).position;
    expect(early.distanceTo(instance(sparks, 1).position)).toBeGreaterThan(0.1);
    expect(early.y).toBeGreaterThan(initial.y);
    bursts.update(0.26, false);
    expect(instance(sparks).position.y).toBeLessThan(early.y);
    bursts.dispose();
  });

  it('gives a hit a core and a shield a ring, while boost emits sparks', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    bursts.spawn('hit', 0, 0, 0);
    expect(pool(scene, 'IcosahedronGeometry').count).toBe(1);
    bursts.clear();
    bursts.spawn('shield', 0, 0, 0);
    expect(pool(scene, 'RingGeometry').count).toBe(1);
    bursts.clear();
    bursts.spawn('boost', 0, 0, 0);
    expect(pool(scene, 'OctahedronGeometry').count).toBeGreaterThan(0);
    bursts.dispose();
  });

  it('anchors a white-blue lightning column at ground level for 0.35 seconds', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const bolts = pool(scene, 'CylinderGeometry');
    bursts.spawn('zap', 4, 5, 6);
    const { position, scale } = instance(bolts);
    expect(bolts.count).toBe(1);
    expect(position.y - scale.y / 2).toBeCloseTo(5);
    expect(scale.y).toBeGreaterThan(4);
    const tint = new THREE.Color();
    bolts.getColorAt(0, tint);
    expect(tint.b).toBeGreaterThan(tint.r);
    bursts.update(0.34, false);
    expect(bolts.count).toBe(1);
    bursts.update(0.01, false);
    expect(bolts.count).toBe(0);
    bursts.dispose();
  });

  it('bounds active counts and reuses the same four draw meshes after clear', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const meshes = scene.children.slice() as THREE.InstancedMesh[];
    const counts = () => meshes.map((mesh) => mesh.count);
    const capacities = [12, 8, 96, 8];
    for (let i = 0; i < 32; i++) {
      bursts.spawn('explosion', i, 0, 0);
      bursts.spawn('zap', i, 0, 0);
    }
    expect(counts()).toEqual(capacities);
    bursts.clear();
    expect(counts()).toEqual([0, 0, 0, 0]);
    bursts.spawn('explosion', 500, 0, 0);
    expect(instance(pool(scene, 'IcosahedronGeometry')).position.x).toBe(500);
    expect(scene.children).toEqual(meshes);
    bursts.dispose();
  });

  it('damps motion and expires sparks sooner with reduced motion', () => {
    const normal = new THREE.Scene();
    const reduced = new THREE.Scene();
    const a = new ItemBurstSystem(normal);
    const b = new ItemBurstSystem(reduced);
    a.spawn('explosion', 0, 0, 0);
    b.spawn('explosion', 0, 0, 0);
    a.update(0.12, false);
    b.update(0.12, true);
    const fast = pool(normal, 'OctahedronGeometry');
    const slow = pool(reduced, 'OctahedronGeometry');
    expect(instance(slow).position.length()).toBeLessThan(instance(fast).position.length());
    expect(instance(slow).scale.x).toBeLessThan(instance(fast).scale.x);
    a.update(0.24, false);
    b.update(0.24, true);
    expect(fast.count).toBeGreaterThan(0);
    expect(slow.count).toBe(0);
    a.dispose();
    b.dispose();
  });

  it('ignores invalid deltas without changing live instances', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    bursts.spawn('explosion', 0, 0, 0);
    const rings = pool(scene, 'RingGeometry');
    const before = instance(rings);
    for (const dt of [NaN, Infinity, -Infinity, -0.1]) bursts.update(dt, true);
    expect(instance(rings)).toEqual(before);
    expect(rings.count).toBe(1);
    bursts.dispose();
  });

  it('detaches and disposes pooled GPU resources once', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const released: THREE.EventDispatcher<{ dispose: object }>[] = [];
    const meshes = scene.children as THREE.InstancedMesh[];
    const sources = new Set<THREE.EventDispatcher<{ dispose: object }>>(
      meshes.flatMap((mesh) => [mesh, mesh.geometry, mesh.material as THREE.Material]),
    );
    for (const source of sources) source.addEventListener('dispose', () => released.push(source));
    bursts.dispose();
    bursts.dispose();
    bursts.spawn('hit', 0, 0, 0);
    expect(scene.children).toHaveLength(0);
    expect(released).toHaveLength(9);
    expect(new Set(released)).toEqual(sources);
  });
});
