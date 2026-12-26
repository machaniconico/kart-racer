// R3 受け入れテスト（S7）: Rear Item Throw。SPEC のみから作成。S8 は編集禁止。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeFrames, encodeFrames, quantizeInput as quantizeGhostInput } from '../../src/ghost/codec';
import { GHOST_FORMAT } from '../../src/ghost/record';
import { Controls } from '../../src/input/Controls';
import {
  INPUT_FRAME_BYTES,
  INPUT_HEADER_BYTES,
  INPUT_HISTORY,
  InputBuffer,
  NEUTRAL_INPUT as NET_NEUTRAL_INPUT,
  pack,
  quantizeInput,
  unpack,
} from '../../src/net/inputBuffer';
import { isRaceState, LAYOUT_FINGERPRINT, PROTOCOL_VERSION, ROOM_PREFIX } from '../../src/net/protocol';
import { fromPeerId, toPeerId } from '../../src/net/roomCode';
import {
  decodeSnapshot,
  encodeSnapshot,
  MAX_SNAPSHOT_ENTITIES,
  SNAPSHOT_BOX_COUNT,
  SNAPSHOT_ENTITY_BYTES,
  SNAPSHOT_HEADER_BYTES,
  SNAPSHOT_KART_BYTES,
} from '../../src/net/snapshotCodec';
import { ReplayPlayer, ReplayRecorder } from '../../src/replay/replay';
import { getAIInput } from '../../src/sim/ai';
import { getKartModifiers, useItem } from '../../src/sim/items';
import { mirrorInputFrame } from '../../src/sim/mirror';
import { createRace, NEUTRAL_INPUT as SIM_NEUTRAL_INPUT, stepRace } from '../../src/sim/race';
import { sampleTrack } from '../../src/sim/track';
import { COURSE_FINGERPRINT, getTrack } from '../../src/sim/tracks';
import type { InputFrame } from '../../src/sim/types';

// ---- 共通フィクスチャ（SPEC §4.0） ----

type State = ReturnType<typeof createRace>;
type Kart = State['karts'][number];

const N: InputFrame = { steer: 0, throttle: 0, brake: false, drift: false, useItem: false };
const F: InputFrame = { steer: 0, throttle: 1, brake: false, drift: false, useItem: true, rearThrow: true };
const meadow = getTrack('meadow');

function place(kart: Kart, distance: number): void {
  const s = sampleTrack(meadow, distance);
  Object.assign(kart, {
    x: s.x, y: s.y, z: s.z, heading: Math.atan2(s.tx, s.tz),
    trackDistance: s.distance, lateralOffset: 0,
  });
}

function race(seed = 42): State {
  const state = createRace(seed);
  state.phase = 'racing';
  state.countdown = 0;
  state.boxes = [];
  state.karts.forEach((kart, i) => place(kart, 30 + i * 30));
  return state;
}

const along = (p: { x: number; z: number }, k: Kart) =>
  (p.x - k.x) * Math.sin(k.heading) + (p.z - k.z) * Math.cos(k.heading);
const cosTo = (p: { heading: number }, k: Kart) => Math.cos(p.heading - k.heading);
const bytesOf = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)];
const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
const ghostBytes = (text: string) => [...atob(text)].map((c) => c.charCodeAt(0));

function solo(seed = 7): State {
  const state = createRace(seed, { trackId: 'meadow', karts: 1, itemBoxes: false });
  while (state.phase !== 'racing') stepRace(state, [N]);
  return state;
}

/** 非 boolean など、型を意図的に外したフレーム。 */
const loose = (extra: Record<string, unknown>) => ({ ...N, ...extra }) as unknown as InputFrame;

function expectNoKey(frame: object): void {
  expect(Object.hasOwn(frame, 'rearThrow')).toBe(false);
}

/** 構えて離す。 */
function holdAndRelease(state: State, release: InputFrame): void {
  const owner = state.karts[0]!;
  useItem(state, owner, { ...N, useItem: true });
  useItem(state, owner, release);
}

// ---- AC§1 型・プロトコル定数 ----

describe('AC§1 types and protocol constants', () => {
  it('pins PROTOCOL_VERSION 24 and the v24 room prefix', () => {
    expect(PROTOCOL_VERSION).toBe(24);
    expect(ROOM_PREFIX).toBe('pcircuit-v24-');
    expect(toPeerId('AB2X')).toBe('pcircuit-v24-AB2X');
    expect(fromPeerId('pcircuit-v24-AB2X')).not.toBeNull();
    expect(fromPeerId('pcircuit-v23-AB2X')).toBeNull();
  });

  it('keeps the snapshot layout fingerprint, course fingerprint and wire sizes unchanged', () => {
    expect(PROTOCOL_VERSION).toBe(24);
    expect(ROOM_PREFIX).toBe('pcircuit-v24-');
    expect(LAYOUT_FINGERPRINT).toBe('7e324022');
    expect(COURSE_FINGERPRINT).toBe(232296446);
    expect([INPUT_HEADER_BYTES, INPUT_FRAME_BYTES, INPUT_HISTORY]).toEqual([8, 3, 4]);
    expect([
      SNAPSHOT_HEADER_BYTES, SNAPSHOT_KART_BYTES, SNAPSHOT_ENTITY_BYTES, SNAPSHOT_BOX_COUNT, MAX_SNAPSHOT_ENTITIES,
    ]).toEqual([29, 61, 25, 24, 26]);
    expect(GHOST_FORMAT).toBe(1);
  });

  it('keeps neutral inputs free of a rearThrow key', () => {
    for (const neutral of [SIM_NEUTRAL_INPUT, NET_NEUTRAL_INPUT]) {
      expectNoKey(neutral);
      expect(neutral).toStrictEqual(N);
    }
  });

  it('adds no race-state fields for rear throws', () => {
    const state = race();
    state.karts[0]!.item = 'bolt';
    holdAndRelease(state, { ...N, rearThrow: true });
    state.events = [];
    expect(isRaceState(state)).toBe(true);
    const fresh = createRace(1);
    expect(isRaceState(fresh)).toBe(true);
    expect(Object.keys(fresh.karts[0]!)).not.toContain('rearThrow');
  });
});

