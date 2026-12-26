// R3 受け入れテスト（S7）: Sound Polish。SPEC のみから作成。S8 は編集禁止。
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import {
  BGM_VOLUME_KEY,
  SFX_VOLUME_KEY,
  VOLUME_DEFAULT,
  VOLUME_MAX,
  VOLUME_MIN,
  loadBgmVolume,
  loadSfxVolume,
  saveBgmVolume,
  saveSfxVolume,
} from '../../src/storage';
import { AudioEngine } from '../../src/audio/AudioEngine';
import { bgmPresetForTrack, bgmStyleForTrack, stepNotePlan } from '../../src/audio/BgmSequencer';
import type { RaceBgmStyle } from '../../src/audio/BgmSequencer';
import { GameUI } from '../../src/ui/GameUI';
import { TRACK_IDS } from '../../src/sim/tracks';
import { createRace } from '../../src/sim/race';

type TrackId = (typeof TRACK_IDS)[number];

// ---------------------------------------------------------------------------
// F-A（localStorage）
// ---------------------------------------------------------------------------

function stubStorage() {
  const store = new Map<string, string>();
  const getItem = vi.fn((key: string): string | null => store.get(key) ?? null);
  const setItem = vi.fn((key: string, value: string): void => {
    store.set(key, value);
  });
  vi.stubGlobal('localStorage', { getItem, setItem });
  return { store, getItem, setItem };
}

function stubThrowingStorage(): void {
  vi.stubGlobal('localStorage', {
    getItem: (): string | null => {
      throw new Error('getItem blocked');
    },
    setItem: vi.fn((): void => {
      throw new Error('setItem blocked');
    }),
  });
}

// ---------------------------------------------------------------------------
// F-B（WebAudio）
// ---------------------------------------------------------------------------

function fakeParam() {
  const param = {
    value: 1,
    setValueAtTime: vi.fn((_value: number, _time: number): unknown => param),
    setTargetAtTime: vi.fn((_value: number, _time: number, _constant: number): unknown => param),
    linearRampToValueAtTime: vi.fn((_value: number, _time: number): unknown => param),
    exponentialRampToValueAtTime: vi.fn((_value: number, _time: number): unknown => param),
    cancelScheduledValues: vi.fn((_time: number): unknown => param),
  };
  return param;
}

type FakeParam = ReturnType<typeof fakeParam>;

function fakeNode() {
  return {
    connect: vi.fn((destination: unknown): unknown => destination),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    gain: fakeParam(),
    frequency: fakeParam(),
    Q: fakeParam(),
    detune: fakeParam(),
    type: '',
    buffer: null as unknown,
    loop: false,
    onended: null as unknown,
  };
}

type FakeNode = ReturnType<typeof fakeNode>;

let contexts: FakeContext[] = [];

class FakeContext {
  state = 'running';
  currentTime = 1;
  sampleRate = 8000;
  destination = {};
  nodes: FakeNode[] = [];
  gains: FakeNode[] = [];
  oscillators: FakeNode[] = [];
  filters: FakeNode[] = [];
  sources: FakeNode[] = [];

  constructor() {
    contexts.push(this);
  }

  private make(list: FakeNode[]): FakeNode {
    const node = fakeNode();
    list.push(node);
    this.nodes.push(node);
    return node;
  }

  createGain(): FakeNode {
    return this.make(this.gains);
  }

  createOscillator(): FakeNode {
    return this.make(this.oscillators);
  }

  createBiquadFilter(): FakeNode {
    return this.make(this.filters);
  }

  createBufferSource(): FakeNode {
    return this.make(this.sources);
  }

  createBuffer(_channels: number, length: number) {
    return { getChannelData: () => new Float32Array(length) };
  }

  async resume(): Promise<void> {}
  async suspend(): Promise<void> {}
  async close(): Promise<void> {}
}

let engines: AudioEngine[] = [];

function setupAudio(): void {
  vi.useFakeTimers();
  contexts = [];
  vi.stubGlobal('window', { AudioContext: FakeContext });
}

function makeEngine(): AudioEngine {
  const engine = new AudioEngine(0);
  engines.push(engine);
  return engine;
}

function disposeEngine(engine: AudioEngine): void {
  engines = engines.filter((item) => item !== engine);
  engine.dispose();
}

function lastContext(): FakeContext {
  const context = contexts[contexts.length - 1];
  if (!context) throw new Error('AudioContext was not created');
  return context;
}

function buses(context: FakeContext) {
  return { master: context.gains[0]!, bgmBus: context.gains[1]!, sfxBus: context.gains[2]! };
}

function connectedTo(context: FakeContext, target: unknown): FakeNode[] {
  return context.nodes.filter((node) => node.connect.mock.calls.some((call) => call[0] === target));
}

function activateRace(engine: AudioEngine): void {
  const state = createRace(1, { karts: 1 });
  state.phase = 'racing';
  engine.update(state);
}

async function unlockedEngine() {
  const engine = makeEngine();
  await engine.unlock();
  const context = lastContext();
  return { engine, context, ...buses(context) };
}

async function menuBgmEngine() {
  const engine = makeEngine();
  engine.setMenuBgm('menu');
  await engine.unlock();
  const context = lastContext();
  return { engine, context, ...buses(context) };
}

/** setValueAtTime / setTargetAtTime のうち最後に呼ばれたもの */
function lastSchedule(param: FakeParam): { method: string; args: number[] } | undefined {
  const calls: { method: string; args: number[]; order: number }[] = [];
  const collect = (method: string, spy: { mock: { calls: number[][]; invocationCallOrder: number[] } }) => {
    spy.mock.calls.forEach((args, index) => {
      calls.push({ method, args, order: spy.mock.invocationCallOrder[index]! });
    });
  };
  collect('setValueAtTime', param.setValueAtTime);
  collect('setTargetAtTime', param.setTargetAtTime);
  calls.sort((a, b) => a.order - b.order);
  const last = calls[calls.length - 1];
  return last ? { method: last.method, args: last.args } : undefined;
}

