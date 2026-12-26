// M14 独立受け入れテスト(S7)。ロック済み: 実装側(S8)はこのファイルを編集しない。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { bgmPresetForTrack, stepNotePlan } from '../../src/audio/BgmSequencer';
import { CUPS, createGrandPrix, isComplete, nextTrack, recordRace, standings } from '../../src/gp/grandPrix';
import {
  controlGuards, encodeControlMessage, LAYOUT_FINGERPRINT, parseControlMessage,
  PROTOCOL_TRACK_IDS, PROTOCOL_VERSION, ROOM_PREFIX,
} from '../../src/net/protocol';
import type { ControlMessage, RosterPlayer } from '../../src/net/protocol';
import { buildCourse, type Course } from '../../src/render/course/buildCourse';
import { RoadIndex } from '../../src/render/course/roadIndex';
import { coral as coralTheme } from '../../src/render/course/themes/coral';
import { foundry as foundryTheme } from '../../src/render/course/themes/foundry';
import type { SurfaceZone, TrackId } from '../../src/sim';
import { getAIInput } from '../../src/sim/ai';
import {
  barrierHalfWidthAt, corridorAt, validateCoursePlayability, validateTrackDef, widthAt,
} from '../../src/sim/corridor';
import { createRace, FIXED_DT, NEUTRAL_INPUT, stepRace } from '../../src/sim/race';
import { insideZone, jumpAt, spinRateAt } from '../../src/sim/surfaces';
import { rollAt, sampleTrack, slopeAt, surfaceHeightAt } from '../../src/sim/track';
import { COURSE_FINGERPRINT, getTrack, scaffoldIds, TRACK_IDS, TRACKS } from '../../src/sim/tracks';
import {
  BAND_HITS_MAX_EXISTING, elevationRange, measureCpuLaps, WALL_HITS_MAX_EXISTING,
} from '../../src/sim/tracks/shapeMetrics';
import { BASE_ROAD_HALF_WIDTH, BASE_WALL_HALF_WIDTH } from '../../src/sim/tracks/widths';
import type { KartState, RaceState, Track } from '../../src/sim/types';
import { loadBest, loadCupTrophies, saveBest, saveCupTrophy } from '../../src/storage';
import { COURSE_META } from '../../src/ui/courseMeta';

const EXISTING_22 = [
  'meadow', 'canyon', 'snowpeak', 'neon', 'harbor', 'forest', 'volcano', 'skyline', 'dunes', 'garden',
  'speedway', 'bayou', 'cavern', 'temple', 'serpentine', 'lunar', 'summit', 'chasm', 'velodrome', 'spire', 'aqueduct',
  'aurora',
];

const NEW = ['foundry', 'coral'] as const;
type NewId = (typeof NEW)[number];

const dt = FIXED_DT;

const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

function zonesOf(trackId: TrackId, kind: SurfaceZone['kind']): SurfaceZone[] {
  return getTrack(trackId).def.surfaces
    .filter(zone => zone.kind === kind)
    .sort((a, b) => a.from - b.from);
}

function wrap(track: Track, distance: number): number {
  const { length } = track;
  return ((distance % length) + length) % length;
}

/** カーブ内側のオフセット符号は sign(返り値)。 */
function inward(track: Track, d: number): number {
  const a = sampleTrack(track, wrap(track, d - 10));
  const h = sampleTrack(track, wrap(track, d));
  const b = sampleTrack(track, wrap(track, d + 10));
  return ((a.x + b.x) / 2 - h.x) * h.nx + ((a.z + b.z) / 2 - h.z) * h.nz;
}

function place(trackId: TrackId, kart: KartState, distance: number, offset = 0): void {
  const track = getTrack(trackId);
  const point = sampleTrack(track, distance);
  Object.assign(kart, { x: point.x + point.nx * offset, z: point.z + point.nz * offset,
    y: surfaceHeightAt(track, distance, offset), heading: Math.atan2(point.tx, point.tz),
    trackDistance: distance, lateralOffset: offset });
}

function soloRace(trackId: TrackId): { state: RaceState; kart: KartState } {
  const state = createRace(42, { trackId, racers: [], karts: 1, laps: 1,
    cpuLevel: 'easy', itemBoxes: false });
  state.phase = 'racing';
  return { state, kart: state.karts[0]! };
}

function fingerprint(value: unknown): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(JSON.stringify(value))) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash;
}

const IDS = [0, 1, 2, 3, 4, 5, 6, 7];

function finalRace(trackId: TrackId, order: number[] = IDS): RaceState {
  const state = createRace(42, { trackId, laps: 1 });
  state.phase = 'finished';
  for (const kart of state.karts) {
    kart.lap = 1;
    kart.finishTime = 60 + order.indexOf(kart.id);
  }
  return state;
}

const laneCentre = (zone: SurfaceZone) => ((zone.offsetMin ?? 0) + (zone.offsetMax ?? 0)) / 2;

/** ジャンプ直前から全開で離陸 tick まで進める。 */
function launch(trackId: TrackId, zone: SurfaceZone) {
  const { state, kart } = soloRace(trackId);
  place(trackId, kart, zone.from - 0.5, laneCentre(zone));
  kart.speed = 28;
  let fell = false;
  for (let tick = 0; tick < 10 && kart.airTime === 0; tick++) {
    stepRace(state, [{ ...NEUTRAL_INPUT, throttle: 1 }]);
    fell ||= state.events.some(event => event.type === 'fall');
  }
  return { state, kart, fell };
}

const neutral = { steer: 0, throttle: 0, brake: false, drift: false, useItem: false };
const full = { ...neutral, throttle: 1 };

