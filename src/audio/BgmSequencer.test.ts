import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRACK_IDS } from '../sim/tracks';
import { BgmSequencer, bgmPresetForTrack, midiToHz, stepNotePlan } from './BgmSequencer';

const STYLES = [
  { track: 'meadow', bpm: 138, peers: ['garden', 'coral'] },
  { track: 'canyon', bpm: 132, peers: ['dunes'] },
  { track: 'aurora', bpm: 148, peers: ['neon', 'skyline', 'lunar'] },
  { track: 'snowpeak', bpm: 130, peers: ['serpentine'] },
  { track: 'summit', bpm: 158, peers: ['volcano', 'chasm', 'spire', 'foundry'] },
  { track: 'harbor', bpm: 126, peers: ['aqueduct'] },
  { track: 'forest', bpm: 118, peers: ['temple', 'bayou', 'cavern'] },
  { track: 'speedway', bpm: 152, peers: ['velodrome'] },
] as const;

describe('BGM patterns', () => {
  it('assigns all 24 courses to eight shared presets', () => {
    expect(STYLES.flatMap(({ track, peers }) => [track, ...peers]).sort()).toEqual([...TRACK_IDS].sort());
    expect(new Set(TRACK_IDS.map(bgmPresetForTrack)).size).toBe(8);
  });

  it.each(STYLES)('arranges four distinct bars at $bpm BPM for $track and its peers', ({ track, bpm, peers }) => {
    const preset = bgmPresetForTrack(track);
    expect(preset.bpm).toBe(bpm);
    for (const part of [preset.lead, preset.bass, preset.harmony, preset.arp]) {
      expect(part).toHaveLength(64);
    }
    expect(new Set([0, 16, 32, 48].map(i => preset.lead.slice(i, i + 16).join(','))).size).toBe(4);
    for (const peer of peers) expect(bgmPresetForTrack(peer)).toBe(preset);

    for (const finalLap of [false, true]) {
      for (let i = 0; i < 64; i++) {
        const step = stepNotePlan(track, i, finalLap);
        expect(stepNotePlan(track, i - 64, finalLap)).toEqual(step);
        expect(stepNotePlan(track, i + 64, finalLap)).toEqual(step);
        for (const peer of peers) expect(stepNotePlan(peer, i, finalLap)).toEqual(step);
      }
    }
  });

  it.each(STYLES)('adds final-lap hats and a fill while transposing every part for $track', ({ track }) => {
    for (let i = 0; i < 64; i++) {
      const normal = stepNotePlan(track, i, false);
      const finalLap = stepNotePlan(track, i, true);
      expect(finalLap.stepDurationSec).toBeCloseTo(normal.stepDurationSec / 1.12, 8);
      for (const key of ['leadHz', 'bassHz', 'harmonyHz', 'arpHz'] as const) {
        if (normal[key] === null) expect(finalLap[key]).toBeNull();
        else expect(finalLap[key]).toBeCloseTo(normal[key] * 2 ** (1 / 12), 8);
      }
      expect(normal.arpHz).toBeGreaterThan(0);
      expect(finalLap.hat).toBe(true);
    }
    expect(stepNotePlan(track, 0, false)).toMatchObject({ kick: true, snare: false, hat: false });
    expect(stepNotePlan(track, 4, false).snare).toBe(true);
    expect(stepNotePlan(track, 6, false).openHat).toBe(true);
    expect(stepNotePlan(track, 12, false).snare).toBe(true);
    expect([60, 61, 62, 63].every(i => stepNotePlan(track, i, false).snare)).toBe(true);
    expect(stepNotePlan(track, 58, false).snare).toBe(false);
    expect(stepNotePlan(track, 58, true).snare).toBe(true);
  });

  it('converts MIDI A4 to 440 Hz', () => {
    expect(midiToHz(69)).toBe(440);
  });

  it.each(['menu', 'results'] as const)('arranges a complete four-bar %s loop', (track) => {
    const preset = bgmPresetForTrack(track);
    for (const part of [preset.lead, preset.bass, preset.harmony, preset.arp]) {
      expect(part).toHaveLength(64);
      expect(part.some(note => note > 0)).toBe(true);
      expect(part.every(note => Number.isInteger(note) && note >= 0 && note <= 127)).toBe(true);
    }
    const plans = Array.from({ length: 64 }, (_, i) => stepNotePlan(track, i, false));
    for (const drum of ['kick', 'snare', 'hat', 'openHat'] as const) {
      expect(plans.some(plan => plan[drum])).toBe(true);
    }
    expect(stepNotePlan(track, 64, false)).toEqual(plans[0]);
  });

  it('gives the menu and results themes distinct melodies and grooves', () => {
    const menu = bgmPresetForTrack('menu');
    const results = bgmPresetForTrack('results');
    expect(menu.lead).not.toEqual(results.lead);
    expect(menu.bass).not.toEqual(results.bass);
    expect(menu.kickSteps).not.toEqual(results.kickSteps);
  });
});

