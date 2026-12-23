import { afterEach, expect, it, vi } from 'vitest';
import { KART_CLASSES } from '../sim/kartClasses';
import { TRACK_IDS } from '../sim/tracks';
import { evaluateTaMedal, MEDAL_ORDER } from './medals';
import { getDailyChallenge, loadDailyCompletion, saveDailyCompletion, todayDateKey } from './dailyChallenge';

const key = '2026-01-02';
afterEach(() => vi.unstubAllGlobals());

it('uses the local calendar and repeats the same challenge until midnight', () => {
  expect(todayDateKey(new Date(2026, 0, 2, 0, 1))).toBe(key);
  expect(getDailyChallenge(todayDateKey(new Date(2026, 0, 2, 23, 59)))).toEqual(getDailyChallenge(key));
});

it('covers every course and class with consistent targets and distinct seeds', () => {
  const days = Array.from({ length: 365 }, (_, i) => getDailyChallenge(todayDateKey(new Date(2026, 0, i + 1))));
  expect(new Set(days.map(d => d.trackId))).toEqual(new Set(TRACK_IDS));
  expect(new Set(days.map(d => d.kartClass))).toEqual(new Set(KART_CLASSES));
  expect(new Set(days.map(d => d.seed)).size).toBe(days.length);
  for (const d of days) {
    expect(d.laps).toBe(3);
    for (const medal of MEDAL_ORDER) expect(evaluateTaMedal(d.trackId, d.laps, d.targets[medal])).toBe(medal);
  }
});

const best = { time: 90, medal: 'silver' } as const;
it('recovers corrupt storage and keeps only the fastest per day under its own key', () => {
  const store = new Map([['pocket-circuit.daily.v1', '{']]);
  vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) });
  expect(loadDailyCompletion(key)).toBeNull();
  store.set('pocket-circuit.daily.v1', JSON.stringify({ [key]: { time: 1, medal: 'bad' } }));
  expect(loadDailyCompletion(key)).toBeNull();
  saveDailyCompletion(key, { time: 100, medal: null });
  saveDailyCompletion(key, best);
  saveDailyCompletion(key, { time: 110, medal: null });
  saveDailyCompletion('2026-01-03', { time: 80, medal: 'gold' });
  expect(loadDailyCompletion(key)).toEqual(best);
  expect(loadDailyCompletion('2026-01-03')?.time).toBe(80);
  expect(store.size).toBe(1);
});

it('survives denied storage and full quota', () => {
  const deny = () => { throw new Error(); };
  vi.stubGlobal('localStorage', { getItem: deny, setItem: deny });
  expect(loadDailyCompletion(key)).toBeNull();
  expect(saveDailyCompletion(key, best)).toBe(false);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: deny });
  expect(saveDailyCompletion(key, best)).toBe(false);
});
