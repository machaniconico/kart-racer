import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PostProcessPipeline } from './postProcess';

const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();

function renderer(hdr = true, pixelRatio = 1) {
  let target: THREE.WebGLRenderTarget | null = null;
  const info = { autoReset: true, render: { calls: 0, triangles: 0 } };
  return {
    capabilities: { isWebGL2: true }, getContext: () => ({ getExtension: () => hdr }),
    getRenderTarget: () => target, setRenderTarget: (next: typeof target) => { target = next; },
    getPixelRatio: () => pixelRatio, getSize: (v: THREE.Vector2) => v.set(640, 360),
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

it('keeps HDR buffers at CSS resolution and bloom at quarter dimensions on HiDPI', () => {
  const pipeline = new PostProcessPipeline(renderer(true, 1.5), scene, camera, false);
  const composer = pipeline['composer']!;
  const bright = pipeline['bloom']!.renderTargetBright;
  try {
    pipeline.resize(801, 451);
    for (const target of [composer.readBuffer, composer.writeBuffer]) {
      expect(target).toMatchObject({ width: 801, height: 451, texture: { type: THREE.HalfFloatType } });
    }
    expect(bright).toMatchObject({ width: 201, height: 113 });
    pipeline.resize(0, 0);
    expect(composer.readBuffer).toMatchObject({ width: 1, height: 1 });
    expect(bright).toMatchObject({ width: 1, height: 1 });
  } finally {
    pipeline.dispose();
  }
});

it('scales HDR and bloom targets and restores the default dimensions', () => {
  const pipeline = new PostProcessPipeline(renderer(true, 1.5), scene, camera, false);
  const composer = pipeline['composer']!;
  const bright = pipeline['bloom']!.renderTargetBright;
  try {
    pipeline.resize(801, 451, 0.85);
    for (const target of [composer.readBuffer, composer.writeBuffer]) {
      expect(target).toMatchObject({ width: 681, height: 383 });
    }
    expect(bright).toMatchObject({ width: 171, height: 96 });
    pipeline.resize(801, 451);
    for (const target of [composer.readBuffer, composer.writeBuffer]) {
      expect(target).toMatchObject({ width: 801, height: 451 });
    }
    expect(bright).toMatchObject({ width: 201, height: 113 });
  } finally {
    pipeline.dispose();
  }
});

it('runs real passes on frame one, preserves counting policy and owns only pipeline resources', () => {
  const gl = renderer();
  const pipeline = new PostProcessPipeline(gl, scene, camera, false);
  expect(pipeline.enabled).toBe(true);
  pipeline.resize(800, 450);
  const bloom = pipeline['bloom']!;
  expect(bloom).toMatchObject({ threshold: 1.04, strength: 0.38, radius: 0.44 });
  expect(bloom.materialHighPassFilter.uniforms.smoothWidth.value).toBe(0.24);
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

it('bypasses bloom before warmup and can switch back to the composer', () => {
  const gl = renderer();
  const pipeline = new PostProcessPipeline(gl, scene, camera, false);
  try {
    pipeline.setBloomEnabled(false);
    expect(pipeline.enabled).toBe(false);
    pipeline.render(0, 1, 1, false);
    expect(gl.render).toHaveBeenCalledExactlyOnceWith(scene, camera);
    expect(gl.getRenderTarget()).toBeNull();

    pipeline.setBloomEnabled(true);
    expect(pipeline.enabled).toBe(true);
    pipeline.render(0, 0, 0, false);
    expect(gl.render).toHaveBeenCalledTimes(16);
    expect(gl.getRenderTarget()).toBeNull();

    pipeline.setBloomEnabled(false);
    pipeline.render(0, 0, 0, false);
    expect(gl.render).toHaveBeenCalledTimes(17);
    expect(gl.render).toHaveBeenLastCalledWith(scene, camera);
    expect(gl.compile).toHaveBeenCalledTimes(2);
  } finally {
    pipeline.dispose();
  }
});
