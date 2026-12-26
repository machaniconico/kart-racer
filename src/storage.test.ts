import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadGraphicsQuality, saveGraphicsQuality,
  loadSpeedClass, loadMirrored, saveSpeedClass, saveMirrored,
  loadAutoAccelerate, loadBest, loadCpuLevel, loadCupTrophies, loadKartClass, loadSensitivity, loadSteerAssist,
  saveAutoAccelerate, saveBest, saveCpuLevel, saveCupTrophy, saveKartClass, saveSensitivity, saveSteerAssist,
} from './storage';
import { CPU_LEVELS } from './sim/types';
import { TRACK_IDS } from './sim/tracks';

const V1 = 'pocket-circuit.best.v1';
const V2 = 'pocket-circuit.best.v2';
const V3 = 'pocket-circuit.best.v3';
const V4 = 'pocket-circuit.best.v4';

let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, v); },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('storage steer assist', () => {
  it('preserves an unset preference and round-trips both explicit choices', () => {
    expect(loadSteerAssist()).toBeNull();
    for (const value of [true, false]) {
      saveSteerAssist(value);
      expect(loadSteerAssist()).toBe(value);
    }
  });

  it('treats corrupt values as unset', () => {
    for (const value of ['', '0', '1', 'null', 'TRUE']) {
      store.set('pocket-circuit.steer-assist.v1', value);
      expect(loadSteerAssist()).toBeNull();
    }
  });

  it('remains usable when storage is denied', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    });
    expect(loadSteerAssist()).toBeNull();
    expect(() => saveSteerAssist(true)).not.toThrow();
  });
});

