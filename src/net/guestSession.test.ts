import { describe, expect, it, vi } from 'vitest';
import { COURSE_FINGERPRINT, TRACK_IDS } from '../sim/tracks';
import { getAIInput } from '../sim/ai';
import { createRace, stepRace } from '../sim/race';
import type { InputFrame, RaceState } from '../sim/types';
import { packPong, TICK_MS, unpackClock } from './clock';
import { COURSE_GRACE_MS, GuestSession, LOBBY_TIMEOUT_MS } from './guestSession';
import { HostSession } from './hostSession';
import { InputBuffer, NEUTRAL_INPUT, quantizeInput, unpack } from './inputBuffer';
import type { InputPacket } from './inputBuffer';
import { interpolateState, MAX_EXTRAPOLATION_MS, respawnedBetween, SnapshotBuffer } from './interpolation';
import { MockTransport } from './mockTransport';
import type { MockTransportOptions } from './mockTransport';
import { Predictor } from './predictor';
import { encodeControlMessage, PacketKind, parseControlMessage, PROTOCOL_VERSION } from './protocol';
import type { ControlMessage } from './protocol';
import type { NetPhase, RosterPlayer } from './session';
import { decodeSnapshot, encodeSnapshot } from './snapshotCodec';
import type { Snapshot } from './snapshotCodec';
import type { PeerLink, Transport } from './transport';

const LONG_SEED = 92;
const HISTORY_SEEDS = [LONG_SEED, 7, 1234, 31, 211];
const inputs = (): InputFrame[] => Array.from({ length: 8 }, () => ({ ...NEUTRAL_INPUT }));
const roster: RosterPlayer[] = createRace(1).karts.map(kart => ({
  slot: kart.id, name: kart.id === 1 ? 'Guest' : kart.name, color: kart.color,
  kind: kart.id === 0 ? 'host' : kart.id === 1 ? 'guest' : 'cpu', connected: true,
}));

function snapshot(tick: number, hostTime: number, x: number, raceId = 1): Snapshot {
  const state = createRace(1);
  state.tick = tick;
  state.phase = 'racing';
  for (const kart of state.karts) Object.assign(kart, { x: x + kart.id, y: x * 2, z: 0, speed: 10, heading: Math.PI / 2 });
  return { state, hostTime, raceId, lastAppliedInput: inputs() };
}

/** Controllable wire peer for malformed messages and exact packet timing. */
async function setup(options: MockTransportOptions = {}, hostOffset = 0, autoWelcome = true) {
  const network = new MockTransport({ latencyMs: 0, ...options });
  const host = await network.host('AB2X');
  let link!: PeerLink;
  const controls: ControlMessage[] = [];
  const receivedInputs: InputPacket[] = [];
  const pingTimes: number[] = [];
  let answerPings = true;
  host.onJoin(peer => {
    link = peer;
    peer.onMessage((kind, data) => {
      if (kind === 'reliable') {
        const message = parseControlMessage(data);
        if (message) controls.push(message);
        if (message?.type === 'hello' && autoWelcome) peer.send('reliable', encodeControlMessage({
          type: 'welcome', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'meadow', slot: 1, roster, hostTime: network.now + hostOffset,
        }));
      } else {
        const clock = unpackClock(data);
        if (clock?.kind === PacketKind.PING) {
          pingTimes.push(clock.t0);
          if (answerPings) peer.send('unreliable', packPong(clock.t0, network.now + hostOffset));
        }
        const input = unpack(data);
        if (input) receivedInputs.push(input);
      }
    });
  });
  const guest = new GuestSession(network, { name: 'Guest', color: roster[1].color, now: () => network.now, prediction: false });
  const phases: NetPhase[] = [guest.phase];
  guest.onChange(() => phases.push(guest.phase));
  await guest.join('ab2x ');
  const send = (message: ControlMessage) => link.send('reliable', encodeControlMessage(message));
  const start = (raceId = 1, startAtHostTime = network.now + hostOffset, seed = 1) => {
    send({ type: 'race_start', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'meadow', raceId, seed, roster, startAtHostTime });
    network.advance(options.latencyMs ?? 0);
  };
  const sendSnapshot = (value: Snapshot) => link.send('unreliable',
    encodeSnapshot(value.state, value.raceId, value.hostTime, value.lastAppliedInput));
  const pump = (duration: number) => {
    const end = network.now + duration;
    while (network.now < end) { guest.frame(network.now); network.advance(Math.min(10, end - network.now)); }
    guest.frame(network.now);
  };
  return { network, host, guest, link, controls, receivedInputs, pingTimes, phases, send, start, sendSnapshot, pump,
    answerPings: (answer: boolean) => { answerPings = answer; } };
}

describe('SnapshotBuffer and interpolation', () => {
  it('interpolates every kart and the shortest heading arc, retaining earlier timers', () => {
    const from = snapshot(3, 1000, 0);
    const to = snapshot(6, 1050, 10);
    for (const kart of from.state.karts) Object.assign(kart, {
      heading: Math.PI - 0.1, speed: 5, driftTime: 2, boostTime: 0.8, spinTime: 0.3,
      effects: { ...kart.effects, auraTime: 3 },
    });
    for (const kart of to.state.karts) Object.assign(kart, { heading: -Math.PI + 0.1, speed: 20, driftTime: 0 });
    const view = interpolateState(from, to, 1025);
    for (const kart of view.karts) {
      expect(kart.x).toBeCloseTo(5 + kart.id);
      expect(kart.y).toBeCloseTo(10);
      expect(kart.heading).toBeCloseTo(Math.PI);
      expect(kart.speed).toBe(5);
      expect(kart.driftTime).toBe(2);
      expect(kart.boostTime).toBe(0.8);
      expect(kart.spinTime).toBe(0.3);
      expect(kart.effects.auraTime).toBe(3);
    }
    expect(to.state.karts[0].x).toBe(10);
    view.karts[0].effects.auraTime = 42;
    expect(from.state.karts[0].effects.auraTime).toBe(3);
  });

  it('extrapolates for at most 100ms, then freezes without mutating snapshots', () => {
    const buffer = new SnapshotBuffer();
    expect(buffer.sample(0)).toBeNull();
    const value = snapshot(3, 1000, 0);
    expect(buffer.push(value)).toBe(true);
    value.state.karts[0].x = 999;
    expect(buffer.sample(900)!.karts[0].x).toBe(0);
    expect(buffer.sample(1050)!.karts[0].x).toBeCloseTo(0.5);
    const frozen = buffer.sample(1100)!;
    expect(frozen.karts[0].x).toBeCloseTo(1);
    expect(buffer.sample(10_000)).toEqual(frozen);
    frozen.karts[0].x = 777;
    expect(buffer.sample(1100)!.karts[0].x).toBeCloseTo(1);
  });

  it('matches entity IDs despite reordering, shows new entities, and holds traps', () => {
    const from = snapshot(3, 1000, 0);
    const to = snapshot(6, 1050, 0);
    const bolt = { kind: 'bolt' as const, id: 1000, ownerId: 0, x: 0, y: 0, z: 0, heading: 0, life: 3, bounces: 0 };
    from.state.projectiles = [bolt, { ...bolt, id: 1001, x: 30 }];
    to.state.projectiles = [{ ...bolt, id: 1002, x: 50 }, { ...bolt, id: 1001, x: 40 }, { ...bolt, x: 10 }];
    from.state.traps = [{ kind: 'trap', id: 1003, ownerId: 0, x: 0, y: 0, z: 0, heading: 0, life: 3, age: 1 }];
    to.state.traps = [{ ...from.state.traps[0], x: 4 }];
    const view = interpolateState(from, to, 1025);
    expect(view.projectiles.map(entity => entity.x)).toEqual([50, 35, 5]);
    expect(view.traps[0].x).toBe(2);
    const extrapolated = interpolateState(from, to, 1200);
    expect(extrapolated.projectiles.map(entity => entity.x)).toEqual([50, 60, 30]);
    expect(extrapolated.traps[0].x).toBe(4);
  });

  it('rejects stale ticks/races/timestamps and bounds one second of history', () => {
    const buffer = new SnapshotBuffer();
    expect(buffer.push(snapshot(3, 1000, 0))).toBe(true);
    expect(buffer.push(snapshot(3, 1050, 100))).toBe(false);
    expect(buffer.push(snapshot(2, 1050, 100))).toBe(false);
    expect(buffer.push(snapshot(6, 1050, 100, 2))).toBe(false);
    expect(buffer.push(snapshot(6, 999, 100))).toBe(false);
    for (let i = 2; i <= 100; i++) buffer.push(snapshot(i * 3, 1000 + i * 50, i));
    expect(buffer.size).toBeLessThanOrEqual(22);
    buffer.clear();
    expect(buffer.size).toBe(0);
    expect(buffer.push(snapshot(0, 0, 0, 2))).toBe(true);
  });

  it('accepts increasing ticks with equal timestamps without dividing by zero', () => {
    const buffer = new SnapshotBuffer();
    buffer.push(snapshot(3, 100, 0));
    buffer.push(snapshot(6, 100, 5));
    expect(buffer.sample(100)!.karts[0].x).toBe(5);
    expect(buffer.sample(150)!.karts[0].x).toBeCloseTo(5.5);
  });

  it('clamps render time monotonically and resets it for a new race', () => {
    const buffer = new SnapshotBuffer();
    buffer.push(snapshot(3, 1000, 0));
    buffer.push(snapshot(6, 1050, 10));
    expect(buffer.sample(1025)!.karts[0].x).toBe(5);
    expect(buffer.sample(1010)!.karts[0].x).toBe(5);
    expect(buffer.sample(1040)!.karts[0].x).toBe(8);
    expect(buffer.sample(NaN)).toBeNull();
    buffer.clear();
    buffer.push(snapshot(3, 50, 0, 2));
    buffer.push(snapshot(6, 100, 10, 2));
    expect(buffer.sample(75)!.karts[0].x).toBe(5);
  });

  it('uses the latest HUD state and immediately adds new entity IDs while delaying poses', () => {
    const buffer = new SnapshotBuffer();
    buffer.push(snapshot(3, 100, 0));
    buffer.push(snapshot(6, 150, 10));
    const latest = snapshot(9, 200, 20);
    latest.state.karts[1].lap = 2;
    latest.state.karts[1].item = 'tripleDash';
    latest.state.karts[1].effects.charges = 3;
    latest.state.projectiles.push({ kind: 'bolt', id: 1000, ownerId: 1, x: 42, y: 0, z: 0, heading: 0, life: 3, bounces: 0 });
    buffer.push(latest);
    const view = buffer.sample(125)!;
    expect(view.tick).toBe(9);
    expect(view.karts[1].x).toBeCloseTo(6);
    expect(view.karts[1].lap).toBe(2);
    expect(view.karts[1].item).toBe('tripleDash');
    expect(view.karts[1].effects.charges).toBe(3);
    expect(view.projectiles[0].x).toBe(42);
  });

  it('extrapolates rates over the tick gap when a slow host sends two snapshots 0.3 ms apart', () => {
    // At host <= 15 fps one rAF steps several ticks and sends two snapshots almost together;
    // dividing by that wall gap extrapolated ~166 times too far.
    const from = snapshot(9, 1000, 0);
    const to = snapshot(12, 1000.3, 0);
    for (const [value, heading, y] of [[from, 0, 0], [to, 0.05, 0.1]] as const) {
      for (const kart of value.state.karts) Object.assign(kart, { x: 0, y, z: 0, speed: 30, heading, driftTime: 0 });
      value.state.projectiles = [{ kind: 'bolt', id: 1000, ownerId: 0, x: heading * 20, y: 0, z: heading * 10,
        heading: 0, life: 3, bounces: 1 }];
    }
    const view = interpolateState(from, to, 1050);
    const seconds = (1050 - 1000.3) / 1000;
    for (const kart of view.karts) {
      const advance = Math.hypot(kart.x, kart.z);
      expect(advance).toBeLessThanOrEqual(30 * 0.05);
      expect(Math.abs(advance - 30 * seconds)).toBeLessThanOrEqual(30 * seconds * 0.01);
      // The arc's chord points half the extrapolated turn past the last heading.
      expect(Math.abs(Math.atan2(kart.x, kart.z) - 0.05)).toBeLessThanOrEqual(0.05);
      expect(kart.y - 0.1).toBeGreaterThan(0);
      expect(kart.y - 0.1).toBeLessThanOrEqual(0.1);
    }
    const [bolt] = view.projectiles;
    const step = Math.hypot(1, 0.5);
    expect(Math.hypot(bolt.x - 1, bolt.z - 0.5)).toBeLessThanOrEqual(step * 1.0);
    expect(Math.hypot(bolt.x - 1, bolt.z - 0.5)).toBeGreaterThan(step * 0.99);
  });
});

