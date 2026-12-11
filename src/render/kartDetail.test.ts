import { describe, expect, it } from 'vitest';
import { FRONT_WHEEL_INDICES, frontWheelYaw, slipstreamLineOpacity, trickPitchAngle } from './kartDetail';

describe('kartDetail', () => {
  it('clamps front wheel yaw to ±0.42 rad, following the steering direction', () => {
    expect(frontWheelYaw(1)).toBeCloseTo(0.42, 4);
    expect(frontWheelYaw(-1)).toBeCloseTo(-0.42, 4);
    expect(frontWheelYaw(5)).toBeCloseTo(0.42, 4);
    expect(frontWheelYaw(-5)).toBeCloseTo(-0.42, 4);
    expect(frontWheelYaw(0.5)).toBeCloseTo(0.21, 4);
    expect(frontWheelYaw(0)).toBe(0);
  });

  it('computes full 2pi trick flip and disables under reducedMotion', () => {
    expect(trickPitchAngle(0.275, 0.55, false)).toBeCloseTo(Math.PI, 3);
    expect(trickPitchAngle(0.55, 0.55, false)).toBeCloseTo(0, 6);
    expect(trickPitchAngle(0.01, 0.55, false)).toBeGreaterThan(Math.PI * 1.9);
    expect(trickPitchAngle(0.275, 0.55, true)).toBe(0);
    expect(trickPitchAngle(0, 0.55, false)).toBe(0);
    expect(trickPitchAngle(0.3, 0, false)).toBe(0);
  });

  it('boosts speed-line opacity by 0.18 (capped at 1) only while slipstream charges past 0.25 s', () => {
    expect(slipstreamLineOpacity(0.4, 0.5, false)).toBeCloseTo(0.58, 6);
    expect(slipstreamLineOpacity(0.95, 0.5, false)).toBe(1);
    expect(slipstreamLineOpacity(0.4, 0.25, false)).toBe(0.4);
    expect(slipstreamLineOpacity(0.4, 0, false)).toBe(0.4);
    expect(slipstreamLineOpacity(0, 1, true)).toBe(0);
  });

  it('front wheels are the two +z wheels of the build order (x then z: -0.95, +0.94)', () => {
    const order = [[-1.02, -0.95], [-1.02, 0.94], [1.02, -0.95], [1.02, 0.94]];
    expect(FRONT_WHEEL_INDICES.map(i => order[i]![1])).toEqual([0.94, 0.94]);
  });
});
