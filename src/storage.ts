import { isGraphicsQualityPreset, type GraphicsQualityPreset } from './render/adaptiveQuality';
import { sanitizeKartCustom, type KartCustomization } from './render/kartCustom';
import { isSpeedClass, variantSuffix, type RaceVariant, type SpeedClass } from './sim/speedClass';

const QUALITY_KEY = 'pocket-circuit.quality.v1';

export function loadGraphicsQuality(): GraphicsQualityPreset {
  try {
    const value = localStorage.getItem(QUALITY_KEY);
    if (isGraphicsQualityPreset(value)) return value;
  } catch { /* Storage unavailable. */ }
  return 'auto';
}

export function saveGraphicsQuality(value: GraphicsQualityPreset): void {
  try {
    if (isGraphicsQualityPreset(value)) localStorage.setItem(QUALITY_KEY, value);
  } catch { /* Storage unavailable. */ }
}

const SPEED_KEY = 'pocket-circuit.speed-class.v1';
const MIRROR_KEY = 'pocket-circuit.mirrored.v1';
const VARIANT_KEY = 'pocket-circuit.best-variant.v1';

export function loadSpeedClass(): SpeedClass {
  try {
    const value = localStorage.getItem(SPEED_KEY);
    if (isSpeedClass(value)) return value;
  } catch { /* Storage unavailable. */ }
  return '150cc';
}

export function saveSpeedClass(value: SpeedClass): void {
  try { if (isSpeedClass(value)) localStorage.setItem(SPEED_KEY, value); } catch { /* Storage unavailable. */ }
}

export function loadMirrored(): boolean {
  try { return localStorage.getItem(MIRROR_KEY) === 'true'; } catch { return false; }
}

export function saveMirrored(value: boolean): void {
  try { localStorage.setItem(MIRROR_KEY, String(value)); } catch { /* Storage unavailable. */ }
}

const BEST_KEY = 'pocket-circuit.best.v1';
const BEST_KEY_V2 = 'pocket-circuit.best.v2';
const BEST_KEY_V3 = 'pocket-circuit.best.v3';
const BEST_KEY_V4 = 'pocket-circuit.best.v4';
export const BGM_VOLUME_KEY = 'pocket-circuit.bgm-volume.v1';
export const SFX_VOLUME_KEY = 'pocket-circuit.sfx-volume.v1';
export const VOLUME_MIN = 0;
export const VOLUME_MAX = 100;
export const VOLUME_DEFAULT = 100;
const MUTE_KEY = 'pocket-circuit.muted.v1';
const SENSITIVITY_KEY = 'pocket-circuit.steer-sensitivity.v1';
const ASSIST_KEY = 'pocket-circuit.steer-assist.v1';
const AUTO_ACCEL_KEY = 'pocket-circuit.auto-accelerate.v1';
const CPU_LEVEL_KEY = 'pocket-circuit.cpu-level.v1';
export const CUP_TROPHY_KEY = 'pocket-circuit.gp-trophy.v1';
export const KART_CLASS_KEY = 'pocket-circuit.kart-class.v1';

export const SENSITIVITY_MIN = 1;
export const SENSITIVITY_MAX = 5;
export const SENSITIVITY_DEFAULT = 3;

const LEGACY_TRACK_ID = 'meadow';
// Mirrors the sim course registry; kept local so storage stays independent of sim/.
const KNOWN_TRACK_IDS: ReadonlySet<string> = new Set([
  'meadow', 'canyon', 'snowpeak', 'neon', 'harbor', 'forest', 'volcano', 'skyline',
  'dunes', 'garden', 'speedway', 'bayou', 'cavern', 'temple', 'serpentine', 'lunar',
  'summit', 'chasm', 'velodrome', 'spire', 'aqueduct', 'aurora', 'foundry', 'coral',
]);

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

type BestRecord = { time: number; layout: number };

function validLayout(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

type BestsV4 = Record<string, Record<string, BestRecord>>;

// Same shape as validLayout; kept local so storage does not import sim/laps.
function validLaps(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 3;
}

function readV2(): Record<string, number> | null {
  const raw = localStorage.getItem(BEST_KEY_V2);
  if (raw === null) return null;
  const out: Record<string, number> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (KNOWN_TRACK_IDS.has(key) && validTime(value)) out[key] = value;
      }
    }
  } catch { /* Corrupt JSON is treated as empty. */ }
  return out;
}

