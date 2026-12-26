import './style.css';
import { createKnockoutRace, stepKnockoutRace } from './knockoutRace';
import type { KnockoutState } from './sim/knockout';
import { AudioEngine } from './audio/AudioEngine';
import { Controls } from './input/Controls';
import { ReplayPlayer, ReplayRecorder, type ReplayData } from './replay/replay';
import { ReplayUI } from './ui/ReplayUI';
import { buildGhostShareUrl, decodeGhostShareCode, MAX_SHARE_LENGTH, preferGhostCode } from './ghost/share';
import type { GhostRecord } from './ghost/record';
import { getDailyChallenge, loadDailyCompletion, saveDailyCompletion, todayDateKey, type DailyChallenge } from './gp/dailyChallenge';
import { GhostPlayer } from './ghost/player';
import { computeTaDeltaSec, totalDistance } from './ui/taDelta';
import { CHECKPOINT_INTERVAL, GhostRecorder } from './ghost/record';
import { loadBestLap, loadGhost, saveBestLap, saveGhost } from './ghost/storage';
import { GuestSession } from './net/guestSession';
import { HostSession, RendererRebuild } from './net/hostSession';
import { generateRoomCode } from './net/roomCode';
import type { Transport } from './net/transport';
import type { ImpairingTransport, ImpairmentProfile } from './net/impairedLink';
import { AdaptiveQualityGovernor } from './render/adaptiveQuality';
import { GameRenderer } from './render/GameRenderer';
import { itemScreenFlash } from './render/itemBurst';
import { kartRotationZ } from './render/kartRoll';
import { captureRenderSnapshot } from './render/snapshot';
import type { RenderSnapshot } from './render/snapshot';
import { createGrandPrix, CUPS, finalRank, isComplete, nextTrack, recordRace, standings } from './gp/grandPrix';
import { evaluateTaMedal } from './gp/medals';
import type { TaMedal } from './gp/medals';
import type { GrandPrix } from './gp/grandPrix';
import { createRace, FIXED_DT, getAIInput, getTrack, projectToTrack, rollAt, sampleTrack, slopeAt, stepRace, surfaceHeightAt, TRACK_IDS } from './sim';
import { widthAt } from './sim/corridor';
import { DEFAULT_LAPS, isLapCount } from './sim/laps';
import { isCpuLevel, isKartClass, isSpeedClass, variantSuffix, type RaceVariant } from './sim';
import type { CpuLevel, InputFrame, InputSource, KartClass, RacerSpec, RaceEvent, RaceOptions, RaceState, TrackId } from './sim';
import { GameUI, formatPreciseTime } from './ui/GameUI';
import type { PlayMode } from './ui/GameUI';
import { GrandPrixUI } from './ui/GrandPrixUI';
import { LobbyUI } from './ui/LobbyUI';
import { DEFAULT_KART_CUSTOM } from './render/kartCustom';
import { GarageUI } from './ui/GarageUI';
import { isVolumePercent, loadBgmVolume, loadSfxVolume, saveBgmVolume, saveSfxVolume, loadGraphicsQuality, saveGraphicsQuality, loadKartCustom, saveKartCustom, loadSpeedClass, loadMirrored, saveSpeedClass, saveMirrored, loadAutoAccelerate, loadBest, loadCpuLevel, loadCupTrophies, loadKartClass, loadMuted, loadSensitivity, loadSteerAssist, saveAutoAccelerate, saveBest, saveCpuLevel, saveCupTrophy, saveKartClass, saveMuted, saveSensitivity, saveSteerAssist } from './storage';

const root = document.querySelector<HTMLDivElement>('#app')!;
const ui = new GameUI(root, 0);
const graphicsQuality = loadGraphicsQuality();
const quality = new AdaptiveQualityGovernor(graphicsQuality);
ui.setGraphicsQuality(graphicsQuality);
const perf = new URLSearchParams(window.location.search).get('perf') === '1' ? createPerfReadout() : null;

function createPerfReadout() {
  const element = document.createElement('div');
  element.id = 'perf-readout';
  element.style.cssText = 'position:fixed;top:max(8px,env(safe-area-inset-top));right:max(8px,env(safe-area-inset-right));z-index:100;pointer-events:none;padding:4px 7px;border-radius:4px;background:#102529e6;color:#fff;font:11px/1.4 monospace;white-space:nowrap';
  document.body.append(element);
  let previousTime: number | null = null;
  let total = 0, count = 0, maximum = 0, lastPaint = 0;
  const reset = () => {
    previousTime = null;
    total = count = maximum = lastPaint = 0;
    element.textContent = '平均 — ms · 最大 — ms';
  };
  const onVisibility = () => { previousTime = null; };
  document.addEventListener('visibilitychange', onVisibility);
  reset();
  return {
    reset,
    sample(now: number) {
      if (document.hidden) { previousTime = null; return; }
      if (previousTime !== null) {
        // Use real frame intervals: the simulation's 100 ms clamp hides stalls.
        const milliseconds = Math.max(0, now - previousTime);
        total += milliseconds;
        count++;
        maximum = Math.max(maximum, milliseconds);
        if (now - lastPaint >= 500) {
          element.textContent = `平均 ${(total / count).toFixed(1)} ms · 最大 ${maximum.toFixed(1)} ms`;
          lastPaint = now;
        }
      }
      previousTime = now;
    },
    dispose() {
      document.removeEventListener('visibilitychange', onVisibility);
      element.remove();
    },
  };
}

const controls = new Controls(root);
root.classList.toggle('touch-device', controls.isTouch);
let audio = new AudioEngine(0);
// GameUI tracks only the local kart, so other racers' roulettes stay silent online.
ui.onRoulette = (kind) => audio.playRoulette(kind);
ui.onOvertake = (tookLead) => audio.playOvertake(tookLead);
/** Title selection; solo races and new rooms start on this course. */
let course: TrackId = 'meadow';
let soloLaps = DEFAULT_LAPS;
const PLAY_MODES: readonly PlayMode[] = ['race', 'gp', 'timeattack', 'knockout'];
let knockout: KnockoutState | null = null;
/** Title play mode; not persisted. */
let playMode: PlayMode = 'race';
let cpuLevel: CpuLevel = loadCpuLevel();
ui.setCpuLevel(cpuLevel);
let cupId: string = CUPS[0].id;
let kartCustom = loadKartCustom();
let kartClass: KartClass = loadKartClass();
ui.setKartClass(kartClass);
const selection = { speedClass: loadSpeedClass(), mirrored: loadMirrored() };
ui.setVariantSelection(selection);

function soloVariant(): RaceVariant {
  // Omit default fields to keep legacy ghosts and share codes unchanged.
  if (daily) return {};
  const { speedClass = '150cc', mirrored = false } = friend ?? selection;
  if (speedClass === '150cc' && !mirrored) return {};
  return { speedClass, mirrored };
}
ui.setCupTrophies(loadCupTrophies(), cpuLevel);
/** The Grand Prix in progress; only in memory, so a reload or return to title discards it. */
let gp: GrandPrix | null = null;
const gpUi = new GrandPrixUI(root, { onNext: gpNext });
let muted = loadMuted();
let bgmVolume = loadBgmVolume();
let sfxVolume = loadSfxVolume();
audio.setMuted(muted);
ui.setMuted(muted);
audio.setBgmVolume(bgmVolume / 100);
audio.setSfxVolume(sfxVolume / 100);
ui.setBgmVolume(bgmVolume);
ui.setSfxVolume(sfxVolume);
let sensitivity = loadSensitivity();
controls.setSteerSensitivity(sensitivity);
ui.setSensitivity(sensitivity);
const savedAssist = loadSteerAssist();
if (savedAssist !== null) controls.setSteerAssist(savedAssist);
ui.setSteerAssist(controls.steerAssist);
const savedAutoAccel = loadAutoAccelerate();
if (savedAutoAccel !== null) controls.setAutoAcceleratePreference(savedAutoAccel);
ui.setAutoAccelerate(controls.autoAccelerate);
let autoRun = false;
let usedAutoRun = false;
ui.setAutoRun(autoRun);
root.addEventListener('input-device-change', () => {
  ui.setSteerAssist(controls.steerAssist);
  ui.setAutoAccelerate(controls.autoAccelerate);
});
root.addEventListener('auto-accelerate-change', () => {
  ui.setAutoAccelerate(controls.autoAccelerate);
  saveAutoAccelerate(controls.autoAccelerate);
});