function scheduleCount(param: FakeParam): number {
  return param.setValueAtTime.mock.calls.length + param.setTargetAtTime.mock.calls.length;
}

function allMethodCounts(param: FakeParam): number[] {
  return [
    param.setValueAtTime.mock.calls.length,
    param.setTargetAtTime.mock.calls.length,
    param.linearRampToValueAtTime.mock.calls.length,
    param.exponentialRampToValueAtTime.mock.calls.length,
    param.cancelScheduledValues.mock.calls.length,
  ];
}

// ---------------------------------------------------------------------------
// BGM 定義（SPEC §2.3）
// ---------------------------------------------------------------------------

const STYLE_TRACKS: Record<RaceBgmStyle, readonly TrackId[]> = {
  bright: ['meadow', 'garden', 'coral'],
  desert: ['canyon', 'dunes'],
  cyber: ['neon', 'aurora', 'skyline', 'lunar'],
  snow: ['snowpeak', 'serpentine'],
  extreme: ['summit', 'foundry', 'volcano', 'chasm', 'spire'],
  ocean: ['harbor', 'aqueduct'],
  mystic: ['forest', 'temple', 'bayou', 'cavern'],
  circuit: ['speedway', 'velodrome'],
};

const STYLE_ENTRIES = Object.entries(STYLE_TRACKS) as [RaceBgmStyle, readonly TrackId[]][];

const ALL_THEMES = [
  ...STYLE_ENTRIES.map(([, tracks]) => tracks[0]!),
  'menu' as const,
  'results' as const,
];

const NEW_STYLES = [
  { style: 'ocean', track: 'harbor', bpm: 126, leadWave: 'sine', leadLayer: 'sawtooth', bassWave: 'triangle' },
  { style: 'mystic', track: 'forest', bpm: 118, leadWave: 'triangle', leadLayer: 'square', bassWave: 'sine' },
  { style: 'circuit', track: 'speedway', bpm: 152, leadWave: 'sawtooth', leadLayer: 'triangle', bassWave: 'square' },
] as const;

const STEPS = Array.from({ length: 64 }, (_, index) => index);

/** 移調正規化列: 休符は null、発音は最初の発音音からの差 */
function transposeNormalized(notes: readonly number[]): (number | null)[] {
  const first = notes.find((note) => note !== 0) ?? 0;
  return notes.map((note) => (note === 0 ? null : note - first));
}

/** NotePlan のうち 4 パート（lead / bass / harmony / arp）の Hz フィールド */
function partKeys(plan: object): string[] {
  return Object.entries(plan)
    .filter(([key, value]) => /^(lead|bass|harmony|arp)/i.test(key) && (value === null || typeof value === 'number'))
    .map(([key]) => key)
    .sort();
}

// ---------------------------------------------------------------------------
// F-C（GameUI）
// ---------------------------------------------------------------------------

interface FakeKeyEvent {
  key: string;
  shiftKey: boolean;
  preventDefault: Mock;
}

function fakeElement() {
  const attrs: Record<string, string> = {};
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  return {
    hidden: false,
    textContent: '',
    innerHTML: '',
    dataset: {} as Record<string, string>,
    className: '',
    style: {},
    value: '',
    inert: false,
    attrs,
    listeners,
    querySelectorAll: (): unknown[] => [],
    querySelector: (): null => null,
    replaceChildren: (): void => {},
    append: (): void => {},
    getContext: (): null => null,
    setAttribute: (name: string, value: string): void => {
      attrs[name] = value;
    },
    getAttribute: (name: string): string | null => attrs[name] ?? null,
    removeAttribute: (name: string): void => {
      delete attrs[name];
    },
    focus: vi.fn(),
    classList: {
      toggle: (): void => {},
      add: (): void => {},
      remove: (): void => {},
      contains: (): boolean => false,
    },
    getClientRects: (): unknown[] => [],
    addEventListener: (type: string, fn: (event: unknown) => void): void => {
      (listeners[type] ??= []).push(fn);
    },
  };
}

type FakeElement = ReturnType<typeof fakeElement>;

function makeUi() {
  vi.stubGlobal('Path2D', class {});
  vi.stubGlobal('window', { dispatchEvent: () => true });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const elements = new Map<string, FakeElement>();
  const root = {
    innerHTML: '',
    dataset: {},
    classList: { toggle() {} },
    addEventListener() {},
    querySelector(selector: string): FakeElement {
      let element = elements.get(selector);
      if (!element) {
        element = fakeElement();
        elements.set(selector, element);
      }
      return element;
    },
  };
  const ui = new GameUI(root as unknown as HTMLElement, 0);
  const el = (id: string): FakeElement => root.querySelector(`#${id}`);
  return { ui, el, html: root.innerHTML };
}

const SLIDERS = [
  { id: 'bgm-vol-title', label: 'BGM の音量' },
  { id: 'sfx-vol-title', label: '効果音の音量' },
  { id: 'bgm-vol-pause', label: 'BGM の音量' },
  { id: 'sfx-vol-pause', label: '効果音の音量' },
] as const;

const BGM_IDS = ['bgm-vol-title', 'bgm-vol-title-value', 'bgm-vol-pause', 'bgm-vol-pause-value'];
const SFX_IDS = ['sfx-vol-title', 'sfx-vol-title-value', 'sfx-vol-pause', 'sfx-vol-pause-value'];
const VOLUME_IDS = [...BGM_IDS, ...SFX_IDS];

