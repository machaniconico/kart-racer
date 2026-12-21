import { expect, it } from 'vitest';
import { addTrauma, cameraShake } from './cameraShake';

it('attenuates blasts, saturates combined hits and decays to rest', () => {
  expect(addTrauma(0, 'explosion', 14)).toBe(0.5);
  expect(addTrauma(0, 'explosion', 40)).toBe(0);
  expect(addTrauma(addTrauma(0, 'hit'), 'boost')).toBe(1);
  expect(cameraShake(1, 1, 0.4, false).trauma).toBe(0);
});

it('has deterministic quadratic amplitude, faster lightning and a motion cut', () => {
  const full = cameraShake(1, 1, 0, false);
  expect(cameraShake(1, 1, 0, false)).toEqual(full);
  expect(cameraShake(0.5, 1, 0, false).yaw).toBeCloseTo(full.yaw / 4);
  expect(cameraShake(1, 1, 0, false, true).pitch).not.toBe(full.pitch);
  expect(Object.values(cameraShake(1, 1, 0, true)).every(x => x === 0)).toBe(true);
});