function setAutoRun(enabled: boolean): void {
  if (mode !== 'solo' || screen !== 'title') return;
  autoRun = enabled;
  ui.setAutoRun(enabled);
}

function seed(): number {
  try { return crypto.getRandomValues(new Uint32Array(1))[0]; }
  catch { return Date.now() >>> 0; }
}

/** Slot 0 (the player) carries the selected kart class; balanced keeps the legacy default roster untouched. */
function playerRacers(selected: KartClass = kartClass): RacerSpec[] | undefined {
  if (selected === 'balanced' && kartCustom.color === DEFAULT_KART_CUSTOM.color) return undefined;
  return [{ name: 'YOU', color: kartCustom.color, human: true, kartClass: selected }];
}

function setKartClass(next: string): void {
  if ((screen !== 'title' && screen !== 'garage') || fatal || !isKartClass(next)) return;
  kartClass = next;
  state.karts[0]!.kartClass = next;
  saveKartClass(next);
  ui.setKartClass(next);
}

/** Title GP cup buttons: trophies earned at the selected CPU level. */
function showCupTrophies(): void {
  ui.setCupTrophies(loadCupTrophies(), cpuLevel);
}

let medalCache: { key: string; medals: Partial<Record<TrackId, TaMedal>> } | null = null;
/** Best time-attack medal per course for the selected lap count and variant. */
function taMedals(variant: RaceVariant): Partial<Record<TrackId, TaMedal>> {
  const key = `${soloLaps}${variantSuffix(variant)}`;
  if (medalCache?.key === key) return medalCache.medals;
  const medals: Partial<Record<TrackId, TaMedal>> = {};
  for (const id of TRACK_IDS) {
    const best = loadGhost(id, getTrack(id).def.layoutVersion ?? 1, soloLaps, variant)?.time;
    const medal = evaluateTaMedal(id, soloLaps, best, variant.speedClass);
    if (medal) medals[id] = medal;
  }
  medalCache = { key, medals };
  return medals;
}

function createTitleDemo(trackId: TrackId): RaceState {
  return createRace(seed(), { trackId, laps: soloLaps, cpuLevel, racers: playerRacers() });
}

let state = createTitleDemo(course);
ui.setCourse(course, loadBest(course, getTrack(course).def.layoutVersion ?? 1, state.laps, selection));
const cpuSource: InputSource = { sample: getAIInput };
const soloSources: InputSource[] = state.karts.map((kart) => kart.id === 0 ? controls : cpuSource);
// The host swaps in HostSession.inputSource(slot); solo keeps controls + CPU.
let inputSources = soloSources;
let previous = captureRenderSnapshot(state);
let rendererBuilds = 0;
let screen: 'title' | 'garage' | 'lobby' | 'race' | 'results' | 'standings' | 'replay' = 'title';
let paused = false;
const MAX_SOLO_STEPS_PER_FRAME = 3;
const EMPTY_RESPAWNED: ReadonlySet<number> = new Set<number>();
const frameEvents: RaceEvent[] = [];
let accumulator = 0;
let lastTime = performance.now();
let frameId = 0;
let disposed = false;
let renderer: GameRenderer | undefined;
let fatal = false;
// Online play. solo is the original single-player path; the others only add branches.
let mode: 'solo' | 'host' | 'guest' = 'solo';
let localId = 0;
let host: HostSession | null = null;
let guest: GuestSession | null = null;
/** Debug builds only: the current session's transport wrapper and the profile set through __kartDebug.net.impair. */
let impairing: ImpairingTransport | null = null;
let impairment: ImpairmentProfile | null = null;
/** Guest: times the current session went from not stalled to stalled (debug counter, reset per session). */
let stallCount = 0;
let wasStalled = false;
/** Each online session (host or guest) and the return to solo starts the stall counter over. */
function resetStallCount(): void {
  stallCount = 0;
  wasStalled = false;
}
/** Longest gap between consecutive rAF timestamps since the last reset (debug, always measured). */
let frameGapMax = 0;
let frameGapLast: number | null = null;
// Time attack only: the kart-0 input recorder and the best run's replay.
let friend: GhostRecord | null = null;
let finishedGhost: GhostRecord | null = null;
let daily: DailyChallenge | null = null;
let recorder: GhostRecorder | null = null;
let lastCheckpointTick = -1;
let ghost: GhostPlayer | null = null;
let ghostPrevious: RenderSnapshot | null = null;
// Fall respawns on every tick of the latest frame that stepped (state.events only holds the last
// tick), kept through frames that run no tick. Valid only with the `previous` they were taken for.
const respawned = new Set<number>();
let respawnedFor: RenderSnapshot | null = null;
let ghostRespawned = false;
let ghostRecordTime: number | null = null;
/** Invalidates a pending create/join when the player cancels or leaves. */
let netGeneration = 0;
/** A create/join is awaiting the transport (no session object exists yet). */
let pendingNet = false;
/** Online "leave?" confirmation; unlike pause it never stops the simulation. */
let leaving = false;
let guestAlpha = 1;
/** Defers lobby rebuilds and gates drawing on the GPU so net polling continues (C-010, M6-07). */
const rendererRebuild = new RendererRebuild();
let garage: GarageUI | null = null;
let replay: ReplayUI | null = null;
let resultsBgmTimer: number | null = null;

function setRearView(active: boolean): void {
  renderer?.setRearView(active);
  ui.setRearView(active);
}

function cancelResultsBgm(): void {
  if (resultsBgmTimer !== null) window.clearTimeout(resultsBgmTimer);
  resultsBgmTimer = null;
}

function playResultsBgm(): void {
  if (mode === 'guest' && !guest) return;
  if (screen === 'results' && resultsBgmTimer === null && !fatal && !document.hidden) {
    audio.setMenuBgm('results');
  }
}

function fail(message: string): void {
  fatal = true;
  cancelResultsBgm();
  garage?.destroy();
  garage = null;
  replay?.destroy();
  replay = null;
  controls.setEnabled(false);
  setRearView(false);
  audio.suspend();
  ui.showError(message);
}

try {
  renderer = new GameRenderer(ui.canvas, state, 0, { custom: kartCustom, qualityTier: quality.tier });
} catch (error) {
  console.error('The 3D renderer could not start.', error);
  fail('3D 表示を開始できませんでした。WebGL に対応したブラウザで、ハードウェアアクセラレーションを有効にして再読み込みしてください。');
}

let replayRecorder: ReplayRecorder | null = null;
let replayData: ReplayData | null = null;

function createSoloRace(seed: number, options: RaceOptions): RaceState {
  const variant = soloVariant();
  const next = createRace(seed, { ...options, ...variant });
  replayRecorder = new ReplayRecorder({
    ...options, ...variant, seed, autoRun, karts: next.karts.length, cpuLevel: next.cpuLevel, itemBoxes: options.itemBoxes ?? true,
  });
  return next;
}

function start(): void {
  if (fatal) return;
  cancelOnline(); // A room being created or joined must not take over the solo race.
  if (playMode === 'gp') {
    gp = createGrandPrix(cupId, soloLaps, cpuLevel);
    clearTimeAttack();
    inputSources = soloSources;
    launch(createSoloRace(seed(), { trackId: nextTrack(gp)!, laps: soloLaps, cpuLevel, racers: playerRacers() }));
  } else if (playMode === 'timeattack') {
    gp = null;
    const raceSeed = daily?.seed ?? seed();
    const raceClass = daily?.kartClass ?? kartClass;
    const next = createSoloRace(raceSeed, { trackId: course, laps: soloLaps, karts: 1, itemBoxes: false, racers: playerRacers(raceClass) });
    const layout = getTrack(course).def.layoutVersion ?? 1;
    recorder = new GhostRecorder({ ...soloVariant(), trackId: course, layout, laps: soloLaps, seed: raceSeed, kartClass: raceClass });
    recorder.checkpoint(next.tick, next);
    lastCheckpointTick = next.tick;
    const record = daily ? null : friend ?? loadGhost(course, layout, soloLaps, soloVariant());
    ghost = null;
    ghostRecordTime = null;
    if (record) {
      try {
        ghost = new GhostPlayer(record);
        ghostRecordTime = record.time;
      } catch (error) { console.warn('The saved ghost could not be replayed.', error); }
    }
    ghostPrevious = ghost && captureRenderSnapshot(ghost.state);
    inputSources = [controls];
    launch(next);
    renderer?.setGhost(ghost !== null);
  } else {
    gp = null;
    clearTimeAttack();
    inputSources = soloSources;
    if (playMode === 'knockout') {
      const race = createKnockoutRace(seed(), { ...soloVariant(), trackId: course, cpuLevel, racers: playerRacers() });
      launch(race.state, race.ko);
    } else {
      launch(createSoloRace(seed(), { trackId: course, laps: soloLaps, cpuLevel, racers: playerRacers() }));
    }
  }
}

