import { isVolumePercent } from '../storage';
import { isGraphicsQualityPreset, type GraphicsQualityPreset } from '../render/adaptiveQuality';
import type { RaceVariant } from '../sim/speedClass';
import { isDangerZone, knockoutStandings, KNOCKOUT_LAPS, type KnockoutState } from '../sim/knockout';
import { DEFAULT_LAPS, LAP_CHOICES, getRank } from '../sim/laps';
import { getFinishTimeRemaining, isRaceTimedOut, windAt } from '../sim/race';
import { getTrack, TRACK_IDS } from '../sim/tracks';
import { sampleTrack } from '../sim/track';
import { CPU_LEVELS } from '../sim/types';
import type { CpuLevel, ItemType, KartState, RaceEvent, RaceState, Track, TrackId } from '../sim/types';
import { CUPS } from '../gp/grandPrix';
import type { Cup } from '../gp/grandPrix';
import { evaluateTaMedal, nextMedalTarget } from '../gp/medals';
import type { TaMedal } from '../gp/medals';
import { isKartClass } from '../sim/kartClasses';
import type { KartClass } from '../sim/kartClasses';
import type { DailyChallenge, DailyCompletion } from '../gp/dailyChallenge';
import { KART_CLASS_LABELS, kartClassBarsHtml, kartClassOptions, MEDAL_LABELS, medalBadgeSvg, TROPHY_LABELS, trophyBadgeSvg } from './badges';
import { COURSE_META } from './courseMeta';
import { ROULETTE_TIME } from '../sim/items';
import { emptyItemIcon as emptyItem, icon, itemColors, itemIcon, itemName, itemShortName, createRouletteView, rouletteStripHtml, stepRoulette, ROULETTE_SETTLE } from './itemIcons';
import { createInkOverlay, update as updateInkOverlay } from './inkOverlay';
import { startConfetti } from './confetti';
import './finish.css';
import { detectRearThreat, rearThreatLabel, REAR_WARN_FLASH } from './rearThreat';
import { bannerForEvents, formatTaDelta, taDeltaTone } from './taDelta';

function setHidden(element: HTMLElement, hidden: boolean): void {
  if (element.hidden !== hidden) element.hidden = hidden;
}

type Screen = 'garage' | 'title' | 'lobby' | 'race' | 'results' | 'standings' | 'replay';
export type PlayMode = 'race' | 'gp' | 'timeattack' | 'knockout';
type Mode = 'solo' | 'host' | 'guest';

const arrow = icon('<path d="M4 12h15M13 5l7 7-7 7"/>');
function volumeSettings(screen: 'title' | 'pause'): string {
  function row(channel: 'bgm' | 'sfx', label: string, ariaLabel: string): string {
    const id = `${channel}-vol-${screen}`;
    return `<div>
      <label for="${id}">${label}</label>
      <input id="${id}" class="sens-slider" type="range" min="0" max="100" step="5" value="100" aria-label="${ariaLabel}" aria-valuetext="100%">
      <output id="${id}-value" for="${id}" class="sens-value">100%</output>
    </div>`;
  }
  return `<div class="volume-setting">
    ${row('bgm', 'BGM', 'BGM の音量')}
    ${row('sfx', '効果音', '効果音の音量')}
  </div>`;
}

const volume = icon('<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path class="sound-wave" d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/><path class="sound-cross" d="m16 9 6 6m0-6-6 6"/>');
const pauseIcon = icon('<path d="M8 5v14M16 5v14"/>');
const garageIcon = icon('<path d="M14.5 5.5a4 4 0 0 0-5.2 5.2L4 16v4h4l5.3-5.3a4 4 0 0 0 5.2-5.2l-2.8 2.8-3-.8-.8-3 2.6-3Z"/>');
const driftIcon = icon('<path d="m7 3 8 5-4 5 6 4M7 21h10M4 8l4 2m-4 4 3 1"/>');

/** B5 presentation timings (ms). */
export const COUNTDOWN_POP_MS = 280;
export const GO_FLASH_MS = 160;
export const FINISH_SLIDE_MS = 320;
export const RESULT_ROW_STAGGER_MS = 70;
export const POSITION_POP_MS = 180;
const OVERTAKE_COOLDOWN_MS = 800;
const BOOST_STATUS = {
  dash: { label: 'DASH!', type: 'boost' },
  rocket: { label: 'ROCKET START!', type: 'boost' },
  trick: { label: 'JUMP TRICK!', type: 'trick' },
  slipstream: { label: 'SLIPSTREAM!', type: 'slipstream' },
} as const;

export function ordinal(rank: number): string {
  const suffix = rank % 100 >= 11 && rank % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[rank % 10] ?? 'th';
  return `${rank}${suffix}`;
}

export function formatTime(seconds: number): string {
  const hundredths = Math.max(0, Math.floor(seconds * 100));
  return `${String(Math.floor(hundredths / 6000)).padStart(2, '0')}:${String(Math.floor(hundredths / 100) % 60).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`;
}

/** Two-digit course number shown in the title strip, e.g. 01 for the first course. */
export function courseNumber(trackId: string): string {
  const index = TRACK_IDS.indexOf(trackId as TrackId);
  return index < 0 ? '--' : String(index + 1).padStart(2, '0');
}

export function courseLabel(trackId: TrackId): string {
  return `${courseNumber(trackId)} ${getTrack(trackId).def.name}`;
}

export const courseOptions = TRACK_IDS.map((id, index) => `<label class="course-option"><input type="radio" name="course" value="${id}" aria-label="${courseLabel(id)}"${index === 0 ? ' checked' : ''}><span aria-hidden="true">${courseNumber(id)}</span><i class="medal-badge" data-track="${id}" hidden aria-hidden="true"></i></label>`).join('');

const MODES: readonly { value: PlayMode; label: string }[] = [
  { value: 'race', label: 'レース' }, { value: 'gp', label: 'グランプリ' }, { value: 'timeattack', label: 'タイムアタック' },
];
const CPU_LABELS: Record<CpuLevel, string> = { easy: 'やさしい', normal: 'ふつう', hard: 'つよい' };
const radio = (cls: string, name: string, value: string, label: string, checked: boolean): string =>
  `<label class="${cls}"><input type="radio" name="${name}" value="${value}" aria-label="${label}"${checked ? ' checked' : ''}><span>${label}</span></label>`;

export const modeOptions = MODES.map(({ value, label }) => radio('mode-option', 'mode', value, label, value === 'race')).join('');
export function cupLabel(cup: Cup): string {
  return `${cup.name} ${courseNumber(cup.tracks[0])}–${courseNumber(cup.tracks[cup.tracks.length - 1])}`;
}
export const cupOptions = CUPS.map((cup, index) => radio('cup-option', 'cup', cup.id, cupLabel(cup), index === 0)
  .replace(/<\/label>$/, `<i class="trophy-badge" data-cup="${cup.id}" hidden aria-hidden="true"></i></label>`)).join('');
export const cpuOptions = CPU_LEVELS.map(level => radio('cpu-option', 'cpu', level, CPU_LABELS[level], level === 'normal')).join('');

/** Time-attack records show milliseconds, e.g. 1:02.345. */
export function formatPreciseTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export function formatResultTime(state: RaceState, kart: KartState): string {
  if (kart.finishTime !== null) return formatTime(kart.finishTime);
  return isRaceTimedOut(state) ? 'DNF · 未完走' : '走行中 · 推定順位';
}

/** DOM and 2D HUD only. The rendered world and simulation stay independent. */
export class GameUI {
  readonly canvas: HTMLCanvasElement;
  private readonly title: HTMLElement;
  /** Empty frame; the lobby UI mounts its own content here. */
  readonly lobby: HTMLElement;
  private readonly race: HTMLElement;
  private readonly results: HTMLElement;
  private readonly pause: HTMLElement;
  private readonly map: HTMLCanvasElement;
  private readonly mapContext: CanvasRenderingContext2D | null;
  private trackPath = new Path2D();
  private lanePaths: Path2D[] = [];
  private deckPath = new Path2D();
  private laneWidth = 5;
  private mapTrack: Track | null = null;
  private readonly refs: Record<string, HTMLElement> = {};
  private screen: Screen = 'title';
  private playMode: PlayMode = 'race';
  /** Online rooms may race without item boxes; the item HUD then stays hidden. */
  private itemsEnabled = true;
  private courseId: TrackId = TRACK_IDS[0];
  private courseMedals: Partial<Record<TrackId, TaMedal>> = {};
  private paused = false;
  private previousFocus: HTMLElement | null = null;
  private lastItem: ItemType | null | undefined;
  private lastMapTick = -1;
  private boostKind: keyof typeof BOOST_STATUS = 'dash';
  private mapScale = 1;
  private mapOffsetX = 0;
  private mapOffsetZ = 0;

