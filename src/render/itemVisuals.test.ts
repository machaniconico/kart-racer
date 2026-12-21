import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createRace } from '../sim/race';
import { attachKartEffects, KartPlasmaBatches, BOLT_TRAIL_COUNT, boxCoreRadius, createBoxAnim, createEntityMesh, createWarmupMeshes, entityPose, boltTrailSpark, createHitTracker, hitElapsed, hitSquash, projectileTrailColor, projectileTrailSpark, stepBoxAnim, updateKartEffects } from './itemVisuals';

function kartVisual() {
  const root = new THREE.Group();
  const material = new THREE.MeshLambertMaterial({ color: 0x55bb77, emissive: 0x102030, emissiveIntensity: 0.2 });
  root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 1, 3), material));
  return { root, material, effects: attachKartEffects(root), kart: createRace(42).karts[0] };
}

describe('item meshes', () => {
  for (const kind of ['bolt', 'trap', 'seeker', 'skycomet', 'bomb', 'decoy', 'orbit'] as const) {
    it(`${kind} shares a single draw mesh without a shadow pass`, () => {
      const mesh = createEntityMesh(kind);
      const other = createEntityMesh(kind);
      expect(mesh).not.toBe(other);
      expect(mesh.geometry).toBe(other.geometry);
      expect(mesh.material).toBe(other.material);
      expect(mesh.children).toHaveLength(0);
      expect(Array.isArray(mesh.material)).toBe(false);
      expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
      const finish = mesh.material as THREE.MeshStandardMaterial;
      expect(finish.emissiveIntensity).toBeGreaterThan(1);
      expect(finish.metalness).toBeGreaterThan(0);
      expect(mesh.castShadow).toBe(false);
      expect((mesh.material as THREE.Material).transparent).toBe(false);
      mesh.geometry.computeBoundingSphere();
      expect(mesh.geometry.boundingSphere!.radius).toBeGreaterThan(0);
      expect(Number.isFinite(mesh.geometry.boundingSphere!.radius)).toBe(true);
      expect(entityPose(mesh).lift).toBeGreaterThan(0);
    });
  }

  it('gives new entities distinct silhouettes and heading-following homing projectiles', () => {
    const meshes = (['seeker', 'skycomet', 'bomb', 'decoy'] as const).map(createEntityMesh);
    expect(new Set(meshes.map((mesh) => mesh.geometry)).size).toBe(4);
    for (const mesh of meshes) {
      expect(mesh.geometry.getAttribute('color').count).toBe(mesh.geometry.getAttribute('position').count);
      expect(mesh.geometry.groups).toHaveLength(0);
    }
    expect(entityPose(meshes[0]).spin).toBe(false);
    expect(entityPose(meshes[1]).spin).toBe(false);
  });
});

