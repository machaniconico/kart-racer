import type { TrackId } from '../sim/types';

export interface BgmPreset {
  readonly bpm: number;
  readonly leadWave: OscillatorType;
  readonly bassWave: OscillatorType;
  /** 16-step MIDI notes (0 = rest). */
  readonly lead: readonly number[];
  readonly bass: readonly number[];
}

const PRESETS = {
  bright: {
    bpm: 132, leadWave: 'triangle', bassWave: 'sine',
    lead: [72, 0, 76, 79, 84, 0, 79, 76, 74, 0, 77, 81, 79, 0, 76, 0],
    bass: [48, 0, 48, 0, 53, 0, 53, 0, 55, 0, 55, 0, 52, 0, 55, 0],
  },
  desert: {
    bpm: 126, leadWave: 'sawtooth', bassWave: 'triangle',
    lead: [69, 0, 70, 73, 76, 0, 73, 70, 69, 0, 73, 74, 76, 0, 73, 0],
    bass: [45, 0, 45, 52, 46, 0, 46, 53, 45, 0, 52, 0, 48, 0, 52, 0],
  },
  cyber: {
    bpm: 142, leadWave: 'square', bassWave: 'sawtooth',
    lead: [72, 75, 0, 79, 82, 0, 79, 75, 77, 0, 75, 72, 74, 0, 79, 0],
    bass: [48, 48, 0, 48, 51, 51, 0, 51, 53, 53, 0, 53, 55, 0, 53, 51],
  },
  snow: {
    bpm: 124, leadWave: 'sine', bassWave: 'triangle',
    lead: [76, 0, 79, 83, 88, 0, 83, 79, 78, 0, 81, 83, 79, 0, 76, 0],
    bass: [52, 0, 52, 0, 55, 0, 55, 0, 57, 0, 57, 0, 59, 0, 55, 0],
  },
  extreme: {
    bpm: 150, leadWave: 'sawtooth', bassWave: 'sawtooth',
    lead: [69, 72, 76, 0, 81, 79, 76, 72, 74, 77, 81, 0, 83, 81, 79, 76],
    bass: [45, 45, 52, 45, 48, 48, 55, 48, 50, 50, 57, 50, 52, 52, 59, 52],
  },
} satisfies Record<string, BgmPreset>;

const TRACK_STYLE: Readonly<Record<TrackId, keyof typeof PRESETS>> = {
  meadow: 'bright', harbor: 'bright', forest: 'bright', garden: 'bright', aqueduct: 'bright',
  canyon: 'desert', dunes: 'desert', temple: 'desert', volcano: 'extreme',
  aurora: 'cyber', neon: 'cyber', skyline: 'cyber', speedway: 'cyber', lunar: 'cyber',
  snowpeak: 'snow', cavern: 'snow', bayou: 'snow', serpentine: 'snow',
  summit: 'extreme', chasm: 'extreme', velodrome: 'extreme', spire: 'extreme',
  foundry: 'extreme', coral: 'bright',
};

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

export function bgmPresetForTrack(trackId: TrackId): BgmPreset {
  return PRESETS[TRACK_STYLE[trackId]];
}

const STEPS = 16;

export function stepNotePlan(trackId: TrackId, stepIndex: number, finalLap: boolean) {
  const preset = bgmPresetForTrack(trackId);
  const bpm = preset.bpm * (finalLap ? 1.12 : 1);
  const transpose = finalLap ? 1 : 0;
  const index = ((stepIndex % STEPS) + STEPS) % STEPS;
  const lead = preset.lead[index];
  const bass = preset.bass[index];
  return {
    stepDurationSec: 60 / bpm / 4,
    leadHz: lead ? midiToHz(lead + transpose) : null,
    bassHz: bass ? midiToHz(bass + transpose) : null,
    hat: index % 2 === 1,
  };
}

const LOOKAHEAD_SEC = 0.12;
const TICK_MS = 25;
const HAT_SEC = 0.045;
const NORMAL_GAIN = 0.16;

export class BgmSequencer {
  private timer: ReturnType<typeof setInterval> | null = null;
  private bus: GainNode | null = null;
  private hatBuffer: AudioBuffer | null = null;
  private readonly voices = new Map<AudioScheduledSourceNode, () => void>();
  private step = 0;
  private nextTime = 0;
  private finalLap = false;

  start(context: AudioContext, destination: AudioNode, trackId: TrackId): void {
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
    this.hatBuffer = null;
  }

  private schedule(context: AudioContext, trackId: TrackId): void {
    if (context.state === 'closed') this.stop();
    const bus = this.bus;
    if (!bus || context.state !== 'running') return;
    const now = context.currentTime;
    const preset = bgmPresetForTrack(trackId);
    const stepSec = stepNotePlan(trackId, this.step, this.finalLap).stepDurationSec;
    // Skip missed beats after a throttled timer instead of playing them all at once.
    if (this.nextTime < now) {
      const missed = Math.ceil((now - this.nextTime) / stepSec);
      this.nextTime = Math.max(now, this.nextTime + missed * stepSec);
      this.step = (this.step + missed) % STEPS;
    }
    while (this.nextTime < now + LOOKAHEAD_SEC) {
      const plan = stepNotePlan(trackId, this.step, this.finalLap);
      if (plan.leadHz !== null) this.note(context, bus, plan.leadHz, preset.leadWave, stepSec * 0.85, 0.22);
      if (plan.bassHz !== null) this.note(context, bus, plan.bassHz, preset.bassWave, stepSec * 0.9, 0.28);
      if (plan.hat) this.hat(context, bus);
      this.nextTime += stepSec;
      this.step = (this.step + 1) % STEPS;
    }
  }

  private note(context: AudioContext, bus: GainNode, hz: number, type: OscillatorType, duration: number, level: number): void {
    const source = context.createOscillator();
    source.type = type;
    source.frequency.setValueAtTime(hz, this.nextTime);
    this.playVoice(context, bus, source, duration, level, 0.01);
  }

  private hat(context: AudioContext, bus: GainNode): void {
    if (!this.hatBuffer) {
      const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * HAT_SEC), context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      this.hatBuffer = buffer;
    }
    const source = context.createBufferSource();
    source.buffer = this.hatBuffer;
    const filter = context.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = 5500;
    this.playVoice(context, bus, source, HAT_SEC, 0.16, 0.002, filter);
  }

  private playVoice(context: AudioContext, bus: GainNode, source: AudioScheduledSourceNode,
    duration: number, level: number, attack: number, filter?: BiquadFilterNode): void {
    const start = this.nextTime;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.linearRampToValueAtTime(level, start + attack);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(filter ?? envelope);
    filter?.connect(envelope);
    envelope.connect(bus);
    const cleanup = () => {
      this.voices.delete(source);
      source.onended = null;
      source.disconnect();
      filter?.disconnect();
      envelope.disconnect();
    };
    this.voices.set(source, cleanup);
    source.onended = cleanup;
    source.start(start);
    source.stop(start + duration);
  }
}
