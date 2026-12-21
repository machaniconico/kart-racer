import { expect, it } from 'vitest';
import * as THREE from 'three';
import { DynamicLightPool } from './dynamicLights';
import { meadow } from './course/themes/meadow';
import { neon } from './course/themes/neon';

it('keeps three non-shadow lights and mounts them in kart space', () => {
  const scene = new THREE.Scene(), root = new THREE.Group();
  const pool = new DynamicLightPool(scene, neon);
  root.rotation.y = Math.PI / 2;
  root.position.set(4, 1, 0);
  pool.update(root, false, false, 0, 0, false);
  expect(pool.headlight.position.x).toBeCloseTo(7.2);
  expect(pool.headlight.intensity).toBeGreaterThan(0);
  expect(pool.kartGlow.position.x).toBeCloseTo(2.2);
  expect(pool.kartGlow.intensity).toBe(0);
  for (const [boost, auto, drift, color] of [[false, false, 0.65, 0x38d8ff], [false, false, 1.5, 0xff9428],
    [true, false, 0, 0xffaa33], [true, true, 0, 0x44eeff]] as const) {
    pool.update(root, boost, auto, drift, 0, false);
    expect(pool.kartGlow.color.getHex()).toBe(color);
  }
  expect(scene.children).toHaveLength(3);
  expect(scene.children.every(light => light instanceof THREE.PointLight && !light.castShadow)).toBe(true);
});

it('keeps daytime headlights off and fades world flashes without moving them', () => {
  const pool = new DynamicLightPool(new THREE.Scene(), meadow);
  const root = new THREE.Group();
  pool.flash('explosion', 6, 7, 8);
  pool.update(root, false, false, 0, 0.16, false);
  expect(pool.headlight.intensity).toBe(0);
  expect(pool.eventFlash.intensity).toBeCloseTo(66 / 4);
  expect(pool.eventFlash.position.toArray()).toEqual([6, 7, 8]);
  pool.update(root, false, false, 0, 0.16, false);
  expect(pool.eventFlash.intensity).toBe(0);
  pool.flash('storm', 1, 2, 3);
  pool.update(root, false, false, 0, 0, true);
  expect(pool.eventFlash.intensity).toBe(0);
});
