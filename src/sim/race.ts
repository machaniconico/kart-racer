import { SPEED_CLASS_MODIFIERS } from './speedClass';
import { DEFAULT_LAPS, isLapCount, raceProgress, respawnLapTracking, updateLapTracking } from './laps';
import { getAIInput } from './ai';
import { random } from './random';
import { advanceItems, getKartModifiers, giveBoost, onKartContact, useItem } from './items';
import { createKartEffects } from './itemTypes';
import { getKartClassStats, isKartClass } from './kartClasses';
import {
  computeSlipstreamTarget, resetKartMechanics, SLIPSTREAM_BOOST_DURATION, SLIPSTREAM_CHARGE_TIME,
  stepJumpTrick, TRICK_ANIM_DURATION,
} from './mechanics';
import { corridorAt, exclusionAt, freeIntervalFor, widthAt } from './corridor';
import type { CorridorNormal } from './corridor';
import { barrierEscape, insideBarrier, projectToTrack, rollAt, sameLevel, sampleTrack, slopeAt, surfaceHeightAt } from './track';
import { getTrack } from './tracks';
import { crossedZone, insideZone, jumpAt, JUMP_DURATION, JUMP_HEIGHT, spinRateAt, surfaceAt, zoneAt } from './surfaces';
import type { InputFrame, KartState, RaceOptions, RaceState, Track } from './types';
import { isCpuLevel } from './types';

export const FIXED_DT = 1 / 60;
export const DRIFT_BLUE_TIME = 0.65;
export const DRIFT_ORANGE_TIME = 1.5;
export const NEUTRAL_INPUT: Readonly<InputFrame> = Object.freeze({ steer: 0, throttle: 0, brake: false, drift: false, useItem: false });
export { BOX_RESPAWN_TIME } from './items';
export const KART_RADIUS = 0.95;
export const RACE_FINISH_TIMEOUT = 90;
const COLORS = [0xffbf38, 0xff5f80, 0x56d9c1, 0x8c7bff, 0x4dc6ff, 0xff854f, 0xf04a4a, 0xf4f4f0];
const NAMES = ['YOU', 'PIP', 'NOVA', 'MOSS', 'ZIPP', 'ROCO', 'LUNE', 'TAFF'];

export function getFinishTimeRemaining(state: RaceState): number | null {
  const firstFinish = Math.min(...state.karts.map((kart) => kart.finishTime ?? Infinity));
  if (!Number.isFinite(firstFinish)) return null;
  // Race times are fixed ticks; discard floating-point dust at the deadline.
  const ticksLeft = Math.round((firstFinish + RACE_FINISH_TIMEOUT - state.time) / FIXED_DT);
  return Math.max(0, ticksLeft) * FIXED_DT;
}

export function isRaceTimedOut(state: RaceState): boolean {
  // A human finish on the deadline still takes precedence over the timeout.
  return state.phase === 'finished' && !allRacersFinished(state) && getFinishTimeRemaining(state) === 0;
}

function allRacersFinished(state: RaceState): boolean {
  const humans = state.karts.filter((kart) => kart.human);
  const racers = humans.length > 0 ? humans : state.karts;
  return racers.length > 0 && racers.every((kart) => kart.finishTime !== null);
}

// CPU level base-speed factors (normal never multiplies). M12-22 (C2) targets CPU meanLap / human-model lap
// of easy [1.07, 1.14], normal [1.00, 1.06], hard [0.96, 1.01] on every course (measure.test.ts).
const CPU_SPEED_EASY = 0.91;
const CPU_SPEED_HARD = 1.06;
/** TrackDef.cpuPace is clamped to this range; it scales CPU (never human) max speed at every level. */
const CPU_PACE_MIN = 0.95;
const CPU_PACE_MAX = 1.06;

/**
 * Mechanic timers hold whole ticks as `ticks * FIXED_DT`, exactly the value a v21 snapshot decodes.
 * Accumulating `+= FIXED_DT` drifts by ulps, so a host and a predictor resumed from the wire
 * could cross the 72-tick slipstream charge one tick apart.
 */
function wireTicks(seconds: number): number {
  return Math.round(seconds / FIXED_DT);
}

function clampTrait(value: number | undefined, min: number, max: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : 1;
}

/** Periodic lateral crosswind (m/s) along the track's +lateral axis; 0 on calm courses. */
export function windAt(track: Track, time: number): number {
  const wind = track.def.traits?.wind;
  if (!wind || !Number.isFinite(wind.strength) || !Number.isFinite(wind.period) || wind.period <= 0) return 0;
  const strength = Math.max(-2.2, Math.min(2.2, wind.strength));
  return Math.sin((time / wind.period) * Math.PI * 2) * strength;
}

