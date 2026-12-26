import type { RaceEvent } from '../sim/types';

export interface NoiseShape {
  type?: 'bandpass' | 'lowpass' | 'highpass';
  q?: number;
  attack?: number;
  endFrequency?: number;
}

/** The engine's tracked one-shot voices. */
export interface SoundKit {
  tone(frequency: number, start: number, duration: number, volume: number, type: OscillatorType, endFrequency?: number, attack?: number): void;
  noise(start: number, duration: number, volume: number, frequency: number, shape?: NoiseShape): void;
}

/** Item roulette feedback: a short click per icon switch and a bell-like "ding" on the stop. */
export function playRouletteSound(kit: SoundKit, kind: 'tick' | 'stop', time: number): void {
  if (kind === 'tick') {
    kit.tone(1900, time, 0.035, 0.065, 'square', 1350, 0.002);
    return;
  }
  kit.tone(1047, time, 0.43, 0.09, 'triangle', undefined, 0.004);
  kit.tone(1319, time + 0.018, 0.38, 0.075, 'sine');
  kit.tone(1568, time + 0.028, 0.36, 0.07, 'triangle');
  kit.tone(3136, time + 0.035, 0.26, 0.045, 'sine');
  kit.tone(4190, time + 0.053, 0.18, 0.028, 'sine');
}

/** Pit fall (hit value 2) with two quieter, delayed reflections. */
export function playFallSound(kit: SoundKit, time: number): void {
  kit.tone(510, time, 0.37, 0.14, 'triangle', 48, 0.008);
  kit.tone(765, time + 0.018, 0.28, 0.07, 'sine', 72);
  kit.tone(375, time + 0.12, 0.36, 0.055, 'sine', 45);
  kit.tone(225, time + 0.24, 0.29, 0.027, 'sine', 40);
  kit.noise(time + 0.035, 0.29, 0.065, 1400, { attack: 0.035, endFrequency: 230, q: 1.15 });
}

/** Band / rail hit. */
export function playHitSound(kit: SoundKit, time: number): void {
  kit.tone(96, time, 0.21, 0.16, 'sine', 39, 0.004);
  kit.tone(220, time + 0.006, 0.17, 0.09, 'sawtooth', 72, 0.004);
  kit.noise(time, 0.06, 0.13, 3300, { type: 'highpass' });
  kit.noise(time + 0.012, 0.20, 0.11, 520, { type: 'lowpass', endFrequency: 180 });
}

export function playItemEvent(kit: SoundKit, event: RaceEvent, time: number): void {
  switch (event.type) {
    case 'block':
      kit.tone(740, time, 0.19, 0.10, 'triangle', 520, 0.003);
      kit.tone(1917, time, 0.22, 0.075, 'sine', undefined, 0.003);
      kit.tone(2879, time + 0.007, 0.14, 0.06, 'triangle', undefined, 0.002);
      kit.noise(time, 0.075, 0.11, 4600, { type: 'highpass' });
      break;
    case 'explode':
      kit.tone(102, time, 0.43, 0.18, 'sine', 33, 0.005);
      kit.tone(184, time + 0.012, 0.25, 0.07, 'triangle', 59, 0.006);
      kit.noise(time, 0.08, 0.15, 2300, { type: 'highpass' });
      kit.noise(time + 0.035, 0.43, 0.17, 620, { type: 'lowpass', attack: 0.026, endFrequency: 130 });
      break;
    case 'storm':
      kit.noise(time, 0.07, 0.17, 3700, { type: 'highpass', attack: 0.002 });
      kit.noise(time + 0.043, 0.10, 0.11, 2700, { endFrequency: 950 });
      kit.tone(142, time + 0.055, 0.49, 0.12, 'sawtooth', 42, 0.021);
      kit.noise(time + 0.095, 0.46, 0.14, 630, { type: 'lowpass', attack: 0.045, endFrequency: 165 });
      break;
    case 'ink':
      kit.tone(620, time, 0.16, 0.12, 'triangle', 90, 0.004);
      kit.tone(370, time + 0.027, 0.17, 0.085, 'sine', 62, 0.005);
      kit.tone(260, time + 0.10, 0.12, 0.06, 'sine', 82, 0.003);
      kit.noise(time, 0.18, 0.135, 1750, { endFrequency: 330, q: 1.4 });
      break;
    case 'aura_start':
      for (const [index, frequency] of [523, 659, 784, 1046, 1318].entries()) {
        kit.tone(frequency, time + index * 0.052, 0.29, 0.085, 'triangle', undefined, 0.006);
      }
      kit.tone(1976, time + 0.21, 0.35, 0.055, 'sine');
      kit.tone(2637, time + 0.225, 0.31, 0.045, 'sine');
      break;
    case 'auto_start':
      kit.noise(time, 0.105, 0.14, 1000, { endFrequency: 280 });
      kit.tone(72, time, 0.23, 0.13, 'triangle', 48, 0.004);
      kit.tone(93, time + 0.038, 0.43, 0.12, 'sawtooth', 830, 0.048);
      kit.tone(186, time + 0.075, 0.43, 0.075, 'triangle', 1660, 0.07);
      kit.noise(time + 0.12, 0.44, 0.14, 900, { attack: 0.075, endFrequency: 4100, q: 0.6 });
      break;
  }
}
