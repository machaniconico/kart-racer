import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRace } from '../sim/race';
import type { RaceEvent, RaceState } from '../sim/types';

vi.mock('./itemSounds', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./itemSounds')>()),
  playFallSound: vi.fn(),
  playHitSound: vi.fn(),
}));

import { AudioEngine } from './AudioEngine';
import * as sounds from './itemSounds';

let oscillators = 0;
let noiseSources = 0;
const notes: number[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  notes.length = 0;
});
afterEach(() => vi.useRealTimers());

function fakeContext(state = 'running') {
  const param = () => ({ value: 0, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() });
  const node = () => ({
    connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
    gain: param(),
    frequency: param(),
    Q: { value: 0 },
  });
  return class {
    state = state;
    currentTime = 1;
    sampleRate = 8000;
    destination = {};
    createGain = node;
    createOscillator = () => {
      oscillators++;
      const oscillator = node();
      oscillator.frequency.setValueAtTime.mockImplementation((hz: number) => { notes.push(hz); });
      return oscillator;
    };
    createBiquadFilter = node;
    createBufferSource = () => { noiseSources++; return node(); };
    createBuffer = (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) });
    resume = async () => {};
    suspend = async () => {};
    close = async () => {};
  };
}

async function readyEngine(): Promise<AudioEngine> {
  const engine = new AudioEngine(0);
  await engine.unlock();
  const state = createRace(1, { karts: 1 });
  state.phase = 'racing';
  engine.update(state);
  return engine;
}

describe('AudioEngine hit branching', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { AudioContext: fakeContext() });
    vi.stubGlobal('performance', { now: () => 0 });
    vi.mocked(sounds.playFallSound).mockClear();
    vi.mocked(sounds.playHitSound).mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  const hit = (value?: number): RaceEvent[] => [{ type: 'hit', kartId: 0, ...(value === undefined ? {} : { value }) }];

  it('value 2 plays the pit fall sound only', async () => {
    (await readyEngine()).playEvents(hit(2));
    expect(sounds.playFallSound).toHaveBeenCalledTimes(1);
    expect(sounds.playHitSound).not.toHaveBeenCalled();
  });

  it('value 1 (band) plays the current hit sound', async () => {
    (await readyEngine()).playEvents(hit(1));
    expect(sounds.playHitSound).toHaveBeenCalledTimes(1);
    expect(sounds.playFallSound).not.toHaveBeenCalled();
  });

  it('no value (rail) plays the current hit sound', async () => {
    (await readyEngine()).playEvents(hit());
    expect(sounds.playHitSound).toHaveBeenCalledTimes(1);
    expect(sounds.playFallSound).not.toHaveBeenCalled();
  });
});

describe('AudioEngine start dash cue', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { AudioContext: fakeContext() });
    vi.stubGlobal('performance', { now: () => 0 });
  });
  afterEach(() => vi.unstubAllGlobals());

  const oscillatorsFor = async (events: RaceEvent[]): Promise<number> => {
    const engine = await readyEngine();
    const before = oscillators;
    engine.playEvents(events);
    return oscillators - before;
  };

  it('a GO-tick boost (value 2) adds a rocket whoop on top of the boost sound', async () => {
    const plain = await oscillatorsFor([{ type: 'boost', kartId: 0 }]);
    expect(plain).toBeGreaterThan(0);
    expect(await oscillatorsFor([{ type: 'boost', kartId: 0, value: 2 }])).toBe(plain + 1);
  });

  it("another kart's start dash stays silent", async () => {
    expect(await oscillatorsFor([{ type: 'boost', kartId: 3, value: 2 }])).toBe(0);
  });
});

