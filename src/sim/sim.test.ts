import { describe, expect, it, vi } from 'vitest';
import * as tracks from './tracks';
import {
  BOX_RESPAWN_TIME, DRIFT_BLUE_TIME, DRIFT_ORANGE_TIME, FIXED_DT,
  KART_RADIUS, NEUTRAL_INPUT, DEFAULT_LAPS,
  chooseItem, createRace, getAIInput, getRank, projectToTrack,
  sampleTrack, stepRace, updateLapTracking, RACE_FINISH_TIMEOUT,
  getFinishTimeRemaining, isRaceTimedOut, KART_EFFECT_LAYOUT, ENTITY_KINDS,
  decideItemUse, getKartModifiers, onKartContact, hitKart, useItem, advanceItems, CPU_LEVELS, isCpuLevel,
} from './index';
import type { InputFrame, KartState, RaceState } from './types';
import { formatResultTime } from '../ui/GameUI';
import { getTrack, TRACK_IDS } from './tracks';
import { widthAt } from './corridor';
import { aiStartHeldTicks } from './ai';
import { startDashBoost } from './race';

const track = getTrack('meadow');

const accelerate: InputFrame = { ...NEUTRAL_INPUT, throttle: 1 };

function startRace(seed = 42): RaceState {
  const state = createRace(seed);
  for (let i = 0; i < 180; i++) stepRace(state, []);
  return state;
}

function place(kart: KartState, distance: number, offset = 0): void {
  const sample = sampleTrack(track, distance);
  kart.x = sample.x + sample.nx * offset;
  kart.y = sample.y;
  kart.z = sample.z + sample.nz * offset;
  kart.heading = Math.atan2(sample.tx, sample.tz);
  kart.trackDistance = sample.distance;
  kart.lateralOffset = offset;
}

function trackMove(state: RaceState, distance: number, time: number, offset = 0): void {
  const kart = state.karts[0]!;
  const previous = { x: kart.x, z: kart.z, trackDistance: kart.trackDistance };
  place(kart, distance, offset);
  state.time = time;
  updateLapTracking(track, state, kart, previous);
}

function armLap(state: RaceState): void {
  place(state.karts[0]!, track.length - 0.5);
  trackMove(state, 0.5, 0.5);
}

function travelLap(state: RaceState, lapTime: number): void {
  const startTime = state.time;
  const steps = Math.ceil(track.length);
  for (let i = 1; i <= steps; i++) trackMove(state, 0.5 + i / steps * track.length, startTime + i / steps * lapTime);
}

function minimumRadius(points: readonly { x: number; z: number }[]): number {
  return Math.min(...points.map((b, i) => {
    const a = points[(i + points.length - 1) % points.length]!;
    const c = points[(i + 1) % points.length]!;
    const twiceArea = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
    return Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) *
      Math.hypot(c.x - a.x, c.z - a.z) / (2 * twiceArea);
  }));
}

function expectSafeRadius(points: readonly { x: number; z: number }[]): void {
  expect(minimumRadius(points)).toBeGreaterThanOrEqual(track.def.wallHalfWidth + 2.5);
}

describe('eight racer roster and grid', () => {
  it('creates ordered unique racers with one human and accepts custom profiles by slot', () => {
    const state = createRace(42);
    expect(state.karts.map((kart) => kart.id)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(state.karts.map((kart) => kart.name)).size).toBe(8);
    expect(new Set(state.karts.map((kart) => kart.color)).size).toBe(8);
    expect(state.karts.filter((kart) => kart.human).map((kart) => kart.id)).toEqual([0]);
    const racers = state.karts.map((kart) => ({ name: `Driver ${kart.id}`, color: kart.id, human: kart.id === 2 || kart.id === 5 }));
    const custom = createRace(42, { racers });
    expect(custom.karts.map(({ name, color, human }) => ({ name, color, human }))).toEqual(racers);
    expect(custom.karts.map((kart) => kart.id)).toEqual(state.karts.map((kart) => kart.id));
    racers[2]!.name = 'Changed';
    expect(custom.karts[2]!.name).toBe('Driver 2');
    const partial = createRace(42, { racers: [{ name: 'Host', color: 0, human: true }] });
    expect(partial.karts).toHaveLength(8);
    expect(partial.karts[0]).toMatchObject({ name: 'Host', color: 0, human: true });
    expect(partial.karts.slice(1).every((kart) => !kart.human)).toBe(true);
    expect(() => createRace(42, { racers: [...racers, racers[0]!] })).toThrow(RangeError);
  });

  it('places every grid slot inside the road, tangent-aligned and at least 2.2m apart', () => {
    const { karts } = createRace(42);
    for (const kart of karts) {
      const projection = projectToTrack(track, kart.x, kart.z);
      expect(Math.abs(kart.lateralOffset)).toBeLessThanOrEqual(2.5);
      expect(Math.abs(projection.offset)).toBeLessThanOrEqual(2.5);
      const angle = kart.heading - projection.heading;
      expect(Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)))).toBeLessThan(0.1);
      for (const other of karts.filter((candidate) => candidate.id > kart.id)) {
        expect(Math.hypot(kart.x - other.x, kart.z - other.z)).toBeGreaterThanOrEqual(2.2);
      }
    }
  });

  it('initializes independent inactive effects with a complete nonoverlapping eight-byte layout', () => {
    const state = createRace(42);
    for (const kart of state.karts) {
      expect(kart.effects.rapidUnused).toBe(1);
      expect(Object.entries(kart.effects).every(([key, value]) => key === 'rapidUnused' || value === 0)).toBe(true);
    }
    expect(KART_EFFECT_LAYOUT.map((field) => field.field).sort()).toEqual(Object.keys(state.karts[0]!.effects).sort());
    const usedBits = Array<number>(8).fill(0);
    for (const field of KART_EFFECT_LAYOUT) {
      expect(field.byteOffset).toBeLessThan(8);
      const bits = field.mask << field.shift;
      expect(usedBits[field.byteOffset]! & bits).toBe(0);
      usedBits[field.byteOffset]! |= bits;
    }
    expect(new Set(Object.values(ENTITY_KINDS)).size).toBe(Object.keys(ENTITY_KINDS).length);
    state.karts[0]!.effects.inkTime = 4;
    expect(state.karts.slice(1).every((kart) => kart.effects.inkTime === 0)).toBe(true);
    expect(createRace(42).karts[0]!.effects.inkTime).toBe(0);
  });
});

