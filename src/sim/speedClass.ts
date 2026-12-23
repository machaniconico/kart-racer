export type SpeedClass = '150cc' | '200cc';

export function isSpeedClass(value: unknown): value is SpeedClass {
  return value === '150cc' || value === '200cc';
}

export const SPEED_CLASS_MODIFIERS = {
  '150cc': { topSpeed: 1, boostSpeed: 1, acceleration: 1, turnRate: 1, brake: 1 },
  '200cc': { topSpeed: 1.24, boostSpeed: 1.24, acceleration: 1.24, turnRate: 1.12, brake: 1.20 },
} as const;

export interface RaceVariant {
  speedClass?: SpeedClass;
  mirrored?: boolean;
}

/** Empty for legacy runs so their storage keys stay byte-identical. */
export function variantSuffix({ speedClass, mirrored }: RaceVariant = {}): string {
  return speedClass === '200cc' || mirrored ? `:${speedClass ?? '150cc'}:${!!mirrored}` : '';
}
