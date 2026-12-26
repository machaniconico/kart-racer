// AURORA BRIDGE 独立受け入れテスト(S7)。仕様: aurora_spec.md §9。
// ロック済み: 実装側(S8)はこのファイルを編集しない。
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
import { aurora as auroraTheme } from '../../src/render/course/themes/aurora';
import type { SurfaceZone, TrackId } from '../../src/sim';
import { getAIInput } from '../../src/sim/ai';
import { validateCoursePlayability, validateTrackDef, widthAt } from '../../src/sim/corridor';
import { createRace, FIXED_DT, NEUTRAL_INPUT, stepRace } from '../../src/sim/race';
import { insideZone, jumpAt } from '../../src/sim/surfaces';
import { rollAt, sampleTrack, slopeAt, surfaceHeightAt } from '../../src/sim/track';
import { COURSE_FINGERPRINT, getTrack, scaffoldIds, TRACK_IDS, TRACKS } from '../../src/sim/tracks';
import { BAND_HITS_MAX_EXISTING, measureCpuLaps, WALL_HITS_MAX_EXISTING } from '../../src/sim/tracks/shapeMetrics';
import { BASE_ROAD_HALF_WIDTH, BASE_WALL_HALF_WIDTH } from '../../src/sim/tracks/widths';
import type { KartState, RaceState } from '../../src/sim/types';
import { loadBest, saveBest } from '../../src/storage';
import { COURSE_META } from '../../src/ui/courseMeta';

const EXISTING_IDS = [
  'meadow', 'canyon', 'snowpeak', 'neon', 'harbor', 'forest', 'volcano', 'skyline', 'dunes', 'garden',
  'speedway', 'bayou', 'cavern', 'temple', 'serpentine', 'lunar', 'summit', 'chasm', 'velodrome', 'spire', 'aqueduct',
];

const auroraTrack = () => getTrack('aurora');

const zones = (kind: SurfaceZone['kind']): SurfaceZone[] => auroraTrack().def.surfaces
  .filter(zone => zone.kind === kind)
  .sort((a, b) => a.from - b.from);

interface Span { from: number; to: number; zones: SurfaceZone[] }

/** fall ゾーンを (from, to) で束ねる。 */
function fallSpans(): Span[] {
  const spans = new Map<string, Span>();
  for (const zone of zones('fall')) {
    const key = `${zone.from}:${zone.to}`;
    const span = spans.get(key) ?? { from: zone.from, to: zone.to, zones: [] };
    span.zones.push(zone);
    spans.set(key, span);
  }
  return [...spans.values()];
}

function shoulderMid(distance: number, side: number): number {
  const width = widthAt(auroraTrack(), distance);
  return side * (width.roadHalfWidth + width.wallHalfWidth) / 2;
}

function wrap(distance: number): number {
  const { length } = auroraTrack();
  return ((distance % length) + length) % length;
}

function place(kart: KartState, distance: number, offset = 0): void {
  const track = auroraTrack();
  const point = sampleTrack(track, distance);
  Object.assign(kart, { x: point.x + point.nx * offset, z: point.z + point.nz * offset,
    y: surfaceHeightAt(track, distance, offset), heading: Math.atan2(point.tx, point.tz),
    trackDistance: distance, lateralOffset: offset });
}

function soloRace(): { state: RaceState; kart: KartState } {
  const state = createRace(42, { trackId: 'aurora', racers: [], karts: 1, laps: 1,
    cpuLevel: 'easy', itemBoxes: false });
  state.phase = 'racing';
  return { state, kart: state.karts[0]! };
}