function clearTimeAttack(): void {
  recorder = null;
  lastCheckpointTick = -1;
  ghost = null;
  ghostPrevious = null;
  ghostRecordTime = null;
  renderer?.setGhost(false);
}

/** Time attack's title record line; the other modes keep loadBest from setCourse / setLaps. */
function showTimeAttackBest(): void {
  if (playMode !== 'timeattack') return;
  const layout = getTrack(course).def.layoutVersion ?? 1;
  const variant = soloVariant();
  ui.setTimeAttackBest(loadGhost(course, layout, soloLaps, variant)?.time ?? null, loadBestLap(course, layout, variant));
  ui.setCourseMedals(taMedals(variant));
}

/** Results -> Grand Prix standings. */
function showStandings(): void {
  if (!gp || screen !== 'results' || fatal) return;
  cancelResultsBgm();
  audio.setMenuBgm(null);
  gpUi.render(gp, localId, !usedAutoRun);
  gpUi.show();
  ui.show('standings');
  screen = 'standings';
}

/** Standings -> next race, or back to the title after the podium. */
function gpNext(): void {
  if (!gp || screen !== 'standings' || fatal) return;
  const trackId = nextTrack(gp);
  if (isComplete(gp) || trackId === null) { title(); return; }
  gpUi.hide();
  launch(createSoloRace(seed(), { trackId, laps: gp.laps, cpuLevel: gp.cpuLevel, racers: playerRacers() }));
}

function launch(next: RaceState, ko: KnockoutState | null = null): void {
  cancelResultsBgm();
  audio.setMenuBgm(null);
  const variant = mode === 'solo' ? soloVariant() : {};
  controls.mirrored = !!variant.mirrored;
  ui.setRaceVariant(variant);
  finishedGhost = null;
  ui.setChallengeResult(false);
  knockout = ko;
  replayData = null;
  if (mode !== 'solo' || ko) replayRecorder = null;
  ui.setReplayAvailable(false);
  perf?.reset();
  state = next;
  // GameRenderer is bound to one course; a different course needs a new renderer first.
  if (renderer && !fatal && renderer.getTrackId() !== state.trackId) {
    // Online, prepareCourse() builds it in the lobby; a rebuild here stalls the countdown.
    if (mode !== 'solo') console.warn(`Renderer rebuilt at race start (${renderer.getTrackId()} -> ${state.trackId}); the lobby did not prepare it.`);
    recreateRenderer(localId);
  }
  renderer?.setRoster(next.karts, mode === 'solo' ? kartCustom : undefined);
  // Online rooms may switch item boxes off; solo modes always keep the item HUD (time attack hides it itself).
  ui.setItems(mode === 'solo' || ((host ?? guest)?.settings.items ?? true));
  leaving = false;
  previous = captureRenderSnapshot(state);
  accumulator = 0;
  lastTime = performance.now();
  // Leaving the lobby phase lets LobbyUI treat the next lobby visit as re-entry.
  if (mode !== 'solo') lobby.render((host ?? guest)?.roster ?? null, 'countdown');
  screen = 'race';
  paused = false;
  usedAutoRun = mode === 'solo' && autoRun;
  ui.setPaused(false);
  ui.show('race');
  ui.update(state, knockout);
  controls.reset();
  controls.setEnabled(true);
  // Unlock from the user's gesture; do not delay the simulation on audio permission.
  const startingRace = state;
  void audio.unlock().then(() => {
    if (state !== startingRace || screen !== 'race' || paused || fatal) return;
    audio.update(state);
    if (state.countdown > 2) audio.playEvents([{ type: 'countdown', kartId: -1, value: 3 }]);
  });
  ui.canvas.focus({ preventScroll: true });
}

function pause(value: boolean): void {
  if (mode !== 'solo') { confirmLeave(value); return; }
  if (screen !== 'race' || fatal || paused === value) return;
  paused = value;
  quality.reset();
  accumulator = 0;
  lastTime = performance.now();
  controls.setEnabled(!value);
  if (value) setRearView(false);
  ui.setPaused(value);
  if (value) audio.suspend();
  else {
    void audio.unlock();
    ui.canvas.focus({ preventScroll: true });
  }
}

function confirmLeave(value: boolean): void {
  if (screen !== 'race' || fatal || leaving === value) return;
  leaving = value;
  controls.setEnabled(!value);
  if (value) setRearView(false);
  ui.setPaused(value);
}

function title(): void {
  cancelResultsBgm();
  if (screen === 'race') audio.finishRace();
  screen = 'title';
  setRearView(false);
  controls.mirrored = false;
  ui.setRaceVariant({});
  daily = null;
  finishedGhost = null;
  refreshDaily();
  knockout = null;
  replayData = replayRecorder = null;
  ui.setReplayAvailable(false);
  const wasOnline = mode !== 'solo';
  if (wasOnline) {
    inputSources = soloSources;
    setLocal('solo', 0);
    resetStallCount();
    lobby.render(null, 'idle');
  }
  ui.hideDisconnected();
  clearTimeAttack();
  gp = null;
  gpUi.hide();
  leaving = false;
  paused = false;
  accumulator = 0;
  const previousKarts = state.karts.length;
  state = createTitleDemo(titleTrack());
  previous = captureRenderSnapshot(state);
  if (renderer && !fatal && renderer.getTrackId() !== state.trackId) recreateRenderer(localId);
  else if (wasOnline || previousKarts !== state.karts.length) renderer?.setRoster(state.karts, kartCustom);
  controls.setEnabled(false);
  if (document.hidden) audio.suspend();
  audio.setMenuBgm('menu');
  if (!muted && !fatal && !document.hidden) void audio.unlock();
  ui.setPaused(false);
  ui.setCourse(course, loadBest(course, getTrack(course).def.layoutVersion ?? 1, state.laps, selection));
  showTimeAttackBest();
  showCupTrophies();
  ui.show('title');
}

function selectCourse(id: TrackId): void {
  if (screen !== 'title' || fatal || id === course || !TRACK_IDS.includes(id)) return;
  if (friend) clearFriend('コース変更のため対戦を解除しました。');
  course = id;
  // The title background shows the selected course.
  state = createTitleDemo(course);
  previous = captureRenderSnapshot(state);
  if (renderer && renderer.getTrackId() !== state.trackId) recreateRenderer(localId);
  ui.setCourse(course, loadBest(course, getTrack(course).def.layoutVersion ?? 1, state.laps, selection));
  showTimeAttackBest();
}

/** Title background: the selected course, or the cup's first course in Grand Prix. */
function titleTrack(): TrackId {
  return playMode === 'gp' ? CUPS.find((cup) => cup.id === cupId)!.tracks[0] : course;
}

function showTitleTrack(): void {
  if (state.trackId === titleTrack()) return;
  state = createTitleDemo(titleTrack());
  previous = captureRenderSnapshot(state);
  if (renderer && !fatal && renderer.getTrackId() !== state.trackId) recreateRenderer(localId);
}

function setPlayMode(next: PlayMode): void {
  if (screen !== 'title' || fatal || !PLAY_MODES.includes(next)) return;
  if (next !== 'timeattack' && friend) clearFriend('タイムアタック終了のため対戦を解除しました。');
  playMode = next;
  for (const input of root.querySelectorAll<HTMLInputElement>('#mode-select input')) input.checked = input.value === next;
  ui.setPlayMode(next);
  ui.setLaps(soloLaps, next === 'timeattack' ? null : loadBest(course, getTrack(course).def.layoutVersion ?? 1, soloLaps, selection));
  if (next === 'timeattack') showTimeAttackBest();
  showTitleTrack();
}

