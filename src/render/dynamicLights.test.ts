import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { DynamicLightPool } from './dynamicLights';
import { meadow } from './course/themes/meadow';
import { neon } from './course/themes/neon';

it('reuses one permanent non-shadow light from flash through glow, headlight and off', () => {
  const scene = new THREE.Scene(), root = new THREE.Group();
  const pool = new DynamicLightPool(scene, neon);
  const { light } = pool;
  expect(scene.children).toEqual([light]);
  expect(light).toBeInstanceOf(THREE.PointLight);
  expect(light.castShadow).toBe(false);

  pool.flash('explosion', 6, 7, 8);
  pool.flash('boost', 1, 2, 3); // The weaker event cannot replace the active explosion.
  pool.update(root, true, false, 0, 0.16, false);
  expect(light.position.toArray()).toEqual([6, 7, 8]);
  expect(light.color.getHex()).toBe(0xff4718);
  expect(light).toMatchObject({ intensity: 92 / 4, distance: 16 });

  pool.update(root, true, false, 0, 0.08, false);
  expect(light.position.toArray()).toEqual([0, 0.7, -1.8]);
  expect(light.color.getHex()).toBe(0xffaa33);
  expect(light).toMatchObject({ intensity: 18, distance: 10 });

  pool.update(root, false, false, 0, 0.08, false);
  expect(light.position.toArray()).toEqual([0, 1.2, 3.2]);
  expect(light.color.getHex()).toBe(0xffedcc);
  expect(light).toMatchObject({ intensity: 13, distance: 10 });

  pool.update(undefined, false, false, 0, 0, false);
  expect(light.intensity).toBe(0);
  expect(scene.children).toEqual([light]);
  expect(light.visible).toBe(true);
});

it('keeps the night headlight brighter than a fading nearby flash', () => {
  const pool = new DynamicLightPool(new THREE.Scene(), neon);
  const root = new THREE.Group();

  pool.flash('explosion', 6, 7, 8);
  pool.update(root, false, false, 0, 0.31, false);

  expect(pool.light.intensity).toBe(13);
  expect(pool.light.position.toArray()).toEqual([0, 1.2, 3.2]);
});

it('keeps the boost glow until an active flash is near the kart in world space', () => {
  const pool = new DynamicLightPool(new THREE.Scene(), meadow);
  const parent = new THREE.Group(), root = new THREE.Group();
  parent.add(root);

  pool.flash('explosion', 500, 1, 500);
  pool.update(root, true, false, 0, 0, false);

  expect(pool.light.intensity).toBe(18);
  expect(pool.light.position.toArray()).toEqual([0, 0.7, -1.8]);

  parent.position.set(500, 0, 500);
  pool.update(root, true, false, 0, 0, false);

  expect(pool.light.intensity).toBe(92);
  expect(pool.light.position.toArray()).toEqual([500, 1, 500]);
});

it('updates the world matrix before mounting each glow at the current kart pose', () => {
  const pool = new DynamicLightPool(new THREE.Scene(), meadow);
  const parent = new THREE.Group(), root = new THREE.Group();
  parent.add(root);
  const updateWorldMatrix = vi.spyOn(root, 'updateWorldMatrix');
  const localToWorld = vi.spyOn(root, 'localToWorld');
  root.rotation.y = Math.PI / 2;
  root.position.set(4, 1, 0);
  for (const [boost, auto, drift, color, intensity] of [
    [false, false, 0.65, 0x38d8ff, 8], [false, false, 1.5, 0xff9428, 13],
    [true, false, 0, 0xffaa33, 18], [true, true, 0, 0x44eeff, 24],
  ] as const) {
    updateWorldMatrix.mockClear();
    localToWorld.mockClear();
    parent.position.x += 10;
    pool.update(root, boost, auto, drift, 0, false);
    expect(updateWorldMatrix).toHaveBeenNthCalledWith(1, true, false);
    expect(updateWorldMatrix.mock.invocationCallOrder[0]!).toBeLessThan(localToWorld.mock.invocationCallOrder[0]!);
    expect(pool.light.position.x).toBeCloseTo(parent.position.x + 2.2);
    expect(pool.light.position.y).toBeCloseTo(1.7);
    expect(pool.light.color.getHex()).toBe(color);
    expect(pool.light.intensity).toBe(intensity);
  }

  pool.update(root, false, false, 0, 0, false);
  expect(pool.light.intensity).toBe(0);
});

it('shows world flashes without a kart and clears flash energy under reduced motion', () => {
  const pool = new DynamicLightPool(new THREE.Scene(), neon);
  const root = new THREE.Group();
  pool.flash('storm', 1, 2, 3);
  pool.update(undefined, true, true, 0, 0, false);
  expect(pool.light.intensity).toBe(72);
  expect(pool.light.position.toArray()).toEqual([1, 2, 3]);

  pool.update(root, true, false, 0, 0, true);
  expect(pool.light.intensity).toBeCloseTo(18 * 0.45);
  pool.update(root, false, false, 0, 0, true);
  expect(pool.light.intensity).toBe(13);
  pool.update(undefined, false, false, 0, 0, false);
  expect(pool.light.intensity).toBe(0);
});

it.each(['before', 'after'])('keeps a nearby hit when a distant explosion arrives %s it', (order) => {
  const pool = new DynamicLightPool(new THREE.Scene(), meadow);
  const root = new THREE.Group();
  pool.update(root, false, false, 0, 0, false);

  if (order === 'before') pool.flash('explosion', 500, 1, 500);
  pool.flash('hit', 0, 1, 0);
  if (order === 'after') pool.flash('explosion', 500, 1, 500);
  pool.update(root, false, false, 0, 0, false);

  expect(pool.light.intensity).toBe(38);
  expect(pool.light.position.toArray()).toEqual([0, 1, 0]);
});

it('allows world flashes again after the kart disappears and ignores invalid positions', () => {
  const pool = new DynamicLightPool(new THREE.Scene(), meadow);
  pool.update(new THREE.Group(), false, false, 0, 0, false);
  pool.update(undefined, false, false, 0, 0, false);
  pool.flash('hit', 500, 1, 500);
  pool.flash('explosion', NaN, 1, 0);
  pool.flash('explosion', 0, Infinity, 0);
  pool.flash('explosion', 0, 1, -Infinity);
  pool.update(undefined, false, false, 0, 0, false);

  expect(pool.light.intensity).toBe(38);
  expect(pool.light.position.toArray()).toEqual([500, 1, 500]);
});

it.each([NaN, -0.1])('preserves flash energy for invalid dt %s', (dt) => {
  const pool = new DynamicLightPool(new THREE.Scene(), meadow);
  pool.flash('hit', 0, 1, 0);
  pool.update(undefined, false, false, 0, 0.16, false);
  pool.update(undefined, false, false, 0, dt, false);
  expect(pool.light.intensity).toBe(38 / 4);
});