describe('kart item effects', () => {
  it('starts hidden and restores size, original emissive material, and boost flame after effects expire', () => {
    const { root, material, effects, kart } = kartVisual();
    expect([effects.flame, ...effects.orbit, effects.held].every((mesh) => !mesh.visible)).toBe(true);
    const children = root.children.length;
    const originalEmissive = material.emissive.clone();
    const originalColor = material.color.clone();
    kart.effects.shrinkTime = 5;
    kart.effects.auraTime = 7;
    kart.effects.autoTime = 4;
    updateKartEffects(effects, kart, 1);
    expect(root.scale.toArray()).toEqual([0.6, 0.6, 0.6]);
    expect(material.emissiveIntensity).toBeGreaterThan(0.4);
    expect(material.emissive.equals(originalEmissive)).toBe(false);
    expect(material.color.equals(originalColor)).toBe(true);
    expect(effects.flame.visible).toBe(true);
    expect(effects.flame.material.color.getHex()).toBe(0x65e5ff);
    expect(root.children).toHaveLength(children);

    kart.effects.shrinkTime = kart.effects.auraTime = kart.effects.autoTime = 0;
    updateKartEffects(effects, kart, 2);
    expect(root.scale.toArray()).toEqual([1, 1, 1]);
    expect(material.emissive.equals(originalEmissive)).toBe(true);
    expect(material.emissiveIntensity).toBe(0.2);
    expect(effects.flame.visible).toBe(false);
    kart.boostTime = 1;
    updateKartEffects(effects, kart, 3);
    expect(effects.flame.visible).toBe(true);
    expect(effects.flame.material.color.getHex()).toBe(0xffd863);
  });

  it('cycles Standard material emissive while preserving its original state', () => {
    const root = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({ emissive: 0x102030, emissiveIntensity: 0.2 });
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), [material, material]));
    const effects = attachKartEffects(root);
    const kart = createRace(42).karts[0];
    expect(effects.auraMaterials).toHaveLength(1);
    kart.effects.auraTime = 3;
    updateKartEffects(effects, kart, 0, 0, false);
    const first = material.emissive.getHex();
    updateKartEffects(effects, kart, 0.5, 0, false);
    expect(material.emissive.getHex()).not.toBe(first);
    expect(material.emissiveIntensity).toBeGreaterThan(0.4);
    kart.effects.auraTime = 0;
    updateKartEffects(effects, kart, 1, 0, false);
    expect(material.emissive.getHex()).toBe(0x102030);
    expect(material.emissiveIntensity).toBe(0.2);
  });

  it('adds a contrasting flame lick to both boost modes', () => {
    const { effects, kart } = kartVisual();
    const core = effects.flame.children[0] as THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
    expect(core).toBeInstanceOf(THREE.Mesh);
    kart.boostTime = 1;
    updateKartEffects(effects, kart, 0, 0, false);
    const boostColor = core.material.color.getHex();
    const shock = effects.exhaust;
    expect(shock.parent).toBe(effects.flame);
    expect(shock.material.blending).toBe(THREE.AdditiveBlending);
    const radius = shock.scale.x;
    const firstScale = core.scale.y;
    expect(boostColor).not.toBe(effects.flame.material.color.getHex());
    updateKartEffects(effects, kart, 0.12, 0, false);
    expect(shock.scale.x).not.toBe(radius);
    expect(core.scale.y).not.toBe(firstScale);
    kart.effects.autoTime = 1;
    updateKartEffects(effects, kart, 0.2, 0, true);
    const stillScale = core.scale.y;
    expect(core.material.color.getHex()).not.toBe(boostColor);
    expect(core.material.color.getHex()).not.toBe(effects.flame.material.color.getHex());
    updateKartEffects(effects, kart, 1, 0, true);
    expect(core.scale.y).toBe(stillScale);
  });

  it('keeps per-kart flame colors and aura state independent', () => {
    const a = kartVisual();
    const b = kartVisual();
    a.kart.effects.auraTime = a.kart.effects.autoTime = 2;
    b.kart.boostTime = 2;
    updateKartEffects(a.effects, a.kart, 1);
    updateKartEffects(b.effects, b.kart, 1);
    expect(b.material.emissiveIntensity).toBe(0.2);
    expect(a.effects.flame.material.color.getHex()).toBe(0x65e5ff);
    expect(b.effects.flame.material.color.getHex()).toBe(0xffd863);
    expect(a.effects.flame.geometry).toBe(b.effects.flame.geometry);
  });

  it('renders orbit counts/kinds and synchronizes world positions from race time despite shrink/heading', () => {
    const { effects, kart, root } = kartVisual();
    kart.effects.orbitCount = 3;
    kart.effects.orbitKind = 1;
    kart.effects.shrinkTime = 5;
    root.rotation.y = 1.4;
    updateKartEffects(effects, kart, 5, 2);
    root.updateMatrixWorld(true);
    const positions = effects.orbit.map((mesh) => mesh.getWorldPosition(new THREE.Vector3()));
    effects.orbit.forEach((mesh, index) => {
      expect(mesh.visible).toBe(true);
      expect(mesh.geometry).toBe(createEntityMesh('trap').geometry);
      expect(Math.hypot(positions[index].x, positions[index].z)).toBeCloseTo(2.2);
      expect(positions[index].y).toBeCloseTo(0.7);
      expect(mesh.getWorldScale(new THREE.Vector3()).x).toBeCloseTo(1);
    });
    updateKartEffects(effects, kart, 20, 2);
    root.updateMatrixWorld(true);
    effects.orbit.forEach((mesh, index) => expect(mesh.getWorldPosition(new THREE.Vector3()).distanceTo(positions[index])).toBeCloseTo(0));
    kart.effects.orbitKind = 2;
    kart.effects.orbitCount = 1;
    updateKartEffects(effects, kart, 20, 2);
    expect(effects.orbit.map((mesh) => mesh.visible)).toEqual([true, false, false]);
    expect(effects.orbit[0].geometry).toBe(createEntityMesh('bolt').geometry);
    kart.effects.orbitCount = 0;
    updateKartEffects(effects, kart, 20, 2);
    expect(effects.orbit.every((mesh) => !mesh.visible)).toBe(true);
  });

  it('reuses one held item mesh behind the kart and hides it on release', () => {
    const { effects, kart, root } = kartVisual();
    kart.effects.holding = 1;
    kart.effects.shrinkTime = 5;
    for (const item of ['trap', 'bolt', 'decoy', 'bomb'] as const) {
      kart.item = item;
      updateKartEffects(effects, kart, 1);
      root.updateMatrixWorld(true);
      expect(effects.held.visible).toBe(true);
      expect(effects.held.geometry).toBe(createEntityMesh(item).geometry);
      expect(effects.held.getWorldPosition(new THREE.Vector3()).z).toBeCloseTo(-2.2);
    }
    kart.effects.holding = 0;
    updateKartEffects(effects, kart, 2);
    expect(effects.held.visible).toBe(false);
  });
});