describe('storage best times', () => {
  it('round-trips per track in v4', () => {
    saveBest('meadow', 41.5);
    saveBest('canyon', 50);
    expect(loadBest('meadow')).toBe(41.5);
    expect(loadBest('canyon')).toBe(50);
    expect(loadBest('other')).toBeNull();
    expect(JSON.parse(store.get(V4)!)).toEqual({ meadow: { '3': { time: 41.5, layout: 1 } }, canyon: { '3': { time: 50, layout: 1 } } });
  });

  it('round-trips the four M6 course ids and ignores unknown ids', () => {
    for (const [index, id] of ['harbor', 'forest', 'volcano', 'skyline'].entries()) saveBest(id, 60 + index);
    expect(['harbor', 'forest', 'volcano', 'skyline'].map(id => loadBest(id))).toEqual([60, 61, 62, 63]);
    expect(JSON.parse(store.get(V4)!).volcano).toEqual({ '3': { time: 62, layout: 1 } });
    saveBest('lagoon', 40);
    expect(loadBest('lagoon')).toBeNull();
    expect(JSON.parse(store.get(V4)!)).not.toHaveProperty('lagoon');
  });

  it('migrates v1 into meadow on first load and keeps v1', () => {
    store.set(V1, '37.25');
    expect(loadBest('canyon')).toBeNull();
    expect(JSON.parse(store.get(V2)!)).toEqual({ meadow: 37.25 });
    expect(store.get(V1)).toBe('37.25');
    expect(loadBest('meadow')).toBe(37.25);
    expect(JSON.parse(store.get(V3)!)).toEqual({ meadow: { time: 37.25, layout: 1 } });
  });

  it('migrates v2 records into v3 with layout 1', () => {
    store.set(V2, JSON.stringify({ meadow: 30, canyon: 55 }));
    expect(loadBest('canyon')).toBe(55);
    expect(JSON.parse(store.get(V3)!)).toEqual({ meadow: { time: 30, layout: 1 }, canyon: { time: 55, layout: 1 } });
    expect(store.get(V2)).toBe(JSON.stringify({ meadow: 30, canyon: 55 }));
  });

  it('returns only records that match the course layoutVersion', () => {
    store.set(V2, JSON.stringify({ canyon: 55 }));
    expect(loadBest('canyon', 1)).toBe(55);
    expect(loadBest('canyon', 2)).toBeNull();
    saveBest('canyon', 60, 2);
    expect(loadBest('canyon', 2)).toBe(60);
    expect(loadBest('canyon', 1)).toBeNull();
  });

  it('chains v1 -> v2 -> v3', () => {
    store.set(V1, '37.25');
    expect(loadBest('meadow', 1)).toBe(37.25);
    expect(JSON.parse(store.get(V2)!)).toEqual({ meadow: 37.25 });
    expect(JSON.parse(store.get(V3)!)).toEqual({ meadow: { time: 37.25, layout: 1 } });
    expect(loadBest('meadow', 2)).toBeNull();
  });

  it('prefers v2 over v1', () => {
    store.set(V1, '99');
    store.set(V2, JSON.stringify({ meadow: 30 }));
    expect(loadBest('meadow')).toBe(30);
  });

  it('ignores corrupt JSON, bad values and prototype keys', () => {
    store.set(V2, '{not json');
    expect(loadBest('meadow')).toBeNull();
    store.set(V2, JSON.stringify({ meadow: 0, canyon: -1, snowpeak: 'x', neon: null, d: 12, toString: 13 }));
    expect(loadBest('meadow')).toBeNull();
    expect(loadBest('canyon')).toBeNull();
    expect(loadBest('snowpeak')).toBeNull();
    expect(loadBest('neon')).toBeNull();
    expect(loadBest('d')).toBeNull();
    expect(loadBest('toString')).toBeNull();
    store.set(V2, '[1,2]');
    expect(loadBest('0')).toBeNull();
  });

  it('ignores invalid v1 values', () => {
    for (const v of ['abc', '0', '-3', 'Infinity']) {
      store.clear();
      store.set(V1, v);
      expect(loadBest('meadow')).toBeNull();
      expect(store.has(V2)).toBe(false);
    }
  });

  it('refuses to save invalid times and recovers from corrupt v2', () => {
    saveBest('meadow', 0);
    saveBest('meadow', NaN);
    saveBest('meadow', Infinity);
    expect(store.has(V4)).toBe(false);
    store.set(V4, '{bad');
    saveBest('meadow', 20);
    expect(loadBest('meadow')).toBe(20);
  });

  it('ignores unknown track ids on save and drops them from stored data', () => {
    store.set(V4, JSON.stringify({ meadow: { '3': { time: 40, layout: 1 } }, ghost: { '3': { time: 5, layout: 1 } } }));
    saveBest('ghost', 9);
    saveBest('canyon', 50);
    expect(JSON.parse(store.get(V4)!)).toEqual({ meadow: { '3': { time: 40, layout: 1 } }, canyon: { '3': { time: 50, layout: 1 } } });
  });

  it('migrates v1 even when another course is saved before the first load', () => {
    store.set(V1, '37.25');
    saveBest('canyon', 50);
    expect(loadBest('meadow')).toBe(37.25);
    expect(loadBest('canyon')).toBe(50);
    expect(store.get(V1)).toBe('37.25');
  });

  it('swallows a setItem failure after a successful read', () => {
    store.set(V2, JSON.stringify({ meadow: 40 }));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: () => { throw new Error('quota'); },
    });
    expect(() => saveBest('meadow', 30)).not.toThrow();
    expect(loadBest('meadow')).toBe(40);
  });

  it('never throws when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    });
    expect(loadBest('meadow')).toBeNull();
    expect(() => saveBest('meadow', 10)).not.toThrow();
  });

  it('requires a track ID: the no-arg API is gone and a bare time is not saved', () => {
    // @ts-expect-error saveBest(time) was removed; a number is not a track ID.
    saveBest(33);
    // @ts-expect-error loadBest() was removed.
    expect(loadBest()).toBeNull();
    expect(loadBest('meadow')).toBeNull();
    expect(store.has(V2)).toBe(false);
  });

  it('migrates v3 into laps 3 keeping layout, and keeps v3', () => {
    const v3 = JSON.stringify({ meadow: { time: 30, layout: 2 }, canyon: { time: 55, layout: 1 } });
    store.set(V3, v3);
    expect(loadBest('meadow', 2)).toBe(30);
    expect(loadBest('meadow', 2, 3)).toBe(30);
    expect(loadBest('meadow', 1)).toBeNull();
    expect(loadBest('meadow', 2, 1)).toBeNull();
    expect(JSON.parse(store.get(V4)!)).toEqual({ meadow: { '3': { time: 30, layout: 2 } }, canyon: { '3': { time: 55, layout: 1 } } });
    expect(store.get(V3)).toBe(v3);
  });

  it('does not read v3 once v4 exists', () => {
    store.set(V3, JSON.stringify({ meadow: { time: 30, layout: 1 } }));
    store.set(V4, JSON.stringify({ canyon: { '2': { time: 55, layout: 1 } } }));
    expect(loadBest('meadow')).toBeNull();
    expect(loadBest('canyon', 1, 2)).toBe(55);
  });

  it('keeps laps 1, 2 and 3 independent', () => {
    saveBest('meadow', 12, 1, 1);
    saveBest('meadow', 25, 1, 2);
    saveBest('meadow', 40, 1);
    expect(loadBest('meadow', 1, 1)).toBe(12);
    expect(loadBest('meadow', 1, 2)).toBe(25);
    expect(loadBest('meadow', 1, 3)).toBe(40);
    expect(loadBest('meadow')).toBe(40);
    saveBest('meadow', 11, 1, 1);
    expect(loadBest('meadow', 1, 3)).toBe(40);
  });

  it('returns null for the same laps on a different layout', () => {
    saveBest('canyon', 20, 2, 2);
    expect(loadBest('canyon', 2, 2)).toBe(20);
    expect(loadBest('canyon', 1, 2)).toBeNull();
  });

  it('refuses laps 0 / 4 / non-integers on save and load', () => {
    for (const laps of [0, 4, -1, 1.5, NaN]) {
      saveBest('meadow', 10, 1, laps);
      expect(loadBest('meadow', 1, laps)).toBeNull();
    }
    expect(store.has(V4)).toBe(false);
  });

  it('discards a corrupt v4 (laps key 5, string time)', () => {
    store.set(V4, JSON.stringify({
      meadow: { '5': { time: 10, layout: 1 }, '0': { time: 10, layout: 1 }, '1.5': { time: 10, layout: 1 }, '2': { time: 'x', layout: 1 }, '3': { time: 9, layout: 1 } },
      canyon: [1, 2],
    }));
    expect(loadBest('meadow', 1, 2)).toBeNull();
    expect(loadBest('meadow', 1, 3)).toBe(9);
    expect(loadBest('canyon')).toBeNull();
    saveBest('neon', 33, 1, 1);
    expect(JSON.parse(store.get(V4)!)).toEqual({ meadow: { '3': { time: 9, layout: 1 } }, neon: { '1': { time: 33, layout: 1 } } });
  });

  it('saves and loads all twenty-four registered courses without dropping any IDs', () => {
    expect(TRACK_IDS).toHaveLength(24);
    TRACK_IDS.forEach((id, index) => saveBest(id, 40 + index));
    TRACK_IDS.forEach((id, index) => expect(loadBest(id)).toBe(40 + index));
    expect(Object.keys(JSON.parse(store.get(V4)!))).toEqual(TRACK_IDS);
  });
});

