import type { TrackId } from '../sim/types';

export type MenuBgmId = 'menu' | 'results';
export type BgmTrackId = TrackId | MenuBgmId;

const STEPS_PER_BAR = 16;
const STEPS = 4 * STEPS_PER_BAR;

export interface BgmPreset {
  readonly bpm: number;
  readonly leadWave: OscillatorType;
  readonly leadLayer: OscillatorType;
  readonly bassWave: OscillatorType;
  /** Four bars of MIDI notes (0 = rest). */
  readonly lead: readonly number[];
  readonly bass: readonly number[];
  readonly harmony: readonly number[];
  readonly arp: readonly number[];
  readonly kickSteps: readonly number[];
}

// Chords are voiced from the bass root. Each bar can change chord halfway through.
function chord(root: number, third = 4, fifth = 7) {
  return { root, fifth, upper: [root + 24, root + 24 + third, root + 24 + fifth, root + 36] as const };
}

type Chord = ReturnType<typeof chord>;
interface Score {
  bpm: number;
  leadWave: OscillatorType;
  leadLayer: OscillatorType;
  bassWave: OscillatorType;
  leadBars: readonly [readonly number[], readonly number[], readonly number[], readonly number[]];
  chords: readonly [Chord, Chord, Chord, Chord, Chord, Chord, Chord, Chord];
  /** Bass intervals above the root. Use -1 for a rest. */
  bassGroove: readonly number[];
  arpOrder: readonly (0 | 1 | 2 | 3)[];
  kickSteps: readonly number[];
}

function arrange({ leadBars, chords, bassGroove, arpOrder, ...instrument }: Score): BgmPreset {
  const lead = leadBars.flat();
  const bass: number[] = [];
  const harmony: number[] = [];
  const arp: number[] = [];
  for (let index = 0; index < STEPS; index++) {
    const beatStep = index % STEPS_PER_BAR;
    const { root, fifth, upper } = chords[Math.floor(index / 8)]!;
    const bassInterval = bassGroove[beatStep]!;
    bass.push(bassInterval < 0 ? 0 : root + (bassInterval === 7 ? fifth : bassInterval));
    harmony.push(beatStep === 0 || beatStep === 8 ? upper[1] :
      beatStep === 6 || beatStep === 14 ? upper[2] : 0);
    arp.push(upper[arpOrder[index % arpOrder.length]!]!);
  }
  return { ...instrument, lead, bass, harmony, arp };
}

