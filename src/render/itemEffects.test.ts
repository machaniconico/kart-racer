import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { RaceEvent } from '../sim';
import { ItemBurstSystem } from './itemBurst';
import { BOLT_TRAIL_COUNT, projectileTrailColor, type KartEffectVisuals } from './itemVisuals';
import type { KartModelParts } from './kartModel';
import { createRace } from '../sim';
import { GameRenderer } from './GameRenderer';
import { captureRenderSnapshot } from './snapshot';

// Same stand-in WebGLRenderer as respawnCut.test.ts: a real scene graph, nothing drawn.
const fakeWebGL = () => ({
  shadowMap: {}, outputColorSpace: '', info: { render: { calls: 0 }, programs: [] },
  setClearColor() {}, setPixelRatio() {}, setSize() {}, render() {}, dispose() {},
}) as unknown as THREE.WebGLRenderer;
const canvas = { clientWidth: 640, clientHeight: 360 } as HTMLCanvasElement;

beforeAll(() => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), devicePixelRatio: 1 });
  vi.stubGlobal('document', {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, fillText() {}, strokeRect() {} }) }),
  });
});
afterAll(() => vi.unstubAllGlobals());

const renderers: GameRenderer[] = [];
afterEach(() => { renderers.splice(0).forEach(r => r.dispose()); vi.restoreAllMocks(); });

