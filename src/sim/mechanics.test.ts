import { afterEach, describe, expect, it, vi } from 'vitest';
import * as mechanics from './mechanics';
import { stepJumpTrick, TRICK_ANIM_DURATION, TRICK_BOOST_DURATION } from './mechanics';
import { slopeCourse } from './elevation.fixture';
import { hitKart } from './items';
import { createRace, FIXED_DT, NEUTRAL_INPUT, stepRace } from './race';
import { buildTrack, sampleTrack } from './track';
import * as tracks from './tracks';
import type { KartState, RaceState } from './types';

afterEach(() => vi.restoreAllMocks());

const airborne = {
  airTime: 0.2, wasAirborne: true, spinTime: 0, drift: true, previousDrift: false, trickArmed: false,
};
const inactive = { trickArmed: false, triggeredNow: false, boostDuration: 0 };
const drift = { ...NEUTRAL_INPUT, drift: true };

function race(karts = 1): RaceState {
  const state = createRace(1, { karts, itemBoxes: false });
  state.phase = 'racing';
  return state;
}

describe('jump trick', () => {
  it('arms on the first airborne drift edge, not on a held button or a repeat press', () => {
    expect(stepJumpTrick(airborne)).toEqual({ ...inactive, trickArmed: true, triggeredNow: true });
    expect(stepJumpTrick({ ...airborne, previousDrift: true })).toEqual(inactive);
    expect(stepJumpTrick({ ...airborne, trickArmed: true })).toEqual({ ...inactive, trickArmed: true });
  });

  it('awards one boost on landing, not for a drift edge on the landing tick', () => {
    const landing = { ...airborne, airTime: 0 };
    expect(stepJumpTrick(landing)).toEqual(inactive);
    expect(stepJumpTrick({ ...landing, trickArmed: true })).toEqual({ ...inactive, boostDuration: TRICK_BOOST_DURATION });
  });

  it('cancels a trick even if spinning coincides with landing', () => {
    expect(stepJumpTrick({ ...airborne, airTime: 0, spinTime: 0.1, trickArmed: true })).toEqual(inactive);
  });

  it('continues a midair trick across JSON restore and emits a single tagged landing boost', () => {
    const state = race();
    const kart = state.karts[0]!;
    expect(kart).toMatchObject({ trickArmed: false, trickAnimTime: 0, slipstreamTime: 0 });
    kart.airTime = 2 * FIXED_DT;
    stepRace(state, [drift]);
    expect(kart.trickArmed).toBe(true);
    expect(kart.trickAnimTime).toBe(TRICK_ANIM_DURATION);
    expect(state.events).toEqual([]);

    const restored: RaceState = JSON.parse(JSON.stringify(state));
    stepRace(state, [drift]);
    stepRace(restored, [drift]);
    expect(restored).toEqual(state);
    expect(kart).toMatchObject({ airTime: 0, trickArmed: false, boostTime: TRICK_BOOST_DURATION });
    expect(kart.trickAnimTime).toBeCloseTo(TRICK_ANIM_DURATION - FIXED_DT);
    expect(state.events).toEqual([{ type: 'boost', kartId: kart.id, value: 3 }]);
    stepRace(state, [drift]);
    expect(state.events).toEqual([]);
  });

  it.each(['pit', 'fall'] as const)('cancels a trick on landing in a %s zone', (kind) => {
    const track = buildTrack({ ...slopeCourse(0), physics: {}, surfaces: [kind === 'fall'
      ? { kind, from: 100, to: 120, respawnAt: 80, offsetMin: 7.2, offsetMax: 10.5 }
      : { kind, from: 100, to: 120 }] });
    vi.spyOn(tracks, 'getTrack').mockReturnValue(track);
    const state = race();
    const kart = state.karts[0]!;
    const sample = sampleTrack(track, 110);
    const offset = kind === 'fall' ? 8 : 0;
    Object.assign(kart, { x: sample.x + sample.nx * offset, y: sample.y, z: sample.z + sample.nz * offset,
      heading: Math.atan2(sample.tx, sample.tz), trackDistance: 110, lateralOffset: offset,
      airTime: FIXED_DT, trickArmed: true, trickAnimTime: 0.2, slipstreamTime: 0.3 });
    stepRace(state, [NEUTRAL_INPUT]);
    expect(kart.spinTime).toBeGreaterThan(0);
    expect(kart).toMatchObject({ trickArmed: false, trickAnimTime: 0, slipstreamTime: 0, boostTime: 0 });
    expect(state.events.filter(event => event.type === 'boost')).toEqual([]);
  });

  it('clears trick and draft state immediately when hit by an item', () => {
    const state = race();
    const kart = state.karts[0]!;
    Object.assign(kart, { trickArmed: true, trickAnimTime: 0.2, slipstreamTime: 0.3 });
    hitKart(state, kart);
    expect(kart).toMatchObject({ trickArmed: false, trickAnimTime: 0, slipstreamTime: 0 });
  });
});

