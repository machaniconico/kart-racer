import { DEFAULT_KART_CUSTOM, KART_COLOR_PRESETS, KART_RIM_PRESETS, type KartCustomization } from '../render/kartCustom';
import { KART_CLASSES, type KartClass } from '../sim/kartClasses';
import { KART_CLASS_LABELS } from './badges';
import './garage.css';

type Palette = readonly { name: string; hex: number }[];

function swatches(key: 'color' | 'rimColor', label: string, palette: Palette): string {
  return `<fieldset><legend>${label} <span data-label="${key}"></span></legend>
    <div class="garage-swatches">${palette.map(({ name, hex }) =>
      `<button data-palette="${key}" data-hex="${hex}" title="${name}" aria-label="${name}"
        style="--paint:#${hex.toString(16).padStart(6, '0')}"></button>`).join('')}</div></fieldset>`;
}

function pick<T>(choices: readonly T[]): T {
  return choices[Math.floor(Math.random() * choices.length)];
}

export class GarageUI {
  private readonly panel = document.createElement('section');

  constructor(root: HTMLElement, initial: KartCustomization, initialClass: KartClass,
    onChange: (custom: KartCustomization, kartClass: KartClass) => void, close: () => void) {
    const panel = this.panel;
    panel.id = 'garage-screen';
    panel.setAttribute('aria-labelledby', 'garage-title');
    panel.innerHTML = `
      <div class="garage-controls">
        <header><span class="flag-mark" aria-hidden="true"></span><h2 id="garage-title">ガレージ</h2></header>
        <fieldset><legend>カートクラス</legend><div class="garage-classes">
          ${KART_CLASSES.map(id => `<button data-class="${id}">${KART_CLASS_LABELS[id]}</button>`).join('')}
        </div></fieldset>
        ${swatches('color', 'ボディカラー', KART_COLOR_PRESETS)}
        <div class="garage-number">
          <label for="garage-number">ゼッケン番号</label>
          <button aria-label="番号を減らす">−</button>
          <input id="garage-number" type="number" min="1" max="99" step="1" inputmode="numeric">
          <button aria-label="番号を増やす">＋</button>
        </div>
        ${swatches('rimColor', 'ホイールアクセント', KART_RIM_PRESETS)}
        <div class="garage-actions"><button>ランダム</button><button>初期値に戻す</button></div>
      </div>
      <footer><button class="primary-button">決定して戻る <kbd>Esc</kbd></button></footer>`;
    root.append(panel);
    let custom = initial;
    let kartClass = initialClass;
    const input = panel.querySelector('input')!;
    const [minus, plus] = panel.querySelectorAll<HTMLButtonElement>('.garage-number button');
    const [random, reset] = panel.querySelectorAll<HTMLButtonElement>('.garage-actions button');
    const classes = panel.querySelectorAll<HTMLButtonElement>('[data-class]');

    function refresh() {
      classes.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.class === kartClass)));
      for (const key of ['color', 'rimColor'] as const) {
        const label = panel.querySelector(`[data-label="${key}"]`)!;
        panel.querySelectorAll<HTMLButtonElement>(`[data-palette="${key}"]`).forEach(button => {
          const selected = Number(button.dataset.hex) === custom[key];
          button.setAttribute('aria-pressed', String(selected));
          if (selected) label.textContent = button.title;
        });
      }
      if (input.valueAsNumber !== custom.number) input.value = String(custom.number);
      const atMin = custom.number === 1;
      const atMax = custom.number === 99;
      if ((atMin && document.activeElement === minus) || (atMax && document.activeElement === plus)) {
        input.focus();
      }
      minus.disabled = atMin;
      plus.disabled = atMax;
    }

    function change(patch: Partial<KartCustomization>, nextClass = kartClass) {
      custom = { ...custom, ...patch };
      kartClass = nextClass;
      refresh();
      onChange(custom, kartClass);
    }

    classes.forEach((button, i) => button.onclick = () => change({}, KART_CLASSES[i]));
    for (const key of ['color', 'rimColor'] as const) {
      panel.querySelectorAll<HTMLButtonElement>(`[data-palette="${key}"]`).forEach(button => {
        button.onclick = () => change({ [key]: Number(button.dataset.hex) });
      });
    }
    minus.onclick = () => change({ number: custom.number - 1 });
    plus.onclick = () => change({ number: custom.number + 1 });
    input.oninput = () => {
      if (input.value && input.validity.valid) change({ number: input.valueAsNumber });
    };
    input.onblur = () => { input.value = String(custom.number); };
    input.onkeydown = event => { if (event.key === 'Enter') input.blur(); };
    random.onclick = () => change({
      color: pick(KART_COLOR_PRESETS).hex, rimColor: pick(KART_RIM_PRESETS).hex,
      number: 1 + Math.floor(Math.random() * 99),
    }, pick(KART_CLASSES));
    reset.onclick = () => change(DEFAULT_KART_CUSTOM, 'balanced');
    panel.querySelector<HTMLButtonElement>('footer button')!.onclick = close;
    refresh();
    panel.querySelector<HTMLButtonElement>('[data-class][aria-pressed=true]')!.focus({ preventScroll: true });
  }

  destroy(): void { this.panel.remove(); }
}
