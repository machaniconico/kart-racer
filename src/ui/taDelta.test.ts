import { describe, expect, it } from 'vitest';
import type { RaceEvent } from '../sim/types';
import { bannerForEvents, computeTaDeltaSec, formatTaDelta, taDeltaTone, totalDistance } from './taDelta';

describe('taDelta', () => {
  it('returns negative seconds when player is ahead of ghost', () => {
    const delta = computeTaDeltaSec(120, 100, 40);
    expect(delta).toBeCloseTo(-0.5, 4);
    expect(formatTaDelta(delta)).toBe('-0.50s');
  });

  it('returns positive seconds with leading plus when player is behind', () => {
    const delta = computeTaDeltaSec(90, 110, 40);
    expect(delta).toBeCloseTo(0.5, 4);
    expect(formatTaDelta(delta)).toBe('+0.50s');
  });

  it('clamps the reference speed to at least 20 m/s and the display to ±99.99', () => {
    expect(computeTaDeltaSec(0, 10, 0)).toBeCloseTo(0.5, 4);
    expect(computeTaDeltaSec(0, 10, -40)).toBeCloseTo(0.25, 4);
    expect(formatTaDelta(500)).toBe('+99.99s');
    expect(formatTaDelta(-500)).toBe('-99.99s');
    expect(formatTaDelta(0.18)).toBe('+0.18s');
    expect(formatTaDelta(-0.42)).toBe('-0.42s');
  });

  it('maps delta to a colour tone (green faster, red slower)', () => {
    expect(taDeltaTone(-0.3)).toBe('ahead');
    expect(taDeltaTone(0.3)).toBe('behind');
    expect(taDeltaTone(0)).toBe('even');
  });

  it('sums completed laps and lap distance', () => {
    expect(totalDistance({ lap: 2, trackDistance: 50 }, 1000)).toBe(2050);
  });

  it('keeps the sign correct across the start line (unstarted ghost is behind the line)', () => {
    const player = { lap: 0, trackDistance: 1, startedLap: true, lapProgress: 1 };
    const ghost = { lap: 0, trackDistance: 999, startedLap: false, lapProgress: 0 };
    const playerTotal = totalDistance(player, 1000);
    const ghostTotal = totalDistance(ghost, 1000);
    expect(playerTotal).toBe(1);
    expect(ghostTotal).toBe(-1);
    const delta = computeTaDeltaSec(playerTotal, ghostTotal, 40);
    expect(delta).toBeCloseTo(-0.05, 4);
    expect(delta).toBeLessThan(0);
    expect(formatTaDelta(delta)).toBe('-0.05s');
    expect(taDeltaTone(delta)).toBe('ahead');
    // both unstarted: still ordered by trackDistance
    expect(totalDistance({ lap: 0, trackDistance: 990, startedLap: false, lapProgress: 0 }, 1000)).toBe(-10);
  });

  it('falls back safely for non-finite values', () => {
    expect(formatTaDelta(Number.NaN)).toBe('±0.00s');
    expect(formatTaDelta(Number.POSITIVE_INFINITY)).toBe('±0.00s');
    expect(formatTaDelta(Number.NEGATIVE_INFINITY)).toBe('±0.00s');
    expect(computeTaDeltaSec(Number.NaN, 10, 40)).toBe(0);
    expect(computeTaDeltaSec(0, 10, Number.NaN)).toBeCloseTo(0.5, 4);
    expect(taDeltaTone(Number.NaN)).toBe('even');
  });
});

describe('bannerForEvents', () => {
  const lap = (kartId: number, value: number): RaceEvent => ({ type: 'lap', kartId, value });
  const boost = (kartId: number, value: number): RaceEvent => ({ type: 'boost', kartId, value });

  it('shows FINAL LAP! for 1.8 s when the local kart completes lap laps-1', () => {
    expect(bannerForEvents([lap(0, 2)], 0, 3)).toEqual({ text: 'FINAL LAP!', ms: 1800 });
    expect(bannerForEvents([lap(0, 1)], 0, 3)).toBeNull();
    expect(bannerForEvents([lap(1, 2)], 0, 3)).toBeNull();
  });

  it('does not announce a final lap in a single-lap race', () => {
    expect(bannerForEvents([lap(0, 0)], 0, 1)).toBeNull();
  });

  it('shows TRICK BOOST! (value 3) and SLIPSTREAM! (value 4) for 0.9 s, local kart only', () => {
    expect(bannerForEvents([boost(0, 3)], 0, 3)).toEqual({ text: 'TRICK BOOST!', ms: 900 });
    expect(bannerForEvents([boost(0, 4)], 0, 3)).toEqual({ text: 'SLIPSTREAM!', ms: 900 });
    expect(bannerForEvents([boost(2, 3)], 0, 3)).toBeNull();
    expect(bannerForEvents([boost(0, 2)], 0, 3)).toBeNull();
  });

  it('prefers FINAL LAP! when several events arrive together', () => {
    expect(bannerForEvents([boost(0, 4), lap(0, 2)], 0, 3)?.text).toBe('FINAL LAP!');
  });
});