  private inkMounted = false;
  /** Laps of the current race, for the final-lap banner (set by update). */
  private raceLaps = DEFAULT_LAPS;
  private knockoutTimer?: number;
  private announcedLap = 0;
  /** performance.now() deadline of the race banner; 0 = none. */
  private bannerUntil = 0;
  private lastThreatKey = '';
  /** Local kart's roulette presentation; decorative only, never fed back into the sim. */
  private readonly roulette = createRouletteView();
  /** Running 120 ms confirm animations; cancelled if reduced motion turns on mid-settle. */
  private settleAnims: Animation[] = [];
  private cancelConfetti: (() => void) | null = null;
  /** Running countdown / finish / row animations; cancelled if reduced motion turns on mid-run. */
  private motionAnims: Animation[] = [];
  private screenFlash: Animation | undefined;
  /** Last local rank drawn in the HUD; undefined until the first frame of a race, so that frame never pops. */
  private lastPosition?: number;
  private positionAnim: Animation | undefined;
  private positionDeltaTimer?: ReturnType<typeof setTimeout>;
  private lastOvertakeAt?: number;
  private readonly reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  /** Fired for the local kart only: one 'tick' per icon switch and one 'stop' when the item is revealed. */
  onRoulette: ((kind: 'tick' | 'stop') => void) | null = null;
  onOvertake?: (tookLead: boolean) => void;

