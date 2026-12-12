import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { RaceEvent } from '../sim';
import { ItemBurstSystem } from './itemBurst';
import { BOLT_TRAIL_COUNT, projectileTrailColor } from './itemVisuals';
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
      return color.getHex();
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

  it('draws a larger, glowing projectile trail with six sparks per projectile', () => {
    const state = createRace(7);
    const r = new GameRenderer(canvas, state, 0, { webgl: fakeWebGL() });
    renderers.push(r);
    const trail = (r as unknown as { boltTrail: THREE.InstancedMesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial> }).boltTrail;
    expect(BOLT_TRAIL_COUNT).toBe(6);
    expect(trail.geometry.parameters.radius).toBeGreaterThanOrEqual(0.2);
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
