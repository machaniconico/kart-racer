import type { KartState } from './types';

export const TRICK_BOOST_DURATION = 0.75;
export const TRICK_ANIM_DURATION = 0.55;
export const SLIPSTREAM_MIN_DIST = 3.0;
export const SLIPSTREAM_MAX_DIST = 18.0;
export const SLIPSTREAM_MAX_LATERAL = 2.2;
export const SLIPSTREAM_MIN_SPEED = 18.0;
export const SLIPSTREAM_CHARGE_TIME = 1.2;
export const SLIPSTREAM_BOOST_DURATION = 1.1;

export interface TrickStepInput {
  airTime: number;
  wasAirborne: boolean;
  spinTime: number;
  drift: boolean;
  previousDrift: boolean;
  trickArmed: boolean;
}

export interface TrickStepResult {
  trickArmed: boolean;
  triggeredNow: boolean;
  boostDuration: number;
}

export function stepJumpTrick(input: TrickStepInput): TrickStepResult {
  if (input.spinTime > 0) return { trickArmed: false, triggeredNow: false, boostDuration: 0 };
  if (input.wasAirborne && input.airTime === 0 && input.trickArmed) {
    return { trickArmed: false, triggeredNow: false, boostDuration: TRICK_BOOST_DURATION };
  }
  const triggeredNow = input.airTime > 0 && input.drift && !input.previousDrift && !input.trickArmed;
  return { trickArmed: input.trickArmed || triggeredNow, triggeredNow, boostDuration: 0 };
}

export type SlipstreamKart = Readonly<Pick<KartState,
  'id' | 'trackDistance' | 'lateralOffset' | 'speed' | 'airTime' | 'spinTime'>>;

export function computeSlipstreamTarget(
  self: SlipstreamKart, karts: readonly SlipstreamKart[], trackLength: number,
): boolean {
  if (!(self.speed >= SLIPSTREAM_MIN_SPEED) || self.airTime !== 0 || self.spinTime !== 0) return false;
  return karts.some(other => {
    if (other.id === self.id || other.airTime !== 0 || other.spinTime !== 0) return false;
    let distance = (other.trackDistance - self.trackDistance) % trackLength;
    if (distance < 0) distance += trackLength;
    return distance >= SLIPSTREAM_MIN_DIST && distance <= SLIPSTREAM_MAX_DIST &&
      Math.abs(other.lateralOffset - self.lateralOffset) <= SLIPSTREAM_MAX_LATERAL;
  });
}

export function resetKartMechanics(kart: KartState): void {
  kart.trickArmed = false;
  kart.trickAnimTime = 0;
  kart.slipstreamTime = 0;
}