const PRESETS = {
  // C major, with a high answer over F and a G-to-C turnaround.
  bright: arrange({
    bpm: 138, leadWave: 'triangle', leadLayer: 'sawtooth', bassWave: 'triangle',
    leadBars: [
      [72,  0, 76, 79,  0, 79, 81,  0, 84,  0, 81, 79,  0, 76, 74,  0],
      [72,  0, 76, 79,  0, 81, 84,  0, 86,  0, 83, 79,  0, 81, 83,  0],
      [84,  0, 84, 86, 88,  0, 84, 81, 86,  0, 83, 79,  0, 83, 86,  0],
      [89,  0, 88,  0, 86, 84, 81,  0, 83,  0, 81, 79, 77, 74, 71,  0],
    ],
    chords: [chord(48), chord(45, 3), chord(48), chord(43), chord(53), chord(43), chord(50, 3), chord(43)],
    bassGroove: [0, -1, 12, -1, 0, -1, 7, -1, 0, -1, 12, -1, 0, 7, -1, 7],
    arpOrder: [0, 2, 1, 3, 1, 2, 3, 2], kickSteps: [0, 4, 8, 12],
  }),
  // A Phrygian dominant, alternating A major with B-flat and G minor.
  desert: arrange({
    bpm: 132, leadWave: 'sawtooth', leadLayer: 'triangle', bassWave: 'triangle',
    leadBars: [
      [69,  0, 70, 73,  0, 76, 73,  0, 74,  0, 77, 76,  0, 74, 70,  0],
      [69,  0, 70, 73,  0, 76, 79,  0, 81,  0, 79, 76,  0, 73, 70,  0],
      [82,  0, 81, 77,  0, 74, 77,  0, 79,  0, 82, 81, 79,  0, 74,  0],
      [76,  0, 73, 76, 81,  0, 79, 76, 74, 77,  0, 76, 74, 73, 70,  0],
    ],
    chords: [chord(45), chord(46), chord(45), chord(45), chord(46), chord(43, 3), chord(45), chord(46)],
    bassGroove: [0, -1, -1, 7, 0, -1, 12, -1, 0, -1, 7, 12, -1, -1, 7, -1],
    arpOrder: [0, 2, 0, 1, 2, 3, 1, 2], kickSteps: [0, 4, 7, 10, 12],
  }),
  // C minor, with an A-flat / F minor lift and a G major launch back to C.
  cyber: arrange({
    bpm: 148, leadWave: 'square', leadLayer: 'sawtooth', bassWave: 'sawtooth',
    leadBars: [
      [72, 75,  0, 79,  0, 82, 79, 75, 77,  0, 74, 77,  0, 82, 84,  0],
      [72, 75,  0, 79,  0, 84, 82, 79, 87,  0, 84, 80,  0, 84, 87,  0],
      [92,  0, 91, 87,  0, 84, 87,  0, 89,  0, 84, 80,  0, 84, 89,  0],
      [87,  0, 84, 82, 79,  0, 75, 79, 86,  0, 83, 79, 77, 74, 71,  0],
    ],
    chords: [chord(48, 3), chord(46), chord(48, 3), chord(44), chord(44), chord(41, 3), chord(48, 3), chord(43)],
    bassGroove: [0, 0, -1, 7, 0, -1, 12, 0, 0, 0, -1, 7, 0, -1, 12, -1],
    arpOrder: [3, 0, 2, 1, 3, 2, 0, 1], kickSteps: [0, 4, 8, 11, 12],
  }),
  // E minor, glassy octaves and a B-major cadence.
  snow: arrange({
    bpm: 130, leadWave: 'sine', leadLayer: 'triangle', bassWave: 'triangle',
    leadBars: [
      [76,  0, 83,  0, 86, 84, 83,  0, 79,  0, 83, 86,  0, 81, 79,  0],
      [76,  0, 83,  0, 88, 86, 83,  0, 84,  0, 88, 91,  0, 88, 84,  0],
      [88,  0, 91,  0, 93, 91, 88,  0, 90,  0, 93,  0, 95, 93, 90,  0],
      [91,  0, 88, 86, 84,  0, 81,  0, 87,  0, 90,  0, 83, 81, 75,  0],
    ],
    chords: [chord(40, 3), chord(43), chord(40, 3), chord(48), chord(45, 3), chord(50), chord(45, 3), chord(47)],
    bassGroove: [0, -1, 7, -1, -1, 12, -1, 7, 0, -1, 7, -1, 12, -1, 7, -1],
    arpOrder: [0, 1, 2, 3, 2, 3, 1, 2], kickSteps: [0, 4, 8, 12],
  }),
  // A minor, power-chord bass runs against a rising F / G answer.
  extreme: arrange({
    bpm: 158, leadWave: 'sawtooth', leadLayer: 'square', bassWave: 'sawtooth',
    leadBars: [
      [69, 72, 76,  0, 81,  0, 79, 76, 77, 81, 84,  0, 81, 79, 77,  0],
      [69, 72, 76,  0, 84,  0, 81,  0, 86, 84, 81,  0, 77, 81, 86,  0],
      [89,  0, 88, 84, 81,  0, 84, 89, 91,  0, 89, 86, 83,  0, 86, 91],
      [88,  0, 84, 81, 84, 81, 76,  0, 80, 83, 86,  0, 83, 80, 76,  0],
    ],
    chords: [chord(45, 3), chord(41), chord(45, 3), chord(50, 3), chord(41), chord(43), chord(45, 3), chord(40)],
    bassGroove: [0, 0, 7, -1, 0, 0, 12, 7, 0, 0, 7, -1, 0, 12, 7, -1],
    arpOrder: [0, 2, 1, 2, 0, 3, 2, 1], kickSteps: [0, 3, 4, 8, 11, 12],
  }),
  // D major, open fifths with a floating offbeat answer.
  ocean: arrange({
    bpm: 126, leadWave: 'sine', leadLayer: 'sawtooth', bassWave: 'triangle',
    leadBars: [
      [74,  0,  0, 81,  0, 78, 76,  0, 79,  0, 83,  0,  0, 81, 79,  0],
      [78,  0,  0, 86,  0, 83, 81,  0, 76,  0, 81,  0, 85,  0, 81,  0],
      [83,  0, 86,  0,  0, 91, 90,  0, 86,  0,  0, 81,  0, 78, 81,  0],
      [79,  0, 83,  0, 86,  0, 83, 79, 81,  0,  0, 76,  0, 73, 76,  0],
    ],
    chords: [chord(38), chord(43), chord(47, 3), chord(45), chord(43), chord(38), chord(40, 3), chord(45)],
    bassGroove: [0, -1, -1, 7, -1, 12, -1, 7, 0, -1, -1, 12, -1, -1, 7, -1],
    arpOrder: [0, 2, 3, 2, 1, 2, 3, 1], kickSteps: [0, 6, 8, 12],
  }),
  // D Dorian, a descending call answered by the bright sixth over G.
  mystic: arrange({
    bpm: 118, leadWave: 'triangle', leadLayer: 'square', bassWave: 'sine',
    leadBars: [
      [81,  0,  0, 77,  0, 76, 74,  0,  0, 79,  0, 83,  0, 79,  0, 74],
      [81,  0,  0, 77,  0, 74,  0, 72,  0, 76,  0, 79,  0, 76, 74,  0],
      [77,  0, 81,  0,  0, 84,  0, 81,  0, 83,  0, 86,  0, 83, 79,  0],
      [76,  0,  0, 79,  0, 83,  0, 79, 81,  0, 76,  0,  0, 72, 74,  0],
    ],
    chords: [chord(38, 3), chord(43), chord(38, 3), chord(48), chord(41), chord(43), chord(40, 3), chord(45, 3)],
    bassGroove: [0, -1, -1, -1, 7, -1, 12, -1, 0, -1, -1, 7, -1, -1, 12, -1],
    arpOrder: [3, 2, 1, 2, 0, 1, 2, 1], kickSteps: [0, 7, 8, 14],
  }),
  // F-sharp minor, repeated sixteenths with a C-sharp major turnaround.
  circuit: arrange({
    bpm: 152, leadWave: 'sawtooth', leadLayer: 'triangle', bassWave: 'square',
    leadBars: [
      [78, 78,  0, 81, 78,  0, 85, 81, 86,  0, 81, 78, 81, 81,  0, 86],
      [88, 88,  0, 83, 80,  0, 83, 88, 85,  0, 81, 78, 81,  0, 85,  0],
      [86, 86,  0, 81, 86,  0, 90, 86, 88, 88,  0, 83, 88,  0, 92, 88],
      [90,  0, 86, 83, 86, 86,  0, 83, 85,  0, 80, 77, 73,  0, 77,  0],
    ],
    chords: [chord(42, 3), chord(38), chord(40), chord(42, 3), chord(38), chord(40), chord(47, 3), chord(37)],
    bassGroove: [0, 7, 12, -1, 0, 7, 12, 7, 0, 7, 12, -1, 0, 0, 7, 12],
    arpOrder: [0, 1, 0, 2, 3, 2, 1, 2], kickSteps: [0, 4, 6, 8, 12, 15],
  }),
} satisfies Record<string, BgmPreset>;

