import { describe, expect, it } from 'vitest';
import { getTrack, TRACK_IDS } from '../sim/tracks';
import { evaluateTaMedal, MEDAL_ORDER, medalTargets, nextMedalTarget, taMedalThresholds } from './medals';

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

  it('divides every 200cc target by 1.24 and preserves the default targets at 150cc', () => {
    const defaults = taMedalThresholds('speedway', 3);
    const fast = taMedalThresholds('speedway', 3, '200cc');
    expect(taMedalThresholds('speedway', 3, '150cc')).toEqual(defaults);
    for (const medal of MEDAL_ORDER) expect(fast[medal]).toBe(defaults[medal] / 1.24);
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

  it('evaluates each 200cc target inclusively and rejects times above its bronze target', () => {
    const fast = taMedalThresholds('meadow', 3, '200cc');
    for (const medal of MEDAL_ORDER) expect(evaluateTaMedal('meadow', 3, fast[medal], '200cc')).toBe(medal);
    expect(evaluateTaMedal('meadow', 3, t.bronze, '200cc')).toBeNull();
    expect(evaluateTaMedal('meadow', 3, t.bronze, '150cc')).toBe('bronze');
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

  it('uses the 200cc targets when advancing to the next medal', () => {
    const fast = taMedalThresholds('meadow', 3, '200cc');
    expect(nextMedalTarget('meadow', 3, fast.bronze, '200cc')).toEqual({ medal: 'silver', time: fast.silver });
  });
});