function readV3(): Record<string, BestRecord> | null {
  const raw = localStorage.getItem(BEST_KEY_V3);
  if (raw === null) return null;
  const out: Record<string, BestRecord> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (!KNOWN_TRACK_IDS.has(key) || !value || typeof value !== 'object') continue;
        const { time, layout } = value as { time?: unknown; layout?: unknown };
        if (validTime(time) && validLayout(layout)) out[key] = { time, layout };
      }
    }
  } catch { /* Corrupt JSON is treated as empty. */ }
  return out;
}

function readLegacyV1(): number | null {
  const raw = localStorage.getItem(BEST_KEY);
  if (raw === null) return null;
  const value = Number(raw);
  return validTime(value) ? value : null;
}

/** Reads v2, migrating the single v1 best into it as MEADOW the first time v2 is missing. */
function readBestsV2(): Record<string, number> {
  const bests = readV2();
  if (bests !== null) return bests;
  const legacy = readLegacyV1();
  if (legacy === null) return {};
  const migrated = { [LEGACY_TRACK_ID]: legacy };
  localStorage.setItem(BEST_KEY_V2, JSON.stringify(migrated));
  return migrated;
}

/** Reads v3, importing v2 (itself migrated from v1) as layout 1 the first time v3 is missing. */
function readBestsV3(): Record<string, BestRecord> {
  const bests = readV3();
  if (bests !== null) return bests;
  const migrated: Record<string, BestRecord> = {};
  for (const [id, time] of Object.entries(readBestsV2())) migrated[id] = { time, layout: 1 };
  if (Object.keys(migrated).length > 0) {
    try { localStorage.setItem(BEST_KEY_V3, JSON.stringify(migrated)); } catch { /* Reads still work from the migrated copy. */ }
  }
  return migrated;
}

function readV4(storageKey = BEST_KEY_V4): BestsV4 | null {
  const raw = localStorage.getItem(storageKey);
  if (raw === null) return null;
  const out: BestsV4 = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [key, byLaps] of Object.entries(parsed)) {
        const validKey = storageKey === BEST_KEY_V4 ? KNOWN_TRACK_IDS.has(key)
          : KNOWN_TRACK_IDS.has(key.split(':')[0]!) && /^[a-z]+:(150cc:true|200cc:(true|false))$/.test(key);
        if (!validKey || !byLaps || typeof byLaps !== 'object' || Array.isArray(byLaps)) continue;
        for (const [laps, value] of Object.entries(byLaps)) {
          if (!validLaps(Number(laps)) || String(Number(laps)) !== laps || !value || typeof value !== 'object') continue;
          const { time, layout } = value as { time?: unknown; layout?: unknown };
          if (validTime(time) && validLayout(layout)) (out[key] ??= {})[laps] = { time, layout };
        }
      }
    }
  } catch { /* Corrupt JSON is treated as empty. */ }
  return out;
}

/** Reads v4, importing v3 as laps 3 only the first time v4 is missing. */
function readBests(): BestsV4 {
  const bests = readV4();
  if (bests !== null) return bests;
  const migrated: BestsV4 = {};
  for (const [id, record] of Object.entries(readBestsV3())) migrated[id] = { '3': record };
  if (Object.keys(migrated).length > 0) {
    try { localStorage.setItem(BEST_KEY_V4, JSON.stringify(migrated)); } catch { /* Reads still work from the migrated copy. */ }
  }
  return migrated;
}

/** Only a record taken on the same course layout and lap count counts; `layout` is TrackDef.layoutVersion (1 when omitted). */
export function loadBest(trackId: string, layout = 1, laps = 3, variant?: RaceVariant): number | null {
  try {
    if (!KNOWN_TRACK_IDS.has(trackId) || !validLaps(laps)) return null;
    const suffix = variantSuffix(variant);
    const bests = suffix ? readV4(VARIANT_KEY) ?? {} : readBests();
    trackId += suffix;
    if (!Object.prototype.hasOwnProperty.call(bests, trackId)) return null;
    const byLaps = bests[trackId];
    if (!Object.prototype.hasOwnProperty.call(byLaps, String(laps))) return null;
    const record = byLaps[String(laps)];
    return record.layout === layout ? record.time : null;
  } catch { return null; }
}