function nextCheckpointAfter(distance: number): number {
  const index = auroraTrack().checkpointDistances.findIndex(checkpoint => checkpoint > distance);
  return index < 0 ? 0 : index;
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

describe('aurora: registry', () => {
  it('appends aurora as the 22nd course without reordering the existing 21', () => {
    expect(TRACK_IDS).toHaveLength(24);
    expect(TRACK_IDS.slice(0, 21)).toEqual(EXISTING_IDS);
    expect(TRACK_IDS[21]).toBe('aurora');
  });

  it('defines AURORA BRIDGE with layout 1, the aurora theme and extreme physics', () => {
    const { def } = auroraTrack();
    expect(def.name).toBe('AURORA BRIDGE');
    expect(def.layoutVersion).toBe(1);
    expect(def.themeId).toBe('aurora');
    expect(def.physics).toBeDefined();
  });

  it('is a real layout, not a meadow scaffold', () => {
    expect(scaffoldIds()).toEqual([]);
  });

  it('keeps the existing 21 definitions byte-identical', () => {
    const definitions = TRACK_IDS.map(id => TRACKS[id]).slice(0, 21);
    const legacy = definitions.map(({ traits: _traits, ...def }) => def);
    expect(definitions).toHaveLength(21);
    expect(fingerprint(definitions)).toBe(3518264304);
    expect(fingerprint(legacy)).toBe(1018693773);
    expect(fingerprint(legacy.slice(0, 20))).toBe(1025770887);
  });

  it('still rejects unknown course ids', () => {
    expect(() => getTrack('borealis' as never)).toThrow(RangeError);
  });
});

describe('aurora: geometry', () => {
  it('passes definition and playability validation', () => {
    const { def } = auroraTrack();
    expect(() => validateTrackDef(def)).not.toThrow();
    expect(() => validateCoursePlayability(def)).not.toThrow();
  });

  it('keeps base widths at the definition level and 3.6 m of road everywhere', () => {
    const track = auroraTrack();
    expect(BASE_ROAD_HALF_WIDTH).toBeCloseTo(9.36, 9);
    expect(BASE_WALL_HALF_WIDTH).toBeCloseTo(13.65, 9);
    expect(track.def.roadHalfWidth).toBe(BASE_ROAD_HALF_WIDTH);
    expect(track.def.wallHalfWidth).toBe(BASE_WALL_HALF_WIDTH);
    for (let d = 0; d < track.length; d += 0.5) {
      const width = widthAt(track, d);
      expect(width.roadHalfWidth, `road at ${d}`).toBeGreaterThanOrEqual(3.6);
      expect(width.wallHalfWidth, `wall at ${d}`).toBeGreaterThanOrEqual(width.roadHalfWidth);
    }
  });

  it('is 1800 to 2300 m long', () => {
    expect(auroraTrack().length).toBeGreaterThanOrEqual(1800);
    expect(auroraTrack().length).toBeLessThanOrEqual(2300);
  });

  it('starts on a flat, straight, zone-free grid', () => {
    const track = auroraTrack();
    const kinds: SurfaceZone['kind'][] = ['ice', 'dirt', 'boost', 'jump', 'pit', 'fall', 'spin'];
    const distances: number[] = [];
    for (let d = 0; d <= 160; d += 1) distances.push(d);
    for (let d = track.length - 40; d < track.length; d += 1) distances.push(d);
    for (const d of distances) {
      expect(Math.abs(slopeAt(track, d)), `slope at ${d}`).toBeLessThanOrEqual(0.02);
      expect(Math.abs(rollAt(track, d)), `roll at ${d}`).toBeLessThanOrEqual(0.05);
      for (const kind of kinds) expect(insideZone(track, kind, d, 0), `${kind} at ${d}`).toBe(false);
    }
    // ゴール線をまたぐ直線 [length-40, length+160] 内に収まる 10 m 間隔の 3 点で曲率半径を測る。
    for (let d = -40; d + 20 <= 160; d += 1) {
      const a = sampleTrack(track, wrap(d)), b = sampleTrack(track, wrap(d + 10)), c = sampleTrack(track, wrap(d + 20));
      const sides = Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) * Math.hypot(a.x - c.x, a.z - c.z);
      const doubleArea = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x));
      const radius = doubleArea < 1e-9 ? Infinity : sides / (2 * doubleArea);
      expect(radius, `radius from ${d}`).toBeGreaterThanOrEqual(1000);
    }
  });

  it('banks a steep S-curve in both directions above the non-extreme limit', () => {
    const track = auroraTrack();
    const segments: { sign: number; from: number; to: number }[] = [];
    for (let d = 0; d < track.length; d += 1) {
      const roll = rollAt(track, d);
      expect(Math.abs(roll), `roll at ${d}`).toBeLessThanOrEqual(0.9);
      if (Math.abs(roll) < 0.4) continue;
      const last = segments[segments.length - 1];
      if (last && last.sign === Math.sign(roll) && d - last.to === 1) last.to = d;
      else segments.push({ sign: Math.sign(roll), from: d, to: d });
    }
    for (const sign of [-1, 1]) {
      expect(segments.some(s => s.sign === sign && s.to - s.from >= 20), `sign ${sign}`).toBe(true);
    }
    expect(segments.reduce((sum, s) => sum + s.to - s.from, 0)).toBeGreaterThanOrEqual(60);
    const sCurves = segments.filter((segment, i) => {
      const next = segments[(i + 1) % segments.length]!;
      const gap = wrap(next.from - segment.to);
      return next.sign !== segment.sign && gap >= 40 && gap <= 150;
    });
    expect(sCurves.length).toBeGreaterThanOrEqual(1);
  });

  it('leans every steep bank into its corner', () => {
    const track = auroraTrack();
    let checked = 0;
    for (let d = 0; d < track.length; d += 2) {
      const roll = rollAt(track, d);
      if (Math.abs(roll) < 0.4) continue;
      const before = sampleTrack(track, wrap(d - 5)), here = sampleTrack(track, d), after = sampleTrack(track, wrap(d + 5));
      const s = ((before.x + after.x) / 2 - here.x) * here.nx + ((before.z + after.z) / 2 - here.z) * here.nz;
      expect(Math.abs(s), `chord at ${d}`).toBeGreaterThanOrEqual(0.05);
      expect(Math.sign(roll), `lean at ${d}`).toBe(-Math.sign(s));
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('aurora: open edges', () => {
  it('opens both shoulders as paired one-sided bands', () => {
    const track = auroraTrack();
    const spans = fallSpans();
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      expect(span.zones).toHaveLength(2);
      const sides = span.zones.map(zone => {
        expect(zone.offsetMin).toBeDefined();
        expect(zone.offsetMax).toBeDefined();
        expect(Math.sign(zone.offsetMin!)).not.toBe(0);
        expect(Math.sign(zone.offsetMin!)).toBe(Math.sign(zone.offsetMax!));
        return Math.sign(zone.offsetMin!);
      });
      expect(sides.sort((a, b) => a - b)).toEqual([-1, 1]);
      expect(span.from).toBeGreaterThanOrEqual(160);
      expect(span.to).toBeLessThanOrEqual(track.length - 60);
    }
    const total = spans.reduce((sum, span) => sum + span.to - span.from, 0);
    expect(total).toBeGreaterThanOrEqual(120);
    expect(total).toBeLessThanOrEqual(400);
  });

  it('keeps the road safe and the shoulder open along each span', () => {
    const track = auroraTrack();
    const spans = fallSpans();
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      for (let d = span.from + 1; d <= span.to - 1; d += 5) {
        expect(insideZone(track, 'fall', d, 0), `centre at ${d}`).toBe(false);
        const { roadHalfWidth } = widthAt(track, d);
        for (const side of [-1, 1]) {
          expect(insideZone(track, 'fall', d, shoulderMid(d, side)), `shoulder ${side} at ${d}`).toBe(true);
          expect(insideZone(track, 'fall', d, side * (roadHalfWidth - 1)), `road edge ${side} at ${d}`).toBe(false);
        }
        expect(sampleTrack(track, d).y, `height at ${d}`).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it('respawns to a safe centreline point before the span in the same checkpoint interval', () => {
    const track = auroraTrack();
    const spans = fallSpans();
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      expect(new Set(span.zones.map(zone => zone.respawnAt)).size).toBe(1);
      for (const fall of span.zones) {
        expect(fall.respawnAt).toBeDefined();
        const r = fall.respawnAt!;
        expect(fall.from - r).toBeGreaterThanOrEqual(15);
        expect(fall.from - r).toBeLessThanOrEqual(120);
        for (const kind of ['fall', 'ice', 'boost', 'jump'] as const) {
          expect(insideZone(track, kind, r, 0), `${kind} at respawn ${r}`).toBe(false);
        }
        expect(Math.abs(rollAt(track, r))).toBeLessThanOrEqual(0.2);
        expect(Math.abs(slopeAt(track, r))).toBeLessThanOrEqual(0.2);
        expect(widthAt(track, r).roadHalfWidth).toBeGreaterThanOrEqual(5);
        expect(track.checkpointDistances.some(c => r < c && c <= fall.to)).toBe(false);
      }
    }
  });

  it.each([-1, 1])('recovers a fall on side %i and completes the lap without falling again', side => {
    const span = fallSpans()[0]!;
    const zone = span.zones.find(fall => Math.sign(fall.offsetMin!) === side)!;
    expect(zone).toBeDefined();
    const r = zone.respawnAt!;
    for (const distance of [span.from + 1, (span.from + span.to) / 2, span.to - 1]) {
      const { state, kart } = soloRace();
      const checkpoint = nextCheckpointAfter(distance);
      place(kart, distance, shoulderMid(distance, side));
      Object.assign(kart, { startedLap: true, lapProgress: distance, nextCheckpoint: checkpoint });
      stepRace(state, [NEUTRAL_INPUT]);
      expect(state.events).toEqual([{ type: 'fall', kartId: kart.id }]);
      expect(kart.trackDistance).toBe(r);
      expect(kart.lapProgress).toBeCloseTo(r, 8);
      expect(kart.speed).toBe(0);
      expect(kart.spinTime).toBeGreaterThan(0);
      expect(kart.lapValid).toBe(true);
      expect(kart.nextCheckpoint).toBe(checkpoint);
      expect(kart.lap).toBe(0);
      let falls = 0;
      for (let tick = 0; tick < 60 * 90 && kart.finishTime === null; tick++) {
        stepRace(state, [getAIInput(state, kart.id)]);
        falls += state.events.filter(event => event.type === 'fall').length;
      }
      expect(falls).toBe(0);
      expect(kart.lap).toBe(1);
      expect(kart.finishTime).not.toBeNull();
    }
  });

  it('separates steep banks, ice and boost panels from the open spans', () => {
    const track = auroraTrack();
    const spans = fallSpans();
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      for (let d = span.from; d <= span.to; d += 1) {
        expect(Math.abs(rollAt(track, d)), `roll at ${d}`).toBeLessThan(0.4);
      }
      expect(Math.abs(rollAt(track, span.to))).toBeLessThan(0.4);
      for (const zone of [...zones('ice'), ...zones('boost')]) {
        expect(zone.from < span.to && zone.to > span.from, `${zone.kind} ${zone.from}-${zone.to}`).toBe(false);
      }
    }
  });
});

describe('aurora: jumps, boost panels and ice', () => {
  const laneCentre = (zone: SurfaceZone) => ((zone.offsetMin ?? 0) + (zone.offsetMax ?? 0)) / 2;

  /** ジャンプ直前から全開で離陸 tick まで進める。 */
  function launch(zone: SurfaceZone) {
    const { state, kart } = soloRace();
    place(kart, zone.from - 0.5, laneCentre(zone));
    kart.speed = 28;
    let fell = false;
    for (let tick = 0; tick < 10 && kart.airTime === 0; tick++) {
      stepRace(state, [{ ...NEUTRAL_INPUT, throttle: 1 }]);
      fell ||= state.events.some(event => event.type === 'fall');
    }
    return { state, kart, fell };
  }

  it('authors one to three low-gravity jumps clear of the grid', () => {
    const track = auroraTrack();
    const jumps = zones('jump');
    expect(jumps.length).toBeGreaterThanOrEqual(1);
    expect(jumps.length).toBeLessThanOrEqual(3);
    for (const zone of jumps) {
      const jump = jumpAt(track, (zone.from + zone.to) / 2)!;
      expect(jump).toBeTruthy();
      expect(jump.duration).toBeGreaterThanOrEqual(0.8);
      expect(jump.duration).toBeLessThanOrEqual(1.2);
      expect(jump.height).toBeGreaterThanOrEqual(2);
      expect(zone.from).toBeGreaterThanOrEqual(160);
      expect(zone.to).toBeLessThanOrEqual(track.length - 120);
    }
  });

  it('launches each jump for 1.25 times its authored duration', () => {
    const jumps = zones('jump');
    expect(jumps.length).toBeGreaterThan(0);
    for (const zone of jumps) {
      const expected = zone.duration! * 1.25;
      const { kart } = launch(zone);
      expect(kart.airTime).toBeGreaterThan(0);
      expect(kart.airTime).toBeGreaterThanOrEqual(expected - 2 * FIXED_DT);
      expect(kart.airTime).toBeLessThanOrEqual(expected + 1e-9);
    }
  });

  it('lands every jump on the road without a fall', () => {
    const track = auroraTrack();
    const jumps = zones('jump');
    expect(jumps.length).toBeGreaterThan(0);
    for (const zone of jumps) {
      const { state, kart, fell } = launch(zone);
      expect(fell).toBe(false);
      expect(kart.airTime).toBeGreaterThan(0);
      for (let tick = 0; tick < 150 && kart.airTime > 0; tick++) {
        stepRace(state, [getAIInput(state, kart.id)]);
        expect(state.events.some(event => event.type === 'fall')).toBe(false);
      }
      expect(kart.airTime).toBe(0);
      expect(Math.abs(kart.lateralOffset)).toBeLessThan(widthAt(track, kart.trackDistance).roadHalfWidth);
      expect(insideZone(track, 'fall', kart.trackDistance, kart.lateralOffset)).toBe(false);
    }
  });

  /** 間隔 40 m 以下で 3 枚以上続く最初の並び。 */
  function boostChain(): SurfaceZone[] {
    let chain: SurfaceZone[] = [];
    for (const panel of zones('boost')) {
      const previous = chain[chain.length - 1];
      if (previous && panel.from - previous.to > 40) {
        if (chain.length >= 3) return chain;
        chain = [];
      }
      chain.push(panel);
    }
    return chain.length >= 3 ? chain : [];
  }

  it('chains at least three full-width boost panels within 40 m gaps', () => {
    for (const panel of zones('boost')) {
      expect(panel.offsetMin).toBeUndefined();
      expect(panel.offsetMax).toBeUndefined();
      expect(panel.to - panel.from).toBeGreaterThanOrEqual(8);
      expect(panel.to - panel.from).toBeLessThanOrEqual(20);
    }
    expect(boostChain().length).toBeGreaterThanOrEqual(3);
  });

  it('boosts a kart on every panel of the chain', () => {
    const chain = boostChain();
    expect(chain.length).toBeGreaterThanOrEqual(3);
    const end = chain[chain.length - 1]!.to;
    const { state, kart } = soloRace();
    place(kart, chain[0]!.from - 2);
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

  it('lays at least one full-width ice section of 60 m or more off the grid', () => {
    const track = auroraTrack();
    const ice = zones('ice');
    expect(ice.length).toBeGreaterThanOrEqual(1);
    for (const zone of ice) {
      expect(zone.offsetMin).toBeUndefined();
      expect(zone.offsetMax).toBeUndefined();
      expect(zone.from).toBeGreaterThanOrEqual(160);
      expect(zone.to).toBeLessThanOrEqual(track.length - 40);
      expect(insideZone(track, 'ice', (zone.from + zone.to) / 2, 0)).toBe(true);
    }
    expect(Math.max(...ice.map(zone => zone.to - zone.from))).toBeGreaterThanOrEqual(60);
    expect(ice.reduce((sum, zone) => sum + zone.to - zone.from, 0)).toBeLessThanOrEqual(300);
  });
});

describe('aurora: course traits', () => {
  const neutral = { steer: 0, throttle: 0, brake: false, drift: false, useItem: false };

  const runMaxSpeed = (trackId: TrackId) => {
    const state = createRace(1, { trackId, karts: 1, itemBoxes: false });
    while (state.phase !== 'racing') stepRace(state, [neutral]);
    for (let i = 0; i < 240; i++) stepRace(state, [{ ...neutral, throttle: 1 }]);
    return state.karts[0]!.speed;
  };

  const driftAfter = (trackId: TrackId) => {
    const state = createRace(1, { trackId, karts: 1, itemBoxes: false });
    while (state.phase !== 'racing') stepRace(state, [neutral]);
    for (let i = 0; i < 60; i++) stepRace(state, [{ ...neutral, throttle: 1 }]);
    for (let i = 0; i < 20; i++) stepRace(state, [{ steer: 1, throttle: 1, brake: false, drift: true, useItem: false }]);
    return state.karts[0]!.driftTime;
  };

  it('declares exactly the three planned traits', () => {
    expect(auroraTrack().def.traits).toStrictEqual({
      jumpDurationScale: 1.25, topSpeedScale: 1.05, driftChargeScale: 1.15,
    });
  });

  it('tops out about 5 percent faster than meadow', () => {
    const ratio = runMaxSpeed('aurora') / runMaxSpeed('meadow');
    expect(ratio).toBeGreaterThanOrEqual(1.03);
    expect(ratio).toBeLessThanOrEqual(1.07);
  });

  it('charges drift about 15 percent faster than meadow', () => {
    const ratio = driftAfter('aurora') / driftAfter('meadow');
    expect(ratio).toBeGreaterThanOrEqual(1.12);
    expect(ratio).toBeLessThanOrEqual(1.18);
  });
});

describe('aurora: CPU and determinism', () => {
  it('replays identically from the same seed', () => {
    const a = createRace(42, { trackId: 'aurora' });
    const b = createRace(42, { trackId: 'aurora' });
    for (let tick = 1; tick <= 900; tick++) {
      for (const state of [a, b]) stepRace(state, state.karts.map(kart => getAIInput(state, kart.id)));
      if (tick % 100 === 0) expect(JSON.stringify(a), `tick ${tick}`).toBe(JSON.stringify(b));
    }
  });

  it('keeps CPU pace, falls and wall hits within budget', () => {
    const results = measureCpuLaps('aurora', { fallBudget: 1 });
    expect(results.map(result => result.cpuLevel)).toContain('normal');
    for (const result of results) {
      const laps = result.runs.flatMap(run => run.state.karts.flatMap(kart => kart.lapTimes));
      expect(laps, result.cpuLevel).toHaveLength(72);
      expect(result.passed, result.cpuLevel).toBe(true);
      expect(result.meanFalls).toBeLessThanOrEqual(1);
      expect(result.wallHits).toBeLessThanOrEqual(WALL_HITS_MAX_EXISTING);
      expect(result.bandHits).toBeLessThanOrEqual(BAND_HITS_MAX_EXISTING);
      if (result.cpuLevel === 'normal') {
        const meanLap = laps.reduce((sum, time) => sum + time, 0) / laps.length;
        expect(meanLap).toBeGreaterThanOrEqual(52);
        expect(meanLap).toBeLessThanOrEqual(76);
      }
    }
  }, 120_000);
});

describe('aurora: grand prix', () => {
  const APEX = ['aqueduct', 'aurora', 'foundry', 'coral'] as const;

  it('places aurora second in APEX CUP after the five other cups', () => {
    expect(CUPS).toEqual([
      { id: 'sunrise', name: 'SUNRISE CUP', tracks: ['meadow', 'canyon', 'snowpeak', 'neon'] },
      { id: 'horizon', name: 'HORIZON CUP', tracks: ['harbor', 'forest', 'volcano', 'skyline'] },
      { id: 'zenith', name: 'ZENITH CUP', tracks: ['dunes', 'garden', 'speedway', 'bayou'] },
      { id: 'eclipse', name: 'ECLIPSE CUP', tracks: ['cavern', 'temple', 'serpentine', 'lunar'] },
      { id: 'extreme', name: 'EXTREME CUP', tracks: ['summit', 'chasm', 'velodrome', 'spire'] },
      { id: 'apex', name: 'APEX CUP', tracks: [...APEX] },
    ]);
    expect(CUPS.flatMap(cup => cup.tracks)).toEqual(TRACK_IDS);
  });

  it('runs aurora as the second of four races', () => {
    let gp = createGrandPrix('apex', 1, 'normal');
    gp = recordRace(gp, finalRace('aqueduct'));
    expect(isComplete(gp)).toBe(false);
    expect(nextTrack(gp)).toBe('aurora');
    gp = recordRace(gp, finalRace('aurora'));
    expect(isComplete(gp)).toBe(false);
    for (const trackId of APEX.slice(2)) gp = recordRace(gp, finalRace(trackId));
    expect(isComplete(gp)).toBe(true);
    expect(gp.raceIndex).toBe(4);
    expect(gp.results[1]!.trackId).toBe('aurora');
    expect(standings(gp).reduce((sum, row) => sum + row.points, 0)).toBe(156);
  });

  it('rejects a wrong course and a fifth result', () => {
    let gp = createGrandPrix('apex', 1, 'normal');
    gp = recordRace(gp, finalRace('aqueduct'));
    const summit = finalRace('summit');
    expect(() => recordRace(gp, summit)).toThrow();
    for (const trackId of APEX.slice(1)) gp = recordRace(gp, finalRace(trackId));
    const last = finalRace('coral');
    expect(() => recordRace(gp, last)).toThrow();
  });
});

describe('aurora: net protocol', () => {
  const players: RosterPlayer[] = Array.from({ length: 8 }, (_, slot) => ({
    slot, name: `RACER${slot}`, color: 0xff0000 + slot,
    kind: slot === 0 ? 'host' : slot === 1 ? 'guest' : 'cpu', connected: slot < 2,
  }));

  it('bumps the protocol to 24 and renames rooms', () => {
    expect(PROTOCOL_VERSION).toBe(24);
    expect(ROOM_PREFIX).toBe('pcircuit-v24-');
  });

  it('mirrors the sim course list with aurora 22nd', () => {
    expect(PROTOCOL_TRACK_IDS).toEqual(TRACK_IDS);
    expect(PROTOCOL_TRACK_IDS).toHaveLength(24);
    expect(PROTOCOL_TRACK_IDS[21]).toBe('aurora');
  });

  it('keeps the snapshot layout fingerprint', () => {
    expect(LAYOUT_FINGERPRINT).toBe('7e324022');
  });

  it('re-fingerprints the registry for 24 courses', () => {
    const definitions = TRACK_IDS.map(id => TRACKS[id]);
    expect(definitions).toHaveLength(24);
    expect(COURSE_FINGERPRINT).toBe(fingerprint(definitions));
    expect(COURSE_FINGERPRINT).not.toBe(3518264304);
  });

  it('accepts aurora and rejects unknown ids in control messages', () => {
    const fixtures: ControlMessage[] = [
      { type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'aurora' },
      { type: 'welcome', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'aurora', slot: 1, roster: players, hostTime: 100 },
      { type: 'race_start', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'aurora', raceId: 1, seed: 0xffffffff, roster: players, startAtHostTime: 1500 },
    ];
    for (const message of fixtures) {
      expect(controlGuards[message.type](message), message.type).toBe(true);
      expect(parseControlMessage(encodeControlMessage(message))).toEqual(message);
      expect(controlGuards[message.type]({ ...message, trackId: 'borealis' }), message.type).toBe(false);
    }
  });
});

describe('aurora: storage', () => {
  const V4 = 'pocket-circuit.best.v4';
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, v); },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const saveExistingThenAurora = () => {
    EXISTING_IDS.forEach((id, index) => saveBest(id, 40 + index));
    saveBest('aurora', 99);
  };

  it('saves and loads an aurora best per layout and lap count', () => {
    saveBest('aurora', 61.5);
    expect(loadBest('aurora')).toBe(61.5);
    expect(loadBest('aurora', 1, 1)).toBeNull();
    expect(loadBest('aurora', 2, 3)).toBeNull();
  });

  it('reads an aurora record already present in v4', () => {
    store.set(V4, JSON.stringify({ aurora: { '3': { time: 70, layout: 1 } } }));
    expect(loadBest('aurora')).toBe(70);
  });

  it('keeps every existing course record when aurora is added', () => {
    saveExistingThenAurora();
    EXISTING_IDS.forEach((id, index) => expect(loadBest(id), id).toBe(40 + index));
    expect(Object.keys(JSON.parse(store.get(V4)!))).toEqual(TRACK_IDS.slice(0, 22));
  });

  it('adds no new storage key', () => {
    saveExistingThenAurora();
    expect([...store.keys()]).toEqual([V4]);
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

  it('round-trips an aurora variant best', () => {
    const variant = { speedClass: '200cc', mirrored: true } as const;
    saveBest('aurora', 55, 1, 3, variant);
    expect(loadBest('aurora', 1, 3, variant)).toBe(55);
    expect(loadBest('aurora', 1, 3)).toBeNull();
  });
});

describe('aurora: render theme', () => {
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

  /** テーマ内の霧色。格納キー(fog.color / fogColor / fog)に依存せず収集する。 */
  function fogColors(value: unknown, path: string[] = []): number[] {
    if (typeof value === 'number') {
      const key = path[path.length - 1] ?? '';
      const isFogColor = /^fog(colou?r)?$/i.test(key)
        || (/^colou?r$/i.test(key) && path.some(part => /fog/i.test(part)));
      return isFogColor ? [value] : [];
    }
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, child]) => fogColors(child, [...path, key]));
  }

  it('declares a night sky with stardust', () => {
    expect(['night', 'space']).toContain(auroraTheme.sky?.preset);
    expect(auroraTheme.atmosphere?.kind).toBe('stardust');
    expect(auroraTheme.atmosphere?.count).toBeGreaterThanOrEqual(80);
    expect(auroraTheme.atmosphere?.count).toBeLessThanOrEqual(240);
    expect(typeof auroraTheme.colors.dust).toBe('number');
    for (const kind of ['ice', 'boost', 'jump', 'fall'] as const) {
      expect(typeof auroraTheme.colors.surfaces?.[kind], kind).toBe('number');
    }
    const fog = fogColors(auroraTheme);
    expect(fog.length).toBeGreaterThan(0);
    for (const hex of fog) {
      const hsl = { h: 0, s: 0, l: 0 };
      new THREE.Color(hex).getHSL(hsl, THREE.SRGBColorSpace);
      expect(hsl.l).toBeLessThanOrEqual(0.25);
    }
  });

  it('hangs emerald and magenta aurora curtains and ice crystals', () => {
    const { group } = build(auroraTrack(), auroraTheme);
    const curtains = instancedMeshes(group, name => name.startsWith('aurora:curtains'));
    const crystals = instancedMeshes(group, name => name === 'aurora:crystals');
    expect(curtains.reduce((sum, mesh) => sum + mesh.count, 0)).toBeGreaterThanOrEqual(12);
    expect(crystals.reduce((sum, mesh) => sum + mesh.count, 0)).toBeGreaterThanOrEqual(12);
    const colors: { h: number; s: number }[] = [];
    const color = new THREE.Color();
    for (const mesh of curtains) {
      const material = [mesh.material].flat()[0] as THREE.MeshStandardMaterial;
      for (let i = 0; i < mesh.count; i++) {
        if (mesh.instanceColor) mesh.getColorAt(i, color);
        else color.copy(material.color);
        const hsl = { h: 0, s: 0, l: 0 };
        color.getHSL(hsl, THREE.SRGBColorSpace);
        colors.push({ h: hsl.h * 360, s: hsl.s });
      }
    }
    expect(colors.some(c => c.h >= 140 && c.h <= 170 && c.s >= 0.5)).toBe(true);
    expect(colors.some(c => c.h >= 295 && c.h <= 325 && c.s >= 0.5)).toBe(true);
  });

  it('keeps every aurora prop off the road', () => {
    const track = auroraTrack();
    const { group } = build(track, auroraTheme);
    group.updateMatrixWorld(true);
    const props = instancedMeshes(group, name => name.startsWith('aurora:'));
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

  it('renders the open spans without shoulders or ground', () => {
    const track = auroraTrack();
    const { group } = build(track, auroraTheme);
    group.updateMatrixWorld(true);
    expect(group.getObjectByName('road')).toBeDefined();
    const surfaces = ['road', 'decks', 'shoulder:-1', 'shoulder:1', 'ground:-1', 'ground:1']
      .flatMap(name => group.getObjectByName(name) ?? []);
    const ray = new THREE.Raycaster();
    const heights = (distance: number, offset: number) => {
      const point = sampleTrack(track, distance);
      ray.set(new THREE.Vector3(point.x + point.nx * offset, point.y + 10, point.z + point.nz * offset),
        new THREE.Vector3(0, -1, 0));
      return ray.intersectObjects(surfaces, false).map(hit => hit.point.y);
    };
    const spans = fallSpans();
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      for (const distance of [span.from + 5, (span.from + span.to) / 2, span.to - 5]) {
        expect(Math.abs(heights(distance, 0)[0]! - surfaceHeightAt(track, distance, 0) - 0.06),
          `centre at ${distance}`).toBeLessThan(0.03);
        for (const side of [-1, 1]) {
          const offset = shoulderMid(distance, side);
          const limit = surfaceHeightAt(track, distance, offset) - 1;
          expect(heights(distance, offset).every(y => y < limit), `shoulder ${side} at ${distance}`).toBe(true);
        }
      }
    }
  });

  it('stays within the mesh and triangle budget', () => {
    const track = auroraTrack();
    const { group } = build(track, auroraTheme);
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

  it('does not mutate the track', () => {
    const track = auroraTrack();
    const before = structuredClone(track);
    build(track, auroraTheme);
    expect(track).toEqual(before);
  });
});

describe('aurora: audio and UI', () => {
  it('plays the cyber or extreme preset', () => {
    const preset = bgmPresetForTrack('aurora');
    expect(preset === bgmPresetForTrack('neon') || preset === bgmPresetForTrack('summit')).toBe(true);
  });

  it('plans the same notes as its preset peer', () => {
    const preset = bgmPresetForTrack('aurora');
    const peer = preset === bgmPresetForTrack('neon') ? 'neon' : 'summit';
    expect(preset).toBe(bgmPresetForTrack(peer));
    for (let step = 0; step < 64; step++) {
      for (const finalLap of [false, true]) {
        expect(stepNotePlan('aurora', step, finalLap), `step ${step} final ${finalLap}`)
          .toEqual(stepNotePlan(peer, step, finalLap));
      }
    }
  });

  it('describes aurora with two Japanese tags and a one-line summary', () => {
    const { tags, summary } = COURSE_META.aurora;
    expect(tags).toHaveLength(2);
    for (const tag of tags) {
      expect(tag).toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u);
    }
    expect(summary).not.toMatch(/[\r\n]/);
    expect(summary.endsWith('。')).toBe(true);
    expect([...summary].length).toBeGreaterThanOrEqual(10);
    expect([...summary].length).toBeLessThanOrEqual(40);
  });

  it('covers exactly the registered courses', () => {
    expect(TRACK_IDS).toHaveLength(24);
    expect(Object.keys(COURSE_META).sort()).toEqual([...TRACK_IDS].sort());
  });
});
