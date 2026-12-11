import type { KartState, RaceEvent } from '../sim/types';

const MIN_REFERENCE_SPEED = 20;
const MAX_DISPLAY = 99.99;

/** Negative = the player is ahead of the ghost (faster); positive = behind. */
export function computeTaDeltaSec(playerTotalDist: number, ghostTotalDist: number, referenceSpeed: number): number {
  const speed = Math.max(MIN_REFERENCE_SPEED, Number.isFinite(referenceSpeed) ? Math.abs(referenceSpeed) : 0);
  const delta = (ghostTotalDist - playerTotalDist) / speed;
  return Number.isFinite(delta) ? delta : 0;
}

export function formatTaDelta(deltaSec: number): string {
  if (!Number.isFinite(deltaSec)) return '±0.00s';
  const clamped = Math.max(-MAX_DISPLAY, Math.min(MAX_DISPLAY, deltaSec));
  const rounded = Number(Math.abs(clamped).toFixed(2));
  return `${clamped < 0 && rounded > 0 ? '-' : rounded === 0 ? '±' : '+'}${rounded.toFixed(2)}s`;
}

export type TaDeltaTone = 'ahead' | 'behind' | 'even';

export function taDeltaTone(deltaSec: number): TaDeltaTone {
  if (!Number.isFinite(deltaSec)) return 'even';
  return deltaSec < -0.005 ? 'ahead' : deltaSec > 0.005 ? 'behind' : 'even';
}

/**
 * Total race progress, mirroring sim `raceProgress`: `lap` counts completed laps and trackDistance
 * restarts each lap. Before the first start-line crossing (startedLap === false) the kart sits
 * behind the line, so its progress is negative (trackDistance - trackLength); this keeps the sign
 * correct across the start line. Without startedLap/lapProgress the plain lap*length+distance is used.
 */
export function totalDistance(
  kart: Pick<KartState, 'lap' | 'trackDistance'> & Partial<Pick<KartState, 'startedLap' | 'lapProgress'>>,
  trackLength: number,
): number {
  if (kart.startedLap === undefined) return kart.lap * trackLength + kart.trackDistance;
  return kart.lap * trackLength + (kart.startedLap ? (kart.lapProgress ?? kart.trackDistance) : kart.trackDistance - trackLength);
}

export interface RaceBanner { readonly text: string; readonly ms: number }

export const FINAL_LAP_BANNER_MS = 1800;
export const EVENT_BANNER_MS = 900;

/** Banner for the local kart's final-lap entry (lap event value laps-1), trick boost (3) or slipstream (4). */
export function bannerForEvents(events: readonly RaceEvent[], localKartId: number, laps: number): RaceBanner | null {
  let banner: RaceBanner | null = null;
  for (const event of events) {
    if (event.kartId !== localKartId) continue;
    if (event.type === 'lap' && laps > 1 && event.value === laps - 1) return { text: 'FINAL LAP!', ms: FINAL_LAP_BANNER_MS };
    if (event.type === 'boost' && event.value === 3) banner = { text: 'TRICK BOOST!', ms: EVENT_BANNER_MS };
    else if (event.type === 'boost' && event.value === 4) banner = { text: 'SLIPSTREAM!', ms: EVENT_BANNER_MS };
  }
  return banner;
}