// ---- AC§2 入力パケットと InputBuffer ----

describe('AC§2 input packet and InputBuffer', () => {
  const packetOf = (frame: InputFrame) => ({ slot: 1, raceId: 2, latestTick: 10, frames: [frame] });
  const withFlags = (flags: number): ArrayBuffer => {
    const bytes = new Uint8Array(pack(packetOf(F))).slice();
    bytes[10] = flags;
    return bytes.buffer;
  };

  it('packs rearThrow into bit 3 (0x08) of the frame flags byte without growing the packet', () => {
    const bytes = bytesOf(pack(packetOf(F)));
    expect(bytes).toHaveLength(11);
    expect(bytes).toEqual([1, 1, 2, 10, 0, 0, 0, 1, 0, 255, 12]);
  });

  it('round-trips all 16 flag combinations with a canonical rearThrow key', () => {
    for (let f = 0; f < 16; f++) {
      const frame: InputFrame = {
        steer: 0, throttle: 1, brake: !!(f & 1), drift: !!(f & 2), useItem: !!(f & 4),
        ...(f & 8 ? { rearThrow: true } : {}),
      };
      const p = { slot: 7, raceId: 255, latestTick: 0xffffffff, frames: [frame, frame, frame, frame] };
      const buffer = pack(p);
      const bytes = bytesOf(buffer);
      expect(bytes).toHaveLength(20);
      expect([bytes[10], bytes[13], bytes[16], bytes[19]]).toEqual([f, f, f, f]);
      const decoded = unpack(buffer);
      expect(decoded).toStrictEqual(p);
      expect(bytesOf(pack(decoded!))).toEqual(bytes);
    }
  });

  it('encodes frames without rearThrow, with false, and with undefined byte-identically to v23', () => {
    const base: InputFrame = { ...N, throttle: 1, useItem: true };
    for (const frame of [base, { ...base, rearThrow: false }, { ...base, rearThrow: undefined }]) {
      const buffer = pack(packetOf(frame));
      expect(bytesOf(buffer)).toEqual([1, 1, 2, 10, 0, 0, 0, 1, 0, 255, 4]);
      expectNoKey(unpack(buffer)!.frames[0]!);
    }
  });

  it('rejects reserved input flag bits 4-7 and accepts bit 3', () => {
    for (const flags of [16, 32, 64, 128, 0x18, 0xff]) {
      expect(unpack(withFlags(flags))).toBeNull();
    }
    const eight = unpack(withFlags(8));
    expect(eight).not.toBeNull();
    expect(eight!.frames[0]!.rearThrow).toBe(true);
    const all = unpack(withFlags(15));
    expect(all).not.toBeNull();
    expect(all!.frames[0]).toMatchObject({ brake: true, drift: true, useItem: true, rearThrow: true });
  });

  it('throws RangeError when packing a non-boolean rearThrow', () => {
    for (const value of [1, 'true', null]) {
      const frame = loose({ rearThrow: value });
      expect(() => pack(packetOf(frame))).toThrow(RangeError);
      expect(() => quantizeInput(frame)).toThrow(RangeError);
    }
  });

  it('quantizes net input preserving rearThrow only when true', () => {
    const base: InputFrame = { ...N, steer: -0.345, throttle: 0.543 };
    const expected: InputFrame = {
      ...N, steer: Math.round(-0.345 * 127) / 127, throttle: Math.round(0.543 * 255) / 255,
    };
    const on: InputFrame = { ...base, rearThrow: true };
    expect(quantizeInput(on)).toStrictEqual({ ...expected, rearThrow: true });
    expect(on).toStrictEqual({ ...base, rearThrow: true });
    for (const input of [{ ...base, rearThrow: false }, { ...base, rearThrow: undefined }, { ...base }]) {
      const before = { ...input };
      const out = quantizeInput(input);
      expect(out).toStrictEqual(expected);
      expectNoKey(out);
      expect(input).toStrictEqual(before);
    }
  });

  it('holds a received rearThrow for exactly ten ticks then returns to neutral', () => {
    const buffer = new InputBuffer({ slot: 1, raceId: 2 });
    expect(buffer.receive({ slot: 1, raceId: 2, latestTick: 3, frames: [F] }, 0)).toBe(true);
    expect(buffer.get(2)).toStrictEqual(N);
    for (let tick = 3; tick <= 13; tick++) expect(buffer.get(tick)).toStrictEqual(F);
    const released = buffer.get(14);
    expect(released).toStrictEqual(N);
    expectNoKey(released);
  });

  it('rejects a packet whose frame carries a non-boolean rearThrow', () => {
    const buffer = new InputBuffer({ slot: 1, raceId: 2 });
    const frame = loose({ rearThrow: 1 });
    expect(buffer.receive({ slot: 1, raceId: 2, latestTick: 3, frames: [frame] }, 0)).toBe(false);
    expect(buffer.get(3)).toStrictEqual(N);
  });
});

// ---- AC§3 スナップショット lastAppliedInput ----