describe('GuestSession', () => {
  it.each([1, 2, 3])('uses welcome and lobby course laps %i for race creation and rematches', async laps => {
    const h = await setup({}, 0, false);
    try {
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, trackId: 'meadow', laps: 1 });
      h.network.advance(0);
      expect(h.guest.laps).toBe(3);
      h.send({ type: 'welcome', cpuLevel: 'normal', cpuFill: true, items: true, trackId: 'meadow', laps, slot: 1, roster, hostTime: 0 });
      h.network.advance(0);
      expect(h.guest.laps).toBe(laps);
      const changed = vi.fn();
      h.guest.onChange(changed);
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, trackId: 'canyon', laps: 2 });
      h.network.advance(0);
      expect(h.guest.laps).toBe(2);
      expect(changed).toHaveBeenCalledOnce();
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, trackId: 'canyon', laps });
      h.network.advance(0);
      const start = { type: 'race_start', cpuLevel: 'normal', cpuFill: true, items: true, trackId: 'canyon', laps, seed: 42, raceId: 1, roster, startAtHostTime: 0 } as const;
      h.send(start);
      h.network.advance(0);
      expect(h.guest.frame()!.state.laps).toBe(laps);
      h.send({ type: 'return_lobby' });
      h.network.advance(0);
      expect(h.guest.laps).toBe(laps);
      h.send({ ...start, raceId: 2 });
      h.network.advance(0);
      expect(h.guest.frame()!.state.laps).toBe(laps);
    } finally { h.host.close(); }
  });

  it.each(TRACK_IDS)('uses %s from welcome and course updates for race creation and rematches', async trackId => {
    const h = await setup({}, 0, false);
    try {
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'neon' });
      h.network.advance(0);
      expect(h.guest.phase).toBe('connecting');
      expect(h.guest.course).toBe('meadow');
      h.send({ type: 'welcome', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, slot: 1, roster, hostTime: 0, trackId });
      h.network.advance(0);
      expect(h.guest.course).toBe(trackId);
      const changed = vi.fn();
      h.guest.onChange(changed);
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'snowpeak' });
      h.network.advance(0);
      expect(h.guest.course).toBe('snowpeak');
      expect(changed).toHaveBeenCalledOnce();
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId });
      h.network.advance(0);
      const start = { type: 'race_start', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId, seed: 42, raceId: 1, roster, startAtHostTime: 0 } as const;
      h.send(start);
      h.network.advance(0);
      expect(h.guest.phase).toBe('countdown');
      expect(h.guest.frame()!.state).toEqual(createRace(42, { trackId, racers: roster.map(player => ({
        name: player.name, color: player.color, human: player.kind !== 'cpu',
      })) }));
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: trackId === 'neon' ? 'canyon' : 'neon' });
      h.network.advance(0);
      expect(h.guest.course).toBe(trackId);
      const airborne = snapshot(3, 50, 1);
      airborne.state.trackId = trackId;
      airborne.state.karts[1].airTime = 0.8;
      h.sendSnapshot(airborne);
      h.network.advance(150);
      expect(h.guest.frame()!.state).toMatchObject({ trackId, karts: expect.arrayContaining([
        expect.objectContaining({ id: 1, airTime: 0.8 }),
      ]) });
      h.send({ type: 'return_lobby' });
      h.network.advance(0);
      expect(h.guest.course).toBe(trackId);
      h.send({ ...start, raceId: 2 });
      h.network.advance(0);
      expect(h.guest.frame()!.state.trackId).toBe(trackId);
    } finally { h.host.close(); }
  });

  it('ignores starts and results for a different course, plus unknown or extra course fields', async () => {
    const h = await setup();
    try {
      h.network.advance(0);
      h.send({ type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'canyon' });
      h.network.advance(0);
      const start = { type: 'race_start', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'neon', seed: 42, raceId: 1, roster, startAtHostTime: 0 } as const;
      h.send(start);
      for (const message of [
        { type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'unknown' }, { type: 'course', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'neon', extra: true },
        { ...start, trackId: 'unknown' }, { ...start, trackId: 'canyon', extra: true },
      ]) h.link.send('reliable', JSON.stringify(message));
      h.network.advance(0);
      expect(h.guest.course).toBe('canyon');
      expect(h.guest.phase).toBe('lobby');
      expect(h.guest.frame()).toBeNull();
      h.send({ ...start, trackId: 'canyon' });
      h.network.advance(0);
      expect(h.guest.phase).toBe('countdown');
      h.send({ type: 'race_end', raceId: 1, finalState: createRace(42, { trackId: 'neon' }) });
      h.network.advance(0);
      expect(h.guest.phase).toBe('countdown');
      expect(h.guest.finalState).toBeNull();
      expect(h.guest.frame()!.state.trackId).toBe('canyon');
    } finally { h.host.close(); }
  });

  it('observes connection, welcome, lobby, countdown, racing and reliable results via NetPhase', async () => {
    const h = await setup();
    expect(h.guest.phase).toBe('connecting');
    h.network.advance(0);
    expect(h.controls[0]).toEqual({ type: 'hello', protocol: PROTOCOL_VERSION, course: COURSE_FINGERPRINT, name: 'Guest', color: roster[1].color });
    expect(h.guest.phase).toBe('lobby');
    expect(h.guest.roster).toEqual({ roomCode: 'AB2X', localSlot: 1, players: roster });
    h.start();
    expect(h.guest.phase).toBe('countdown');
    const value = snapshot(3, 50, 1);
    h.sendSnapshot(value);
    h.network.advance(50);
    expect(h.guest.phase).toBe('racing');
    value.state.phase = 'finished';
    value.state.tick = 6;
    value.hostTime = 100;
    h.sendSnapshot(value);
    h.network.advance(50);
    expect(h.guest.phase).toBe('racing');
    value.state.karts[1].lapTimes = [30.123456789];
    h.send({ type: 'race_end', raceId: 1, finalState: value.state });
    h.network.advance(0);
    expect(h.guest.phase).toBe('results');
    expect(h.guest.frame()!.state).toEqual(value.state);
    expect(h.guest.finalState).toEqual(value.state);
    h.pump(6000);
    expect(h.guest.phase).toBe('results');
    h.send({ type: 'return_lobby' });
    h.network.advance(0);
    expect(h.guest.phase).toBe('lobby');
    expect(h.guest.frame()).toBeNull();
    expect(h.phases).toEqual(['idle', 'connecting', 'lobby', 'countdown', 'racing', 'results', 'lobby']);
  });

  it('frame delays all kart poses by 100ms including the local player and avoids double interpolation', async () => {
    const h = await setup({}, 5000);
    h.pump(500);
    expect(h.guest.offset).toBeCloseTo(5000);
    h.start(1, 5000);
    const from = snapshot(27, 5450, 0);
    const to = snapshot(30, 5500, 10);
    h.sendSnapshot(from);
    h.sendSnapshot(to);
    h.network.advance(0);
    h.network.advance(75);
    const frame = h.guest.frame(h.network.now)!;
    for (const kart of frame.state.karts) {
      expect(kart.x).toBeCloseTo(5 + kart.id);
      expect(frame.previous.karts[kart.id]).toEqual({ x: kart.x, y: kart.y, z: kart.z, heading: kart.heading });
    }
    expect(frame.alpha).toBe(1);
    h.network.advance(75);
    expect(h.guest.frame()!.state.karts[1].x).toBeCloseTo(11.5);
    h.network.advance(50);
    expect(h.guest.frame()!.state.karts[1].x).toBeCloseTo(12);
    h.network.advance(900);
    expect(h.guest.frame()!.state.karts[1].x).toBeCloseTo(12);
  });

  it.each([0, 60, 150])('sends 60 input packets per second at %ims one-way latency with RTT-dependent lead', async latencyMs => {
    const h = await setup({ latencyMs }, 5000);
    h.pump(1800);
    expect(h.guest.rtt).toBeCloseTo(latencyMs * 2);
    expect(h.guest.lead).toBe(Math.ceil(latencyMs / TICK_MS) + 2);
    const startedAt = h.network.now;
    h.start();
    const publish = () => {
      const tick = Math.floor((h.network.now - startedAt) / TICK_MS);
      h.sendSnapshot(snapshot(tick, startedAt + tick * TICK_MS + 5000, 0));
    };
    // Warm the real 20Hz snapshot cadence before measuring one second of input.
    for (let tick = 1; tick <= 30; tick++) {
      h.network.advance(TICK_MS);
      if (tick % 3 === 0) publish();
    }
    const firstTime = h.network.now;
    const expectedTick = Math.ceil((firstTime - startedAt) / TICK_MS) + h.guest.lead;
    const input: InputFrame = { steer: 0.3, throttle: 0.7, brake: false, drift: true, useItem: true };
    for (let i = 0; i < 60; i++) {
      h.guest.tick({ ...input, useItem: i === 0 });
      h.network.advance(TICK_MS);
      if ((i + 1) % 3 === 0) publish();
    }
    h.network.advance(latencyMs);
    expect(h.receivedInputs).toHaveLength(60);
    expect(h.receivedInputs[0].latestTick).toBe(expectedTick);
    expect(h.receivedInputs[59].latestTick).toBe(expectedTick + 59);
    expect(h.receivedInputs.every(packet => packet.slot === 1 && packet.raceId === 1)).toBe(true);
    expect(h.receivedInputs[3].frames.map(frame => frame.useItem)).toEqual([false, false, false, true]);
    expect(h.receivedInputs[59].frames[0].steer).toBeCloseTo(Math.round(0.3 * 127) / 127);
    expect(h.network.now - firstTime - latencyMs).toBeCloseTo(1000);
  });

  it('uses one clock for ping samples and expiry when frame timestamps lag callbacks', async () => {
    const h = await setup({ latencyMs: 60 }, 9000);
    for (let i = 0; i < 180; i++) {
      h.network.advance(10);
      h.guest.frame(Math.max(0, h.network.now - 50));
    }
    expect(h.guest.rtt).toBeCloseTo(120);
    expect(h.guest.offset).toBeCloseTo(9000);
    expect(h.pingTimes.slice(0, 5)).toEqual([0, 100, 200, 300, 400]);
    expect(h.pingTimes[5]).toBe(900);
  });

  it('adapts lead when old RTT samples expire and fresh probes take longer', async () => {
    const h = await setup();
    h.pump(500);
    expect(h.guest.lead).toBe(2);
    h.answerPings(false);
    // Slower but live pongs keep the lobby connected as the faster samples age out.
    for (let i = 0; i < 23; i++) {
      const previousPing = h.pingTimes.at(-1);
      while (h.pingTimes.at(-1) === previousPing) h.pump(10);
      const pingAt = h.pingTimes.at(-1)!;
      h.network.advance(120 - (h.network.now - pingAt));
      h.link.send('unreliable', packPong(pingAt, pingAt + 60));
      h.network.advance(0);
    }
    expect(h.guest.phase).toBe('lobby');
    expect(h.guest.rtt).toBe(120);
    expect(h.guest.lead).toBe(6);
    // Unsolicited pongs cannot manufacture an RTT estimate.
    h.link.send('unreliable', packPong(h.network.now - 10, h.network.now - 5));
    h.network.advance(0);
    expect(h.guest.rtt).toBe(120);
  });

  it('sends strictly increasing destinations that the host InputBuffer accepts during correction', async () => {
    const h = await setup();
    h.pump(500);
    h.start();
    h.guest.tick({ ...NEUTRAL_INPUT, throttle: 1 });
    h.network.advance(0);
    const first = h.receivedInputs.at(-1)!.latestTick;
    const buffer = new InputBuffer({ slot: 1, raceId: 1 });
    expect(buffer.receive(h.receivedInputs.at(-1)!, 0)).toBe(true);
    h.network.advance(100);
    h.guest.tick({ ...NEUTRAL_INPUT, throttle: 1, useItem: true });
    h.network.advance(0);
    const second = h.receivedInputs.at(-1)!;
    expect(second.latestTick).toBe(first + 2);
    expect(second.frames.map(input => input.useItem)).toEqual([true, true, false]);
    expect(buffer.receive(second, 0)).toBe(true);
    // A host resume reanchors its tick. Skipping a send must not lose an item pulse.
    h.sendSnapshot(snapshot(1, h.network.now, 0));
    h.network.advance(0);
    h.guest.tick({ ...NEUTRAL_INPUT, throttle: 1, useItem: true });
    h.network.advance(0);
    for (let tick = 2; tick <= 6; tick++) {
      h.network.advance(TICK_MS);
      h.sendSnapshot(snapshot(tick, h.network.now, 0));
      h.network.advance(0);
      h.guest.tick({ ...NEUTRAL_INPUT, throttle: 1 });
      h.network.advance(0);
    }
    let previous = second.latestTick;
    for (const packet of h.receivedInputs.slice(2)) {
      expect(packet.latestTick).toBeGreaterThan(previous);
      expect(buffer.receive(packet, 1)).toBe(true);
      previous = packet.latestTick;
    }
    expect(h.receivedInputs[2].frames[0].useItem).toBe(true);
    expect(h.receivedInputs.at(-1)!.frames[0].useItem).toBe(false);
  });

  it('immediately reanchors a guest that falls far behind without relabelling old history', async () => {
    const h = await setup();
    h.pump(500);
    h.start();
    h.guest.tick({ ...NEUTRAL_INPUT, useItem: true });
    h.network.advance(0);
    h.network.advance(2000);
    h.sendSnapshot(snapshot(120, h.network.now, 0));
    h.network.advance(0);
    h.guest.tick({ ...NEUTRAL_INPUT, throttle: 1 });
    h.network.advance(0);
    const packet = h.receivedInputs.at(-1)!;
    expect(packet.latestTick).toBe(120 + h.guest.lead);
    expect(packet.frames).toEqual([{ ...NEUTRAL_INPUT, throttle: 1 }]);
    const buffer = new InputBuffer({ slot: 1, raceId: 1 });
    expect(buffer.receive(h.receivedInputs[0], 0)).toBe(true);
    expect(buffer.receive(packet, 120)).toBe(true);
    expect(buffer.get(packet.latestTick).throttle).toBe(1);
  });

  it.each([NaN, Infinity, -Infinity, 2])('sends neutral input for an invalid axis (%s)', async steer => {
    const h = await setup();
    h.network.advance(0);
    h.start();
    expect(() => h.guest.tick({ ...NEUTRAL_INPUT, steer, throttle: 1, useItem: true })).not.toThrow();
    h.network.advance(0);
    expect(h.receivedInputs.at(-1)!.frames).toEqual([{ ...NEUTRAL_INPUT }]);
  });

  it('does not rewind poses when clock sync replaces a larger fallback offset', async () => {
    const h = await setup({}, 1000);
    h.answerPings(false);
    h.network.advance(0);
    h.start(1, 1000);
    h.network.advance(400);
    h.sendSnapshot(snapshot(21, 1350, 0));
    h.sendSnapshot(snapshot(24, 1400, 10));
    h.network.advance(0);
    h.network.advance(80);
    const before = h.guest.frame()!.state.karts[1].x;
    for (let i = 0; i < 3; i++) {
      const previousPing = h.pingTimes.at(-1);
      while (h.pingTimes.at(-1) === previousPing) h.pump(10);
      const t0 = h.pingTimes.at(-1)!;
      h.link.send('unreliable', packPong(t0, (t0 + h.network.now) / 2 + 500));
      h.network.advance(0);
    }
    expect(h.guest.offset).toBeCloseTo(500);
    const after = h.guest.frame()!.state.karts[1].x;
    expect(after).toBeGreaterThanOrEqual(before);
    expect(h.guest.frame(h.network.now - 100)!.state.karts[1].x).toBe(after);
  });

  it('flags 1.5s of snapshot silence, clears on recovery, and closes at 5s despite pongs', async () => {
    const h = await setup();
    h.network.advance(0);
    h.start();
    h.pump(1490);
    expect(h.guest.stalled).toBe(false);
    h.pump(10);
    expect(h.guest.stalled).toBe(true);
    h.sendSnapshot(snapshot(3, 1500, 0));
    h.network.advance(0);
    expect(h.guest.stalled).toBe(false);
    h.pump(4990);
    expect(h.guest.phase).toBe('racing');
    h.pump(10);
    expect(h.guest.phase).toBe('closed');
    expect(h.guest.reason).toBe('host_lost');
    expect(h.guest.frame()).toBeNull();
  });

  it('does not count a scheduled start or an idle lobby as a snapshot outage', async () => {
    const h = await setup();
    h.pump(6000);
    expect(h.guest.phase).toBe('lobby');
    h.start(1, h.network.now + 3000);
    h.pump(3000);
    expect(h.guest.stalled).toBe(false);
    h.guest.tick({ ...NEUTRAL_INPUT });
    h.network.advance(0);
    expect(h.receivedInputs).toHaveLength(1);
    h.pump(1490);
    expect(h.guest.stalled).toBe(false);
    h.pump(10);
    expect(h.guest.stalled).toBe(true);
  });

  it.each(['link', 'host_closed'] as const)('reports host_lost on %s immediately', async kind => {
    const h = await setup();
    h.network.advance(0);
    if (kind === 'link') h.link.close();
    else { h.send({ type: 'host_closed' }); h.network.advance(0); }
    expect(h.guest.phase).toBe('closed');
    expect(h.guest.reason).toBe('host_lost');
  });

  it.each(['lobby', 'results'] as const)('closes %s after 5s without valid pongs', async phase => {
    const h = await setup();
    h.pump(500);
    if (phase === 'results') {
      h.start();
      const final = snapshot(3, h.network.now, 0).state;
      final.phase = 'finished';
      h.send({ type: 'race_end', raceId: 1, finalState: final });
      h.network.advance(0);
    }
    // The last valid pong was at 400ms; in results the reliable race_end at 500ms is the last host message.
    // Unsolicited pongs are not liveness evidence.
    h.answerPings(false);
    h.pump(phase === 'results' ? 4990 : 4890);
    h.link.send('unreliable', packPong(123, h.network.now));
    h.network.advance(0);
    expect(h.guest.phase).toBe(phase);
    h.pump(10);
    expect(h.guest.phase).toBe('closed');
    expect(h.guest.reason).toBe('host_lost');
  });

  it('discards wrong race IDs, old snapshot/event ticks and old reliable race ends after rematch', async () => {
    const h = await setup();
    h.pump(500);
    h.start(1, 0);
    h.sendSnapshot(snapshot(30, 500, 5));
    h.network.advance(0);
    const final = snapshot(30, 500, 5).state;
    final.phase = 'finished';
    h.send({ type: 'race_end', raceId: 1, finalState: final });
    h.send({ type: 'return_lobby' });
    h.network.advance(0);
    h.start(2, 500);
    h.network.advance(50);
    const nextLap = snapshot(3, 550, 10, 2);
    nextLap.state.karts[1].lap = 1;
    nextLap.state.karts[1].lapStartTime = 30;
    h.sendSnapshot(nextLap);
    h.network.advance(0);
    h.sendSnapshot(snapshot(90, 600, 999, 1));
    h.sendSnapshot(snapshot(2, 600, 999, 2));
    h.sendSnapshot(snapshot(3, 600, 999, 2));
    h.sendSnapshot(snapshot(6, 549, 999, 2));
    h.send({ type: 'race_end', raceId: 1, finalState: final });
    h.send({ type: 'events', raceId: 1, tick: 100, events: [{ type: 'lap', kartId: 1, value: 99 }] });
    h.send({ type: 'events', raceId: 2, tick: 6, events: [{ type: 'lap', kartId: 1, value: 1 }] });
    h.send({ type: 'events', raceId: 2, tick: 3, events: [{ type: 'lap', kartId: 1, value: 99 }] });
    h.send({ type: 'events', raceId: 2, tick: 6, events: [{ type: 'use', kartId: 2 }] });
    h.network.advance(100);
    const frame = h.guest.frame()!;
    expect(h.guest.phase).toBe('racing');
    expect(frame.state.tick).toBe(3);
    expect(frame.state.karts[1].x).toBeCloseTo(11);
    expect(frame.state.karts[1].lapTimes).toEqual([30]);
    expect(frame.state.events).toEqual([{ type: 'lap', kartId: 1, value: 1 }, { type: 'use', kartId: 2 }]);
    expect(h.guest.frame()!.state.events).toEqual([]);
    h.pump(4900);
    expect(h.guest.reason).toBe('host_lost');
  });

  it('validates controls, profiles and join failures without leaking malformed packets', async () => {
    const h = await setup();
    h.network.advance(0);
    expect(h.guest.updateProfile('', 0)).toBe(false);
    expect(h.guest.updateProfile('New name', 0xff00ff)).toBe(true);
    h.link.send('reliable', '{not json');
    h.link.send('unreliable', new ArrayBuffer(1));
    h.link.send('reliable', JSON.stringify({ type: 'race_start', cpuLevel: 'normal', cpuFill: true, items: true, laps: 3, trackId: 'meadow', raceId: -1 }));
    h.network.advance(0);
    expect(h.guest.phase).toBe('lobby');
    expect(h.controls.at(-1)).toEqual({ type: 'profile', name: 'New name', color: 0xff00ff });
    const unknown = new GuestSession(h.network, { now: () => h.network.now, prediction: false });
    await unknown.join('ZZZZ');
    expect(unknown.phase).toBe('closed');
    expect(unknown.reason).toBe('room_not_found');
  });

  it('ignores undecodable snapshots during a race without refreshing the silence timer', async () => {
    const h = await setup();
    h.network.advance(0);
    h.start();
    h.sendSnapshot(snapshot(3, 50, 5));
    h.network.advance(50);
    const value = snapshot(6, 100, 999);
    const valid = encodeSnapshot(value.state, value.raceId, value.hostTime, value.lastAppliedInput);
    const corrupt = valid.slice(0);
    new DataView(corrupt).setFloat64(6, NaN, true);
    for (const data of [new ArrayBuffer(1), valid.slice(0, -1), corrupt]) {
      expect(decodeSnapshot(data, value.state)).toBeNull();
      h.link.send('unreliable', data);
    }
    expect(() => h.network.advance(0)).not.toThrow();
    h.pump(1450);
    expect(h.guest.phase).toBe('racing');
    expect(h.guest.frame()!.state.tick).toBe(3);
    expect(h.guest.stalled).toBe(true);
    h.pump(3500);
    expect(h.guest.reason).toBe('host_lost');
  });

  it.each(['version', 'full', 'in_race', 'bad_name'] as const)('exposes rejection reason %s', async reason => {
    const h = await setup({}, 0, false);
    h.send({ type: 'reject', reason });
    h.network.advance(0);
    expect(h.guest.phase).toBe('closed');
    expect(h.guest.reason).toBe(reason);
  });

  it('times out a missing welcome and ignores a link arriving after explicit leave', async () => {
    const h = await setup({}, 0, false);
    h.pump(5000);
    expect(h.guest.reason).toBe('timeout');
    let resolve!: (link: PeerLink) => void;
    const delayed: Transport = { host: code => h.network.host(code), join: () => new Promise(done => { resolve = done; }) };
    const guest = new GuestSession(delayed, { now: () => h.network.now, prediction: false });
    const joining = guest.join('AB2X');
    guest.close();
    const link = await h.network.join('AB2X');
    let closed = false;
    link.onClose(() => { closed = true; });
    resolve(link);
    await joining;
    expect(guest.phase).toBe('closed');
    expect(guest.reason).toBe('left');
    expect(closed).toBe(true);
  });

  it('starts the welcome timeout once the link is up, not while the transport is still connecting', async () => {
    const h = await setup();
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    // Broker and ICE have their own transport timeouts; a slow main thread can stretch them past 5 s.
    const slow: Transport = { host: code => h.network.host(code), join: async code => { await gate; return h.network.join(code); } };
    const guest = new GuestSession(slow, { now: () => h.network.now, prediction: false });
    const joining = guest.join('AB2X');
    for (let i = 0; i < 60; i++) { guest.frame(h.network.now); h.network.advance(100); }
    expect(guest.phase).toBe('connecting');
    release();
    await joining;
    h.network.advance(0);
    guest.frame(h.network.now);
    expect(guest.phase).toBe('lobby');
  });

  it('resets clocks, input history and race IDs when rejoining, and isolates read-only views', async () => {
    const h = await setup();
    h.pump(500);
    h.start(5);
    h.guest.tick({ ...NEUTRAL_INPUT, useItem: true });
    h.network.advance(0);
    h.guest.close();
    expect(h.guest.reason).toBe('left');
    expect(h.guest.frame()).toBeNull();
    h.network.advance(100);
    await h.guest.join('AB2X');
    h.network.advance(0);
    expect(h.guest.phase).toBe('lobby');
    expect(h.guest.reason).toBeNull();
    const view = h.guest.roster;
    (view.players[1] as RosterPlayer).name = 'Modified';
    expect(h.guest.roster.players[1].name).toBe('Guest');
    h.start(1);
    h.guest.tick({ ...NEUTRAL_INPUT });
    h.network.advance(0);
    expect(h.receivedInputs.at(-1)!.frames).toEqual([{ ...NEUTRAL_INPUT }]);
  });

  it('allows host cancellation to lobby but rejects delayed starts from an earlier race', async () => {
    const h = await setup();
    h.network.advance(0);
    h.start(2);
    h.send({ type: 'return_lobby' });
    h.network.advance(0);
    expect(h.guest.phase).toBe('lobby');
    h.start(1);
    expect(h.guest.phase).toBe('lobby');
    h.start(2);
    expect(h.guest.phase).toBe('lobby');
    h.start(3);
    expect(h.guest.phase).toBe('countdown');
  });

  it('recovers lap durations from snapshot timestamps regardless of event arrival order', async () => {
    const h = await setup();
    h.network.advance(0);
    h.start();
    h.send({ type: 'events', raceId: 1, tick: 3, events: [{ type: 'lap', kartId: 1, value: 1 }] });
    h.network.advance(0);
    expect(h.guest.frame()!.state.karts[1].lapTimes).toEqual([]);
    const firstLap = snapshot(3, 50, 0);
    Object.assign(firstLap.state.karts[1], { lap: 1, lapStartTime: 30.25 });
    h.sendSnapshot(firstLap);
    h.network.advance(50);
    expect(h.guest.frame()!.state.karts[1].lapTimes).toEqual([30.25]);
    const secondLap = snapshot(6, 100, 0);
    Object.assign(secondLap.state.karts[1], { lap: 2, lapStartTime: 60.5 });
    h.sendSnapshot(secondLap);
    h.network.advance(50);
    h.send({ type: 'events', raceId: 1, tick: 6, events: [{ type: 'lap', kartId: 1, value: 2 }] });
    h.network.advance(0);
    expect(h.guest.frame()!.state.karts[1].lapTimes).toEqual([30.25, 30.25]);
  });

  it('delivers final reliable events once when race_end arrives before the next render', async () => {
    const h = await setup();
    h.network.advance(0);
    h.start();
    const final = snapshot(600, 10_000, 0).state;
    final.phase = 'finished';
    final.events = [{ type: 'finish', kartId: 1, value: 70.25 }];
    h.send({ type: 'events', raceId: 1, tick: 600, events: final.events });
    h.send({ type: 'race_end', raceId: 1, finalState: final });
    h.network.advance(0);
    expect(h.guest.frame()!.state.events).toEqual(final.events);
    expect(h.guest.frame()!.state.events).toEqual([]);
    const copy = h.guest.finalState!;
    copy.karts[1].lapTimes.push(99);
    expect(h.guest.finalState).toEqual(final);
  });
});

