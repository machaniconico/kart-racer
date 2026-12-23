import { expect, it } from 'vitest';
import { mirrorInputFrame } from './mirror';

const frame = { steer: 0.65, throttle: 1, brake: false, drift: true, useItem: true };

it('reflects only steering and leaves the source intact', () => {
  expect(mirrorInputFrame(frame, false)).toBe(frame);
  const reflected = mirrorInputFrame(frame, true);
  expect(reflected).toEqual({ ...frame, steer: -0.65 });
  expect(mirrorInputFrame(reflected, true)).toEqual(frame);
});

it('normalizes both signed zeros', () => {
  for (const steer of [0, -0]) expect(mirrorInputFrame({ ...frame, steer }, true).steer).toBe(0);
});