export type RaceBgmStyle = keyof typeof PRESETS;

const TRACK_STYLE: Readonly<Record<TrackId, RaceBgmStyle>> = {
  meadow: 'bright', garden: 'bright', coral: 'bright',
  canyon: 'desert', dunes: 'desert',
  aurora: 'cyber', neon: 'cyber', skyline: 'cyber', lunar: 'cyber',
  snowpeak: 'snow', serpentine: 'snow',
  summit: 'extreme', foundry: 'extreme', volcano: 'extreme', chasm: 'extreme', spire: 'extreme',
  harbor: 'ocean', aqueduct: 'ocean',
  forest: 'mystic', temple: 'mystic', bayou: 'mystic', cavern: 'mystic',
  speedway: 'circuit', velodrome: 'circuit',
};

export function bgmStyleForTrack(trackId: TrackId): RaceBgmStyle {
  return TRACK_STYLE[trackId];
}

const MENU_PRESETS = {
  // F major: syncopated plucks over a bass line that pushes into each chord change.
  menu: arrange({
    bpm: 124, leadWave: 'triangle', leadLayer: 'sine', bassWave: 'triangle',
    leadBars: [
      [77,  0,  0, 72, 76,  0, 77,  0, 81,  0, 79,  0,  0, 76, 72,  0],
      [ 0, 74,  0, 77,  0, 81, 77,  0, 82,  0, 79,  0, 77,  0,  0, 76],
      [77,  0,  0, 72, 76,  0, 77,  0, 84,  0, 81,  0, 79,  0, 76,  0],
      [79,  0,  0, 77, 74,  0, 70,  0, 72,  0,  0, 76, 79,  0, 76,  0],
    ],
    chords: [chord(41), chord(45, 3), chord(50, 3), chord(46), chord(41), chord(45, 3), chord(43, 3), chord(48)],
    bassGroove: [0, -1, -1, 12, -1, 7, -1, 0, 0, -1, 7, -1, -1, 12, -1, 7],
    arpOrder: [1, 0, 2, 3, 2, 1, 3, 2], kickSteps: [0, 4, 8, 11, 12],
  }),
  // G major: a rising fanfare with a high answer and a dominant pickup back to G.
  results: arrange({
    bpm: 128, leadWave: 'triangle', leadLayer: 'sawtooth', bassWave: 'triangle',
    leadBars: [
      [79,  0, 79,  0, 83, 86,  0,  0, 91,  0,  0, 86, 88,  0, 83,  0],
      [84,  0, 84,  0, 88, 91,  0,  0, 90,  0,  0, 86, 81,  0, 86,  0],
      [83,  0, 86,  0, 91,  0,  0, 86, 88,  0, 91,  0, 95,  0, 91,  0],
      [84,  0, 88,  0,  0, 91, 88,  0, 86,  0, 81,  0, 86,  0, 90,  0],
    ],
    chords: [chord(43), chord(40, 3), chord(48), chord(50), chord(43), chord(40, 3), chord(48), chord(50)],
    bassGroove: [0, -1, 7, -1, 12, -1, 7, -1, 0, -1, 7, -1, 12, -1, -1, 7],
    arpOrder: [0, 1, 3, 2, 1, 2, 3, 2], kickSteps: [0, 4, 7, 8, 12],
  }),
} satisfies Record<MenuBgmId, BgmPreset>;

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function bgmPresetForTrack(trackId: BgmTrackId): BgmPreset {
  if (trackId === 'menu' || trackId === 'results') return MENU_PRESETS[trackId];
  return PRESETS[bgmStyleForTrack(trackId)];
}