describe('HostSession integration', () => {
  it.each([500, 2000].flatMap(pauseMs => [0, 60].flatMap(latencyMs =>
    ['pause', 'recovery'].map(pulse => ({ pauseMs, latencyMs, pulse })))))
  ('recovers input and uses an item once after $pauseMs ms pause, latency $latencyMs, pulse in $pulse', async ({ pauseMs, latencyMs, pulse }) => {
    const network = new MockTransport({ latencyMs });
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now });
    const guest = new GuestSession(network, { now: () => network.now, prediction: false });
    const receive = vi.spyOn(InputBuffer.prototype, 'receive');
    try {
      await guest.join('AB2X');
      for (let i = 0; i < 200; i++) { host.frame(); guest.frame(); network.advance(10); }
      const state = host.startRace(431);
      network.advance(host.startAtHostTime - network.now);
      const step = (input: InputFrame) => {
        guest.tick(input);
        network.advance(TICK_MS);
        const applied = state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id));
        stepRace(state, applied);
        host.afterTick(state);
        guest.frame();
        return applied[1];
      };
      for (let i = 0; i < 210; i++) step({ ...NEUTRAL_INPUT });
      expect(state.phase).toBe('racing');
      state.karts[1].item = 'tripleDash';
      state.karts[1].effects.charges = 3;
      const pauseTicks = Math.round(pauseMs / TICK_MS);
      for (let i = 0; i < pauseTicks; i++) {
        guest.tick({ ...NEUTRAL_INPUT, useItem: pulse === 'pause' && i === pauseTicks - 1 });
        // The host still receives packets, but its simulation and snapshots stop.
        network.advance(TICK_MS);
      }
      let firstApplied = Infinity;
      let firstUse = Infinity;
      let uses = 0;
      const recoveryPulseTick = 4 + Math.ceil(latencyMs / TICK_MS);
      for (let tick = 1; tick <= 90; tick++) {
        const applied = step({ ...NEUTRAL_INPUT, throttle: 1,
          useItem: pulse === 'recovery' && tick === recoveryPulseTick });
        if (applied.throttle === 1) firstApplied = Math.min(firstApplied, tick);
        for (const event of state.events) if (event.type === 'use' && event.kartId === 1) {
          uses++;
          firstUse = Math.min(firstUse, tick);
        }
      }
      // Bound recovery by snapshot transit plus two snapshot periods and one send.
      const recoveryLimit = guest.lead + Math.ceil(latencyMs / TICK_MS) + 7;
      expect(firstApplied).toBeLessThanOrEqual(recoveryLimit);
      expect(firstUse).toBeLessThanOrEqual(recoveryLimit);
      expect(uses).toBe(1);
      expect(state.karts[1].effects.charges).toBe(2);
      const packets = receive.mock.calls.map(([packet]) => packet);
      expect(packets.length).toBeGreaterThan(250);
      for (let i = 1; i < packets.length; i++) expect(packets[i].latestTick).toBeGreaterThan(packets[i - 1].latestTick);
      expect(receive.mock.results.every(result => result.type === 'return' && result.value === true)).toBe(true);
      expect(guest.stalled).toBe(false);
    } finally {
      receive.mockRestore();
      host.close();
    }
  });

  it('answers host clock probes so high RTT postpones the shared start', async () => {
    const network = new MockTransport({ latencyMs: 900 });
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now });
    const guest = new GuestSession(network, { now: () => network.now + 5000, prediction: false });
    await guest.join('AB2X');
    network.flush();
    const now = network.now;
    host.startRace(1);
    expect(host.startAtHostTime).toBe(now + 3600);
    host.close();
  });

  // M12-25: the guest's countdown input reaches the host from tick 1 (well before the tick 120 start-dash
  // window), and pressing from 0.4 s before GO (guest input tick 156) earns the 1.0 s rocket start on the host.
  // The guest predicts the same hold, so the GO boost needs no prediction correction, even on a lossy link.
  // Measured: guest input first applied at host tick 6 (clean) / 7 (impaired), lead 6, 24 held ticks, worst
  // correction over ticks 120..300 0.0013 m on both links.
  it.each([
    { link: 'clean', options: { latencyMs: 60 } },
    { link: 'impaired', options: { latencyMs: 60, jitterMs: 20, lossRate: 0.1, seed: 25 } },
  ])('delivers countdown input and predicts the GO rocket start on a $link link', async ({ options }) => {
    const network = new MockTransport(options);
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now, hostInput: { sample: getAIInput } });
    const guest = new GuestSession(network, { now: () => network.now, prediction: true });
    const corrections: { tick: number; metres: number }[] = [];
    const reconcile = Predictor.prototype.reconcile;
    const spy = vi.spyOn(Predictor.prototype, 'reconcile').mockImplementation(function (this: Predictor, snapshot: Snapshot) {
      const snapped = reconcile.call(this, snapshot);
      corrections.push({ tick: snapshot.state.tick, metres: this.lastCorrectionMetres });
      return snapped;
    });
    try {
      await guest.join('AB2X');
      for (let n = 0; n < 200; n++) { host.frame(); guest.frame(); network.advance(10); }
      const state = host.startRace(431);
      network.advance(host.startAtHostTime - network.now);
      // Like a CPU, the guest revs below the 0.5 hold threshold until it presses (a zero frame reads as no input).
      const idle = { ...NEUTRAL_INPUT, throttle: 0.3 };
      const press = { ...NEUTRAL_INPUT, throttle: 1 };
      let firstArrival = Infinity;
      let held = 0;
      let goBoost = -1;
      const sentHeld = new Set<number>();
      for (let tick = 1; tick <= 300; tick++) {
        // The guest's input stream runs ahead of the host by its lead: this frame goes to tick next.
        const next = (guest.predictedState?.tick ?? 0) + 1;
        const input = next >= 156 ? press : idle;
        if (next >= 120 && next < 180 && input === press) sentHeld.add(next);
        guest.tick(input);
        network.advance(TICK_MS);
        const applied = state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id));
        if (applied[1].throttle > 0) firstArrival = Math.min(firstArrival, state.tick + 1);
        if (state.tick + 1 >= 120 && state.tick + 1 < 180 && applied[1].throttle >= 0.5) held++;
        stepRace(state, applied);
        if (state.tick === 180) goBoost = state.karts[1].boostTime;
        host.afterTick(state);
        guest.frame();
      }
      expect(firstArrival).toBeLessThanOrEqual(guest.lead + 2);
      expect(held).toBe(sentHeld.size);
      expect(held).toBeGreaterThanOrEqual(20);
      expect(held).toBeLessThanOrEqual(28);
      expect(goBoost).toBe(1.0);
      const start = corrections.filter(({ tick }) => tick >= 120 && tick <= 300);
      expect(start.length).toBeGreaterThan(40);
      const worst = Math.max(...start.map(({ metres }) => metres));
      expect(worst).toBeLessThanOrEqual(0.6);
    } finally {
      spy.mockRestore();
      host.close();
    }
  });

  it('M12-31 a guest races the host settings: hard CPUs, humans only, no item boxes', async () => {
    const network = new MockTransport({ latencyMs: 30 });
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now, hostInput: { sample: getAIInput } });
    const guest = new GuestSession(network, { now: () => network.now, prediction: true });
    try {
      await guest.join('AB2X');
      for (let n = 0; n < 50; n++) { host.frame(); guest.frame(); network.advance(10); }
      expect(host.setCpuLevel('hard') && host.setCpuFill(false) && host.setItems(false)).toBe(true);
      network.advance(50);
      expect(guest.settings).toEqual({ cpuLevel: 'hard', cpuFill: false, items: false });
      const state = host.startRace(77);
      network.advance(host.startAtHostTime - network.now);
      for (let tick = 1; tick <= 420; tick++) {
        guest.tick({ ...NEUTRAL_INPUT, throttle: 1 });
        network.advance(TICK_MS);
        stepRace(state, state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id)));
        host.afterTick(state);
        guest.frame();
      }
      expect(guest.phase).toBe('racing');
      for (const raced of [state, guest.predictedState!]) {
        expect(raced.cpuLevel).toBe('hard');
        expect(raced.karts.map(kart => [kart.id, kart.human])).toEqual([[0, true], [1, true]]);
        expect(raced.boxes).toEqual([]);
      }
      expect(guest.predictedState!.karts.every(kart => kart.item === null)).toBe(true);
    } finally { host.close(); }
  });

  it('M12-31 without CPU fill, host and guest compact slots to the same kart IDs and slot 2 drives kart 1', async () => {
    const network = new MockTransport({ latencyMs: 30 });
    const host = await HostSession.create(network, { roomCode: 'AB2X', name: 'HOST', now: () => network.now, hostInput: { sample: getAIInput } });
    const one = new GuestSession(network, { name: 'ONE', color: 0xff5f80, now: () => network.now, prediction: true });
    const two = new GuestSession(network, { name: 'TWO', color: 0x56d9c1, now: () => network.now, prediction: true });
    try {
      await one.join('AB2X');
      for (let n = 0; n < 20; n++) { host.frame(); one.frame(); network.advance(10); }
      await two.join('AB2X');
      for (let n = 0; n < 20; n++) { host.frame(); one.frame(); two.frame(); network.advance(10); }
      expect([one.localSlot, two.localSlot]).toEqual([1, 2]);
      // main.ts binds its renderer to localKartId on every change; it must reach the race's ID in the lobby
      // so the countdown never rebinds (a renderer rebuild there would stall the start-dash window).
      const seen: [NetPhase, number][] = [];
      two.onChange(() => seen.push([two.phase, two.localKartId]));
      expect(two.localKartId).toBe(2);
      one.close(); // Sends leave.
      expect(host.setCpuFill(false)).toBe(true);
      for (let n = 0; n < 20; n++) { host.frame(); two.frame(); network.advance(10); }
      expect([two.phase, two.localKartId]).toEqual(['lobby', 1]);
      const state = host.startRace(78);
      network.advance(host.startAtHostTime - network.now);
      expect(two.phase).toBe('countdown');
      const countdown = seen.findIndex(([phase]) => phase === 'countdown');
      expect(seen[countdown - 1]).toEqual(['lobby', 1]);
      expect(seen[countdown]).toEqual(['countdown', 1]);
      expect(two.localSlot).toBe(2);
      expect(two.localKartId).toBe(1);
      expect(two.raceRoster.map(player => [player.slot, player.name, player.kind])).toEqual([[0, 'HOST', 'host'], [1, 'TWO', 'guest']]);
      const steer = { ...NEUTRAL_INPUT, throttle: 1, steer: -1 };
      let applied: InputFrame | null = null;
      for (let tick = 1; tick <= 300; tick++) {
        two.tick(steer);
        network.advance(TICK_MS);
        const inputs = state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id));
        if (inputs[1].steer < 0) applied = inputs[1];
        stepRace(state, inputs);
        host.afterTick(state);
        two.frame();
      }
      // The guest's input (sent as slot 2) reaches kart 1 on the host, never kart 0.
      expect(applied).toEqual(quantizeInput(steer));
      expect(two.phase).toBe('racing');
      const predicted = two.predictedState!;
      for (const raced of [state, predicted]) {
        expect(raced.karts.map(kart => [kart.id, kart.name, kart.human])).toEqual([[0, 'HOST', true], [1, 'TWO', true]]);
      }
      // The guest predicts kart 1 as its own kart, close to the host's authoritative position.
      const hostKart = state.karts[1];
      const guestKart = predicted.karts[1];
      expect(Math.hypot(hostKart.x - guestKart.x, hostKart.z - guestKart.z)).toBeLessThan(15);
    } finally { host.close(); }
  });

  // M12-25: a guest times its start-dash press by the HUD countdown, and its input runs `lead` ticks ahead
  // of the host (plus a render delay ahead of the snapshots). The HUD countdown and its countdown/go sounds
  // therefore follow the guest's input tick, not the interpolated snapshot.
  it.each([{ lead: 10, latencyMs: 130 }, { lead: 40, latencyMs: 630 }])
  ('counts down on the guest input tick (within 1 tick) at lead $lead', async ({ lead, latencyMs }) => {
    const network = new MockTransport({ latencyMs });
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now, hostInput: { sample: getAIInput } });
    const guest = new GuestSession(network, { now: () => network.now, prediction: true });
    let sentTick = -1;
    const original = (GuestSession.prototype as unknown as { send: (kind: string, data: unknown) => boolean }).send;
    const spy = vi.spyOn(GuestSession.prototype as unknown as { send: (kind: string, data: unknown) => boolean }, 'send')
      .mockImplementation(function (this: GuestSession, kind: string, data: unknown) {
        const packet = kind === 'unreliable' ? unpack(data) : null;
        if (packet) sentTick = Math.max(sentTick, packet.latestTick);
        return original.call(this, kind, data);
      });
    try {
      await guest.join('AB2X');
      for (let n = 0; n < 300; n++) { host.frame(); guest.frame(); network.advance(10); }
      const state = host.startRace(431);
      network.advance(host.startAtHostTime - network.now);
      // The sim's own countdown/go events, by tick, as the reference for the guest's sounds.
      const reference = createRace(431);
      const expected = new Map<number, string>();
      while (reference.tick < 180) {
        stepRace(reference, inputs());
        for (const event of reference.events) if (event.type === 'countdown' || event.type === 'go') {
          expected.set(reference.tick, `${event.type}${event.value ?? ''}`);
        }
      }
      const heard: { tick: number; event: string }[] = [];
      let checked = 0;
      let racingShown = 0;
      for (let tick = 1; tick <= 400; tick++) {
        guest.tick({ ...NEUTRAL_INPUT, throttle: 0.3 });
        network.advance(TICK_MS);
        stepRace(state, state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id)));
        host.afterTick(state);
        const view = guest.frame();
        if (!view || sentTick < 0) continue;
        for (const event of view.state.events) if (event.type === 'countdown' || event.type === 'go') {
          heard.push({ tick: sentTick, event: `${event.type}${event.value ?? ''}` });
        }
        if (sentTick > 175 + lead) expect(guest.lead).toBeGreaterThanOrEqual(lead - 1);
        if (view.state.phase === 'racing' && view.state.time === 0) racingShown++;
        if (sentTick >= 200) continue;
        // The HUD reads phase/countdown: it shows the input tick's count, not the snapshot's.
        const shown = view.state.phase === 'countdown' ? Math.round(180 - view.state.countdown * 60) : 180;
        if (view.state.phase === 'countdown' || sentTick <= 181) {
          expect(Math.abs(shown - Math.min(sentTick, 180)), `input tick ${sentTick}`).toBeLessThanOrEqual(1);
          checked++;
        }
      }
      expect(guest.lead).toBeGreaterThanOrEqual(lead - 1);
      expect(guest.lead).toBeLessThanOrEqual(lead + 1);
      expect(checked).toBeGreaterThan(100);
      // GO is shown while the snapshots are still in the countdown, for about lead + render delay ticks.
      expect(racingShown).toBeGreaterThanOrEqual(lead);
      // Each countdown sound once, at its input tick (heard on the frame that sent that tick).
      expect(heard.map(({ event }) => event)).toEqual([...expected.values()]);
      for (const [index, [tick]] of [...expected].entries()) expect(Math.abs(heard[index].tick - tick)).toBeLessThanOrEqual(1);
    } finally {
      spy.mockRestore();
      host.close();
    }
  });

  // M12-25 AC3 (review 3): real HostSession/GuestSession/codec. The guest stalls (no tick/frame), snapshots are
  // dropped, and the guest resyncs near GO. Measured per run:
  //  - goBoost: the guest's predicted boostTime at tick 180, read from the predictor's timer history just
  //    before the first post-GO snapshot replaces it; it must equal the host's (the start-dash prediction);
  //  - worst: Predictor.lastCorrectionMetres over the non-snapping reconciles from tick 150 through that
  //    first post-GO snapshot (the GO correction);
  //  - late: ticks up to that snapshot where the host applied a different throttle than the guest sent for
  //    them (an input that arrived after its tick, replaced by the host's repeat/neutral rule).
  interface StartScenario {
    latencyMs: number; stall: [number, number] | null; drop: [number, number] | null; pressFrom: number;
    dropInput?: [number, number];
  }
  async function startScenario({ latencyMs, stall, drop, pressFrom, dropInput }: StartScenario) {
    const network = new MockTransport({ latencyMs });
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now, hostInput: { sample: getAIInput } });
    const guest = new GuestSession(network, { now: () => network.now, prediction: true });
    const corrections: { tick: number; metres: number; snapped: boolean }[] = [];
    let goBoost: number | null | undefined;
    const reconcile = Predictor.prototype.reconcile;
    const spy = vi.spyOn(Predictor.prototype, 'reconcile').mockImplementation(function (this: Predictor, snapshot: Snapshot) {
      if (snapshot.state.tick >= 180 && goBoost === undefined) {
        const history = (this as unknown as { timerHistory: Map<number, { id: number; boostTime: number }[]> }).timerHistory;
        // null: the prediction had not reached GO (it was behind this snapshot), so it predicted no GO boost.
        goBoost = this.tick >= 180 ? history.get(180)!.find(({ id }) => id === 1)!.boostTime : null;
      }
      const snapped = reconcile.call(this, snapshot);
      corrections.push({ tick: snapshot.state.tick, metres: this.lastCorrectionMetres, snapped });
      return snapped;
    });
    const sent = new Map<number, boolean>();
    const droppedInputs: number[] = [];
    const droppedSnapshots: number[] = [];
    const original = (GuestSession.prototype as unknown as { send: (kind: string, data: unknown) => boolean }).send;
    const sends = vi.spyOn(GuestSession.prototype as unknown as { send: (kind: string, data: unknown) => boolean }, 'send')
      .mockImplementation(function (this: GuestSession, kind: string, data: unknown) {
        const packet = kind === 'unreliable' ? unpack(data) : null;
        packet?.frames.forEach((frame, index) => sent.set(packet.latestTick - index, frame.throttle >= 0.5));
        return original.call(this, kind, data);
      });
    try {
      await guest.join('AB2X');
      for (let n = 0; n < 300; n++) { host.frame(); guest.frame(); network.advance(10); }
      const state = host.startRace(431);
      network.advance(host.startAtHostTime - network.now);
      guest.frame();
      const net = network as unknown as { schedule: (link: unknown, kind: unknown, data: unknown) => void };
      const schedule = net.schedule.bind(network);
      net.schedule = (link, kind, data) => {
        if (drop && data instanceof ArrayBuffer && new Uint8Array(data)[0] === PacketKind.SNAPSHOT &&
          state.tick >= drop[0] && state.tick <= drop[1]) {
          droppedSnapshots.push(state.tick);
          return;
        }
        const input = unpack(data);
        if (dropInput && input && input.latestTick >= dropInput[0] && input.latestTick <= dropInput[1]) {
          droppedInputs.push(input.latestTick);
          return;
        }
        schedule(link, kind, data);
      };
      let held = 0;
      let hostBoost = -1;
      const applied = new Map<number, boolean>();
      while (state.tick < 240) {
        const stalled = !!stall && state.tick >= stall[0] && state.tick < stall[1];
        if (!stalled) {
          // Accelerate from input tick pressFrom: the next send goes to inputTick + 1 or, re-anchoring, about
          // host tick + lead.
          const inputTick = (guest as unknown as { inputTick: number | null }).inputTick;
          const next = inputTick === null ? state.tick + guest.lead : inputTick + 1;
          guest.tick({ ...NEUTRAL_INPUT, throttle: next >= pressFrom ? 1 : 0 });
        }
        network.advance(TICK_MS);
        const inputs = state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id));
        applied.set(state.tick + 1, inputs[1].throttle >= 0.5);
        if (state.tick + 1 >= 120 && state.tick + 1 < 180 && inputs[1].throttle >= 0.5) held++;
        stepRace(state, inputs);
        if (state.tick === 180) hostBoost = state.karts[1].boostTime;
        host.afterTick(state);
        if (!stalled) guest.frame();
      }
      const firstAfterGo = corrections.find(({ tick }) => tick >= 180)?.tick ?? Infinity;
      const go = corrections.filter(({ tick, snapped }) => tick >= 150 && tick <= firstAfterGo && !snapped);
      const late = [...sent].filter(([tick, pressed]) => tick >= 120 && tick <= firstAfterGo && applied.get(tick) !== pressed).length;
      return { held, hostBoost, goBoost, firstAfterGo, late, worst: Math.max(0, ...go.map(({ metres }) => metres)),
        corrections, droppedInputs, droppedSnapshots };
    } finally {
      spy.mockRestore();
      sends.mockRestore();
      host.close();
    }
  }

  it('keeps GO correction within 0.6m with lost input packets as well as snapshots (Codex review 4 repro)', async () => {
    const result = await startScenario({ latencyMs: 300, stall: [60, 153], drop: [138, 174],
      dropInput: [174, 177], pressFrom: 0 });
    expect(result.droppedInputs).toEqual([174, 175, 176, 177]);
    expect(result.droppedSnapshots).toEqual(Array.from({ length: 13 }, (_, i) => 138 + i * 3));
    expect(result.held).toBe(5);
    expect(result.hostBoost).toBe(0);
    expect(result.goBoost).toBe(0);
    expect(result.corrections.some(({ tick }) => tick === 177)).toBe(true);
    expect(result.firstAfterGo).toBe(180);
    expect(result.worst).toBeLessThanOrEqual(0.6);
    // Match the original counterexample's entire 150..198 window, including clock re-anchors.
    const goCorrections = result.corrections.filter(({ tick }) => tick >= 150 && tick <= 198);
    expect(goCorrections.map(({ tick }) => tick)).toEqual(Array.from({ length: 8 }, (_, i) => 177 + i * 3));
    expect(Math.max(...goCorrections.map(({ metres }) => metres))).toBeLessThanOrEqual(0.6);
  });

  it('predicts the host hold after a stall and dropped snapshots (Codex review 3 repro)', async () => {
    // One-way 300 ms; the guest stalls for host ticks 60..153, snapshots 138..174 are lost, and the guest
    // holds from its first send after the stall (input tick 175). The v19 tick 177 snapshot carried 3 held
    // ticks as 0.06 s (3 or 4); the never-sent ticks 120..174 were neutral on the host (no input within
    // INPUT_HOLD_TICKS), so the host totals 5: no boost. Before the fix the guest took 4 + 2 = 6 (0.5 s)
    // and the GO reconcile (gap 37) corrected it by 2.625 m.
    const result = await startScenario({ latencyMs: 300, stall: [60, 154], drop: [138, 174], pressFrom: 0 });
    expect(result.held).toBe(5);
    expect(result.hostBoost).toBe(0);
    expect(result.goBoost).toBe(0);
    expect(result.corrections.some(({ tick }) => tick === 177)).toBe(true);
    expect(result.worst).toBeLessThanOrEqual(0.6);
  });

  // Deterministic sweep: stall windows x dropped-snapshot ranges x hold start x one-way latency 50-300 ms
  // (the stall end is the re-sync tick). v20 snapshots provide the authoritative held tick count.
  // Measured (96 runs): the predicted GO boost equals the host's in all 64 that predicted past GO (in 32
  // the first post-GO snapshot arrived before the prediction reached GO); worst GO correction 0 m,
  // including the 7 runs where inputs reached the host after their tick. Before the fix, 300 ms + stall
  // 150..176 + drop 138..174 corrected 3.9 m and 6.5 m: ticks a re-anchor skipped were replayed with the
  // held throttle, while the host repeated it for INPUT_HOLD_TICKS and then applied neutral.
  it('predicts the host GO boost across stall, drop, hold and latency combinations', async () => {
    const stalls: ([number, number] | null)[] = [null, [60, 154], [100, 170], [150, 176]];
    const drops: ([number, number] | null)[] = [null, [138, 174], [120, 179], [165, 178]];
    const holds = [120, 131, 150, 169, 175, 179];
    const latencies = [50, 150, 300];
    const wrongBoost: string[] = [];
    const tooLarge: string[] = [];
    let runs = 0;
    let lateRuns = 0;
    let unpredicted = 0;
    let worst = 0;
    for (const latencyMs of latencies) for (const stall of stalls) for (const drop of drops) for (const pressFrom of holds) {
      // Every stall x drop x latency, with a rotating pair of hold starts each (96 runs).
      if ((stalls.indexOf(stall) + drops.indexOf(drop) + holds.indexOf(pressFrom) + latencies.indexOf(latencyMs)) % 3 !== 0) continue;
      const result = await startScenario({ latencyMs, stall, drop, pressFrom });
      const label = `${latencyMs}ms stall ${stall} drop ${drop} press ${pressFrom}`;
      runs++;
      if (result.goBoost === null) unpredicted++;
      else if (result.goBoost !== result.hostBoost) wrongBoost.push(`${label}: guest ${result.goBoost} host ${result.hostBoost}`);
      if (result.late > 0) lateRuns++;
      if (result.worst > 0.6) tooLarge.push(`${label}: ${result.worst.toFixed(3)} m`);
      worst = Math.max(worst, result.worst);
    }
    expect(runs).toBe(96);
    expect(wrongBoost).toEqual([]);
    expect(tooLarge).toEqual([]);
    expect(worst).toBeLessThanOrEqual(0.6);
    // The sweep must exercise late inputs and GO predictions, not only easy runs.
    expect(lateRuns).toBeGreaterThan(0);
    expect(runs - unpredicted).toBeGreaterThanOrEqual(runs / 2);
  });

  // M12-25: GO sounds exactly once, normally on its input tick, and also when the guest's frames stall
  // across GO: the host's go event is replaced, so the guest must supply it. `stall` = host ticks [from, to)
  // without guest tick/frame: 165-195 (~0.52 s), or from the "3" shown at tick 0 until host tick 200.
  it.each([
    { stall: null, sounds: ['countdown2', 'countdown1', 'go'] },
    { stall: [165, 195], sounds: ['countdown2', 'countdown1', 'go'] },
    { stall: [0, 200], sounds: ['go'] },
  ])('sounds GO exactly once (stalled over host ticks $stall)', async ({ stall, sounds: expected }) => {
    const network = new MockTransport({ latencyMs: 60 });
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now, hostInput: { sample: getAIInput } });
    const guest = new GuestSession(network, { now: () => network.now, prediction: true });
    try {
      await guest.join('AB2X');
      for (let n = 0; n < 200; n++) { host.frame(); guest.frame(); network.advance(10); }
      const state = host.startRace(431);
      network.advance(host.startAtHostTime - network.now);
      const sounds: { hostTick: number; event: string }[] = [];
      const listen = () => {
        const view = guest.frame();
        for (const event of view?.state.events ?? []) {
          if (event.type === 'countdown' || event.type === 'go') sounds.push({ hostTick: state.tick, event: `${event.type}${event.value ?? ''}` });
        }
        return view;
      };
      // The grid with "3" is on screen at tick 0.
      expect(listen()?.state.phase).toBe('countdown');
      while (state.tick < 300) {
        const stalled = !!stall && state.tick >= stall[0] && state.tick < stall[1];
        if (!stalled) guest.tick({ ...NEUTRAL_INPUT, throttle: 0.3 });
        network.advance(TICK_MS);
        stepRace(state, state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id)));
        host.afterTick(state);
        if (!stalled) listen();
      }
      expect(sounds.map(({ event }) => event)).toEqual(expected);
      const go = sounds.at(-1)!.hostTick;
      // Normally GO plays lead ticks before the host's GO (hostTick is read after that tick's step); after
      // a stall, on the first frame after it.
      if (stall) expect(go).toBe(stall[1] + 1);
      else expect(Math.abs(go - (180 - guest.lead))).toBeLessThanOrEqual(1);
    } finally {
      host.close();
    }
  });

  // M6-07: seeds x TRACK_IDS x prediction; seed 92 runs 600 ticks, the added seeds 400 (AC3: +30 s).
  // Max non-local error per seed and course (worse prediction mode) as "views <= 100 ms old (m) /
  // stale excess over |v| x (age - 100 ms) (m)"; "-" means no view was older than the cap:
  //   seed  meadow     canyon     snowpeak   neon       harbor     forest     volcano    skyline
  //   92    0.42/-     0.07/-     0.26/-     0.28/-     0.29/-     0.26/-     0.28/-     0.28/-
  //   7     0.04/0.00  0.03/0.00  0.04/0.00  0.03/0.00  0.03/0.00  0.03/0.00  0.04/0.00  0.03/0.00
  //   1234  0.08/0.00  0.04/0.00  0.08/0.00  0.13/0.00  0.05/0.00  0.05/0.00  0.04/0.00  0.14/0.00
  //   31    0.05/-     0.08/-     0.05/-     0.07/-     0.06/-     0.05/-     0.10/-     0.06/-
  //   211   0.07/0.00  0.11/0.00  0.07/0.00  0.06/0.00  0.07/0.00  0.14/0.00  0.13/0.00  0.10/0.00
  // Seed 211 loses consecutive snapshots while karts race within 400 ticks, so (b) covers moving
  // karts; seeds 7/1234 only lose them on the grid. At 600 ticks seed 1234 read 3.66 m on NEON
  // before M6-07 (four losses near t516); arc extrapolation lowered 9 of 80 case maxima, raised none.
  it.each(HISTORY_SEEDS.flatMap(seed => TRACK_IDS.flatMap(trackId => [false, true].map(prediction => ({ seed, trackId, prediction })))))
  ('matches host history at RTT 120ms and loss 10% (seed $seed, $trackId, prediction $prediction)', async ({ seed, trackId, prediction }) => {
    // Added seeds run 400 ticks to keep this file within +30 s of its pre-M6-07 duration.
    const ticks = seed === LONG_SEED ? 600 : 400;
    const network = new MockTransport({ latencyMs: 60, lossRate: 0.1, seed });
    const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now, hostInput: { sample: getAIInput } });
    const guest = new GuestSession(network, { now: () => network.now, prediction });
    const sample = vi.spyOn(SnapshotBuffer.prototype, 'sample');
    await guest.join('AB2X');
    host.setCourse(trackId);
    for (let n = 0; n < 200; n++) { host.frame(); guest.frame(); network.advance(10); }
    const state = host.startRace(431);
    network.advance(host.startAtHostTime - network.now);
    let appliedGuestInput = 0;
    const history = new Map<number, RaceState>();
    history.set(0, structuredClone(state));
    let comparisons = 0;
    // Host time at which each tick's snapshot was encoded, and each view's interpolation age.
    const sentAt = new Map<number, number>();
    const views: { hostTick: number; predictedTick: number | undefined; state: RaceState; age: number; delayMs: number }[] = [];
    // Run the host beyond the measured window so every leading local prediction
    // has an authoritative state at the same tick to compare after the loop.
    for (let tick = 1; tick <= ticks + (prediction ? 30 : 0); tick++) {
      guest.tick(getAIInput(state, 1));
      network.advance(TICK_MS);
      const applied = state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id));
      if (applied[1].throttle > 0) appliedGuestInput++;
      stepRace(state, applied);
      history.set(state.tick, structuredClone(state));
      host.afterTick(state);
      sentAt.set(state.tick, network.now);
      const view = guest.frame()!;
      // sample() clamps to its latest requested time and returns a clone of the newest snapshot.
      const sampledAt = Math.max(...sample.mock.calls.map(([hostTime]) => hostTime));
      const newestTick = sample.mock.results.at(-1)!.value!.tick;
      sample.mockClear();
      // Fixed latency without jitter: the adaptive delay must stay at its 100 ms floor and never rewind.
      expect(guest.renderDelayMs).toBe(100);
      expect(guest.renderTimeRegressions).toBe(0);
      if (tick >= 30 && tick <= ticks) views.push({ hostTick: tick, predictedTick: guest.predictedState?.tick, state: view.state,
        age: sampledAt - sentAt.get(newestTick)!, delayMs: guest.renderDelayMs });
    }
    sample.mockRestore();
    for (const view of views) {
      for (const kart of view.state.karts) {
        const localPrediction = prediction && kart.id === 1;
        const referenceTick = localPrediction ? view.predictedTick! : view.hostTick - Math.round(view.delayMs / TICK_MS);
        const reference = history.get(referenceTick);
        expect(reference, `missing host history at tick ${referenceTick}`).toBeDefined();
        const expected = reference!.karts[kart.id];
        const error = Math.hypot(kart.x - expected.x, kart.y - expected.y, kart.z - expected.z);
        const at = `host tick ${view.hostTick}, reference ${referenceTick}, kart ${kart.id}`;
        if (localPrediction) expect(error, at).toBeLessThanOrEqual(0.1);
        // M5-07 (a): extrapolation advances y along the last snapshot pair's slope. Measured max on
        // M5 MEADOW 0.4179 m (host tick 438, kart 2); with seed 92 the other tracks stay under 0.28 m.
        // M12-21: kart 2 now takes an item hit at host tick 430 (35 -> 14 m/s) inside a snapshot gap; max 0.7197 m
        // (LUNAR), re-pinned with the old 0.5 / 0.4179 margin.
        // seed 92 shares the common bounds: its old 0.5 -> 0.86 m special case was dropped. The 3-consecutive-loss
        // guarantee boundary is expressed by view.age vs MAX_EXTRAPOLATION_MS below, not by seed.
        // (a) A view at most MAX_EXTRAPOLATION_MS past its newest snapshot is interpolated or extrapolated.
        else if (view.age <= MAX_EXTRAPOLATION_MS) expect(error, `${at}, age ${view.age}`).toBeLessThan(1.0);
        // (b) Consecutive losses leave the view older than the cap. Extrapolation stops there on purpose
        // (no overshoot into walls or past a turn), so the view trails by |v| x (age - 100 ms): seed 1234
        // NEON t519 at age 200 ms measured 3.66 m = 36.6 m/s x 0.1 s.
        else expect(error, `${at}, age ${view.age}`)
          .toBeLessThanOrEqual(Math.abs(expected.speed) * (view.age - MAX_EXTRAPOLATION_MS) / 1000 + 1.0);
        comparisons++;
      }
    }
    expect(comparisons).toBe((ticks - 29) * 8);
    expect(appliedGuestInput).toBeGreaterThan(ticks - 50);
    // Drain the intentional interpolation delay to compare against the final live state.
    network.advance(100);
    const finalView = guest.frame()!;
    for (const kart of finalView.state.karts) {
      // The local prediction still leads the stopped host; its same-tick view
      // was checked above. Only interpolated karts drain to the final live state.
      if (prediction && kart.id === 1) continue;
      const expected = state.karts[kart.id];
      expect(Math.hypot(kart.x - expected.x, kart.y - expected.y, kart.z - expected.z)).toBeLessThan(0.5);
    }
    expect(guest.phase).toBe('racing');
    expect(guest.stalled).toBe(false);
    state.tick++;
    state.phase = 'finished';
    host.afterTick(state);
    network.advance(60);
    expect(guest.phase).toBe('results');
    expect(guest.finalState).toEqual(state);
    host.returnToLobby();
    network.advance(60);
    expect(guest.phase).toBe('lobby');
    host.startRace(432);
    network.advance(60);
    expect(guest.phase).toBe('countdown');
    expect(guest.frame()!.state.tick).toBe(0);
    host.close();
    expect(guest.reason).toBe('host_lost');
  });

  it('renders identical poses with fixed and adaptive delay at RTT 120 ms, loss 10 %, no jitter (seed 92, meadow)', async () => {
    // The network seed fixes every loss, so two runs differ only in the guest's render delay mode.
    const run = async (renderDelay: 'fixed' | 'adaptive') => {
      const network = new MockTransport({ latencyMs: 60, lossRate: 0.1, seed: 92 });
      const host = await HostSession.create(network, { roomCode: 'AB2X', now: () => network.now, hostInput: { sample: getAIInput } });
      const guest = new GuestSession(network, { now: () => network.now, prediction: false, renderDelay });
      await guest.join('AB2X');
      host.setCourse('meadow');
      for (let n = 0; n < 200; n++) { host.frame(); guest.frame(); network.advance(10); }
      const state = host.startRace(431);
      network.advance(host.startAtHostTime - network.now);
      const frames: { x: number; y: number; z: number; heading: number }[][] = [];
      for (let tick = 1; tick <= 600; tick++) {
        guest.tick(getAIInput(state, 1));
        network.advance(TICK_MS);
        stepRace(state, state.karts.map(kart => host.inputSource(kart.id).sample(state, kart.id)));
        host.afterTick(state);
        frames.push(guest.frame()!.state.karts.map(({ x, y, z, heading }) => ({ x, y, z, heading })));
        expect(guest.renderDelayMs).toBe(100);
        expect(guest.renderTimeRegressions).toBe(0);
      }
      host.close();
      return frames;
    };
    const fixed = await run('fixed');
    expect(fixed).toHaveLength(600);
    expect(await run('adaptive')).toEqual(fixed);
  });
});