function setCpuLevel(level: CpuLevel): void {
  if (screen !== 'title' || fatal || !isCpuLevel(level)) return;
  cpuLevel = level;
  saveCpuLevel(level);
  ui.setCpuLevel(level);
  showCupTrophies();
}

function setCup(id: string): void {
  if (screen !== 'title' || fatal || !CUPS.some((cup) => cup.id === id)) return;
  cupId = id;
  ui.setCup(id);
  if (playMode === 'gp') showTitleTrack();
}

function finish(): void {
  replayData = mode === 'solo' ? replayRecorder?.finish() ?? null : null;
  replayRecorder = null;
  ui.setReplayAvailable(!!replayData?.frames.length);
  screen = 'results';
  controls.setEnabled(false);
  setRearView(false);
  audio.finishRace();
  cancelResultsBgm();
  resultsBgmTimer = window.setTimeout(() => {
    resultsBgmTimer = null;
    playResultsBgm();
  }, 900);
  if (knockout) {
    ui.showResults(state, null, false, { knockout });
    return;
  }
  const time = state.karts.find((kart) => kart.id === localId)?.finishTime ?? null;
  if (recorder) {
    finishTimeAttack();
    ui.show('results');
    return;
  }
  const variant = mode === 'solo' ? soloVariant() : {};
  const layout = getTrack(state.trackId).def.layoutVersion ?? 1;
  const previousBest = loadBest(state.trackId, layout, state.laps, variant);
  // Online and auto-run races never update the personal best.
  const isRecord = mode === 'solo' && !usedAutoRun && time !== null && (previousBest === null || time < previousBest);
  if (isRecord) saveBest(state.trackId, time, layout, state.laps, variant);
  if (mode !== 'solo') lobby.render((host ?? guest)?.roster ?? null, 'results');
  if (gp && mode === 'solo') {
    gp = recordRace(gp, state);
    // Trophies need a finished cup with the player 1st to 3rd; auto-run (CPU driving) never counts.
    const rank = finalRank(gp, localId);
    if (!usedAutoRun && rank !== null && rank <= 3) saveCupTrophy(gp.cupId, gp.cpuLevel, rank);
  }
  ui.showResults(state, isRecord ? time : previousBest, isRecord);
  ui.show('results');
}

/** Time attack never touches best.v4: it keeps its own record (the ghost) and best lap. */
function finishTimeAttack(): void {
  const layout = getTrack(state.trackId).def.layoutVersion ?? 1;
  const record = recorder!.finish(state);
  recorder = null;
  finishedGhost = record;
  if (daily) {
    const time = state.karts[0]!.finishTime;
    const previous = loadDailyCompletion(daily.dateKey);
    const eligible = time !== null && !usedAutoRun;
    const improved = eligible && (!previous || time < previous.time);
    let badge = usedAutoRun ? 'オートラン · 記録対象外' : '未完走';
    if (eligible) {
      const medal = evaluateTaMedal(daily.trackId, daily.laps, time, state.speedClass);
      const saved = saveDailyCompletion(daily.dateKey, { time, medal });
      badge = 'デイリー達成' + (saved ? '' : ' · 保存できませんでした');
    }
    ui.setChallengeResult(!!record, daily.dateKey + ' · ' + badge);
    ui.showResults(state, improved ? time : previous?.time ?? null, improved);
    return;
  }
  ui.setChallengeResult(!!record);
  const variant = soloVariant();
  const previousBest = loadGhost(state.trackId, layout, state.laps, variant)?.time ?? null;
  const isRecord = !usedAutoRun && record !== null && (previousBest === null || record.time < previousBest);
  if (isRecord) { saveGhost(record); medalCache = null; }
  const lapTimes = state.karts[0]!.lapTimes;
  const lap = lapTimes.length > 0 ? Math.min(...lapTimes) : null;
  const previousLap = loadBestLap(state.trackId, layout, variant);
  const isLapRecord = !usedAutoRun && lap !== null && (previousLap === null || lap < previousLap);
  if (isLapRecord) saveBestLap(state.trackId, layout, lap, variant);
  ui.showResults(state, isRecord ? record.time : previousBest, isRecord, { bestLap: isLapRecord ? lap : previousLap, isLapRecord });
}

const bind = (id: string, handler: () => void) => root.querySelector(`#${id}`)?.addEventListener('click', handler);
/** Recreates the local-kart-bound renderer/audio when the guest slot differs. */
function setLocal(next: typeof mode, id: number): void {
  mode = next;
  // Online is always a plain race (its CPU level / CPU fill / items come from the lobby settings);
  // returning to solo restores the title's selected mode.
  // Before setMode so the retry label follows the restored play mode.
  if (next !== 'solo') {
    if (friend) clearFriend('オンライン対戦に切り替えたため対戦を解除しました。');
    gp = null;
    gpUi.hide();
  }
  ui.setPlayMode(next === 'solo' ? playMode : 'race');
  ui.setMode(next, id);
  if (id === localId) return;
  localId = id;
  audio.dispose();
  audio = new AudioEngine(id);
  audio.setMuted(muted);
  audio.setBgmVolume(bgmVolume / 100);
  audio.setSfxVolume(sfxVolume / 100);
  if (screen === 'title' || screen === 'garage' || screen === 'lobby') audio.setMenuBgm('menu');
  else playResultsBgm();
  if (next === 'guest' && !muted && !fatal && !document.hidden) void audio.unlock();
  recreateRenderer(id);
}

/**
 * Rebuilds the renderer for the current state's course and the given local kart on the same WebGLRenderer.
 * Order matters: build the new scene and draw it once while the old scene still holds its programs, then
 * dispose the old scene. Disposing first would drop program usedTimes to 0 and force a full recompile.
 * disposeScene() keeps itemVisuals' module-scope shared materials (see GameRenderer.disposeScene).
 */