describe('item effect rendering', () => {
  it('pulses the crystal cores and releases only scene-owned materials on teardown', () => {
    const state = createRace(7);
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    const view = r as unknown as {
      boxCubes: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshPhysicalMaterial>;
      boxCores: THREE.InstancedMesh<THREE.IcosahedronGeometry, THREE.MeshStandardMaterial>;
      boxRings: THREE.InstancedMesh<THREE.TorusGeometry, THREE.MeshStandardMaterial>;
      kartVisuals: { effects: KartEffectVisuals }[];
    };
    const { boxCubes, boxCores, boxRings, kartVisuals } = view;
    const { ring, tiltRing, orbit, flame, flameCore } = kartVisuals[0].effects;
    const shared = [ring.material, tiltRing.material, orbit[0].material as THREE.Material, ring.geometry];
    const owned = [boxCubes.material, boxCores.material, boxRings.material, flame.material, flameCore.material];
    const releases = [...shared, ...owned].map(resource => vi.spyOn(resource, 'dispose'));
    try {
      expect(boxCubes.material.transparent).toBe(true);
      expect(boxCubes.material.iridescence).toBeGreaterThan(0);
      expect(boxRings.material.metalness).toBeGreaterThan(0.5);
      const initial = boxCores.material.emissiveIntensity;
      r.update(state, captureRenderSnapshot(state), 1, 0.125, 'race');
      expect(boxCores.material.emissiveIntensity).toBeGreaterThan(initial);
    } finally {
      r.disposeScene();
    }
    expect(releases.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1]);
  });

  it('uses one trail mesh with the three projectile tints', () => {
    const state = createRace(7);
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(r);
    const trail = (r as unknown as { boltTrail: THREE.InstancedMesh }).boltTrail;
    r.update(state, captureRenderSnapshot(state), 1, 0, 'race');
    const kinds = ['bolt', 'seeker', 'skycomet', 'bomb'] as const;
    kinds.forEach((kind, id) => state.projectiles.push({ kind, id, ownerId: 1, life: 3, bounces: 0, x: 0, y: 0, z: 0, heading: 0 }));
    r.update(state, captureRenderSnapshot(state), 1, 0, 'race');
    expect(trail.count).toBe(3 * BOLT_TRAIL_COUNT);
    const color = new THREE.Color();
    expect(kinds.slice(0, 3).map((_, index) => {
      trail.getColorAt(index * BOLT_TRAIL_COUNT, color);
      return color.multiplyScalar(1 / 1.65).getHex();
    })).toEqual(kinds.slice(0, 3).map(projectileTrailColor));
  });

  it('spawns only the supplied frame events, including a storm strike on its affected target', () => {
    const state = createRace(7, { karts: 3 });
    const spawn = vi.spyOn(ItemBurstSystem.prototype, 'spawn');
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(r);
    const events: RaceEvent[] = [{ type: 'storm', kartId: 0, value: 1 << 2 }, { type: 'hit', kartId: 1 }];
    r.update(state, captureRenderSnapshot(state), 1, 0, 'race', new Set(), events);
    expect(spawn.mock.calls.map(([kind, x, , z]) => [kind, x, z])).toEqual([
      ['zap', state.karts[2].x, state.karts[2].z], ['hit', state.karts[1].x, state.karts[1].z],
    ]);
    r.update(state, captureRenderSnapshot(state), 1, 0, 'race', []);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('tints each item event with its own vivid color and shape', () => {
    const state = createRace(7, { karts: 2 });
    const spawn = vi.spyOn(ItemBurstSystem.prototype, 'spawn');
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(r);
    const events: RaceEvent[] = [
      { type: 'pickup', kartId: 0 }, { type: 'use', kartId: 0 }, { type: 'aura_start', kartId: 0 },
      { type: 'block', kartId: 1 }, { type: 'hit', kartId: 1 },
    ];
    r.update(state, captureRenderSnapshot(state), 1, 0, 'race', new Set(), events);
    expect(spawn.mock.calls.map(([kind, , , , color]) => [kind, color])).toEqual([
      ['use', 0x52f2ff], ['use', 0xffe45e], ['shield', 0xff5ce6], ['shield', 0x4dffb8], ['hit', undefined],
    ]);
  });

  it('draws a larger, glowing projectile trail with eight sparks per projectile', () => {
    const state = createRace(7);
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(r);
    const trail = (r as unknown as { boltTrail: THREE.InstancedMesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial> }).boltTrail;
    expect(BOLT_TRAIL_COUNT).toBe(8);
    expect(trail.geometry.parameters.radius).toBeGreaterThanOrEqual(0.29);
    expect(trail.material.blending).toBe(THREE.AdditiveBlending);
    expect(trail.material.toneMapped).toBe(false);
    expect(trail.instanceMatrix.count).toBeGreaterThanOrEqual(BOLT_TRAIL_COUNT * 16);
  });

  it('replaces only the changed kart and rebuilds its ghost without sharing the Canvas texture', () => {
    const state = createRace(7, { karts: 2 });
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(r);
    const view = r as unknown as { kartVisuals: KartModelParts[]; ghost: { body: THREE.Group } | null };
    const [old, other] = view.kartVisuals;
    const dispose = vi.spyOn(old.paint.map!, 'dispose');
    r.setGhost(true);
    r.setGhost(false);
    expect(dispose).not.toHaveBeenCalled();
    r.setGhost(true);
    const ghost = view.ghost;
    state.karts[0].kartClass = 'speed';
    r.update(state, captureRenderSnapshot(state), 1, 0, 'title');
    expect(view.kartVisuals[0]).not.toBe(old);
    expect(view.kartVisuals[1]).toBe(other);
    expect(view.ghost).not.toBe(ghost);
    expect(view.ghost).not.toBeNull();
    expect(dispose).toHaveBeenCalledOnce();
  });
  it('adds warm-up meshes only on the first frame (no console errors afterwards) and trails bolts', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const state = createRace(7);
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(r);
    const trail = (r as unknown as { boltTrail: THREE.InstancedMesh }).boltTrail;
    const frame = () => r.update(state, captureRenderSnapshot(state), 1, 1 / 60, 'race');
    frame();
    expect(trail.count).toBe(0);
    state.projectiles.push({ kind: 'bolt', id: 900, ownerId: 1, life: 3, bounces: 0, x: 0, y: 0, z: 0, heading: 0 });
    frame();
    frame();
    expect(trail.count).toBeGreaterThan(0);
    state.projectiles.length = 0;
    frame();
    expect(trail.count).toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it('follows prefers-reduced-motion changes mid-race and detaches its listener on dispose', () => {
    const listeners = new Set<(event: { matches: boolean }) => void>();
    const query = {
      matches: false,
      addEventListener: (_: string, fn: (event: { matches: boolean }) => void) => { listeners.add(fn); },
      removeEventListener: (_: string, fn: (event: { matches: boolean }) => void) => { listeners.delete(fn); },
    };
    const media = vi.fn((q: string) => (q.includes('reduced-motion') ? query : { matches: false }));
    vi.stubGlobal('window', { matchMedia: media, devicePixelRatio: 1 });
    try {
      const state = createRace(7);
      const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
      const motion = () => (r as unknown as { reducedMotion: boolean }).reducedMotion;
      const burst = (r as unknown as { itemBurst: ItemBurstSystem }).itemBurst;
      const burstUpdate = vi.spyOn(burst, 'update');
      expect(motion()).toBe(false);
      expect(listeners.size).toBe(1);
      r.update(state, captureRenderSnapshot(state), 1, 1 / 60, 'race');
      expect(burstUpdate).toHaveBeenLastCalledWith(1 / 60, false);
      listeners.forEach(fn => fn({ matches: true }));
      expect(motion()).toBe(true);
      r.update(state, captureRenderSnapshot(state), 1, 1 / 60, 'race');
      expect(burstUpdate).toHaveBeenLastCalledWith(1 / 60, true);
      listeners.forEach(fn => fn({ matches: false }));
      expect(motion()).toBe(false);
      r.dispose();
      expect(listeners.size).toBe(0);
    } finally {
      vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), devicePixelRatio: 1 });
    }
  });

  it('tolerates matchMedia lists without addEventListener (old Safari)', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), devicePixelRatio: 1 });
    try {
      const state = createRace(7);
      const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
      expect((r as unknown as { reducedMotion: boolean }).reducedMotion).toBe(true);
      expect(() => r.dispose()).not.toThrow();
    } finally {
      vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), devicePixelRatio: 1 });
    }
  });

  it('draws the item warm-up meshes once per WebGLRenderer, not again after a course rebuild', () => {
    const warmups: number[] = [];
    const webgl = fakeWebGL();
    webgl.render = ((scene: THREE.Scene) => {
      warmups.push(scene.children.filter(child => child.userData.pose && child.scale.x === 0).length);
    }) as THREE.WebGLRenderer['render'];
    const state = createRace(7);
    for (let build = 0; build < 2; build++) {
      const r = new GameRenderer(canvas, state, 0, { webgl });
      renderers.push(r);
      r.update(state, captureRenderSnapshot(state), 1, 1 / 60, 'lobby');
      r.update(state, captureRenderSnapshot(state), 1, 1 / 60, 'lobby');
    }
    expect(warmups).toEqual([6, 0, 0, 0]);
    const other = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(other);
    const otherWarmups: number[] = [];
    (other.renderer as { render: unknown }).render = (scene: THREE.Scene) => {
      otherWarmups.push(scene.children.filter(child => child.userData.pose && child.scale.x === 0).length);
    };
    other.update(state, captureRenderSnapshot(state), 1, 1 / 60, 'lobby');
    expect(otherWarmups).toEqual([6]);
  });
});