describe('Guest lobby liveness (M8-02)', () => {
  /** A real host in the lobby; heardAt() is the network time of the last host message the guest received. */
  async function lobby(options: MockTransportOptions = {}) {
    const network = new MockTransport({ latencyMs: 20, ...options });
    let room!: Awaited<ReturnType<MockTransport['host']>>;
    let heard = -Infinity;
    const transport: Transport = {
      host: async code => (room = await network.host(code)),
      join: async code => {
        const link = await network.join(code);
        const onMessage = link.onMessage.bind(link);
        link.onMessage = handler => onMessage((kind, data) => { heard = network.now; handler(kind, data); });
        return link;
      },
    };
    const host = await HostSession.create(transport, { roomCode: 'AB2X', now: () => network.now });
    const guest = new GuestSession(transport, { now: () => network.now, prediction: false });
    await guest.join('AB2X');
    for (let n = 0; n < 200; n++) { host.frame(); guest.frame(); network.advance(10); }
    expect(guest.phase).toBe('lobby');
    // Holding the host-side link models a host main thread blocked by a renderer rebuild.
    const hostPeer = [...room.links][0].peerId;
    /** Advances in 10 ms frames until ms elapse or the guest closes; returns the close time, if any. */
    const run = (ms: number, hostFrames: boolean) => {
      const end = network.now + ms;
      while (network.now < end) {
        if (hostFrames) host.frame();
        network.advance(10);
        guest.frame();
        if (guest.phase === 'closed') return network.now;
      }
      return null;
    };
    return { network, host, guest, hostPeer, run, heardAt: () => heard };
  }

  it('(a) keeps the lobby through an 8 s host stall right after a course change, then resumes on PONGs', async () => {
    const { network, host, guest, hostPeer, run } = await lobby();
    host.setCourse('neon');
    network.hold(hostPeer);
    expect(run(8000, false)).toBeNull();
    expect(guest.phase).toBe('lobby');
    expect(guest.course).toBe('neon');
    network.release(hostPeer);
    // No host.frame(): only PONGs answering the guest's pings keep it alive after the grace expires.
    expect(run(12_000, false)).toBeNull();
    expect(guest.phase).toBe('lobby');
    host.close();
  });

  it('(b) without a course change, closes after LOBBY_TIMEOUT_MS of host silence', async () => {
    const { network, guest, hostPeer, run, heardAt } = await lobby();
    network.hold(hostPeer);
    const closedAt = run(5500, false);
    expect(guest.reason).toBe('host_lost');
    expect(closedAt! - heardAt()).toBeGreaterThanOrEqual(LOBBY_TIMEOUT_MS);
    expect(closedAt! - heardAt()).toBeLessThan(LOBBY_TIMEOUT_MS + 10);
  });

  it('(c) after a course change, closes after COURSE_GRACE_MS of host silence', async () => {
    const { network, host, guest, hostPeer, run, heardAt } = await lobby();
    host.setCourse('neon');
    network.hold(hostPeer);
    const closedAt = run(10_500, false);
    expect(guest.reason).toBe('host_lost');
    expect(closedAt! - heardAt()).toBeGreaterThanOrEqual(COURSE_GRACE_MS);
    expect(closedAt! - heardAt()).toBeLessThan(COURSE_GRACE_MS + 10);
  });

  it('(d) a reliable-only host keeps the lobby alive but is lost 5 s into a snapshot-less countdown', async () => {
    const { host, guest, run } = await lobby({ lossRate: 1 });
    // Every PING and PONG is lost; only reliable roster updates every 2 s reach the guest.
    for (let second = 0; second < 20; second += 2) {
      expect(host.setProfile(`Host ${second}`, host.roster.players[0].color)).toBe(true);
      expect(run(2000, true)).toBeNull();
    }
    expect(guest.phase).toBe('lobby');
    expect(guest.roster.players[0].name).toBe('Host 18');
    host.startRace(1);
    expect(run(100, true)).toBeNull();
    expect(guest.phase).toBe('countdown');
    const closedAt = run(10_000, true);
    expect(guest.reason).toBe('host_lost');
    // The scheduled start is not an outage; snapshot silence counts from it (plus one-way latency).
    expect(closedAt! - host.startAtHostTime).toBeGreaterThanOrEqual(5000);
    expect(closedAt! - host.startAtHostTime).toBeLessThan(5000 + 20 + 10);
    host.close();
  });
});