function recreateRenderer(id: number): void {
  if (!renderer || fatal) return;
  setRearView(false);
  rendererBuilds++;
  // Kept although the WebGLRenderer is now reused (so its unpack state is three's own): resetting
  // to the defaults three assumes is harmless and guards against anything else touching the context.
  const gl = renderer.renderer.getContext();
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  const old = renderer;
  let next: GameRenderer | undefined;
  try {
    quality.reset();
    next = new GameRenderer(ui.canvas, state, id, {
      webgl: old.renderer, custom: mode === 'solo' ? kartCustom : undefined, qualityTier: quality.tier,
    });
    // Draw once now so any remaining shader compilation happens inside this one main-thread stall.
    next.update(state, captureRenderSnapshot(state), 1, 0, rendererScreen());
    // The current GameRenderer always owns the WebGLRenderer, so HMR/page-exit dispose() frees it.
    old.transferRendererTo(next);
    renderer = next;
    old.disposeScene();
    const gl2 = renderer.renderer.getContext();
    if (gl2 instanceof WebGL2RenderingContext) {
      // Drawing before this fence signals would block the main thread on the GPU.
      const fence = gl2.fenceSync(gl2.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl2.flush();
      if (fence) rendererRebuild.waitFor(() => {
        // A non-blocking status read.
        if (!gl2.isContextLost() && gl2.getSyncParameter(fence, gl2.SYNC_STATUS) !== gl2.SIGNALED) return false;
        gl2.deleteSync(fence);
        return true;
      });
    }
  } catch (error) {
    // Exactly one GameRenderer owns the WebGLRenderer: old before the transfer, next after it.
    if (renderer === old) {
      next?.disposeScene();
      old.dispose();
    } else {
      renderer?.dispose();
    }
    renderer = undefined;
    console.error('The 3D renderer could not restart.', error);
    fail('3D 表示を開始できませんでした。ページを再読み込みしてください。');
  }
  // The rebuild blocked PONG/snapshot handling; it must not read as host silence.
  guest?.excuseStall();
}

/** GameRenderer has no standings view; it keeps the results camera there. */
function rendererScreen(): 'title' | 'garage' | 'lobby' | 'race' | 'results' {
  return screen === 'standings' ? 'results' : screen === 'replay' ? 'race' : screen;
}

/** One fixed simulation tick; frame() and the debug advance() both go through here. */
function stepOnce(sample: (race: RaceState, id: number) => InputFrame): void {
  if (knockout) return stepKnockoutRace(knockout, state, localId, sample);
  const inputs = state.karts.map(kart => sample(state, kart.id));
  if (replayRecorder) {
    inputs[0] = recorder ? replayRecorder.pushQuantized(recorder.push(inputs[0])) : replayRecorder.push(inputs[0]);
  }
  stepRace(state, inputs);
  if (recorder && state.tick % CHECKPOINT_INTERVAL === 0 && state.tick > lastCheckpointTick) {
    recorder.checkpoint(state.tick, state);
    lastCheckpointTick = state.tick;
  }
  if (ghost) {
    ghostPrevious = captureRenderSnapshot(ghost.state);
    ghost.step();
    if (ghost.state.events.some((event) => event.type === 'fall' && event.kartId === 0)) ghostRespawned = true;
  }
  // Every tick: HostSession counts ticks to schedule snapshots.
  if (mode === 'host') host?.afterTick(state);
}

/** Time attack: player vs ghost race progress (start-line aware, like sim raceProgress), in seconds at the current speed. */
function taDelta(): number | null {
  const player = state.karts[0];
  const ghostKart = ghost?.state.karts[0];
  if (!ghost || !ghostKart || !player || ghost.diverged || ghost.finished || state.phase !== 'racing') return null;
  const length = getTrack(state.trackId).length;
  return computeTaDeltaSec(totalDistance(player, length), totalDistance(ghostKart, length), player.speed);
}

async function loadTransport(): Promise<Transport> {
  // Keep peerjs out of the single-player initial chunk.
  const { PeerJsTransport } = await import('./net/peerjsTransport');
  const transport = new PeerJsTransport();
  // Statically false in production, so the impairment module is never bundled there.
  if (import.meta.env.DEV || import.meta.env.VITE_KART_DEBUG === '1') {
    const { ImpairingTransport } = await import('./net/impairedLink');
    impairing = new ImpairingTransport(transport);
    impairing.setProfile(impairment);
    return impairing;
  }
  return transport;
}

async function createRoom(): Promise<void> {
  const generation = ++netGeneration;
  pendingNet = true;
  let session: HostSession;
  try {
    const transport = await loadTransport();
    if (generation !== netGeneration) return;
    session = await HostSession.create(transport, { roomCode: generateRoomCode(), hostInput: controls });
  } catch (error) {
    if (generation !== netGeneration) return; // Cancelled: a late failure is not shown.
    pendingNet = false;
    throw error;
  }
  if (generation !== netGeneration) { session.close(); return; }
  pendingNet = false;
  host = session;
  resetStallCount();
  session.setCourse(course);
  // The title's CPU level seeds the room; the host changes it in the lobby.
  session.setCpuLevel(cpuLevel);
  setLocal('host', 0);
  session.onChange(() => { if (host === session && screen === 'lobby') renderLobby(); });
  // Guests already connected keep playing; only new joins are impossible.
  session.onBrokerLost(() => { if (host === session) lobby.showError('broker_lost'); });
  enterLobby();
}

async function joinRoom(code: string): Promise<void> {
  const generation = ++netGeneration;
  pendingNet = true;
  let transport: Transport;
  try { transport = await loadTransport(); }
  catch (error) {
    if (generation !== netGeneration) return;
    pendingNet = false;
    throw error;
  }
  if (generation !== netGeneration) return;
  pendingNet = false;
  const session = new GuestSession(transport);
  guest = session;
  resetStallCount();
  session.onChange(() => { if (guest === session) guestChanged(session); });
  await session.join(code);
}

function guestChanged(session: GuestSession): void {
  if (session.stalled && !wasStalled) stallCount++;
  wasStalled = session.stalled;
  switch (session.phase) {
    case 'lobby':
      if (screen === 'lobby') {
        // The race's local kart ID follows the lobby roster/CPU fill. Rebinding here, in the lobby, keeps the
        // renderer rebuild out of the countdown (start-dash window); with CPU fill it always equals the slot.
        if (session.localKartId !== localId) setLocal('guest', session.localKartId);
        renderLobby();
      } else {
        // Set the course first so the slot change below builds the right renderer once.
        prepareCourse(session.course, false);
        setLocal('guest', session.localKartId);
        enterLobby();
      }
      break;
    case 'countdown':
      if (screen === 'lobby' && !fatal) {
        // The lobby already bound the renderer to this kart ID; rebinding now would stall the countdown.
        if (session.localKartId !== localId) {
          console.warn(`Renderer rebound at race start (kart ${localId} -> ${session.localKartId}); the lobby did not prepare it.`);
          setLocal('guest', session.localKartId);
        }
        launch(session.frame()?.state ?? state);
        renderer?.setRoster(session.raceRoster);
      }
      break;
    case 'results': {
      const final = session.finalState;
      if (screen === 'race' && final) {
        state = final;
        previous = captureRenderSnapshot(state);
        finish();
      }
      break;
    }
    case 'closed': {
      guest = null;
      const reason = session.reason;
      if (reason === 'left') break;
      if (screen === 'title') { lobby.showError(reason); break; }
      controls.setEnabled(false);
      cancelResultsBgm();
      audio.setMenuBgm(null);
      audio.suspend();
      ui.showDisconnected(reason === 'host_lost' || reason === 'timeout'
        ? 'ホストとの接続が切れました。タイトルに戻ります。'
        : '接続が終了しました。タイトルに戻ります。');
      break;
    }
  }
  ui.setNetStatus(session.stalled && screen === 'race' ? 'ホストが離席中…' : null);
}

function enterLobby(): void {
  cancelResultsBgm();
  if (screen === 'race') audio.finishRace();
  screen = 'lobby';
  paused = false;
  leaving = false;
  accumulator = 0;
  controls.setEnabled(false);
  if (document.hidden) audio.suspend();
  audio.setMenuBgm('menu');
  ui.show('lobby');
  renderLobby();
}

/** Lobby: builds the room's course as soon as it is known, so race_start never rebuilds the renderer.
 * Rebuilding blocks the main thread (rAF and net polling) for a moment; the lobby tolerates that.
 * The rebuild waits for the next frame so the course message or change event that triggered it
 * finishes first: its DOM update and sends are not held behind the stall. */
function prepareCourse(id: TrackId, rebuild = true): void {
  if (state.trackId !== id) {
    state = createRace(seed(), { trackId: id });
    previous = captureRenderSnapshot(state);
  }
  if (rebuild && renderer && !fatal && renderer.getTrackId() !== id) rendererRebuild.request();
}

function renderLobby(): void {
  const session = host ?? guest;
  if (!session) return;
  if (screen === 'lobby') prepareCourse(session.course);
  lobby.render(session.roster, 'lobby');
  lobby.setCourse(session.course, host ? 'host' : 'guest');
  lobby.setLaps(session.laps, host ? 'host' : 'guest');
  lobby.setSettings(session.settings, host ? 'host' : 'guest');
}

function startOnline(): void {
  if (!host || fatal || screen !== 'lobby') return;
  const session = host;
  const next = session.startRace(seed());
  inputSources = next.karts.map((kart) => session.inputSource(kart.id));
  launch(next);
}

function rematch(): void {
  if (!host) return;
  host.returnToLobby();
  enterLobby();
}

/** Closes any session and invalidates create/join calls still awaiting the transport. */
function cancelOnline(): void {
  const active = pendingNet || !!host || !!guest;
  netGeneration++;
  pendingNet = false;
  const sessions = [host, guest];
  host = guest = null;
  for (const session of sessions) session?.close();
  if (active) lobby.render(null, 'idle');
}

function leaveOnline(): void {
  cancelOnline();
  title();
}

const exitToTitle = () => { if (mode === 'solo') title(); else leaveOnline(); };

const lobby = new LobbyUI(root, {
  onCreate: createRoom,
  onJoin: joinRoom,
  onLeave: leaveOnline,
  onStart: startOnline,
  onProfile: (name, color) => {
    if (host) {
      host.setProfile(name, color);
      renderLobby(); // A refused color produces no roster broadcast.
    } else guest?.updateProfile(name, color);
  },
  onLaps: (laps) => {
    host?.setLaps(laps);
    renderLobby();
  },
  // A refused change (outside the lobby) re-renders the host's actual settings.
  onCpuLevel: (level) => {
    host?.setCpuLevel(level);
    renderLobby();
  },
  onCpuFill: (fill) => {
    host?.setCpuFill(fill);
    renderLobby();
  },
  onItems: (items) => {
    host?.setItems(items);
    renderLobby();
  },
  onCourse: (id) => {
    if (host && TRACK_IDS.includes(id as TrackId)) host.setCourse(id as TrackId);
    renderLobby(); // A refused change restores the host's actual course.
  },
}, TRACK_IDS.map((id) => ({ id, name: getTrack(id).def.name })));

root.querySelector('#race-variant')?.addEventListener('change', ({ target }) => {
  if (!(target instanceof HTMLInputElement) || screen !== 'title' || fatal) return;
  if (target.id === 'mirrored') {
    selection.mirrored = target.checked;
    saveMirrored(selection.mirrored);
  } else if (isSpeedClass(target.value)) {
    selection.speedClass = target.value;
    saveSpeedClass(selection.speedClass);
  }
  if (friend) clearFriend('ソロ設定の変更により対戦を解除しました。');
  if (playMode === 'timeattack') showTimeAttackBest();
  else ui.setBest(loadBest(course, getTrack(course).def.layoutVersion ?? 1, soloLaps, selection));
});

root.querySelector('#course-select')?.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement) selectCourse(event.target.value as TrackId);
});