function gridRace(trackId: TrackId): { state: RaceState; kart: KartState } {
  const state = createRace(1, { trackId, karts: 1, itemBoxes: false });
  while (state.phase !== 'racing') stepRace(state, [neutral]);
  return { state, kart: state.karts[0]! };
}

function runMaxSpeed(trackId: TrackId): number {
  const { state, kart } = gridRace(trackId);
  for (let i = 0; i < 240; i++) stepRace(state, [full]);
  return kart.speed;
}

function boostedPeak(trackId: TrackId): number {
  const { state } = gridRace(trackId);
  for (let i = 0; i < 180; i++) stepRace(state, [full]);
  state.karts[0]!.boostTime = 1.5;
  let peak = 0;
  for (let i = 0; i < 45; i++) {
    stepRace(state, [full]);
    peak = Math.max(peak, state.karts[0]!.speed);
  }
  return peak;
}

function driftAfter(trackId: TrackId): number {
  const { state } = gridRace(trackId);
  for (let i = 0; i < 60; i++) stepRace(state, [full]);
  for (let i = 0; i < 20; i++) stepRace(state, [{ steer: 1, throttle: 1, brake: false, drift: true, useItem: false }]);
  return state.karts[0]!.driftTime;
}

function steerDelta(trackId: TrackId, steer: number): number {
  const { state } = gridRace(trackId);
  for (let i = 0; i < 60; i++) stepRace(state, [full]);
  const h0 = state.karts[0]!.heading;
  for (let i = 0; i < 10; i++) stepRace(state, [{ ...full, steer }]);
  return Math.abs(wrapAngle(state.karts[0]!.heading - h0));
}

function stubLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, v); },
  });
  return store;
}

describe('m14: registry', () => {
  it('appends foundry and coral as the 23rd and 24th courses without reordering the existing 22', () => {
    expect(TRACK_IDS).toHaveLength(24);
    expect(TRACK_IDS.slice(0, 22)).toEqual(EXISTING_22);
    expect(TRACK_IDS[22]).toBe('foundry');
    expect(TRACK_IDS[23]).toBe('coral');
    expect(Object.isFrozen(TRACK_IDS)).toBe(true);
  });

  it('defines IRON FOUNDRY and CORAL REEF with layout 1, their own themes and empty extreme physics', () => {
    const names: Record<NewId, string> = { foundry: 'IRON FOUNDRY', coral: 'CORAL REEF' };
    for (const id of NEW) {
      const { def } = getTrack(id);
      expect(def.name, id).toBe(names[id]);
      expect(def.layoutVersion, id).toBe(1);
      expect(def.themeId, id).toBe(id);
      expect(def.physics, id).toStrictEqual({});
    }
  });

  it('is a real layout, not a meadow scaffold', () => {
    expect(scaffoldIds()).toEqual([]);
  });

  it('keeps the existing 22 definitions byte-identical', () => {
    const defs = TRACK_IDS.map(id => TRACKS[id]);
    const first21 = defs.slice(0, 21);
    expect(defs.slice(0, 22)).toHaveLength(22);
    expect(fingerprint(defs.slice(0, 22))).toBe(694804409);
    expect(fingerprint(first21)).toBe(3518264304);
    expect(fingerprint(first21.map(({ traits: _traits, ...def }) => def))).toBe(1018693773);
  });

  it('still rejects unknown course ids', () => {
    expect(() => getTrack('borealis' as never)).toThrow(RangeError);
  });
});

describe.each(NEW)('m14 %s: geometry', id => {
  it('passes definition and playability validation', () => {
    const { def } = getTrack(id);
    expect(() => validateTrackDef(def)).not.toThrow();
    expect(() => validateCoursePlayability(def)).not.toThrow();
  });

  it('keeps base widths at the definition level and 3.6 m of road everywhere', () => {
    const track = getTrack(id);
    expect(track.def.roadHalfWidth).toBe(BASE_ROAD_HALF_WIDTH);
    expect(track.def.wallHalfWidth).toBe(BASE_WALL_HALF_WIDTH);
    expect(track.length).toBeGreaterThan(0);
    for (let d = 0; d < track.length; d += 0.5) {
      const width = widthAt(track, d);
      expect(width.roadHalfWidth, `road at ${d}`).toBeGreaterThanOrEqual(3.6);
      expect(width.wallHalfWidth, `wall at ${d}`).toBeGreaterThanOrEqual(width.roadHalfWidth);
    }
  });

  it('is within its planned length', () => {
    const [min, max] = id === 'foundry' ? [1900, 2500] : [1800, 2400];
    expect(getTrack(id).length).toBeGreaterThanOrEqual(min!);
    expect(getTrack(id).length).toBeLessThanOrEqual(max!);
  });

  it('starts on a flat, straight, zone-free grid', () => {
    const track = getTrack(id);
    const kinds: SurfaceZone['kind'][] = ['ice', 'dirt', 'boost', 'jump', 'pit', 'fall', 'spin'];
    const distances: number[] = [];
    for (let d = 0; d <= 160; d += 1) distances.push(d);
    for (let d = track.length - 40; d < track.length; d += 1) distances.push(d);
    expect(distances.length).toBeGreaterThan(0);
    for (const d of distances) {
      expect(Math.abs(slopeAt(track, d)), `slope at ${d}`).toBeLessThanOrEqual(0.01);
      expect(Math.abs(rollAt(track, d)), `roll at ${d}`).toBeLessThanOrEqual(0.01);
      for (const kind of kinds) expect(insideZone(track, kind, d, 0), `${kind} at ${d}`).toBe(false);
    }
    // ゴール線をまたぐ直線 [length-40, length+160] 内に収まる 10 m 間隔の 3 点で曲率半径を測る。
    for (let d = -40; d + 20 <= 160; d += 1) {
      const a = sampleTrack(track, wrap(track, d)), b = sampleTrack(track, wrap(track, d + 10)),
        c = sampleTrack(track, wrap(track, d + 20));
      const sides = Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) * Math.hypot(a.x - c.x, a.z - c.z);
      const doubleArea = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
      const radius = doubleArea < 1e-9 ? Infinity : sides / (2 * doubleArea);
      expect(radius, `radius from ${d}`).toBeGreaterThanOrEqual(1000);
    }
  });

  it('has no fall or pit zones', () => {
    const { surfaces } = getTrack(id).def;
    expect(surfaces.length).toBeGreaterThan(0);
    expect(surfaces.filter(zone => zone.kind === 'fall' || zone.kind === 'pit')).toEqual([]);
  });

  it('stays within its slope limit', () => {
    const track = getTrack(id);
    const limit = id === 'foundry' ? 0.45 : 0.30;
    expect(track.length).toBeGreaterThan(0);
    for (let d = 0; d < track.length; d += 1) {
      expect(Math.abs(slopeAt(track, d)), `slope at ${d}`).toBeLessThanOrEqual(limit);
    }
  });

  it('carries 24 item boxes in 8 rows of 3 lanes', () => {
    const { def } = getTrack(id);
    expect(def.boxRows).toHaveLength(8);
    expect(def.boxLanes).toHaveLength(3);
  });
});