  constructor(private readonly root: HTMLElement, private localKartId: number) {
    // Placeholder until setCourse(); the first registered course is the default selection.
    const initialCourse = getTrack(TRACK_IDS[0]).def.name;
    root.innerHTML = `
      <canvas id="game-canvas" tabindex="-1" aria-label="${initialCourse} を走る3Dカートレース"></canvas>
      <header class="topbar">
        <div class="wordmark"><span class="flag-mark" aria-hidden="true"></span><span>POCKET CIRCUIT<span class="wordmark-edition">THE LITTLE RACING CLUB</span></span></div>
        <div class="utility-buttons">
          <span id="autorun-badge" class="autorun-badge race-only solo-only" role="status" hidden><span class="autorun-dot" aria-hidden="true"></span>AUTO RUN</span>
          <button id="mute" class="utility-button sound-button" type="button" aria-label="サウンドをミュート" aria-pressed="false">${volume}<span id="sound-label">SOUND ON</span></button>
          <button id="pause-race" class="utility-button race-only" type="button" aria-label="一時停止">${pauseIcon}</button>
        </div>
      </header>

      <section id="title-screen" class="screen title-screen" aria-labelledby="game-title">
        <div class="title-content">
          <div class="eyebrow"><span class="live-dot"></span> SMALL KARTS. BIG ADVENTURES.</div>
          <h1 id="game-title">POCKET<br><span>CIRCUIT.</span></h1>
          <p class="title-tagline">曲がれ。風になれ。</p>
          <p class="title-description">丘を越えて、カーブを抜けて。<br>7台のライバルと、小さな冒険。</p>
          <div class="title-cta-row">
            <button id="start-race" class="primary-button start-button" type="button"><span>レースをはじめる</span>${arrow}</button>
            <button id="open-garage" type="button" class="utility-button garage-button">${garageIcon}<span>ガレージ</span></button>
          </div>
          <div class="title-setup-card">
            <fieldset id="kart-class-select" class="kart-class-select"><legend>KART</legend><div class="kart-class-options">${kartClassOptions}</div><div id="kart-class-bars" class="kart-class-bars" data-kart-class="balanced" aria-label="カート性能">${kartClassBarsHtml('balanced')}</div></fieldset>
            <div class="title-drive-settings">
              <fieldset id="race-variant" class="kart-class-select">
                <legend>ソロ設定</legend>
                <div class="kart-class-options">
                  ${radio('variant-option', 'speed-class', '150cc', '150cc', true)}
                  ${radio('variant-option', 'speed-class', '200cc', '200cc', false)}
                  <label class="variant-option"><input id="mirrored" type="checkbox" role="switch"><span>ミラー</span></label>
                </div>
              </fieldset>
              <label class="sens-setting touch-only"><span class="sens-name">ステア感度</span><input id="sens-title" class="sens-slider" type="range" min="1" max="5" step="1" value="3" aria-label="ステア感度（左: ゆるやか、右: 敏感）"><output class="sens-value">3</output></label>
              <label class="assist-setting"><span>ハンドルアシスト</span><input id="assist-title" type="checkbox" role="switch"><span class="assist-status" aria-hidden="true"></span></label>
              <label class="assist-setting"><span>自動アクセル</span><input id="auto-accel-title" type="checkbox" role="switch"><span class="assist-status" aria-hidden="true"></span></label>
              <label class="assist-setting solo-only"><span>オートラン（AI運転）</span><input id="autorun-title" type="checkbox" role="switch"><span class="assist-status" aria-hidden="true"></span></label>
              ${volumeSettings('title')}
            </div>
          </div>
          <div class="title-challenges">
            <form id="friend-ghost" class="challenge-panel">
              <label for="ghost-code">フレンドのゴースト対戦</label>
              <div class="ghost-controls">
                <input id="ghost-code" aria-describedby="ghost-status" placeholder="コードまたは共有URL" autocomplete="off" spellcheck="false">
                <button id="import-ghost" type="submit">読込</button>
                <button id="clear-ghost" type="button" hidden>クリア</button>
              </div>
              <p id="ghost-status" role="status"></p>
              <strong id="ghost-opponent"></strong>
            </form>
            <section id="daily-challenge" class="challenge-panel" aria-labelledby="daily-title">
              <div><strong id="daily-title">本日のデイリーチャレンジ</strong> <time id="daily-date"></time>
                <p id="daily-course"></p><p id="daily-best"></p>
              </div>
              <button type="button" id="start-daily" aria-describedby="daily-course">挑戦する</button>
            </section>
          </div>
          <p class="knockout-rules">サバイバル（最大${KNOCKOUT_LAPS}周） · 毎周、最下位が脱落</p>
          <div class="title-record"><span>PERSONAL BEST</span><strong id="title-best">まだ記録はありません</strong></div>
        </div>
        <aside class="title-help" aria-label="操作方法">
          <p class="help-heading">MAKE YOUR FIRST MOVE</p>
          <div class="keyboard-help"><p><span><kbd>WASD</kbd><span class="or-text">/</span><kbd>↑ ← ↓ →</kbd></span><span>走る・曲がる</span></p><p><kbd>SPACE</kbd><span>ドリフト</span></p><p><span><kbd>SHIFT</kbd><span class="or-text">/</span><kbd>E</kbd></span><span>アイテム</span></p><p><span><kbd>B</kbd><span class="or-text">/</span><kbd>C</kbd></span><span>うしろを見る</span></p><p class="gamepad-help"><span><kbd>PAD</kbd></span><span>Stick A/RT X RB/LB/Y START Back/L3/R3</span></p></div>
          <p class="touch-help">左手で曲がる。右手でドリフト。<br>アクセルは自動でも、手動でも。</p>
          <p class="drift-tip">ドリフトをためて、離すとターボ。</p>
        </aside>
        <footer class="course-strip"><div><span id="course-index" class="course-index">01</span><span><small>THE CIRCUIT</small><strong id="course-name">${initialCourse}</strong><span id="course-traits" class="course-traits"></span></span></div><div class="course-picker"><small aria-hidden="true">SELECT COURSE</small><div id="course-select" class="course-select" role="radiogroup" aria-label="コースを選ぶ">${courseOptions}</div><fieldset id="laps-select" class="laps-select"><legend>周回数</legend><div class="laps-options">${LAP_CHOICES.map(n => `<label class="laps-option"><input type="radio" name="solo-laps" value="${n}"${n === DEFAULT_LAPS ? ' checked' : ''}><span>${n} 周</span></label>`).join('')}</div></fieldset><div class="title-options"><fieldset id="mode-select" class="laps-select option-select"><legend>モード</legend><div class="laps-options">${modeOptions}${radio('knockout-option', 'mode', 'knockout', 'ノックアウト', false)}</div></fieldset><fieldset id="cup-select" class="laps-select option-select" hidden><legend>カップ</legend><div class="laps-options">${cupOptions}</div></fieldset><fieldset id="cpu-select" class="laps-select option-select"><legend>CPU</legend><div class="laps-options">${cpuOptions}</div></fieldset></div></div><div><small>ON THE GRID</small><strong>8 RACERS</strong></div><div><small>TO THE FINISH</small><strong id="title-laps">${DEFAULT_LAPS} LAPS</strong></div><span class="course-footnote">A FRESH LITTLE ESCAPE.</span></footer>
      </section>

      <section id="lobby-screen" class="screen lobby-screen" aria-label="ロビー" hidden></section>

      <section id="race-screen" class="screen race-screen" aria-label="レース" hidden>
        <p id="rear-view-badge" class="rear-view-badge" aria-hidden="true" hidden>REAR VIEW</p>
        <div id="screen-flash" class="screen-flash" aria-hidden="true"></div>
        <div class="race-position" aria-label="順位とラップ"><div id="position-group" class="position-group"><span class="hud-eyebrow">POSITION</span><div><strong id="position-value">8</strong><span class="position-detail"><span id="position-total" class="position-total">/ 8</span><span id="position-delta" class="position-delta" aria-hidden="true" hidden></span></span></div></div><div class="lap-group"><span class="hud-eyebrow">LAP</span><strong><span id="lap-value">1</span><span id="lap-total" class="lap-total"> / ${DEFAULT_LAPS}</span></strong></div></div>
        <div class="knockout-hud">
          <strong id="knockout-alive"></strong>
          <p id="knockout-danger" role="status" aria-live="polite"></p>
        </div>
        <div class="race-times"><div><span>TOTAL</span><strong id="total-time">00:00.00</strong></div><div><span>LAP</span><strong id="lap-time">00:00.00</strong></div><div class="best-lap-line"><span>BEST LAP</span><strong id="best-lap">—</strong></div></div>
        <div id="item-display" class="item-display"><div id="item-hud-icon" class="item-icon">${emptyItem}</div><div><span class="hud-eyebrow">YOUR ITEM</span><strong id="item-name">ボックスを取ろう</strong><span class="item-key"><kbd>SHIFT</kbd> / <kbd>E</kbd> で使う</span></div></div>
        <div id="countdown-display" class="countdown-display" role="status" aria-live="polite" hidden>3</div>
        <div class="race-notices"><p id="finish-countdown" class="finish-countdown" role="timer" hidden></p><p id="wrong-way" class="wrong-way" role="status" hidden>↶ 逆走しています</p><p id="wind-notice" class="race-status wind-notice" role="status" hidden></p><p id="race-status" class="race-status" hidden></p><p id="net-status" class="race-status" role="status" hidden></p></div>
        <p id="race-banner" class="race-banner" role="status" hidden></p>
        <p id="ta-delta" class="ta-delta" role="status" aria-label="ゴーストとの差" hidden></p>
        <p id="rear-threat" class="rear-threat-badge" role="status" hidden></p>
        <p id="item-announce" class="item-announce" role="status" aria-live="polite"></p>
        <div id="speed-display" class="speed-display" data-boosting="false"><strong id="speed-value">0</strong><span>km/h</span><div id="drift-meter" class="drift-meter" data-stage="0"><div class="drift-meter-label"><span id="drift-label">MINI TURBO</span><span class="drift-levels">Ⅰ / Ⅱ</span></div><div class="drift-track"><div id="drift-fill" class="drift-fill"></div><i class="drift-threshold"></i></div></div></div>
        <div class="minimap"><span class="map-heading"><span id="minimap-course">${initialCourse}</span><b id="speed-badge" hidden>200cc</b><b id="mirror-badge" hidden>MIRROR</b></span><canvas id="minimap-canvas" width="360" height="256" aria-label="コース全体図。明るい枠のマーカーがあなたです。"></canvas><span class="map-you"><i></i>YOU</span></div>
        <div class="touch-controls" aria-label="タッチ操作">
          <div class="steering-area"><div class="steering-options"><button id="auto-accelerate" class="auto-button" type="button" aria-pressed="false"><span class="auto-indicator"></span>自動アクセル</button><button id="rear-view" class="auto-button rear-view-button" type="button" aria-label="長押ししている間、うしろを見る">うしろ</button></div><div id="steering-pad" class="steering-pad" aria-label="左右にドラッグしてハンドル操作"><span class="steering-label">STEER</span><span class="steering-arrow left">‹</span><span class="steering-arrow right">›</span><div id="steering-knob" class="steering-knob"><span></span></div></div></div>
          <div class="touch-actions"><button id="accelerate" class="touch-button accelerate-button" type="button" aria-label="アクセルを踏む">${icon('<path d="m6 14 6-6 6 6m-12 5 6-6 6 6"/>')}<span>アクセル</span></button><button id="brake" class="touch-button brake-button" type="button" aria-label="ブレーキを踏む">${icon('<path d="M6 8h12M6 15h12"/>')}<span>ブレーキ</span></button><button id="drift" class="touch-button drift-button" type="button" aria-label="長押ししてドリフト。離すとミニターボ">${driftIcon}<span>ドリフト</span></button><button id="use-item" class="touch-button item-button" type="button" aria-label="所持アイテムを使う"><span id="item-button-icon">${emptyItem}</span><span id="item-button-name">ITEM</span></button></div>
        </div>
      </section>

      <p id="knockout-banner" role="status" aria-live="polite" aria-atomic="true"></p>
      <section id="results-screen" class="screen results-screen" aria-labelledby="results-heading" hidden>
        <div id="finish-screen" class="results-content">
          <div class="results-heading-row"><div><span id="results-course" class="eyebrow">${initialCourse} · ${DEFAULT_LAPS} LAPS</span><h2 id="results-heading">FINISH!</h2></div><span id="result-position" class="result-position">1<span>位</span></span></div>
          <div class="finish-summary"><div><span>YOUR TIME</span><strong id="finish-time">00:00.00</strong></div><span id="new-record" class="record-badge" hidden>NEW BEST!</span><div id="ta-medal" class="ta-medal" data-medal="" hidden><span id="ta-medal-badge" class="ta-medal-badge"></span><div><strong id="ta-medal-name">NO MEDAL</strong><small id="ta-medal-next"></small></div></div><span id="best-lap-record" class="record-badge" hidden>BEST LAP!</span><div class="finish-best"><span>PERSONAL BEST</span><strong id="finish-best">—</strong></div></div>
          <ol id="leaderboard" class="leaderboard" aria-label="レース順位"></ol>
          <p id="result-laps" class="result-laps"></p>
          <strong id="daily-badge" hidden></strong>
          <div class="result-actions"><button id="retry-race" class="primary-button" type="button"><span id="retry-label">もう一度走る</span>${arrow}</button><button id="watch-replay" class="secondary-button" type="button" hidden>リプレイ</button><button id="share-ghost" class="secondary-button" type="button" hidden>ゴースト共有</button><button id="back-title" class="secondary-button" type="button">タイトルへ</button></div>
          <p id="share-status" role="status"></p>
          <input id="share-fallback" readonly hidden aria-label="ゴースト共有データ" aria-describedby="share-status">
        </div>
      </section>

      <section id="pause-dialog" class="modal-overlay" hidden><div class="pause-content" role="dialog" aria-modal="true" aria-labelledby="pause-heading"><span id="pause-eyebrow" class="eyebrow">TAKE A BREATHER</span><h2 id="pause-heading">ひとやすみ。</h2><p id="pause-message">レースはここで待っています。</p><label class="sens-setting touch-only"><span class="sens-name">ステア感度</span><input id="sens-pause" class="sens-slider" type="range" min="1" max="5" step="1" value="3" aria-label="ステア感度（左: ゆるやか、右: 敏感）"><output class="sens-value">3</output></label><label class="assist-setting"><span>ハンドルアシスト</span><input id="assist-pause" type="checkbox" role="switch"><span class="assist-status" aria-hidden="true"></span></label><label class="assist-setting"><span>自動アクセル</span><input id="auto-accel-pause" type="checkbox" role="switch"><span class="assist-status" aria-hidden="true"></span></label>
        ${volumeSettings('pause')}
        <div class="quality-setting">
          <label for="quality-pause">画質</label>
          <select id="quality-pause"><option value="auto">自動</option><option value="high">高画質</option><option value="low">軽量</option></select>
        </div>
        <button id="resume-race" class="primary-button" type="button"><span id="resume-label">レースをつづける</span>${arrow}</button><button id="quit-race" class="secondary-button" type="button">タイトルへ戻る</button><span class="pause-shortcut"><kbd>ESC</kbd> / <kbd>START</kbd> で<span id="pause-shortcut-label">再開</span></span></div></section>
      <section id="net-dialog" class="modal-overlay error-overlay" hidden><div class="pause-content" role="alertdialog" aria-modal="true" aria-labelledby="net-heading"><span class="eyebrow">CONNECTION LOST</span><h2 id="net-heading">接続が切れました</h2><p id="net-message"></p><button id="net-dialog-ok" class="primary-button" type="button">タイトルへ戻る</button></div></section>
      <p id="host-notice" class="host-notice" role="note" hidden>ホスト中 · この画面を閉じたり切り替えたりしないでください</p>
      <section id="error-dialog" class="modal-overlay error-overlay" hidden><div class="pause-content" role="alertdialog" aria-modal="true" aria-labelledby="error-heading"><span class="eyebrow">A SMALL PIT STOP</span><h2 id="error-heading">スタートできませんでした</h2><p id="error-message"></p><button id="reload-page" class="primary-button" type="button">ページを再読み込み</button></div></section>
    `;
    this.canvas = this.get<HTMLCanvasElement>('game-canvas');
    this.title = this.get('title-screen');
    this.lobby = this.get('lobby-screen');
    this.race = this.get('race-screen');
    this.results = this.get('results-screen');
    this.pause = this.get('pause-dialog');
    this.map = this.get<HTMLCanvasElement>('minimap-canvas');
    this.mapContext = this.map.getContext('2d');
    this.pause.addEventListener('keydown', (event) => this.trapFocus(event));
    this.root.addEventListener('mousedown', (event) => {
      if (this.isPlaying() && event.target instanceof Element && event.target.closest('button')) {
        event.preventDefault();
      }
    });
    this.root.addEventListener('click', (event) => {
      if (this.isPlaying() && event.target instanceof Element && event.target.closest('button')) {
        this.canvas.focus({ preventScroll: true });
      }
    });
    this.reducedMotion?.addEventListener?.('change', () => { if (this.reducedMotion?.matches) this.stopMotion(); });
    this.show('title');
  }

  /** Reduced motion switched on mid-run: stop every running decorative animation and the confetti. */
  private stopMotion(): void {
    this.screenFlash?.cancel();
    this.screenFlash = undefined;
    this.positionAnim?.cancel();
    this.positionAnim = undefined;
    for (const anim of [...(this.motionAnims ?? []), ...this.settleAnims]) anim.cancel();
    this.motionAnims = [];
    this.settleAnims = [];
    this.cancelConfetti?.();
    this.cancelConfetti = null;
  }