export function createRace(seed: number, options: RaceOptions = {}): RaceState {
  if (options.racers && options.racers.length > NAMES.length) throw new RangeError('A race supports at most eight racers');
  const { trackId = 'meadow', laps = DEFAULT_LAPS } = options;
  if (!isLapCount(laps)) throw new RangeError('A race runs 1 to 3 laps');
  const { cpuLevel = 'normal', karts = NAMES.length, itemBoxes = true } = options;
  if (!isCpuLevel(cpuLevel)) throw new RangeError('Unknown CPU level');
  if (!Number.isInteger(karts) || karts < 1 || karts > NAMES.length) throw new RangeError('A race runs 1 to 8 karts');
  if (options.racers && options.racers.length > karts) throw new RangeError('More racers than karts');
  const track = getTrack(trackId);
  const state: RaceState = {
    laps, tick: 0, seed: (seed >>> 0) || 0x51c3a97d, phase: 'countdown', countdown: 3,
    racingTicks: 0, time: 0, karts: [], boxes: [], projectiles: [], traps: [], events: [], nextEntityId: 100, trackId: track.def.id,
    cpuLevel,
  };
  if (options.speedClass === '200cc') state.speedClass = '200cc';
  for (let id = 0; id < karts; id++) {
    // Start the player at the rear so the chase camera sees the whole grid ahead.
    const gridSlot = karts - 1 - id;
    const racer = options.racers?.[id];
    const distance = track.length - 8 - Math.floor(gridSlot / 2) * 4.5;
    const sample = sampleTrack(track, distance);
    const offset = gridSlot % 2 === 0 ? -2 : 2;
    state.karts.push({
      id, name: racer?.name ?? NAMES[id]!, color: racer?.color ?? COLORS[id]!,
      human: racer?.human ?? (options.racers === undefined && id === 0), effects: createKartEffects(),
      x: sample.x + sample.nx * offset, y: sample.y, z: sample.z + sample.nz * offset,
      heading: Math.atan2(sample.tx, sample.tz), speed: 0, steer: 0,
      trackDistance: distance, lateralOffset: offset, lap: 0, nextCheckpoint: 0,
      lapStartTime: 0, lapTimes: [], finishTime: null, driftTime: 0, driftDirection: 0,
      boostTime: 0, spinTime: 0, hopTime: 0, item: null, wrongWay: false,
      startedLap: false, lapProgress: 0, lapValid: true, previousDrift: false,
      previousItem: false, aiPhase: random(state) * Math.PI * 2, hitCooldown: 0, airTime: 0,
      trickArmed: false, trickAnimTime: 0, slipstreamTime: 0, lastBand: -1,
    });
    // Only non-balanced classes get the property, so balanced state JSON stays byte-identical.
    if (racer?.kartClass !== undefined && racer.kartClass !== 'balanced' && isKartClass(racer.kartClass)) {
      state.karts[id]!.kartClass = racer.kartClass;
    }
  }
  for (const pose of itemBoxes ? track.boxPoses : []) {
    state.boxes.push({ id: state.nextEntityId++, ...pose, respawnTime: 0 });
  }
  return state;
}

function normalizeInput(input: InputFrame | undefined): InputFrame {
  return {
    steer: Number.isFinite(input?.steer) ? Math.max(-1, Math.min(1, input!.steer)) : 0,
    throttle: Number.isFinite(input?.throttle) ? Math.max(0, Math.min(1, input!.throttle)) : 0,
    brake: input?.brake === true, drift: input?.drift === true, useItem: input?.useItem === true,
    ...(input?.rearThrow === true ? { rearThrow: true } : {}),
  };
}

function updateProjection(track: Track, kart: KartState): void {
  // The level hint is the road height under the previous projection, without the jump arc.
  const projection = projectToTrack(track, kart.x, kart.z, kart.trackDistance,
    surfaceHeightAt(track, kart.trackDistance, kart.lateralOffset));
  kart.trackDistance = projection.distance;
  kart.lateralOffset = projection.offset;
  kart.y = projection.height;
  const roll = rollAt(track, kart.trackDistance);
  if (roll !== 0) kart.y += Math.sin(roll) * kart.lateralOffset;
  if (kart.airTime > 0) {
    const jumpScale = clampTrait(track.def.traits?.jumpDurationScale, 0.8, 1.6);
    if (track.def.physics !== undefined) {
      const jump = jumpAt(track, kart.trackDistance);
      const duration = jump.duration * jumpScale;
      const t = 1 - kart.airTime / duration;
      kart.y += jump.height * jumpScale * 4 * t * (1 - t);
    } else {
      const duration = JUMP_DURATION * jumpScale;
      const t = 1 - kart.airTime / duration;
      kart.y += JUMP_HEIGHT * jumpScale * 4 * t * (1 - t);
    }
  }
}

interface PreviousPose { readonly x: number; readonly z: number; readonly trackDistance: number; readonly lateralOffset: number }

