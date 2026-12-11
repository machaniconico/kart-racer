import { describe, expect, it } from 'vitest';
import { getTrack, TRACK_IDS } from '../sim/tracks';
import { evaluateTaMedal, medalTargets, nextMedalTarget } from './medals';

describe('medalTargets', () => {
  it('derives gold < silver < bronze from length, laps and speed', () => {
    const track = getTrack('meadow');
    const scale = track.def.traits?.topSpeedScale ?? 1;
    const t = medalTargets('meadow', 3);
    expect(t.gold).toBeCloseTo(track.length * 3 / (34.5 * scale), 6);
    expect(t.silver).toBeCloseTo(track.length * 3 / (31.5 * scale), 6);
    expect(t.bronze).toBeCloseTo(track.length * 3 / (28.5 * scale), 6);
    expect(t.gold).toBeLessThan(t.silver);
    expect(t.silver).toBeLessThan(t.bronze);
  });

  it('scales linearly with laps and honours topSpeedScale', () => {
    expect(medalTargets('meadow', 2).gold).toBeCloseTo(medalTargets('meadow', 1).gold * 2, 6);
    const fast = medalTargets('speedway', 1).gold / getTrack('speedway').length;
    const base = 1 / 34.5;
    expect(fast).toBeLessThan(base);
  });

  it('yields finite positive targets for every course', () => {
    for (const id of TRACK_IDS) {
      const t = medalTargets(id, 3);
      for (const v of [t.gold, t.silver, t.bronze]) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThan(0); }
    }
  });

  it('rejects invalid lap counts', () => {
    expect(() => medalTargets('meadow', 0)).toThrow(RangeError);
    expect(() => medalTargets('meadow', Number.NaN)).toThrow(RangeError);
  });
});

describe('evaluateTaMedal', () => {
  const t = medalTargets('meadow', 3);
  it('awards the best medal reached, inclusive at the boundary', () => {
    expect(evaluateTaMedal('meadow', 3, t.gold)).toBe('gold');
    expect(evaluateTaMedal('meadow', 3, t.gold + 0.01)).toBe('silver');
    expect(evaluateTaMedal('meadow', 3, t.silver)).toBe('silver');
    expect(evaluateTaMedal('meadow', 3, t.silver + 0.01)).toBe('bronze');
    expect(evaluateTaMedal('meadow', 3, t.bronze)).toBe('bronze');
    expect(evaluateTaMedal('meadow', 3, t.bronze + 0.01)).toBeNull();
  });

  it('returns null for non-finite, non-positive or non-numeric times', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, 0, -5, null, undefined, '10' as unknown as number]) {
      expect(evaluateTaMedal('meadow', 3, bad as number)).toBeNull();
    }
  });

  it('returns null for bad laps or unknown tracks instead of throwing', () => {
    expect(evaluateTaMedal('meadow', 0, 10)).toBeNull();
    expect(evaluateTaMedal('nowhere' as never, 3, 10)).toBeNull();
  });
});

describe('nextMedalTarget', () => {
  const t = medalTargets('meadow', 3);
  it('points at the next better medal, or null once gold', () => {
    expect(nextMedalTarget('meadow', 3, null)).toEqual({ medal: 'bronze', time: t.bronze });
    expect(nextMedalTarget('meadow', 3, t.bronze + 5)).toEqual({ medal: 'bronze', time: t.bronze });
    expect(nextMedalTarget('meadow', 3, t.bronze)).toEqual({ medal: 'silver', time: t.silver });
    expect(nextMedalTarget('meadow', 3, t.silver)).toEqual({ medal: 'gold', time: t.gold });
    expect(nextMedalTarget('meadow', 3, t.gold)).toBeNull();
    expect(nextMedalTarget('meadow', 3, Number.NaN)).toEqual({ medal: 'bronze', time: t.bronze });
  });
});