it('emits trick and landing once per transition and suppresses respawn landings', () => {
  const state = createRace(7);
  state.phase = 'racing';
  const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
  renderers.push(r);
  const spawn = vi.spyOn(ItemBurstSystem.prototype, 'spawn');
  const input = state.karts[0];
  const frame = (cuts = new Set<number>()) => r.update(state, captureRenderSnapshot(state), 1, 1 / 60, 'race', cuts);
  frame();
  input.airTime = 0.35;
  input.trickAnimTime = 0.3;
  frame();
  frame();
  input.airTime = input.trickAnimTime = 0;
  frame();
  frame();
  expect(r['trauma']).toBeGreaterThan(0);
  input.airTime = 0.35;
  frame();
  input.airTime = 0;
  frame(new Set([0]));
  expect(spawn.mock.calls.map(([kind]) => kind)).toEqual(['trick', 'landing']);
});

it('hides eliminated kart models and their attached effects, restoring the same roots on retry', () => {
  const state = createRace(7, { karts: 3 });
  const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
  renderers.push(r);
  const { kartVisuals } = r as unknown as { kartVisuals: KartModelParts[] };
  const roots = kartVisuals.map(kart => kart.root);
  const snapshot = captureRenderSnapshot(state);
  r.update(state, snapshot, 1, 0, 'race', undefined, [], undefined, new Set([0, 2]));
  expect(roots.map(root => root.visible)).toEqual([true, false, true]);
  r.update(state, snapshot, 1, 0, 'race');
  expect(roots.every((root, id) => root.visible && root === kartVisuals[id].root)).toBe(true);
});
