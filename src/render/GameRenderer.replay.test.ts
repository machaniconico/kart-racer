import { afterEach, expect, it, vi } from 'vitest';
import type { WebGLRenderer } from 'three';
import { createRace } from '../sim';
import { GameRenderer } from './GameRenderer';
import { captureRenderSnapshot } from './snapshot';

afterEach(() => vi.unstubAllGlobals());

function setupReplayRenderer(mobile = false) {
  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: mobile && query === '(pointer: coarse)' }), devicePixelRatio: 2 });
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {}, strokeRect() {} }) }),
  });
  const order: string[] = [];
  const canvas = {
    clientWidth: 640, clientHeight: 360,
    toDataURL: (type: string) => { order.push(type); return 'data:image/png;base64,AAAA'; },
  } as HTMLCanvasElement;
  const webgl = {
    domElement: canvas, shadowMap: {}, info: { render: { calls: 0 }, programs: [] },
    setClearColor() {}, setPixelRatio: vi.fn(), setSize() {}, render() { order.push('render'); },
  } as unknown as WebGLRenderer;
  const state = createRace(127);
  const renderer = new GameRenderer(canvas, state, 0, { webgl });
  return { canvas, order, state, renderer, webgl };
}

it('cuts to the focused kart while paused and reads PNG immediately after rendering', () => {
  const { canvas, order, state, renderer } = setupReplayRenderer();
  try {
    const previous = captureRenderSnapshot(state);
    renderer.update(state, previous, 1, 0, 'race');
    const normal = renderer.getCameraPosition();
    renderer.update(state, previous, 1, 0, 'race', undefined, [], { mode: 'heli', focusKartId: 7 });
    expect(renderer.getCameraPosition().y).toBeCloseTo(state.karts[7].y + 14);
    renderer.update(state, previous, 1, 0, 'race', undefined, [], { mode: 'chase', focusKartId: 7 });
    expect(renderer.getCameraPosition()).not.toEqual(normal);
    renderer.update(state, previous, 1, 0, 'race');
    expect(renderer.getCameraPosition()).toEqual(normal);
    order.length = 0;
    expect(renderer.capturePhoto()).toMatch(/^data:image\/png/);
    renderer.capturePhoto(() => order.push('custom'));
    expect(order).toEqual(['render', 'image/png', 'custom', 'image/png']);
    canvas.toDataURL = () => { throw new Error('unavailable'); };
    expect(renderer.capturePhoto()).toBeNull();
  } finally {
    renderer.dispose();
  }
});

it('uses the focused kart for super boost and hit shake and clears them on a focus switch', () => {
  const { state, renderer } = setupReplayRenderer();
  state.phase = 'racing';
  state.karts[0].boostTime = state.karts[7].boostTime = 1;
  const snapshot = captureRenderSnapshot(state);
  const replay = { mode: 'chase', focusKartId: 7 } as const;
  try {
    renderer.update(state, snapshot, 1, 0, 'race', [
      { type: 'boost', kartId: 0, value: 3 }, { type: 'hit', kartId: 0 },
    ], [], replay);
    expect(renderer['superBoost']).toBe(false);
    expect(renderer['trauma']).toBe(0);

    renderer.update(state, snapshot, 1, 0, 'race', [
      { type: 'boost', kartId: 7, value: 3 }, { type: 'hit', kartId: 7 },
    ], [], replay);
    expect(renderer['superBoost']).toBe(true);
    expect(renderer['trauma']).toBeGreaterThan(0);

    renderer.update(state, snapshot, 1, 0, 'race', [], [], { ...replay, focusKartId: 0 });
    expect(renderer['superBoost']).toBe(false);
    expect(renderer['trauma']).toBe(0);
    expect(renderer['impact']).toBe(0);
  } finally {
    renderer.dispose();
  }
});

