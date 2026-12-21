import { expect, it } from 'vitest';
import * as THREE from 'three';
import { SlipstreamVisuals } from './slipstreamVisuals';

it('streams in world space along both sides, with no inactive or reduced-motion draws', () => {
  const wind = new SlipstreamVisuals(), root = new THREE.Group(), m = new THREE.Matrix4();
  root.position.x = 10;
  wind.submit(root, 0, 0, false);
  wind.submit(root, 1, 0, true);
  expect(wind.count).toBe(0);
  wind.submit(root, 1, 0.1, false);
  expect(wind.count).toBe(12);
  wind.getMatrixAt(0, m);
  const start = m.elements[14];
  expect(m.elements[12]).toBeGreaterThan(11);
  wind.getMatrixAt(1, m);
  expect(m.elements[12]).toBeLessThan(9);
  wind.count = 0;
  wind.submit(root, 1, 0.2, false);
  wind.getMatrixAt(0, m);
  expect(m.elements[14]).toBeLessThan(start);
});
