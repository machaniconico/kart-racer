import { expect, it } from 'vitest';
import * as THREE from 'three';
import { DriftSparkSystem } from './driftSparks';

it('charges at both thresholds, pops only on crossing and resets after release', () => {
  const sparks = new DriftSparkSystem();
  function count(drift: number, time: number, hit = Infinity, reduced = false) {
    sparks.update(drift, 40, time, hit, reduced);
    return sparks.count;
  }
  expect(count(0.14, 0)).toBe(0);
  expect(count(0.15, 0.15)).toBe(10);
  expect(count(0.65, 1)).toBe(40);
  expect(count(1, 1.3)).toBe(20);
  expect(count(1.5, 2)).toBe(52);
  expect(count(2, 2.5)).toBe(32);
  expect(sparks.instanceColor!.getX(0)).toBeGreaterThan(0);
  expect(sparks.material).toMatchObject({ blending: THREE.AdditiveBlending, toneMapped: false });
  expect(count(0, 3, 0)).toBe(20);
  expect(count(0, 3, 0, true)).toBe(0);
  expect(count(0.65, 4)).toBe(40);
});

it('stretches with velocity and freezes under reduced motion', () => {
  const sparks = new DriftSparkSystem();
  const matrix = new THREE.Matrix4();
  function length(speed: number, time: number) {
    sparks.update(1, speed, time, Infinity, true);
    sparks.getMatrixAt(0, matrix);
    return new THREE.Vector3().setFromMatrixScale(matrix).z;
  }
  expect(length(40, 0)).toBeGreaterThan(length(10, 0));
  expect(length(40, 0)).toBe(length(40, 3));
});