function stepDuration(preset: BgmPreset, finalLap: boolean): number {
  return 60 / (preset.bpm * (finalLap ? 1.12 : 1)) / 4;
}

export function stepNotePlan(trackId: BgmTrackId, stepIndex: number, finalLap: boolean) {
  const preset = bgmPresetForTrack(trackId);
  const index = ((stepIndex % STEPS) + STEPS) % STEPS;
  const beatStep = index % STEPS_PER_BAR;
  const turnaround = index >= 3 * STEPS_PER_BAR;
  const transpose = finalLap ? 1 : 0;
  const pitch = (midi: number) => midi ? midiToHz(midi + transpose) : null;
  const openHat = beatStep === 6 || (!turnaround && beatStep === 14);
  return {
    stepDurationSec: stepDuration(preset, finalLap),
    leadHz: pitch(preset.lead[index]!),
    bassHz: pitch(preset.bass[index]!),
    harmonyHz: pitch(preset.harmony[index]!),
    arpHz: pitch(preset.arp[index]!),
    kick: preset.kickSteps.includes(beatStep) || (turnaround && beatStep === 14),
    snare: beatStep === 4 || beatStep === 12 ||
      (turnaround && (beatStep >= 13 || (finalLap && beatStep === 10))),
    hat: finalLap || beatStep % 2 === 1,
    openHat,
  };
}