it('reflects the rendered frame at drawing-buffer resolution for mirrored photos', () => {
  const { canvas, renderer } = setupReplayRenderer();
  try {
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = { setTransform: vi.fn(), drawImage: vi.fn() };
    const copy = { width: 0, height: 0, getContext: () => ctx, toDataURL: () => 'data:image/png;base64,AAAA' };
    vi.stubGlobal('document', { createElement: () => copy });
    expect(renderer.capturePhoto(undefined, true)).toBe(copy.toDataURL());
    expect(copy).toMatchObject({ width: 1280, height: 720 });
    expect(ctx.setTransform).toHaveBeenCalledWith(-1, 0, 0, 1, 1280, 0);
    expect(ctx.drawImage).toHaveBeenCalledWith(canvas, 0, 0);
  } finally {
    renderer.dispose();
  }
});

it('keeps custom livery across garage, race and replay and restores the stock roster', () => {
  const { state, renderer } = setupReplayRenderer();
  const snapshot = captureRenderSnapshot(state);
  const custom = { color: 0x2f88ff, number: 99, rimColor: 0x4ceeff };
  const kart = state.karts[0];
  kart.color = custom.color;
  try {
    renderer.setRoster(state.karts, custom);
    const [local, ...others] = renderer['kartVisuals'];
    renderer.update(state, snapshot, 1, 0, 'garage');
    expect(local).toMatchObject(custom);
    expect(local.root.visible).toBe(true);
    expect(others.every(v => !v.root.visible)).toBe(true);
    expect(renderer['camera'].fov).toBe(40);
    const first = renderer.getCameraPosition();
    expect(Math.hypot(first.x - kart.x, first.z - kart.z)).toBeCloseTo(4.1);
    expect(first.y - kart.y).toBeCloseTo(1.48);
    renderer.update(state, snapshot, 1, 1, 'garage');
    expect(renderer.getCameraPosition()).not.toEqual(first);
    renderer['reducedMotion'] = true;
    renderer.update(state, snapshot, 1, 1, 'garage');
    expect(renderer.getCameraPosition()).toEqual(first);
    renderer.update(state, snapshot, 1, 0, 'race');
    expect(others.every(v => v.root.visible)).toBe(true);
    renderer.update(state, snapshot, 1, 0, 'race', [], [], { mode: 'heli', focusKartId: 1 });
    expect(renderer['kartVisuals'][0]).toBe(local);
    renderer.setRoster(state.karts);
    expect(renderer['kartVisuals'][0]).toMatchObject({ number: 1, rimColor: 0xfdb75a });
    expect(local.root.parent).toBeNull();
  } finally {
    renderer.dispose();
  }
});