root.querySelector('#laps-select')?.addEventListener('change', (event) => {
  if (!(event.target instanceof HTMLInputElement) || screen !== 'title' || fatal) return;
  const laps = Number(event.target.value);
  if (!isLapCount(laps)) return;
  if (friend && laps !== friend.laps) clearFriend('周回数変更のため対戦を解除しました。');
  soloLaps = laps;
  state = createTitleDemo(titleTrack());
  previous = captureRenderSnapshot(state);
  ui.setLaps(laps, loadBest(course, getTrack(course).def.layoutVersion ?? 1, state.laps, selection));
  showTimeAttackBest();
});

root.querySelector('#mode-select')?.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement) {
    setPlayMode(event.target.value as PlayMode);
    if (playMode === 'timeattack') ghostInput.scrollIntoView({ block: 'center' });
  }
});

root.querySelector('#cup-select')?.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement) setCup(event.target.value);
});

root.querySelector('#kart-class-select')?.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement) setKartClass(event.target.value);
});

root.querySelector('#cpu-select')?.addEventListener('change', (event) => {
  if (event.target instanceof HTMLInputElement) setCpuLevel(event.target.value as CpuLevel);
});

// Replay owns its interpolation history. Results and GP scoring stay untouched.
let replayPrevious: RenderSnapshot;
let replayCut = false;

function drawReplay(view: ReplayUI, elapsed: number): void {
  const { player } = view;
  const dt = view.paused ? 0 : elapsed * view.speed;
  frameEvents.length = 0;
  accumulator += dt;
  while (accumulator >= FIXED_DT && !player.finished) {
    replayPrevious = captureRenderSnapshot(player.state);
    player.step();
    frameEvents.push(...player.state.events);
    accumulator -= FIXED_DT;
  }
  if (dt) view.updateTime();
  const alpha = player.finished ? 1 : accumulator / FIXED_DT;
  renderer?.update(player.state, replayPrevious, alpha, dt, 'race', frameEvents, undefined, {
    mode: view.mode, focusKartId: view.focusKartId, cut: replayCut,
  });
  replayCut = false;
}

bind('watch-replay', () => {
  if (screen !== 'results' || mode !== 'solo' || !replayData || fatal) return;
  cancelResultsBgm();
  audio.setMenuBgm(null);
  const player = new ReplayPlayer(replayData);
  ui.setRaceVariant(replayData);
  const mirrored = !!replayData.mirrored;
  const seek = (tick: number) => {
    player.seek(tick);
    replayPrevious = captureRenderSnapshot(player.state);
    replayCut = true;
    quality.reset();
    accumulator = 0;
    lastTime = performance.now();
  };
  seek(0);
  screen = 'replay';
  ui.show('replay');
  renderer?.updateGhost(null, null, 1, 0, false);
  replay = new ReplayUI(root, player, {
    seek,
    // The WebGL canvas contains no DOM overlays. Render even if a camera just changed while paused.
    capture: () => renderer?.capturePhoto(() => drawReplay(replay!, 0), mirrored) ?? null,
    close: () => {
      replay?.destroy();
      replay = null;
      screen = 'results';
      playResultsBgm();
      accumulator = 0;
      ui.show('results');
    },
  });
});

function refreshDaily(): void {
  const key = todayDateKey();
  ui.setDaily(getDailyChallenge(key), loadDailyCompletion(key));
}

function clearFriend(message: string): void {
  friend = null;
  ui.setVariantSelection(selection);
  ui.setOpponent('');
  ui.setFriendStatus(message);
}

function selectTimeAttack(trackId: TrackId, laps: number): void {
  soloLaps = laps;
  course = trackId;
  ui.setCourse(course, null);
  setPlayMode('timeattack');
}

function importGhost(input: string): void {
  if (screen !== 'title' || fatal) return;
  const decoded = decodeGhostShareCode(input);
  if ('error' in decoded || !isLapCount(decoded.record.laps)) {
    ui.setFriendStatus('error' in decoded ? decoded.error : '現在対戦できるのは1〜3周です。', true);
    return;
  }
  const { record, label } = decoded;
  friend = record;
  ui.setVariantSelection(record);
  selectTimeAttack(record.trackId, record.laps);
  ui.setOpponent(`${label || 'フレンド'} · ${getTrack(course).def.name} · ${soloLaps}周 · ${formatPreciseTime(record.time)}`);
  ui.setFriendStatus('フレンドのゴーストを読み込みました');
}

const ghostInput = root.querySelector<HTMLInputElement>('#ghost-code')!;
root.querySelector('#friend-ghost')!.addEventListener('submit', event => {
  event.preventDefault();
  importGhost(ghostInput.value);
});
bind('clear-ghost', () => {
  clearFriend('対戦を解除しました。');
  showTimeAttackBest();
  ghostInput.focus();
});
bind('start-daily', () => {
  if (screen !== 'title' || fatal) return;
  daily = getDailyChallenge(todayDateKey());
  clearFriend('');
  selectTimeAttack(daily.trackId, daily.laps);
  start();
});
bind('share-ghost', async () => {
  const record = finishedGhost;
  if (!record || screen !== 'results') return;
  const url = buildGhostShareUrl(location.origin + location.pathname, record);
  const codeOnly = preferGhostCode(url);
  const value = codeOnly ? new URL(url).searchParams.get('ghost')! : url;
  if (value.length > MAX_SHARE_LENGTH) {
    ui.setShareStatus('記録が64KBを超えたため共有できません。');
    return;
  }
  const kind = codeOnly ? 'ゴーストコード' : '共有URL';
  ui.setShareStatus('コピー中…', '', true);
  try {
    await navigator.clipboard.writeText(value);
    if (record === finishedGhost) ui.setShareStatus(kind + 'をコピーしました。');
  } catch {
    if (record === finishedGhost) ui.setShareStatus('自動コピーできませんでした。下の' + kind + 'をコピーしてください。', value);
  }
});

function closeGarage(): void {
  garage?.destroy();
  garage = null;
  screen = 'title';
  ui.show('title');
}

bind('open-garage', () => {
  if (screen !== 'title' || fatal) return;
  cancelOnline();
  screen = 'garage';
  ui.show('garage');
  garage = new GarageUI(root, kartCustom, kartClass, (custom, selected) => {
    if (selected !== kartClass) setKartClass(selected);
    kartCustom = custom;
    state.karts[0].color = custom.color;
    saveKartCustom(custom);
    renderer?.setRoster(state.karts, custom);
  }, closeGarage);
});

bind('start-race', start);
// Grand Prix: the results' primary action leads to the standings instead of a retry.
bind('retry-race', () => { if (mode === 'host') rematch(); else if (mode === 'solo') { if (gp) showStandings(); else start(); } });
bind('pause-race', () => pause(true));
bind('resume-race', () => pause(false));
bind('back-title', exitToTitle);
bind('quit-race', exitToTitle);
bind('net-dialog-ok', leaveOnline);
bind('reload-page', () => window.location.reload());
bind('mute', () => {
  muted = !muted;
  audio.setMuted(muted);
  ui.setMuted(muted);
  saveMuted(muted);
  if (!muted && !paused && !fatal) void audio.unlock();
});