describe('human roster completion', () => {
  function multiplayer(): RaceState {
    const racers = createRace(42).karts.map(({ id, name, color }) => ({ name, color, human: id === 2 || id === 5 }));
    const state = createRace(42, { racers });
    for (let i = 0; i < 180; i++) stepRace(state, []);
    return state;
  }

  it('uses the same driving speed for humans in any slot', () => {
    const speeds = [0, 6].map((id) => {
      const state = multiplayer();
      for (const kart of state.karts) kart.human = kart.id === id;
      const human = state.karts[id]!;
      place(human, 30);
      human.speed = 40;
      stepRace(state, []);
      return human.speed;
    });
    expect(speeds[0]).toBe(speeds[1]);
  });

  it('rubber-bands CPUs against the leading human, independent of slot order', () => {
    const speed = (humanSlots: number[], cpuLeader: boolean): number => {
      const state = multiplayer();
      for (const kart of state.karts) {
        kart.human = humanSlots.includes(kart.id);
        kart.startedLap = true;
        kart.lapProgress = -300;
      }
      const leadingHuman = state.karts[5]!;
      leadingHuman.lapProgress = 300;
      if (cpuLeader) state.karts[0]!.lapProgress = 1000;
      const cpu = state.karts[7]!;
      place(cpu, 30);
      cpu.lapProgress = 0;
      cpu.speed = 40;
      stepRace(state, []);
      return cpu.speed;
    };
    expect(speed([2, 5], true)).toBe(speed([5], false));
    expect(speed([2, 5], false)).toBeGreaterThan(speed([2], false));
  });

  it('waits for both nonzero human slots and finishes immediately after the second finishes', () => {
    const state = multiplayer();
    state.karts[0]!.finishTime = 0;
    state.karts[2]!.finishTime = 0;
    stepRace(state, []);
    expect(state.phase).toBe('racing');
    expect(isRaceTimedOut(state)).toBe(false);
    state.karts[5]!.finishTime = FIXED_DT;
    stepRace(state, []);
    expect(state.phase).toBe('finished');
    expect(isRaceTimedOut(state)).toBe(false);
  });

  it('times out at exactly RACE_FINISH_TIMEOUT seconds with one human unfinished, including after JSON restore', () => {
    const state = multiplayer();
    state.karts[2]!.finishTime = 0;
    for (let tick = 0; tick < RACE_FINISH_TIMEOUT / FIXED_DT - 1; tick++) stepRace(state, []);
    expect(state.phase).toBe('racing');
    expect(getFinishTimeRemaining(state)).toBeCloseTo(FIXED_DT, 10);
    const restored: RaceState = JSON.parse(JSON.stringify(state));
    for (const race of [state, restored]) {
      stepRace(race, []);
      expect(race.phase).toBe('finished');
      expect(race.time).toBe(RACE_FINISH_TIMEOUT);
      expect(race.karts[5]!.finishTime).toBeNull();
      expect(isRaceTimedOut(race)).toBe(true);
    }
    expect(restored).toEqual(state);
  });

  it('gives the last human finish on the deadline precedence over a timeout', () => {
    const state = multiplayer();
    state.karts[2]!.finishTime = 0;
    state.racingTicks = RACE_FINISH_TIMEOUT / FIXED_DT - 1;
    const last = state.karts[5]!;
    place(last, track.length - 0.1);
    last.startedLap = true;
    last.lap = 2;
    last.nextCheckpoint = 0;
    last.lapProgress = track.length - 0.1;
    last.speed = 20;
    stepRace(state, state.karts.map(() => accelerate));
    expect(last.finishTime).toBe(RACE_FINISH_TIMEOUT);
    expect(state.phase).toBe('finished');
    expect(isRaceTimedOut(state)).toBe(false);
  });

  it('keeps an all-CPU race running until all finish or the timeout expires', () => {
    const state = createRace(42, { racers: [] });
    for (let tick = 0; tick < 181; tick++) stepRace(state, []);
    expect(state.phase).toBe('racing');
    state.karts[0]!.finishTime = state.time;
    stepRace(state, []);
    expect(state.phase).toBe('racing');
    for (const kart of state.karts) kart.finishTime ??= state.time;
    stepRace(state, []);
    expect(state.phase).toBe('finished');
    expect(isRaceTimedOut(state)).toBe(false);
  });
});

