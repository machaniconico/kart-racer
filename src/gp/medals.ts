import { isLapCount } from '../sim/laps';
import { SPEED_CLASS_MODIFIERS, type SpeedClass } from '../sim/speedClass';
import { getTrack, TRACK_IDS } from '../sim/tracks';
import type { TrackId } from '../sim/types';

export type TaMedal = 'gold' | 'silver' | 'bronze';

export const MEDAL_ORDER: readonly TaMedal[] = ['gold', 'silver', 'bronze'];
/** Average speeds (m/s) a target time assumes, before the course's topSpeedScale. */
export const MEDAL_SPEEDS: Readonly<Record<TaMedal, number>> = { gold: 34.5, silver: 31.5, bronze: 28.5 };

export interface MedalTargets { readonly gold: number; readonly silver: number; readonly bronze: number }

/** Target finish times in seconds; throws RangeError on an invalid lap count or unknown course. */
export function taMedalThresholds(trackId: TrackId, laps: number, speedClass?: SpeedClass): MedalTargets {
  if (!isLapCount(laps)) throw new RangeError('A race runs 1 to 3 laps');
  if (!TRACK_IDS.includes(trackId)) throw new RangeError(`Unknown course: ${String(trackId)}`);
  const track = getTrack(trackId);
  const raw = track.def.traits?.topSpeedScale;
  // Same [0.94, 1.08] clamp the sim applies to the trait.
  const scale = raw !== undefined && Number.isFinite(raw) ? Math.max(0.94, Math.min(1.08, raw)) : 1;
  const distance = track.length * laps;
  const classScale = speedClass === '200cc' ? SPEED_CLASS_MODIFIERS['200cc'].topSpeed : 1;
  return {
    gold: distance / (MEDAL_SPEEDS.gold * scale) / classScale,
    silver: distance / (MEDAL_SPEEDS.silver * scale) / classScale,
    bronze: distance / (MEDAL_SPEEDS.bronze * scale) / classScale,
  };
}

export { taMedalThresholds as medalTargets };

function targetsOrNull(trackId: TrackId, laps: number, speedClass?: SpeedClass): MedalTargets | null {
  try { return taMedalThresholds(trackId, laps, speedClass); } catch { return null; }
}

export function evaluateTaMedal(
  trackId: TrackId, laps: number, finishTime: number | null | undefined, speedClass?: SpeedClass,
): TaMedal | null {
  if (typeof finishTime !== 'number' || !Number.isFinite(finishTime) || finishTime <= 0) return null;
  const targets = targetsOrNull(trackId, laps, speedClass);
  if (!targets) return null;
  return MEDAL_ORDER.find(medal => finishTime <= targets[medal]) ?? null;
}

/** The next better medal to aim for given the current best, or null once gold (or on invalid input). */
export function nextMedalTarget(
  trackId: TrackId, laps: number, bestTime: number | null | undefined, speedClass?: SpeedClass,
): { medal: TaMedal; time: number } | null {
  const targets = targetsOrNull(trackId, laps, speedClass);
  if (!targets) return null;
  const current = evaluateTaMedal(trackId, laps, bestTime, speedClass);
  if (current === 'gold') return null;
  const medal: TaMedal = current === 'silver' ? 'gold' : current === 'bronze' ? 'silver' : 'bronze';
  return { medal, time: targets[medal] };
}