function bindVolume(channel: 'bgm' | 'sfx', apply: (percent: number) => void): void {
  for (const screen of ['title', 'pause']) {
    root.querySelector(`#${channel}-vol-${screen}`)?.addEventListener('input', (event) => {
      const percent = Number((event.target as HTMLInputElement).value);
      if (isVolumePercent(percent)) apply(percent);
    });
  }
}

bindVolume('bgm', (percent) => {
  bgmVolume = percent;
  audio.setBgmVolume(percent / 100);
  ui.setBgmVolume(percent);
  saveBgmVolume(percent);
});
bindVolume('sfx', (percent) => {
  sfxVolume = percent;
  audio.setSfxVolume(percent / 100);
  ui.setSfxVolume(percent);
  saveSfxVolume(percent);
});

for (const id of ['assist-title', 'assist-pause']) {
  root.querySelector(`#${id}`)?.addEventListener('change', (event) => {
    const enabled = (event.target as HTMLInputElement).checked;
    controls.setSteerAssist(enabled);
    ui.setSteerAssist(enabled);
    saveSteerAssist(enabled);
  });
}

for (const id of ['auto-accel-title', 'auto-accel-pause']) {
  root.querySelector(`#${id}`)?.addEventListener('change', (event) => {
    const enabled = (event.target as HTMLInputElement).checked;
    controls.setAutoAcceleratePreference(enabled);
    ui.setAutoAccelerate(enabled);
    saveAutoAccelerate(enabled);
  });
}

root.querySelector('#autorun-title')?.addEventListener('change', (event) => {
  setAutoRun((event.target as HTMLInputElement).checked);
});

for (const id of ['sens-title', 'sens-pause']) {
  root.querySelector(`#${id}`)?.addEventListener('input', (event) => {
    sensitivity = Number((event.target as HTMLInputElement).value);
    controls.setSteerSensitivity(sensitivity);
    ui.setSensitivity(sensitivity);
    saveSensitivity(sensitivity);
  });
}

ui.onGraphicsQualityChange(preset => {
  saveGraphicsQuality(preset);
  quality.setPreset(preset);
  renderer?.setQualityTier(quality.tier);
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && garage) { event.preventDefault(); closeGarage(); }
  if (event.code === 'Escape' && screen === 'race') { event.preventDefault(); pause(!(paused || leaving)); }
});
// Online play must keep running; the host only clamps the accumulator on return.
document.addEventListener('visibilitychange', () => {
  quality.reset();
  if (document.hidden) {
    if (screen !== 'race') audio.suspend();
    else if (mode === 'solo') pause(true);
  } else if (!paused && !fatal && screen !== 'race') {
    playResultsBgm();
    if (!muted) void audio.unlock();
  }
});
window.addEventListener('blur', () => { if (mode === 'solo') pause(true); });
function unlockMenuAudio(): void {
  if (!muted && !fatal && !document.hidden &&
      (screen === 'title' || screen === 'garage' || screen === 'lobby' || screen === 'results')) {
    void audio.unlock();
  }
}
root.addEventListener('pointerdown', unlockMenuAudio);
root.addEventListener('pointerup', (event) => {
  if (event.pointerType !== 'mouse') unlockMenuAudio();
});
window.addEventListener('keydown', unlockMenuAudio);
window.addEventListener('resize', () => renderer?.resize());
ui.canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  fail('3D 表示が中断されました。再読み込みして、もう一度レースをはじめてください。');
});

function handleGamepadMenu(): void {
  const menu = controls.pollGamepadMenu();
  if (fatal) return;
  if (screen === 'title') {
    if (menu.pause) start();
  } else if (screen === 'garage') {
    if (menu.cancel) closeGarage();
  } else if (screen === 'race') {
    if (menu.pause) pause(!(paused || leaving));
    else if ((paused || leaving) && (menu.confirm || menu.cancel)) pause(false);
  } else if (screen === 'results') {
    if (menu.confirm || menu.pause) {
      if (mode === 'host') rematch();
      else if (mode === 'solo') { if (gp) showStandings(); else start(); }
    } else if (menu.cancel) {
      exitToTitle();
    }
  } else if (screen === 'standings') {
    if (menu.confirm || menu.pause) gpNext();
  }
}

let qualityScreen = '';
let qualityCourse: TrackId;

function sampleQuality(rawDeltaMs: number): void {
  if (!renderer || document.hidden) return;
  const previousTier = quality.tier;
  const tier = quality.sample(rawDeltaMs);
  if (tier !== previousTier) renderer.setQualityTier(tier);
}

function sampleLiveInput(race: RaceState, id: number): InputFrame {
  return mode === 'solo' && autoRun && id === 0 ? getAIInput(race, id) : inputSources[id].sample(race, id);
}

function frame(now: number): void {
  if (disposed) return;
  handleGamepadMenu();
  perf?.sample(now);
  const rawDeltaMs = frameGapLast === null ? 0 : now - frameGapLast;
  frameGapMax = Math.max(frameGapMax, rawDeltaMs);
  frameGapLast = now;
  const elapsed = Math.min(Math.max((now - lastTime) / 1000, 0), 0.1);
  lastTime = now;
  if (qualityScreen !== screen || qualityCourse !== state.trackId) {
    qualityScreen = screen;
    qualityCourse = state.trackId;
    quality.reset();
  }
  if (screen === 'replay' && replay && !fatal) {
    setRearView(false);
    if (!replay.paused) sampleQuality(rawDeltaMs);
    drawReplay(replay, elapsed);
    frameId = requestAnimationFrame(frame);
    return;
  }
  frameEvents.length = 0;
  if (mode === 'guest') {
    const session = guest;
    if (!fatal && screen === 'race' && session) {
      accumulator += elapsed;
      // GuestSession paces its input ticks against the host clock. A tick can
      // close the session (host lost), which clears `guest` via onChange.
      while (accumulator >= FIXED_DT && guest === session) {
        session.tick(controls.sample(state, localId));
        accumulator -= FIXED_DT;
      }
      // frame() reads its own monotonic clock; never pass the rAF timestamp.
      const view = guest === session ? session.frame() : null;
      if (view) {
        state = view.state;
        previous = view.previous;
        guestAlpha = view.alpha;
        respawned.clear();
        for (const id of view.respawned) respawned.add(id);
        respawnedFor = previous;
        frameEvents.push(...state.events);
        audio.playEvents(state.events);
        ui.noteEvents(state.events);
        audio.update(state);
        ui.update(state);
      }
    } else session?.frame(); // Lobby/results: keeps PING and the 5 s host timeout running.
  } else if (!fatal && screen === 'race' && !paused) {
    // The host does not advance before the start time announced in race_start.
    const waiting = mode === 'host' && !!host && performance.now() < host.startAtHostTime;
    if (waiting) host?.frame();
    accumulator = waiting ? 0 : accumulator + elapsed;
    // No wall-clock variable step enters sim. Long background frames are paused/clamped.
    let stepped = false;
    let stepsRemaining = mode === 'solo' ? MAX_SOLO_STEPS_PER_FRAME : Infinity;
    while (accumulator >= FIXED_DT && state.phase !== 'finished' && stepsRemaining > 0) {
      if (!stepped) { respawned.clear(); ghostRespawned = false; stepped = true; }
      previous = captureRenderSnapshot(state);
      stepOnce(sampleLiveInput);
      frameEvents.push(...state.events);
      for (const event of state.events) if (event.type === 'fall') respawned.add(event.kartId);
      audio.playEvents(state.events);
      ui.noteEvents(state.events);
      accumulator -= FIXED_DT;
      stepsRemaining--;
    }
    // Discard whole overdue solo ticks and keep the sub-tick interpolation remainder.
    if (stepsRemaining === 0 && accumulator >= FIXED_DT) accumulator %= FIXED_DT;
    if (stepped) respawnedFor = previous;
    audio.update(state);
    ui.update(state, knockout);
    ui.setTaDelta(taDelta());
    if (state.phase === 'finished') finish();
  } else {
    host?.frame(); // Keeps RTT probes running in the lobby and results.
    guest?.frame(); // A connecting guest (still solo mode) needs its timeout/PING too.
  }
  if (screen === 'race' && frameEvents.length) {
    const flash = itemScreenFlash(frameEvents, localId);
    if (flash) ui.flashScreen(flash.color, flash.intensity);
  }
  const draw = rendererRebuild.frame(() => {
    if (screen === 'lobby' && renderer && !fatal && renderer.getTrackId() !== state.trackId) recreateRenderer(localId);
  });
  const rearView = screen === 'race' && !paused && !replay && controls.rearView;
  setRearView(rearView);
  if (!fatal && renderer && draw) {
    if (screen === 'race' && !paused) sampleQuality(rawDeltaMs);
    const alpha = mode === 'guest' ? guestAlpha : accumulator / FIXED_DT;
    const drawAlpha = screen === 'race' && !paused ? alpha : 1;
    const showGhost = ghost && !ghost.diverged && screen === 'race';
    renderer.updateGhost(showGhost ? ghost!.state.karts[0]! : null, showGhost ? ghostPrevious?.karts[0] ?? null : null, drawAlpha, paused ? 0 : elapsed,
      ghostRespawned && respawnedFor === previous);
    renderer.update(state, previous, drawAlpha, paused ? 0 : elapsed, rendererScreen(),
      respawnedFor === previous ? respawned : EMPTY_RESPAWNED, frameEvents, undefined, knockout?.alive);
  }
  frameId = requestAnimationFrame(frame);
}