/** Outer walls first, then barrier bands. `previous` is the pre-move position for swept nose contact. */
function collideCorridor(track: Track, state: RaceState, kart: KartState, time: number, previous?: PreviousPose): void {
  const barriers = track.def.barriers;
  const lastBarrier = barriers?.[kart.lastBand];
  // exclusionAt includes the radius-expanded caps and handles spans across the lap seam.
  if (kart.lastBand !== -1 && (!lastBarrier || !exclusionAt(track, lastBarrier, kart.trackDistance, time))) {
    kart.lastBand = -1;
  }
  collideWall(track, state, kart);
  if (!barriers?.length) return;
  const contacts: { normal: CorridorNormal; band: boolean; barrierIndex: number }[] = [];
  for (const [barrierIndex, barrier] of barriers.entries()) {
    if (!insideBarrier(track, barrier, kart.trackDistance, kart.lateralOffset, time)) continue;
    if (!previous || insideBarrier(track, barrier, previous.trackDistance, previous.lateralOffset, time)) continue;
    // A fast kart can jump the 0.95 m nose in one tick; the swept entry point keeps it a head-on hit.
    // Sweep the straight world segment from the pre-move position, reprojecting each probe.
    const fromX = previous.x;
    const fromZ = previous.z;
    const toX = kart.x;
    const toZ = kart.z;
    const probe = (t: number) => projectToTrack(track, fromX + (toX - fromX) * t, fromZ + (toZ - fromZ) * t, kart.trackDistance);
    let low = 0;
    let high = 1;
    for (let i = 0; i < 40; i++) {
      const mid = (low + high) / 2;
      const at = probe(mid);
      if (insideBarrier(track, barrier, at.distance, at.offset, time)) high = mid;
      else low = mid;
    }
    const entry = probe(high);
    const normal = exclusionAt(track, barrier, entry.distance, time)?.normalAt(entry.offset) ??
      exclusionAt(track, barrier, kart.trackDistance, time)!.normalAt(kart.lateralOffset);
    // Arc metres differ from world metres off the centre line of a curve: reproject and keep pushing
    // along the same contact normal, so a head-on residual is not later resolved sideways.
    // The world step is found by bisection on reprojected positions, so the arc estimate cannot overshoot.
    for (let correction = 0; correction < 4; correction++) {
      const sample = sampleTrack(track, kart.trackDistance);
      const wx = sample.tx * normal.d + sample.nx * normal.offset;
      const wz = sample.tz * normal.d + sample.nz * normal.offset;
      const blocked = (step: number): boolean => {
        const at = projectToTrack(track, kart.x + wx * step, kart.z + wz * step, kart.trackDistance);
        return insideBarrier(track, barrier, at.distance, at.offset, time);
      };
      let high = barrierEscape(track, barrier, kart.trackDistance, kart.lateralOffset, normal, time);
      for (let i = 0; i < 16 && blocked(high); i++) high *= 2;
      let low = 0;
      for (let i = 0; i < 40; i++) {
        const mid = (low + high) / 2;
        if (blocked(mid)) low = mid;
        else high = mid;
      }
      kart.x += wx * (high + 1e-6);
      kart.z += wz * (high + 1e-6);
      updateProjection(track, kart);
      if (!insideBarrier(track, barrier, kart.trackDistance, kart.lateralOffset, time)) break;
    }
    // Off the centre line of a curve the arc-space normal is not the world normal, and pushing along it can
    // exceed the distance back to the entry point. Never correct further than that: it bounds the push by
    // this tick's travel (<= 1.17 m at 70 m/s) and keeps lapValid's 3.5 m step check far away.
    const entryGap = Math.hypot(toX - fromX, toZ - fromZ) * (1 - low);
    if (Math.hypot(kart.x - toX, kart.z - toZ) > entryGap ||
      insideBarrier(track, barrier, kart.trackDistance, kart.lateralOffset, time)) {
      kart.x = fromX + (toX - fromX) * low;
      kart.z = fromZ + (toZ - fromZ) * low;
      updateProjection(track, kart);
    }
    contacts.push({ normal, band: true, barrierIndex });
  }
  // Settle laterally into the nearest interval that satisfies every band and the wall at once.
  for (let correction = 0; correction < 4; correction++) {
    const limit = widthAt(track, kart.trackDistance).wallHalfWidth - KART_RADIUS;
    const free = corridorAt(track, kart.trackDistance, time)
      .map(interval => ({ min: Math.max(interval.min, -limit), max: Math.min(interval.max, limit) }))
      .filter(interval => interval.max >= interval.min);
    const interval = freeIntervalFor(free, kart.lateralOffset);
    // An empty corridor is unreachable on validated tracks: validateTrackDef keeps an interval of 2R + 0.6 m
    // at every distance. The wall clamp in collideWall still holds if it ever happens.
    if (!interval || (kart.lateralOffset >= interval.min - 1e-9 && kart.lateralOffset <= interval.max + 1e-9)) break;
    const margin = Math.min(1e-6, (interval.max - interval.min) / 2);
    const target = kart.lateralOffset < interval.min ? interval.min + margin : interval.max - margin;
    const shift = target - kart.lateralOffset;
    if (contacts.length === 0) {
      const edge = shift > 0 ? interval.min : interval.max;
      const band = Math.abs(edge) < limit;
      const barrierIndex = band ? barriers.findIndex(barrier => {
        const exclusion = exclusionAt(track, barrier, kart.trackDistance, time);
        return exclusion !== null && Math.abs((shift > 0 ? exclusion.max : exclusion.min) - edge) < 1e-9;
      }) : -1;
      contacts.push({ normal: { d: 0, offset: Math.sign(shift) }, band, barrierIndex });
    }
    const sample = sampleTrack(track, kart.trackDistance);
    kart.x += sample.nx * shift;
    kart.z += sample.nz * shift;
    updateProjection(track, kart);
  }
  for (const { normal, band, barrierIndex } of contacts) {
    const sample = sampleTrack(track, kart.trackDistance);
    // Outward from the obstacle in world space; the kart moves into it when travel opposes this.
    const wx = sample.tx * normal.d + sample.nx * normal.offset;
    const wz = sample.tz * normal.d + sample.nz * normal.offset;
    const slip = kart.driftDirection * Math.min(0.23, kart.driftTime * 0.35);
    const travelHeading = kart.heading - slip;
    const inward = -(Math.sin(travelHeading) * wx + Math.cos(travelHeading) * wz);
    if (inward <= 0) continue;
    // Same incidence response as the outer wall, measured against the obstacle edge.
    const vx = Math.sin(travelHeading) + wx * inward;
    const vz = Math.cos(travelHeading) + wz * inward;
    const tangent = Math.hypot(vx, vz);
    const angle = Math.atan2(inward, tangent);
    // A full-slowdown (>= 60 degree) band impact at speed reports even inside a rail hit's cooldown:
    // riding the rail into a nose would otherwise stop the kart silently. The speed floor keeps the
    // follow-up nudges after a head-on stop (heading kept, speed nearly zero) under the cooldown.
    const heavyBand = band && angle >= Math.PI / 3 && kart.speed > 6;
    if (band && barrierIndex === kart.lastBand) {
      // Same-band contact never reports again until its span is left, even at speed.
      // Keep the rail cooldown alive for later collision passes in this tick.
      kart.hitCooldown = 0.7;
    } else if (kart.speed * inward > 4 && (kart.hitCooldown === 0 || heavyBand)) {
      // Rail hits keep their original value-less event (value 0 by convention).
      state.events.push(band ? { type: 'hit', kartId: kart.id, value: 1 } : { type: 'hit', kartId: kart.id });
      if (band) kart.lastBand = barrierIndex;
      kart.hitCooldown = 0.7;
    }
    const blend = Math.max(0, Math.min(1, (angle - Math.PI / 9) / (2 * Math.PI / 9)));
    kart.speed *= 1 + (tangent - 1) * blend;
    // Beyond 80 degrees the residual tangent is a near-perpendicular sliver: turning onto it leaves the kart
    // facing sideways and the next rail contact flips it backwards. Keep the heading on near head-on band hits.
    if (tangent > 1e-12 && !(band && angle > 4 * Math.PI / 9)) kart.heading = Math.atan2(vx, vz) + slip;
  }
}