describe('item box and hit animation', () => {
  it('shrinks within 0.15 s after pickup and grows back in 0.4 s with ease-out', () => {
    const anim = createBoxAnim();
    expect(stepBoxAnim(anim, true, 1 / 60)).toBe(1);
    expect(stepBoxAnim(anim, false, 0.15)).toBe(0);
    const early = stepBoxAnim(anim, true, 0.1);
    expect(early).toBeGreaterThan(0.1 / 0.4);
    expect(stepBoxAnim(anim, true, 0.3)).toBe(1);
  });

  it('pulses the core 0.55-0.75 at 2 Hz and holds still under reduced motion', () => {
    expect(boxCoreRadius(0.125, false)).toBeCloseTo(0.75);
    expect(boxCoreRadius(0.375, false)).toBeCloseTo(0.55);
    expect(boxCoreRadius(0.125, true)).toBeCloseTo(0.65);
  });

  it('squashes y to 0.7 for 0.2 s after the hit origin', () => {
    expect(hitSquash(Infinity)).toBe(1);
    expect(hitSquash(0)).toBeCloseTo(1);
    expect(hitSquash(0.1)).toBeCloseTo(0.7);
    expect(hitSquash(0.2)).toBeCloseTo(1);
    const { effects, kart } = kartVisual();
    updateKartEffects(effects, kart, 0, 0, false, 0.1);
    expect(effects.root.scale.y).toBeCloseTo(0.7);
  });

  it('times the squash from the rising spinTime edge for any start value, and ignores falls', () => {
    for (const start of [1.05, 1.0, 1.5]) {
      const tracker = createHitTracker();
      expect(hitElapsed(tracker, 0, false, 1)).toBe(Infinity);
      expect(hitElapsed(tracker, start, false, 2)).toBe(0);
      expect(hitElapsed(tracker, start - 0.1, false, 2.1)).toBeCloseTo(0.1);
      expect(hitElapsed(tracker, start - 0.3, false, 2.3)).toBeCloseTo(0.3);
    }
    const fall = createHitTracker();
    expect(hitElapsed(fall, 1.5, true, 5)).toBe(Infinity);
    expect(hitElapsed(fall, 1.4, false, 5.1)).toBe(Infinity);
  });

  it('shows the aura ring only while aura is active, with two additive colors', () => {
    const { effects, kart } = kartVisual();
    updateKartEffects(effects, kart, 0, 0, false);
    expect(effects.ring.visible).toBe(false);
    kart.effects.auraTime = 3;
    updateKartEffects(effects, kart, 0.2, 0.2, false);
    expect(effects.ring.visible).toBe(true);
    expect(effects.ring.scale.x).not.toBeCloseTo(1);
    updateKartEffects(effects, kart, 0.2, 0.2, true);
    expect(effects.ring.scale.x).toBeCloseTo(1);
    expect(effects.ring.material.blending).toBe(THREE.AdditiveBlending);
    expect(effects.tiltRing.material.blending).toBe(THREE.AdditiveBlending);
    expect(effects.ring.material.color.equals(effects.tiltRing.material.color)).toBe(false);
  });

  it('animates a tilted rainbow ring and stops it with reduced motion', () => {
    const { effects, kart } = kartVisual();
    const tilt = effects.ring.children[0] as THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
    expect(tilt).toBeInstanceOf(THREE.Mesh);
    expect(tilt.rotation.x).not.toBe(0);
    kart.effects.auraTime = 3;
    updateKartEffects(effects, kart, 0, 0, false);
    const startColor = tilt.material.color.getHex();
    updateKartEffects(effects, kart, 0.5, 0, false);
    expect(effects.ring.rotation.z).not.toBe(0);
    expect(tilt.material.color.getHex()).not.toBe(startColor);
    updateKartEffects(effects, kart, 1, 0, true);
    const stillColor = tilt.material.color.getHex();
    updateKartEffects(effects, kart, 1.5, 0, true);
    expect(effects.ring.rotation.z).toBe(0);
    expect(tilt.material.color.getHex()).toBe(stillColor);
  });

  it('gives seekers and skycomets distinct reusable trail calculations', () => {
    expect(BOLT_TRAIL_COUNT).toBe(8);
    expect(projectileTrailColor('bolt')).toBe(0xffdc41);
    expect(projectileTrailColor('seeker')).toBe(0xff5340);
    expect(projectileTrailColor('skycomet')).toBe(0x64e5ff);
    expect(projectileTrailColor('bomb')).toBeNull();
    const out = { x: 0, z: 0, scale: 0 };
    expect(projectileTrailSpark('bolt', 0.2, 3, out)).toBe(out);
    expect(out).toEqual(boltTrailSpark(0.2, 3));
    expect(projectileTrailSpark('skycomet', 0, 3, out).z).toBeLessThan(boltTrailSpark(0, 3).z);
  });

  it('lays bolt trail sparks behind the heading, shrinking', () => {
    const first = boltTrailSpark(0, 0);
    const last = boltTrailSpark(0, BOLT_TRAIL_COUNT - 1);
    expect(first.z).toBeLessThan(0);
    expect(last.z).toBeLessThan(first.z);
    expect(last.scale).toBeLessThan(first.scale);
    expect(boltTrailSpark(Math.PI / 2, 0).x).toBeLessThan(0);
  });

  it('keeps every trail spark visible and gives faster projectiles bigger heads', () => {
    for (const kind of ['bolt', 'seeker', 'skycomet'] as const) {
      expect(projectileTrailSpark(kind, 0, BOLT_TRAIL_COUNT - 1).scale).toBeGreaterThan(0.3);
    }
    expect(projectileTrailSpark('bolt', 0, 0).scale).toBeGreaterThanOrEqual(1.4);
    expect(projectileTrailSpark('skycomet', 0, 0).scale).toBeGreaterThan(projectileTrailSpark('seeker', 0, 0).scale);
    expect(projectileTrailSpark('seeker', 0, 0).scale).toBeGreaterThan(projectileTrailSpark('bolt', 0, 0).scale);
  });

  it('enlarges boost and star flames, and holds a calm aura under reduced motion', () => {
    const { effects, kart } = kartVisual();
    kart.boostTime = 1;
    updateKartEffects(effects, kart, 0, 0, false);
    expect(effects.flame.scale.x).toBeGreaterThanOrEqual(1.4);
    expect(effects.flame.scale.y).toBeGreaterThanOrEqual(1.5);
    const boostLength = effects.flame.scale.y;
    kart.effects.autoTime = 1;
    updateKartEffects(effects, kart, 0, 0, false);
    expect(effects.flame.scale.x).toBeGreaterThanOrEqual(2);
    expect(effects.flame.scale.y).toBeGreaterThan(boostLength);
    expect(effects.flame.material.toneMapped).toBe(false);
    kart.effects.auraTime = 3;
    updateKartEffects(effects, kart, 0.2, 0.2, false);
    expect(effects.ring.scale.x).toBeGreaterThan(1.03);
    updateKartEffects(effects, kart, 0.2, 0.2, true);
    expect(effects.ring.scale.x).toBeCloseTo(1);
  });

  it('boosts the aura emissive glow above the old 0.6 base', () => {
    const root = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({ emissive: 0x102030, emissiveIntensity: 0.2 });
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    const effects = attachKartEffects(root);
    const kart = createRace(42).karts[0];
    kart.effects.auraTime = 3;
    updateKartEffects(effects, kart, 0, 0, false);
    expect(material.emissiveIntensity).toBeGreaterThanOrEqual(0.9);
  });

  it('warm-up meshes cover every entity look at zero scale', () => {
    const meshes = createWarmupMeshes();
    expect(meshes).toHaveLength(6);
    expect(meshes.every((mesh) => mesh.scale.x === 0 && !mesh.frustumCulled)).toBe(true);
  });
});