describe('AC§3 snapshot lastAppliedInput', () => {
  const make = () => createRace(4, { karts: 3, itemBoxes: false });
  const row = (id: number) => 29 + id * 61 + 48;
  const inputs: InputFrame[] = [N, F, { ...N, brake: true, rearThrow: true }];
  const flagsOf = (buffer: ArrayBuffer) => {
    const bytes = new Uint8Array(buffer);
    return [bytes[row(0)], bytes[row(1)], bytes[row(2)]];
  };

  it("stores rearThrow in bit 3 of each kart's applied-input flags byte", () => {
    const buffer = encodeSnapshot(make(), 0, 0, inputs);
    expect(buffer.byteLength).toBe(541);
    expect(flagsOf(buffer)).toEqual([0, 12, 9]);
  });

  it('round-trips lastAppliedInput with a canonical rearThrow key', () => {
    const template = make();
    const buffer = encodeSnapshot(make(), 0, 0, inputs);
    const decoded = decodeSnapshot(buffer, template);
    expect(decoded).not.toBeNull();
    expect(decoded!.lastAppliedInput).toStrictEqual(inputs);
    expectNoKey(decoded!.lastAppliedInput[0]!);
    expect(bytesOf(encodeSnapshot(decoded!.state, 0, 0, decoded!.lastAppliedInput))).toEqual(bytesOf(buffer));
  });

  it('encodes legacy inputs byte-identically and never sets bit 3 for them', () => {
    const state = make();
    const off: InputFrame = { ...N, rearThrow: false };
    const omitted = encodeSnapshot(state, 0, 0);
    const neutral = encodeSnapshot(state, 0, 0, [N, N, N]);
    const falsy = encodeSnapshot(state, 0, 0, [off, off, off]);
    expect(bytesOf(neutral)).toEqual(bytesOf(omitted));
    expect(bytesOf(falsy)).toEqual(bytesOf(omitted));
    for (const buffer of [omitted, neutral, falsy]) expect(flagsOf(buffer)).toEqual([0, 0, 0]);
  });

  it('rejects reserved applied-input bits 4-7 and accepts bit 3', () => {
    const template = make();
    const original = new Uint8Array(encodeSnapshot(make(), 0, 0));
    const withFlags = (flags: number): ArrayBuffer => {
      const bytes = original.slice();
      bytes[row(0)] = flags;
      return bytes.buffer;
    };
    for (const flags of [16, 0x80, 0x18]) expect(decodeSnapshot(withFlags(flags), template)).toBeNull();
    const eight = decodeSnapshot(withFlags(8), template);
    expect(eight).not.toBeNull();
    expect(eight!.lastAppliedInput[0]).toStrictEqual({ ...N, rearThrow: true });
    const all = decodeSnapshot(withFlags(15), template);
    expect(all).not.toBeNull();
    expect(all!.lastAppliedInput[0]).toMatchObject({ brake: true, drift: true, useItem: true, rearThrow: true });
  });

  it('throws RangeError for a non-boolean rearThrow in lastAppliedInput', () => {
    expect(() => encodeSnapshot(make(), 0, 0, [N, loose({ rearThrow: 1 }), N])).toThrow(RangeError);
  });
});

// ---- AC§4 ゴースト符号・リプレイ・ミラー ----