describe('course and clock', () => {
  it('keeps the minimum course radius at least 2.5 metres beyond the guardrails', () => {
    expectSafeRadius(track.samples);
  });

  it('rejects the original self-intersecting hairpin with the same radius assertion', () => {
    // Original X/Z control points from 55ece2b, before the round-one course fix.
    const points = [[0, 82], [46, 74], [87, 47], [91, 2], [65, -27], [86, -70],
      [32, -91], [-26, -86], [-75, -62], [-91, -10], [-68, 38], [-31, 58]];
    const legacy = points.flatMap((_, i) => Array.from({ length: 32 }, (_, j) => {
      const t = j / 32;
      const coordinate = (axis: number): number => {
        const [a, b, c, d] = [-1, 0, 1, 2].map((offset) => points[(i + offset + points.length) % points.length]![axis]!);
        return 0.55 * (2 * b! + (-a! + c!) * t + (2 * a! - 5 * b! + 4 * c! - d!) * t ** 2 +
          (-a! + 3 * b! - 3 * c! + d!) * t ** 3);
      };
      return { x: coordinate(0), z: coordinate(1) };
    }));
    expect(minimumRadius(legacy)).toBeCloseTo(7.4, 0);
    expect(() => expectSafeRadius(legacy)).toThrow();
  });

  it.each(TRACK_IDS)('projects continuous half-metre steps across the full wall width on %s', id => {
    const track = getTrack(id);
    const maxOffset = Math.floor(Math.max(track.def.wallHalfWidth,
      ...(track.def.widthKeys ?? []).map(key => key.wallHalfWidth)));
    for (let offset = -maxOffset; offset <= maxOffset; offset++) {
      let previousDistance = 0;
      for (let distance = 0; distance < track.length + 1; distance += 0.5) {
        if (Math.abs(offset) > Math.floor(widthAt(track, distance).wallHalfWidth)) {
          previousDistance = distance;
          continue;
        }
        const sample = sampleTrack(track, distance);
        const projection = projectToTrack(track, sample.x + sample.nx * offset, sample.z + sample.nz * offset, previousDistance);
        const delta = Math.atan2(Math.sin((projection.distance - previousDistance) / track.length * Math.PI * 2),
          Math.cos((projection.distance - previousDistance) / track.length * Math.PI * 2)) * track.length / (Math.PI * 2);
        expect(Math.abs(delta), `offset ${offset}, distance ${distance}`).toBeLessThan(2);
        previousDistance = projection.distance;
      }
    }
  });

  it('reacquires a distant teleport from a stale projection hint without awarding checkpoint progress', () => {
    const state = startRace();
    armLap(state);
    const kart = state.karts[0]!;
    const target = sampleTrack(track, track.length * 0.6);
    kart.x = target.x + target.nx * 3;
    kart.z = target.z + target.nz * 3;
    const global = projectToTrack(track, kart.x, kart.z);
    expect(projectToTrack(track, kart.x, kart.z, kart.trackDistance)).toEqual(global);
    stepRace(state, []);
    expect(kart.trackDistance).toBeCloseTo(target.distance, 1);
    expect(kart.lapValid).toBe(false);
    expect(kart.lap).toBe(0);
    expect(kart.nextCheckpoint).toBe(1);
  });

  it('builds an elevated closed course with consistent tangent and projection', () => {
    expect(sampleTrack(track, track.length)).toEqual(sampleTrack(track, 0));
    const heights: number[] = [];
    for (let d = 0; d < track.length; d += 17) {
      const point = sampleTrack(track, d);
      heights.push(point.y);
      const projected = projectToTrack(track, point.x + point.nx * 3, point.z + point.nz * 3);
      expect(projected.offset).toBeCloseTo(3, 1);
      expect(Math.hypot(point.tx, point.tz)).toBeCloseTo(1, 10);
      expect(point.tx * point.nx + point.tz * point.nz).toBeCloseTo(0, 10);
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(5);
  });

  it('holds the grid for exactly 180 ticks and starts timing on GO', () => {
    const state = createRace(12);
    const initial = { x: state.karts[0]!.x, z: state.karts[0]!.z };
    for (let i = 0; i < 179; i++) stepRace(state, [accelerate]);
    expect(state.phase).toBe('countdown');
    expect(state.time).toBe(0);
    expect(state.karts[0]!.x).toBe(initial.x);
    expect(state.karts[0]!.z).toBe(initial.z);
    stepRace(state, [accelerate]);
    expect(state.phase).toBe('racing');
    expect(state.events).toContainEqual({ type: 'go', kartId: 0 });
    stepRace(state, [accelerate]);
    expect(state.time).toBe(FIXED_DT);
    expect(state.karts[0]!.speed).toBeGreaterThan(0);
  });
});

describe('ordered directional checkpoints and lap timing', () => {
  function crossGate(checkpoint: number, offset: number, step: number, phase: number, setup: (kart: KartState) => void) {
    const state = startRace();
    const kart = state.karts[0]!;
    const gate = sampleTrack(track, track.checkpointDistances[checkpoint]!);
    const at = (t: number) => ({ x: gate.x + gate.nx * offset + gate.tx * t, z: gate.z + gate.nz * offset + gate.tz * t });
    const start = at(-3 + phase * step);
    kart.x = start.x; kart.z = start.z;
    kart.trackDistance = projectToTrack(track, kart.x, kart.z, track.checkpointDistances[checkpoint]!).distance;
    setup(kart);
    for (let t = -3 + phase * step + step; t <= 3; t += step) {
      const previous = { x: kart.x, z: kart.z, trackDistance: kart.trackDistance };
      const point = at(t);
      kart.x = point.x; kart.z = point.z;
      const projection = projectToTrack(track, kart.x, kart.z, previous.trackDistance);
      kart.trackDistance = projection.distance;
      kart.lateralOffset = projection.offset;
      updateLapTracking(track, state, kart, previous);
    }
    return kart;
  }
  const sweep = [-9, -7, -5, 5, 7, 9].flatMap(offset => [0.1, 0.25, 0.6].flatMap(step => [0, 0.33, 0.66].map(phase => [offset, step, phase] as const)));

  it('counts a gate crossing even when projected distance does not advance (MEADOW cp6 regression)', () => {
    const state = startRace();
    const kart = state.karts[0]!;
    const gate = sampleTrack(track, track.checkpointDistances[6]!);
    place(kart, gate.distance, -widthAt(track, gate.distance).roadHalfWidth);
    // Model the original stalled projection using the current gate: world position crosses it
    // while the cached trackDistance stays put, as it can outside a polyline corner.
    Object.assign(kart, { startedLap: true, lapValid: true, nextCheckpoint: 6 });
    const previous = { x: kart.x - gate.tx * 0.15, z: kart.z - gate.tz * 0.15,
      trackDistance: kart.trackDistance };
    kart.x += gate.tx * 0.15;
    kart.z += gate.tz * 0.15;
    updateLapTracking(track, state, kart, previous);
    expect(kart.trackDistance).toBe(previous.trackDistance);
    expect(kart.nextCheckpoint).toBe(7);
  });

  it.each(sweep)('passes cp6 on a straight line at offset %s, step %s, phase %s', (offset, step, phase) => {
    const kart = crossGate(6, offset, step, phase, k => Object.assign(k, { startedLap: true, lapValid: true, nextCheckpoint: 6 }));
    expect(kart.nextCheckpoint).toBe(7);
  });

  it.each(sweep)('counts the lap on a straight start-line crossing at offset %s, step %s, phase %s', (offset, step, phase) => {
    const kart = crossGate(0, offset, step, phase, k => Object.assign(k, {
      startedLap: true, lapValid: true, nextCheckpoint: 0, lap: 1, lapProgress: track.length,
    }));
    expect(kart.lap).toBe(2);
  });

  it.each([8.5, 9, 9.5, 10])('finishes three laps along the inside hairpin at offset %s without projection jumps', (offset) => {
    const state = startRace();
    const kart = state.karts[0]!;
    place(kart, track.length - 0.5, offset);
    let elapsed = 0;
    for (let distance = 0; distance <= track.length * DEFAULT_LAPS + 1; distance += 0.5) {
      const previous = { x: kart.x, z: kart.z, trackDistance: kart.trackDistance };
      const point = sampleTrack(track, distance);
      kart.x = point.x + point.nx * offset;
      kart.z = point.z + point.nz * offset;
      const projection = projectToTrack(track, kart.x, kart.z, previous.trackDistance);
      kart.trackDistance = projection.distance;
      kart.lateralOffset = projection.offset;
      kart.heading = Math.atan2(point.tx, point.tz);
      kart.speed = 12;
      state.time = elapsed += 0.5 / kart.speed;
      updateLapTracking(track, state, kart, previous);
      expect(kart.lapValid, `inside hairpin at ${point.distance.toFixed(1)}m`).toBe(true);
    }
    expect(kart.lap).toBe(DEFAULT_LAPS);
    expect(kart.lapTimes).toHaveLength(DEFAULT_LAPS);
    expect(kart.finishTime).not.toBeNull();
  });

  it.each([1, 2])('stops a %i-lap race at that lap count', (laps) => {
    const state = createRace(42, { laps });
    expect(state.laps).toBe(laps);
    for (let i = 0; i < 180; i++) stepRace(state, []);
    const kart = state.karts[0]!;
    place(kart, track.length - 0.5);
    let elapsed = 0;
    for (let distance = 0; distance <= track.length * (laps + 1) + 1; distance += 0.5) {
      const previous = { x: kart.x, z: kart.z, trackDistance: kart.trackDistance };
      const point = sampleTrack(track, distance);
      kart.x = point.x;
      kart.z = point.z;
      const projection = projectToTrack(track, kart.x, kart.z, previous.trackDistance);
      kart.trackDistance = projection.distance;
      kart.lateralOffset = projection.offset;
      kart.heading = Math.atan2(point.tx, point.tz);
      kart.speed = 12;
      state.time = elapsed += 0.5 / kart.speed;
      updateLapTracking(track, state, kart, previous);
    }
    expect(kart.lap).toBe(laps);
    expect(kart.lapTimes).toHaveLength(laps);
    expect(kart.finishTime).not.toBeNull();
  });

  it('defaults to three laps and rejects lap counts outside 1 to 3', () => {
    expect(createRace(1).laps).toBe(DEFAULT_LAPS);
    expect(DEFAULT_LAPS).toBe(3);
    for (const laps of [0, 4, 2.5]) expect(() => createRace(1, { laps })).toThrow(RangeError);
    expect(createRace(1).karts.every(kart => kart.lastBand === -1)).toBe(true);
  });

  it.each([8.5, 9, 9.5, 10])('completes a fixed-tick driving probe targeting inside offset %s', (offset) => {
    const state = startRace();
    const kart = state.karts[0]!;
    state.karts = [kart];
    state.boxes = [];
    place(kart, track.length - 1, offset);
    // Three laps at the 12 m/s probe speed plus a minute, so a longer MEADOW in M5 still fits.
    const tickCap = Math.ceil((3 * track.length / 12 + 60) / FIXED_DT);
    for (let tick = 0; tick < tickCap && state.phase !== 'finished'; tick++) {
      const target = sampleTrack(track, kart.trackDistance + 4);
      const heading = Math.atan2(target.x + target.nx * offset - kart.x, target.z + target.nz * offset - kart.z);
      const error = Math.atan2(Math.sin(heading - kart.heading), Math.cos(heading - kart.heading));
      stepRace(state, [{ ...NEUTRAL_INPUT, throttle: kart.speed < 12 ? 1 : 0, steer: error * 3 }]);
      expect(kart.lapValid, `offset ${offset}, distance ${kart.trackDistance.toFixed(1)}`).toBe(true);
    }
    expect(state.phase, JSON.stringify({ lap: kart.lap, checkpoint: kart.nextCheckpoint, progress: kart.lapProgress,
      distance: kart.trackDistance, speed: kart.speed, offset: kart.lateralOffset })).toBe('finished');
    expect(kart.lapTimes).toHaveLength(3);
    expect(kart.finishTime).not.toBeNull();
  }, 10_000);

  it('counts three full laps, records each time, and preserves total race time', () => {
    const state = startRace();
    const kart = state.karts[0]!;
    armLap(state);
    expect(kart.startedLap).toBe(true);
    expect(kart.nextCheckpoint).toBe(1);
    expect(kart.lap).toBe(0);
    travelLap(state, 26);
    expect(kart.lap).toBe(1);
    expect(kart.lapTimes[0]).toBeCloseTo(26.5, 6);
    travelLap(state, 24);
    travelLap(state, 25);
    expect(kart.lap).toBe(DEFAULT_LAPS);
    expect(kart.finishTime).toBeCloseTo(75.5, 6);
    expect(kart.lapTimes).toHaveLength(3);
    expect(kart.lapTimes.reduce((sum, time) => sum + time, 0)).toBeCloseTo(kart.finishTime!, 10);
  });

  it('rejects reverse finish crossings and out-of-order checkpoints', () => {
    const state = startRace();
    armLap(state);
    const kart = state.karts[0]!;
    trackMove(state, -0.5, 1);
    expect(kart.lap).toBe(0);
    expect(kart.nextCheckpoint).toBe(1);
    // The second checkpoint cannot replace the first, even on a forward crossing.
    const distance = track.length * 2 / track.def.checkpointCount;
    place(kart, distance - 0.4);
    trackMove(state, distance + 0.4, 5);
    expect(kart.nextCheckpoint).toBe(1);
    expect(kart.lap).toBe(0);
  });

  it('invalidates a teleport shortcut and refuses a skipped checkpoint lap', () => {
    const state = startRace();
    armLap(state);
    const kart = state.karts[0]!;
    trackMove(state, track.length * 0.65, 1);
    expect(kart.lapValid).toBe(false);
    trackMove(state, track.length - 0.5, 1.5);
    trackMove(state, track.length + 0.5, 2);
    expect(kart.lap).toBe(0);
    expect(kart.nextCheckpoint).toBe(1);
    expect(kart.lapValid).toBe(true);
    // Crossing a finite gate outside the track does not satisfy it.
    const checkpoint = track.length / track.def.checkpointCount;
    place(kart, checkpoint - 0.4, track.def.wallHalfWidth + 2);
    trackMove(state, checkpoint + 0.4, 5, track.def.wallHalfWidth + 2);
    expect(kart.nextCheckpoint).toBe(1);
  });

  it('orders completed racers by time and the rest by validated progress', () => {
    const state = startRace();
    state.karts[1]!.finishTime = 80;
    state.karts[2]!.finishTime = 79;
    state.karts[0]!.startedLap = true;
    state.karts[0]!.lapProgress = 100;
    expect(getRank(state, 2)).toBe(1);
    expect(getRank(state, 1)).toBe(2);
    expect(getRank(state, 0)).toBe(3);
  });
});

describe('deterministic inputs, PRNG and saves', () => {
  it('replays the same inputs and resumes a JSON snapshot exactly', () => {
    const first = startRace(991);
    expect(first.karts).toHaveLength(8);
    for (let i = 0; i < 350; i++) stepRace(first, first.karts.map((kart) => getAIInput(first, kart.id)));
    const restored: RaceState = JSON.parse(JSON.stringify(first));
    for (let i = 0; i < 400; i++) {
      const inputs = first.karts.map((kart) => getAIInput(first, kart.id));
      stepRace(first, inputs);
      stepRace(restored, inputs);
    }
    expect(restored).toEqual(first);
    const replay = startRace(991);
    for (let i = 0; i < 750; i++) stepRace(replay, replay.karts.map((kart) => getAIInput(replay, kart.id)));
    expect(replay).toEqual(first);
  });

  it('draws identical item sequences from one seed and helps trailing racers', () => {
    const DASH_FAMILY = new Set<string | null>(['dash', 'tripleDash', 'rapidDash']);
    const first = { seed: 9 };
    const second = { seed: 9 };
    const leading = { seed: 817 };
    const trailing = { seed: 817 };
    let leaderDashes = 0;
    let lastDashes = 0;
    for (let i = 0; i < 3000; i++) {
      expect(chooseItem(first, i % 8 + 1)).toBe(chooseItem(second, i % 8 + 1));
      if (DASH_FAMILY.has(chooseItem(leading, 1))) leaderDashes++;
      if (DASH_FAMILY.has(chooseItem(trailing, 8))) lastDashes++;
    }
    expect(lastDashes).toBeGreaterThan(leaderDashes * 2.5);
    expect(createRace(0).seed).not.toBe(0);
  });

  it('sanitizes malformed or missing input without corrupting state', () => {
    const state = startRace();
    stepRace(state, [{ ...accelerate, steer: NaN, throttle: Infinity }]);
    expect(state.karts[0]!.speed).toBe(0);
    expect(Number.isFinite(state.karts[0]!.heading)).toBe(true);
  });
});

describe('driving and items', () => {
  it('keeps the extracted modifier/contact hooks neutral for the original items', () => {
    const state = startRace();
    const first = state.karts[0]!;
    const second = state.karts[1]!;
    const saved = JSON.parse(JSON.stringify(state));
    expect(getKartModifiers(state, first, accelerate)).toEqual({
      input: accelerate, maxSpeedMultiplier: 1, contactHit: false, invulnerable: false,
    });
    onKartContact(state, first, second);
    expect(state).toEqual(saved);
  });

  it.each(['trap', 'bolt'] as const)('exports typed %s entities and preserves lifetime and input edges', (item) => {
    const state = startRace();
    const kart = state.karts[0]!;
    place(kart, 30);
    kart.item = item;
    const entityId = state.nextEntityId;
    useItem(state, kart, { ...NEUTRAL_INPUT, useItem: true });
    expect(kart.effects.holding).toBe(1);
    useItem(state, kart, NEUTRAL_INPUT);
    const entities = item === 'trap' ? state.traps : state.projectiles;
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ kind: item, id: entityId, ownerId: kart.id });
    expect(ENTITY_KINDS[entities[0]!.kind]).toBeGreaterThan(0);
    const life = entities[0]!.life;
    kart.item = item;
    useItem(state, kart, { ...NEUTRAL_INPUT, useItem: true });
    expect(entities).toHaveLength(1);
    expect(kart.item).toBe(item);
    advanceItems(track, state, FIXED_DT);
    expect(entities[0]!.life).toBeCloseTo(life - FIXED_DT, 10);
    expect(kart.spinTime).toBe(0);
    useItem(state, kart, NEUTRAL_INPUT);
    expect(state.traps.length + state.projectiles.length).toBe(2);
  });

  it('keeps hit response idempotent during a spin and clears drift and boost', () => {
    const state = startRace();
    const kart = state.karts[3]!;
    kart.speed = 20;
    kart.driftDirection = 1;
    kart.driftTime = 1;
    kart.boostTime = 1;
    hitKart(state, kart);
    expect(kart).toMatchObject({ speed: 6, spinTime: 1.05, driftTime: 0, driftDirection: 0, boostTime: 0 });
    hitKart(state, kart);
    expect(kart.speed).toBe(6);
    expect(state.events.filter((event) => event.type === 'hit')).toEqual([{ type: 'hit', kartId: 3 }]);
  });

  it('delegates CPU item decisions and adds bounded deterministic ink steering noise', () => {
    const state = startRace();
    const kart = state.karts[3]!;
    place(kart, 30);
    kart.item = 'trap';
    state.racingTicks = 190 - kart.id * 47;
    expect(decideItemUse(state, kart)).toBe(true);
    expect(getAIInput(state, kart.id).useItem).toBe(true);
    state.racingTicks++;
    expect(decideItemUse(state, kart)).toBe(false);
    kart.aiPhase = Math.PI / 2;
    place(kart, 30, 2.5);
    const clear = getAIInput(state, kart.id);
    expect(Math.abs(clear.steer)).toBeLessThan(0.6);
    kart.effects.inkTime = 4;
    const inked = getAIInput(state, kart.id);
    expect(inked.steer).toBeCloseTo(clear.steer + 0.35, 10);
    expect(inked.throttle).toBe(clear.throttle);
    expect(getAIInput(JSON.parse(JSON.stringify(state)), kart.id)).toEqual(inked);
  });

  it('charges two drift stages and hops before releasing a mini turbo', () => {
    for (const [charge, expected] of [[DRIFT_BLUE_TIME + 0.01, 0.65], [DRIFT_ORANGE_TIME + 0.01, 1.25]]) {
      const state = startRace();
      const kart = state.karts[0]!;
      place(kart, 10);
      kart.speed = 20;
      stepRace(state, [{ ...accelerate, drift: true, steer: 0.5 }]);
      expect(kart.hopTime).toBeGreaterThan(0);
      for (let i = 1; i < Math.ceil(charge! / FIXED_DT); i++) {
        stepRace(state, [{ ...getAIInput(state, 0), drift: true }]);
      }
      expect(kart.driftTime).toBeGreaterThanOrEqual(charge!);
      stepRace(state, [{ ...getAIInput(state, 0), drift: false }]);
      expect(kart.boostTime).toBeCloseTo(expected!, 8);
      expect(kart.driftTime).toBe(0);
    }
  });

  it('slows down in grass and at guardrails and separates touching karts', () => {
    const road = startRace();
    const grass = startRace();
    place(road.karts[0]!, 25);
    place(grass.karts[0]!, 25, track.def.roadHalfWidth + 0.5);
    road.karts[0]!.speed = 30;
    grass.karts[0]!.speed = 30;
    for (let i = 0; i < 20; i++) { stepRace(road, [accelerate]); stepRace(grass, [accelerate]); }
    expect(grass.karts[0]!.speed).toBeLessThan(road.karts[0]!.speed - 8);
    const wall = startRace();
    const kart = wall.karts[0]!;
    place(kart, 25, track.def.wallHalfWidth - KART_RADIUS - 0.05);
    kart.heading += Math.PI / 2;
    kart.speed = 25;
    stepRace(wall, [accelerate]);
    expect(Math.abs(kart.lateralOffset)).toBeLessThanOrEqual(track.def.wallHalfWidth - KART_RADIUS + 0.01);
    expect(kart.speed).toBeLessThan(20);
    const contact = startRace();
    place(contact.karts[0]!, 40);
    place(contact.karts[1]!, 40, 0.5);
    stepRace(contact, []);
    expect(Math.hypot(contact.karts[0]!.x - contact.karts[1]!.x, contact.karts[0]!.z - contact.karts[1]!.z)).toBeGreaterThanOrEqual(KART_RADIUS * 2);
  });

  it('picks up a box, respawns it, and consumes a dash on an input edge', () => {
    const state = startRace();
    const kart = state.karts[0]!;
    const box = state.boxes[0]!;
    kart.x = box.x; kart.y = box.y; kart.z = box.z;
    stepRace(state, []);
    expect(kart.item).not.toBeNull();
    expect(box.respawnTime).toBe(BOX_RESPAWN_TIME);
    for (let tick = 0; tick < 84; tick++) stepRace(state, []);
    expect(kart.effects.rouletteTime).toBe(0);
    kart.item = 'dash';
    stepRace(state, [{ ...NEUTRAL_INPUT, useItem: true }]);
    expect(kart.item).toBeNull();
    expect(kart.boostTime).toBeGreaterThan(1.8);
    kart.item = 'trap';
    stepRace(state, [{ ...NEUTRAL_INPUT, useItem: true }]);
    expect(kart.item).toBe('trap');
    for (let i = 0; i < 302; i++) stepRace(state, []);
    expect(box.respawnTime).toBe(0);
  });

  it('spins a following kart with a trap and hits forward with a bolt', () => {
    for (const item of ['trap', 'bolt'] as const) {
      const state = startRace();
      const owner = state.karts[0]!;
      const victim = state.karts[1]!;
      place(owner, 30);
      owner.item = item;
      place(victim, item === 'trap' ? 27.4 : 33.5);
      stepRace(state, [{ ...NEUTRAL_INPUT, useItem: true }]);
      stepRace(state, [NEUTRAL_INPUT]);
      expect(victim.spinTime).toBeGreaterThan(0);
      expect(state.events).toContainEqual({ type: 'hit', kartId: 1 });
      expect(state.traps.length + state.projectiles.length).toBe(0);
    }
  });

  it('reflects bolts at rails and expires them after four bounces', () => {
    const state = startRace();
    const sample = sampleTrack(track, 35);
    const offset = track.def.wallHalfWidth - 0.7;
    const bolt = { kind: 'bolt' as const, id: 999, ownerId: 0, x: sample.x + sample.nx * offset, y: sample.y,
      z: sample.z + sample.nz * offset, heading: Math.atan2(sample.nx, sample.nz), life: 5, bounces: 0 };
    state.projectiles.push(bolt);
    stepRace(state, []);
    expect(bolt.bounces).toBe(1);
    expect(Math.sin(bolt.heading) * sample.nx + Math.cos(bolt.heading) * sample.nz).toBeLessThan(0);
    for (let i = 0; i < 180 && state.projectiles.length; i++) stepRace(state, []);
    expect(state.projectiles).toHaveLength(0);
    expect(bolt.bounces).toBe(4);
  });
});


