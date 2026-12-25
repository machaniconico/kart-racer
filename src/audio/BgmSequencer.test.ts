import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRACK_IDS } from '../sim/tracks';
import * as bgm from './BgmSequencer';

const { bgmPresetForTrack, midiToHz, stepNotePlan } = bgm;

describe('BGM patterns', () => {
  it('uses five 16-step patterns across all 22 courses', () => {
    const presets = TRACK_IDS.map(bgmPresetForTrack);
    expect(presets).toHaveLength(22);
    expect(new Set(presets).size).toBe(5);
    for (const preset of presets) {
      expect(preset.bpm).toBeGreaterThanOrEqual(115);
      expect(preset.lead).toHaveLength(16);
      expect(preset.bass).toHaveLength(16);
    }
  });

  it('speeds up by 12% and raises both pitched parts by one semitone on the final lap', () => {
    const normal = stepNotePlan('meadow', 0, false);
    const finalLap = stepNotePlan('meadow', 0, true);
    expect(finalLap.stepDurationSec).toBeCloseTo(normal.stepDurationSec / 1.12, 5);
    expect(finalLap.leadHz).toBeCloseTo(normal.leadHz! * 2 ** (1 / 12), 5);
    expect(finalLap.bassHz).toBeCloseTo(normal.bassHz! * 2 ** (1 / 12), 5);
  });

  it('wraps after step 15 and retains rests and offbeat hats', () => {
    expect(stepNotePlan('meadow', 16, false)).toEqual(stepNotePlan('meadow', 0, false));
    expect(stepNotePlan('meadow', 1, false)).toMatchObject({ leadHz: null, bassHz: null, hat: true });
  });

  it('converts MIDI A4 to 440 Hz', () => {
    expect(midiToHz(69)).toBe(440);
  });
});

function fakeAudio() {
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
  const node = () => ({ gain: param(), frequency: param(), connect: vi.fn(), disconnect: vi.fn() });
  const voice = () => ({ ...node(), start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null });
  const gains: ReturnType<typeof node>[] = [];
  const tones: ReturnType<typeof voice>[] = [];
  const hats: ReturnType<typeof voice>[] = [];
  const context = {
    state: 'running', currentTime: 1, sampleRate: 48000,
    createGain: () => { const gain = node(); gains.push(gain); return gain; },
    createOscillator: () => { const tone = voice(); tones.push(tone); return tone; },
    createBufferSource: () => { const hat = voice(); hats.push(hat); return hat; },
    createBiquadFilter: node,
    createBuffer: (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) }),
  };
  return { context, gains, tones, hats, audio: context as unknown as AudioContext,
    destination: node() as unknown as AudioNode };
}

describe('BGM scheduler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('uses a 25 ms timer to schedule lead, bass and noise within a 120 ms horizon', () => {
    const { context, audio, destination, tones, hats } = fakeAudio();
    const sequencer = new bgm.BgmSequencer();
    sequencer.start(audio, destination, 'meadow');
    vi.advanceTimersByTime(25);
    expect(tones).toHaveLength(2);
    const first = tones[0]!.start.mock.calls[0]![0];
    expect(first).toBeGreaterThanOrEqual(context.currentTime);
    expect(first).toBeLessThan(context.currentTime + 0.12);
    const next = first + stepNotePlan('meadow', 0, false).stepDurationSec;
    context.currentTime = next - 0.121;
    vi.advanceTimersByTime(25);
    expect(hats).toHaveLength(0);
    context.currentTime = next - 0.119;
    vi.advanceTimersByTime(24);
    expect(hats).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(hats[0]!.start).toHaveBeenCalledWith(next);
    sequencer.stop();
  });

  it('ducks only the music bus and restores its normal gain', () => {
    const { audio, destination, gains } = fakeAudio();
    const sequencer = new bgm.BgmSequencer();
    sequencer.start(audio, destination, 'meadow');
    sequencer.setDucked(true, audio);
    sequencer.setDucked(false, audio);
    expect(gains[0]!.gain.setTargetAtTime).toHaveBeenNthCalledWith(1, 0.05, 1, 0.08);
    expect(gains[0]!.gain.setTargetAtTime).toHaveBeenNthCalledWith(2, 0.16, 1, 0.08);
    sequencer.stop();
  });

  it('disconnects finished voices and cancels queued voices and the timer on stop', () => {
    const { context, audio, destination, gains, tones, hats } = fakeAudio();
    const sequencer = new bgm.BgmSequencer();
    sequencer.start(audio, destination, 'meadow');
    vi.advanceTimersByTime(25);
    context.currentTime += 0.09;
    vi.advanceTimersByTime(25);
    tones[0]!.onended!();
    expect(tones[0]!.disconnect).toHaveBeenCalledTimes(1);
    sequencer.stop();
    sequencer.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(tones[0]!.stop).toHaveBeenCalledTimes(1);
    expect(tones[1]!.stop).toHaveBeenLastCalledWith();
    expect(hats[0]!.stop).toHaveBeenLastCalledWith();
    expect(gains.every(gain => gain.disconnect.mock.calls.length === 1)).toBe(true);
  });

  it('does not enqueue during suspension or replay missed beats after a long timer delay', () => {
    const { context, audio, destination, tones, hats } = fakeAudio();
    const sequencer = new bgm.BgmSequencer();
    context.state = 'suspended';
    sequencer.start(audio, destination, 'meadow');
    vi.advanceTimersByTime(100);
    expect(tones).toHaveLength(0);
    context.state = 'running';
    context.currentTime += 70;
    vi.advanceTimersByTime(25);
    const voices = [...tones, ...hats];
    expect(voices.length).toBeGreaterThan(0);
    expect(voices.length).toBeLessThanOrEqual(6);
    expect(voices.every(voice => voice.start.mock.calls[0]![0] >= context.currentTime)).toBe(true);
    sequencer.stop();
  });
});