function collideWall(track: Track, state: RaceState, kart: KartState): void {
  // Without widthKeys widthAt returns the definition's value, keeping the original arithmetic.
  let limit = widthAt(track, kart.trackDistance).wallHalfWidth - KART_RADIUS;
  if (Math.abs(kart.lateralOffset) <= limit) return;
  let sample = sampleTrack(track, kart.trackDistance);
  const side = Math.sign(kart.lateralOffset);
  // Correct only penetration; rebuilding from the centre sample erases travel
  // along the rail at polyline vertices and can pin a sliding kart in place.
  // Reproject after each correction: curved sections can change the nearest
  // segment and leave a small residual penetration along its new normal.
  for (let correction = 0; correction < 4; correction++) {
    const penetration = kart.lateralOffset - limit * side;
    kart.x -= sample.nx * penetration;
    kart.z -= sample.nz * penetration;
    updateProjection(track, kart);
    sample = sampleTrack(track, kart.trackDistance);
    limit = widthAt(track, kart.trackDistance).wallHalfWidth - KART_RADIUS;
    if (Math.abs(kart.lateralOffset) <= limit + 1e-9) break;
  }
  const slip = kart.driftDirection * Math.min(0.23, kart.driftTime * 0.35);
  const travelHeading = kart.heading - slip;
  const outward = (Math.sin(travelHeading) * sample.nx + Math.cos(travelHeading) * sample.nz) * side;
  if (outward > 0) {
    if (kart.speed * outward > 4 && kart.hitCooldown === 0) {
      state.events.push({ type: 'hit', kartId: kart.id });
      kart.hitCooldown = 0.7;
    }
    // Measure incidence from the rail: glancing contact keeps its speed, while
    // impacts at 60 degrees or more retain the original tangential slowdown.
    const vx = Math.sin(travelHeading) - sample.nx * side * outward;
    const vz = Math.cos(travelHeading) - sample.nz * side * outward;
    const tangent = Math.hypot(vx, vz);
    const angle = Math.atan2(outward, tangent);
    const blend = Math.max(0, Math.min(1, (angle - Math.PI / 9) / (2 * Math.PI / 9)));
    kart.speed *= 1 + (tangent - 1) * blend;
    kart.heading = (tangent > 1e-12 ? Math.atan2(vx, vz) : Math.atan2(sample.tx, sample.tz)) + slip;
  }
}

