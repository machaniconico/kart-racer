export type KartClass = 'balanced' | 'speed' | 'accel' | 'handling';

export const KART_CLASSES: readonly KartClass[] = ['balanced', 'speed', 'accel', 'handling'];

export interface KartClassStats {
  readonly topSpeed: number;
  readonly accel: number;
  readonly handling: number;
  readonly driftCharge: number;
}

const STATS: Readonly<Record<KartClass, KartClassStats>> = {
  balanced: { topSpeed: 1.0, accel: 1.0, handling: 1.0, driftCharge: 1.0 },
  speed: { topSpeed: 1.05, accel: 0.93, handling: 0.94, driftCharge: 0.95 },
  accel: { topSpeed: 0.97, accel: 1.12, handling: 1.03, driftCharge: 1.05 },
  handling: { topSpeed: 0.96, accel: 1.03, handling: 1.12, driftCharge: 1.12 },
};

export function isKartClass(value: unknown): value is KartClass {
  return (KART_CLASSES as readonly unknown[]).includes(value);
}

/** Unset or unknown classes behave as 'balanced' (every multiplier exactly 1). */
export function getKartClassStats(kartClass?: KartClass): KartClassStats {
  return isKartClass(kartClass) ? STATS[kartClass] : STATS.balanced;
}