it('switches quality settings idempotently and refreshes staggered shadows on view changes and cuts', () => {
  const { state, renderer, webgl } = setupReplayRenderer();
  const previous = captureRenderSnapshot(state);
  const shadow = webgl.shadowMap;
  const draw = (mode: 'title' | 'race' = 'race', cut?: boolean) =>
    renderer.update(state, previous, 1, 0, mode, undefined, undefined,
      cut === undefined ? undefined : { mode: 'chase', focusKartId: 0, cut });
  try {
    expect(webgl.setPixelRatio).toHaveBeenLastCalledWith(1.5);
    expect(shadow).toMatchObject({ enabled: true, autoUpdate: true });
    const bloom = vi.spyOn(renderer['post'], 'setBloomEnabled');
    const resizePost = vi.spyOn(renderer['post'], 'resize');
    renderer.setQualityTier(1);
    renderer.setQualityTier(1);
    expect(bloom).toHaveBeenCalledExactlyOnceWith(true);
    expect(webgl.setPixelRatio).toHaveBeenCalledTimes(2);
    expect(webgl.setPixelRatio).toHaveBeenLastCalledWith(1);
    expect(resizePost).toHaveBeenCalledExactlyOnceWith(640, 360, 0.85);
    expect(shadow).toMatchObject({ enabled: true, autoUpdate: false });

    draw();
    expect(shadow.needsUpdate).toBe(true);
    draw();
    expect(shadow.needsUpdate).toBe(false);
    draw();
    expect(shadow.needsUpdate).toBe(true);
    draw('title');
    expect(shadow.needsUpdate).toBe(true);
    draw('race', false);
    draw('race', true);
    expect(shadow.needsUpdate).toBe(true);

    renderer.setQualityTier(2);
    expect(bloom).toHaveBeenLastCalledWith(false);
    expect(webgl.setPixelRatio).toHaveBeenLastCalledWith(0.85);
    expect(shadow).toMatchObject({ enabled: true, autoUpdate: false });
    draw('race', false);
    expect(shadow.needsUpdate).toBe(true);

    renderer.setQualityTier(3);
    expect(webgl.setPixelRatio).toHaveBeenLastCalledWith(0.75);
    expect(renderer['sun'].castShadow).toBe(true);
    expect(shadow).toMatchObject({ enabled: true, autoUpdate: false });
    for (const needsUpdate of [true, false, false, false, true, false]) {
      draw('race', false);
      expect(shadow.needsUpdate).toBe(needsUpdate);
    }
    draw('race', true);
    expect(shadow.needsUpdate).toBe(true);

    renderer.setQualityTier(0);
    expect(webgl.setPixelRatio).toHaveBeenLastCalledWith(1.5);
    expect(resizePost).toHaveBeenLastCalledWith(640, 360, 1);
    expect(renderer['sun'].castShadow).toBe(true);
    expect(shadow).toMatchObject({ enabled: true, autoUpdate: true });
    expect(bloom).toHaveBeenLastCalledWith(true);
  } finally {
    renderer.dispose();
  }
});

it('preserves the initial mobile DPR cap', () => {
  const { renderer, webgl } = setupReplayRenderer(true);
  try {
    expect(webgl.setPixelRatio).toHaveBeenLastCalledWith(1.25);
    renderer.setQualityTier(2);
    expect(webgl.setPixelRatio).toHaveBeenLastCalledWith(0.85);
  } finally {
    renderer.dispose();
  }
});

it('uploads only active dust and mark prefixes and skips uploads once the pools are empty', () => {
  const { state, renderer } = setupReplayRenderer();
  const { surface, drift, marks } = renderer['dustMeshes'];
  const previous = captureRenderSnapshot(state);
  try {
    renderer.update(state, previous, 1, 0, 'race');
    const emptySurfaceVersion = surface.instanceMatrix.version;
    state.phase = 'racing';
    state.tick = 12;
    state.karts[0].driftTime = 1;
    renderer.update(state, previous, 1, 0, 'race');

    expect(surface.count).toBe(0);
    expect(surface.instanceMatrix.version).toBe(emptySurfaceVersion);
    expect(drift.count).toBeGreaterThan(0);
    expect(drift.instanceMatrix.updateRanges).toEqual([{ start: 0, count: drift.count * 16 }]);
    expect(drift.instanceColor!.updateRanges).toEqual([{ start: 0, count: drift.count * 3 }]);
    expect(marks.count).toBeGreaterThan(0);
    expect(marks.instanceMatrix.updateRanges).toEqual([{ start: 0, count: marks.count * 16 }]);
    const opacity = marks.geometry.getAttribute('instanceOpacity') as typeof marks.instanceMatrix;
    expect(opacity.updateRanges).toEqual([{ start: 0, count: marks.count }]);

    const marksVersion = marks.instanceMatrix.version;
    renderer.update(state, previous, 1, 0, 'race', undefined, undefined, { mode: 'chase', focusKartId: 0, cut: true });
    renderer.update(state, previous, 1, 0, 'race', undefined, undefined, { mode: 'chase', focusKartId: 0 });
    expect(marks.count).toBe(0);
    expect(marks.instanceMatrix.version).toBe(marksVersion);
  } finally {
    renderer.dispose();
  }
});
