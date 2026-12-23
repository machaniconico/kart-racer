import { afterEach, expect, it, vi } from 'vitest';
import type { WebGLRenderer } from 'three';
import { createRace } from '../sim';
import { GameRenderer } from './GameRenderer';
import { captureRenderSnapshot } from './snapshot';

afterEach(() => vi.unstubAllGlobals());

function setupReplayRenderer() {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), devicePixelRatio: 1 });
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
    setClearColor() {}, setPixelRatio() {}, setSize() {}, render() { order.push('render'); },
  } as unknown as WebGLRenderer;
  const state = createRace(127);
  const renderer = new GameRenderer(canvas, state, 0, { webgl });
  return { canvas, order, state, renderer };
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