describe('AC§4 ghost codec, replay and mirror', () => {
  const LEGACY_FRAMES: InputFrame[] = [
    { ...N, steer: 1, throttle: 1 },
    { ...N, steer: 1, throttle: 1 },
    { ...N, steer: 1, throttle: 1 },
    { steer: -1, throttle: 0, brake: true, drift: true, useItem: true },
  ];

  const replayOptions = { seed: 7, autoRun: false, trackId: 'meadow', karts: 1, itemBoxes: false } as const;

  const rearFrames = (): InputFrame[] =>
    Array.from({ length: 240 }, (_, i): InputFrame => {
      if (i >= 180 && i <= 184) return { ...N, throttle: 1, useItem: true, rearThrow: true };
      if (i === 185) return { ...N, throttle: 1, rearThrow: true };
      return { ...N, throttle: 1 };
    });

  /** ReplayPlayer と live の stepRace を並走させ、tick 186 で onThrow を呼ぶ。 */
  function runReplay(frames: InputFrame[], onThrow: (state: State) => void) {
    const player = new ReplayPlayer({ ...replayOptions, frames });
    const live = createRace(7, { trackId: 'meadow', karts: 1, itemBoxes: false });
    let checked = false;
    for (let i = 0; i < 240; i++) {
      if (player.state.tick === 180) player.state.karts[0]!.item = 'bolt';
      if (live.tick === 180) live.karts[0]!.item = 'bolt';
      player.step();
      stepRace(live, [frames[i]!]);
      if (live.tick === 186) {
        expect(player.state.tick).toBe(186);
        onThrow(player.state);
        onThrow(live);
        checked = true;
      }
    }
    expect(checked).toBe(true);
    return { player, live };
  }

  it('decodes legacy ghost runs with flags 0..7 exactly as before', () => {
    expect(ghostBytes('f/8AA4EABwE=')).toEqual([127, 255, 0, 3, 129, 0, 7, 1]);
    const frames = decodeFrames('f/8AA4EABwE=', 4);
    expect(frames).toStrictEqual(LEGACY_FRAMES);
    frames.forEach(expectNoKey);
    for (let f = 0; f < 8; f++) {
      const decoded = decodeFrames(b64([0, 255, f, 1]), 1);
      expect(decoded).toStrictEqual([
        { steer: 0, throttle: 1, brake: !!(f & 1), drift: !!(f & 2), useItem: !!(f & 4) },
      ]);
      expectNoKey(decoded[0]!);
    }
  });

  it('encodes frames without rearThrow byte-identically to the legacy encoder', () => {
    expect(encodeFrames(LEGACY_FRAMES)).toBe('f/8AA4EABwE=');
    expect(encodeFrames(LEGACY_FRAMES.map((f) => ({ ...f, rearThrow: false })))).toBe('f/8AA4EABwE=');
    expect(encodeFrames(LEGACY_FRAMES.map((f) => ({ ...f, rearThrow: undefined })))).toBe('f/8AA4EABwE=');
  });

  it('encodes rearThrow as ghost flag bit 3 and decodes it back', () => {
    const frame: InputFrame = { ...N, throttle: 1, rearThrow: true };
    const text = encodeFrames([frame, frame]);
    expect(text).toBe('AP8IAg==');
    expect(ghostBytes(text)).toEqual([0, 255, 8, 2]);
    expect(decodeFrames('AP8IAg==', 2)).toStrictEqual([frame, frame]);
  });

  it('round-trips every steer byte, throttle byte and all 16 flag combinations', () => {
    const frames = Array.from({ length: 256 * 16 }, (_, i): InputFrame => ({
      steer: ((i % 255) - 127) / 127,
      throttle: (i % 256) / 255,
      brake: !!(i & 1),
      drift: !!(i & 2),
      useItem: !!(i & 4),
      ...(i & 8 ? { rearThrow: true } : {}),
    }));
    expect(decodeFrames(encodeFrames(frames), frames.length)).toStrictEqual(frames);
  });

  it('does not merge runs that differ only in rearThrow', () => {
    const A: InputFrame = { ...N, throttle: 1 };
    expect(ghostBytes(encodeFrames([A, { ...A, rearThrow: true }, A]))).toEqual([
      0, 255, 0, 1, 0, 255, 8, 1, 0, 255, 0, 1,
    ]);
  });

  it('rejects ghost flag bytes above 15 and accepts 8..15', () => {
    for (const f of [16, 32, 128, 255]) {
      expect(() => decodeFrames(b64([0, 255, f, 1]), 1)).toThrow();
    }
    for (let f = 8; f <= 15; f++) {
      expect(decodeFrames(b64([0, 255, f, 1]), 1)[0]!.rearThrow).toBe(true);
    }
  });

  it('quantizes ghost input preserving rearThrow only when strictly true', () => {
    const base = { ...N, steer: 0.3, throttle: 0.5 };
    const cases: Array<[InputFrame, boolean]> = [
      [{ ...base, rearThrow: true }, true],
      [{ ...base, rearThrow: false }, false],
      [{ ...base, rearThrow: undefined }, false],
      [loose({ steer: 0.3, throttle: 0.5, rearThrow: 1 }), false],
      [loose({ steer: 0.3, throttle: 0.5, rearThrow: 'true' }), false],
      [{ ...base }, false],
    ];
    for (const [input, expected] of cases) {
      const before = { ...input };
      const q = quantizeGhostInput(input);
      if (expected) expect(q.rearThrow).toBe(true);
      else expectNoKey(q);
      expect(quantizeGhostInput(q)).toStrictEqual(q);
      expect(input).toStrictEqual(before);
    }
  });

  it('records rearThrow in replay frames and survives a JSON round trip', () => {
    const recorder = new ReplayRecorder({ ...replayOptions });
    const first = recorder.push({ ...N, steer: 0.3, throttle: 1, useItem: true, rearThrow: true });
    const second = recorder.push({ ...N, throttle: 1 });
    expect(first).toStrictEqual({
      steer: Math.round(0.3 * 127) / 127, throttle: 1, brake: false, drift: false, useItem: true, rearThrow: true,
    });
    expectNoKey(second);
    const frames = recorder.finish().frames;
    expect(frames).toStrictEqual([first, second]);
    expect(JSON.parse(JSON.stringify(frames))).toStrictEqual([first, second]);
  });

  it('replays a rear throw deterministically and identically to the live race', () => {
    const { player, live } = runReplay(rearFrames(), (state) => {
      expect(state.projectiles).toHaveLength(1);
      const p = state.projectiles[0]!;
      const kart = state.karts[0]!;
      expect(p.kind).toBe('bolt');
      expect(cosTo(p, kart)).toBeCloseTo(-1);
      expect(along(p, kart)).toBeLessThan(-2.3);
    });
    expect(player.state).toEqual(live);
  });

  it('replays the same frames without rearThrow as a forward throw', () => {
    const frames = rearFrames().map(({ rearThrow: _rearThrow, ...rest }): InputFrame => rest);
    runReplay(frames, (state) => {
      const p = state.projectiles[0]!;
      const kart = state.karts[0]!;
      expect(cosTo(p, kart)).toBeCloseTo(1);
      expect(along(p, kart)).toBeGreaterThan(0);
    });
  });

  it('keeps rearThrow through mirrorInputFrame', () => {
    const input: InputFrame = { ...N, steer: 0.5, rearThrow: true };
    expect(mirrorInputFrame(input, true)).toStrictEqual({ ...N, steer: -0.5, rearThrow: true });
    expect(mirrorInputFrame(input, false)).toBe(input);
    expectNoKey(mirrorInputFrame({ ...N, steer: 0.5 }, true));
  });

  it('keeps the ghost format version at 1', () => {
    expect(GHOST_FORMAT).toBe(1);
  });
});

// ---- AC§5 シミュレーション ----