describe('storage steer sensitivity', () => {
  it('defaults to 3, round-trips, and rejects invalid values', () => {
    expect(loadSensitivity()).toBe(3);
    saveSensitivity(5);
    expect(loadSensitivity()).toBe(5);
    for (const bad of ['0', '6', '2.5', 'abc']) {
      store.set('pocket-circuit.steer-sensitivity.v1', bad);
      expect(loadSensitivity()).toBe(3);
    }
  });

  it('survives throwing storage', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    expect(loadSensitivity()).toBe(3);
    expect(() => saveSensitivity(2)).not.toThrow();
  });
});

describe('storage CPU level', () => {
  it('defaults to normal and round-trips every level', () => {
    expect(loadCpuLevel()).toBe('normal');
    for (const level of CPU_LEVELS) {
      saveCpuLevel(level);
      expect(store.get('pocket-circuit.cpu-level.v1')).toBe(level);
      expect(loadCpuLevel()).toBe(level);
    }
  });

  it('treats invalid values as normal', () => {
    for (const bad of ['', 'Easy', 'expert', '1', 'null', '"hard"']) {
      store.set('pocket-circuit.cpu-level.v1', bad);
      expect(loadCpuLevel()).toBe('normal');
    }
  });

  it('survives throwing storage', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    expect(loadCpuLevel()).toBe('normal');
    expect(() => saveCpuLevel('hard')).not.toThrow();
  });
});

