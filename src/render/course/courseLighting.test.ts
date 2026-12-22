import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { createRace } from '../../sim';
import { GameRenderer } from '../GameRenderer';
import { courseLighting } from './courseLighting';
import { meadow } from './themes/meadow';
import { courseTextures } from './courseTextures';

afterEach(() => vi.unstubAllGlobals());

// Use Three's actual PMREM allocation and filtering passes without a GPU.
function renderer() {
  let active: THREE.WebGLRenderTarget | null = null;
  return {
    shadowMap: {}, autoClear: true, xr: { enabled: true }, state: { buffers: { depth: { getReversed: () => false } } },
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, getRenderTarget: () => active,
    setRenderTarget: (target: THREE.WebGLRenderTarget | null) => { active = target; },
    getClearColor() {}, compile() {}, render() {}, setClearColor() {}, setSize() {}, setPixelRatio() {},
  } as unknown as THREE.WebGLRenderer;
}

it.each([true, false])('keeps PMREM targets independent on handoff (coarse %s)', coarse => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: coarse }), devicePixelRatio: 3 });
  const webgl = renderer();
  const setPixelRatio = vi.spyOn(webgl, 'setPixelRatio');
  const create = () => new GameRenderer({ clientWidth: 800, clientHeight: 450 } as HTMLCanvasElement,
    createRace(127, { trackId: 'meadow', karts: 1 }), 0, { webgl });
  const first = create(), second = create();
  const inspect = (game: GameRenderer) => game as unknown as {
    scene: THREE.Scene; sun: THREE.DirectionalLight; environment: THREE.WebGLRenderTarget;
  };
  const a = inspect(first), b = inspect(second);
  expect(webgl.outputColorSpace).toBe(THREE.SRGBColorSpace);
  expect(webgl.toneMapping).toBe(THREE.ACESFilmicToneMapping);
  expect(webgl.toneMappingExposure).toBeCloseTo(1.00);
  expect(a.sun.shadow.camera).toMatchObject({ left: -28, right: 28, top: 28, bottom: -28 });
  expect(a.sun.shadow).toMatchObject({ bias: -0.0005, normalBias: 0.035 });
  expect(setPixelRatio).toHaveBeenLastCalledWith(coarse ? 1.25 : 1.5);
  expect(webgl.shadowMap.type).toBe(THREE.PCFShadowMap);
  expect(a.sun.shadow.mapSize.toArray()).toEqual([1024, 1024]);
  expect(a.environment.width).toBe(3 * 256);
  expect(a.scene.environment).toBe(a.environment.texture);
  expect(b.scene.environment).not.toBe(a.scene.environment);
  const releasedA = vi.fn(), releasedB = vi.fn();
  a.environment.addEventListener('dispose', releasedA);
  b.environment.addEventListener('dispose', releasedB);
  first.transferRendererTo(second);
  first.disposeScene();
  expect(a.scene.environment).toBeNull();
  expect(releasedA).toHaveBeenCalledOnce();
  expect(releasedB).not.toHaveBeenCalled();
  expect(b.scene.environment).toBe(b.environment.texture);
  second.dispose();
  expect(releasedB).toHaveBeenCalledOnce();
});

it('restores shared renderer state after a failed bake', () => {
  const webgl = renderer();
  webgl.toneMapping = THREE.ACESFilmicToneMapping;
  const released = vi.fn();
  webgl.render = () => {
    webgl.getRenderTarget()!.addEventListener('dispose', released);
    throw new Error('render failed');
  };
  expect(() => courseLighting(webgl, new THREE.Scene(), meadow)).toThrow('render failed');
  expect(released).toHaveBeenCalledOnce();
  expect(webgl.xr.enabled).toBe(true);
  expect(webgl.autoClear).toBe(true);
  expect(webgl.toneMapping).toBe(THREE.ACESFilmicToneMapping);
  expect(webgl.getRenderTarget()).toBeNull();
});

it('generates repeatable tiles without the DOM and isolates their GPU lifetimes', () => {
  expect(typeof document).toBe('undefined');
  const a = courseTextures('ice'), b = courseTextures('ice');
  expect(a.map).not.toBe(b.map);
  expect(a.map.image).toMatchObject({ width: 256, height: 256 });
  expect(a.map.image.data).toEqual(b.map.image.data);
  expect(a.map.wrapS).toBe(THREE.RepeatWrapping);
  expect(a.map.wrapT).toBe(THREE.RepeatWrapping);
  expect(a.normalMap.colorSpace).toBe(THREE.NoColorSpace);
  for (const map of new Set([...Object.values(a), ...Object.values(b)])) map.dispose();
});