export function saveBest(trackId: string, time: number, layout = 1, laps = 3, variant?: RaceVariant): void {
  if (!KNOWN_TRACK_IDS.has(trackId) || !validTime(time) || !validLayout(layout) || !validLaps(laps)) return;
  try {
    const suffix = variantSuffix(variant);
    const bests = suffix ? readV4(VARIANT_KEY) ?? {} : readBests();
    trackId += suffix;
    (bests[trackId] ??= {})[String(laps)] = { time, layout };
    localStorage.setItem(suffix ? VARIANT_KEY : BEST_KEY_V4, JSON.stringify(bests));
  } catch { /* Private browsing can deny storage. */ }
}

export function loadMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === 'true'; } catch { return false; }
}

export function saveMuted(muted: boolean): void {
  try { localStorage.setItem(MUTE_KEY, String(muted)); } catch { /* Audio remains usable without persistence. */ }
}

export function isVolumePercent(percent: number): boolean {
  return Number.isInteger(percent) && percent >= VOLUME_MIN && percent <= VOLUME_MAX;
}

function loadVolume(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    if (typeof raw === 'string' && /^(?:0|[1-9][0-9]?|100)$/.test(raw)) return Number(raw);
  } catch { /* Storage unavailable. */ }
  return VOLUME_DEFAULT;
}

function saveVolume(key: string, percent: number): void {
  if (!isVolumePercent(percent)) return;
  try { localStorage.setItem(key, String(percent)); } catch { /* Audio remains usable without persistence. */ }
}

export function loadBgmVolume(): number { return loadVolume(BGM_VOLUME_KEY); }
export function loadSfxVolume(): number { return loadVolume(SFX_VOLUME_KEY); }
export function saveBgmVolume(percent: number): void { saveVolume(BGM_VOLUME_KEY, percent); }
export function saveSfxVolume(percent: number): void { saveVolume(SFX_VOLUME_KEY, percent); }

export function loadSensitivity(): number {
  try {
    const raw = localStorage.getItem(SENSITIVITY_KEY);
    const value = raw === null ? NaN : Number(raw);
    return Number.isInteger(value) && value >= SENSITIVITY_MIN && value <= SENSITIVITY_MAX ? value : SENSITIVITY_DEFAULT;
  } catch { return SENSITIVITY_DEFAULT; }
}

export function saveSensitivity(level: number): void {
  try { localStorage.setItem(SENSITIVITY_KEY, String(level)); } catch { /* Steering still works without persistence. */ }
}

/** null leaves the initial preference to the active input device. */
export function loadSteerAssist(): boolean | null {
  try {
    const value = localStorage.getItem(ASSIST_KEY);
    return value === 'true' ? true : value === 'false' ? false : null;
  } catch { return null; }
}

export function saveSteerAssist(enabled: boolean): void {
  try { localStorage.setItem(ASSIST_KEY, String(enabled)); } catch { /* The setting still works for this session. */ }
}

/** null leaves the initial preference to the active input device. */
export function loadAutoAccelerate(): boolean | null {
  try {
    const value = localStorage.getItem(AUTO_ACCEL_KEY);
    return value === 'true' ? true : value === 'false' ? false : null;
  } catch { return null; }
}

export function saveAutoAccelerate(enabled: boolean): void {
  try { localStorage.setItem(AUTO_ACCEL_KEY, String(enabled)); } catch { /* The setting still works for this session. */ }
}

// Mirrors sim CpuLevel; kept local so storage stays independent of sim/.
type CpuLevel = 'easy' | 'normal' | 'hard';
const CPU_LEVEL_VALUES: readonly string[] = ['easy', 'normal', 'hard'];

export function loadCpuLevel(): CpuLevel {
  try {
    const value = localStorage.getItem(CPU_LEVEL_KEY);
    return value !== null && CPU_LEVEL_VALUES.includes(value) ? value as CpuLevel : 'normal';
  } catch { return 'normal'; }
}