it('caps plasma submissions at eight karts and reuses the batches next frame', () => {
  const scene = new THREE.Scene();
  const batches = new KartPlasmaBatches(scene);
  const { effects } = kartVisual();
  batches.register(effects);
  effects.flame.visible = effects.ring.visible = true;
  const meshes = scene.children as THREE.InstancedMesh[];
  for (let i = 0; i < 9; i++) batches.add(effects);
  expect(meshes.map(mesh => mesh.count)).toEqual([16, 16, 16, 16]);
  for (const mesh of meshes) expect(mesh.count).toBe(mesh.instanceMatrix.count);
  batches.clear();
  batches.add(effects);
  expect(meshes.map(mesh => mesh.count)).toEqual([2, 2, 2, 2]);
});

it('keeps both plasma mouths on the pipe centers throughout a boost', () => {
  const { kart, effects } = kartVisual();
  const scene = new THREE.Scene();
  const batches = new KartPlasmaBatches(scene);
  batches.register(effects);
  kart.boostTime = 1;
  for (const t of [0, 0.08, 0.17]) {
    batches.clear();
    updateKartEffects(effects, kart, t, t, false);
    batches.add(effects);
    effects.flame.traverse(mesh => expect(mesh.layers.isEnabled(0)).toBe(false));
    const m = new THREE.Matrix4();
    for (const i of [0, 1]) {
      (scene.children[0] as THREE.InstancedMesh).getMatrixAt(i, m);
      expect(m.elements[12]).toBeCloseTo(i ? 0.43 : -0.43);
      expect(m.elements[13]).toBeCloseTo(0.66);
      expect(m.elements[14]).toBeCloseTo(-1.58);
    }
  }
});