  private play(element: HTMLElement | undefined, keyframes: Keyframe[], options: KeyframeAnimationOptions): void {
    const anim = element?.animate?.(keyframes, options);
    if (anim) this.motionAnims.push(anim);
  }

  flashScreen(color: string, intensity: number): void {
    if (this.reducedMotion?.matches || !Number.isFinite(intensity) || intensity <= 0) return;
    const overlay = this.get('screen-flash');
    this.screenFlash?.cancel();
    overlay.style.backgroundColor = color;
    this.screenFlash = overlay.animate?.([{ opacity: Math.min(1, intensity) }, { opacity: 0 }],
      { duration: 260, easing: 'ease-out' });
  }

  setDaily(day: DailyChallenge, result: DailyCompletion | null): void {
    this.text('daily-date', day.dateKey);
    this.text('daily-course', `${getTrack(day.trackId).def.name} · ${KART_CLASS_LABELS[day.kartClass]} · ${day.laps}周`);
    this.text('daily-best', result
      ? `${result.medal ? MEDAL_LABELS[result.medal] : '完走'} · BEST ${formatPreciseTime(result.time)}`
      : `未挑戦 · BRONZE ${formatPreciseTime(day.targets.bronze)}`);
  }

  setFriendStatus(message: string, error = false): void {
    this.text('ghost-status', message);
    const input = this.get<HTMLInputElement>('ghost-code');
    input.setAttribute('aria-invalid', String(error));
    if (!error) input.value = '';
  }

  setOpponent(description: string): void {
    this.text('ghost-opponent', description);
    this.get('clear-ghost').hidden = !description;
  }

  setChallengeResult(canShare: boolean, badge = ''): void {
    this.get('daily-badge').hidden = !badge;
    this.text('daily-badge', badge);
    this.get('share-ghost').hidden = !canShare;
    this.setShareStatus('');
  }

  setShareStatus(message: string, fallback = '', pending = false): void {
    this.text('share-status', message);
    this.get<HTMLButtonElement>('share-ghost').disabled = pending;
    const input = this.get<HTMLInputElement>('share-fallback');
    input.hidden = !fallback;
    input.value = fallback;
    if (fallback) { input.focus(); input.select(); }
  }

  setReplayAvailable(available: boolean): void {
    this.get('watch-replay').hidden = !available;
  }

  show(screen: Screen): void {
    const returningFromReplay = this.screen === 'replay';
    const returningFromGarage = this.screen === 'garage';
    if (screen === 'race' || this.screen === 'race') {
      this.resetPosition();
      this.boostKind = 'dash';
    }
    this.screenFlash?.cancel();
    this.screenFlash = undefined;
    if (screen !== 'race') updateInkOverlay(0);
    if (screen !== 'results') { this.cancelConfetti?.(); this.cancelConfetti = null; }
    if (screen !== 'results' && this.announcedLap) {
      window.clearTimeout(this.knockoutTimer);
      this.text('knockout-banner', '');
      this.announcedLap = 0;
    }
    this.screen = screen;
    this.root.dataset.screen = screen;
    this.setBackgroundResolution(screen);
    this.title.hidden = screen !== 'title';
    this.lobby.hidden = screen !== 'lobby';
    this.race.hidden = screen !== 'race';
    this.results.hidden = screen !== 'results';
    this.setPaused(false);
    if (screen === 'race') {
      this.lastItem = undefined;
      this.lastMapTick = -1;
      this.resetRoulette();
      this.get('countdown-display').dataset.count = '';
      this.bannerUntil = 0;
      this.lastThreatKey = '';
      this.get('race-banner').hidden = true;
      this.get('rear-threat').hidden = true;
      this.get('ta-delta').hidden = true;
      this.canvas.focus({ preventScroll: true });
    } else if (screen === 'title' || screen === 'results') {
      requestAnimationFrame(() => {
        if (this.screen === screen && !this.paused && this.get('error-dialog').hidden) {
          const retry = this.get('retry-race').hidden ? 'back-title' : 'retry-race';
          this.get(screen === 'title' ? (returningFromGarage ? 'open-garage' : 'start-race') : returningFromReplay ? 'watch-replay' : retry).focus({ preventScroll: true });
        }
      });
    }
  }

  /** GameRenderer sizes its drawing buffer from clientWidth/clientHeight.
   * Upscale a half-size title canvas; all interactive screens retain full size.
   * The DOM overlay stays at native resolution and the race renderer is unchanged. */
  private setBackgroundResolution(screen: Screen): void {
    const compact = screen === 'title';
    const width = compact ? '50%' : '';
    if (this.canvas.style.width === width) return;
    this.canvas.style.width = width;
    this.canvas.style.height = width;
    this.canvas.style.transformOrigin = compact ? 'top left' : '';
    this.canvas.style.transform = compact ? 'scale(2)' : '';
    // Also covers return-to-title; subsequent browser resizes use the same CSS dimensions.
    window.dispatchEvent(new Event('resize'));
  }

  /** Online play relabels pause as a leave confirmation and result actions as lobby/room actions. */
  /**
   * Feed every stepped (host/offline) or received (guest) event batch, like AudioEngine.playEvents.
   * The start dash is latched from its GO event, not inferred from boostTime: guest views mix predicted
   * timers with host time and quantized snapshots.
   */
  noteEvents(events: readonly RaceEvent[]): void {
    for (const event of events) {
      if (event.type !== 'boost' || event.kartId !== this.localKartId) continue;
      switch (event.value) {
        case 2: this.boostKind = 'rocket'; break;
        case 3: this.boostKind = 'trick'; break;
        case 4: this.boostKind = 'slipstream'; break;
        default: this.boostKind = 'dash';
      }
    }
    const banner = bannerForEvents(events, this.localKartId, this.raceLaps);
    if (banner) this.showBanner(banner.text, banner.ms);
  }

  /** Lightweight DOM banner (final lap / trick boost / slipstream); static under reduced motion. */
  private showBanner(text: string, ms: number): void {
    const banner = this.get('race-banner');
    banner.hidden = false;
    banner.textContent = text;
    // Restart the pop animation for back-to-back banners.
    banner.classList.remove('is-pop');
    void banner.offsetWidth;
    banner.classList.toggle('is-pop', true);
    this.bannerUntil = performance.now() + ms;
  }

  /** Time attack: live gap to the ghost (negative = ahead); null hides it. */
  setTaDelta(deltaSec: number | null): void {
    const el = this.get('ta-delta');
    setHidden(el, deltaSec === null);
    if (deltaSec === null) return;
    this.text('ta-delta', formatTaDelta(deltaSec));
    const tone = taDeltaTone(deltaSec);
    if (el.dataset.tone !== tone) el.dataset.tone = tone;
  }

  private updateRearThreat(state: RaceState): void {
    const badge = this.get('rear-threat');
    const threat = detectRearThreat(state, this.localKartId, this.mirrored);
    setHidden(badge, threat === null);
    if (!threat) { this.lastThreatKey = ''; return; }
    const urgent = threat.urgency > REAR_WARN_FLASH;
    const key = `${threat.kind}:${urgent}:${threat.direction}`;
    if (key === this.lastThreatKey) return;
    this.lastThreatKey = key;
    badge.textContent = `${rearThreatLabel(threat.kind)}${threat.direction}`;
    badge.classList.toggle('is-urgent', urgent);
  }

  setMode(mode: Mode, localKartId = 0): void {
    this.localKartId = localKartId;
    this.lastItem = undefined;
    this.lastMapTick = -1;
    this.resetPosition();
    this.boostKind = 'dash';
    this.resetRoulette();
    this.root.dataset.mode = mode;
    const online = mode !== 'solo';
    this.text('pause-eyebrow', online ? 'ONLINE RACE' : 'TAKE A BREATHER');
    this.text('pause-heading', online ? 'レースを退出しますか？' : 'ひとやすみ。');
    this.text('pause-message', mode === 'host' ? 'レースは止まりません。退出するとルームが閉じ、全員のレースが終わります。'
      : mode === 'guest' ? 'レースは止まりません。退出すると、あなたのカートは CPU が走らせます。' : 'レースはここで待っています。');
    this.text('resume-label', online ? 'レースにもどる' : 'レースをつづける');
    this.text('quit-race', online ? '退出する' : 'タイトルへ戻る');
    this.text('pause-shortcut-label', online ? 'もどる' : '再開');
    this.text('retry-label', mode === 'host' ? '再戦（ロビーへ）' : this.retryLabel());
    this.get('retry-race').hidden = mode === 'guest';
    this.text('back-title', mode === 'host' ? 'ルームを閉じる' : mode === 'guest' ? '退出する' : 'タイトルへ');
    this.get('host-notice').hidden = mode !== 'host';
    this.setNetStatus(null);
  }

  private retryLabel(): string {
    return this.playMode === 'gp' ? '順位表へ' : 'もう一度走る';
  }

