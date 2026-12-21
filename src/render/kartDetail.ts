import { DRIFT_BLUE_TIME, DRIFT_ORANGE_TIME } from '../sim/race';

export function driftTier(seconds: number) {
  return seconds >= DRIFT_ORANGE_TIME ? 2 : seconds >= DRIFT_BLUE_TIME ? 1 : 0;
}

const MAX_WHEEL_YAW = 0.42;
const SLIPSTREAM_LINE_BOOST = 0.18;
const SLIPSTREAM_MIN_TIME = 0.25;

/**
 * Indices into KartVisual.wheels (built as for x of [-1.02, 1.02] for z of [-0.95, 0.94]):
 * the +z (front) wheel of each side.
 */
export const FRONT_WHEEL_INDICES: readonly [number, number] = [1, 3];

/** Front-wheel Y rotation: the same direction as the sim's heading change, clamped to ±0.42 rad. */
export function frontWheelYaw(steer: number): number {
  const clamped = Math.max(-1, Math.min(1, steer));
  return clamped * MAX_WHEEL_YAW || 0;
}

/** Forward flip angle 0 → 2π over an airborne trick; trickAnimTime counts down from duration. */
export function trickPitchAngle(trickAnimTime: number, duration: number, reducedMotion: boolean): number {
  if (reducedMotion || trickAnimTime <= 0 || duration <= 0) return 0;
  const progress = Math.max(0, Math.min(1, 1 - trickAnimTime / duration));
  return progress * Math.PI * 2;
}

/** Small speed-line boost while slipstream charges; speed lines stay off under reduced motion. */
export function slipstreamLineOpacity(base: number, slipstreamTime: number, reducedMotion: boolean): number {
  if (reducedMotion || slipstreamTime <= SLIPSTREAM_MIN_TIME) return base;
  return Math.min(1, base + SLIPSTREAM_LINE_BOOST);
}