describe('AudioEngine race BGM', () => {
  beforeEach(() => vi.stubGlobal('window', { AudioContext: fakeContext() }));
  afterEach(() => vi.unstubAllGlobals());

  it('starts the selected course once on racing and stops on finish or dispose', async () => {
    const engine = new AudioEngine(0);
    await engine.unlock();
    const state = createRace(1, { karts: 1, trackId: 'snowpeak' });
    engine.update(state);
    expect(vi.getTimerCount()).toBe(0);
    state.phase = 'racing';
    engine.update(state);
    engine.update(state);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(25);
    expect(notes[0]).toBeCloseTo(659.255, 3);
    state.phase = 'finished';
    engine.update(state);
    expect(vi.getTimerCount()).toBe(0);
    state.phase = 'racing';
    engine.update(state);
    expect(vi.getTimerCount()).toBe(1);
    engine.dispose();
    expect(vi.getTimerCount()).toBe(0);
    engine.update(state);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not schedule music when WebAudio is unavailable or stays suspended', async () => {
    const state = createRace(1, { karts: 1 });
    state.phase = 'racing';
    vi.stubGlobal('window', {});
    const unavailable = new AudioEngine(0);
    await unavailable.unlock();
    unavailable.update(state);
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal('window', { AudioContext: fakeContext('suspended') });
    const suspended = new AudioEngine(0);
    await suspended.unlock();
    suspended.update(state);
    vi.advanceTimersByTime(100);
    expect(notes).toEqual([]);
    suspended.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('AudioEngine racing cues', () => {
  let engine: AudioEngine;
  let state: RaceState;
  beforeEach(async () => {
    vi.stubGlobal('window', { AudioContext: fakeContext() });
    engine = new AudioEngine(0);
    await engine.unlock();
    state = createRace(1, { karts: 2, laps: 3 });
    state.phase = 'racing';
    engine.update(state);
  });
  afterEach(() => { engine.dispose(); vi.unstubAllGlobals(); });

  it('chimes once on each upward drift threshold crossing, rearming on release', () => {
    for (const driftTime of [0.64, 0.65, 0.66, 1.49, 1.5, 1.51, 0, 0.65]) {
      state.karts[0]!.driftTime = driftTime;
      engine.update(state);
    }
    expect(notes).toEqual([880, 1175, 880]);
  });

  it('plays a low note and one noise hit only on the landing frame', () => {
    const before = noiseSources;
    for (const airTime of [0.2, 0.1, 0, 0]) {
      state.karts[0]!.airTime = airTime;
      engine.update(state);
    }
    expect(notes).toHaveLength(1);
    expect(notes[0]).toBeLessThan(150);
    expect(noiseSources - before).toBe(1);
  });

  it('does not replay drift or landing cues after unmuting', () => {
    state.karts[0]!.airTime = 0.3;
    engine.update(state);
    engine.setMuted(true);
    state.karts[0]!.airTime = 0;
    state.karts[0]!.driftTime = 1.5;
    engine.update(state);
    engine.setMuted(false);
    engine.update(state);
    expect(notes).toEqual([]);
  });

  it('enters the final lap on the local completed-lap event even if the prior snapshot is stale', () => {
    engine.playEvents([{ type: 'lap', kartId: 1, value: 2 }]);
    expect(notes).toEqual([]);
    engine.playEvents([{ type: 'lap', kartId: 0, value: 2 }]);
    expect(notes).toHaveLength(3);
    expect(notes).toEqual([...notes].sort((a, b) => a - b));
    vi.advanceTimersByTime(25);
    expect(notes[3]).toBeCloseTo(554.365, 3);
    notes.length = 0;
    engine.playEvents([{ type: 'lap', kartId: 0, value: 3 }]);
    expect(notes).toHaveLength(2);
  });

  it('uses the local lap when the event has no value', () => {
    state.karts[0]!.lap = state.laps;
    engine.playEvents([{ type: 'lap', kartId: 0 }]);
    expect(notes).toHaveLength(3);
  });

  it('does not play the final-lap jingle for a single-lap race', () => {
    state.laps = 1;
    engine.playEvents([{ type: 'lap', kartId: 0, value: 1 }]);
    expect(notes).toHaveLength(2);
  });

  it('keeps the final-lap BGM change across mute and pause', () => {
    engine.setMuted(true);
    engine.playEvents([{ type: 'lap', kartId: 0, value: 2 }]);
    expect(notes).toEqual([]);
    engine.suspend();
    expect(vi.getTimerCount()).toBe(0);
    engine.setMuted(false);
    engine.update(state);
    vi.advanceTimersByTime(25);
    expect(notes[0]).toBeCloseTo(554.365, 3);
  });

  it('uses distinct sounds for jump trick and slipstream instead of the default boost', () => {
    engine.playEvents([{ type: 'boost', kartId: 0, value: 1 }]);
    const normal = notes.splice(0);
    engine.playEvents([{ type: 'boost', kartId: 0, value: 3 }]);
    const trick = notes.splice(0);
    engine.playEvents([{ type: 'boost', kartId: 0, value: 4 }]);
    expect(trick.length).toBeGreaterThan(0);
    expect(notes.length).toBeGreaterThan(0);
    expect(trick).not.toEqual(normal);
    expect(notes).not.toEqual(normal);
    expect(notes).not.toEqual(trick);
  });
});