function advanceKart(track: Track, state: RaceState, kart: KartState, input: InputFrame, drafting: boolean): number {
  kart.boostTime = Math.max(0, kart.boostTime - FIXED_DT);
  kart.trickAnimTime = Math.max(0, wireTicks(kart.trickAnimTime) - 1) * FIXED_DT;
  if (kart.spinTime > 0) resetKartMechanics(kart);
  kart.spinTime = Math.max(0, kart.spinTime - FIXED_DT);
  kart.hopTime = Math.max(0, kart.hopTime - FIXED_DT);
  kart.hitCooldown = Math.max(0, kart.hitCooldown - FIXED_DT);
  if (kart.finishTime !== null) {
    input = getAIInput(state, kart.id);
    kart.boostTime = 0;
    kart.driftTime = 0;
    kart.driftDirection = 0;
  }
  const itemPressed = input.useItem;
  const modifiers = getKartModifiers(state, kart, input);
  input = modifiers.input;
  // Autopilot replaces driving controls, but roulette edges follow the physical button.
  useItem(state, kart, kart.effects.rouletteTime > 0 ? { ...input, useItem: itemPressed } : input);
  kart.previousItem = itemPressed;
  const previous: PreviousPose = { x: kart.x, z: kart.z, trackDistance: kart.trackDistance, lateralOffset: kart.lateralOffset };
  if (!drafting) kart.slipstreamTime = Math.max(0, wireTicks(kart.slipstreamTime) - 2) * FIXED_DT;
  if (kart.airTime > 0) {
    kart.airTime = Math.max(0, kart.airTime - FIXED_DT);
    const trick = stepJumpTrick({ airTime: kart.airTime, wasAirborne: true, spinTime: kart.spinTime,
      drift: input.drift, previousDrift: kart.previousDrift, trickArmed: kart.trickArmed });
    kart.trickArmed = trick.trickArmed;
    if (trick.triggeredNow) kart.trickAnimTime = wireTicks(TRICK_ANIM_DURATION) * FIXED_DT;
    kart.previousDrift = input.drift;
    kart.x += Math.sin(kart.heading) * kart.speed * FIXED_DT;
    kart.z += Math.cos(kart.heading) * kart.speed * FIXED_DT;
    updateProjection(track, kart);
    collideCorridor(track, state, kart, state.time, previous);
    return trick.boostDuration;
  }
  const traits = track.def.traits;
  const classStats = getKartClassStats(kart.kartClass);
  const driftChargeScale = clampTrait(traits?.driftChargeScale, 0.85, 1.3) * classStats.driftCharge;
  if (input.drift && !kart.previousDrift && kart.speed > 5 && kart.spinTime === 0) kart.hopTime = 0.32;
  if (input.drift && kart.speed > 8 && kart.spinTime === 0) {
    if (kart.driftDirection === 0 && Math.abs(input.steer) > 0.12) kart.driftDirection = Math.sign(input.steer);
    if (kart.driftDirection !== 0) kart.driftTime += FIXED_DT * driftChargeScale;
  } else if (kart.driftTime > 0 || kart.driftDirection !== 0) {
    if (!input.drift && kart.spinTime === 0 && kart.driftTime >= DRIFT_BLUE_TIME) {
      giveBoost(state, kart, kart.driftTime >= DRIFT_ORANGE_TIME ? 1.25 : 0.65);
    }
    kart.driftTime = 0;
    kart.driftDirection = 0;
  }
  kart.previousDrift = input.drift;
  if (drafting && kart.boostTime === 0) {
    const charged = wireTicks(kart.slipstreamTime) + 1;
    kart.slipstreamTime = charged * FIXED_DT;
    if (charged >= wireTicks(SLIPSTREAM_CHARGE_TIME)) {
      kart.slipstreamTime = 0;
      giveBoost(state, kart, SLIPSTREAM_BOOST_DURATION, 4);
    }
  }
  const onGrass = Math.abs(kart.lateralOffset) > widthAt(track, kart.trackDistance).roadHalfWidth;
  const surface = surfaceAt(track, kart.trackDistance, kart.lateralOffset);
  const onIce = surface === 'ice';
  const onDirt = surface === 'dirt';
  // Grade along the kart's heading, positive uphill; exactly 0 on flat ground so nothing below changes.
  const slope = slopeAt(track, kart.trackDistance);
  let grade = 0;
  if (slope !== 0) {
    const sample = sampleTrack(track, kart.trackDistance);
    grade = slope * (Math.sin(kart.heading) * sample.tx + Math.cos(kart.heading) * sample.tz);
  }
  let maxSpeed = kart.human ? 32 : 30.2 + (kart.id % 3) * 0.35;
  if (!kart.human && track.def.cpuPace !== undefined) {
    maxSpeed *= Math.max(CPU_PACE_MIN, Math.min(CPU_PACE_MAX, track.def.cpuPace));
  }
  if (!kart.human && state.cpuLevel === 'normal') {
    const humanProgress = state.karts.filter((racer) => racer.human).map(racer => raceProgress(track, racer));
    if (humanProgress.length > 0) {
      const difference = Math.max(...humanProgress) - raceProgress(track, kart);
      maxSpeed *= 1 + Math.max(-0.02, Math.min(0.04, difference / 1800));
    }
  } else if (!kart.human) {
    // Easy CPUs run slower and only ease off to the human; hard CPUs run faster and mostly catch up.
    const easy = state.cpuLevel === 'easy';
    maxSpeed *= easy ? CPU_SPEED_EASY : CPU_SPEED_HARD;
    const humanProgress = state.karts.filter((racer) => racer.human).map(racer => raceProgress(track, racer));
    if (humanProgress.length > 0) {
      const difference = Math.max(...humanProgress) - raceProgress(track, kart);
      maxSpeed *= 1 + Math.max(easy ? -0.06 : -0.01, Math.min(easy ? 0 : 0.08, difference / 1800));
    }
  }
  maxSpeed *= modifiers.maxSpeedMultiplier;
  if (kart.slipstreamTime > 0.25) maxSpeed *= 1 + Math.min(0.05, kart.slipstreamTime * 0.04);
  if (traits?.topSpeedScale !== undefined) maxSpeed *= clampTrait(traits.topSpeedScale, 0.94, 1.08);
  maxSpeed *= classStats.topSpeed;
  if (kart.boostTime > 0) maxSpeed *= 1.46 * clampTrait(traits?.boostScale, 0.95, 1.08);
  if (grade !== 0) maxSpeed *= Math.max(0.80, Math.min(1.15, 1 - 0.5 * grade));
  if (onGrass) maxSpeed = Math.min(maxSpeed, kart.boostTime > 0 ? 26 : 14);
  // Dirt mirrors grass: boosting raises its cap to 26, but the cap always holds.
  else if (onDirt) maxSpeed = Math.min(maxSpeed, kart.boostTime > 0 ? 26 : 20);
  const highSpeed = state.speedClass === '200cc' ? SPEED_CLASS_MODIFIERS['200cc'] : undefined;
  if (highSpeed) maxSpeed *= kart.boostTime > 0 ? highSpeed.boostSpeed : highSpeed.topSpeed;
  if (kart.finishTime !== null) maxSpeed = 12;
  const spinning = kart.spinTime > 0;
  // Dirt stops driving at its cap (boosted or not) so full throttle settles there instead of overshooting the drag.
  let acceleration = spinning || (onDirt && kart.speed >= maxSpeed) ? 0 :
    input.throttle * (kart.boostTime > 0 ? 36 : onGrass ? 13 : onIce ? 15 : onDirt ? 16 : 22);
  acceleration *= classStats.accel;
  if (highSpeed) acceleration *= highSpeed.acceleration;
  if (grade !== 0 && acceleration !== 0) acceleration *= Math.max(0.5, Math.min(1.3, 1 - 0.8 * grade));
  let deceleration = spinning ? 12 : input.brake ? (onIce ? 18 : 42) : input.throttle > 0 ? 2.1 : onIce ? 1.8 : 5.5;
  if (highSpeed && input.brake && !spinning) deceleration *= highSpeed.brake;
  kart.speed = Math.max(0, kart.speed + (acceleration - deceleration) * FIXED_DT);
  // Gravity acts only while coasting or braking; a downhill roll never exceeds maxSpeed.
  // Static friction: a kart below 0.5 m/s stays put, so grids and stops never creep downhill.
  if (grade !== 0 && (input.throttle === 0 || input.brake) && kart.speed >= 0.5) {
    kart.speed = Math.min(maxSpeed, Math.max(0, kart.speed - 9.8 * 0.6 * grade * FIXED_DT));
  }
  if (kart.speed > maxSpeed) kart.speed += (maxSpeed - kart.speed) * Math.min(1, FIXED_DT * (onGrass ? 6 : 4));
  const gripScale = clampTrait(traits?.gripScale, 0.82, 1.15);
  kart.steer += (input.steer - kart.steer) * Math.min(1, FIXED_DT * (onIce ? 6 : 12 * gripScale));
  if (!spinning) {
    // Reach full steering at low speed, then ease it off through fast corners.
    let turnRate = Math.max(1.72, 2.1 - Math.max(0, kart.speed - 15) * 0.025) *
      Math.min(1, kart.speed / 6) * (onIce ? 0.5 : onDirt ? 0.85 : (0.5 + 0.5 * gripScale)) * classStats.handling;
    // Countersteering opens the arc without reversing an established drift.
    const steering = kart.driftDirection === 0 ? kart.steer : kart.driftDirection * 0.75 + kart.steer * 0.6;
    // A banked turn grips harder when steering toward its low (−sign(roll)) side.
    const roll = rollAt(track, kart.trackDistance);
    if (track.def.physics !== undefined) {
      if (roll !== 0 && steering * roll < 0) {
        turnRate *= 1 + 0.3 * Math.min(1, Math.abs(roll) / (track.def.physics.maxRoll ?? 0.35));
      }
    } else if (roll !== 0 && steering * roll < 0) turnRate *= 1 + 0.3 * Math.abs(roll) / 0.35;
    if (highSpeed) turnRate *= highSpeed.turnRate;
    kart.heading += steering * turnRate * FIXED_DT;
    kart.heading = Math.atan2(Math.sin(kart.heading), Math.cos(kart.heading));
  }
  // The floor turns the kart even while it spins out; renormalise here because the
  // block above skips it during spinTime and the snapshot's int16 heading would overflow.
  const spinRate = kart.airTime === 0 ? spinRateAt(track, kart.trackDistance, kart.lateralOffset) : 0;
  if (spinRate !== 0) {
    kart.heading += spinRate * FIXED_DT;
    kart.heading = Math.atan2(Math.sin(kart.heading), Math.cos(kart.heading));
  }
  const slip = kart.driftDirection * Math.min(0.23, kart.driftTime * 0.35);
  const travelHeading = kart.heading - slip;
  kart.x += Math.sin(travelHeading) * kart.speed * FIXED_DT;
  kart.z += Math.cos(travelHeading) * kart.speed * FIXED_DT;
  if (traits?.wind && kart.speed > 3 && !spinning && kart.finishTime === null) {
    const crosswind = windAt(track, state.time);
    if (crosswind !== 0) {
      const sample = sampleTrack(track, kart.trackDistance);
      kart.x += sample.tz * crosswind * FIXED_DT;
      kart.z -= sample.tx * crosswind * FIXED_DT;
    }
  }
  updateProjection(track, kart);
  collideCorridor(track, state, kart, state.time, previous);
  return 0;
}

