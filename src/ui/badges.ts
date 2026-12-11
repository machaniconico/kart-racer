import { getKartClassStats, KART_CLASSES } from '../sim/kartClasses';
import type { KartClass, KartClassStats } from '../sim/kartClasses';
import type { TaMedal } from '../gp/medals';

/** SVG / CSS-only badges and the kart-class picker markup; no external images. */

export const KART_CLASS_LABELS: Readonly<Record<KartClass, string>> = {
  balanced: 'バランス', speed: 'スピード', accel: '加速', handling: 'ハンドリング',
};

export const KART_STAT_LABELS: readonly { readonly key: keyof KartClassStats; readonly label: string }[] = [
  { key: 'topSpeed', label: '最高速' }, { key: 'accel', label: '加速' },
  { key: 'handling', label: '旋回' }, { key: 'driftCharge', label: 'ドリフト' },
];

export const MEDAL_LABELS: Readonly<Record<TaMedal, string>> = { gold: 'GOLD', silver: 'SILVER', bronze: 'BRONZE' };
export const TROPHY_LABELS: Readonly<Record<1 | 2 | 3, string>> = { 1: '金トロフィー', 2: '銀トロフィー', 3: '銅トロフィー' };

const METAL: Readonly<Record<'gold' | 'silver' | 'bronze', { fill: string; edge: string }>> = {
  gold: { fill: '#ffd23f', edge: '#a9760c' },
  silver: { fill: '#dfe6ec', edge: '#6c7a89' },
  bronze: { fill: '#d98a4b', edge: '#7d4416' },
};
const RANK_METAL = { 1: 'gold', 2: 'silver', 3: 'bronze' } as const;

const BAR_MIN = 0.9;
const BAR_MAX = 1.15;

/** Maps a class multiplier to a mini-bar fill in whole percent, clamped to [8, 100]; non-finite input reads as 1.0. */
export function statBarPercent(multiplier: number): number {
  const value = Number.isFinite(multiplier) ? multiplier : 1;
  const ratio = (value - BAR_MIN) / (BAR_MAX - BAR_MIN);
  return Math.round(Math.max(8, Math.min(100, ratio * 100)));
}

export const kartClassOptions = KART_CLASSES.map(value =>
  `<label class="kart-class-option"><input type="radio" name="kart-class" value="${value}" aria-label="${KART_CLASS_LABELS[value]}"${value === 'balanced' ? ' checked' : ''}><span>${KART_CLASS_LABELS[value]}</span></label>`).join('');

/** Four compact bars (最高速 / 加速 / 旋回 / ドリフト) for one class. */
export function kartClassBarsHtml(kartClass: KartClass): string {
  const stats = getKartClassStats(kartClass);
  return KART_STAT_LABELS.map(({ key, label }) =>
    `<span class="kart-stat" data-stat="${key}"><b>${label}</b><span class="kart-stat-track"><i style="width:${statBarPercent(stats[key])}%"></i></span></span>`).join('');
}

/** Cup-shaped trophy for the GP cup buttons. */
export function trophyBadgeSvg(rank: 1 | 2 | 3): string {
  const { fill, edge } = METAL[RANK_METAL[rank]];
  return `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M7 3h10v6a5 5 0 0 1-10 0V3Z" fill="${fill}" stroke="${edge}" stroke-width="1.4" stroke-linejoin="round"/><path d="M7 5H3.5c0 3 1.4 4.6 3.7 5M17 5h3.5c0 3-1.4 4.6-3.7 5" fill="none" stroke="${edge}" stroke-width="1.4" stroke-linecap="round"/><path d="M12 14v4M8 21h8M9 18h6" fill="none" stroke="${edge}" stroke-width="1.8" stroke-linecap="round"/><text x="12" y="10" text-anchor="middle" font-size="7" font-weight="900" fill="${edge}">${rank}</text></svg>`;
}

/** Round medal on a ribbon for the time-attack course buttons and results. */
export function medalBadgeSvg(medal: TaMedal): string {
  const { fill, edge } = METAL[medal];
  return `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M7 2l5 8 5-8" fill="#e8454d" stroke="#8d1f26" stroke-width="1.2" stroke-linejoin="round"/><circle cx="12" cy="15" r="6.5" fill="${fill}" stroke="${edge}" stroke-width="1.6"/><path d="m12 11.6 1.1 2.2 2.4.35-1.75 1.7.42 2.4L12 17.1l-2.17 1.15.42-2.4-1.75-1.7 2.4-.35L12 11.6Z" fill="${edge}"/></svg>`;
}