const LOOKAHEAD_SEC = 0.12;
const TICK_MS = 25;
const NORMAL_GAIN = 0.16;
const NOISE_SEC = 0.15;

export class BgmSequencer {
  private timer: ReturnType<typeof setInterval> | null = null;
  private bus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly voices = new Map<AudioScheduledSourceNode, () => void>();
  private step = 0;
  private nextTime = 0;
  private finalLap = false;

  start(context: AudioContext, destination: AudioNode, trackId: BgmTrackId): void {
    this.stop();
    if (context.state === 'closed') return;
    this.finalLap = false;
    this.step = 0;
    this.nextTime = context.currentTime + 0.05;
    this.bus = context.createGain();
    this.bus.gain.value = NORMAL_GAIN;
    this.bus.connect(destination);
    this.timer = setInterval(() => this.schedule(context, trackId), TICK_MS);
  }

  setFinalLap(enabled: boolean): void {
    this.finalLap = enabled;
  }

  setDucked(ducked: boolean, context: AudioContext | null): void {
    if (!context || context.state === 'closed') return;
    this.bus?.gain.setTargetAtTime(ducked ? 0.05 : NORMAL_GAIN, context.currentTime, 0.08);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    for (const [source, cleanup] of this.voices) {
      try { source.stop(); } catch { /* The context may already be closed. */ }
      cleanup();
    }
    this.bus?.disconnect();
    this.bus = null;
    this.noiseBuffer = null;
  }

  private schedule(context: AudioContext, trackId: BgmTrackId): void {
    if (context.state === 'closed') this.stop();
    const bus = this.bus;
    if (!bus || context.state !== 'running') return;
    const now = context.currentTime;
    const preset = bgmPresetForTrack(trackId);
    const stepSec = stepDuration(preset, this.finalLap);
    // Skip missed beats after a throttled timer instead of playing them all at once.
    if (this.nextTime < now) {
      const missed = Math.ceil((now - this.nextTime) / stepSec);
      this.nextTime = Math.max(now, this.nextTime + missed * stepSec);
      this.step = (this.step + missed) % STEPS;
    }
    while (this.nextTime < now + LOOKAHEAD_SEC) {
      this.playStep(context, bus, preset, stepNotePlan(trackId, this.step, this.finalLap));
      this.nextTime += stepSec;
      this.step = (this.step + 1) % STEPS;
    }
  }