function collideKarts(track: Track, state: RaceState): void {
  for (let a = 0; a < state.karts.length; a++) {
    const first = state.karts[a]!;
    for (let b = a + 1; b < state.karts.length; b++) {
      const second = state.karts[b]!;
      // Karts on different decks of a crossover overlap in XZ without touching.
      if (!sameLevel(first.y, second.y)) continue;
      const dx = second.x - first.x;
      const dz = second.z - first.z;
      const distance = Math.hypot(dx, dz);
      if (distance >= KART_RADIUS * 2) continue;
      onKartContact(state, first, second);
      const nx = distance > 0.0001 ? dx / distance : 1;
      const nz = distance > 0.0001 ? dz / distance : 0;
      const push = (KART_RADIUS * 2 - distance) * 0.51;
      first.x -= nx * push;
      first.z -= nz * push;
      second.x += nx * push;
      second.z += nz * push;
      // Exchange velocity along the contact normal. Projecting the impulse onto
      // each forward axis lets a rear impact push its target, while side swipes
      // mostly separate the chassis instead of draining both engines every tick.
      const firstForward = Math.sin(first.heading) * nx + Math.cos(first.heading) * nz;
      const secondForward = Math.sin(second.heading) * nx + Math.cos(second.heading) * nz;
      const closing = first.speed * firstForward - second.speed * secondForward;
      if (closing > 0) {
        const impulse = closing * 0.45;
        first.speed = Math.max(0, first.speed - impulse * firstForward);
        second.speed = Math.max(0, second.speed + impulse * secondForward);
      }
      updateProjection(track, first);
      updateProjection(track, second);
      collideCorridor(track, state, first, state.time);
      collideCorridor(track, state, second, state.time);
    }
  }
}