describe('m14 foundry: press gate, turntable and boost line', () => {
  const gates = () => (getTrack('foundry').def.barriers ?? []).filter(b => b.motion?.kind === 'gate');
  const spins = () => zonesOf('foundry', 'spin');

  it('authors at least one press gate clear of the grid', () => {
    const track = getTrack('foundry');
    expect(gates().length).toBeGreaterThanOrEqual(1);
    for (const gate of gates()) {
      const minWidth = gate.motion!.minWidth!;
      const { period } = gate.motion!;
      expect(minWidth).toBeGreaterThan(0);
      expect(minWidth).toBeLessThan(gate.halfWidth);
      expect(gate.halfWidth - minWidth).toBeGreaterThanOrEqual(1.0);
      expect(period).toBeGreaterThanOrEqual(3);
      expect(period).toBeLessThanOrEqual(10);
      expect(Math.PI * (gate.halfWidth - minWidth) / period).toBeLessThanOrEqual(6);
      expect(gate.from).toBeGreaterThanOrEqual(160);
      expect(gate.to).toBeLessThanOrEqual(track.length - 40);
    }
  });

  it('opens and closes each gate once per period', () => {
    expect(gates().length).toBeGreaterThanOrEqual(1);
    for (const gate of gates()) {
      const { period, minWidth } = gate.motion!;
      const times: number[] = [];
      for (let tick = 0; tick * dt <= period + 1e-9; tick++) times.push(tick * dt);
      times.push(period);
      const widths = times.map(t => barrierHalfWidthAt(gate, t));
      expect(Math.abs(Math.max(...widths) - gate.halfWidth)).toBeLessThanOrEqual(1e-3);
      expect(Math.abs(Math.min(...widths) - minWidth!)).toBeLessThanOrEqual(1e-3);
      for (const t of times) {
        expect(barrierHalfWidthAt(gate, t + period), `t ${t}`).toBeCloseTo(barrierHalfWidthAt(gate, t), 9);
      }
    }
  });

  it('always leaves a passable lane beside the gate', () => {
    const track = getTrack('foundry');
    expect(gates().length).toBeGreaterThanOrEqual(1);
    for (const gate of gates()) {
      const mid = (gate.from + gate.to) / 2;
      const road = widthAt(track, mid).roadHalfWidth;
      // 全閉 = バリアが最も太い状態 (halfWidth)。
      expect(Math.max((gate.center - gate.halfWidth) + road, road - (gate.center + gate.halfWidth)))
        .toBeGreaterThanOrEqual(6.0);
      for (let d = gate.from; d <= gate.to; d += 1) {
        for (let step = 0; step * 0.1 <= gate.motion!.period + 1e-9; step++) {
          const t = step * 0.1;
          const widest = Math.max(0, ...corridorAt(track, d, t).map(span => span.max - span.min));
          expect(widest, `d ${d} t ${t}`).toBeGreaterThanOrEqual(2.55);
        }
      }
    }
  });

  it('authors at least one turntable on a near-straight section', () => {
    const track = getTrack('foundry');
    expect(spins().length).toBeGreaterThanOrEqual(1);
    for (const zone of spins()) {
      const rate = zone.rate!;
      const mid = (zone.from + zone.to) / 2;
      expect(Number.isFinite(rate)).toBe(true);
      expect(Math.abs(rate)).toBeGreaterThan(0);
      expect(Math.abs(rate)).toBeLessThanOrEqual(1.5);
      expect(zone.to - zone.from).toBeGreaterThanOrEqual(8);
      expect(zone.to - zone.from).toBeLessThanOrEqual(30);
      expect(zone.offsetMax! - zone.offsetMin!).toBeCloseTo(zone.to - zone.from, 9);
      expect(zone.from).toBeGreaterThanOrEqual(160);
      expect(spinRateAt(track, mid, laneCentre(zone))).toBe(rate);
      expect(spinRateAt(track, mid, zone.offsetMax! + 1)).toBe(0);
    }
  });

  it('turns a kart resting on the turntable at the authored rate', () => {
    expect(spins().length).toBeGreaterThanOrEqual(1);
    for (const zone of spins()) {
      const rate = zone.rate!;
      const { state, kart } = soloRace('foundry');
      place('foundry', kart, (zone.from + zone.to) / 2, laneCentre(zone));
      kart.speed = 0;
      let previous = kart.heading;
      stepRace(state, [NEUTRAL_INPUT]);
      const first = wrapAngle(kart.heading - previous);
      expect(first).toBeCloseTo(rate * dt, 5);
      let total = first;
      previous = kart.heading;
      for (let tick = 0; tick < 29; tick++) {
        stepRace(state, [NEUTRAL_INPUT]);
        total += wrapAngle(kart.heading - previous);
        previous = kart.heading;
      }
      expect(Math.sign(total)).toBe(Math.sign(rate));
      expect(Math.abs(total)).toBeGreaterThanOrEqual(0.5 * Math.abs(rate) * 30 * dt);
    }
  });

  /** 間隔 40 m 以下で 2 枚以上続く最初の並び。 */
  function boostChain(): SurfaceZone[] {
    let chain: SurfaceZone[] = [];
    for (const panel of zonesOf('foundry', 'boost')) {
      const previous = chain[chain.length - 1];
      if (previous && panel.from - previous.to > 40) {
        if (chain.length >= 2) return chain;
        chain = [];
      }
      chain.push(panel);
    }
    return chain.length >= 2 ? chain : [];
  }

  it('chains at least two full-width boost panels within 40 m gaps', () => {
    const panels = zonesOf('foundry', 'boost');
    expect(panels.length).toBeGreaterThanOrEqual(2);
    for (const panel of panels) {
      expect(panel.offsetMin).toBeUndefined();
      expect(panel.offsetMax).toBeUndefined();
      expect(panel.to - panel.from).toBeGreaterThanOrEqual(8);
      expect(panel.to - panel.from).toBeLessThanOrEqual(20);
    }
    expect(boostChain().length).toBeGreaterThanOrEqual(2);
  });

  it('boosts a kart on every panel of the chain', () => {
    const chain = boostChain();
    expect(chain.length).toBeGreaterThanOrEqual(2);
    const end = chain[chain.length - 1]!.to;
    const { state, kart } = soloRace('foundry');
    place('foundry', kart, chain[0]!.from - 2);
    kart.speed = 25;
    const boosted = chain.map(() => false);
    let maxSpeed = kart.speed;
    for (let tick = 0; tick < 600 && kart.trackDistance <= end; tick++) {
      const before = kart.trackDistance;
      stepRace(state, [getAIInput(state, kart.id)]);
      maxSpeed = Math.max(maxSpeed, kart.speed);
      chain.forEach((panel, i) => {
        if (kart.trackDistance >= panel.from && before <= panel.to && kart.boostTime > 0) boosted[i] = true;
      });
    }
    expect(kart.trackDistance).toBeGreaterThan(end);
    expect(boosted).toEqual(chain.map(() => true));
    expect(maxSpeed).toBeGreaterThan(25);
  });

  it('climbs a steel ramp of at least 12 m', () => {
    const track = getTrack('foundry');
    expect(elevationRange(track).range).toBeGreaterThanOrEqual(12);
    let run = 0;
    let longest = 0;
    for (let d = 0; d < track.length; d += 1) {
      run = Math.abs(slopeAt(track, d)) >= 0.15 ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    expect(longest).toBeGreaterThanOrEqual(30);
  });
});

describe('m14 foundry: course traits', () => {
  it('declares exactly the two planned traits', () => {
    expect(getTrack('foundry').def.traits).toStrictEqual({ boostScale: 1.06, topSpeedScale: 1.04 });
  });

  it('tops out about 4 percent faster than meadow', () => {
    const ratio = runMaxSpeed('foundry') / runMaxSpeed('meadow');
    expect(ratio).toBeGreaterThanOrEqual(1.02);
    expect(ratio).toBeLessThanOrEqual(1.06);
  });

  it('boosts about 6 percent harder than meadow on top of its top speed', () => {
    const peak = boostedPeak('foundry');
    const overMeadow = peak / boostedPeak('meadow');
    expect(overMeadow).toBeGreaterThanOrEqual(1.08);
    expect(overMeadow).toBeLessThanOrEqual(1.12);
    const overCruise = peak / runMaxSpeed('foundry');
    expect(overCruise).toBeGreaterThanOrEqual(1.51);
    expect(overCruise).toBeLessThanOrEqual(1.59);
  });
});

describe('m14 coral: waves, reef split and jumps', () => {
  const splits = () => getTrack('coral').def.splits ?? [];
  const jumps = () => zonesOf('coral', 'jump');

  it('rolls through at least three consecutive wave crests', () => {
    const track = getTrack('coral');
    const y: number[] = [];
    for (let d = 0; d <= Math.floor(track.length); d += 1) y.push(sampleTrack(track, d).y);
    expect(y.length).toBeGreaterThan(0);
    // ヒステリシス 1.5 m: 谷から 1.5 m 以上登った後、1.5 m 以上下った極大を crest とする。
    const crests: number[] = [];
    let rising = false;
    let low = y[0]!;
    let high = y[0]!;
    let highAt = 0;
    y.forEach((height, d) => {
      if (rising) {
        if (height > high) { high = height; highAt = d; }
        else if (high - height >= 1.5) { crests.push(highAt); rising = false; low = height; }
      } else {
        if (height < low) low = height;
        else if (height - low >= 1.5) { rising = true; high = height; highAt = d; }
      }
    });
    expect(crests.length).toBeGreaterThanOrEqual(3);
    expect(crests.some((at, i) => i + 2 < crests.length && crests[i + 2]! - at <= 500)).toBe(true);
    expect(elevationRange(track).range).toBeGreaterThanOrEqual(5);
  });

  it('splits the reef into a risky inside lane and a safe outside lane', () => {
    const track = getTrack('coral');
    expect(splits().length).toBeGreaterThanOrEqual(1);
    for (const split of splits()) {
      expect(split.lanes).toHaveLength(2);
      expect(split.lanes.map(lane => lane.risk).sort((a, b) => a - b)).toEqual([0, 1]);
      for (const lane of split.lanes) expect(lane.offsetMax - lane.offsetMin).toBeGreaterThanOrEqual(6);
      const s = inward(track, (split.from + split.to) / 2);
      expect(Math.abs(s)).toBeGreaterThanOrEqual(0.1);
      for (const lane of split.lanes) {
        const sign = Math.sign((lane.offsetMin + lane.offsetMax) / 2);
        expect(sign).toBe(lane.risk === 1 ? Math.sign(s) : -Math.sign(s));
      }
    }
  });

  it('keeps both lanes open through the split', () => {
    const track = getTrack('coral');
    expect(splits().length).toBeGreaterThanOrEqual(1);
    for (const split of splits()) {
      expect(corridorAt(track, (split.from + split.to) / 2, 0)).toHaveLength(2);
      expect(corridorAt(track, wrap(track, split.from - 35), 0)).toHaveLength(1);
    }
  });

  it('authors one or two jumps clear of the grid and the split', () => {
    const track = getTrack('coral');
    expect(jumps().length).toBeGreaterThanOrEqual(1);
    expect(jumps().length).toBeLessThanOrEqual(2);
    expect(splits().length).toBeGreaterThanOrEqual(1);
    for (const zone of jumps()) {
      const jump = jumpAt(track, (zone.from + zone.to) / 2);
      expect(jump.duration).toBeGreaterThanOrEqual(0.6);
      expect(jump.duration).toBeLessThanOrEqual(1.2);
      expect(jump.height).toBeGreaterThanOrEqual(1.5);
      expect(jump.height).toBeLessThanOrEqual(3.0);
      expect(zone.from).toBeGreaterThanOrEqual(160);
      expect(zone.to).toBeLessThanOrEqual(track.length - 120);
      for (const split of splits()) {
        expect(zone.from < split.to && zone.to > split.from, `jump ${zone.from} split ${split.from}`).toBe(false);
      }
    }
  });

  it('launches each jump for its authored duration', () => {
    const track = getTrack('coral');
    expect(jumps().length).toBeGreaterThanOrEqual(1);
    for (const zone of jumps()) {
      const { duration } = jumpAt(track, (zone.from + zone.to) / 2);
      const { kart } = launch('coral', zone);
      expect(kart.airTime).toBeGreaterThan(0);
      expect(kart.airTime).toBeGreaterThanOrEqual(duration - 2 * dt);
      expect(kart.airTime).toBeLessThanOrEqual(duration + 1e-9);
    }
  });

  it('lands every jump on the road', () => {
    const track = getTrack('coral');
    expect(jumps().length).toBeGreaterThanOrEqual(1);
    for (const zone of jumps()) {
      const { state, kart, fell } = launch('coral', zone);
      expect(fell).toBe(false);
      expect(kart.airTime).toBeGreaterThan(0);
      for (let tick = 0; tick < 150 && kart.airTime > 0; tick++) {
        stepRace(state, [getAIInput(state, kart.id)]);
        expect(state.events.some(event => event.type === 'fall')).toBe(false);
      }
      expect(kart.airTime).toBe(0);
      expect(Math.abs(kart.lateralOffset)).toBeLessThan(widthAt(track, kart.trackDistance).roadHalfWidth);
    }
  });

  it('has no decks', () => {
    expect(getTrack('coral').def.decks ?? []).toHaveLength(0);
  });
});

describe('m14 coral: course traits', () => {
  it('declares exactly the two planned traits', () => {
    expect(getTrack('coral').def.traits).toStrictEqual({ gripScale: 1.06, driftChargeScale: 1.12 });
    expect(getTrack('coral').def.traits).toEqual(getTrack('forest').def.traits);
  });

  it('charges drift about 12 percent faster than meadow', () => {
    const ratio = driftAfter('coral') / driftAfter('meadow');
    expect(ratio).toBeGreaterThanOrEqual(1.09);
    expect(ratio).toBeLessThanOrEqual(1.15);
  });

  it('steers about 6 percent sharper than meadow', () => {
    // 左右の小さい方を使い、バンクによる片側だけの旋回補正を外す。
    const smaller = (trackId: TrackId) => Math.min(steerDelta(trackId, 1), steerDelta(trackId, -1));
    const ratio = smaller('coral') / smaller('meadow');
    expect(ratio).toBeGreaterThanOrEqual(1.03);
    expect(ratio).toBeLessThanOrEqual(1.09);
  });
});

describe.each(NEW)('m14 %s: CPU and determinism', id => {
  it('replays identically from the same seed', () => {
    const a = createRace(42, { trackId: id });
    const b = createRace(42, { trackId: id });
    for (let tick = 1; tick <= 900; tick++) {
      for (const state of [a, b]) stepRace(state, state.karts.map(kart => getAIInput(state, kart.id)));
      if (tick % 100 === 0) expect(JSON.stringify(a), `tick ${tick}`).toBe(JSON.stringify(b));
    }
  });

  it('keeps CPU pace and wall hits within budget', () => {
    const results = measureCpuLaps(id);
    expect(results.map(result => result.cpuLevel)).toEqual(['easy', 'normal', 'hard']);
    for (const result of results) {
      const laps = result.runs.flatMap(run => run.state.karts.flatMap(kart => kart.lapTimes));
      expect(laps, result.cpuLevel).toHaveLength(72);
      expect(result.passed, result.cpuLevel).toBe(true);
      expect(result.falls, result.cpuLevel).toBe(0);
      expect(result.wallHits, result.cpuLevel).toBeLessThanOrEqual(WALL_HITS_MAX_EXISTING);
      expect(result.bandHits, result.cpuLevel).toBeLessThanOrEqual(BAND_HITS_MAX_EXISTING);
      if (result.cpuLevel === 'normal') {
        const meanLap = laps.reduce((sum, time) => sum + time, 0) / laps.length;
        expect(meanLap).toBeGreaterThanOrEqual(50);
        expect(meanLap).toBeLessThanOrEqual(80);
      }
    }
  }, 120_000);
});

describe('m14: grand prix', () => {
  const EXTREME = ['summit', 'chasm', 'velodrome', 'spire'] as const;
  const APEX = ['aqueduct', 'aurora', 'foundry', 'coral'] as const;

  it('arranges six cups of four courses covering all 24 in order', () => {
    expect(CUPS).toEqual([
      { id: 'sunrise', name: 'SUNRISE CUP', tracks: ['meadow', 'canyon', 'snowpeak', 'neon'] },
      { id: 'horizon', name: 'HORIZON CUP', tracks: ['harbor', 'forest', 'volcano', 'skyline'] },
      { id: 'zenith', name: 'ZENITH CUP', tracks: ['dunes', 'garden', 'speedway', 'bayou'] },
      { id: 'eclipse', name: 'ECLIPSE CUP', tracks: ['cavern', 'temple', 'serpentine', 'lunar'] },
      { id: 'extreme', name: 'EXTREME CUP', tracks: [...EXTREME] },
      { id: 'apex', name: 'APEX CUP', tracks: [...APEX] },
    ]);
    expect(CUPS).toHaveLength(6);
    CUPS.forEach((cup, i) => {
      expect(cup.tracks, cup.id).toHaveLength(4);
      expect(cup.tracks[0], cup.id).toBe(TRACK_IDS[4 * i]);
    });
    expect(CUPS.flatMap(cup => cup.tracks)).toEqual(TRACK_IDS);
  });

  it('completes EXTREME CUP after four races', () => {
    let gp = createGrandPrix('extreme', 1, 'normal');
    for (const trackId of EXTREME.slice(0, 3)) gp = recordRace(gp, finalRace(trackId));
    expect(isComplete(gp)).toBe(false);
    expect(nextTrack(gp)).toBe('spire');
    gp = recordRace(gp, finalRace('spire'));
    expect(isComplete(gp)).toBe(true);
    expect(gp.raceIndex).toBe(4);
    expect(standings(gp).reduce((sum, row) => sum + row.points, 0)).toBe(156);
  });

  it('rejects a fifth EXTREME result and an aqueduct race in EXTREME CUP', () => {
    let gp = createGrandPrix('extreme', 1, 'normal');
    for (const trackId of EXTREME) gp = recordRace(gp, finalRace(trackId));
    expect(() => recordRace(gp, finalRace('spire'))).toThrow();
    const fresh = createGrandPrix('extreme', 1, 'normal');
    const aqueduct = finalRace('aqueduct');
    expect(() => recordRace(fresh, aqueduct)).toThrow();
  });

  it('runs APEX CUP from aqueduct to coral', () => {
    let gp = createGrandPrix('apex', 1, 'normal');
    for (const trackId of APEX) {
      expect(isComplete(gp)).toBe(false);
      expect(nextTrack(gp)).toBe(trackId);
      gp = recordRace(gp, finalRace(trackId));
    }
    expect(isComplete(gp)).toBe(true);
    expect(gp.results[3]!.trackId).toBe('coral');
    expect(standings(gp).reduce((sum, row) => sum + row.points, 0)).toBe(156);
    expect(nextTrack(gp)).toBeNull();
  });

  it('rejects unknown cups', () => {
    expect(() => createGrandPrix('nova' as never, 1, 'normal')).toThrow(RangeError);
  });
});

describe('m14: net protocol', () => {
  const players: RosterPlayer[] = Array.from({ length: 8 }, (_, slot) => ({
    slot, name: `RACER${slot}`, color: 0xff0000 + slot,
    kind: slot === 0 ? 'host' : slot === 1 ? 'guest' : 'cpu', connected: slot < 2,
  }));

  it('bumps the protocol to 23 and renames rooms', () => {
    expect(PROTOCOL_VERSION).toBe(23);
    expect(ROOM_PREFIX).toBe('pcircuit-v23-');
  });

  it('mirrors the sim course list with foundry and coral last', () => {
    expect(PROTOCOL_TRACK_IDS).toEqual(TRACK_IDS);
    expect(PROTOCOL_TRACK_IDS).toHaveLength(24);
    expect(PROTOCOL_TRACK_IDS.slice(22)).toEqual(['foundry', 'coral']);
  });

  it('keeps the snapshot layout fingerprint', () => {
    expect(LAYOUT_FINGERPRINT).toBe('7e324022');
  });

  it('re-fingerprints the registry for 24 courses', () => {
    const definitions = TRACK_IDS.map(id => TRACKS[id]);
    expect(definitions).toHaveLength(24);
    expect(COURSE_FINGERPRINT).toBe(fingerprint(definitions));
    expect(COURSE_FINGERPRINT).not.toBe(694804409);
  });

  it('accepts foundry and coral and rejects unknown ids in control messages', () => {
    for (const trackId of NEW) {
      const fixtures: ControlMessage[] = [
        { type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId },
        { type: 'welcome', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId, slot: 1, roster: players, hostTime: 100 },
        { type: 'race_start', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId, raceId: 1, seed: 0xffffffff, roster: players, startAtHostTime: 1500 },
      ];
      for (const message of fixtures) {
        expect(controlGuards[message.type](message), `${trackId} ${message.type}`).toBe(true);
        expect(parseControlMessage(encodeControlMessage(message))).toEqual(message);
        expect(controlGuards[message.type]({ ...message, trackId: 'borealis' }), message.type).toBe(false);
      }
    }
  });
});

describe('m14: storage', () => {
  const V4 = 'pocket-circuit.best.v4';
  const TROPHY = 'pocket-circuit.gp-trophy.v1';
  let store: Map<string, string>;

  beforeEach(() => { store = stubLocalStorage(); });
  afterEach(() => vi.unstubAllGlobals());

  const saveExistingThenNew = () => {
    EXISTING_22.forEach((id, index) => saveBest(id, 40 + index));
    saveBest('foundry', 98);
    saveBest('coral', 99);
  };

  it('saves and loads foundry and coral bests per layout and lap count', () => {
    for (const id of NEW) {
      saveBest(id, 61.5);
      expect(loadBest(id), id).toBe(61.5);
      expect(loadBest(id, 1, 1), id).toBeNull();
      expect(loadBest(id, 2, 3), id).toBeNull();
    }
  });

  it('keeps every existing course record when the new courses are added', () => {
    saveExistingThenNew();
    expect(EXISTING_22).toHaveLength(22);
    EXISTING_22.forEach((id, index) => expect(loadBest(id), id).toBe(40 + index));
    expect(loadBest('foundry')).toBe(98);
    expect(loadBest('coral')).toBe(99);
    expect(Object.keys(JSON.parse(store.get(V4)!))).toEqual(TRACK_IDS);
  });

  it('adds no new storage key for bests', () => {
    saveExistingThenNew();
    expect([...store.keys()]).toEqual([V4]);
  });

  it('round-trips variant bests for the new courses', () => {
    const variant = { speedClass: '200cc', mirrored: true } as const;
    for (const id of NEW) {
      saveBest(id, 55, 1, 3, variant);
      expect(loadBest(id, 1, 3, variant), id).toBe(55);
      expect(loadBest(id, 1, 3), id).toBeNull();
    }
  });

  it('still drops unknown course ids', () => {
    saveBest('borealis', 50);
    expect(store.has(V4)).toBe(false);
    expect(loadBest('borealis')).toBeNull();
    store.set(V4, JSON.stringify({
      borealis: { '3': { time: 5, layout: 1 } }, meadow: { '3': { time: 40, layout: 1 } },
    }));
    expect(loadBest('borealis')).toBeNull();
    expect(loadBest('meadow')).toBe(40);
  });

  it('stores an APEX CUP trophy under the existing trophy key', () => {
    saveCupTrophy('apex', 'normal', 1);
    expect(loadCupTrophies()).toEqual({ apex: { normal: 1 } });
    expect([...store.keys()]).toEqual([TROPHY]);
  });

  it('keeps trophies of the five existing cups readable', () => {
    const existing = {
      sunrise: { easy: 3 }, horizon: { normal: 2 }, zenith: { hard: 1 }, eclipse: { normal: 3 }, extreme: { normal: 2 },
    };
    store.set(TROPHY, JSON.stringify(existing));
    expect(loadCupTrophies()).toEqual(existing);
    saveCupTrophy('apex', 'hard', 2);
    expect(loadCupTrophies()).toEqual({ ...existing, apex: { hard: 2 } });
  });

  it('ignores trophies for unknown cups', () => {
    saveCupTrophy('nova' as never, 'normal', 1);
    expect(store.has(TROPHY)).toBe(false);
  });
});

describe('m14: render themes', () => {
  beforeAll(() => {
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => ({
        fillRect() {}, fillText() {},
      }) }),
    });
  });
  afterAll(() => vi.unstubAllGlobals());

  const courses: Course[] = [];
  function build(...args: Parameters<typeof buildCourse>): Course {
    const course = buildCourse(...args);
    courses.push(course);
    return course;
  }
  afterEach(() => { courses.splice(0).forEach(course => course.dispose()); });

  const themes = { foundry: foundryTheme, coral: coralTheme };

  function meshCount(group: THREE.Group): number {
    let count = 0;
    group.traverse(object => { if (object instanceof THREE.Mesh) count++; });
    return count;
  }

  function instancedMeshes(group: THREE.Group, matches: (name: string) => boolean): THREE.InstancedMesh[] {
    const found: THREE.InstancedMesh[] = [];
    group.traverse(object => {
      if (object instanceof THREE.InstancedMesh && matches(object.name)) found.push(object);
    });
    return found;
  }

  function hslOf(hex: number): { h: number; s: number } {
    const hsl = { h: 0, s: 0, l: 0 };
    new THREE.Color(hex).getHSL(hsl, THREE.SRGBColorSpace);
    return { h: hsl.h * 360, s: hsl.s };
  }

  function instanceTotal(id: NewId, prefix: string): number {
    const { group } = build(getTrack(id), themes[id]);
    return instancedMeshes(group, name => name.startsWith(prefix)).reduce((sum, mesh) => sum + mesh.count, 0);
  }

  it('gives foundry a dusk sky with warm embers', () => {
    expect(foundryTheme.sky?.preset).toBe('dusk');
    expect(foundryTheme.atmosphere?.kind).toBe('embers');
    expect(foundryTheme.atmosphere?.count).toBeGreaterThanOrEqual(80);
    expect(foundryTheme.atmosphere?.count).toBeLessThanOrEqual(240);
    expect(typeof foundryTheme.atmosphere?.color).toBe('number');
    const { h, s } = hslOf(foundryTheme.atmosphere!.color as number);
    expect(h <= 50 || h >= 345, `hue ${h}`).toBe(true);
    expect(s).toBeGreaterThanOrEqual(0.5);
    expect(typeof foundryTheme.colors.dust).toBe('number');
    expect(typeof foundryTheme.colors.surfaces?.boost).toBe('number');
  });

  it('gives coral a day sky with spray over turquoise water', () => {
    expect(coralTheme.sky?.preset).toBe('day');
    expect(coralTheme.atmosphere?.kind).toBe('spray');
    expect(coralTheme.atmosphere?.count).toBeGreaterThanOrEqual(80);
    expect(coralTheme.atmosphere?.count).toBeLessThanOrEqual(240);
    const ground = hslOf(coralTheme.colors.ground as number);
    expect(ground.h).toBeGreaterThanOrEqual(140);
    expect(ground.h).toBeLessThanOrEqual(200);
    expect(ground.s).toBeGreaterThanOrEqual(0.25);
    expect(typeof coralTheme.fog?.color).toBe('number');
    const fog = hslOf(coralTheme.fog!.color as number);
    expect(fog.h).toBeGreaterThanOrEqual(140);
    expect(fog.h).toBeLessThanOrEqual(200);
    expect(typeof coralTheme.colors.dust).toBe('number');
    expect(typeof coralTheme.colors.surfaces?.boost).toBe('number');
    expect(typeof coralTheme.colors.surfaces?.jump).toBe('number');
  });

  it('places at least eight gears and eight furnaces around foundry', () => {
    expect(instanceTotal('foundry', 'foundry:gears')).toBeGreaterThanOrEqual(8);
    expect(instanceTotal('foundry', 'foundry:furnaces')).toBeGreaterThanOrEqual(8);
  });

  it('places at least eight reefs and eight arches around coral', () => {
    expect(instanceTotal('coral', 'coral:reefs')).toBeGreaterThanOrEqual(8);
    expect(instanceTotal('coral', 'coral:arches')).toBeGreaterThanOrEqual(8);
  });

  it.each(NEW)('keeps every %s prop off the road', id => {
    const track = getTrack(id);
    const { group } = build(track, themes[id]);
    group.updateMatrixWorld(true);
    const props = instancedMeshes(group, name => name.startsWith(`${id}:`));
    expect(props.length).toBeGreaterThan(0);
    const road = new RoadIndex(track);
    const matrix = new THREE.Matrix4(), position = new THREE.Vector3();
    for (const mesh of props) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix.premultiply(mesh.matrixWorld));
        expect(road.heightAt(position.x, position.z, false, 0.5), `${mesh.name}[${i}]`).toBeUndefined();
        expect(road.heightAt(position.x, position.z, true, 0.5), `${mesh.name}[${i}]`).toBeUndefined();
      }
    }
  });

  it.each(NEW)('keeps %s within the mesh and triangle budget', id => {
    const track = getTrack(id);
    const { group } = build(track, themes[id]);
    expect(meshCount(group)).toBeGreaterThan(0);
    expect(meshCount(group)).toBeLessThanOrEqual(48);
    let triangles = 0;
    group.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = object.geometry as THREE.BufferGeometry;
      const instances = object instanceof THREE.InstancedMesh ? object.count : 1;
      triangles += instances * (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
    });
    expect(triangles).toBeLessThanOrEqual(60 * track.length + 30_000);
    const markers = group.getObjectByName('corner:markers') as THREE.InstancedMesh;
    expect(markers.count).toBeGreaterThan(0);
  });

  it.each(NEW)('does not mutate the %s track', id => {
    const track = getTrack(id);
    const before = structuredClone(track);
    build(track, themes[id]);
    expect(track).toEqual(before);
  });
});

