import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PostProcessPipeline } from './postProcess';

const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();

function renderer(hdr = true) {
  let target: THREE.WebGLRenderTarget | null = null;
  const info = { autoReset: true, render: { calls: 0, triangles: 0 } };
  return {
    capabilities: { isWebGL2: true }, getContext: () => ({ getExtension: () => hdr }),
    getRenderTarget: () => target, setRenderTarget: (next: typeof target) => { target = next; },
    getPixelRatio: () => 1, getSize: (v: THREE.Vector2) => v.set(640, 360),
    getClearColor() {}, getClearAlpha: () => 1, setClearColor() {}, clear() {},
    compile: vi.fn(), dispose: vi.fn(), info,
    render: vi.fn((object: THREE.Object3D) => {
      if (info.autoReset) info.render.calls = 0;
      info.render.calls += object === scene ? 20 : 1;
    }),
  } as unknown as THREE.WebGLRenderer;
}

it('bypasses mobile, mocks and missing floating-point buffers', () => {
  for (const [gl, mobile] of [[renderer(), true], [renderer(false), false],
    [{ render: vi.fn() } as unknown as THREE.WebGLRenderer, false]] as const) {
    const pipeline = new PostProcessPipeline(gl, scene, camera, mobile);
    expect(pipeline.enabled).toBe(false);
    pipeline.render(0, 0, 0, false);
    expect(gl.render).toHaveBeenCalledWith(scene, camera);
    pipeline.dispose();
  }
});

it('runs real passes on frame one, preserves counting policy and owns only pipeline resources', () => {
  const gl = renderer();
  const pipeline = new PostProcessPipeline(gl, scene, camera, false);
  expect(pipeline.enabled).toBe(true);
  pipeline.resize(800, 450);
  const bloom = pipeline['bloom']!;
  expect(bloom).toMatchObject({ threshold: 0.96, strength: 0.62, radius: 0.42 });
  expect(bloom.renderTargetBright.width).toBe(400);
  expect(pipeline['composer']!.readBuffer.texture.type).toBe(THREE.HalfFloatType);
  pipeline.render(0, 1, 1, false);
  expect(gl.info.render.calls).toBe(20);
  expect(gl.getRenderTarget()).toBeNull();
  expect(gl.render).toHaveBeenCalledTimes(15);
  gl.info.render.calls = 0;
  gl.info.autoReset = false;
  pipeline.render(0.1, 1, 1, true);
  expect(gl.info.render.calls).toBe(34);
  expect(gl.compile).toHaveBeenCalledOnce();
  expect(pipeline['output']!.uniforms).toMatchObject({ boost: { value: 0 }, impact: { value: 0 } });
  const release = vi.spyOn(bloom.materialHighPassFilter, 'dispose');
  pipeline.dispose();
  expect(release).toHaveBeenCalledOnce();
  expect(gl.dispose).not.toHaveBeenCalled();
});