describe('CPU race integration', () => {
  it.each(TRACK_IDS.flatMap(trackId => [1, 42, 98765].map(seed => ({ trackId, seed }))))(
    'finishes $trackId with eight CPUs and matches JSON resumes every tick (seed $seed)', ({ trackId, seed }) => {
      const state = createRace(seed, { trackId, racers: [] });
      const course = getTrack(trackId);
      let restored: RaceState = JSON.parse(JSON.stringify(state));
      let rouletteTicks = 0;
      for (let tick = 0; tick < 60 * 420 && state.phase !== 'finished'; tick++) {
        stepRace(state, state.karts.map(kart => getAIInput(state, kart.id)));
        stepRace(restored, restored.karts.map(kart => getAIInput(restored, kart.id)));
        expect(JSON.stringify(restored), `tick ${tick}`).toBe(JSON.stringify(state));
        for (const kart of state.karts) {
          const projection = projectToTrack(course, kart.x, kart.z, kart.trackDistance);
          // Widths vary along CANYON (narrow passage, island split), so use the local wall.
          expect(Math.abs(projection.offset) + KART_RADIUS, `tick ${tick}, kart ${kart.id}`)
            .toBeLessThanOrEqual(widthAt(course, projection.distance).wallHalfWidth + 1e-6);
        }
        if (state.karts.some(kart => kart.effects.rouletteTime > 0)) rouletteTicks++;
        if (tick % 137 === 0) restored = JSON.parse(JSON.stringify(restored));
      }
      expect(rouletteTicks).toBeGreaterThan(0);
      expect(state.phase).toBe('finished');
      expect(state.karts).toHaveLength(8);
      expect(isRaceTimedOut(state)).toBe(false);
      expect(state.karts.every(kart => !kart.human && kart.lap === 3 &&
        kart.lapTimes.length === 3 && kart.finishTime !== null)).toBe(true);
    }, 120_000);

  it('resolves eight-CPU races across eleven seeds, using all fourteen items from boxes', () => {
    const uses = new Set<string>();
    const orbitKinds = new Set<number>();
    // M4-01 slope physics: seeds 1 and 2 supply autopilot and seed 25 the only rapidDash
    // (seed 19 no longer adds an item); seed 8 still covers both barrier kinds.
    // M12-21: start dashes shift item draws; seeds 1-9 and 25 no longer use autopilot, seed 10 does.
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 25]) {
      const racers = createRace(seed).karts.map(({ name, color }) => ({ name, color, human: false }));
      const state = createRace(seed, { racers });
      let restored: RaceState = JSON.parse(JSON.stringify(state));
      for (let tick = 0; tick < 60 * 420 && state.phase !== 'finished'; tick++) {
        const inventory = state.karts.map(kart => kart.item);
        stepRace(state, state.karts.map(kart => getAIInput(state, kart.id)));
        stepRace(restored, restored.karts.map(kart => getAIInput(restored, kart.id)));
        for (const kart of state.karts) {
          if (kart.item === 'barrier') orbitKinds.add(kart.effects.orbitKind);
        }
        for (const event of state.events) {
          if (event.type === 'use') {
            expect(inventory[event.kartId]).not.toBeNull();
            uses.add(inventory[event.kartId]!);
          }
        }
        if (tick % 137 === 0) {
          expect(restored).toEqual(state);
          restored = JSON.parse(JSON.stringify(restored));
        }
      }
      expect(state.phase, `seed ${seed}`).toBe('finished');
      expect(state.karts.every(kart => !kart.human && kart.lapTimes.length === 3 &&
        kart.lap === 3 && kart.finishTime !== null), `seed ${seed}`).toBe(true);
      expect(restored).toEqual(state);
    }
    expect([...orbitKinds].sort()).toEqual([1, 2]);
    const allItems = ['dash', 'trap', 'bolt', 'seeker', 'skycomet', 'tripleDash',
      'rapidDash', 'aura', 'storm', 'ink', 'decoy', 'bomb', 'autopilot', 'barrier'];
    expect([...uses].sort()).toEqual(allItems.sort());
  }, 120_000);

  it('drives all eight input sources around the course and completes a three lap race', () => {
    const racers = createRace(2026).karts.map(({ name, color }) => ({ name, color, human: true }));
    const state = createRace(2026, { racers });
    const uses = new Set<string>();
    for (let i = 0; i < 60 * 420 && state.phase !== 'finished'; i++) {
      const frames = state.karts.map((kart) => getAIInput(state, kart.id));
      const inventory = state.karts.map(kart => kart.item);
      stepRace(state, frames);
      for (const event of state.events) {
        if (event.type === 'use' && inventory[event.kartId]) uses.add(inventory[event.kartId]!);
      }
    }
    expect(state.phase, JSON.stringify(state.karts.map((kart) => ({ id: kart.id, lap: kart.lap, checkpoint: kart.nextCheckpoint, progress: kart.lapProgress, offset: kart.lateralOffset, speed: kart.speed })))).toBe('finished');
    expect(state.karts[0]!.lapTimes).toHaveLength(3);
    expect(state.karts[0]!.finishTime).toBeGreaterThan(35);
    expect(state.karts.every((kart) => kart.lap === 3 && kart.finishTime !== null)).toBe(true);
    expect(uses.size).toBeGreaterThanOrEqual(3);
    expect(['dash', 'trap', 'bolt'].some(item => uses.has(item))).toBe(true);
  }, 120_000);
});