describe('AC§5 simulation', () => {
  const armed = (item: Kart['item'], speed?: number): State => {
    const state = race();
    const owner = state.karts[0]!;
    owner.item = item;
    if (speed !== undefined) owner.speed = speed;
    return state;
  };

  const boltBarrier = (): State => {
    const state = armed('barrier');
    const owner = state.karts[0]!;
    owner.effects.orbitKind = 2;
    owner.effects.orbitCount = 3;
    return state;
  };

  it('fires a held bolt backwards when rearThrow is set on the release tick without brake', () => {
    const state = armed('bolt');
    holdAndRelease(state, { ...N, rearThrow: true });
    const owner = state.karts[0]!;
    expect(state.projectiles).toHaveLength(1);
    const p = state.projectiles[0]!;
    expect(p.kind).toBe('bolt');
    expect(p.ownerId).toBe(0);
    expect(cosTo(p, owner)).toBeCloseTo(-1);
    expect(along(p, owner)).toBeCloseTo(-2.3);
    expect(p.life).toBe(5);
    expect(p.bounces).toBe(0);
    expect(p.ownerCleared).toBe(false);
    expect(owner.item).toBeNull();
    expect(owner.effects.holding).toBe(0);
    expect(state.events).toEqual([{ type: 'use', kartId: 0 }]);
  });

  it('throws a held bomb backwards with rearThrow: 2.3 m behind at 24 m/s regardless of kart speed', () => {
    const state = armed('bomb', 30);
    holdAndRelease(state, { ...N, rearThrow: true });
    const owner = state.karts[0]!;
    const p = state.projectiles[0]!;
    expect(cosTo(p, owner)).toBeCloseTo(-1);
    expect(along(p, owner)).toBeCloseTo(-2.3);
    expect(p.speed).toBe(24);
    expect(p.aux).toBe(2.5);
    expect(p.life).toBe(2.5);
  });

  it('keeps forward bolt and bomb throws unchanged when neither brake nor rearThrow is set', () => {
    for (const release of [N, { ...N, rearThrow: false }]) {
      const bolt = armed('bolt');
      holdAndRelease(bolt, release);
      expect(cosTo(bolt.projectiles[0]!, bolt.karts[0]!)).toBeCloseTo(1);
      expect(along(bolt.projectiles[0]!, bolt.karts[0]!)).toBeCloseTo(2.3);

      const bomb = armed('bomb', 30);
      holdAndRelease(bomb, release);
      expect(cosTo(bomb.projectiles[0]!, bomb.karts[0]!)).toBeCloseTo(1);
      expect(along(bomb.projectiles[0]!, bomb.karts[0]!)).toBeCloseTo(4);
      expect(bomb.projectiles[0]!.speed).toBe(54);
    }
  });

  it.each(['bolt', 'bomb'] as const)(
    'produces the same projectile for rearThrow-only, brake-only and brake+rearThrow releases',
    (item) => {
      const releases: InputFrame[] = [
        { ...N, rearThrow: true },
        { ...N, brake: true },
        { ...N, brake: true, rearThrow: true },
      ];
      const [rear, brake, both] = releases.map((release) => {
        const state = armed(item, 30);
        holdAndRelease(state, release);
        return state;
      }) as [State, State, State];
      expect(rear.projectiles).toHaveLength(1);
      expect(rear.projectiles).toEqual(brake.projectiles);
      expect(rear.projectiles).toEqual(both.projectiles);
      expect(brake.projectiles).toEqual(both.projectiles);
      expect(rear).toEqual(brake);
      expect(rear).toEqual(both);
      expect(brake).toEqual(both);
    },
  );

  it('preserves the brake-only backward throw exactly', () => {
    const state = armed('bolt');
    holdAndRelease(state, { ...N, brake: true });
    expect(cosTo(state.projectiles[0]!, state.karts[0]!)).toBeCloseTo(-1);
    expect(along(state.projectiles[0]!, state.karts[0]!)).toBeCloseTo(-2.3);
  });

  it('uses only the release-tick frame: rearThrow during the hold alone throws forward', () => {
    const state = armed('bolt');
    const owner = state.karts[0]!;
    for (let i = 0; i < 5; i++) useItem(state, owner, { ...N, useItem: true, rearThrow: true });
    useItem(state, owner, N);
    expect(cosTo(state.projectiles[0]!, owner)).toBeCloseTo(1);
    expect(along(state.projectiles[0]!, owner)).toBeCloseTo(2.3);
  });

  it('uses only the release-tick frame: rearThrow first set on release throws backward', () => {
    const state = armed('bolt');
    const owner = state.karts[0]!;
    for (let i = 0; i < 5; i++) useItem(state, owner, { ...N, useItem: true });
    useItem(state, owner, { ...N, rearThrow: true });
    expect(cosTo(state.projectiles[0]!, owner)).toBeCloseTo(-1);
    expect(along(state.projectiles[0]!, owner)).toBeCloseTo(-2.3);
  });

  it('never throws from rearThrow alone', () => {
    const state = armed('bolt');
    const owner = state.karts[0]!;
    for (let i = 0; i < 10; i++) useItem(state, owner, { ...N, rearThrow: true });
    expect(state.projectiles).toHaveLength(0);
    expect(owner.item).toBe('bolt');
    expect(owner.effects.holding).toBe(0);
    expect(state.events.filter((e) => e.type === 'use')).toHaveLength(0);
  });

  it('fires all three bolt-barrier charges backwards on rearThrow presses', () => {
    const state = boltBarrier();
    const owner = state.karts[0]!;
    for (let charge = 0; charge < 3; charge++) {
      useItem(state, owner, { ...N, useItem: true, rearThrow: true });
      useItem(state, owner, N);
      const p = state.projectiles[charge]!;
      expect(p.kind).toBe('bolt');
      expect(cosTo(p, owner)).toBeCloseTo(-1);
      expect(along(p, owner)).toBeCloseTo(-2.3);
      expect(p.ownerCleared).toBe(false);
      expect(owner.effects.orbitCount).toBe(2 - charge);
    }
    expect(owner.item).toBeNull();
    expect(owner.effects.orbitKind).toBe(0);
    expect(state.traps).toHaveLength(0);
  });

  it('keeps a bolt barrier forward under brake alone and backward under brake plus rearThrow', () => {
    const braked = boltBarrier();
    useItem(braked, braked.karts[0]!, { ...N, useItem: true, brake: true });
    expect(cosTo(braked.projectiles[0]!, braked.karts[0]!)).toBeCloseTo(1);
    expect(along(braked.projectiles[0]!, braked.karts[0]!)).toBeCloseTo(2.3);

    const both = boltBarrier();
    useItem(both, both.karts[0]!, { ...N, useItem: true, brake: true, rearThrow: true });
    expect(cosTo(both.projectiles[0]!, both.karts[0]!)).toBeCloseTo(-1);
    expect(along(both.projectiles[0]!, both.karts[0]!)).toBeCloseTo(-2.3);
  });

  it('initialises a directly assigned barrier and fires it backwards with rearThrow', () => {
    const state = armed('barrier');
    const owner = state.karts[0]!;
    expect(owner.effects.orbitCount).toBe(0);
    useItem(state, owner, { ...N, useItem: true, rearThrow: true });
    expect(state.projectiles).toHaveLength(1);
    expect(cosTo(state.projectiles[0]!, owner)).toBeCloseTo(-1);
    expect(along(state.projectiles[0]!, owner)).toBeCloseTo(-2.3);
    expect(owner.effects.orbitKind).toBe(2);
    expect(owner.effects.orbitCount).toBe(2);
    expect(owner.item).toBe('barrier');
  });

  it('decides a barrier shot on the press edge only', () => {
    const state = boltBarrier();
    const owner = state.karts[0]!;
    useItem(state, owner, { ...N, useItem: true });
    expect(cosTo(state.projectiles[0]!, owner)).toBeCloseTo(1);
    useItem(state, owner, { ...N, useItem: true, rearThrow: true });
    expect(cosTo(state.projectiles[0]!, owner)).toBeCloseTo(1);
    expect(state.projectiles).toHaveLength(1);
    expect(owner.effects.orbitCount).toBe(2);
  });

  it.each(['trap', 'decoy', 'barrier(orbitKind 1, orbitCount 3)'] as const)(
    'leaves trap, decoy and trap-barrier placement unchanged by rearThrow',
    (variant) => {
      const run = (extra: Partial<InputFrame>): State => {
        const state = armed(variant === 'trap' || variant === 'decoy' ? variant : 'barrier');
        const owner = state.karts[0]!;
        if (variant !== 'trap' && variant !== 'decoy') {
          owner.effects.orbitKind = 1;
          owner.effects.orbitCount = 3;
        }
        useItem(state, owner, { ...N, useItem: true, ...extra });
        useItem(state, owner, { ...N, ...extra });
        return state;
      };
      const rear = run({ rearThrow: true });
      const plain = run({});
      expect(rear).toEqual(plain);
      expect(along(rear.traps[0]!, rear.karts[0]!)).toBeCloseTo(-2.6);
      expect(rear.projectiles).toHaveLength(0);
    },
  );

  it.each(['dash', 'tripleDash', 'rapidDash', 'aura', 'storm', 'ink', 'autopilot', 'seeker', 'skycomet'] as const)(
    'has no effect on any other item',
    (item) => {
      const run = (extra: Partial<InputFrame>): State => {
        const state = armed(item);
        const owner = state.karts[0]!;
        useItem(state, owner, N);
        useItem(state, owner, { ...N, useItem: true, ...extra });
        useItem(state, owner, { ...N, ...extra });
        return state;
      };
      const rear = run({ rearThrow: true });
      const plain = run({});
      expect(rear).toEqual(plain);
      if (item === 'seeker') expect(cosTo(rear.projectiles[0]!, rear.karts[0]!)).toBeCloseTo(1);
    },
  );

  /** solo() で 60 tick 走らせ、指定のリリースフレームで bolt を投げる。 */
  const throwViaStepRace = (release: InputFrame): State => {
    const state = solo();
    for (let i = 0; i < 60; i++) stepRace(state, [{ ...N, throttle: 1 }]);
    state.karts[0]!.item = 'bolt';
    stepRace(state, [{ ...N, throttle: 1, useItem: true, rearThrow: true }]);
    stepRace(state, [release]);
    return state;
  };

  it('passes rearThrow through stepRace input normalisation', () => {
    const state = throwViaStepRace({ ...N, throttle: 1, rearThrow: true });
    expect(state.projectiles).toHaveLength(1);
    expect(cosTo(state.projectiles[0]!, state.karts[0]!)).toBeCloseTo(-1);
    expect(along(state.projectiles[0]!, state.karts[0]!)).toBeLessThan(-2.3);
  });

  it.each([1, 'true'])('treats non-boolean rearThrow as false at the stepRace boundary', (value) => {
    const state = throwViaStepRace(loose({ throttle: 1, rearThrow: value }));
    expect(state.projectiles).toHaveLength(1);
    expect(cosTo(state.projectiles[0]!, state.karts[0]!)).toBeCloseTo(1);
    expect(along(state.projectiles[0]!, state.karts[0]!)).toBeGreaterThan(0);
  });

  it('does not slow the kart: kinematics match a forward throw tick for tick', () => {
    const base = solo();
    for (let i = 0; i < 90; i++) stepRace(base, [{ ...N, throttle: 1 }]);
    const A = structuredClone(base);
    const B = structuredClone(base);
    const C = structuredClone(base);
    for (const state of [A, B, C]) state.karts[0]!.item = 'bolt';

    const pick = ({ x, y, z, heading, speed, steer, trackDistance, lateralOffset, boostTime, driftTime }: Kart) =>
      ({ x, y, z, heading, speed, steer, trackDistance, lateralOffset, boostTime, driftTime });
    let ticks = 0;
    const step = (a: InputFrame, b: InputFrame, c: InputFrame) => {
      stepRace(A, [a]);
      stepRace(B, [b]);
      stepRace(C, [c]);
      ticks++;
      expect(pick(A.karts[0]!)).toEqual(pick(B.karts[0]!));
    };

    const hold: InputFrame = { ...N, throttle: 1, useItem: true };
    for (let i = 0; i < 5; i++) step({ ...hold, rearThrow: true }, hold, hold);
    step({ ...N, throttle: 1, rearThrow: true }, { ...N, throttle: 1 }, { ...N, brake: true });
    expect(cosTo(A.projectiles[0]!, A.karts[0]!)).toBeCloseTo(-1);
    expect(cosTo(B.projectiles[0]!, B.karts[0]!)).toBeCloseTo(1);
    expect(cosTo(C.projectiles[0]!, C.karts[0]!)).toBeCloseTo(-1);
    expect(A.karts[0]!.speed).toBeGreaterThan(C.karts[0]!.speed);
    const drive: InputFrame = { ...N, throttle: 1 };
    for (let i = 0; i < 20; i++) step(drive, drive, drive);
    expect(ticks).toBe(26);
  });

  const manualInput = (tick: number): InputFrame => ({ ...N, throttle: 1, steer: tick % 120 < 60 ? 0.3 : -0.3 });

  it('leaves the whole race state unchanged when no item is used', () => {
    const rear = createRace(11);
    const plain = createRace(11);
    const inputsFor = (state: State, own: InputFrame) =>
      state.karts.map((kart, i) => (i === 0 ? own : getAIInput(state, kart.id)));
    for (let tick = 0; tick < 780; tick++) {
      stepRace(rear, inputsFor(rear, { ...manualInput(tick), rearThrow: true }));
      stepRace(plain, inputsFor(plain, manualInput(tick)));
      if ((tick + 1) % 100 === 0) expect(rear).toEqual(plain);
    }
    expect(rear).toEqual(plain);
  });

  it('never emits rearThrow from the CPU driver', () => {
    const state = createRace(11);
    let emitted = 0;
    for (let tick = 0; tick < 780; tick++) {
      const ai = state.karts.map((kart) => getAIInput(state, kart.id));
      emitted += ai.filter((input) => input.rearThrow === true).length;
      stepRace(state, ai.map((input, i) => (i === 0 ? { ...manualInput(tick), rearThrow: true } : input)));
    }
    expect(emitted).toBe(0);
  });

  it('drops rearThrow while autopilot replaces the controls', () => {
    const state = race();
    const owner = state.karts[0]!;
    owner.effects.autoTime = 2;
    const { input } = getKartModifiers(state, owner, { ...N, useItem: true, rearThrow: true });
    expect(input.rearThrow).not.toBe(true);
    expect(input).toEqual({ ...getAIInput(state, owner.id), useItem: false });
  });

  it('keeps the item shield and hold state independent of rearThrow', () => {
    const state = armed('bolt');
    const owner = state.karts[0]!;
    for (let i = 0; i < 30; i++) {
      useItem(state, owner, { ...N, useItem: true, rearThrow: true });
      expect(owner.effects.holding).toBe(1);
      expect(owner.item).toBe('bolt');
      expect(state.projectiles).toHaveLength(0);
    }
    expect(owner.effects.aiHoldTicks).toBe(30);
  });
});