  /** Title, HUD and result variants for the selected mode. */
  setPlayMode(mode: PlayMode): void {
    this.playMode = mode;
    this.root.dataset.playMode = mode;
    this.get('cup-select').hidden = mode !== 'gp';
    this.get('course-select').hidden = mode === 'gp';
    this.get('cpu-select').hidden = mode === 'timeattack';
    this.get('position-group').hidden = mode === 'timeattack';
    this.get('item-display').hidden = mode === 'timeattack' || !this.itemsEnabled;
    if (this.root.dataset.mode !== 'host') this.text('retry-label', this.retryLabel());
    if (mode === 'gp') this.showCupStrip(this.get('cup-select').querySelector<HTMLInputElement>('input:checked')?.value);
    else this.showCourseStrip(this.courseId);
    this.renderCourseMedals();
  }

  setVariantSelection({ speedClass, mirrored }: RaceVariant): void {
    for (const input of this.get('race-variant').querySelectorAll<HTMLInputElement>('input[name="speed-class"]')) {
      input.checked = input.value === (speedClass ?? '150cc');
    }
    this.get<HTMLInputElement>('mirrored').checked = !!mirrored;
  }

  private mirrored = false;

  setRaceVariant({ speedClass, mirrored }: RaceVariant): void {
    this.mirrored = !!mirrored;
    this.root.classList.toggle('mirrored-race', this.mirrored);
    this.get('speed-badge').hidden = speedClass !== '200cc';
    this.get('mirror-badge').hidden = !mirrored;
  }

  /** Title kart class: radio state and the four mini stat bars. Unknown values read as balanced. */
  setKartClass(kartClass: KartClass): void {
    const value: KartClass = isKartClass(kartClass) ? kartClass : 'balanced';
    for (const input of this.get('kart-class-select').querySelectorAll<HTMLInputElement>('input')) input.checked = input.value === value;
    const bars = this.get('kart-class-bars');
    bars.innerHTML = kartClassBarsHtml(value);
    bars.dataset.kartClass = value;
  }

  /** GP cup buttons: the trophy earned at `level` (gold / silver / bronze); malformed data shows nothing. */
  setCupTrophies(trophies: Readonly<Record<string, Partial<Record<CpuLevel, number>> | undefined>> | null | undefined, level: CpuLevel): void {
    const table = trophies && typeof trophies === 'object' ? trophies : {};
    for (const badge of this.get('cup-select').querySelectorAll<HTMLElement>('.trophy-badge')) {
      const cupId = badge.dataset?.cup ?? '';
      const cup = CUPS.find(candidate => candidate.id === cupId);
      const byLevel = Object.prototype.hasOwnProperty.call(table, cupId) ? table[cupId] : undefined;
      const rank = byLevel && typeof byLevel === 'object' && Object.prototype.hasOwnProperty.call(byLevel, level) ? byLevel[level] : undefined;
      const valid = rank === 1 || rank === 2 || rank === 3 ? rank : null;
      badge.hidden = valid === null;
      badge.innerHTML = valid === null ? '' : trophyBadgeSvg(valid);
      if (valid === null) delete badge.dataset.rank;
      else badge.dataset.rank = String(valid);
      badge.title = valid === null ? '' : TROPHY_LABELS[valid];
      if (cup) {
        badge.parentElement?.querySelector('input')?.setAttribute('aria-label',
          valid === null ? cupLabel(cup) : `${cupLabel(cup)} ${TROPHY_LABELS[valid]}`);
      }
    }
  }

  /** Time-attack course buttons: best medal per course; only visible in time-attack mode. */
  setCourseMedals(medals: Partial<Record<TrackId, TaMedal>> | null | undefined): void {
    this.courseMedals = medals && typeof medals === 'object' ? medals : {};
    this.renderCourseMedals();
  }

  private renderCourseMedals(): void {
    const active = this.playMode === 'timeattack';
    for (const badge of this.get('course-select').querySelectorAll<HTMLElement>('.medal-badge')) {
      const trackId = badge.dataset?.track as TrackId | undefined;
      if (!trackId) continue;
      const raw = Object.prototype.hasOwnProperty.call(this.courseMedals, trackId) ? this.courseMedals[trackId] : undefined;
      const medal = raw === 'gold' || raw === 'silver' || raw === 'bronze' ? raw : null;
      const shown = active && medal !== null;
      badge.hidden = !shown;
      badge.innerHTML = shown ? medalBadgeSvg(medal) : '';
      if (shown) badge.dataset.medal = medal;
      else delete badge.dataset.medal;
      badge.title = shown ? MEDAL_LABELS[medal] : '';
      badge.parentElement?.querySelector('input')?.setAttribute('aria-label',
        shown ? `${courseLabel(trackId)} ${MEDAL_LABELS[medal]}メダル` : courseLabel(trackId));
    }
  }

  /** Results medal block: the medal the best time earns and the next target (time attack only). */
  private showMedalResult(state: RaceState, best: number | null, timeAttack: boolean): void {
    const box = this.get('ta-medal');
    box.hidden = !timeAttack;
    if (!timeAttack) return;
    const medal = evaluateTaMedal(state.trackId, state.laps, best, state.speedClass);
    const next = nextMedalTarget(state.trackId, state.laps, best, state.speedClass);
    box.dataset.medal = medal ?? '';
    this.get('ta-medal-badge').innerHTML = medal ? medalBadgeSvg(medal) : '';
    this.text('ta-medal-name', medal ? MEDAL_LABELS[medal] : 'NO MEDAL');
    this.text('ta-medal-next', next ? `NEXT · ${MEDAL_LABELS[next.medal]} ${formatPreciseTime(next.time)}` : medal ? '全メダル獲得！' : '');
  }

  /** false hides the item HUD (no boxes, so no roulette); solo always restores true. */
  setItems(enabled: boolean): void {
    this.itemsEnabled = enabled;
    this.get('item-display').hidden = this.playMode === 'timeattack' || !enabled;
  }

  setCpuLevel(level: CpuLevel): void {
    for (const input of this.get('cpu-select').querySelectorAll<HTMLInputElement>('input')) input.checked = input.value === level;
  }

  setCup(cupId: string): void {
    for (const input of this.get('cup-select').querySelectorAll<HTMLInputElement>('input')) input.checked = input.value === cupId;
    if (this.playMode === 'gp') this.showCupStrip(cupId);
  }

  private showCupStrip(cupId: string | undefined): void {
    const cup = CUPS.find(candidate => candidate.id === cupId) ?? CUPS[0];
    this.text('course-index', 'GP');
    this.text('course-name', `${cup.name} · ${cup.tracks.length} RACES`);
    this.text('course-traits', cup.tracks.map(id => getTrack(id).def.name).join(' → '));
  }

  private showCourseStrip(trackId: TrackId): void {
    this.text('course-index', courseNumber(trackId));
    this.text('course-name', getTrack(trackId).def.name);
    const meta = COURSE_META[trackId];
    this.text('course-traits', `${meta.tags.join(' · ')} — ${meta.summary}`);
  }

  /** Time-attack personal best on the title: total and best lap. */
  setTimeAttackBest(total: number | null, bestLap: number | null): void {
    this.text('title-best', total === null ? 'まだ記録はありません'
      : `BEST ${formatPreciseTime(total)}${bestLap === null ? '' : ` · LAP ${formatPreciseTime(bestLap)}`}`);
  }

  /** Guest-only connection notice inside the race HUD, e.g. a stalled host. */
  setNetStatus(message: string | null): void {
    this.get('net-status').hidden = message === null;
    this.text('net-status', message ?? '');
  }

  showDisconnected(message: string): void {
    this.setPaused(false);
    this.text('net-message', message);
    this.get('net-dialog').hidden = false;
    this.get('net-dialog-ok').focus({ preventScroll: true });
  }

  hideDisconnected(): void {
    this.get('net-dialog').hidden = true;
  }

  setRearView(active: boolean): void {
    const badge = this.get('rear-view-badge');
    if (badge.hidden === active) badge.hidden = !active;
  }

  setPaused(paused: boolean): void {
    const wasPaused = this.paused;
    this.paused = paused;
    this.pause.hidden = !paused;
    this.race.inert = paused;
    this.get('pause-race').setAttribute('aria-expanded', String(paused));
    this.root.classList.toggle('is-paused', paused);
    if (paused) {
      this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.get('resume-race').focus({ preventScroll: true });
    } else if (wasPaused && this.screen === 'race') {
      (this.previousFocus ?? this.canvas).focus({ preventScroll: true });
    }
  }

  private updateKnockout(ko: KnockoutState, state: RaceState): void {
    this.text('knockout-alive', `生存 ${ko.alive.size}/${state.karts.length}`);
    const danger = state.phase === 'racing' && isDangerZone(ko, state, this.localKartId);
    this.text('knockout-danger', danger ? '最下位・脱落圏' : '');
    const event = ko.latestEvent;
    if (!event || event.lap === this.announcedLap) return;
    this.announcedLap = event.lap;
    this.text('knockout-banner', `LAP ${event.lap} 脱落: ${event.name}`);
    window.clearTimeout(this.knockoutTimer);
    this.knockoutTimer = window.setTimeout(() => this.text('knockout-banner', ''), 3000);
  }

  private resetPosition(): void {
    this.positionAnim?.cancel();
    this.positionAnim = undefined;
    this.lastPosition = undefined;
    this.resetPositionDelta();
  }