describe('CPU finish independence', () => {
  it.each([600, 3605])('ends exactly 90 seconds after first finish tick %s and preserves DNF through JSON replay', (firstFinishTick) => {
    expect(RACE_FINISH_TIMEOUT).toBe(90);
    const state = startRace();
    const firstFinish = firstFinishTick * FIXED_DT;
    const deadlineTick = firstFinishTick + RACE_FINISH_TIMEOUT / FIXED_DT;
    const deadline = deadlineTick * FIXED_DT;
    state.karts[1]!.finishTime = firstFinish;
    state.karts[2]!.finishTime = firstFinish + 5;
    state.racingTicks = deadlineTick - 2;
    state.time = state.racingTicks * FIXED_DT;
    const restored: RaceState = JSON.parse(JSON.stringify(state));
    for (const race of [state, restored]) {
      stepRace(race, []);
      expect(race.phase).toBe('racing');
      expect(getFinishTimeRemaining(race)).toBeCloseTo(FIXED_DT, 10);
      expect(isRaceTimedOut(race)).toBe(false);
      expect(race.time).toBeCloseTo(deadline - FIXED_DT, 10);
      stepRace(race, []);
      expect(race.phase).toBe('finished');
      expect(getFinishTimeRemaining(race)).toBe(0);
      expect(isRaceTimedOut(race)).toBe(true);
      expect(formatResultTime(race, race.karts[0]!)).toBe('DNF · 未完走');
      expect(formatResultTime(race, race.karts[3]!)).toBe('DNF · 未完走');
      expect(race.time).toBe(deadline);
      expect(race.karts[0]!.finishTime).toBeNull();
      expect(race.karts[1]!.finishTime).toBe(firstFinish);
      expect(race.karts[2]!.finishTime).toBe(firstFinish + 5);
      expect(getRank(race, 1)).toBe(1);
      expect(getRank(race, 2)).toBe(2);
      stepRace(race, []);
      expect(race.time).toBe(deadline);
    }
    expect(restored).toEqual(state);
  });

  it('announces 90 seconds at the first finish and counts down without resetting for later finishers', () => {
    const state = startRace();
    expect(getFinishTimeRemaining(state)).toBeNull();
    state.time = 80;
    state.karts[1]!.finishTime = 80;
    expect(getFinishTimeRemaining(state)).toBe(90);
    state.time = 81.2;
    expect(Math.ceil(getFinishTimeRemaining(state)!)).toBe(89);
    state.time = 100;
    state.karts[2]!.finishTime = 100;
    expect(getFinishTimeRemaining(state)).toBe(70);
    expect(getFinishTimeRemaining(JSON.parse(JSON.stringify(state)))).toBe(70);
  });

  it.each([80, 125])('labels unfinished CPUs as running in progress order when the player finishes at %s', (time) => {
    const state = startRace();
    state.karts[1]!.finishTime = 80;
    state.karts[0]!.finishTime = time;
    state.racingTicks = Math.round(time / FIXED_DT) - 1;
    const ahead = state.karts[4]!;
    ahead.startedLap = true;
    ahead.lap = 2;
    ahead.lapProgress = 300;
    stepRace(state, []);
    expect(state.phase).toBe('finished');
    expect(isRaceTimedOut(state)).toBe(false);
    expect(getRank(state, ahead.id)).toBe(3);
    expect(getRank(state, 2)).toBeGreaterThan(getRank(state, ahead.id));
    expect(formatResultTime(state, ahead)).toBe('走行中 · 推定順位');
    expect(formatResultTime(state, state.karts[2]!)).toBe('走行中 · 推定順位');
    expect(formatResultTime(state, state.karts[1]!)).toBe('01:20.00');
    const replay: RaceState = JSON.parse(JSON.stringify(state));
    expect(formatResultTime(replay, replay.karts[4]!)).toBe('走行中 · 推定順位');
  });

  it('keeps the race open before anyone finishes and ends immediately on the human finish', () => {
    const state = startRace();
    state.racingTicks = 180 / FIXED_DT;
    stepRace(state, []);
    expect(state.phase).toBe('racing');
    state.karts[0]!.finishTime = state.time;
    stepRace(state, []);
    expect(state.phase).toBe('finished');
  });

  it('keeps a finished CPU driving slowly without changing its recorded laps, time, or rank', () => {
    const state = startRace();
    const cpu = state.karts[1]!;
    place(cpu, 5);
    cpu.speed = 25;
    cpu.lap = DEFAULT_LAPS;
    cpu.finishTime = 1;
    cpu.lapTimes = [0.3, 0.3, 0.4];
    const initial = { x: cpu.x, z: cpu.z };
    for (let tick = 0; tick < 180; tick++) stepRace(state, []);
    expect(Math.hypot(cpu.x - initial.x, cpu.z - initial.z)).toBeGreaterThan(15);
    expect(cpu.speed).toBeGreaterThan(5);
    expect(cpu.speed).toBeLessThan(13);
    expect(cpu.finishTime).toBe(1);
    expect(cpu.lapTimes).toEqual([0.3, 0.3, 0.4]);
    expect(cpu.lap).toBe(DEFAULT_LAPS);
    expect(getRank(state, cpu.id)).toBe(1);
  });

  it('keeps finished CPU karts solid for rear impacts but excludes item hits', () => {
    const state = startRace();
    const player = state.karts[0]!;
    const cpu = state.karts[1]!;
    place(player, 50);
    place(cpu, 51.2);
    player.speed = 20;
    cpu.finishTime = 1;
    stepRace(state, []);
    expect(Math.hypot(cpu.x - player.x, cpu.z - player.z)).toBeGreaterThanOrEqual(KART_RADIUS * 2);
    expect(cpu.speed).toBeGreaterThan(5);
    expect(player.speed).toBeLessThan(15);
    state.traps.push({ kind: 'trap', id: 999, ownerId: 0, x: cpu.x, y: cpu.y, z: cpu.z,
      heading: cpu.heading, life: 20, age: 2 });
    stepRace(state, []);
    expect(cpu.spinTime).toBe(0);
    expect(state.traps).toHaveLength(1);
    expect(cpu.finishTime).toBe(1);
  });

  it('lets all seven CPU racers complete three laps while the human remains on the grid', () => {
    const state = createRace(681);
    for (let i = 0; i < 60 * 420 && state.karts.slice(1).some((kart) => kart.finishTime === null); i++) {
      stepRace(state, state.karts.map((kart) => kart.id === 0 ? NEUTRAL_INPUT : getAIInput(state, kart.id)));
    }
    expect(state.karts.slice(1).map((kart) => kart.lap)).toEqual([3, 3, 3, 3, 3, 3, 3]);
    expect(state.phase).toBe('racing');
  }, 120_000);
});