export function saveCpuLevel(level: CpuLevel): void {
  try { localStorage.setItem(CPU_LEVEL_KEY, level); } catch { /* The level still applies for this session. */ }
}

export type TrophyRank = 1 | 2 | 3;
export type CupTrophies = Record<string, Partial<Record<CpuLevel, TrophyRank>>>;

// Mirror grandPrix CUPS; kept local so storage stays independent of sim/ and gp/.
const KNOWN_CUP_IDS: ReadonlySet<string> = new Set(['sunrise', 'horizon', 'zenith', 'eclipse', 'extreme', 'apex']);

function validTrophyRank(value: unknown): value is TrophyRank {
  return value === 1 || value === 2 || value === 3;
}

function parseCupTrophies(raw: string | null): CupTrophies {
  const out: CupTrophies = {};
  if (raw === null) return out;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [cupId, byLevel] of Object.entries(parsed)) {
      if (!KNOWN_CUP_IDS.has(cupId) || !byLevel || typeof byLevel !== 'object' || Array.isArray(byLevel)) continue;
      for (const [level, rank] of Object.entries(byLevel)) {
        if (CPU_LEVEL_VALUES.includes(level) && validTrophyRank(rank)) {
          (out[cupId] ??= {})[level as CpuLevel] = rank;
        }
      }
    }
  } catch { /* Corrupt JSON is treated as no trophies. */ }
  return out;
}

/** Best GP placing (1-3) per cup and CPU level; corrupt data and storage errors yield an empty / partial record. */
export function loadCupTrophies(): CupTrophies {
  try { return parseCupTrophies(localStorage.getItem(CUP_TROPHY_KEY)); }
  catch { return {}; }
}

/** Records a 1st-3rd GP placing; a worse or equal placing never overwrites a better one. */
export function saveCupTrophy(cupId: string, cpuLevel: CpuLevel, rank: number): void {
  if (!KNOWN_CUP_IDS.has(cupId) || !CPU_LEVEL_VALUES.includes(cpuLevel) || !validTrophyRank(rank)) return;
  try {
    // Read directly (not via loadCupTrophies, which swallows errors): a transient getItem failure must abort
    // instead of overwriting existing trophies with an empty record.
    const trophies = parseCupTrophies(localStorage.getItem(CUP_TROPHY_KEY));
    const current = trophies[cupId]?.[cpuLevel];
    if (current !== undefined && current <= rank) return;
    (trophies[cupId] ??= {})[cpuLevel] = rank;
    localStorage.setItem(CUP_TROPHY_KEY, JSON.stringify(trophies));
  } catch { /* Private browsing can deny storage; the trophy is simply not kept. */ }
}

// Mirrors sim KartClass; kept local so storage stays independent of sim/.
export type StoredKartClass = 'balanced' | 'speed' | 'accel' | 'handling';
const KART_CLASS_VALUES: readonly string[] = ['balanced', 'speed', 'accel', 'handling'];

export function loadKartClass(): StoredKartClass {
  try {
    const value = localStorage.getItem(KART_CLASS_KEY);
    return value !== null && KART_CLASS_VALUES.includes(value) ? value as StoredKartClass : 'balanced';
  } catch { return 'balanced'; }
}

export function saveKartClass(kartClass: StoredKartClass): void {
  if (!KART_CLASS_VALUES.includes(kartClass)) return;
  try { localStorage.setItem(KART_CLASS_KEY, kartClass); } catch { /* The class still applies for this session. */ }
}

const KART_CUSTOM_KEY = 'pocket-circuit.kart-custom.v1';

export function loadKartCustom(): KartCustomization {
  try { return sanitizeKartCustom(JSON.parse(localStorage.getItem(KART_CUSTOM_KEY) ?? 'null')); }
  catch { return sanitizeKartCustom(null); }
}

export function saveKartCustom(custom: KartCustomization): void {
  try { localStorage.setItem(KART_CUSTOM_KEY, JSON.stringify(sanitizeKartCustom(custom))); }
  catch { /* Storage unavailable. */ }
}