const START_WINDOW_FIRST_TICK = 120;

/**
 * Seconds of boost granted at GO for `heldTicks` of throttle in the tick 120..179 window: 12-36 ticks
 * (started 0.2-0.6 s before GO) 1.0 s, 6-11 or 37-48 ticks 0.5 s, anything else (too late or held
 * through most of the last second) 0 with no penalty.
 */
export function startDashBoost(heldTicks: number): number {
  if (heldTicks >= 12 && heldTicks <= 36) return 1.0;
  if ((heldTicks >= 6 && heldTicks <= 11) || (heldTicks >= 37 && heldTicks <= 48)) return 0.5;
  return 0;
}

/** Mutates only the supplied JSON-safe state by one deterministic 60 Hz tick. */
export function stepRace(state: RaceState, inputs: readonly InputFrame[]): void {
  const track = getTrack(state.trackId);
  state.events = [];
  if (state.phase === 'finished') return;
  state.tick++;
  if (state.phase === 'countdown') {
    const previousCount = Math.ceil(state.countdown);
    state.countdown = Math.max(0, (180 - state.tick) * FIXED_DT);
    if (Math.ceil(state.countdown) !== previousCount && state.countdown > 0) {
      state.events.push({ type: 'countdown', kartId: 0, value: Math.ceil(state.countdown) });
    }
    // Start dash: during countdown boostTime accumulates held seconds (never decremented here), so
    // the snapshot shape stays the same. Only ticks 120..179 (the last second before GO) count.
    if (state.tick >= START_WINDOW_FIRST_TICK && state.tick < 180) {
      for (const kart of state.karts) if (normalizeInput(inputs[kart.id]).throttle >= 0.5) kart.boostTime += FIXED_DT;
    }
    if (state.countdown === 0) {
      state.phase = 'racing';
      state.events.push({ type: 'go', kartId: 0 });
      for (const kart of state.karts) {
        kart.boostTime = startDashBoost(Math.round(kart.boostTime / FIXED_DT));
        if (kart.boostTime > 0) state.events.push({ type: 'boost', kartId: kart.id, value: 2 });
      }
    }
    return;
  }
  state.racingTicks++;
  state.time = state.racingTicks * FIXED_DT;
  const previous = state.karts.map(kart => ({
    x: kart.x, z: kart.z, trackDistance: kart.trackDistance, airTime: kart.airTime,
    // Evaluate every draft from the same pre-move poses. Only humans receive it, preserving CPU pace.
    drafting: kart.human && kart.finishTime === null && computeSlipstreamTarget(kart, state.karts, track.length),
  }));
  const landingBoosts = state.karts.map((kart, i) =>
    advanceKart(track, state, kart, normalizeInput(inputs[kart.id]), previous[i]!.drafting));
  collideKarts(track, state);
  const hasPit = track.def.surfaces.some(zone => zone.kind === 'pit');
  for (let i = 0; i < state.karts.length; i++) {
    const kart = state.karts[i]!;
    if (kart.airTime > 0) continue;
    const fall = track.def.physics !== undefined && kart.finishTime === null ?
      zoneAt(track, 'fall', kart.trackDistance, kart.lateralOffset) : undefined;
    if (fall) {
      const distance = respawnLapTracking(track, kart, previous[i]!, fall.respawnAt!);
      const sample = sampleTrack(track, distance);
      kart.x = sample.x;
      kart.y = sample.y;
      kart.z = sample.z;
      kart.heading = Math.atan2(sample.tx, sample.tz);
      kart.trackDistance = distance;
      kart.lateralOffset = 0;
      kart.speed = 0;
      kart.spinTime = 1.5;
      resetKartMechanics(kart);
      kart.steer = 0;
      kart.boostTime = 0;
      kart.driftTime = 0;
      kart.driftDirection = 0;
      kart.previousDrift = false;
      kart.hopTime = 0;
      kart.airTime = 0;
      kart.lastBand = -1;
      kart.hitCooldown = 0;
      state.events.push({ type: 'fall', kartId: kart.id });
      continue;
    }
    const from = previous[i]!.trackDistance;
    // A pit catches a grounded forward crossing of its entry, or a landing inside it; never "while inside",
    // so a kart stopped in the pit is not punished again. Jumping over it lands past `to`.
    if (hasPit && (previous[i]!.airTime === 0 ?
      crossedZone(track, 'pit', from, kart.trackDistance, kart.lateralOffset) :
      insideZone(track, 'pit', kart.trackDistance, kart.lateralOffset))) {
      kart.speed = Math.min(kart.speed, 3);
      kart.spinTime = 1.0;
      resetKartMechanics(kart);
      state.events.push({ type: 'hit', kartId: kart.id, value: 2 });
    } else if (landingBoosts[i]! > 0 && kart.spinTime === 0) {
      // The landing counts only after ground hazards and contact hits have been resolved.
      giveBoost(state, kart, landingBoosts[i]!, 3);
    }
    if (crossedZone(track, 'boost', from, kart.trackDistance, kart.lateralOffset)) giveBoost(state, kart, 0.5);
    if (kart.speed >= 10 && crossedZone(track, 'jump', from, kart.trackDistance, kart.lateralOffset)) {
      const jumpScale = clampTrait(track.def.traits?.jumpDurationScale, 0.8, 1.6);
      kart.airTime = (track.def.physics !== undefined ? jumpAt(track, kart.trackDistance).duration : JUMP_DURATION) * jumpScale;
      kart.driftTime = 0;
      kart.driftDirection = 0;
      kart.hopTime = 0;
    }
  }
  advanceItems(track, state, FIXED_DT);
  for (let i = 0; i < state.karts.length; i++) updateLapTracking(track, state, state.karts[i]!, previous[i]!);
  if (allRacersFinished(state) || getFinishTimeRemaining(state) === 0) {
    // Preserve null times: results distinguish a timeout from a human finish.
    state.phase = 'finished';
  }
}