describe('wall contact velocity', () => {
  it('preserves glancing speed, slows steep impacts and removes the outward velocity once', () => {
    const impact = (angle: number, offset: number): RaceState => {
      const state = startRace();
      const kart = state.karts[0]!;
      place(kart, 25, offset);
      kart.heading += angle;
      kart.speed = 14;
      stepRace(state, [accelerate]);
      return state;
    };
    const limit = track.def.wallHalfWidth - KART_RADIUS;
    const free = impact(0.12, limit - 1);
    const shallow = impact(0.12, limit - 0.01);
    const steep = impact(1.2, limit - 0.01);
    expect(shallow.karts[0]!.speed).toBeGreaterThan(free.karts[0]!.speed * 0.97);
    expect(steep.karts[0]!.speed).toBeLessThan(free.karts[0]!.speed * 0.5);
    expect(steep.events).toContainEqual({ type: 'hit', kartId: 0 });
    for (const state of [shallow, steep]) {
      const kart = state.karts[0]!;
      const sample = sampleTrack(track, kart.trackDistance);
      const normal = Math.sin(kart.heading) * sample.nx + Math.cos(kart.heading) * sample.nz;
      expect(normal).toBeCloseTo(0, 8);
      const speed = kart.speed;
      stepRace(state, [accelerate]);
      expect(kart.speed).toBeGreaterThan(speed * 0.99);
      expect(state.events).not.toContainEqual({ type: 'hit', kartId: 0 });
    }
  });

  it.each([false, true])('slides along the rail under sustained outward steering (drift=%s)', (drift) => {
    const state = startRace();
    const kart = state.karts[0]!;
    place(kart, 25, track.def.wallHalfWidth - KART_RADIUS - 0.01);
    kart.heading += 0.12;
    kart.speed = 14;
    for (let tick = 0; tick < 120; tick++) {
      const heading = kart.heading;
      stepRace(state, [{ ...accelerate, steer: 0.15, drift }]);
      expect(Math.abs(kart.lateralOffset)).toBeLessThanOrEqual(track.def.wallHalfWidth - KART_RADIUS + 0.01);
      expect(Math.cos(kart.heading - heading)).toBeGreaterThan(0.98);
      expect(Math.abs(projectToTrack(track, kart.x, kart.z).offset))
        .toBeLessThanOrEqual(track.def.wallHalfWidth - KART_RADIUS + 1e-6);
    }
    expect(kart.speed).toBeGreaterThan(11);
    expect(kart.trackDistance).toBeGreaterThan(45);
  });
});

