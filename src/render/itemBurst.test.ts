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

  it('ignores non-finite boost values instead of treating them as a strong boost', () => {
    for (const value of [Infinity, -Infinity, NaN]) {
      expect(itemScreenFlash([{ type: 'boost', kartId: 2, value }], 2)).toBeNull();
    }
    expect(itemScreenFlash([{ type: 'boost', kartId: 2, value: Infinity }, { type: 'boost', kartId: 2, value: 2 }], 2))
      .toMatchObject({ color: '#ffd65c' });
  });

  it('uses a clearly visible gold or cyan flash for strong local boosts', () => {
    const fast: RaceEvent = { type: 'boost', kartId: 2, value: 2 };
    const faster: RaceEvent = { type: 'boost', kartId: 2, value: 4 };
    expect(itemScreenFlash([fast], 2)).toMatchObject({ color: '#ffd65c' });
    const flash = itemScreenFlash([faster, fast], 2);
    expect(flash).toMatchObject({ color: '#65e5ff' });
    expect(flash?.intensity).toBeGreaterThanOrEqual(0.28);
    expect(flash?.intensity).toBeLessThanOrEqual(0.32);
    expect(itemScreenFlash([fast], 2)?.intensity).toBeCloseTo(0.28);
  });

  it('flashes local use gold, aura_start rainbow magenta and block emerald, but never remote ones', () => {
    const use = itemScreenFlash([{ type: 'use', kartId: 2 }], 2);
    const aura = itemScreenFlash([{ type: 'aura_start', kartId: 2 }], 2);
    const block = itemScreenFlash([{ type: 'block', kartId: 2 }], 2);
    expect(use).toEqual({ color: '#ffe45e', intensity: 0.24 });
    expect(aura).toEqual({ color: '#ff5ce6', intensity: 0.34 });
    expect(block).toEqual({ color: '#4dffb8', intensity: 0.24 });
    expect(itemScreenFlash([
      { type: 'use', kartId: 0 }, { type: 'aura_start', kartId: 0 }, { type: 'block', kartId: 0 },
      { type: 'pickup', kartId: 2 },
    ], 2)).toBeNull();
  });

  it('exposes the agreed intensity ladder: storm > hit > aura > strong boost > use/block', () => {
    const storm = itemScreenFlash([{ type: 'storm', kartId: 0 }], 2)!;
    const hit = itemScreenFlash([{ type: 'hit', kartId: 2 }], 2)!;
    const aura = itemScreenFlash([{ type: 'aura_start', kartId: 2 }], 2)!;
    const cyan = itemScreenFlash([{ type: 'boost', kartId: 2, value: 3 }], 2)!;
    const use = itemScreenFlash([{ type: 'use', kartId: 2 }], 2)!;
    expect(storm.intensity).toBeCloseTo(0.54);
    expect(hit.intensity).toBeCloseTo(0.42);
    expect([storm, hit, aura, cyan, use].map((f) => f.intensity)).toEqual(
      [...[storm, hit, aura, cyan, use].map((f) => f.intensity)].sort((a, b) => b - a));
  });

  it('orders aura_start and block above boost and use when events coincide', () => {
    const use: RaceEvent = { type: 'use', kartId: 2 };
    const boost: RaceEvent = { type: 'boost', kartId: 2, value: 4 };
    expect(itemScreenFlash([use, boost], 2)).toMatchObject({ color: '#65e5ff' });
    expect(itemScreenFlash([boost, { type: 'block', kartId: 2 }], 2)).toMatchObject({ color: '#4dffb8' });
    expect(itemScreenFlash([boost, { type: 'block', kartId: 2 }, { type: 'aura_start', kartId: 2 }], 2)).toMatchObject({ color: '#ff5ce6' });
    expect(itemScreenFlash([{ type: 'aura_start', kartId: 2 }, { type: 'hit', kartId: 2 }], 2)).toMatchObject({ color: '#ff6545' });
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
    expect([rings.count, cores.count]).toEqual([3, 2]); // triple shockwave, flame core + bright center
    const ringStart = instance(rings);
    const coreStart = instance(cores);
    const coreOpacity = opacity(cores);
    const ringOpacity = opacity(rings);
    expect(coreOpacity).toBeCloseTo(0.28);
    expect(ringOpacity).toBeCloseTo(0.34);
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

  it('layers every burst kind with the agreed rings, cores, columns and small sparks', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const rings = pool(scene, 'RingGeometry');
    const cores = pool(scene, 'IcosahedronGeometry');
    const sparks = pool(scene, 'OctahedronGeometry');
    const columns = pool(scene, 'CylinderGeometry');
    const spikes = pool(scene, 'ConeGeometry');
    const expected = {
      use: { rings: 2, cores: 1, columns: 0, sparks: 38, spikes: 13 },
      boost: { rings: 2, cores: 1, columns: 0, sparks: 38, spikes: 12 },
      explosion: { rings: 3, cores: 2, columns: 0, sparks: 56, spikes: 17 },
      hit: { rings: 2, cores: 1, columns: 0, sparks: 36, spikes: 12 },
      zap: { rings: 2, cores: 1, columns: 5, sparks: 44, spikes: 14 },
      shield: { rings: 2, cores: 1, columns: 0, sparks: 36, spikes: 11 },
    } as const;
    for (const [kind, want] of Object.entries(expected)) {
      bursts.clear();
      bursts.spawn(kind as keyof typeof expected, 0, 0, 0);
      expect(rings.count, `${kind} rings`).toBe(want.rings);
      expect(cores.count, `${kind} cores`).toBe(want.cores);
      expect(columns.count, `${kind} columns`).toBe(want.columns);
      expect(spikes.count, kind).toBe(want.spikes);
      const tint = new THREE.Color();
      const tones = new Set<number>();
      for (let i = 0; i < sparks.count; i++) {
        sparks.getColorAt(i, tint);
        tones.add(tint.getHex());
      }
      expect(tones.size).toBeGreaterThanOrEqual(3);
      expect(sparks.count, `${kind} sparks`).toBeGreaterThanOrEqual(want.sparks);
      for (let i = 0; i < sparks.count; i++) {
        const size = instance(sparks, i).scale.x;
        expect(size, `${kind} spark ${i}`).toBeGreaterThanOrEqual(0.055 * 1.55 - 1e-6);
        expect(size).toBeLessThanOrEqual(0.1 * 1.55 + 1e-6);
      }
    }
    bursts.dispose();
  });

  it('keeps overlapping details saturated and clear of the burst origin at peak brightness', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const heading = Math.PI / 2; // The chase camera looks along X, so Z is lateral.
    for (const kind of ['use', 'boost', 'zap', 'hit'] as const) bursts.spawn(kind, 0, 0, 0, undefined, heading);
    bursts.update(0.08, false);
    const sparks = pool(scene, 'OctahedronGeometry');
    const rays = pool(scene, 'ConeGeometry');
    const bolts = pool(scene, 'CylinderGeometry');
    for (const mesh of [sparks, rays, bolts]) {
      expect((mesh.material as THREE.Material).blending).toBe(THREE.NormalBlending);
    }
    for (let i = 0; i < sparks.count; i++) {
      expect(Math.abs(instance(sparks, i).position.z)).toBeGreaterThan(1.5);
    }
    expect(opacity(sparks)).toBeLessThan(0.65 * 0.90 / 0.68);
    expect(opacity(bolts)).toBeGreaterThan(0.85);
    // The first cone is the dim vertical use pillar.
    for (let i = 1; i < rays.count; i++) expect(Math.abs(instance(rays, i).position.z)).toBeGreaterThan(1.4);
    expect(instance(rays, 1).scale.x).toBeGreaterThan(0.11);
    expect(opacity(rays, 1)).toBeGreaterThan(0.75);
    bursts.dispose();
  });

  it('spawns a saturated highlight ring inside a tinted outer ring', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const rings = pool(scene, 'RingGeometry');
    bursts.spawn('use', 0, 0, 0, 0xff0000);
    const outer = new THREE.Color();
    const inner = new THREE.Color();
    rings.getColorAt(0, outer);
    rings.getColorAt(1, inner);
    expect(outer.getHex()).toBe(0xff0000);
    expect(inner.g).toBeGreaterThan(outer.g);
    expect(inner.b).toBeGreaterThan(outer.b);
    expect(inner.g).toBeLessThan(0.1);
    expect(inner.b).toBeLessThan(0.1);
    bursts.update(0.1, false);
    expect(instance(rings, 0).scale.x).toBeGreaterThan(instance(rings, 1).scale.x);
    bursts.dispose();
  });

  it('uses a thick ring band that is visible at speed', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const geometry = pool(scene, 'RingGeometry').geometry as THREE.RingGeometry;
    expect(geometry.parameters.innerRadius).toBeGreaterThanOrEqual(0.56);
    expect(geometry.parameters.innerRadius).toBeLessThanOrEqual(0.62);
    expect(geometry.parameters.outerRadius).toBe(1);
    bursts.dispose();
  });

  it('grows the explosion shockwave to a 10 m class outer ring', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const rings = pool(scene, 'RingGeometry');
    bursts.spawn('explosion', 0, 0, 0);
    bursts.update(0.54, false);
    expect(instance(rings, 0).scale.x).toBeGreaterThan(10);
    bursts.dispose();
  });

  it('anchors five slender, tapered, differently yawed lightning bolts at ground level', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const bolts = pool(scene, 'CylinderGeometry');
    bursts.spawn('zap', 4, 5, 6);
    expect(bolts.count).toBe(5);
    const { radiusTop, radiusBottom } = (bolts.geometry as THREE.CylinderGeometry).parameters;
    expect(radiusTop).toBeLessThan(radiusBottom);
    const heights = new Set<number>();
    for (let i = 0; i < 5; i++) {
      const { position, scale } = instance(bolts, i);
      expect(position.y - scale.y / 2).toBeCloseTo(5);
      expect(scale.y).toBeGreaterThanOrEqual(12);
      expect(scale.y).toBeLessThanOrEqual(18);
      expect(scale.x * radiusBottom).toBeLessThanOrEqual(0.21);
      expect(scale.x * radiusBottom).toBeGreaterThanOrEqual(0.15);
      heights.add(scale.y);
    }
    expect(heights.size).toBe(5);
    const yaw = (i: number) => {
      const m = new THREE.Matrix4();
      bolts.getMatrixAt(i, m);
      return new THREE.Euler().setFromRotationMatrix(m).y;
    };
    expect(yaw(0)).not.toBeCloseTo(yaw(1));
    const tint = new THREE.Color();
    bolts.getColorAt(0, tint);
    expect(tint.b).toBeGreaterThan(tint.r);
    bursts.update(0.35, false);
    expect(bolts.count).toBe(5);
    bursts.update(0.1, false); // staggered 0.368-0.44 s lifetimes
    expect(bolts.count).toBe(0);
    bursts.dispose();
  });

  it('lets the first bolt outlive the others by a staggered tail', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const bolts = pool(scene, 'CylinderGeometry');
    bursts.spawn('zap', 0, 0, 0);
    bursts.update(0.43, false);
    expect(bolts.count).toBe(1);
    bursts.update(0.02, false);
    expect(bolts.count).toBe(0);
    bursts.dispose();
  });

  it('lifts a light pillar from below the kart for item use and shield', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const columns = pool(scene, 'ConeGeometry');
    for (const kind of ['use', 'shield', 'explosion'] as const) {
      bursts.clear();
      bursts.spawn(kind, 0, 1, 0);
      const { position, scale } = instance(columns);
      expect(position.y).toBeCloseTo(0.3);
      expect(scale.y).toBeGreaterThanOrEqual(7);
    }
    bursts.dispose();
  });

  it('bounds active counts to the enlarged pools and reuses the same five draw meshes after clear', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    const meshes = scene.children.slice() as THREE.InstancedMesh[];
    const counts = () => meshes.map((mesh) => mesh.count);
    const capacities = meshes.map(mesh => mesh.instanceMatrix.count);
    for (let i = 0; i < 64; i++) {
      bursts.spawn('explosion', i, 0, 0);
      bursts.spawn('zap', i, 0, 0);
      bursts.spawn('use', i, 0, 0);
    }
    expect(counts()).toEqual(capacities);
    bursts.clear();
    expect(counts()).toEqual([0, 0, 0, 0, 0]);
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

  it('shrinks columns and rings under reduced motion and expires them sooner', () => {
    const normal = new THREE.Scene();
    const reduced = new THREE.Scene();
    const a = new ItemBurstSystem(normal);
    const b = new ItemBurstSystem(reduced);
    a.spawn('zap', 0, 0, 0);
    a.spawn('hit', 0, 0, 0);
    b.update(0, true);
    b.spawn('zap', 0, 0, 0);
    b.spawn('hit', 0, 0, 0);
    expect(instance(pool(reduced, 'CylinderGeometry')).scale.y).toBeLessThan(instance(pool(normal, 'CylinderGeometry')).scale.y);
    expect(instance(pool(reduced, 'CylinderGeometry')).scale.x).toBeLessThan(instance(pool(normal, 'CylinderGeometry')).scale.x);
    // Compare ring scale while both sides still have live rings.
    a.update(0.1, false);
    b.update(0.1, true);
    expect(pool(normal, 'RingGeometry').count).toBeGreaterThan(0);
    expect(pool(reduced, 'RingGeometry').count).toBeGreaterThan(0);
    expect(instance(pool(reduced, 'RingGeometry')).scale.x).toBeLessThan(instance(pool(normal, 'RingGeometry')).scale.x);
    a.update(0.15, false);
    b.update(0.16, true);
    expect(pool(normal, 'CylinderGeometry').count).toBe(5);
    expect(pool(reduced, 'CylinderGeometry').count).toBe(0);
    a.dispose();
    b.dispose();
  });

  it('keeps every bolt of a use + 7 zaps (8-kart storm) without dropping any', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    bursts.spawn('use', 0, 0, 0);
    for (let i = 1; i <= 7; i++) bursts.spawn('zap', i * 3, 0, i * 2);
    const columns = pool(scene, 'CylinderGeometry');
    expect(columns.count).toBe(35);
    expect(instance(pool(scene, 'ConeGeometry'), 0).position.x).toBe(0);
    expect(pool(scene, 'OctahedronGeometry').count).toBe(38 + 7 * 44);
    bursts.dispose();
  });

  it('ignores invalid deltas without changing live instances', () => {
    const scene = new THREE.Scene();
    const bursts = new ItemBurstSystem(scene);
    bursts.spawn('explosion', 0, 0, 0);
    const rings = pool(scene, 'RingGeometry');
    const before = instance(rings);
    for (const dt of [NaN, Infinity, -Infinity, -0.1]) bursts.update(dt, true);
    expect(instance(rings)).toEqual(before);
    expect(rings.count).toBe(3);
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
    expect(released).toHaveLength(12);
    expect(new Set(released)).toEqual(sources);
  });
});
