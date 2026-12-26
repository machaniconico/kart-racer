import { describe, expect, it } from 'vitest';
import { createRace, FIXED_DT, getTrack, sampleTrack, stepRace, TRACK_IDS, windAt } from './index';
import type { InputFrame } from './types';

/** 厳密な幾何設計・ヒット 0 予算のため、意図的に標準物理(中立)とする仕様上の例外コース。 */
const NEUTRAL_TRAIT_TRACKS = new Set(['aqueduct', 'neon', 'skyline']);

const neutral: InputFrame = { steer: 0, throttle: 0, brake: false, drift: false, useItem: false };

describe('course traits physics', () => {
  it('keeps MEADOW free of traits so legacy baseline physics stay bit-exact', () => {
    expect(getTrack('meadow').def.traits).toBeUndefined();
    expect(windAt(getTrack('meadow'), 5)).toBe(0);
  });

  it('assigns distinct traits to every non-meadow course', () => {
    for (const id of TRACK_IDS) {
      if (id === 'meadow') continue;
      expect(getTrack(id).def.traits, id).toBeDefined();
    }
  });

  it('gives every non-meadow course outside the neutral exceptions at least one effective trait', () => {
    const effective = TRACK_IDS.filter(id => id !== 'meadow' && !NEUTRAL_TRAIT_TRACKS.has(id));
    expect(effective).toHaveLength(20);
    for (const id of effective) {
      const t = getTrack(id).def.traits!;
      const active =
        (t.jumpDurationScale ?? 1) !== 1 ||
        (t.topSpeedScale ?? 1) !== 1 ||
        (t.gripScale ?? 1) !== 1 ||
        (t.driftChargeScale ?? 1) !== 1 ||
        (t.boostScale ?? 1) !== 1 ||
        (t.wind?.strength ?? 0) !== 0;
      expect(active, id).toBe(true);
    }
    for (const id of NEUTRAL_TRAIT_TRACKS) expect(TRACK_IDS as readonly string[], id).toContain(id);
  });

  it('produces periodic deterministic crosswind on wind courses', () => {
    const dunes = getTrack('dunes');
    const period = dunes.def.traits!.wind!.period;
    expect(windAt(dunes, 0)).toBeCloseTo(0, 6);
    expect(windAt(dunes, period / 4)).toBeGreaterThan(1);
    expect(windAt(dunes, (3 * period) / 4)).toBeLessThan(-1);
    expect(windAt(dunes, period)).toBeCloseTo(0, 6);
  });

  it('raises top speed on SPEEDWAY compared to MEADOW on straight full throttle', () => {
    const runMaxSpeed = (trackId: 'meadow' | 'speedway') => {
      const state = createRace(1, { trackId, karts: 1, itemBoxes: false });
      while (state.phase !== 'racing') stepRace(state, [neutral]);
      for (let i = 0; i < 240; i++) stepRace(state, [{ ...neutral, throttle: 1 }]);
      return state.karts[0]!.speed;
    };
    expect(runMaxSpeed('speedway')).toBeGreaterThan(runMaxSpeed('meadow') + 1.5);
  });

  it('charges drift mini-turbo faster on SERPENTINE than on MEADOW', () => {
    const driftAfter = (trackId: 'meadow' | 'serpentine') => {
      const state = createRace(1, { trackId, karts: 1, itemBoxes: false });
      while (state.phase !== 'racing') stepRace(state, [neutral]);
      for (let i = 0; i < 60; i++) stepRace(state, [{ ...neutral, throttle: 1 }]);
      for (let i = 0; i < 20; i++) stepRace(state, [{ steer: 1, throttle: 1, brake: false, drift: true, useItem: false }]);
      return state.karts[0]!.driftTime;
    };
    expect(driftAfter('serpentine')).toBeGreaterThan(driftAfter('meadow') * 1.15);
  });

  it('extends jump airTime on low-gravity LUNAR', () => {
    const lunar = getTrack('lunar');
    const jump = lunar.def.surfaces.find(z => z.kind === 'jump')!;
    const state = createRace(1, { trackId: 'lunar', karts: 1, itemBoxes: false });
    while (state.phase !== 'racing') stepRace(state, [neutral]);
    const kart = state.karts[0]!;
    kart.speed = 28;
    // Place just before the jump launch line at its lane centre and step across it.
    const before = (jump.from - 0.5 + lunar.length) % lunar.length;
    const sample = sampleTrack(lunar, before);
    const offset = ((jump.offsetMin ?? 0) + (jump.offsetMax ?? 0)) / 2;
    kart.x = sample.x + sample.nx * offset;
    kart.z = sample.z + sample.nz * offset;
    kart.y = sample.y;
    kart.heading = Math.atan2(sample.tx, sample.tz);
    kart.trackDistance = before;
    kart.lateralOffset = offset;
    for (let i = 0; i < 10 && kart.airTime === 0; i++) stepRace(state, [{ ...neutral, throttle: 1 }]);
    expect(kart.airTime).toBeGreaterThan(0.8 + FIXED_DT * 5);
  });
});
