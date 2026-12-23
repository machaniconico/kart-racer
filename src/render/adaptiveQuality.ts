export type GraphicsQualityPreset = 'auto' | 'high' | 'low';
export type QualityTier = 0 | 1 | 2 | 3;

export interface QualitySettings {
  tier: QualityTier;
  dprCapDesktop: number;
  dprCapMobile: number;
  bloom: boolean;
  composerScale: number;
  shadowCadence: 1 | 2 | 4;
}

export const QUALITY_SETTINGS: readonly Readonly<QualitySettings>[] = [
  { tier: 0, dprCapDesktop: 1.5, dprCapMobile: 1.25, bloom: true, composerScale: 1, shadowCadence: 1 },
  { tier: 1, dprCapDesktop: 1.0, dprCapMobile: 1.0, bloom: true, composerScale: 0.85, shadowCadence: 2 },
  { tier: 2, dprCapDesktop: 0.85, dprCapMobile: 0.85, bloom: false, composerScale: 0.85, shadowCadence: 2 },
  { tier: 3, dprCapDesktop: 0.75, dprCapMobile: 0.75, bloom: false, composerScale: 0.85, shadowCadence: 4 },
];

export function isGraphicsQualityPreset(value: unknown): value is GraphicsQualityPreset {
  return value === 'auto' || value === 'high' || value === 'low';
}

const WARMUP_FRAMES = 60;
const SMOOTHING = 0.15;
const UPGRADE_MS = 18.0;
const DOWNGRADE_MS = 21.0;

export class AdaptiveQualityGovernor {
  private currentTier: QualityTier;
  private warmup = WARMUP_FRAMES;
  private smoothed: number | undefined;
  private jitter = 0;
  private slowMs = 0;
  private fastMs = 0;

  constructor(private preset: GraphicsQualityPreset = 'auto') {
    this.currentTier = preset === 'low' ? 2 : 0;
  }

  get tier(): QualityTier { return this.currentTier; }

  setPreset(preset: GraphicsQualityPreset): void {
    if (preset === this.preset) return;
    this.preset = preset;
    this.currentTier = preset === 'low' ? 2 : 0;
    this.reset();
  }

  /** Discard timing history for a new view while retaining the current tier. */
  reset(): void {
    this.warmup = WARMUP_FRAMES;
    this.smoothed = undefined;
    this.jitter = 0;
    this.slowMs = this.fastMs = 0;
  }

  sample(dtMs: number): QualityTier {
    if (this.preset !== 'auto' || !Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 120) return this.tier;
    if (this.warmup > 0) {
      this.warmup--;
      return this.tier;
    }

    const previous = this.smoothed ?? dtMs;
    this.smoothed = previous + SMOOTHING * (dtMs - previous);
    this.jitter += SMOOTHING * (Math.abs(dtMs - previous) - this.jitter);
    // A stable 30 Hz cadence is common in Low Power Mode.
    const steady30Hz = this.smoothed >= 30.5 && this.smoothed <= 36.5 && this.jitter < 1.5;
    const slow = steady30Hz ? dtMs > 38 : this.smoothed > DOWNGRADE_MS;
    this.slowMs = slow ? this.slowMs + dtMs : 0;
    this.fastMs = this.smoothed < UPGRADE_MS ? this.fastMs + dtMs : 0;

    if (this.slowMs >= 1500 && this.currentTier < 3) {
      this.currentTier++;
      this.slowMs = this.fastMs = 0;
    } else if (this.fastMs >= 5000 && this.currentTier > 0) {
      this.currentTier--;
      this.slowMs = this.fastMs = 0;
    }
    return this.tier;
  }
}