describe('m14: audio and UI', () => {
  it('plays the extreme preset on foundry and the bright preset on coral', () => {
    expect(bgmPresetForTrack('foundry')).toBe(bgmPresetForTrack('summit'));
    expect(bgmPresetForTrack('coral')).toBe(bgmPresetForTrack('meadow'));
    expect(bgmPresetForTrack('foundry')).not.toBe(bgmPresetForTrack('coral'));
  });

  it('plans the same notes as each preset peer', () => {
    for (let step = 0; step < 64; step++) {
      for (const finalLap of [false, true]) {
        expect(stepNotePlan('foundry', step, finalLap), `foundry ${step} ${finalLap}`)
          .toEqual(stepNotePlan('summit', step, finalLap));
        expect(stepNotePlan('coral', step, finalLap), `coral ${step} ${finalLap}`)
          .toEqual(stepNotePlan('meadow', step, finalLap));
      }
    }
  });

  it.each(NEW)('describes %s with two Japanese tags and a one-line summary', id => {
    const { tags, summary } = COURSE_META[id];
    expect(tags).toHaveLength(2);
    for (const tag of tags) {
      expect(tag).toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u);
    }
    expect(summary).not.toMatch(/[\r\n]/);
    expect(summary.endsWith('。')).toBe(true);
    expect([...summary].length).toBeGreaterThanOrEqual(10);
    expect([...summary].length).toBeLessThanOrEqual(40);
  });

  it('covers exactly the 24 registered courses', () => {
    expect(TRACK_IDS).toHaveLength(24);
    expect(Object.keys(COURSE_META).sort()).toEqual([...TRACK_IDS].sort());
  });
});