describe('kart contact impulses', () => {
  it('pushes a rear-impact target forward and behaves identically when kart IDs swap', () => {
    // NEON is flat (y = 0), so slope gravity cannot enter the momentum sum.
    const neon = getTrack('neon');
    const placeOnNeon = (kart: KartState, distance: number): void => {
      const sample = sampleTrack(neon, distance);
      Object.assign(kart, { x: sample.x, y: sample.y, z: sample.z, heading: Math.atan2(sample.tx, sample.tz),
        trackDistance: sample.distance, lateralOffset: 0 });
    };
    const outcomes = [false, true].map((swapIds) => {
      const state = createRace(42, { trackId: 'neon' });
      for (let i = 0; i < 180; i++) stepRace(state, []);
      const rear = state.karts[swapIds ? 1 : 0]!;
      const front = state.karts[swapIds ? 0 : 1]!;
      placeOnNeon(rear, 50);
      placeOnNeon(front, 51.2);
      front.heading = rear.heading;
      rear.speed = 20;
      front.speed = 5;
      stepRace(state, []);
      expect(rear.speed).toBeLessThan(20);
      expect(front.speed).toBeGreaterThan(5);
      expect(rear.speed + front.speed).toBeCloseTo(25 - 2 * 5.5 * FIXED_DT, 8);
      return { rear: rear.speed, front: front.speed };
    });
    expect(outcomes[0]!.rear).toBeCloseTo(outcomes[1]!.rear, 8);
    expect(outcomes[0]!.front).toBeCloseTo(outcomes[1]!.front, 8);
  });

  it('keeps a full-throttle player accelerating through glancing grid contact', () => {
    for (const seed of [42, 2026]) {
      const state = startRace(seed);
      for (let tick = 0; tick < 75; tick++) {
        stepRace(state, state.karts.map((kart) => kart.id === 0 ? accelerate : getAIInput(state, kart.id)));
      }
      expect(state.karts[0]!.speed).toBeGreaterThan(18);
      expect(state.karts[0]!.spinTime).toBe(0);
    }
  });
});

describe('race options: karts, item boxes and CPU level', () => {
  it('defaults to eight karts, item boxes and normal CPUs with the original grid', () => {
    const state = createRace(3);
    expect(state.cpuLevel).toBe('normal');
    expect(state.karts).toHaveLength(8);
    expect(state.boxes.length).toBeGreaterThan(0);
    expect(JSON.stringify(createRace(3, { karts: 8, itemBoxes: true, cpuLevel: 'normal' }))).toBe(JSON.stringify(state));
  });

  it('karts: 1 makes a single human kart at the front of the grid', () => {
    const state = createRace(3, { karts: 1 });
    expect(state.karts).toHaveLength(1);
    const [kart] = state.karts;
    expect(kart!.id).toBe(0);
    expect(kart!.human).toBe(true);
    expect(kart!.trackDistance).toBe(Math.max(...createRace(3).karts.map(k => k.trackDistance)));
    expect(kart!.trackDistance).toBe(track.length - 8);
    expect(kart!.lateralOffset).toBe(-2);
  });

  it('itemBoxes: false leaves the course without boxes', () => {
    expect(createRace(3, { itemBoxes: false }).boxes).toEqual([]);
  });

  it('keeps cpuLevel through a JSON round trip', () => {
    for (const cpuLevel of CPU_LEVELS) {
      const state = createRace(5, { cpuLevel });
      expect(state.cpuLevel).toBe(cpuLevel);
      expect((JSON.parse(JSON.stringify(state)) as RaceState).cpuLevel).toBe(cpuLevel);
    }
    expect(CPU_LEVELS.every(isCpuLevel)).toBe(true);
    expect([undefined, null, 'Normal', 'expert', 1].some(isCpuLevel)).toBe(false);
  });

  it('rejects karts 0, 9 and non-integers', () => {
    for (const karts of [0, 9, 2.5, NaN]) expect(() => createRace(1, { karts })).toThrow(RangeError);
  });
});