function straightRace() {
  const track = buildTrack(slopeCourse(0));
  vi.spyOn(tracks, 'getTrack').mockReturnValue(track);
  const state = race(2);
  const [follower, leader] = state.karts as [KartState, KartState];
  for (const [kart, distance] of [[follower, 100], [leader, 110]] as const) {
    const sample = sampleTrack(track, distance);
    Object.assign(kart, { x: sample.x, y: sample.y, z: sample.z, heading: Math.atan2(sample.tx, sample.tz),
      speed: 24, lateralOffset: 0, trackDistance: distance });
  }
  const cruise = { ...NEUTRAL_INPUT, throttle: 2.1 / 22 };
  return { state, follower, leader, inputs: [cruise, cruise] };
}

describe('slipstream', () => {
  const self = { id: 0, trackDistance: 98, lateralOffset: 0, speed: 18, airTime: 0, spinTime: 0 };
  const leader = { ...self, id: 1, trackDistance: 1, lateralOffset: 2.2, speed: 0 };

  it('counts inclusive distance and lateral limits across the lap seam', () => {
    expect(mechanics.computeSlipstreamTarget(self, [self, leader], 100)).toBe(true);
    expect(mechanics.computeSlipstreamTarget(self, [{ ...leader, trackDistance: 16 }], 100)).toBe(true);
  });

  it('ignores self, leaders outside the corridor, and airborne or spinning karts', () => {
    expect(mechanics.computeSlipstreamTarget(self, [self], 100)).toBe(false);
    for (const invalid of [{ trackDistance: 0.9 }, { trackDistance: 16.1 }, { trackDistance: 97 },
      { lateralOffset: 2.21 }, { airTime: 0.1 }, { spinTime: 0.1 }]) {
      expect(mechanics.computeSlipstreamTarget(self, [{ ...leader, ...invalid }], 100)).toBe(false);
    }
    for (const invalid of [{ speed: 17.9 }, { airTime: 0.1 }, { spinTime: 0.1 }]) {
      expect(mechanics.computeSlipstreamTarget({ ...self, ...invalid }, [leader], 100)).toBe(false);
    }
  });

  it('charges for exactly 72 racing ticks, including after a JSON restore', () => {
    const { state, follower, inputs } = straightRace();
    for (let tick = 0; tick < 71; tick++) {
      stepRace(state, inputs);
      expect(state.events).toEqual([]);
    }
    expect(follower.slipstreamTime).toBeCloseTo(71 * FIXED_DT);
    const restored: RaceState = JSON.parse(JSON.stringify(state));
    stepRace(state, inputs);
    stepRace(restored, inputs);
    expect(restored).toEqual(state);
    expect(follower).toMatchObject({ slipstreamTime: 0, boostTime: 1.1 });
    expect(state.events).toEqual([{ type: 'boost', kartId: follower.id, value: 4 }]);
    stepRace(state, inputs);
    expect(state.events).toEqual([]);
  });

  it('holds charge while boosting in the draft and decays twice as fast when the leader leaves', () => {
    const { state, follower, leader: front, inputs } = straightRace();
    stepRace(state, inputs);
    stepRace(state, inputs);
    stepRace(state, inputs);
    expect(follower.slipstreamTime).toBeCloseTo(3 * FIXED_DT);
    follower.boostTime = 0.5;
    stepRace(state, inputs);
    expect(follower.slipstreamTime).toBeCloseTo(3 * FIXED_DT);
    front.spinTime = 0.5;
    stepRace(state, inputs);
    expect(follower.slipstreamTime).toBeCloseTo(FIXED_DT);
    stepRace(state, inputs);
    expect(follower.slipstreamTime).toBe(0);
  });

  it('raises the speed cap once charge exceeds 0.25 seconds', () => {
    const { state, follower, leader: front, inputs } = straightRace();
    follower.slipstreamTime = 0.25;
    follower.speed = front.speed = 33;
    const withoutDraft: RaceState = JSON.parse(JSON.stringify(state));
    withoutDraft.karts[0]!.slipstreamTime = 0;
    stepRace(state, inputs);
    stepRace(withoutDraft, inputs);
    expect(follower.speed).toBeGreaterThan(withoutDraft.karts[0]!.speed);
  });
});