describe('storage auto-accelerate', () => {
  it('defaults to null, round-trips booleans, and rejects invalid values', () => {
    expect(loadAutoAccelerate()).toBeNull();
    saveAutoAccelerate(true);
    expect(loadAutoAccelerate()).toBe(true);
    saveAutoAccelerate(false);
    expect(loadAutoAccelerate()).toBe(false);
    for (const bad of ['', '1', 'yes', 'null']) {
      store.set('pocket-circuit.auto-accelerate.v1', bad);
      expect(loadAutoAccelerate()).toBeNull();
    }
  });

  it('survives throwing storage', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
    expect(loadAutoAccelerate()).toBeNull();
    expect(() => saveAutoAccelerate(true)).not.toThrow();
  });
});

describe('storage GP cup trophies', () => {
  const KEY = 'pocket-circuit.gp-trophy.v1';

  it('starts empty and round-trips a trophy', () => {
    expect(loadCupTrophies()).toEqual({});
    saveCupTrophy('sunrise', 'normal', 2);
    expect(loadCupTrophies()).toEqual({ sunrise: { normal: 2 } });
    expect(JSON.parse(store.get(KEY)!)).toEqual({ sunrise: { normal: 2 } });
  });

  it('only keeps a better (smaller) rank', () => {
    saveCupTrophy('sunrise', 'normal', 2);
    saveCupTrophy('sunrise', 'normal', 3);
    expect(loadCupTrophies().sunrise?.normal).toBe(2);
    saveCupTrophy('sunrise', 'normal', 1);
    expect(loadCupTrophies().sunrise?.normal).toBe(1);
    saveCupTrophy('sunrise', 'normal', 2);
    expect(loadCupTrophies().sunrise?.normal).toBe(1);
  });

  it('tracks cups and cpu levels independently', () => {
    saveCupTrophy('sunrise', 'easy', 3);
    saveCupTrophy('sunrise', 'hard', 1);
    saveCupTrophy('extreme', 'normal', 2);
    saveCupTrophy('apex', 'hard', 1);
    expect(loadCupTrophies()).toEqual({ sunrise: { easy: 3, hard: 1 }, extreme: { normal: 2 }, apex: { hard: 1 } });
  });

  it('rejects ranks other than 1, 2 and 3', () => {
    for (const rank of [0, 4, 8, -1, 1.5, Number.NaN, Infinity, '1' as unknown as number, null as unknown as number]) {
      saveCupTrophy('sunrise', 'normal', rank);
    }
    expect(loadCupTrophies()).toEqual({});
    expect(store.has(KEY)).toBe(false);
  });

  it('does not overwrite existing trophies when getItem throws transiently', () => {
    saveCupTrophy('sunrise', 'normal', 2);
    const setItem = vi.fn((k: string, v: string) => { store.set(k, v); });
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('transient'); },
      setItem,
      removeItem: (k: string) => { store.delete(k); },
    });
    expect(() => saveCupTrophy('horizon', 'easy', 1)).not.toThrow();
    expect(setItem).not.toHaveBeenCalled();
    expect(JSON.parse(store.get(KEY)!)).toEqual({ sunrise: { normal: 2 } });
  });

  it('rejects unknown cups and cpu levels', () => {
    saveCupTrophy('nope', 'normal', 1);
    saveCupTrophy('sunrise', 'insane' as never, 1);
    saveCupTrophy('__proto__', 'normal', 1);
    expect(loadCupTrophies()).toEqual({});
  });

  it('treats corrupt JSON and wrong shapes as empty and drops invalid entries', () => {
    for (const raw of ['{', 'null', '[]', '3', '"x"']) {
      store.set(KEY, raw);
      expect(loadCupTrophies()).toEqual({});
    }
    store.set(KEY, JSON.stringify({
      sunrise: { normal: 1, easy: 4, hard: 'gold' }, bogus: { normal: 1 }, horizon: [1, 2], zenith: { insane: 1, hard: 2 },
    }));
    expect(loadCupTrophies()).toEqual({ sunrise: { normal: 1 }, zenith: { hard: 2 } });
    saveCupTrophy('sunrise', 'hard', 3);
    expect(loadCupTrophies().sunrise).toEqual({ normal: 1, hard: 3 });
  });

  it('survives localStorage throwing on read and write', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    });
    expect(loadCupTrophies()).toEqual({});
    expect(() => saveCupTrophy('sunrise', 'normal', 1)).not.toThrow();
  });

  it('survives a missing localStorage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadCupTrophies()).toEqual({});
    expect(() => saveCupTrophy('sunrise', 'normal', 1)).not.toThrow();
    expect(loadKartClass()).toBe('balanced');
  });
});

