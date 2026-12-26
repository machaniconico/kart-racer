import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRace } from '../sim/race';
import type { RaceEvent, RaceState } from '../sim/types';

vi.mock('./itemSounds', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./itemSounds')>()),
  playFallSound: vi.fn(),
  playHitSound: vi.fn(),
}));

import { AudioEngine } from './AudioEngine';
import { stepNotePlan } from './BgmSequencer';
import * as sounds from './itemSounds';

let oscillators = 0;
let noiseSources = 0;
const notes: number[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  notes.length = 0;
});
afterEach(() => vi.useRealTimers());

const fakeParam = () => ({ value: 0, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(),
  linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() });

function fakeNode() {
  return {
    connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
    gain: fakeParam(),
    frequency: fakeParam(),
    Q: { value: 0 },
    onended: null as (() => void) | null,
  };
}

type NodeKind = 'gain' | 'tone' | 'filter' | 'noise';
type FakeNode = ReturnType<typeof fakeNode>;

function fakeContext(state = 'running', capture?: (kind: NodeKind, node: FakeNode) => void) {
  const node = (kind: NodeKind) => {
    const created = fakeNode();
    capture?.(kind, created);
    return created;
  };
  return class {
    state = state;
    currentTime = 1;
    sampleRate = 8000;
    destination = {};
    createGain = () => node('gain');
    createOscillator = () => {
      oscillators++;
      const oscillator = node('tone');
      oscillator.frequency.setValueAtTime.mockImplementation((hz: number) => { notes.push(hz); });
      return oscillator;
    };
    createBiquadFilter = () => node('filter');
    createBufferSource = () => { noiseSources++; return node('noise'); };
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

describe('AudioEngine layered effects', () => {
  let engine: AudioEngine;
  let nodes: Record<NodeKind, FakeNode[]>;

  beforeEach(async () => {
    nodes = { gain: [], tone: [], filter: [], noise: [] };
    vi.stubGlobal('window', { AudioContext: fakeContext('running', (kind, node) => nodes[kind].push(node)) });
    engine = await readyEngine();
  });
  afterEach(() => { engine.dispose(); vi.unstubAllGlobals(); });

  it.each([
    ['countdown', 2, 0],
    ['go', 4, 1],
    ['pickup', 4, 0],
    ['use', 1, 1],
    ['finish', 7, 0],
    ['block', 3, 1],
    ['explode', 2, 2],
    ['storm', 1, 3],
    ['ink', 3, 1],
    ['aura_start', 7, 0],
    ['auto_start', 3, 2],
  ] as const)('%s schedules %i pitched voices and %i noise layers through master', (type, tones, noise) => {
    const before = nodes.noise.length;
    const kartId = type === 'countdown' || type === 'go' ? -1 : 0;
    engine.playEvents([{ type, kartId }]);
    expect(notes).toHaveLength(tones);
    expect(nodes.noise.length - before).toBe(noise);

    const master = nodes.gain[0]!;
    const effectsBus = nodes.gain[3]!;
    const sfxBus = nodes.gain[2]!;
    expect(effectsBus.connect).toHaveBeenCalledWith(sfxBus);
    expect(sfxBus.connect).toHaveBeenCalledWith(master);
    const envelopes = nodes.gain.filter(node => node.gain.linearRampToValueAtTime.mock.calls.length > 0);
    expect(envelopes).toHaveLength(tones + noise);
    for (const envelope of envelopes) {
      expect(envelope.connect).toHaveBeenCalledWith(effectsBus);
      const [peak] = envelope.gain.linearRampToValueAtTime.mock.calls[0]!;
      expect(peak).toBeGreaterThan(0);
      expect(peak).toBeLessThanOrEqual(0.18);
    }
  });

  it('leaves a single countdown at full level and attenuates stacked impacts until they end', () => {
    const bus = nodes.gain[3]!;
    engine.playEvents([{ type: 'countdown', kartId: -1 }]);
    expect(bus.gain.setValueAtTime).not.toHaveBeenCalled();
    for (let i = 0; i < 6; i++) engine.playEvents([{ type: 'explode', kartId: 0 }]);
    expect(bus.gain.setValueAtTime.mock.lastCall?.[0]).toBeLessThan(0.2);
    const voices = [...nodes.tone.slice(2), ...nodes.noise.slice(1)];
    for (const voice of voices) voice.onended?.();
    expect(bus.gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 1, 0.025);
  });

  it('plays the real impact and pitfall voices, including a pitfall tail under 0.55 seconds', async () => {
    const actual = await vi.importActual<typeof sounds>('./itemSounds');
    vi.mocked(sounds.playHitSound).mockImplementationOnce(actual.playHitSound);
    vi.mocked(sounds.playFallSound).mockImplementationOnce(actual.playFallSound);
    engine.playEvents([{ type: 'hit', kartId: 0 }]);
    expect(nodes.tone.slice(2)).toHaveLength(2);
    expect(nodes.noise.slice(1)).toHaveLength(2);
    const beforeFall = nodes.tone.length;
    engine.playEvents([{ type: 'hit', kartId: 0, value: 2 }]);
    const fallTones = nodes.tone.slice(beforeFall);
    expect(fallTones).toHaveLength(4);
    expect(nodes.noise.slice(3)).toHaveLength(1);
    for (const voice of [...fallTones, ...nodes.noise.slice(3)]) {
      expect(voice.stop.mock.calls[0]![0]).toBeLessThanOrEqual(1.55);
    }
  });

  it('opens the engine low-pass with speed and closes it again at idle', () => {
    const filter = nodes.filter[0]!;
    const state = createRace(1, { karts: 1 });
    state.phase = 'racing';
    for (const speed of [20, 65, 0]) {
      state.karts[0]!.speed = speed;
      engine.update(state);
    }
    const cutoffs = filter.frequency.setTargetAtTime.mock.calls.map(([cutoff]) => cutoff);
    expect(cutoffs[0]).toBe(420);
    expect(cutoffs[1]).toBeGreaterThan(420);
    expect(cutoffs[1]).toBeLessThan(1250);
    expect(cutoffs[2]).toBe(1250);
    expect(cutoffs[3]).toBe(420);
  });

  it.each(['mute', 'suspend', 'dispose'] as const)('%s immediately disconnects playing and queued effects', (action) => {
    engine.playEvents([{ type: 'go', kartId: 0 }]);
    const voices = [...nodes.tone.slice(2), ...nodes.noise.slice(1)];
    const envelopes = nodes.gain.filter(node => node.gain.linearRampToValueAtTime.mock.calls.length > 0);
    expect(voices).toHaveLength(5);
    expect(voices[3]!.start.mock.calls[0]![0]).toBeGreaterThan(1);
    if (action === 'mute') engine.setMuted(true);
    else engine[action]();
    expect(nodes.gain[0]!.gain.setValueAtTime).toHaveBeenLastCalledWith(0, 1);
    for (const voice of voices) {
      expect(voice.stop).toHaveBeenLastCalledWith();
      expect(voice.disconnect).toHaveBeenCalledTimes(1);
      expect(voice.onended).toBeNull();
    }
    for (const envelope of envelopes) expect(envelope.disconnect).toHaveBeenCalledTimes(1);
    expect(nodes.filter.at(-1)!.disconnect).toHaveBeenCalledTimes(1);

    const afterSilence = notes.length;
    engine.playEvents([{ type: 'pickup', kartId: 0 }]);
    engine.playRoulette('stop');
    expect(notes).toHaveLength(afterSilence);
    engine.suspend();
    for (const voice of voices) expect(voice.disconnect).toHaveBeenCalledTimes(1);
  });

  it.each([
    [false, [784, 1047]],
    [true, [784, 1047, 1568]],
  ] as const)('plays and tracks the overtake chime with tookLead=%s', (tookLead, pitches) => {
    const before = nodes.tone.length;
    engine.playOvertake(tookLead);
    expect(notes).toEqual(pitches);
    const voices = nodes.tone.slice(before);
    expect(voices).toHaveLength(pitches.length);
    for (const [index, voice] of voices.entries()) {
      expect(voice.start).toHaveBeenCalledWith(1 + 0.065 * index);
      expect(voice.onended).toEqual(expect.any(Function));
    }
    engine.setMuted(true);
    for (const voice of voices) {
      expect(voice.disconnect).toHaveBeenCalledOnce();
      expect(voice.onended).toBeNull();
    }
    engine.playOvertake(tookLead);
    expect(notes).toEqual(pitches);
    engine.suspend();
    engine.setMuted(false);
    engine.playOvertake(tookLead);
    expect(notes).toEqual(pitches);
  });

  it('keeps the overtake chime silent with an active race and a suspended context', async () => {
    vi.stubGlobal('window', { AudioContext: fakeContext('suspended') });
    const suspended = await readyEngine();
    suspended.playOvertake(false);
    suspended.playOvertake(true);
    expect(notes).toEqual([]);
    suspended.dispose();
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

describe('AudioEngine menu BGM', () => {
  let engine: AudioEngine;
  let gains: FakeNode[];
  const close = vi.fn();

  beforeEach(() => {
    gains = [];
    close.mockClear();
    const Context = fakeContext('suspended', (kind, node) => {
      if (kind === 'gain') gains.push(node);
    });
    vi.stubGlobal('window', { AudioContext: class extends Context {
      override resume = async () => { this.state = 'running'; };
      override suspend = async () => { this.state = 'suspended'; };
      override close = async () => { this.state = 'closed'; close(); };
    } });
    engine = new AudioEngine(0);
  });
  afterEach(() => { engine.dispose(); vi.unstubAllGlobals(); });

  it('starts a pending menu on unlock, switches to results, and stops on clear', async () => {
    engine.setMenuBgm('menu');
    expect(vi.getTimerCount()).toBe(0);
    await engine.unlock();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(25);
    expect(notes[0]).toBe(stepNotePlan('menu', 0, false).leadHz);

    engine.setMenuBgm('menu');
    await engine.unlock();
    vi.advanceTimersByTime(25);
    expect(notes.filter(note => note === stepNotePlan('menu', 0, false).leadHz)).toHaveLength(2);

    notes.length = 0;
    engine.setMenuBgm('results');
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(25);
    expect(notes[0]).toBe(stepNotePlan('results', 0, false).leadHz);
    engine.setMenuBgm(null);
    expect(vi.getTimerCount()).toBe(0);
    await engine.unlock();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors mute on unlock and restores the menu level when unmuted', async () => {
    engine.setMuted(true);
    engine.setMenuBgm('menu');
    await engine.unlock();
    const master = gains[0]!;
    expect(master.gain.setValueAtTime).toHaveBeenLastCalledWith(0, 1);
    engine.setMuted(false);
    expect(master.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.36, 1, 0.03);
    engine.setMuted(true);
    expect(master.gain.setValueAtTime).toHaveBeenLastCalledWith(0, 1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('stops menu music for countdown and gives racing exclusive control of BGM', async () => {
    engine.setMenuBgm('menu');
    await engine.unlock();
    const race = createRace(1, { karts: 1, trackId: 'snowpeak' });
    engine.update(race);
    expect(vi.getTimerCount()).toBe(0);
    race.phase = 'racing';
    engine.update(race);
    engine.setMenuBgm('results');
    engine.setMenuBgm(null);
    expect(vi.getTimerCount()).toBe(1);
    expect(gains[0]!.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.45, 1, 0.04);
    vi.advanceTimersByTime(25);
    expect(notes[0]).toBe(stepNotePlan('snowpeak', 0, false).leadHz);
    engine.setMenuBgm('results');
    engine.finishRace();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the requested theme through suspend and unlock, then clears it on dispose', async () => {
    engine.setMenuBgm('menu');
    await engine.unlock();
    engine.suspend();
    expect(gains[0]!.gain.setValueAtTime).toHaveBeenLastCalledWith(0, 1);
    engine.setMenuBgm('results');
    expect(vi.getTimerCount()).toBe(0);
    await engine.unlock();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(25);
    expect(notes[0]).toBe(stepNotePlan('results', 0, false).leadHz);
    engine.dispose();
    expect(close).toHaveBeenCalledTimes(1);
    expect(gains[0]!.disconnect).toHaveBeenCalled();
    engine.setMenuBgm('menu');
    await engine.unlock();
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