describe('respawn discontinuities (remote karts)', () => {
  it('shows the newer snapshot for a kart with a host fall marker, even for a short respawn', () => {
    const from = snapshot(3, 1000, 10);
    const to = snapshot(6, 1050, 10);
    to.state.karts[2].x = from.state.karts[2].x - 5; // Respawned 5 m back: inside the displacement backstop.
    to.state.karts[3].x = from.state.karts[3].x + 40; // No marker, but far beyond any 50 ms of travel.
    const buffer = new SnapshotBuffer();
    buffer.push(from);
    buffer.push(to);
    expect(buffer.sample(1025)!.karts[2].x).toBeCloseTo(9.5); // Without the marker: blended.
    buffer.markFall(2, 6);
    const view = buffer.sample(1025)!;
    expect(view.karts[2].x).toBe(to.state.karts[2].x);
    expect(view.karts[3].x).toBe(to.state.karts[3].x);
    expect(view.karts[1].x).toBe(11);
    expect([...buffer.respawned].sort()).toEqual([2, 3]);
    // A marker outside the pair (an earlier batch) does not cut it.
    expect(respawnedBetween(from, to, [{ kartId: 4, tick: 3 }, { kartId: 5, tick: 7 }]).has(4)).toBe(false);
    expect(interpolateState(from, to, 1025, to, new Set([1])).karts[1].x).toBe(11);
  });

  it('GuestSession marks host fall events and reports the cut in its frame', async () => {
    const h = await setup({}, 5000);
    h.pump(500);
    h.start(1, 5000);
    const from = snapshot(27, 5450, 10);
    const to = snapshot(30, 5500, 10);
    to.state.karts[2].x = from.state.karts[2].x - 5;
    h.send({ type: 'events', raceId: 1, tick: 30, events: [{ type: 'fall', kartId: 2 }] });
    h.sendSnapshot(from);
    h.sendSnapshot(to);
    h.network.advance(0);
    h.network.advance(75);
    const frame = h.guest.frame(h.network.now)!;
    expect(frame.state.karts[2].x).toBeCloseTo(to.state.karts[2].x);
    expect(frame.state.karts[1].x).toBeCloseTo(11);
    expect(frame.respawned).toEqual([2]);
    // The host event still reaches audio/HUD once.
    expect(frame.state.events).toEqual([{ type: 'fall', kartId: 2 }]);
    // The next pair (no marker, no jump) interpolates again.
    const next = snapshot(33, 5550, 10);
    next.state.karts[2].x = to.state.karts[2].x;
    h.sendSnapshot(next);
    h.network.advance(75);
    const later = h.guest.frame()!;
    expect(later.respawned).toEqual([]);
    expect(later.state.karts[2].x).toBeCloseTo(to.state.karts[2].x);
    h.host.close();
  });
});
