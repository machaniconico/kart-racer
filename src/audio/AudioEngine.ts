import type { RaceEvent, RaceState } from '../sim/types';
import { BgmSequencer, type BgmTrackId, type MenuBgmId } from './BgmSequencer';
import { playFallSound, playHitSound, playItemEvent, playRouletteSound, type NoiseShape, type SoundKit } from './itemSounds';

const EFFECTS_PEAK_BUDGET = 0.5;
const RACE_GAIN = 0.45;
const MENU_GAIN = 0.36;

/** Small original WebAudio instruments; no audio files or network requests. */
export class AudioEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private bgmBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private bgmVolume = 1;
  private sfxVolume = 1;
  private effectsGain: GainNode | null = null;
  private effectsPeak = 0;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineOscillator: OscillatorNode | null = null;
  private engineHarmonic: OscillatorNode | null = null;
  private driftGain: GainNode | null = null;
  private driftFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly continuousSources: AudioScheduledSourceNode[] = [];
  private readonly effects = new Map<AudioScheduledSourceNode, () => void>();
  private muted = false;
  private disposed = false;
  private active = false;
  private suspended = false;
  private resumePending = false;
  private lastResumeAttempt = -Infinity;
  private readonly bgm = new BgmSequencer();
  private menuBgm: MenuBgmId | null = null;
  private playingTrack: BgmTrackId | null = null;
  private race: RaceState | null = null;
  private finalLapTriggered = false;
  private prevDriftTime = 0;
  private prevAirTime = 0;

  private readonly kit: SoundKit = {
    tone: (...args) => this.tone(...args),
    noise: (...args) => this.noise(...args),
  };

  constructor(private readonly localKartId: number) {}

  /** Call directly from a user gesture to unlock browser audio. */
  async unlock(): Promise<void> {
    if (this.disposed) return;
    const wasSuspended = this.suspended;
    this.suspended = false;
    try {
      if (!this.context) this.initialize();
      if (this.context && (wasSuspended || this.context.state === 'suspended')) await this.context.resume();
      if (this.menuBgm !== null) this.setMenuBgm(this.menuBgm);
    } catch {
      // Racing remains fully playable when audio is unavailable or blocked.
    }
  }

  setMenuBgm(kind: MenuBgmId | null): void {
    if (this.disposed) return;
    this.menuBgm = kind;
    if (this.active) return;
    if (kind === null) {
      this.stopBgm();
      return;
    }
    if (this.suspended || !this.context || !this.bgmBus || this.context.state !== 'running') return;
    this.setGain(this.master, this.muted ? 0 : MENU_GAIN);
    if (this.playingTrack !== kind) {
      this.bgm.start(this.context, this.bgmBus, kind);
      this.playingTrack = kind;
    }
  }

  setMuted(value: boolean): void {
    this.muted = value;
    if (value) this.stopEffects();
    this.setGain(this.master, value || (!this.active && this.menuBgm === null) ? 0 : this.active ? RACE_GAIN : MENU_GAIN);
  }

  setBgmVolume(level: number): void {
    if (!Number.isFinite(level)) return;
    this.bgmVolume = Math.max(0, Math.min(1, level));
    this.setGain(this.bgmBus, this.bgmVolume);
  }

  setSfxVolume(level: number): void {
    if (!Number.isFinite(level)) return;
    this.sfxVolume = Math.max(0, Math.min(1, level));
    this.setGain(this.sfxBus, this.sfxVolume);
  }

  private setGain(bus: GainNode | null, gain: number): void {
    if (!this.context || !bus) return;
    const time = this.context.currentTime;
    bus.gain.cancelScheduledValues(time);
    if (gain === 0) bus.gain.setValueAtTime(0, time);
    else bus.gain.setTargetAtTime(gain, time, 0.03);
  }

  update(state: RaceState): void {
    if (this.disposed || !this.context || !this.master || !this.bgmBus) return;
    if (state.phase === 'finished') {
      this.finishRace();
      return;
    }
    const player = state.karts.find((kart) => kart.id === this.localKartId);
    if (!player) return;
    this.active = true;
    if (this.context.state === 'suspended' && !this.resumePending && performance.now() - this.lastResumeAttempt > 1000) {
      this.resumePending = true;
      this.lastResumeAttempt = performance.now();
      void this.context.resume().catch(() => {}).finally(() => { this.resumePending = false; });
    }
    const time = this.context.currentTime;
    this.race = state;
    if (state.phase !== 'racing') {
      this.resetRaceCues();
      this.stopBgm();
    } else {
      if (this.context.state === 'running') {
        if (this.playingTrack !== state.trackId) {
          this.bgm.start(this.context, this.bgmBus, state.trackId);
          this.bgm.setFinalLap(this.finalLapTriggered);
          this.playingTrack = state.trackId;
        }
        if (!this.muted) {
          if (this.prevDriftTime < 0.65 && player.driftTime >= 0.65) this.tone(880, time, 0.16, 0.13, 'triangle', undefined, 0.003);
          if (this.prevDriftTime < 1.5 && player.driftTime >= 1.5) this.tone(1175, time, 0.21, 0.14, 'triangle', undefined, 0.003);
          if (this.prevAirTime > 0 && player.airTime === 0) {
            this.tone(112, time, 0.16, 0.15, 'triangle', 43, 0.004);
            this.noise(time, 0.095, 0.09, 880, { endFrequency: 280 });
          }
        }
      }
      this.prevDriftTime = player.driftTime;
      this.prevAirTime = player.airTime;
    }
    const speed = Math.min(1.4, Math.abs(player.speed) / 42);
    this.master.gain.setTargetAtTime(this.muted ? 0 : RACE_GAIN, time, 0.04);
    this.engineOscillator?.frequency.setTargetAtTime(48 + speed * 118, time, 0.1);
    this.engineHarmonic?.frequency.setTargetAtTime(96 + speed * 236, time, 0.1);
    this.engineFilter?.frequency.setTargetAtTime(420 + speed * (830 / 1.4), time, 0.055);
    this.engineGain?.gain.setTargetAtTime(state.phase === 'racing' ? 0.09 + speed * 0.045 : 0.045, time, 0.08);
    const drifting = player.driftTime > 0 && player.spinTime <= 0 && state.phase === 'racing';
    this.driftGain?.gain.setTargetAtTime(drifting ? 0.10 + Math.min(player.driftTime, 2) * 0.03 : 0, time, 0.04);
    this.driftFilter?.frequency.setTargetAtTime(650 + speed * 800 + player.driftTime * 160, time, 0.08);
  }

  playEvents(events: RaceEvent[]): void {
    if (!this.context || this.disposed || !this.active) return;
    const audible = !this.muted && this.context.state === 'running';
    const now = this.context.currentTime;
    for (const event of events) {
      const finalLap = event.type === 'lap' && event.kartId === this.localKartId && this.enterFinalLap(event);
      if (!audible) continue;
      const affected = (event.type === 'explode' || event.type === 'ink' || event.type === 'storm') &&
        ((event.value ?? 0) & (1 << this.localKartId)) !== 0;
      if (event.kartId !== this.localKartId && event.type !== 'countdown' && event.type !== 'go' && !affected) continue;
      switch (event.type) {
        case 'countdown':
          this.tone(440, now, 0.17, 0.14, 'triangle', undefined, 0.003);
          this.tone(1320, now, 0.045, 0.06, 'square', undefined, 0.002);
          break;
        case 'go':
          this.tone(440, now, 0.34, 0.105, 'triangle', undefined, 0.004);
          this.tone(554, now + 0.012, 0.29, 0.065, 'triangle');
          this.tone(659, now + 0.022, 0.31, 0.065, 'triangle');
          this.tone(880, now + 0.036, 0.35, 0.08, 'triangle');
          this.noise(now, 0.075, 0.07, 3200, { type: 'highpass' });
          break;
        case 'pickup':
          this.tone(659, now, 0.13, 0.085, 'triangle', undefined, 0.003);
          this.tone(880, now + 0.047, 0.15, 0.09, 'triangle', undefined, 0.003);
          this.tone(1319, now + 0.095, 0.22, 0.10, 'triangle', undefined, 0.003);
          this.tone(2638, now + 0.103, 0.13, 0.035, 'sine', undefined, 0.003);
          break;
        case 'hit':
          if (event.value === 2) playFallSound(this.kit, now);
          else playHitSound(this.kit, now);
          break;
        case 'boost':
          if (event.value === 3) {
            this.tone(587, now, 0.16, 0.09, 'triangle', 880, 0.005);
            this.tone(880, now + 0.038, 0.19, 0.085, 'triangle');
            this.tone(1175, now + 0.074, 0.24, 0.09, 'triangle');
            this.tone(2349, now + 0.08, 0.16, 0.045, 'sine');
            this.noise(now, 0.18, 0.075, 2300, { attack: 0.02, endFrequency: 5200 });
            break;
          }
          if (event.value === 4) {
            this.tone(155, now, 0.37, 0.105, 'triangle', 790, 0.028);
            this.tone(310, now + 0.04, 0.33, 0.065, 'sawtooth', 1580, 0.044);
            this.noise(now, 0.39, 0.14, 750, { attack: 0.045, endFrequency: 3700, q: 0.55 });
            break;
          }
          this.tone(88, now, 0.16, 0.13, 'sine', 42, 0.004);
          this.tone(165, now + 0.014, 0.31, 0.105, 'triangle', 740, 0.025);
          this.tone(330, now + 0.024, 0.27, 0.065, 'sawtooth', 1480, 0.026);
          this.noise(now, 0.17, 0.09, 3900, { endFrequency: 1700 });
          // Start dash (value 2, pushed only on the GO tick): a rising whoop over the GO chord.
          if (event.value === 2) this.tone(620, now + 0.075, 0.29, 0.125, 'sawtooth', 2050, 0.009);
          break;
        case 'use':
          this.tone(1040, now, 0.18, 0.095, 'triangle', 185, 0.004);
          this.noise(now, 0.09, 0.08, 4400, { endFrequency: 1200 });
          break;
        case 'lap':
          if (finalLap) {
            for (const [index, frequency] of [554, 698, 831].entries()) {
              this.tone(frequency, now + index * 0.075, 0.24 + index * 0.04, 0.15, 'triangle', undefined, 0.004);
            }
          } else {
            this.tone(660, now, 0.19, 0.14, 'triangle', undefined, 0.004);
            this.tone(990, now + 0.09, 0.30, 0.15, 'triangle', undefined, 0.004);
          }
          break;
        case 'finish':
          this.tone(131, now, 0.50, 0.14, 'triangle');
          for (const [index, frequency] of [523, 659, 784, 1047].entries()) {
            this.tone(frequency, now + index * 0.077, 0.36 + index * 0.05, 0.115, 'triangle', undefined, 0.006);
          }
          this.tone(1568, now + 0.235, 0.48, 0.065, 'sine');
          this.tone(2093, now + 0.25, 0.34, 0.045, 'sine');
          break;
        default:
          playItemEvent(this.kit, event, now);
          break;
      }
    }
  }

  /** The local kart's item roulette only; GameUI drives it from the player's own rouletteTime. */
  playRoulette(kind: 'tick' | 'stop'): void {
    if (!this.context || this.disposed || this.muted || !this.active || this.context.state !== 'running') return;
    playRouletteSound(this.kit, kind, this.context.currentTime);
  }

  playOvertake(tookLead: boolean): void {
    if (!this.context || this.disposed || this.muted || !this.active || this.context.state !== 'running') return;
    const now = this.context.currentTime;
    this.tone(784, now, 0.09, 0.06, 'triangle', undefined, 0.004);
    this.tone(1047, now + 0.065, tookLead ? 0.1 : 0.14, 0.07, 'triangle', undefined, 0.004);
    if (tookLead) this.tone(1568, now + 0.13, 0.17, 0.075, 'triangle', undefined, 0.004);
  }

  private enterFinalLap(event: RaceEvent): boolean {
    if (!this.race || this.race.laps <= 1 || this.finalLapTriggered) return false;
    // The sim publishes completed laps; the HUD displays completed + 1. Prefer the
    // event over a possibly older snapshot (playEvents runs before update).
    const lap = event.value ?? this.race.karts.find(kart => kart.id === this.localKartId)?.lap;
    if (lap !== this.race.laps - 1 && lap !== this.race.laps) return false;
    this.finalLapTriggered = true;
    this.bgm.setFinalLap(true);
    return true;
  }

  private resetRaceCues(): void {
    this.finalLapTriggered = false;
    this.prevDriftTime = 0;
    this.prevAirTime = 0;
  }

  private stopBgm(): void {
    if (this.playingTrack === null) return;
    this.bgm.stop();
    this.playingTrack = null;
  }

  /** Stop the driving instruments without cutting off the final result melody. */
  finishRace(): void {
    this.active = false;
    this.race = null;
    this.resetRaceCues();
    this.stopBgm();
    if (!this.context) return;
    this.engineGain?.gain.setTargetAtTime(0, this.context.currentTime, 0.03);
    this.driftGain?.gain.setTargetAtTime(0, this.context.currentTime, 0.03);
  }

  suspend(): void {
    this.suspended = true;
    this.active = false;
    this.stopBgm();
    if (!this.context) return;
    this.setGain(this.master, 0);
    this.engineGain?.gain.setValueAtTime(0, this.context.currentTime);
    this.driftGain?.gain.setValueAtTime(0, this.context.currentTime);
    this.stopEffects();
    if (this.context.state === 'running') void this.context.suspend().catch(() => {});
  }

  dispose(): void {
    this.menuBgm = null;
    this.suspend();
    this.race = null;
    this.disposed = true;
    for (const source of this.continuousSources) {
      try { source.stop(); } catch { /* Dispose can follow a closed audio context. */ }
      source.disconnect();
    }
    this.continuousSources.length = 0;
    this.bgmBus?.disconnect();
    this.sfxBus?.disconnect();
    this.master?.disconnect();
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
    this.context = null;
  }

  private initialize(): void {
    const browser = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Context = browser.AudioContext ?? browser.webkitAudioContext;
    if (!Context) return;
    const context = new Context();
    this.context = context;
    const master = context.createGain();
    master.gain.value = 0;
    master.connect(context.destination);
    this.master = master;

    this.bgmBus = context.createGain();
    this.bgmBus.gain.value = this.bgmVolume;
    this.bgmBus.connect(master);
    this.sfxBus = context.createGain();
    this.sfxBus.gain.value = this.sfxVolume;
    this.sfxBus.connect(master);

    const effectsGain = context.createGain();
    effectsGain.gain.value = 1;
    effectsGain.connect(this.sfxBus);
    this.effectsGain = effectsGain;

    const engineGain = context.createGain();
    engineGain.gain.value = 0;
    const engineFilter = context.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.value = 420;
    engineFilter.Q.value = 0.7;
    engineFilter.connect(engineGain);
    engineGain.connect(this.sfxBus);
    this.engineGain = engineGain;
    this.engineFilter = engineFilter;
    const engine = context.createOscillator();
    engine.type = 'sawtooth';
    engine.frequency.value = 48;
    engine.connect(engineFilter);
    engine.start();
    this.engineOscillator = engine;
    const harmonic = context.createOscillator();
    harmonic.type = 'triangle';
    harmonic.frequency.value = 96;
    const harmonicGain = context.createGain();
    harmonicGain.gain.value = 0.3;
    harmonic.connect(harmonicGain);
    harmonicGain.connect(engineFilter);
    harmonic.start();
    this.engineHarmonic = harmonic;
    this.continuousSources.push(engine, harmonic);

    const noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const samples = noise.getChannelData(0);
    let seed = 197705;
    for (let index = 0; index < samples.length; index += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      samples[index] = (seed >>> 0) / 0xffffffff * 2 - 1;
    }
    this.noiseBuffer = noise;
    const driftSource = context.createBufferSource();
    driftSource.buffer = noise;
    driftSource.loop = true;
    const driftFilter = context.createBiquadFilter();
    driftFilter.type = 'bandpass';
    driftFilter.frequency.value = 900;
    driftFilter.Q.value = 1.1;
    const driftGain = context.createGain();
    driftGain.gain.value = 0;
    driftSource.connect(driftFilter);
    driftFilter.connect(driftGain);
    driftGain.connect(this.sfxBus);
    driftSource.start();
    this.driftFilter = driftFilter;
    this.driftGain = driftGain;
    this.continuousSources.push(driftSource);
  }

  private tone(frequency: number, start: number, duration: number, volume: number, type: OscillatorType, endFrequency?: number, attack = 0.012): void {
    if (!this.context || !this.master) return;
    const oscillator = this.context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    if (endFrequency !== undefined) oscillator.frequency.exponentialRampToValueAtTime(endFrequency, start + duration);
    this.playVoice(oscillator, start, duration, volume, attack);
  }

  private noise(start: number, duration: number, volume: number, frequency: number, shape: NoiseShape = {}): void {
    if (!this.context || !this.master || !this.noiseBuffer) return;
    const source = this.context.createBufferSource();
    source.buffer = this.noiseBuffer;
    const filter = this.context.createBiquadFilter();
    filter.type = shape.type ?? 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = shape.q ?? 0.8;
    if (shape.endFrequency !== undefined) {
      filter.frequency.setValueAtTime(frequency, start);
      filter.frequency.exponentialRampToValueAtTime(shape.endFrequency, start + duration);
    }
    this.playVoice(source, start, duration, volume, shape.attack ?? 0.003, filter);
  }

  private playVoice(source: AudioScheduledSourceNode, start: number, duration: number, volume: number, attack: number, filter?: BiquadFilterNode): void {
    const context = this.context;
    const bus = this.effectsGain;
    if (!context || !bus) return;
    const envelope = context.createGain();
    const end = start + duration;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(volume, start + Math.min(attack, duration * 0.4));
    envelope.gain.exponentialRampToValueAtTime(volume * 0.24, start + duration * 0.5);
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    source.connect(filter ?? envelope);
    filter?.connect(envelope);
    envelope.connect(bus);
    // Reserve headroom for filter transients and for identical sounds starting in the same frame.
    const peak = volume * (filter ? 2.2 : 1.1);
    this.effectsPeak += peak;
    if (this.effectsPeak > EFFECTS_PEAK_BUDGET) {
      bus.gain.cancelScheduledValues(context.currentTime);
      bus.gain.setValueAtTime(EFFECTS_PEAK_BUDGET / this.effectsPeak, context.currentTime);
    }
    const cleanup = () => {
      this.effects.delete(source);
      source.onended = null;
      source.disconnect();
      filter?.disconnect();
      envelope.disconnect();
      const wasAttenuated = this.effectsPeak > EFFECTS_PEAK_BUDGET;
      this.effectsPeak -= peak;
      if (wasAttenuated) {
        const level = EFFECTS_PEAK_BUDGET / Math.max(EFFECTS_PEAK_BUDGET, this.effectsPeak);
        bus.gain.setTargetAtTime(level, context.currentTime, 0.025);
      }
    };
    this.effects.set(source, cleanup);
    source.onended = cleanup;
    source.start(start);
    source.stop(end);
  }

  private stopEffects(): void {
    for (const [source, cleanup] of this.effects) {
      try { source.stop(); } catch { /* The source may have ended or the context may be closed. */ }
      cleanup();
    }
  }
}
