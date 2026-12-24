import type { ReplayCameraMode } from '../render/replayCamera';
import type { ReplayPlayer } from '../replay/replay';
import { FIXED_DT } from '../sim';
import { formatTime } from './GameUI';
import { icon } from './itemIcons';
import './replay.css';

const cameras = [
  ['chase', 'チェイス'], ['tv', 'TV'], ['onboard', 'オンボード'], ['heli', 'ヘリ'],
] as const;
const speeds = [0.25, 0.5, 1, 2];
const playIcon = icon('<path d="M8 5.5v13l10.5-6.5L8 5.5Z"/>');
const pauseIcon = icon('<path d="M8 5v14M16 5v14"/>');
const againIcon = icon('<path d="M4 10a8 8 0 1 1 1.7 7M4 4v6h6"/>');
const cameraIcon = icon('<path d="M4 8h3l2-3h6l2 3h3v11H4V8Z"/><circle cx="12" cy="13" r="3.5"/>');
const viewIcon = icon('<path d="M3 7h12v10H3V7Zm12 4 6-3.5v9L15 13"/>');
const hudIcon = icon('<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6ZM4 20 20 4"/>');

interface Actions {
  seek(tick: number): void;
  capture(): string | null;
  close(): void;
}

export class ReplayUI {
  private readonly panel = document.createElement('section');
  private readonly seek: HTMLInputElement;
  private readonly clock: HTMLElement;
  private readonly play: HTMLButtonElement;
  private camera = 0;
  private speedIndex = 2;
  private timeout?: number;
  private playMarkup = '';
  paused = false;
  focusKartId = 0;

  get mode(): ReplayCameraMode { return cameras[this.camera][0]; }
  get speed(): number { return speeds[this.speedIndex]; }

  constructor(root: HTMLElement, readonly player: ReplayPlayer, private readonly actions: Actions) {
    this.panel.id = 'replay-screen';
    this.panel.className = 'screen';
    this.panel.setAttribute('aria-label', 'リプレイ');
    this.panel.innerHTML = `
      <div id="replay-badge">
        <button id="replay-prev" aria-label="前のレーサー">‹</button>
        <div role="status"><strong id="replay-name"></strong><span id="replay-info"></span></div>
        <button id="replay-next" aria-label="次のレーサー">›</button>
      </div>
      <div id="replay-bar" role="group" aria-label="再生操作">
        <div class="replay-timeline">
          <button id="replay-play" aria-keyshortcuts="Space" title="再生 / 一時停止 (Space)"></button>
          <span id="replay-time"></span>
          <input type="range" min="0" step="1" value="0" id="replay-seek" aria-label="再生位置">
          <span>${formatTime(player.totalTicks * FIXED_DT)}</span>
        </div>
        <div class="replay-tools">
          <button id="replay-speed" title="再生速度"></button>
          <button id="replay-camera" aria-keyshortcuts="C" title="カメラ切替 (C)">${viewIcon}<span id="replay-camera-label"></span></button>
          <button id="replay-hud" aria-keyshortcuts="H" title="HUDを隠す (H) · タップで再表示">${hudIcon}HUD OFF</button>
          <button id="replay-photo" aria-keyshortcuts="P" title="PNGで撮影 (P)">${cameraIcon}撮影</button>
          <button id="replay-exit" aria-keyshortcuts="Escape" title="リザルトへ戻る (Esc)">リザルトへ</button>
        </div>
      </div>
      <button id="replay-restore" aria-label="HUDを表示" hidden></button>
      <div id="replay-notice" role="status"></div>`;
    root.append(this.panel);
    this.seek = this.panel.querySelector('input')!;
    this.seek.max = String(player.totalTicks);
    this.seek.oninput = () => this.jump(this.seek.valueAsNumber);
    this.clock = this.get('time');
    this.play = this.panel.querySelector('#replay-play')!;
    this.play.onclick = () => {
      if (player.finished) this.jump(0);
      this.setPaused(!this.paused);
    };
    this.get('speed').onclick = () => {
      this.speedIndex = (this.speedIndex + 1) % speeds.length;
      this.updateBadge();
    };
    this.get('camera').onclick = () => {
      this.camera = (this.camera + 1) % cameras.length;
      this.updateBadge();
    };
    for (const [id, delta] of [['prev', -1], ['next', 1]] as const) {
      const count = player.state.karts.length;
      this.get(id).hidden = count === 1;
      this.get(id).onclick = () => {
        this.focusKartId = (this.focusKartId + delta + count) % count;
        this.updateBadge();
      };
    }
    this.get('hud').onclick = this.get('restore').onclick = () => this.toggleHud();
    this.get('photo').onclick = () => this.photo();
    this.get('exit').onclick = actions.close;
    window.addEventListener('keydown', this.onKey);
    this.setPaused(false);
    this.updateBadge();
    this.updateTime();
    this.play.focus();
  }