  private hidePositionDelta(): void {
    clearTimeout(this.positionDeltaTimer);
    this.positionDeltaTimer = undefined;
    const delta = this.get('position-delta');
    delta.hidden = true;
    delta.textContent = '';
    delete delta.dataset.trend;
  }

  private resetPositionDelta(): void {
    if (this.positionDeltaTimer !== undefined) this.hidePositionDelta();
    this.lastOvertakeAt = undefined;
  }

  /** Marks the leader and pops the rank once per change; nothing is written while the rank holds. */
  private updatePosition(position: number, showDelta: boolean): void {
    if (!showDelta) this.resetPositionDelta();
    const previous = this.lastPosition;
    if (previous === position) return;
    this.lastPosition = position;
    const value = this.get('position-value');
    value.dataset.leader = String(position === 1);
    if (previous === undefined) return;
    if (showDelta) this.showPositionDelta(previous, position);
    if (this.reducedMotion?.matches ?? false) return;
    this.positionAnim?.cancel();
    this.positionAnim = value.animate?.([{ transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: POSITION_POP_MS, easing: 'ease-out' });
  }

  private showPositionDelta(previous: number, position: number): void {
    const gained = previous - position;
    const tookLead = position === 1;
    const delta = this.get('position-delta');
    delta.dataset.trend = tookLead ? 'lead' : gained > 0 ? 'up' : 'down';
    delta.textContent = tookLead ? '▲ 1ST!' : gained > 0 ? `▲ +${gained}` : `▼ ${gained}`;
    delta.hidden = false;
    clearTimeout(this.positionDeltaTimer);
    this.positionDeltaTimer = setTimeout(() => this.hidePositionDelta(), gained > 0 ? 1100 : 900);
    if (gained <= 0) return;
    const now = performance.now();
    if (this.lastOvertakeAt !== undefined && now - this.lastOvertakeAt < OVERTAKE_COOLDOWN_MS) return;
    this.lastOvertakeAt = now;
    this.onOvertake?.(tookLead);
  }

  private driftFill?: number;

  update(state: RaceState, ko?: KnockoutState | null): void {
    const player = state.karts.find((kart) => kart.id === this.localKartId);
    if (!this.inkMounted) {
      createInkOverlay(this.root);
      this.inkMounted = true;
    }
    updateInkOverlay(player?.effects.inkTime ?? 0);
    if (!player) {
      this.resetPosition();
      return;
    }
    this.raceLaps = state.laps;
    if (this.bannerUntil > 0 && performance.now() >= this.bannerUntil) {
      this.bannerUntil = 0;
      this.get('race-banner').hidden = true;
    }
    this.updateRearThreat(state);
    this.setCourseLabels(state.trackId);
    if (ko) this.updateKnockout(ko, state);
    const active = ko ? { ...state, karts: state.karts.filter(kart => ko.alive.has(kart.id)) } : state;
    const position = ko?.finished && ko.latestEvent?.kartId === player.id
      ? ko.latestEvent.rank : getRank(active, this.localKartId);
    this.text('position-value', String(position));
    this.updatePosition(position, this.screen === 'race' && state.phase === 'racing' && state.time > 1.5 && state.karts.length > 1);
    this.text('position-total', `/ ${Math.max(active.karts.length, position)}`);
    this.text('lap-value', String(Math.min(state.laps, player.lap + 1)));
    this.text('lap-total', ` / ${state.laps}`);
    this.text('total-time', formatTime(player.finishTime ?? state.time));
    this.text('lap-time', formatTime(Math.max(0, state.time - player.lapStartTime)));
    this.text('best-lap', player.lapTimes.length > 0 ? formatTime(Math.min(...player.lapTimes)) : '—');
    this.text('speed-value', String(Math.round(Math.abs(player.speed) * 3.6)));

    const countdown = this.get('countdown-display');
    const counting = state.phase === 'countdown';
    setHidden(countdown, !counting && !(state.phase === 'racing' && state.time < 0.8));
    const countText = counting ? String(Math.min(3, Math.max(1, Math.ceil(state.countdown)))) : 'GO!';
    this.text('countdown-display', countText);
    countdown.classList.toggle('is-go', !counting);
    this.stepCountdown(countdown, counting ? countText : 'go');
    const remaining = ko ? null : getFinishTimeRemaining(state);
    setHidden(this.get('finish-countdown'), remaining === null || state.phase !== 'racing');
    this.text('finish-countdown', remaining === null ? '' : `レース終了まで ${Math.ceil(remaining)}秒`);
    setHidden(this.get('wrong-way'), !player.wrongWay && player.lapValid);
    this.text('wrong-way', player.wrongWay ? '↶ 逆走しています' : 'コースアウト · この周回は無効です');
    const wind = state.phase === 'racing' ? windAt(getTrack(state.trackId), state.time) : 0;
    const windNotice = this.get('wind-notice');
    setHidden(windNotice, Math.abs(wind) < 0.45);
    if (!windNotice.hidden) this.text('wind-notice', wind > 0 ? 'CROSSWIND ⇢' : '⇠ CROSSWIND');
    const status = this.get('race-status');
    // Countdown boostTime is the start-dash hold accumulator, not a boost.
    const boosting = state.phase === 'racing' && player.boostTime > 0;
    setHidden(status, player.spinTime <= 0 && !boosting);
    // A guest can receive the start-dash event while its snapshot still shows late countdown.
    const pendingRocket = counting && state.tick >= 120 && this.boostKind === 'rocket';
    if ((!boosting && !pendingRocket) || (this.boostKind === 'rocket' && state.time > 1)) this.boostKind = 'dash';
    const boostStatus = BOOST_STATUS[this.boostKind];
    this.text('race-status', player.spinTime > 0 ? 'SPIN!' : boostStatus.label);
    const statusType = player.spinTime > 0 ? 'spin' : boostStatus.type;
    if (status.dataset.type !== statusType) status.dataset.type = statusType;
    const speedPanel = this.get('speed-display');
    const boostState = String(boosting);
    if (speedPanel.dataset.boosting !== boostState) speedPanel.dataset.boosting = boostState;

    const stage = player.driftTime >= 1.5 ? 2 : player.driftTime >= 0.65 ? 1 : 0;
    const meter = this.get('drift-meter');
    const driftStage = String(stage);
    if (meter.dataset.stage !== driftStage) meter.dataset.stage = driftStage;
    meter.classList.toggle('is-drifting', player.driftTime > 0);
    const driftFill = Math.min(1, player.driftTime / 1.5);
    if (this.driftFill !== driftFill) {
      this.get('drift-fill').style.transform = `scaleX(${driftFill})`;
      this.driftFill = driftFill;
    }
    this.text('drift-label', stage === 2 ? 'TURBO Ⅱ READY' : stage === 1 ? 'TURBO Ⅰ READY' : 'MINI TURBO');

    this.updateItem(player);
    if (state.tick !== this.lastMapTick && (state.tick % 4 === 0 || this.lastMapTick < 0)) {
      this.lastMapTick = state.tick;
      this.drawMap(active);
    }
  }

  /** Tags the countdown with 3/2/1/go and plays the 280 ms pop (digits) or 160 ms flash (GO) once per change. */
  private stepCountdown(countdown: HTMLElement, count: string): void {
    if (countdown.dataset.count === count) return;
    countdown.dataset.count = count;
    if (countdown.hidden || (this.reducedMotion?.matches ?? false)) return;
    const go = count === 'go';
    this.play(countdown, go
      ? [{ transform: 'translate(-50%, -50%) scale(1.25)', filter: 'brightness(2.4)' }, { transform: 'translate(-50%, -50%) scale(1)', filter: 'brightness(1)' }]
      : [{ transform: 'translate(-50%, -50%) scale(1.8)', opacity: 0 }, { transform: 'translate(-50%, -50%) scale(1)', opacity: 1 }],
    { duration: go ? GO_FLASH_MS : COUNTDOWN_POP_MS, easing: 'ease-out' });
  }

  /** HUD item slot and touch ITEM button, including the local kart's item roulette. */
  private updateItem(player: KartState): void {
    const remaining = player.item ? player.effects.rouletteTime : 0;
    const reduced = this.reducedMotion?.matches ?? false;
    if (reduced && (this.settleAnims.length || this.motionAnims?.length || this.cancelConfetti)) this.stopMotion();
    const step = stepRoulette(this.roulette, remaining, reduced, ROULETTE_TIME);
    const art = rouletteStripHtml(this.roulette, player.item);
    if (step === 'start') {
      this.lastItem = undefined;
      this.text('item-announce', '');
      this.text('item-name', 'ルーレット中…');
      this.text('item-button-name', 'STOP');
      this.setItemArt(art, true);
      this.setRolling(true);
      const button = this.get<HTMLButtonElement>('use-item');
      button.disabled = false;
      button.setAttribute('aria-label', 'ルーレットを止める');
    } else if (step === 'switch' || step === 'restyle') {
      this.setItemArt(art, true);
      if (step === 'switch') this.onRoulette?.('tick');
    } else if (this.roulette.active && this.roulette.strip) {
      this.setItemArt(art, true);
    }
    if (remaining > 0) return;
    const revealed = step === 'stop' && player.item !== null;
    if (step === 'stop') {
      this.setRolling(false);
      this.lastItem = undefined;
    }
    if (this.lastItem !== player.item) {
      this.lastItem = player.item;
      // No boxes in time attack: the hidden panel keeps its text, but the touch button below still syncs.
      if (this.playMode !== 'timeattack') this.text('item-name', player.item ? itemName(player.item) : 'ボックスを取ろう');
      this.text('item-button-name', player.item ? itemShortName(player.item) : 'ITEM');
      this.setItemArt(player.item ? itemIcon(player.item) : emptyItem, player.item !== null);
      // The 1.25 -> 1.0 settle plays only on a roulette stop; reduced motion shows the final icon at once.
      if (revealed && !reduced) this.settleItemArt();
      const button = this.get<HTMLButtonElement>('use-item');
      button.disabled = player.item === null;
      if (button.disabled) {
        button.classList.remove('is-pressed');
        button.dispatchEvent(new Event('control-disabled'));
      }
      button.setAttribute('aria-label', player.item ? `${itemName(player.item)}を使う` : 'アイテムを持っていません');
    }
    if (revealed && player.item) {
      this.text('item-announce', `${itemName(player.item)}を手に入れた`);
      this.onRoulette?.('stop');
    }
  }

  private setItemArt(art: string, hasItem: boolean): void {
    const hud = this.get('item-hud-icon');
    const button = this.get('item-button-icon');
    hud.innerHTML = art;
    button.innerHTML = art;
    hud.classList.toggle('has-item', hasItem);
    // HUD frame in the held item's colour; the rolling slot keeps the stylesheet's gold frame.
    const held = hasItem && this.lastItem ? itemColors[this.lastItem] : '';
    hud.style.boxShadow = held && !this.roulette.active ? `inset 0 0 0 2px ${held}` : '';
  }

  /** Confirmed icon: 1.25x settling to 1.0x over ROULETTE_SETTLE seconds. */
  private settleItemArt(): void {
    this.settleAnims = [];
    for (const id of ['item-hud-icon', 'item-button-icon']) {
      const svg = this.get(id).firstElementChild;
      const anim = svg?.animate?.([{ transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: ROULETTE_SETTLE * 1000, easing: 'ease-out' });
      if (anim) this.settleAnims.push(anim);
    }
  }

  private setRolling(rolling: boolean): void {
    this.get('item-display').classList.toggle('is-rolling', rolling);
    this.get('use-item').classList.toggle('is-rolling', rolling);
    this.get('item-hud-icon').classList.remove('is-revealed');
    this.get('item-button-icon').classList.remove('is-revealed');
  }

  private resetRoulette(): void {
    Object.assign(this.roulette, createRouletteView());
    this.setRolling(false);
    this.text('item-announce', '');
  }

  showResults(state: RaceState, best: number | null, isRecord: boolean, extra?: { bestLap?: number | null; isLapRecord?: boolean; knockout?: KnockoutState }): void {
    const player = state.karts.find((kart) => kart.id === this.localKartId);
    if (!player) return;
    const ko = extra?.knockout;
    const order = ko ? knockoutStandings(ko, state)
      : [...state.karts].sort((a, b) => getRank(state, a.id) - getRank(state, b.id));
    const rank = order.indexOf(player) + 1;
    const reduced = this.reducedMotion?.matches ?? false;
    const didFinish = ko ? ko.winnerId === player.id : player.finishTime !== null;
    const raceLabel = ko ? 'ノックアウト' : `${state.laps} LAPS`;
    this.text('results-course', `${getTrack(state.trackId).def.name} · ${raceLabel}`);
    const timeAttack = this.playMode === 'timeattack';
    this.text('results-heading', ko ? (didFinish ? '優勝' : `LAP ${ko.latestEvent?.lap} 脱落`)
      : timeAttack ? 'TIME ATTACK' : didFinish ? 'FINISH!' : 'RACE OVER');
    this.get('result-position').hidden = timeAttack;
    this.get('leaderboard').hidden = timeAttack;
    this.get('best-lap-record').hidden = !(extra?.isLapRecord && didFinish);
    const positionEl = this.get('result-position');
    positionEl.innerHTML = `${rank}<span>位</span>`;
    positionEl.dataset.rank = String(rank);
    positionEl.dataset.ordinal = ordinal(rank);
    this.text('finish-time', ko ? formatTime(state.time) : didFinish ? formatTime(player.finishTime!) : 'DNF');
    this.text('finish-best', best === null ? '—' : timeAttack ? formatPreciseTime(best) : formatTime(best));
    this.showMedalResult(state, best, timeAttack);
    this.get('new-record').hidden = !isRecord || !didFinish;
    const list = this.get('leaderboard');
    this.motionAnims = [];
    list.replaceChildren();
    for (const [index, kart] of order.entries()) {
      const row = document.createElement('li');
      row.className = kart.id === this.localKartId ? 'leaderboard-row is-player' : 'leaderboard-row';
      const position = document.createElement('span');
      position.className = 'leaderboard-position';
      position.textContent = String(index + 1).padStart(2, '0');
      const swatch = document.createElement('i');
      swatch.className = 'racer-swatch';
      swatch.style.backgroundColor = `#${kart.color.toString(16).padStart(6, '0')}`;
      const name = document.createElement('span');
      name.className = 'racer-name';
      name.textContent = kart.name;
      if (kart.id === this.localKartId) {
        const badge = document.createElement('small');
        badge.textContent = 'YOU';
        name.append(badge);
      }
      const time = document.createElement('span');
      time.className = 'racer-time';
      const out = ko?.eliminated.find(event => event.kartId === kart.id);
      time.textContent = !ko ? formatResultTime(state, kart)
        : out ? `LAP ${out.lap} 脱落` : ko.winnerId === kart.id ? '優勝' : '生存';
      row.append(position, swatch, name, time);
      list.append(row);
      if (!reduced) this.play(row, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
        { duration: 200, delay: index * RESULT_ROW_STAGGER_MS, easing: 'ease-out', fill: 'backwards' });
    }
    const lapResults = player.lapTimes.map((time, index) => `LAP ${index + 1}  ${formatTime(time)}`);
    if (!didFinish) lapResults.push(`未完走 · ${player.lap} / ${state.laps} 周完了`);
    this.text('result-laps', ko ? `ノックアウト · 最終順位 ${rank}位 / ${order.length}台` : lapResults.join('   /   '));
    if (!timeAttack) this.setBest(best);
    this.show('results');
    this.cancelConfetti?.();
    this.cancelConfetti = null;
    if (!reduced) {
      this.play(positionEl, [{ transform: 'translateY(48px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
        { duration: FINISH_SLIDE_MS, easing: 'ease-out' });
      if (didFinish && !timeAttack && rank <= 3) this.cancelConfetti = startConfetti(this.results, { gold: rank === 1 });
    }
  }

  setLaps(laps: number, best: number | null): void {
    for (const input of this.get('laps-select').querySelectorAll<HTMLInputElement>('input')) {
      input.checked = Number(input.value) === laps;
    }
    this.text('title-laps', `${this.playMode === 'knockout' ? KNOCKOUT_LAPS : laps} LAPS`);
    this.setBest(best);
  }

  /** Title course selection: radio state, course strip and the best time for that course. */
  setCourse(trackId: TrackId, best: number | null): void {
    for (const input of this.get('course-select').querySelectorAll<HTMLInputElement>('input[name="course"]')) {
      input.checked = input.value === trackId;
    }
    this.courseId = trackId;
    if (this.playMode !== 'gp') this.showCourseStrip(trackId);
    this.setCourseLabels(trackId);
    this.setBest(best);
  }

  setBest(best: number | null): void {
    this.text('title-best', best === null ? 'まだ記録はありません' : formatTime(best));
  }

  setMuted(muted: boolean): void {
    const button = this.get('mute');
    button.setAttribute('aria-pressed', String(muted));
    button.setAttribute('aria-label', muted ? 'サウンドをオンにする' : 'サウンドをミュート');
    button.classList.toggle('is-muted', muted);
    this.text('sound-label', muted ? 'SOUND OFF' : 'SOUND ON');
  }

  setSteerAssist(enabled: boolean): void {
    for (const id of ['assist-title', 'assist-pause']) this.get<HTMLInputElement>(id).checked = enabled;
  }

  setAutoAccelerate(enabled: boolean): void {
    for (const id of ['auto-accel-title', 'auto-accel-pause']) this.get<HTMLInputElement>(id).checked = enabled;
  }

  setAutoRun(enabled: boolean): void {
    this.get<HTMLInputElement>('autorun-title').checked = enabled;
    this.get('autorun-badge').hidden = !enabled;
  }

  setGraphicsQuality(preset: GraphicsQualityPreset): void {
    this.get<HTMLSelectElement>('quality-pause').value = preset;
  }

  onGraphicsQualityChange(listener: (preset: GraphicsQualityPreset) => void): void {
    const select = this.get<HTMLSelectElement>('quality-pause');
    select.addEventListener('change', () => {
      if (isGraphicsQualityPreset(select.value)) listener(select.value);
    });
  }

  setBgmVolume(percent: number): void { this.setVolume('bgm', percent); }
  setSfxVolume(percent: number): void { this.setVolume('sfx', percent); }

  private setVolume(channel: 'bgm' | 'sfx', percent: number): void {
    if (!isVolumePercent(percent)) return;
    for (const screen of ['title', 'pause']) {
      const id = `${channel}-vol-${screen}`;
      const slider = this.get<HTMLInputElement>(id);
      slider.value = String(percent);
      slider.setAttribute('aria-valuetext', `${percent}%`);
      this.text(`${id}-value`, `${percent}%`);
    }
  }

  setSensitivity(level: number): void {
    for (const id of ['sens-title', 'sens-pause']) {
      const slider = this.get<HTMLInputElement>(id);
      slider.value = String(level);
      slider.setAttribute('aria-valuetext', `${level} / 5`);
      const out = slider.nextElementSibling;
      if (out) out.textContent = String(level);
    }
  }

  showError(message: string): void {
    this.text('error-message', message);
    this.get('error-dialog').hidden = false;
    this.get('reload-page').focus({ preventScroll: true });
  }

  /** Minimap heading and the 3D canvas name follow the course being shown. */
  private setCourseLabels(trackId: TrackId): void {
    const name = getTrack(trackId).def.name;
    this.text('minimap-course', name);
    const label = `${name} を走る3Dカートレース`;
    if (this.canvas.getAttribute('aria-label') !== label) this.canvas.setAttribute('aria-label', label);
  }

  private isPlaying(): boolean {
    return this.screen === 'race' && !this.paused && this.get('error-dialog').hidden && this.get('net-dialog').hidden;
  }

  private get<T extends HTMLElement = HTMLElement>(id: string): T {
    const cached = this.refs[id];
    if (cached) return cached as T;
    const element = this.root.querySelector<T>(`#${id}`);
    if (!element) throw new Error(`Missing UI element: ${id}`);
    this.refs[id] = element;
    return element;
  }

  private text(id: string, value: string): void {
    const element = this.get(id);
    if (element.textContent !== value) element.textContent = value;
  }

  private trapFocus(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    const slider = this.get('sens-pause');
    const first = slider.getClientRects().length > 0 ? slider : this.get('assist-pause');
    const last = this.get('quit-race');
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  private prepareMap(track: Track): void {
    this.mapTrack = track;
    this.trackPath = new Path2D();
    this.lanePaths = [];
    this.deckPath = new Path2D();
    this.laneWidth = 5;
    if (track.samples.length === 0) return;
    const minX = Math.min(...track.samples.map((point) => point.x));
    const maxX = Math.max(...track.samples.map((point) => point.x));
    const minZ = Math.min(...track.samples.map((point) => point.z));
    const maxZ = Math.max(...track.samples.map((point) => point.z));
    this.mapScale = Math.min(144 / (maxX - minX), 99 / (maxZ - minZ));
    this.mapOffsetX = 90 - (minX + maxX) / 2 * this.mapScale;
    this.mapOffsetZ = 64 - (minZ + maxZ) / 2 * this.mapScale;
    const splits = track.def.splits ?? [];
    const boundaries = [...new Set([0, track.length, ...splits.flatMap(split => [split.from, split.to])])]
      .sort((a, b) => a - b);
    // Start immediately after a split so the last and first lap sections are
    // consecutive lineTo calls, not two capped subpaths meeting at distance 0.
    const startSection = Math.max(0, boundaries.indexOf(splits[0]?.to ?? 0));
    const splitPaths = new Map<(typeof splits)[number], Path2D[]>();
    let previousRoad = false;
    for (let step = 0; step < boundaries.length - 1; step++) {
      const section = (startSection + step) % (boundaries.length - 1);
      const from = boundaries[section], to = boundaries[section + 1];
      const middle = (from + to) / 2;
      const split = splits.find(s => s.from <= s.to ? middle >= s.from && middle < s.to
        : middle >= s.from || middle < s.to);
      // Each lane gets its own path. Joining it to the centre line at both lips
      // avoids the lateral gap made by a constant-offset lane beginning abruptly.
      const span = split ? (split.to - split.from + track.length) % track.length : 0;
      const taper = Math.min(12, span / 3);
      const distances = [from, ...track.samples.map(p => p.distance).filter(d => d > from && d < to), to];
      if (split) for (const d of [(split.from + taper) % track.length, (split.to - taper + track.length) % track.length]) {
        if (d > from && d < to) distances.push(d);
      }
      const points = [...new Set(distances)].sort((a, b) => a - b).map(d => ({ ...sampleTrack(track, d), distance: d }));
      const continuingSplit = split && splitPaths.has(split);
      if (split && !continuingSplit) {
        const paths = split.lanes.map(() => new Path2D());
        splitPaths.set(split, paths);
        this.lanePaths.push(...paths);
      }
      for (const [laneIndex, offset] of (split ? split.lanes.map(lane => (lane.offsetMin + lane.offsetMax) / 2) : [0]).entries()) {
        const path = split ? splitPaths.get(split)![laneIndex] : this.trackPath;
        points.forEach((point, index) => {
          const along = split ? (point.distance - split.from + track.length) % track.length : 0;
          const lateral = offset * (split ? Math.min(1, along / taper, (span - along) / taper) : 1);
          const x = (point.x + point.nx * lateral) * this.mapScale + this.mapOffsetX;
          const y = (point.z + point.nz * lateral) * this.mapScale + this.mapOffsetZ;
          if (index === 0 && (split ? !continuingSplit : !previousRoad)) path.moveTo(x, y);
          else path.lineTo(x, y);
        });
      }
      previousRoad = !split;
      if (split) {
        // Scale both strokes to the lanes so their outlines cannot fill the island.
        this.laneWidth = Math.min(this.laneWidth,
          ...split.lanes.map(lane => (lane.offsetMax - lane.offsetMin) * this.mapScale * 0.5));
      }
    }
    if (!splits.length) this.trackPath.closePath();
    this.prepareDecks(track);
  }

  /** Elevated spans as their own path, drawn after the flat road so the upper deck shows on top at a crossing. */
  private prepareDecks(track: Track): void {
    for (const deck of track.def.decks ?? []) {
      const spans = deck.from <= deck.to ? [[deck.from, deck.to]] : [[deck.from, track.length], [0, deck.to]];
      for (const [from, to] of spans) {
        const points = [sampleTrack(track, from!), ...track.samples.filter(p => p.distance > from! && p.distance < to!),
          sampleTrack(track, to!)];
        points.forEach((point, index) => {
          const x = point.x * this.mapScale + this.mapOffsetX;
          const y = point.z * this.mapScale + this.mapOffsetZ;
          if (index === 0) this.deckPath.moveTo(x, y);
          else this.deckPath.lineTo(x, y);
        });
      }
    }
  }

  private drawMap(state: RaceState): void {
    const track = getTrack(state.trackId);
    if (this.mapTrack !== track) this.prepareMap(track);
    const context = this.mapContext;
    if (!context) return;
    context.setTransform(2, 0, 0, 2, 0, 0);
    context.clearRect(0, 0, 180, 128);
    context.lineJoin = 'round';
    context.lineCap = 'round';
    context.strokeStyle = 'rgba(9, 39, 31, .9)';
    context.lineWidth = 11;
    context.stroke(this.trackPath);
    context.strokeStyle = 'rgba(255, 255, 255, .7)';
    context.lineWidth = 5;
    context.stroke(this.trackPath);
    context.strokeStyle = 'rgba(9, 39, 31, .9)';
    context.lineWidth = this.laneWidth * 1.6;
    for (const path of this.lanePaths) context.stroke(path);
    context.strokeStyle = 'rgba(255, 255, 255, .7)';
    context.lineWidth = this.laneWidth;
    for (const path of this.lanePaths) context.stroke(path);
    if (track.def.decks?.length) {
      context.strokeStyle = 'rgba(9, 39, 31, .95)';
      context.lineWidth = 13;
      context.stroke(this.deckPath);
      context.strokeStyle = '#ffe9a8';
      context.lineWidth = 7;
      context.stroke(this.deckPath);
    }
    const start = track.samples[0];
    if (start) {
      const x = start.x * this.mapScale + this.mapOffsetX;
      const y = start.z * this.mapScale + this.mapOffsetZ;
      context.beginPath();
      context.moveTo(x - start.nx * 5, y - start.nz * 5);
      context.lineTo(x + start.nx * 5, y + start.nz * 5);
      context.strokeStyle = '#d8ff75';
      context.lineWidth = 2;
      context.stroke();
    }
    const karts = [...state.karts].sort((a, b) => Number(a.id === this.localKartId) - Number(b.id === this.localKartId));
    for (const kart of karts) {
      const x = kart.x * this.mapScale + this.mapOffsetX;
      const y = kart.z * this.mapScale + this.mapOffsetZ;
      context.beginPath();
      if (kart.id === this.localKartId) {
        context.save();
        context.translate(x, y);
        context.rotate(Math.PI - kart.heading);
        context.moveTo(0, -6);
        context.lineTo(4.5, 4);
        context.lineTo(0, 2);
        context.lineTo(-4.5, 4);
        context.closePath();
        context.restore();
      } else context.arc(x, y, 3.4, 0, Math.PI * 2);
      context.fillStyle = `#${kart.color.toString(16).padStart(6, '0')}`;
      context.strokeStyle = kart.id === this.localKartId ? '#ffffff' : '#173d35';
      context.lineWidth = kart.id === this.localKartId ? 1.8 : 1;
      context.fill();
      context.stroke();
    }
  }
}
