import { describe, expect, it } from 'vitest';
import { AdaptiveQualityGovernor } from './adaptiveQuality';

function feed(governor: AdaptiveQualityGovernor, frames: number, dt: number): void {
  for (let i = 0; i < frames; i++) governor.sample(dt);
}

describe('AdaptiveQualityGovernor', () => {
  it('starts at tier 0, ignores 60 warmup frames and then drops one tier per slow interval', () => {
    const governor = new AdaptiveQualityGovernor();
    expect(governor.tier).toBe(0);
    feed(governor, 60, 50);
    feed(governor, 29, 50);
    expect(governor.tier).toBe(0);
    expect(governor.sample(50)).toBe(1);
    feed(governor, 30, 50);
    expect(governor.tier).toBe(2);
    feed(governor, 30, 50);
    expect(governor.tier).toBe(3);
    feed(governor, 60, 50);
    expect(governor.tier).toBe(3);
  });

  it('smooths isolated slow frames and ignores invalid and over-120ms samples', () => {
    const governor = new AdaptiveQualityGovernor();
    feed(governor, 61, 16);
    for (let i = 0; i < 180; i++) {
      governor.sample(1000);
      governor.sample(0);
      governor.sample(-1);
      governor.sample(NaN);
      governor.sample(35);
      feed(governor, 4, 16);
    }
    expect(governor.tier).toBe(0);
    governor.reset();
    feed(governor, 60, 120);
    feed(governor, 12, 120);
    expect(governor.sample(120)).toBe(1);
  });

  it('requires fresh, sustained fast frames for each upgrade and clears interrupted streaks', () => {
    const governor = new AdaptiveQualityGovernor();
    feed(governor, 120, 50);
    expect(governor.tier).toBe(2);
    governor.reset();
    feed(governor, 60, 10);
    feed(governor, 450, 10);
    feed(governor, 60, 19.5);
    feed(governor, 499, 10);
    expect(governor.tier).toBe(2);
    feed(governor, 50, 10);
    expect(governor.tier).toBe(1);
    feed(governor, 500, 10);
    expect(governor.tier).toBe(0);
  });

  it('recovers to tier 0 at 60 Hz after sustained load', () => {
    const governor = new AdaptiveQualityGovernor();
    feed(governor, 120, 50);
    expect(governor.tier).toBe(2);
    feed(governor, 2000, 1000 / 60);
    expect(governor.tier).toBe(0);
  });

  it('keeps tier 0 at a steady 30 Hz, including when the cap starts mid-race', () => {
    const governor = new AdaptiveQualityGovernor();
    feed(governor, 300, 1000 / 30);
    expect(governor.tier).toBe(0);
    feed(governor, 120, 1000 / 60);
    for (let frame = 0; frame < 300; frame++) {
      expect(governor.sample(1000 / 30 + (frame % 2 ? 0.5 : -0.5))).toBe(0);
    }
  });

  it.each([[42, 42], [35, 55], [32, 39]])('downgrades under load at %i/%i ms', (first, second) => {
    const governor = new AdaptiveQualityGovernor();
    feed(governor, 300, 1000 / 30);
    for (let frame = 0; frame < 300; frame++) governor.sample(frame % 2 ? first : second);
    expect(governor.tier).toBe(3);
  });

  it('locks fixed presets and restarts auto at tier 0 with fresh warmup', () => {
    const governor = new AdaptiveQualityGovernor('high');
    feed(governor, 240, 50);
    expect(governor.tier).toBe(0);
    governor.setPreset('low');
    expect(governor.tier).toBe(2);
    feed(governor, 180, 50);
    feed(governor, 2000, 10);
    expect(governor.tier).toBe(2);
    governor.setPreset('auto');
    feed(governor, 89, 50);
    expect(governor.tier).toBe(0);
    expect(governor.sample(50)).toBe(1);
  });
});
