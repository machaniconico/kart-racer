import { describe, expect, it } from 'vitest';
import { KART_CLASSES, getKartClassStats, isKartClass } from './kartClasses';
import { getAIInput } from './ai';
import { createRace, FIXED_DT, stepRace } from './race';
import type { InputFrame, KartState } from './types';

describe('kartClasses', () => {
  it('keeps balanced at exact 1.0 multipliers for legacy determinism', () => {
    expect(getKartClassStats('balanced')).toEqual({ topSpeed: 1, accel: 1, handling: 1, driftCharge: 1 });
    expect(getKartClassStats()).toEqual(getKartClassStats('balanced'));
  });

  it('validates all four class ids', () => {
    expect(KART_CLASSES).toEqual(['balanced', 'speed', 'accel', 'handling']);
    expect(isKartClass('speed')).toBe(true);
    expect(isKartClass('unknown')).toBe(false);
    expect(isKartClass(undefined)).toBe(false);
    expect(isKartClass(null)).toBe(false);
  });

  it('defines the documented trade-offs and falls back to balanced for junk input', () => {
    expect(getKartClassStats('speed')).toEqual({ topSpeed: 1.05, accel: 0.93, handling: 0.94, driftCharge: 0.95 });
    expect(getKartClassStats('accel')).toEqual({ topSpeed: 0.97, accel: 1.12, handling: 1.03, driftCharge: 1.05 });
    expect(getKartClassStats('handling')).toEqual({ topSpeed: 0.96, accel: 1.03, handling: 1.12, driftCharge: 1.12 });
    expect(getKartClassStats('bogus' as never)).toEqual(getKartClassStats('balanced'));
  });
});

const GO: InputFrame = { steer: 0, throttle: 1, brake: false, drift: false, useItem: false };
const CURVE: InputFrame = { steer: 1, throttle: 1, brake: false, drift: false, useItem: false };

/** Highest speed seen; `input` of null lets the CPU driver steer so a long run does not hit a wall. */
function peakSpeed(kartClass: KartState['kartClass'], seconds: number): number {
  const state = createRace(7, {
    karts: 1, itemBoxes: false,
    racers: [{ name: 'YOU', color: 0xffffff, human: true, ...(kartClass ? { kartClass } : {}) }],
  });
  let peak = 0;
  for (let i = 0; i < Math.round((3 + seconds) / FIXED_DT); i++) {
    stepRace(state, [state.phase === 'racing' ? getAIInput(state, 0) : GO]);
    peak = Math.max(peak, state.karts[0]!.speed);
  }
  return peak;
}

function runKart(kartClass: KartState['kartClass'], seconds: number, input: InputFrame): KartState {
  const state = createRace(7, {
    karts: 1, itemBoxes: false,
    racers: [{ name: 'YOU', color: 0xffffff, human: true, ...(kartClass ? { kartClass } : {}) }],
  });
  for (let i = 0; i < Math.round((3 + seconds) / FIXED_DT); i++) stepRace(state, [input]);
  return state.karts[0]!;
}

describe('createRace kartClass', () => {
  it('omits the property for balanced / unset so legacy JSON stays identical', () => {
    const plain = createRace(1, { karts: 2 });
    const balanced = createRace(1, { karts: 2, racers: [{ name: 'YOU', color: 1, human: true, kartClass: 'balanced' }] });
    expect('kartClass' in plain.karts[0]!).toBe(false);
    expect('kartClass' in balanced.karts[0]!).toBe(false);
  });

  it('sets kartClass only for non-balanced racers', () => {
    const state = createRace(1, { karts: 2, racers: [
      { name: 'A', color: 1, human: true, kartClass: 'speed' }, { name: 'B', color: 2, human: false },
    ] });
    expect(state.karts[0]!.kartClass).toBe('speed');
    expect('kartClass' in state.karts[1]!).toBe(false);
  });

  it('ignores an invalid class from untyped callers', () => {
    const state = createRace(1, { karts: 1, racers: [{ name: 'A', color: 1, human: true, kartClass: 'turbo' as never }] });
    expect('kartClass' in state.karts[0]!).toBe(false);
  });
});

describe('stepKart class multipliers', () => {
  it('balanced is bit-identical to an unset class', () => {
    const a = runKart(undefined, 6, GO);
    const b = runKart('balanced', 6, GO);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('speed reaches a higher top speed than handling; accel gets there sooner', () => {
    const speed = peakSpeed('speed', 14);
    const balanced = peakSpeed('balanced', 14);
    const handling = peakSpeed('handling', 14);
    expect(speed).toBeGreaterThan(balanced);
    expect(handling).toBeLessThan(balanced);
    const early = (c: KartState['kartClass']) => runKart(c, 1, GO).speed;
    expect(early('accel')).toBeGreaterThan(early('balanced'));
    expect(early('speed')).toBeLessThan(early('balanced'));
  });

  it('handling turns tighter than speed at the same speed profile', () => {
    const headingChange = (c: KartState['kartClass']) => Math.abs(runKart(c, 0.8, CURVE).heading);
    expect(headingChange('handling')).toBeGreaterThan(headingChange('speed'));
  });
});
