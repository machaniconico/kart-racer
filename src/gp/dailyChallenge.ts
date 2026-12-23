import { KART_CLASSES, type KartClass } from '../sim/kartClasses';
import { TRACK_IDS } from '../sim/tracks';
import type { TrackId } from '../sim/types';
import { medalTargets, MEDAL_ORDER, type MedalTargets, type TaMedal } from './medals';

export interface DailyChallenge {
  dateKey: string;
  trackId: TrackId;
  kartClass: KartClass;
  laps: 3;
  seed: number;
  targets: MedalTargets;
}

export type DailyCompletion = { time: number; medal: TaMedal | null };
const KEY = 'pocket-circuit.daily.v1';

export function todayDateKey(now = new Date()): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
}

export function getDailyChallenge(dateKey: string): DailyChallenge {
  // FNV-1a over ASCII date keys. Use separate digits for the course and class.
  let hash = 2166136261;
  for (const c of dateKey) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  const seed = (hash >>> 0) || 1;
  const trackId = TRACK_IDS[seed % TRACK_IDS.length];
  const kartClass = KART_CLASSES[Math.floor(seed / TRACK_IDS.length) % KART_CLASSES.length];
  return { dateKey, trackId, kartClass, laps: 3, seed, targets: medalTargets(trackId, 3) };
}

function readDays(): Record<string, DailyCompletion> {
  const raw = localStorage.getItem(KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function valid(result: DailyCompletion | undefined): result is DailyCompletion {
  return !!result && Number.isFinite(result.time) && result.time > 0 &&
    (result.medal === null || MEDAL_ORDER.includes(result.medal));
}

export function loadDailyCompletion(dateKey: string): DailyCompletion | null {
  try {
    const result = readDays()[dateKey];
    return valid(result) ? result : null;
  } catch { return null; }
}

export function saveDailyCompletion(dateKey: string, result: DailyCompletion): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !valid(result)) return false;
  try {
    const days = readDays();
    const best = days[dateKey];
    if (valid(best) && best.time <= result.time) return true;
    days[dateKey] = result;
    localStorage.setItem(KEY, JSON.stringify(days));
    return true;
  } catch { return false; }
}