  private get(id: string): HTMLElement {
    return this.panel.querySelector<HTMLElement>('#replay-' + id)!;
  }

  private readonly onKey = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.code === 'Space' && (event.target as Element | null)?.closest?.('button, input, select, textarea')) return;
    const shortcuts: Record<string, string> = { Space: 'play', KeyC: 'camera', KeyH: 'hud', KeyP: 'photo', Escape: 'exit' };
    const action = shortcuts[event.code];
    if (!action) return;
    event.preventDefault();
    if (!event.repeat) this.get(action).click();
  };

  private toggleHud(): void {
    const hide = this.get('restore').hidden;
    this.get('bar').hidden = this.get('badge').hidden = hide;
    this.get('restore').hidden = !hide;
    this.get(hide ? 'restore' : 'hud').focus();
  }

  private updateBadge(): void {
    const camera = cameras[this.camera][1];
    this.get('name').textContent = this.player.state.karts[this.focusKartId].name;
    this.get('info').textContent = camera + ' · ' + this.speed + 'x';
    this.get('camera-label').textContent = camera;
    this.get('camera').setAttribute('aria-label', 'カメラ切替 現在 ' + camera);
    this.get('speed').textContent = this.speed + 'x';
    this.get('speed').setAttribute('aria-label', '再生速度 ' + this.speed + '倍');
  }

  private jump(tick: number): void {
    this.actions.seek(tick);
    this.updateTime();
    this.setPaused(this.paused || this.player.finished);
  }

  private setPaused(paused: boolean): void {
    this.paused = paused;
    const [art, label] = this.player.finished ? [againIcon, 'もう一度'] : paused ? [playIcon, '再生'] : [pauseIcon, '一時停止'];
    const html = `${art}<span>${label}</span>`;
    // updateTime() calls this every frame once finished; rewrite the button only when the state changes.
    if (this.playMarkup !== html) this.play.innerHTML = this.playMarkup = html;
  }

  updateTime(): void {
    this.seek.valueAsNumber = this.player.currentTick;
    const time = formatTime(this.player.currentTick * FIXED_DT);
    this.clock.textContent = time;
    this.seek.setAttribute('aria-valuetext', time);
    if (this.player.finished) this.setPaused(true);
  }

  private photo(): void {
    const png = this.actions.capture();
    if (png) {
      const link = document.createElement('a');
      link.download = `kart-${this.player.state.trackId}-${this.player.currentTick}.png`;
      link.href = png;
      link.click();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.panel.animate([{ backgroundColor: '#ffffff90' }, { backgroundColor: 'transparent' }], 160);
      }
    }
    const notice = this.get('notice');
    notice.textContent = png ? 'PNGをダウンロード' : '撮影できませんでした';
    clearTimeout(this.timeout);
    this.timeout = window.setTimeout(() => { notice.textContent = ''; }, 1400);
  }

  destroy(): void {
    clearTimeout(this.timeout);
    window.removeEventListener('keydown', this.onKey);
    this.panel.remove();
  }
}