function fakeAudio() {
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const node = () => ({ gain: param(), frequency: param(), Q: param(), type: '',
    connect: vi.fn(), disconnect: vi.fn() });
  const voice = () => ({ ...node(), detune: param(), buffer: null as AudioBuffer | null,
    start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null });
  const gains: ReturnType<typeof node>[] = [];
  const filters: ReturnType<typeof node>[] = [];
  const tones: ReturnType<typeof voice>[] = [];
  const noise: ReturnType<typeof voice>[] = [];
  const context = {
    state: 'running', currentTime: 1, sampleRate: 48000,
    createGain: () => { const gain = node(); gains.push(gain); return gain; },
    createBiquadFilter: () => { const filter = node(); filters.push(filter); return filter; },
    createOscillator: () => { const tone = voice(); tones.push(tone); return tone; },
    createBufferSource: () => { const source = voice(); noise.push(source); return source; },
    createBuffer: vi.fn((_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) })),
  };
  return { context, gains, filters, tones, noise, audio: context as unknown as AudioContext,
    destination: node() as unknown as AudioNode };
}

describe('BGM scheduler', () => {
  let sequencer: BgmSequencer;
  beforeEach(() => {
    vi.useFakeTimers();
    sequencer = new BgmSequencer();
  });
  afterEach(() => {
    sequencer.stop();
    vi.useRealTimers();
  });

  it('schedules the detuned lead, stab, arp, filtered bass and pitch-drop kick within the lookahead', () => {
    const { context, audio, destination, tones, noise, filters } = fakeAudio();
    sequencer.start(audio, destination, 'meadow');
    vi.advanceTimersByTime(25);
    const plan = stepNotePlan('meadow', 0, false);
    const first = tones[0]!.start.mock.calls[0]![0];
    expect(first).toBeGreaterThanOrEqual(context.currentTime);
    expect(first).toBeLessThan(context.currentTime + 0.12);
    expect(tones.map(tone => tone.frequency.setValueAtTime.mock.calls[0]![0]))
      .toEqual([plan.leadHz, plan.leadHz, plan.harmonyHz, plan.arpHz, plan.bassHz, 150]);
    expect(tones[0]!.detune.setValueAtTime).toHaveBeenCalledWith(-8, first);
    expect(tones[1]!.detune.setValueAtTime).toHaveBeenCalledWith(8, first);
    expect(tones[0]!.connect).toHaveBeenCalledWith(filters[0]);
    expect(tones[1]!.connect).toHaveBeenCalledWith(filters[0]);
    for (const filter of [filters[0]!, filters[2]!]) {
      expect(filter.type).toBe('lowpass');
      const [[peak], [tail]] = filter.frequency.exponentialRampToValueAtTime.mock.calls;
      expect(peak).toBeGreaterThan(tail);
    }
    expect(tones[5]!.frequency.exponentialRampToValueAtTime).toHaveBeenCalledWith(42, first + 0.055);

    const next = first + plan.stepDurationSec;
    context.currentTime = next - 0.121;
    vi.advanceTimersByTime(25);
    expect(noise).toHaveLength(0);
    context.currentTime = next - 0.119;
    vi.advanceTimersByTime(24);
    expect(noise).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(noise[0]!.start).toHaveBeenCalledWith(next);
  });

  it('plays a bandpassed clap and a 200 Hz snare body, and reuses the noise buffer for both hats', () => {
    const { context, audio, destination, tones, filters, noise } = fakeAudio();
    sequencer.start(audio, destination, 'meadow');
    const stepSec = stepNotePlan('meadow', 0, false).stepDurationSec;
    const first = context.currentTime + 0.05;
    for (let step = 0; step <= 6; step++) {
      context.currentTime = first + step * stepSec - 0.03;
      vi.advanceTimersByTime(25);
    }
    const snareTime = first + 4 * stepSec;
    const body = tones.find(tone => tone.frequency.setValueAtTime.mock.calls[0]![0] === 200)!;
    expect(body.start.mock.calls[0]![0]).toBeCloseTo(snareTime, 8);
    expect(filters.filter(filter => filter.type === 'bandpass')).toHaveLength(1);
    expect(noise).toHaveLength(5); // Three closed hats, one open hat, one clap.
    expect(context.createBuffer).toHaveBeenCalledTimes(1);
    expect(noise.every(source => source.buffer === noise[0]!.buffer)).toBe(true);
    const duration = (source: (typeof noise)[number]) =>
      source.stop.mock.calls[0]![0] - source.start.mock.calls[0]![0];
    expect(duration(noise.at(-1)!)).toBeGreaterThan(duration(noise[0]!));
  });

  it('sounds the final-lap octave accent and switches to the faster step rate', () => {
    const { context, audio, destination, tones, noise } = fakeAudio();
    sequencer.start(audio, destination, 'meadow');
    sequencer.setFinalLap(true);
    vi.advanceTimersByTime(25);
    const plan = stepNotePlan('meadow', 0, true);
    const start = tones[0]!.start.mock.calls[0]![0];
    expect(tones[0]!.frequency.setValueAtTime).toHaveBeenCalledWith(plan.leadHz, start);
    expect(tones[2]!.frequency.setValueAtTime).toHaveBeenCalledWith(plan.leadHz! * 2, start);
    expect(noise[0]!.start).toHaveBeenCalledWith(start);
    context.currentTime = start + plan.stepDurationSec - 0.119;
    vi.advanceTimersByTime(25);
    expect(noise[1]!.start).toHaveBeenCalledWith(start + plan.stepDurationSec);
  });

  it('ducks only the music bus and restores its normal gain', () => {
    const { audio, destination, gains } = fakeAudio();
    sequencer.start(audio, destination, 'meadow');
    expect(gains[0]!.gain.value).toBe(0.16);
    sequencer.setDucked(true, audio);
    sequencer.setDucked(false, audio);
    expect(gains[0]!.gain.setTargetAtTime).toHaveBeenNthCalledWith(1, 0.05, 1, 0.08);
    expect(gains[0]!.gain.setTargetAtTime).toHaveBeenNthCalledWith(2, 0.16, 1, 0.08);
  });

  it('releases shared nodes after the pair ends, and disconnects all remaining nodes on stop', () => {
    const { context, audio, destination, gains, filters, tones, noise } = fakeAudio();
    sequencer.start(audio, destination, 'meadow');
    vi.advanceTimersByTime(25);
    context.currentTime += 0.09;
    vi.advanceTimersByTime(25);
    tones[0]!.onended!();
    expect(tones[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(filters[0]!.disconnect).not.toHaveBeenCalled();
    tones[1]!.onended!();
    expect(filters[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(gains[1]!.disconnect).toHaveBeenCalledTimes(1);
    const pending = [...tones.slice(2), ...noise];
    expect(noise).toHaveLength(1);
    sequencer.stop();
    sequencer.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(tones[0]!.stop).toHaveBeenCalledTimes(1);
    expect(tones[1]!.stop).toHaveBeenCalledTimes(1);
    for (const source of pending) {
      expect(source.stop).toHaveBeenLastCalledWith();
      expect(source.onended).toBeNull();
    }
    for (const node of [...gains, ...filters, ...tones, ...noise]) {
      expect(node.disconnect).toHaveBeenCalledTimes(1);
    }
  });

  it('skips missed steps at the correct loop phase when the context resumes after a timer delay', () => {
    const { context, audio, destination, tones, noise } = fakeAudio();
    context.state = 'suspended';
    sequencer.start(audio, destination, 'meadow');
    const first = context.currentTime + 0.05;
    vi.advanceTimersByTime(100);
    expect(tones).toHaveLength(0);
    expect(noise).toHaveLength(0);
    const skipped = 64 * 10 + 32;
    const stepSec = stepNotePlan('meadow', 0, false).stepDurationSec;
    const expectedStart = first + skipped * stepSec;
    context.state = 'running';
    context.currentTime = expectedStart - 0.03;
    vi.advanceTimersByTime(25);
    expect(tones[0]!.frequency.setValueAtTime).toHaveBeenCalledWith(
      stepNotePlan('meadow', 32, false).leadHz, expectedStart,
    );
    const voices = [...tones, ...noise];
    expect(voices.length).toBeLessThanOrEqual(8);
    expect(voices.every(voice => voice.start.mock.calls[0]![0] >= context.currentTime)).toBe(true);
  });
});