describe('storage kart class', () => {
  it('defaults to balanced and round-trips every class', () => {
    expect(loadKartClass()).toBe('balanced');
    for (const value of ['speed', 'accel', 'handling', 'balanced'] as const) {
      saveKartClass(value);
      expect(loadKartClass()).toBe(value);
    }
  });

  it('falls back to balanced for corrupt values and ignores invalid saves', () => {
    for (const value of ['', 'SPEED', 'turbo', 'null', '{}']) {
      store.set('pocket-circuit.kart-class.v1', value);
      expect(loadKartClass()).toBe('balanced');
    }
    saveKartClass('speed');
    saveKartClass('turbo' as never);
    expect(loadKartClass()).toBe('speed');
  });

  it('survives localStorage throwing', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    });
    expect(loadKartClass()).toBe('balanced');
    expect(() => saveKartClass('accel')).not.toThrow();
  });
});

it('persists solo settings and ignores corrupt values', () => {
  store.set('pocket-circuit.speed-class.v1', '300cc');
  store.set('pocket-circuit.mirrored.v1', '1');
  expect(loadSpeedClass()).toBe('150cc');
  expect(loadMirrored()).toBe(false);
  saveSpeedClass('200cc');
  saveMirrored(true);
  expect(loadSpeedClass()).toBe('200cc');
  expect(loadMirrored()).toBe(true);
});

it('isolates solo records by variant, layout and lap count without migrating legacy data', () => {
  store.set(V1, '60');
  const variants = [{ mirrored: true }, { speedClass: '200cc' }, { speedClass: '200cc', mirrored: true }] as const;
  variants.forEach((variant, i) => saveBest('meadow', 40 + i, 2, 1, variant));
  expect([...store.keys()]).toEqual([V1, 'pocket-circuit.best-variant.v1']);
  variants.forEach((variant, i) => {
    expect(loadBest('meadow', 2, 1, variant)).toBe(40 + i);
    expect(loadBest('meadow', 1, 1, variant)).toBeNull();
    expect(loadBest('meadow', 2, 2, variant)).toBeNull();
  });
  expect(loadBest('meadow', 1, 3, { speedClass: '150cc', mirrored: false })).toBe(60);
});

describe('graphics quality preference', () => {
  const key = 'pocket-circuit.quality.v1';

  it('defaults to auto and round-trips all presets under its own key', () => {
    expect(loadGraphicsQuality()).toBe('auto');
    for (const value of ['low', 'high', 'auto'] as const) {
      saveGraphicsQuality(value);
      expect(store.get(key)).toBe(value);
      expect(loadGraphicsQuality()).toBe(value);
    }
    expect([...store.keys()]).toEqual([key]);
  });

  it('falls back to auto for corrupt or unavailable storage', () => {
    store.set(key, 'medium');
    expect(loadGraphicsQuality()).toBe('auto');
    vi.stubGlobal('localStorage', undefined);
    expect(loadGraphicsQuality()).toBe('auto');
    expect(() => saveGraphicsQuality('low')).not.toThrow();
  });
});