function snapshot(el: (id: string) => FakeElement, ids: readonly string[]) {
  return ids.map((id) => {
    const element = el(id);
    return {
      id,
      value: element.value,
      textContent: element.textContent,
      innerHTML: element.innerHTML,
      attrs: { ...element.attrs },
    };
  });
}

function expectSynced(el: (id: string) => FakeElement, kind: 'bgm' | 'sfx', percent: number): void {
  for (const place of ['title', 'pause']) {
    const slider = el(`${kind}-vol-${place}`);
    expect(slider.value).toBe(String(percent));
    expect(slider.attrs['aria-valuetext']).toBe(`${percent}%`);
    expect(el(`${kind}-vol-${place}-value`).textContent).toBe(`${percent}%`);
  }
}

/** volume-setting コンテナの開始タグから対応する SFX output の終わりまで */
function containerRange(html: string, place: 'title' | 'pause'): { start: number; text: string } {
  const bgmAt = html.indexOf(`id="bgm-vol-${place}"`);
  expect(bgmAt).toBeGreaterThan(-1);
  const classAt = html.lastIndexOf('class="volume-setting"', bgmAt);
  expect(classAt).toBeGreaterThan(-1);
  const start = html.lastIndexOf('<', classAt);
  const output = new RegExp(`<output[^>]*id="sfx-vol-${place}-value"[^>]*>([^<]*)</output>`).exec(html);
  expect(output).not.toBeNull();
  const end = output!.index + output![0].length;
  expect(end).toBeGreaterThan(start);
  return { start, text: html.slice(start, end) };
}

function expectOrder(html: string, needles: readonly string[]): void {
  const positions = needles.map((needle) => html.indexOf(needle));
  for (const position of positions) expect(position).toBeGreaterThan(-1);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
}

function pressOnDialog(el: (id: string) => FakeElement, key: string, shiftKey: boolean): FakeKeyEvent {
  const handlers = el('pause-dialog').listeners.keydown ?? [];
  expect(handlers.length).toBeGreaterThan(0);
  const event: FakeKeyEvent = { key, shiftKey, preventDefault: vi.fn() };
  for (const handler of handlers) handler(event);
  return event;
}

const TRAP_TARGETS = ['sens-pause', 'assist-pause', 'quit-race', 'bgm-vol-pause', 'sfx-vol-pause'];

function focusTrapUi(activeId: string, sensVisible: boolean) {
  const { el } = makeUi();
  if (sensVisible) el('sens-pause').getClientRects = () => [{}];
  vi.stubGlobal('document', { activeElement: el(activeId) });
  for (const id of TRAP_TARGETS) el(id).focus.mockClear();
  return el;
}

// ---------------------------------------------------------------------------
// §5.1
// ---------------------------------------------------------------------------

