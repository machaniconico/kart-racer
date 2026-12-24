import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_KART_CUSTOM, KART_COLOR_PRESETS } from '../render/kartCustom';
import type { ReplayPlayer } from '../replay/replay';
import { kartClassBarsHtml } from './badges';
import { GarageUI } from './GarageUI';
import { ReplayUI } from './ReplayUI';

afterEach(() => vi.unstubAllGlobals());

const EMOJI = /\p{Extended_Pictographic}/u;

interface Fake {
  innerHTML: string; textContent: string; value: string; valueAsNumber: number; hidden: boolean; disabled: boolean; title: string;
  dataset: Record<string, string>; style: Record<string, string>; attrs: Record<string, string>; onclick?: () => void;
  setAttribute(name: string, value: string): void; focus(): void; click(): void;
}
function fake(patch: Partial<Fake> = {}): Fake {
  const el: Fake = { innerHTML: '', textContent: '', value: '', valueAsNumber: 0, hidden: false, disabled: false, title: '',
    dataset: {}, style: {}, attrs: {}, setAttribute(name, value) { this.attrs[name] = value; }, focus: () => undefined,
    click() { this.onclick?.(); }, ...patch };
  return el;
}

/** A panel whose descendants are created on first lookup, one per selector. */
function fakePanel(lists: Record<string, Fake[]> = {}) {
  const found: Record<string, Fake> = {};
  const panel = {
    id: '', className: '', innerHTML: '', setAttribute: () => undefined, remove: () => undefined, animate: () => undefined,
    querySelector: (selector: string) => (found[selector] ??= fake()),
    querySelectorAll: (selector: string) => lists[selector] ?? [],
  };
  vi.stubGlobal('document', { createElement: () => panel, activeElement: null });
  return { panel, found };
}

describe('GarageUI showroom', () => {
  function garage() {
    const classes = ['balanced', 'speed', 'accel', 'handling'].map(id => fake({ dataset: { class: id } }));
    const colors = KART_COLOR_PRESETS.map(({ name, hex }) => fake({ title: name, dataset: { hex: String(hex) } }));
    const { panel, found } = fakePanel({
      '[data-class]': classes, '[data-palette="color"]': colors, '[data-palette="rimColor"]': [],
      '.garage-number button': [fake(), fake()], '.garage-actions button': [fake(), fake()],
    });
    const changed = vi.fn();
    new GarageUI({ append: () => undefined } as unknown as HTMLElement, DEFAULT_KART_CUSTOM, 'balanced', changed, () => undefined);
    return { panel, found, classes, colors, changed };
  }

  it('redraws the four stat bars when the class changes', () => {
    const { found, classes, changed } = garage();
    const bars = found['#garage-class-bars']!;
    expect(bars.innerHTML).toBe(kartClassBarsHtml('balanced'));
    classes[1]!.click();
    expect(bars.innerHTML).toBe(kartClassBarsHtml('speed'));
    expect(bars.dataset.kartClass).toBe('speed');
    expect(changed).toHaveBeenLastCalledWith(DEFAULT_KART_CUSTOM, 'speed');
  });

  it('summarises the chosen number and paint, and marks the pressed swatch', () => {
    const { panel, found, colors } = garage();
    colors[1]!.click();
    const { name, hex } = KART_COLOR_PRESETS[1]!;
    expect(found['[data-summary="number"]']!.textContent).toBe(String(DEFAULT_KART_CUSTOM.number));
    expect(found['[data-summary="color"]']!.textContent).toBe(name);
    expect(found['[data-dot="color"]']!.style.backgroundColor).toBe(`#${hex.toString(16).padStart(6, '0')}`);
    expect(colors.map(button => button.attrs['aria-pressed'])).toEqual(colors.map((_, index) => String(index === 1)));
    expect(panel.innerHTML.match(/<svg/g)).toHaveLength(3);
    expect(panel.innerHTML).not.toMatch(EMOJI);
  });
});

describe('ReplayUI icons', () => {
  it('draws the camera and transport controls with SVG instead of emoji', () => {
    vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
    const { panel, found } = fakePanel();
    const player = { totalTicks: 600, currentTick: 0, finished: false, state: { trackId: 'meadow', karts: [{ name: 'YOU' }] } };
    new ReplayUI({ append: () => undefined } as unknown as HTMLElement, player as unknown as ReplayPlayer,
      { seek: () => undefined, capture: () => null, close: () => undefined });
    expect(panel.innerHTML).not.toMatch(EMOJI);
    expect(panel.innerHTML).toMatch(/id="replay-photo"[^>]*><svg[^]*?<\/svg>撮影<\/button>/);
    const play = found['#replay-play']!;
    expect(play.innerHTML).toMatch(/^<svg[^]*<span>一時停止<\/span>$/);
    play.click();
    expect(play.innerHTML).toMatch(/^<svg[^]*<span>再生<\/span>$/);
    expect(found['#replay-camera-label']!.textContent).toBe('チェイス');
  });
});

describe('UI stylesheets', () => {
  const files = ['../style.css', 'lobby.css', 'garage.css', 'gp.css', 'replay.css', 'items.css', 'finish.css'];
  const css = files.map(file => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n').replace(/\/\*[^]*?\*\//g, '');

  it('uses backdrop-filter on the replay screen only, never while racing', () => {
    const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*backdrop-filter[^{}]*\}/g)].map(match => match[1]!.trim());
    expect(selectors).toEqual(['[data-screen="replay"] :is(#replay-badge, #replay-bar)']);
  });

  it('defines every custom property that is referenced', () => {
    const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
    const inline = new Set(['--paint', '--kart-color']);
    const missing = [...css.matchAll(/var\((--[\w-]+)/g)].map(match => match[1]!).filter(name => !defined.has(name) && !inline.has(name));
    expect(missing).toEqual([]);
  });
});