ui.show('title');
audio.setMenuBgm('menu');
refreshDaily();
let dailyTimer: number;
function scheduleDailyRefresh(): void {
  const midnight = new Date();
  midnight.setHours(24, 0, 0, 0);
  dailyTimer = window.setTimeout(() => {
    refreshDaily();
    scheduleDailyRefresh();
  }, Math.max(1, midnight.getTime() - Date.now()));
}
scheduleDailyRefresh();
if (new URLSearchParams(location.search).has('ghost')) {
  setPlayMode('timeattack');
  importGhost(location.href);
  ghostInput.scrollIntoView({ block: 'center' });
}
frameId = requestAnimationFrame(frame);

// This bridge is compiled away unless development or the explicit E2E mode enables it.
function createDebugBridge() {
  return {
    modules: { createRace, captureRenderSnapshot, getTrack, FIXED_DT, rollAt, sampleTrack, slopeAt },
    get state(): RaceState { return state; },
    get screen() { return screen; },
    get paused() { return paused; },
    get rendererInfo() { return renderer?.renderer.info; },
    get renderer() { return renderer; },
    get cameraPosition() { return renderer?.getCameraPosition(); },
    get cameraGroundY() {
      if (!renderer) return undefined;
      const player = state.karts.find(kart => kart.id === localId)!;
      const track = getTrack(state.trackId);
      const cam = renderer.getCameraPosition();
      const p = projectToTrack(track, cam.x, cam.z, player.trackDistance);
      const { wallHalfWidth } = widthAt(track, p.distance);
      const offset = Math.max(-wallHalfWidth, Math.min(wallHalfWidth, p.offset));
      return surfaceHeightAt(track, p.distance, offset);
    },
    get playerRoll() {
      const player = state.karts.find(kart => kart.id === localId)!;
      return kartRotationZ(getTrack(state.trackId), player.trackDistance);
    },
    get mode() { return mode; },
    /** Selected course: the room's course online, otherwise the title selection. */
    get course(): TrackId { return (host ?? guest)?.course ?? course; },
    render: {
      get courseGroup() { return renderer?.courseGroup; },
      get drawCalls() { return renderer?.getDrawCalls() ?? 0; },
      get triangles() { return renderer?.renderer.info.render.triangles ?? 0; },
      get trackId() { return renderer?.getTrackId() ?? null; },
      /** Renderer rebuilds so far (recreateRenderer calls); e2e checks none happens at race start. */
      get builds() { return rendererBuilds; },
      get programCount() { return renderer?.programCount ?? null; },
      get ghost() { return renderer ? { visible: renderer.ghostVisible, wheelSpin: renderer.ghostWheelSpin } : null; },
    },
    selectCourse,
    get playMode() { return playMode; },
    get cpuLevel() { return cpuLevel; },
    get autoRun() { return autoRun; },
    setAutoRun,
    get ghost() {
      return ghost && {
        active: !ghost.diverged && !ghost.finished, diverged: ghost.diverged, tick: ghost.state.tick,
        speed: ghost.state.karts[0]!.speed, finished: ghost.finished, finishTime: ghost.finishTime, recordTime: ghostRecordTime,
      };
    },
    timeAttackRecord(trackId: TrackId, laps: number) {
      if (!TRACK_IDS.includes(trackId)) return null;
      const record = loadGhost(trackId, getTrack(trackId).def.layoutVersion ?? 1, laps, soloVariant());
      return record && { time: record.time, ticks: record.ticks };
    },
    get gp() { return gp && { cupId: gp.cupId, raceIndex: gp.raceIndex, standings: standings(gp) }; },
    setPlayMode,
    setCpuLevel,
    setCup,
    // PeerJsTransport appends its channels here (DEV only).
    net: {
      channels: [] as unknown[],
      rttMs: {} as Record<string, number>,
      get phase() { return (host ?? guest)?.phase ?? 'idle'; },
      get slot() { return localId; },
      get roster() { return (host ?? guest)?.roster ?? null; },
      /** Guest: RTT to the host. Host: RTT per guest slot. */
      get rtt() { return guest ? guest.rtt : host?.rtts ?? null; },
      get offset() { return guest?.offset ?? null; },
      get lead() { return guest?.lead ?? null; },
      get stalled() { return guest?.stalled ?? false; },
      /** Guest: times this session became stalled; reset when a new session joins. */
      get stallCount() { return stallCount; },
      /** Guest: current (adaptive) interpolation delay and render-time regressions. */
      get renderDelayMs() { return guest?.renderDelayMs ?? null; },
      get jitterStats() { return guest?.latenessStats ?? null; },
      get renderTimeRegressions() { return guest?.renderTimeRegressions ?? null; },
      /** Impairs the current and later transports' links; null restores a clean link. */
      async impair(profile: ImpairmentProfile | null) {
        if (!(import.meta.env.DEV || import.meta.env.VITE_KART_DEBUG === '1')) return;
        const { ImpairingTransport } = await import('./net/impairedLink');
        // setProfile validates and throws on an invalid profile, so nothing invalid is stored for later
        // transports. Without a live wrapper, an unattached one validates (it never touches its inner transport).
        (impairing ?? new ImpairingTransport(null as unknown as Transport)).setProfile(profile);
        // A copy, so later caller mutations cannot reach transports created afterwards.
        impairment = profile && { ...profile, bursts: profile.bursts && { ...profile.bursts } };
      },
      /** Blocks the main thread (a simulated hitch), capped at 10 s. */
      busyWait(ms: number) {
        const end = performance.now() + Math.min(Math.max(ms, 0), 10_000);
        while (performance.now() < end) { /* spin */ }
      },
      /** Prediction correction still being blended out, and the last replay length. */
      get correction() {
        if (!guest) return null;
        const { x, y, z } = guest.visualOffset;
        return { x, y, z, meters: Math.hypot(x, y, z), replayTicks: guest.replayTicks };
      },
    },
    frameGap: {
      get maxMs() { return frameGapMax; },
      reset() { frameGapMax = 0; },
    },
    start,
    clearItems() {
      state.projectiles = [];
      state.traps = [];
      for (const kart of state.karts) kart.item = null;
    },
    advance(ticks: number, autopilot = false) {
      for (let i = 0; i < Math.min(ticks, 60 * 600) && state.phase !== 'finished'; i++) {
        stepOnce((race, id) => autopilot || id > 0 ? getAIInput(race, id) : controls.sample(race, id));
      }
      previous = captureRenderSnapshot(state);
      if (ghost) ghostPrevious = captureRenderSnapshot(ghost.state);
      ui.update(state, knockout);
      if (state.phase === 'finished' && screen === 'race') finish();
    },
  };
}

export type KartDebug = ReturnType<typeof createDebugBridge>;

if (import.meta.env.DEV || import.meta.env.VITE_KART_DEBUG === '1') {
  Object.assign(window, { __kartDebug: createDebugBridge() });
}

if (import.meta.hot) import.meta.hot.dispose(() => {
  disposed = true;
  cancelResultsBgm();
  clearTimeout(dailyTimer);
  garage?.destroy();
  replay?.destroy();
  cancelAnimationFrame(frameId);
  host?.close();
  guest?.close();
  lobby.destroy();
  gpUi.destroy();
  controls.dispose();
  audio.dispose();
  renderer?.dispose();
  perf?.dispose();
});