describe('sound-polish: storage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('exports the versioned keys and the 0..100 bounds', () => {
    expect(BGM_VOLUME_KEY).toBe('pocket-circuit.bgm-volume.v1');
    expect(SFX_VOLUME_KEY).toBe('pocket-circuit.sfx-volume.v1');
    expect(VOLUME_MIN).toBe(0);
    expect(VOLUME_MAX).toBe(100);
    expect(VOLUME_DEFAULT).toBe(100);
  });

  it('defaults both volumes to 100 when nothing is stored', () => {
    stubStorage();
    expect(loadBgmVolume()).toBe(100);
    expect(loadSfxVolume()).toBe(100);
  });

  it('round-trips every 5% step for BGM and SFX', () => {
    const { store } = stubStorage();
    for (let percent = 0; percent <= 100; percent += 5) {
      saveBgmVolume(percent);
      saveSfxVolume(percent);
      expect(store.get(BGM_VOLUME_KEY)).toBe(String(percent));
      expect(store.get(SFX_VOLUME_KEY)).toBe(String(percent));
      expect(loadBgmVolume()).toBe(percent);
      expect(loadSfxVolume()).toBe(percent);
    }
  });

  it('accepts any stored integer from 0 to 100', () => {
    const { store } = stubStorage();
    for (const raw of ['0', '5', '37', '99', '100']) {
      store.set(BGM_VOLUME_KEY, raw);
      store.set(SFX_VOLUME_KEY, raw);
      expect(loadBgmVolume()).toBe(Number(raw));
      expect(loadSfxVolume()).toBe(Number(raw));
    }
  });

  it.each([
    '', ' ', '-1', '-0', '101', '1000', '00', '050', '+50', ' 50', '50 ',
    '50.0', '50.5', '5e1', '0x10', 'NaN', 'Infinity', 'null', 'true', 'abc', '１００',
  ])('falls back to 100 for corrupt stored values', (raw) => {
    const { store } = stubStorage();
    store.set(BGM_VOLUME_KEY, raw);
    store.set(SFX_VOLUME_KEY, raw);
    expect(loadBgmVolume()).toBe(100);
    expect(loadSfxVolume()).toBe(100);
  });

  it('never writes while loading', () => {
    const { store, setItem } = stubStorage();
    for (const raw of ['abc', '101', '050', '', '40']) {
      store.set(BGM_VOLUME_KEY, raw);
      store.set(SFX_VOLUME_KEY, raw);
      loadBgmVolume();
      loadSfxVolume();
    }
    store.clear();
    loadBgmVolume();
    loadSfxVolume();
    expect(setItem).toHaveBeenCalledTimes(0);
  });

  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    101,
    50.5,
    '50' as unknown as number,
    undefined as unknown as number,
    null as unknown as number,
  ])('rejects invalid percents without touching storage', (percent) => {
    const { setItem } = stubStorage();
    saveBgmVolume(40);
    saveSfxVolume(40);
    const calls = setItem.mock.calls.length;
    saveBgmVolume(percent);
    saveSfxVolume(percent);
    expect(setItem).toHaveBeenCalledTimes(calls);
    expect(loadBgmVolume()).toBe(40);
    expect(loadSfxVolume()).toBe(40);
  });

  it('stores negative zero as 0', () => {
    const { store } = stubStorage();
    saveBgmVolume(-0);
    expect(store.get(BGM_VOLUME_KEY)).toBe('0');
  });

  it('keeps BGM and SFX volumes independent', () => {
    const first = stubStorage();
    saveBgmVolume(30);
    expect(first.store.has(SFX_VOLUME_KEY)).toBe(false);
    expect(loadSfxVolume()).toBe(100);

    const second = stubStorage();
    saveSfxVolume(70);
    expect(second.store.has(BGM_VOLUME_KEY)).toBe(false);
    expect(loadBgmVolume()).toBe(100);

    saveBgmVolume(30);
    expect(loadBgmVolume()).toBe(30);
    expect(loadSfxVolume()).toBe(70);
  });

  it('does not touch other preference keys', () => {
    const { store } = stubStorage();
    store.set('pocket-circuit.muted.v1', 'true');
    saveBgmVolume(20);
    saveSfxVolume(80);
    expect(store.get('pocket-circuit.muted.v1')).toBe('true');
    expect([...store.keys()].sort()).toEqual(
      ['pocket-circuit.muted.v1', BGM_VOLUME_KEY, SFX_VOLUME_KEY].sort(),
    );
  });

  it('stays usable when storage throws', () => {
    stubThrowingStorage();
    expect(loadBgmVolume()).toBe(100);
    expect(loadSfxVolume()).toBe(100);
    for (const percent of [40, 101, Number.NaN]) {
      expect(() => saveBgmVolume(percent)).not.toThrow();
      expect(() => saveSfxVolume(percent)).not.toThrow();
    }
  });

  it('stays usable when localStorage is undefined', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadBgmVolume()).toBe(100);
    expect(loadSfxVolume()).toBe(100);
    for (const percent of [40, 101, Number.NaN]) {
      expect(() => saveBgmVolume(percent)).not.toThrow();
      expect(() => saveSfxVolume(percent)).not.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------
// §5.2
// ---------------------------------------------------------------------------

describe('sound-polish: audio buses', () => {
  afterEach(() => {
    for (const engine of engines) engine.dispose();
    engines = [];
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('creates master, bgmBus and sfxBus first and feeds only the two buses into master', async () => {
    setupAudio();
    const { context, master, bgmBus, sfxBus } = await unlockedEngine();
    expect(new Set(connectedTo(context, context.destination))).toEqual(new Set([master]));
    const intoMaster = connectedTo(context, master);
    expect(intoMaster).toHaveLength(2);
    expect(intoMaster).toContain(bgmBus);
    expect(intoMaster).toContain(sfxBus);
  });

  it('routes the effects, engine and drift gains through sfxBus', async () => {
    setupAudio();
    const { context, bgmBus, sfxBus } = await unlockedEngine();
    const intoSfx = connectedTo(context, sfxBus);
    expect(intoSfx).toHaveLength(3);
    for (const node of intoSfx) expect(context.gains).toContain(node);
    expect(connectedTo(context, bgmBus)).toHaveLength(0);
  });

  it('keeps one-shot envelopes on the effects bus under sfxBus', async () => {
    setupAudio();
    const { engine, context, master, bgmBus, sfxBus } = await unlockedEngine();
    activateRace(engine);
    const before = context.gains.length;
    engine.playEvents([{ type: 'countdown', kartId: -1 }]);
    const envelopes = context.gains
      .slice(before)
      .filter((node) => node.gain.linearRampToValueAtTime.mock.calls.length > 0);
    expect(envelopes.length).toBeGreaterThanOrEqual(1);
    const intoSfx: unknown[] = connectedTo(context, sfxBus);
    for (const envelope of envelopes) {
      const targets = envelope.connect.mock.calls.map((call) => call[0]);
      expect(targets.length).toBeGreaterThan(0);
      for (const target of targets) {
        expect(intoSfx).toContain(target);
        expect(target).not.toBe(master);
        expect(target).not.toBe(bgmBus);
        expect(target).not.toBe(sfxBus);
      }
    }
  });

  it('routes menu BGM through bgmBus', async () => {
    setupAudio();
    const { context, master, bgmBus, sfxBus } = await menuBgmEngine();
    expect(vi.getTimerCount()).toBe(1);
    const intoBgm = connectedTo(context, bgmBus);
    expect(intoBgm).toHaveLength(1);
    expect(context.gains).toContain(intoBgm[0]);
    const targets = intoBgm[0]!.connect.mock.calls.map((call) => call[0]);
    expect(targets).not.toContain(master);
    expect(targets).not.toContain(sfxBus);
    const intoMaster = connectedTo(context, master);
    expect(intoMaster).toHaveLength(2);
    expect(intoMaster).toContain(bgmBus);
    expect(intoMaster).toContain(sfxBus);
  });

  it('routes race BGM through bgmBus', async () => {
    setupAudio();
    const { engine, context, master, bgmBus, sfxBus } = await unlockedEngine();
    activateRace(engine);
    const intoBgm = connectedTo(context, bgmBus).filter((node) => context.gains.includes(node));
    expect(intoBgm.length).toBeGreaterThanOrEqual(1);
    const intoMaster = connectedTo(context, master);
    expect(intoMaster).toHaveLength(2);
    expect(intoMaster).toContain(bgmBus);
    expect(intoMaster).toContain(sfxBus);
  });

  it('defaults both buses to full level', async () => {
    setupAudio();
    const { bgmBus, sfxBus } = await unlockedEngine();
    expect(bgmBus.gain.value).toBe(1);
    expect(sfxBus.gain.value).toBe(1);
  });

  it('keeps volumes set before unlock and applies them on initialize', async () => {
    setupAudio();
    const engine = makeEngine();
    engine.setBgmVolume(0.3);
    engine.setSfxVolume(0.7);
    await engine.unlock();
    const { bgmBus, sfxBus } = buses(lastContext());
    expect(bgmBus.gain.value).toBe(0.3);
    expect(sfxBus.gain.value).toBe(0.7);
  });

  it.each([
    [-0.2, 0],
    [0, 0],
    [0.35, 0.35],
    [1, 1],
    [1.7, 1],
  ])('clamps finite levels to 0..1 before unlock', async (input, expected) => {
    setupAudio();
    const engine = makeEngine();
    engine.setBgmVolume(input);
    engine.setSfxVolume(input);
    await engine.unlock();
    const { bgmBus, sfxBus } = buses(lastContext());
    expect(bgmBus.gain.value).toBe(expected);
    expect(sfxBus.gain.value).toBe(expected);
  });

  it('ignores non-finite levels before unlock', async () => {
    setupAudio();
    const engine = makeEngine();
    engine.setBgmVolume(0.4);
    engine.setSfxVolume(0.4);
    for (const level of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      engine.setBgmVolume(level);
      engine.setSfxVolume(level);
    }
    await engine.unlock();
    const { bgmBus, sfxBus } = buses(lastContext());
    expect(bgmBus.gain.value).toBe(0.4);
    expect(sfxBus.gain.value).toBe(0.4);
  });

  it('schedules a non-zero BGM level on bgmBus only', async () => {
    setupAudio();
    const { engine, master, bgmBus, sfxBus } = await unlockedEngine();
    const masterCalls = scheduleCount(master.gain);
    engine.setBgmVolume(0.6);
    expect(lastSchedule(bgmBus.gain)).toEqual({ method: 'setTargetAtTime', args: [0.6, 1, 0.03] });
    expect(sfxBus.gain.setValueAtTime).toHaveBeenCalledTimes(0);
    expect(sfxBus.gain.setTargetAtTime).toHaveBeenCalledTimes(0);
    expect(scheduleCount(master.gain)).toBe(masterCalls);
  });

  it('schedules a non-zero SFX level on sfxBus only', async () => {
    setupAudio();
    const { engine, master, bgmBus, sfxBus } = await unlockedEngine();
    const masterCalls = scheduleCount(master.gain);
    engine.setSfxVolume(0.25);
    expect(lastSchedule(sfxBus.gain)).toEqual({ method: 'setTargetAtTime', args: [0.25, 1, 0.03] });
    expect(bgmBus.gain.setValueAtTime).toHaveBeenCalledTimes(0);
    expect(bgmBus.gain.setTargetAtTime).toHaveBeenCalledTimes(0);
    expect(scheduleCount(master.gain)).toBe(masterCalls);
  });

  it('silences a bus immediately at zero', async () => {
    setupAudio();
    const { engine, bgmBus, sfxBus } = await unlockedEngine();
    engine.setBgmVolume(0.5);
    engine.setBgmVolume(0);
    expect(lastSchedule(bgmBus.gain)).toEqual({ method: 'setValueAtTime', args: [0, 1] });
    engine.setSfxVolume(0.5);
    engine.setSfxVolume(0);
    expect(lastSchedule(sfxBus.gain)).toEqual({ method: 'setValueAtTime', args: [0, 1] });
  });

  it('clamps out-of-range levels and ignores non-finite ones after initialize', async () => {
    setupAudio();
    const { engine, bgmBus, sfxBus } = await unlockedEngine();
    const targets = [
      { set: (level: number) => engine.setBgmVolume(level), param: bgmBus.gain },
      { set: (level: number) => engine.setSfxVolume(level), param: sfxBus.gain },
    ];
    for (const { set, param } of targets) {
      set(1.7);
      expect(lastSchedule(param)).toEqual({ method: 'setTargetAtTime', args: [1, 1, 0.03] });
      set(-3);
      expect(lastSchedule(param)).toEqual({ method: 'setValueAtTime', args: [0, 1] });
      const calls = scheduleCount(param);
      set(Number.NaN);
      set(Number.POSITIVE_INFINITY);
      expect(scheduleCount(param)).toBe(calls);
    }
  });

  it('keeps mute independent from the volume buses', async () => {
    setupAudio();
    const engine = makeEngine();
    engine.setBgmVolume(0.3);
    engine.setSfxVolume(0.7);
    await engine.unlock();
    const { master, bgmBus, sfxBus } = buses(lastContext());
    const bgmCalls = allMethodCounts(bgmBus.gain);
    const sfxCalls = allMethodCounts(sfxBus.gain);

    engine.setMuted(true);
    expect(master.gain.setValueAtTime).toHaveBeenLastCalledWith(0, 1);
    engine.setMuted(false);
    expect(allMethodCounts(bgmBus.gain)).toEqual(bgmCalls);
    expect(allMethodCounts(sfxBus.gain)).toEqual(sfxCalls);
    expect(bgmBus.gain.value).toBe(0.3);
    expect(sfxBus.gain.value).toBe(0.7);

    engine.setMuted(true);
    const masterCalls = scheduleCount(master.gain);
    engine.setBgmVolume(0.8);
    expect(bgmBus.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.8, 1, 0.03);
    expect(scheduleCount(master.gain)).toBe(masterCalls);
  });

  it('does not stop or restart BGM when volumes change', async () => {
    setupAudio();
    const { engine, context, bgmBus } = await menuBgmEngine();
    expect(vi.getTimerCount()).toBe(1);
    const connected = connectedTo(context, bgmBus).length;
    const changes = [
      () => engine.setBgmVolume(0),
      () => engine.setBgmVolume(1),
      () => engine.setSfxVolume(0),
      () => engine.setSfxVolume(1),
    ];
    for (const change of changes) {
      change();
      expect(vi.getTimerCount()).toBe(1);
      expect(connectedTo(context, bgmBus)).toHaveLength(connected);
    }
  });

  it('starts a new engine from defaults and accepts a hand-over before unlock', async () => {
    setupAudio();
    const first = makeEngine();
    first.setBgmVolume(0.2);
    first.setSfxVolume(0.4);
    await first.unlock();
    disposeEngine(first);

    const second = makeEngine();
    await second.unlock();
    const defaults = buses(lastContext());
    expect(defaults.bgmBus.gain.value).toBe(1);
    expect(defaults.sfxBus.gain.value).toBe(1);

    const third = makeEngine();
    third.setBgmVolume(0.2);
    third.setSfxVolume(0.4);
    await third.unlock();
    const handed = buses(lastContext());
    expect(handed.bgmBus.gain.value).toBe(0.2);
    expect(handed.sfxBus.gain.value).toBe(0.4);
  });

  it('never throws without WebAudio or after dispose', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {});
    const silent = makeEngine();
    await silent.unlock();
    for (const level of [0.5, Number.NaN]) {
      expect(() => silent.setBgmVolume(level)).not.toThrow();
      expect(() => silent.setSfxVolume(level)).not.toThrow();
    }

    setupAudio();
    const engine = makeEngine();
    await engine.unlock();
    disposeEngine(engine);
    for (const level of [0.5, 0, Number.NaN]) {
      expect(() => engine.setBgmVolume(level)).not.toThrow();
      expect(() => engine.setSfxVolume(level)).not.toThrow();
    }
  });
});

// ---------------------------------------------------------------------------
// §5.3
// ---------------------------------------------------------------------------

describe('sound-polish: course BGM variations', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('maps all 24 courses to the eight race styles', () => {
    for (const [style, tracks] of STYLE_ENTRIES) {
      for (const track of tracks) expect(bgmStyleForTrack(track), track).toBe(style);
    }
    const tableTracks = STYLE_ENTRIES.flatMap(([, tracks]) => [...tracks]);
    expect(tableTracks).toHaveLength(24);
    expect([...tableTracks].sort()).toEqual([...TRACK_IDS].sort());
  });

  it('shares one preset object per style and keeps ten presets distinct', () => {
    for (const [, tracks] of STYLE_ENTRIES) {
      const preset = bgmPresetForTrack(tracks[0]!);
      for (const track of tracks) expect(bgmPresetForTrack(track), track).toBe(preset);
    }
    const race = new Set(TRACK_IDS.map((track) => bgmPresetForTrack(track)));
    expect(race.size).toBe(8);
    race.add(bgmPresetForTrack('menu'));
    race.add(bgmPresetForTrack('results'));
    expect(race.size).toBe(10);
  });

  it('keeps the locked peer pairs on their original presets', () => {
    expect(bgmPresetForTrack('coral')).toBe(bgmPresetForTrack('meadow'));
    expect(bgmPresetForTrack('aurora')).toBe(bgmPresetForTrack('neon'));
    expect(bgmPresetForTrack('foundry')).toBe(bgmPresetForTrack('summit'));
    expect(bgmPresetForTrack('foundry')).not.toBe(bgmPresetForTrack('coral'));
  });

  it('keeps the seven existing presets unchanged', () => {
    const fingerprints = [
      ['meadow', 138, [72, 0, 76, 79, 0, 79, 81, 0, 84, 0, 81, 79, 0, 76, 74, 0]],
      ['canyon', 132, [69, 0, 70, 73, 0, 76, 73, 0, 74, 0, 77, 76, 0, 74, 70, 0]],
      ['neon', 148, [72, 75, 0, 79, 0, 82, 79, 75, 77, 0, 74, 77, 0, 82, 84, 0]],
      ['snowpeak', 130, [76, 0, 83, 0, 86, 84, 83, 0, 79, 0, 83, 86, 0, 81, 79, 0]],
      ['summit', 158, [69, 72, 76, 0, 81, 0, 79, 76, 77, 81, 84, 0, 81, 79, 77, 0]],
      ['menu', 124, [77, 0, 0, 72, 76, 0, 77, 0, 81, 0, 79, 0, 0, 76, 72, 0]],
      ['results', 128, [79, 0, 79, 0, 83, 86, 0, 0, 91, 0, 0, 86, 88, 0, 83, 0]],
    ] as const;
    for (const [track, bpm, lead] of fingerprints) {
      const preset = bgmPresetForTrack(track);
      expect(preset.bpm, track).toBe(bpm);
      expect([...preset.lead.slice(0, 16)], track).toEqual([...lead]);
    }
  });

  it.each(NEW_STYLES)('gives $style its tempo and timbre', ({ track, bpm, leadWave, leadLayer, bassWave }) => {
    const preset = bgmPresetForTrack(track);
    expect(preset.bpm).toBe(bpm);
    expect(preset.leadWave).toBe(leadWave);
    expect(preset.leadLayer).toBe(leadLayer);
    expect(preset.bassWave).toBe(bassWave);
  });

  it.each(NEW_STYLES)('arranges 64 valid steps in four distinct lead bars for $style', ({ track }) => {
    const preset = bgmPresetForTrack(track);
    const parts = {
      lead: [...preset.lead] as number[],
      bass: [...preset.bass] as number[],
      harmony: [...preset.harmony] as number[],
      arp: [...preset.arp] as number[],
    };

    // N1 / N2
    for (const [name, notes] of Object.entries(parts)) {
      expect(notes, name).toHaveLength(64);
      for (const note of notes) {
        expect(Number.isInteger(note), `${name}: ${note}`).toBe(true);
        expect(note === 0 || (note >= 24 && note <= 108), `${name}: ${note}`).toBe(true);
      }
    }

    // N3
    const bars = [0, 16, 32, 48].map((start) => parts.lead.slice(start, start + 16));
    expect(new Set(bars.map((bar) => bar.join(','))).size).toBe(4);
    for (const bar of bars) {
      const sounding = bar.filter((note) => note !== 0);
      expect(sounding.length).toBeGreaterThanOrEqual(6);
      expect(new Set(sounding).size).toBeGreaterThanOrEqual(3);
    }

    // N4
    const soundingCount = (notes: number[]) => notes.filter((note) => note !== 0).length;
    expect(soundingCount(parts.bass)).toBeGreaterThanOrEqual(16);
    expect(soundingCount(parts.harmony)).toBeGreaterThanOrEqual(8);
    expect(soundingCount(parts.arp)).toBeGreaterThanOrEqual(32);

    // N5
    const kicks = [...preset.kickSteps] as number[];
    expect(kicks.length).toBeGreaterThan(0);
    expect(new Set(kicks).size).toBe(kicks.length);
    for (const step of kicks) {
      expect(Number.isInteger(step)).toBe(true);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThanOrEqual(15);
    }
    expect(kicks).toContain(0);
  });

  it.each(NEW_STYLES)('composes $style as original material, not a copy or transposition', ({ track }) => {
    const preset = bgmPresetForTrack(track);
    const others = ALL_THEMES.map((theme) => bgmPresetForTrack(theme)).filter((other) => other !== preset);
    expect(others).toHaveLength(9);
    for (const other of others) {
      expect([...preset.lead]).not.toEqual([...other.lead]);
      expect([...preset.bass]).not.toEqual([...other.bass]);
      expect(transposeNormalized([...preset.lead])).not.toEqual(transposeNormalized([...other.lead]));
    }
  });

  it.each(NEW_STYLES)('plans the same notes for every course sharing $style', ({ style, track }) => {
    for (const peer of STYLE_TRACKS[style]) {
      for (const finalLap of [false, true]) {
        for (const step of STEPS) {
          expect(stepNotePlan(peer, step, finalLap)).toEqual(stepNotePlan(track, step, finalLap));
        }
      }
    }
  });

  it.each(NEW_STYLES)('loops $style every 64 steps', ({ track }) => {
    for (const finalLap of [false, true]) {
      for (const step of STEPS) {
        const plan = stepNotePlan(track, step, finalLap);
        expect(stepNotePlan(track, step - 64, finalLap)).toEqual(plan);
        expect(stepNotePlan(track, step + 64, finalLap)).toEqual(plan);
      }
    }
  });

  it.each(NEW_STYLES)(
    'speeds up 1.12x, transposes one semitone and adds hats and a fill on the final lap for $style',
    ({ track }) => {
      const { bpm } = bgmPresetForTrack(track);
      const semitone = 2 ** (1 / 12);
      for (const step of STEPS) {
        const normal = stepNotePlan(track, step, false);
        const final = stepNotePlan(track, step, true);
        expect(normal.stepDurationSec).toBeCloseTo(60 / bpm / 4, 8);
        expect(final.stepDurationSec).toBeCloseTo(60 / bpm / 4 / 1.12, 8);

        const keys = partKeys(normal);
        expect(keys).toHaveLength(4);
        const normalValues = normal as unknown as Record<string, number | null>;
        const finalValues = final as unknown as Record<string, number | null>;
        for (const key of keys) {
          const hz = normalValues[key];
          if (hz === null || hz === undefined) {
            expect(finalValues[key], `${key}@${step}`).toBeNull();
          } else {
            expect(finalValues[key], `${key}@${step}`).toBeCloseTo(hz * semitone, 8);
          }
        }
        expect(final.hat, `hat@${step}`).toBe(true);
      }
      expect(stepNotePlan(track, 58, false).snare).toBe(false);
      expect(stepNotePlan(track, 58, true).snare).toBe(true);
      for (const step of [60, 61, 62, 63]) {
        expect(stepNotePlan(track, step, false).snare).toBe(true);
      }
      for (const drum of ['kick', 'snare', 'hat', 'openHat'] as const) {
        expect(STEPS.some((step) => stepNotePlan(track, step, false)[drum] === true), drum).toBe(true);
      }
    },
  );

  it.each(NEW_STYLES)('plays every drum voice in $style', ({ track }) => {
    for (const drum of ['kick', 'snare', 'hat', 'openHat'] as const) {
      expect(STEPS.some((step) => stepNotePlan(track, step, false)[drum] === true), drum).toBe(true);
    }
    expect(stepNotePlan(track, 0, false).kick).toBe(true);
  });

  it('uses a distinct tempo for all ten themes', () => {
    const tempos = ALL_THEMES.map((theme) => bgmPresetForTrack(theme).bpm);
    expect(tempos).toHaveLength(10);
    expect(new Set(tempos).size).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// §5.4
// ---------------------------------------------------------------------------

describe('sound-polish: volume UI', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(SLIDERS)('renders four range sliders from 0 to 100 in 5% steps at 100%', ({ id, label }) => {
    const { html } = makeUi();
    const tag = new RegExp(`<input[^>]*id="${id}"[^>]*>`).exec(html)?.[0];
    expect(tag, id).toBeDefined();
    const attributes = [
      'type="range"',
      'min="0"',
      'max="100"',
      'step="5"',
      'value="100"',
      'aria-valuetext="100%"',
      `aria-label="${label}"`,
    ];
    for (const attribute of attributes) {
      expect(tag).toMatch(new RegExp(`\\s${attribute}`));
    }
  });

  it.each(SLIDERS)('renders a percent output beside every slider', ({ id }) => {
    const { html } = makeUi();
    const output = new RegExp(`<output[^>]*id="${id}-value"[^>]*>([^<]*)</output>`).exec(html);
    expect(output, id).not.toBeNull();
    expect(output![1]).toBe('100%');
  });

  it('renders every volume id exactly once', () => {
    const { html } = makeUi();
    for (const id of VOLUME_IDS) {
      expect(html.split(`id="${id}"`).length - 1, id).toBe(1);
    }
  });

  it('groups the sliders in two volume-setting containers that are not touch-only', () => {
    const { html } = makeUi();
    expect(html.split('class="volume-setting"').length - 1).toBe(2);
    const title = containerRange(html, 'title');
    const pause = containerRange(html, 'pause');
    expect(title.start).not.toBe(pause.start);
    expect(title.text).not.toContain('touch-only');
    expect(pause.text).not.toContain('touch-only');
  });

  it('places the title sliders in the setup card after the auto-run toggle', () => {
    const { html } = makeUi();
    expectOrder(html, [
      'class="title-setup-card"',
      'id="autorun-title"',
      'id="bgm-vol-title"',
      'id="sfx-vol-title"',
      'class="title-challenges"',
    ]);
  });

  it('places the pause sliders between the auto-accelerate toggle and the quality selector', () => {
    const { html } = makeUi();
    const dialog = /<section id="pause-dialog"[^]*?<\/section>/.exec(html)?.[0] ?? '';
    expect(dialog).not.toBe('');
    expectOrder(dialog, [
      'id="auto-accel-pause"',
      'id="bgm-vol-pause"',
      'id="sfx-vol-pause"',
      'id="quality-pause"',
      'id="resume-race"',
      'id="quit-race"',
    ]);
    expect(dialog).not.toContain('bgm-vol-title');
  });

  it('shows BGM and 効果音 labels without emoji', () => {
    const { html } = makeUi();
    for (const place of ['title', 'pause'] as const) {
      const visible = containerRange(html, place).text.replace(/<[^>]*>/g, ' ');
      expect(visible, place).toContain('BGM');
      expect(visible, place).toContain('効果音');
    }
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it('setBgmVolume syncs both BGM sliders, outputs and aria-valuetext', () => {
    const { ui, el } = makeUi();
    const before = snapshot(el, SFX_IDS);
    ui.setBgmVolume(40);
    expectSynced(el, 'bgm', 40);
    expect(snapshot(el, SFX_IDS)).toEqual(before);
  });

  it('setSfxVolume syncs both SFX sliders, outputs and aria-valuetext', () => {
    const { ui, el } = makeUi();
    const before = snapshot(el, BGM_IDS);
    ui.setSfxVolume(65);
    expectSynced(el, 'sfx', 65);
    expect(snapshot(el, BGM_IDS)).toEqual(before);
  });

  it.each([0, 5, 37, 100])('renders the boundary percents', (percent) => {
    const { ui, el } = makeUi();
    ui.setBgmVolume(percent);
    ui.setSfxVolume(percent);
    expectSynced(el, 'bgm', percent);
    expectSynced(el, 'sfx', percent);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 101, 50.5])('ignores invalid percents', (percent) => {
    const { ui, el } = makeUi();
    ui.setBgmVolume(40);
    ui.setSfxVolume(40);
    const before = snapshot(el, VOLUME_IDS);
    ui.setBgmVolume(percent);
    ui.setSfxVolume(percent);
    expect(snapshot(el, VOLUME_IDS)).toEqual(before);
  });

  it('wraps Tab from the last pause control to the first', () => {
    for (const sensVisible of [false, true]) {
      const el = focusTrapUi('quit-race', sensVisible);
      const event = pressOnDialog(el, 'Tab', false);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
      expect(el(sensVisible ? 'sens-pause' : 'assist-pause').focus).toHaveBeenCalledTimes(1);
    }
  });

  it('wraps Shift+Tab from the first pause control to the last', () => {
    for (const sensVisible of [false, true]) {
      const el = focusTrapUi(sensVisible ? 'sens-pause' : 'assist-pause', sensVisible);
      const event = pressOnDialog(el, 'Tab', true);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
      expect(el('quit-race').focus).toHaveBeenCalledTimes(1);
    }
  });

  it.each<[string, boolean]>([
    ['bgm-vol-pause', false],
    ['bgm-vol-pause', true],
    ['sfx-vol-pause', false],
    ['sfx-vol-pause', true],
  ])('leaves Tab on the volume sliders to the native order', (activeId, shiftKey) => {
    const el = focusTrapUi(activeId, false);
    const event = pressOnDialog(el, 'Tab', shiftKey);
    expect(event.preventDefault).toHaveBeenCalledTimes(0);
    for (const id of TRAP_TARGETS) expect(el(id).focus, id).toHaveBeenCalledTimes(0);
  });

  it('does not trap arrow keys on the volume sliders', () => {
    const el = focusTrapUi('bgm-vol-pause', false);
    for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      expect(pressOnDialog(el, key, false).preventDefault, key).toHaveBeenCalledTimes(0);
    }
    vi.stubGlobal('document', { activeElement: el('quit-race') });
    expect(pressOnDialog(el, 'ArrowRight', false).preventDefault).toHaveBeenCalledTimes(0);
  });
});