describe('sim fingerprint', () => {
  // M7-00 着手前の値: an eight-CPU race must stay bit-exact while CPU levels and race options land.
  function fnv1a(value: unknown): number {
    let hash = 0x811c9dc5;
    for (const byte of new TextEncoder().encode(JSON.stringify(value))) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
    return hash;
  }

  // libm differs between platforms, so each platform keeps its own column (as in surfaces.test.ts).
  // linux-x64 was copied from CI run 38685104421 (a4dbd77); that run also passed the pre-M7
  // linux MEADOW full-race hashes in surfaces.test.ts, so normal CPUs are unchanged on linux too.
  // M11-00: freeze the pre-M11 roster so new scaffolds cannot alter this regression set.
  const LEGACY_TRACK_IDS = [
    'meadow', 'canyon', 'snowpeak', 'neon', 'harbor', 'forest', 'volcano', 'skyline',
    'dunes', 'garden', 'speedway', 'bayou', 'cavern', 'temple', 'serpentine', 'lunar',
  ] as const;
  it('keeps the legacy roster equal to the first sixteen registered courses', () => {
    expect([...LEGACY_TRACK_IDS]).toEqual(TRACK_IDS.slice(0, 16));
  });
  // Extend the roster without replacing any historical digests.
  const PINNED_TRACK_IDS = [...LEGACY_TRACK_IDS, 'summit', 'chasm', 'velodrome', 'spire', 'aqueduct', 'aurora', 'foundry', 'coral'] as const;
  it('pins all twenty-four registered courses', () => {
    expect([...PINNED_TRACK_IDS]).toEqual(TRACK_IDS);
  });
  type LegacyTrackId = (typeof PINNED_TRACK_IDS)[number];
  // M12-21 (C1 start dash): re-measured on darwin-arm64 with KART_MEASURE=1 src/sim/measure.test.ts
  // (.omc/research/m12-sim-before.json holds the pre-M12 values). Every course changes: CPUs now
  // take a start-dash tier from hash(seed, kartId) and boost at GO.
  // M12-22 (C2) re-measured the same way: neon, skyline, dunes, garden, speedway, temple, chasm, spire change (TrackDef.cpuPace on seven
  // courses, dunes sand pads); the other courses are bit-identical to M12-21.
  // M12-23 (C3 item WEIGHTS + effect durations) re-measured the same way: meadow, canyon, snowpeak, neon, forest, volcano, skyline, dunes, garden, speedway, bayou, cavern, temple, serpentine, lunar, chasm, velodrome, spire change (item draws
  // and so trajectories differ); the others are bit-identical to M12-22.
  const DARWIN_FINGERPRINTS: Partial<Record<LegacyTrackId, number>> = {
    meadow: 3798630211, canyon: 1929341024, snowpeak: 3580747361, neon: 3312172821,
    harbor: 2797421994, forest: 4148545529, volcano: 2379932897, skyline: 85133815,
    dunes: 2673660054, garden: 2971958928, speedway: 270844923, bayou: 1810499046,
    cavern: 4139808966, temple: 563750109, serpentine: 2005625640, lunar: 1577980575,
    summit: 3381224184, chasm: 500866582, velodrome: 1921419394, spire: 1670742459,
    aqueduct: 190753284,
  };
  const FINGERPRINTS: Record<string, Partial<Record<LegacyTrackId, number>>> = {
    'darwin-arm64': DARWIN_FINGERPRINTS,
    // M12 publish: copied from the Deploy run 40267610997 npm test log (6951a1d), all 21 courses.
    'linux-x64': {
      meadow: 2889191276, canyon: 1602573074, snowpeak: 329798897, neon: 3027348555,
      harbor: 1111155962, forest: 1559539714, volcano: 1112957756, skyline: 4254649250,
      dunes: 2673660054, garden: 2892360769, speedway: 1108644384, bayou: 717101873,
      cavern: 632477907, temple: 2134899828, serpentine: 2403048609, lunar: 954815431,
      summit: 3381224184, chasm: 1085675791, velodrome: 2298919371, spire: 888139673,
      aqueduct: 900873585,
      aurora: 2524266968,
      foundry: 3072374300,
      coral: 700354555,
    },
  };
  const platform = `${process.platform}-${process.arch}`;

  it('pins all 24 courses on linux-x64 and the first 21 on darwin-arm64', () => {
    for (const trackId of PINNED_TRACK_IDS) {
      expect(Number.isInteger(FINGERPRINTS['linux-x64'][trackId])).toBe(true);
    }
    for (const trackId of PINNED_TRACK_IDS.slice(0, 21)) {
      expect(Number.isInteger(FINGERPRINTS['darwin-arm64'][trackId])).toBe(true);
    }
  });

  it.each(PINNED_TRACK_IDS)('%s legacy seed 7 stays bit-exact for 1800 ticks', (trackId) => {
    // These pins predate course traits. Keep verifying the original physics without repinning.
    const track = getTrack(trackId);
    const legacy = { ...track, def: { ...track.def, traits: undefined } };
    const lookup = vi.spyOn(tracks, 'getTrack').mockReturnValue(legacy);
    try {
      const state = createRace(7, { trackId, racers: [] });
      for (let i = 0; i < 1800; i++) stepRace(state, state.karts.map((kart) => getAIInput(state, kart.id)));
      const digest = fnv1a(state.karts.map((k) => [k.x, k.z, k.speed, k.trackDistance, k.heading]));
      const pinned = FINGERPRINTS[platform]?.[trackId];
      if (pinned === undefined) console.info(`sim fingerprint (${platform}) ${trackId}: ${digest}`);
      else expect(digest).toBe(pinned);
    } finally {
      lookup.mockRestore();
    }
  });
});

describe('C1 start dash', () => {
  const press = (on: boolean): InputFrame => ({ steer: 0, throttle: on ? 1 : 0, brake: false, drift: false, useItem: false });
  /** Holds throttle for the last `held` countdown ticks (179 - held + 1 .. 179) and through GO. */
  function runCountdown(held: number, karts = 1) {
    const state = createRace(3, { karts, itemBoxes: false });
    const start = state.karts.map(kart => ({ x: kart.x, y: kart.y, z: kart.z }));
    const countdownEvents: RaceState['events'] = [];
    while (state.tick < 179) {
      stepRace(state, state.karts.map(() => press(state.tick + 1 >= 180 - held)));
      expect(state.phase).toBe('countdown');
      countdownEvents.push(...state.events);
      state.karts.forEach((kart, i) => expect({ x: kart.x, y: kart.y, z: kart.z }).toEqual(start[i]));
    }
    stepRace(state, state.karts.map(() => press(true)));
    expect(state.tick).toBe(180);
    expect(state.phase).toBe('racing');
    return { state, countdownEvents, goEvents: state.events };
  }

  it.each([
    [0, 0], [5, 0], [6, 0.5], [11, 0.5], [12, 1.0], [24, 1.0], [36, 1.0], [37, 0.5], [48, 0.5], [49, 0], [60, 0],
  ])('held %i ticks before GO -> %f s boost, karts frozen and no boost event during countdown', (held, boost) => {
    expect(startDashBoost(held)).toBe(boost);
    const { state, countdownEvents, goEvents } = runCountdown(held);
    expect(state.karts[0]!.boostTime).toBe(boost);
    expect(countdownEvents.filter(event => event.type === 'boost')).toHaveLength(0);
    expect(goEvents[0]).toEqual({ type: 'go', kartId: 0 });
    expect(goEvents.filter(event => event.type === 'boost')).toEqual(boost > 0 ? [{ type: 'boost', kartId: 0, value: 2 }] : []);
  });

  it('counts only ticks 120..179: holding from the first countdown tick is a too-early start', () => {
    const state = createRace(3, { karts: 1, itemBoxes: false });
    for (let i = 0; i < 119; i++) stepRace(state, [press(true)]);
    expect(state.karts[0]!.boostTime).toBe(0);
    while (state.tick < 180) stepRace(state, [press(true)]);
    expect(state.karts[0]!.boostTime).toBe(0);
  });

  it('a 1.0 s start dash leads a no-dash start by at least 6 m two seconds after GO', () => {
    const distanceAfterGo = (held: number) => {
      const { state } = runCountdown(held);
      for (let i = 0; i < 120; i++) stepRace(state, [{ ...getAIInput(state, 0), throttle: 1, brake: false, useItem: false }]);
      expect(state.time).toBeCloseTo(2, 10);
      return state.karts[0]!.trackDistance;
    };
    const big = distanceAfterGo(24);
    const none = distanceAfterGo(0);
    expect(big - none).toBeGreaterThanOrEqual(6);
  });

  it('CPU tiers come from hash(seed, kartId) without consuming the shared PRNG', () => {
    const state = createRace(42, { racers: [] });
    const seed = state.seed;
    const first = state.karts.map(kart => aiStartHeldTicks(state, kart.id));
    for (let i = 0; i < 180; i++) {
      stepRace(state, state.karts.map(kart => getAIInput(state, kart.id)));
      expect(state.seed).toBe(seed);
    }
    expect(state.karts.map(kart => aiStartHeldTicks(state, kart.id))).toEqual(first);
    expect(state.karts.map(kart => kart.boostTime)).toEqual(first.map(held => startDashBoost(held)));
  });

  // 20 courses x 3 seeds per level, eight CPUs each: the share of big / small / no dash at GO.
  it.each([
    ['easy', [25, 45, 30]], ['normal', [50, 40, 10]], ['hard', [75, 25, 0]],
  ] as const)('%s CPUs take big / small / none start dashes at %j %% within 8 points', (cpuLevel, expected) => {
    const counts = [0, 0, 0];
    TRACK_IDS.forEach((trackId, course) => {
      for (const base of [1, 42, 98765]) {
        const state = createRace(base + course * 7919, { trackId, racers: [], cpuLevel, itemBoxes: false });
        while (state.phase === 'countdown') stepRace(state, state.karts.map(kart => getAIInput(state, kart.id)));
        for (const kart of state.karts) counts[kart.boostTime === 1 ? 0 : kart.boostTime === 0.5 ? 1 : 2]!++;
      }
    });
    const total = TRACK_IDS.length * 3 * 8;
    counts.forEach((count, tier) => expect(Math.abs(count / total * 100 - expected[tier]!), `tier ${tier}: ${count}/${total}`).toBeLessThanOrEqual(8));
  });
});