  private playStep(context: AudioContext, bus: GainNode, preset: BgmPreset,
    plan: ReturnType<typeof stepNotePlan>): void {
    const stepSec = plan.stepDurationSec;
    const beatStep = this.step % STEPS_PER_BAR;
    const strongBeat = beatStep % 4 === 0;
    if (plan.leadHz !== null) {
      const nextNote = preset.lead[(this.step + 1) % STEPS];
      const duration = stepSec * (nextNote ? 0.92 : 1.55);
      const lead = this.oscillator(context, plan.leadHz, preset.leadWave, -8);
      const layer = this.oscillator(context, plan.leadHz, preset.leadLayer, 8);
      const filter = this.pluckFilter(context, 1000, 4700, 1500, duration);
      this.playVoice(context, bus, [lead, layer], duration, strongBeat ? 0.16 : 0.13, 0.008, filter);
      if (this.finalLap && (beatStep === 0 || beatStep === 8)) {
        const octave = this.oscillator(context, plan.leadHz * 2, 'triangle');
        this.playVoice(context, bus, [octave], stepSec * 0.85, 0.078, 0.006);
      }
    }
    if (plan.harmonyHz !== null) {
      const duration = stepSec * 1.2;
      const stab = this.oscillator(context, plan.harmonyHz, 'sawtooth');
      const filter = this.pluckFilter(context, 850, 3100, 1000, duration);
      this.playVoice(context, bus, [stab], duration, strongBeat ? 0.13 : 0.095, 0.01, filter);
    }
    if (plan.arpHz !== null) {
      const arp = this.oscillator(context, plan.arpHz, 'triangle');
      this.playVoice(context, bus, [arp], stepSec * 0.69, strongBeat ? 0.085 : 0.063, 0.004);
    }
    if (plan.bassHz !== null) {
      const duration = stepSec * 0.88;
      const bass = this.oscillator(context, plan.bassHz, preset.bassWave);
      const filter = this.pluckFilter(context, 260, 1150, 310, duration);
      this.playVoice(context, bus, [bass], duration, strongBeat ? 0.29 : 0.23, 0.005, filter);
    }
    if (plan.kick) {
      const kick = this.oscillator(context, 150, 'sine');
      kick.frequency.exponentialRampToValueAtTime(42, this.nextTime + 0.055);
      this.playVoice(context, bus, [kick], 0.12, strongBeat ? 0.32 : 0.24, 0.003);
    }
    if (plan.snare) {
      this.noise(context, bus, 'bandpass', 1800, 0.095, strongBeat ? 0.20 : 0.12);
      const body = this.oscillator(context, 200, 'triangle');
      this.playVoice(context, bus, [body], 0.059, strongBeat ? 0.12 : 0.076, 0.003);
    }
    if (plan.openHat) {
      this.noise(context, bus, 'highpass', 6900, NOISE_SEC, 0.13);
    } else if (plan.hat) {
      this.noise(context, bus, 'highpass', 8200, 0.039, beatStep % 2 === 0 ? 0.10 : 0.074);
    }
  }

  private oscillator(context: AudioContext, hz: number, type: OscillatorType, cents = 0): OscillatorNode {
    const source = context.createOscillator();
    source.type = type;
    source.frequency.setValueAtTime(hz, this.nextTime);
    source.detune?.setValueAtTime(cents, this.nextTime);
    return source;
  }

  private pluckFilter(context: AudioContext, from: number, peak: number, tail: number, duration: number): BiquadFilterNode {
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.65;
    filter.frequency.setValueAtTime(from, this.nextTime);
    filter.frequency.exponentialRampToValueAtTime(peak, this.nextTime + 0.009);
    filter.frequency.exponentialRampToValueAtTime(tail, this.nextTime + duration);
    return filter;
  }

  private noise(context: AudioContext, bus: GainNode, type: BiquadFilterType,
    hz: number, duration: number, level: number): void {
    if (!this.noiseBuffer) {
      const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * NOISE_SEC), context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buffer;
    }
    const source = context.createBufferSource();
    source.buffer = this.noiseBuffer;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = hz;
    filter.Q.value = type === 'bandpass' ? 0.75 : 0.5;
    this.playVoice(context, bus, [source], duration, level, 0.002, filter);
  }

  private playVoice(context: AudioContext, bus: GainNode, sources: readonly AudioScheduledSourceNode[],
    duration: number, level: number, attack: number, filter?: BiquadFilterNode): void {
    const start = this.nextTime;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.linearRampToValueAtTime(level, start + attack);
    envelope.gain.exponentialRampToValueAtTime(level * 0.22, start + duration * 0.52);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    filter?.connect(envelope);
    envelope.connect(bus);
    // The detuned pair shares its filter and envelope until both sources end.
    let remaining = sources.length;
    for (const source of sources) {
      source.connect(filter ?? envelope);
      const cleanup = () => {
        if (!this.voices.delete(source)) return;
        source.onended = null;
        source.disconnect();
        remaining--;
        if (remaining === 0) {
          filter?.disconnect();
          envelope.disconnect();
        }
      };
      this.voices.set(source, cleanup);
      source.onended = cleanup;
      source.start(start);
      source.stop(start + duration);
    }
  }
}