// ---- AC§6 Controls 連携 ----

// src/input/Controls.test.ts の疑似 DOM ハーネスを複製（SPEC §4.0）。
class FakeElement extends EventTarget {
  readonly classes = new Set<string>();
  readonly style: Record<string, string> = {};
  readonly children = new Map<string, FakeElement>();
  rect = { left: 0, top: 0, width: 200, height: 200 };
  readonly classList = {
    add: (name: string) => void this.classes.add(name),
    remove: (name: string) => void this.classes.delete(name),
    toggle: (name: string, force?: boolean) => {
      if (force ?? !this.classes.has(name)) this.classes.add(name);
      else this.classes.delete(name);
    },
  };
  setAttribute(): void {}
  matches(): boolean { return false; }
  hasPointerCapture(): boolean { return false; }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  getBoundingClientRect() { return this.rect; }
  querySelector(selector: string): FakeElement | null { return this.children.get(selector) ?? null; }
}

const IDS = ['steering-pad', 'steering-knob', 'auto-accelerate', 'accelerate', 'brake', 'drift', 'use-item', 'rear-view'];

function fire(target: EventTarget, type: string, props: Record<string, unknown> = {}): void {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, props);
  target.dispatchEvent(event);
}

describe('AC§6 Controls integration', () => {
  let win: EventTarget;
  let root: FakeElement;
  let controls: Controls;
  let gamepads: unknown[] = [];

  beforeEach(() => {
    win = new EventTarget();
    root = new FakeElement();
    for (const id of IDS) root.children.set(`#${id}`, new FakeElement());
    gamepads = [];
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal('navigator', { getGamepads: () => gamepads });
    controls = new Controls(root as unknown as HTMLElement);
    controls.setEnabled(true);
    controls.setAutoAccelerate(true);
  });

  afterEach(() => {
    controls.dispose();
    vi.unstubAllGlobals();
  });

  const keyDown = (code: string, repeat = false) => fire(win, 'keydown', { code, repeat });
  const keyUp = (code: string) => fire(win, 'keyup', { code });
  const element = (id: string) => root.children.get(`#${id}`)!;
  const pointer = (id: string, type: string, pointerId: number) =>
    fire(element(id), type, { pointerType: 'touch', pointerId });

  /** 17 ボタンのゲームパッドを差し込み、指定ボタンだけを押下状態にする。 */
  const pressPad = (...pressed: number[]) => {
    gamepads = [{
      connected: true,
      index: 0,
      id: 'pad',
      mapping: 'standard',
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, (_, i) => ({
        pressed: pressed.includes(i), touched: pressed.includes(i), value: pressed.includes(i) ? 1 : 0,
      })),
    }];
  };

  const racing = (): State => {
    const state = createRace(1);
    state.phase = 'racing';
    return state;
  };

  it.each(['KeyB', 'KeyC'])('sets rearThrow while %s is held during racing and clears it on release', (code) => {
    const state = racing();
    keyDown(code);
    expect(controls.sample(state, 0)).toEqual({ ...N, throttle: 1, rearThrow: true });
    keyUp(code);
    const released = controls.sample(state, 0);
    expect(released).toEqual({ ...N, throttle: 1 });
    expectNoKey(released);
  });

  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])(
    'sets rearThrow while the touch rear-view button is held and clears it on %s',
    (release) => {
      const state = racing();
      pointer('rear-view', 'pointerdown', 1);
      expect(controls.sample(state, 0).rearThrow).toBe(true);
      pointer('rear-view', release, 1);
      expectNoKey(controls.sample(state, 0));
    },
  );

  it.each([8, 10, 11])('sets rearThrow while gamepad button %s is held without producing driving input', (button) => {
    const state = racing();
    controls.setAutoAccelerate(false);
    pressPad(button);
    expect(controls.sample(state, 0)).toEqual({ ...N, rearThrow: true });
    pressPad();
    const released = controls.sample(state, 0);
    expect(released).toEqual(N);
    expectNoKey(released);
  });

  it('omits rearThrow when rear view is not held', () => {
    const frame = controls.sample(racing(), 0);
    expect(frame).toEqual({ ...N, throttle: 1 });
    expectNoKey(frame);
  });

  it('stays neutral during countdown and after the finish even with rear view held', () => {
    const state = racing();
    keyDown('KeyB');
    state.phase = 'countdown';
    const countdown = controls.sample(state, 0);
    expect(countdown).toEqual({ ...N, throttle: 1 });
    expectNoKey(countdown);
    state.phase = 'finished';
    const finished = controls.sample(state, 0);
    expect(finished).toEqual(N);
    expectNoKey(finished);
  });

  it('stays neutral while disabled', () => {
    const state = racing();
    keyDown('KeyB');
    controls.setEnabled(false);
    keyDown('KeyB');
    pressPad(8);
    const frame = controls.sample(state, 0);
    expect(frame).toEqual(N);
    expectNoKey(frame);
  });

  it('clears rearThrow on reset and requires a fresh press', () => {
    const state = racing();
    keyDown('KeyB');
    pressPad(8);
    controls.reset();
    expectNoKey(controls.sample(state, 0));
    keyDown('KeyB', true);
    expectNoKey(controls.sample(state, 0));
    pressPad();
    controls.sample(state, 0); // ボタン 8 の解放をポーリングで観測させる
    pressPad(8);
    expect(controls.sample(state, 0).rearThrow).toBe(true);
  });

  it('combines rear view with the item button without braking or cutting throttle', () => {
    const state = racing();
    controls.setAutoAcceleratePreference(true);
    keyDown('KeyB');
    keyDown('KeyE');
    const pressed = controls.sample(state, 0);
    keyUp('KeyE');
    const released = controls.sample(state, 0);
    expect(pressed).toEqual({ ...N, throttle: 1, useItem: true, rearThrow: true });
    expect(released).toEqual({ ...N, throttle: 1, rearThrow: true });
    expect(pressed.brake).toBe(false);
    expect(released.brake).toBe(false);
  });

  it('keeps brake and rearThrow independent', () => {
    const state = racing();
    controls.setAutoAcceleratePreference(true);
    keyDown('KeyB');
    keyDown('ArrowDown');
    expect(controls.sample(state, 0)).toEqual({ ...N, brake: true, rearThrow: true });
    keyUp('KeyB');
    const brakeOnly = controls.sample(state, 0);
    expect(brakeOnly).toEqual({ ...N, brake: true });
    expectNoKey(brakeOnly);
  });

  it('supports touch rear view held while the item button is tapped', () => {
    const state = racing();
    pointer('rear-view', 'pointerdown', 1);
    pointer('use-item', 'pointerdown', 2);
    const pressed = controls.sample(state, 0);
    expect(pressed.useItem).toBe(true);
    expect(pressed.rearThrow).toBe(true);
    pointer('use-item', 'pointerup', 2);
    const released = controls.sample(state, 0);
    expect(released.useItem).toBe(false);
    expect(released.rearThrow).toBe(true);
  });

  it('does not disturb the rearView getter when sampling', () => {
    const state = racing();
    keyDown('KeyB');
    const first = controls.sample(state, 0);
    const second = controls.sample(state, 0);
    expect(first).toEqual(second);
    expect(controls.rearView).toBe(true);
  });

  it('keeps rearThrow in mirror mode while flipping only the steer', () => {
    const state = racing();
    controls.setAutoAcceleratePreference(true);
    keyDown('KeyB');
    keyDown('ArrowRight');
    controls.mirrored = false;
    const plain = controls.sample(state, 0);
    controls.mirrored = true;
    const mirrored = controls.sample(state, 0);
    expect(plain.rearThrow).toBe(true);
    expect(mirrored.rearThrow).toBe(true);
    expect(plain.steer).not.toBe(0);
    expect(mirrored.steer).toBe(-plain.steer);
    expect(mirrored).toEqual({ ...plain, steer: -plain.steer });
  });

  it('keeps rearThrow through steer assist', () => {
    const state = racing();
    controls.setSteerAssist(true);
    keyDown('KeyB');
    expect(controls.sample(state, 0).rearThrow).toBe(true);
  });

  it('throws a bolt backwards from Controls input without slowing the kart', () => {
    const state = createRace(1, { trackId: 'meadow', karts: 1, itemBoxes: false });
    while (state.phase !== 'racing') stepRace(state, [N]);
    for (let i = 0; i < 60; i++) stepRace(state, [{ ...N, throttle: 1 }]);
    controls.setAutoAcceleratePreference(true);
    const A = state;
    const B = structuredClone(state);
    A.karts[0]!.item = 'bolt';
    B.karts[0]!.item = 'bolt';

    const pick = ({ x, z, heading, speed, trackDistance }: Kart) => ({ x, z, heading, speed, trackDistance });
    const passed: InputFrame[] = [];
    const tick = () => {
      const frame = controls.sample(A, 0);
      const { rearThrow: _rearThrow, ...stripped } = frame;
      passed.push(frame);
      stepRace(A, [frame]);
      stepRace(B, [stripped]);
      expect(pick(A.karts[0]!)).toEqual(pick(B.karts[0]!));
    };

    keyDown('KeyB');
    keyDown('KeyE');
    for (let i = 0; i < 5; i++) tick();
    keyUp('KeyE');
    tick();
    expect(cosTo(A.projectiles[0]!, A.karts[0]!)).toBeCloseTo(-1);
    expect(along(A.projectiles[0]!, A.karts[0]!)).toBeLessThan(-2.3);
    expect(cosTo(B.projectiles[0]!, B.karts[0]!)).toBeCloseTo(1);
    for (let i = 0; i < 10; i++) tick();

    expect(passed).toHaveLength(16);
    for (const frame of passed) {
      expect(frame.brake).toBe(false);
      expect(frame.throttle).toBe(1);
    }
  });
});
