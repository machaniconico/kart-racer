import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controls, touchSteerCurve } from './Controls';
import { createRace, stepRace, type InputFrame } from '../sim/index';

// Lightweight fake DOM: just enough surface for Controls (no happy-dom/jsdom dependency).
class FakeElement extends EventTarget {
  readonly classes = new Set<string>();
  readonly style: Record<string, string> = {};
  readonly children = new Map<string, FakeElement>();
  rect = { left: 0, top: 0, width: 200, height: 200 };
  readonly classList = {
    add: (name: string) => void this.classes.add(name),
    remove: (name: string) => void this.classes.delete(name),
    toggle: (name: string, force?: boolean) => {
      if (force ?? !this.classes.has(name)) this.classes.add(name);
      else this.classes.delete(name);
    },
  };
  setAttribute(): void {}
  matches(): boolean { return false; }
  hasPointerCapture(): boolean { return false; }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  getBoundingClientRect() { return this.rect; }
  querySelector(selector: string): FakeElement | null { return this.children.get(selector) ?? null; }
}

const IDS = ['steering-pad', 'steering-knob', 'auto-accelerate', 'accelerate', 'brake', 'drift', 'use-item', 'rear-view'];

function fire(target: EventTarget, type: string, props: Record<string, unknown> = {}): void {
  const event = new Event(type, { cancelable: true });
  Object.assign(event, props);
  target.dispatchEvent(event);
}

const neutral: InputFrame = { steer: 0, throttle: 0, brake: false, drift: false, useItem: false };

let win: EventTarget;
let root: FakeElement;
let controls: Controls;
let gamepads: unknown[] = [];

beforeEach(() => {
  win = new EventTarget();
  root = new FakeElement();
  for (const id of IDS) root.children.set(`#${id}`, new FakeElement());
  gamepads = [];
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('navigator', { getGamepads: () => gamepads });
  controls = new Controls(root as unknown as HTMLElement);
  controls.setEnabled(true);
  controls.setAutoAccelerate(true); // keep the kart moving so steering is observable
});

afterEach(() => {
  controls.dispose();
  vi.unstubAllGlobals();
});

/** Lateral displacement on screen (camera right) after driving with the frames Controls.sample() produces. */
function screenRightFromControls(): number {
  const state = createRace(1);
  const me = state.karts.find((kart) => kart.human)!;
  const framesFor = (frame: InputFrame | null) =>
    state.karts.map((kart) => (kart.id === me.id && frame ? frame : { ...neutral }));
  while (state.phase !== 'racing') stepRace(state, framesFor(null));
  for (let i = 0; i < 60; i++) stepRace(state, framesFor({ ...neutral, throttle: 1 }));
  const { heading, x, z } = me;
  for (let i = 0; i < 40; i++) stepRace(state, framesFor(controls.sample(state, me.id)));
  return (me.x - x) * -Math.cos(heading) + (me.z - z) * Math.sin(heading);
}

const RIGHT = 0.5;
const LEFT = -0.5;

describe('Controls touchmove', () => {
  it.each([
    { insidePause: true, fingers: 1, prevented: false },
    { insidePause: true, fingers: 2, prevented: true },
    { insidePause: false, fingers: 1, prevented: true },
  ])('sets defaultPrevented to $prevented for $fingers finger(s) with insidePause=$insidePause', ({ insidePause, fingers, prevented }) => {
    vi.stubGlobal('Element', FakeElement);
    Object.assign(root, {
      closest: (selectors: string) => insidePause && selectors.split(/,\s*/).includes('.pause-content') ? root : null,
    });
    const event = new Event('touchmove', { cancelable: true });
    Object.assign(event, { touches: Array(fingers) });
    root.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(prevented);
  });
});

describe('Controls rear view', () => {
  const rearPad = (index: number, pressed: boolean) => ({
    connected: true,
    axes: [0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({
      pressed: i === index && pressed,
      value: i === index && pressed ? 1 : 0,
    })),
  });

  it.each(['KeyB', 'KeyC'])('holds and releases %s with a rear throw request', code => {
    const state = createRace(1);
    state.phase = 'racing';
    const frame = controls.sample(state, 0);
    expect(frame).toEqual({ ...neutral, throttle: 1 });
    fire(win, 'keydown', { code });
    expect(controls.rearView).toBe(true);
    expect(controls.sample(state, 0)).toEqual({ ...frame, rearThrow: true });
    fire(win, 'keyup', { code });
    expect(controls.rearView).toBe(false);
  });

  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])('releases the touch hold on %s', release => {
    const button = root.children.get('#rear-view')!;
    const pointer = { pointerType: 'touch', pointerId: 1 };
    fire(button, 'pointerdown', pointer);
    expect(controls.rearView).toBe(true);
    expect(button.classes.has('is-pressed')).toBe(true);
    fire(button, release, pointer);
    expect(controls.rearView).toBe(false);
    expect(button.classes.has('is-pressed')).toBe(false);
  });

  it.each([8, 10, 11])('holds and releases gamepad button %s without producing driving input', index => {
    const state = createRace(1);
    state.phase = 'racing';
    controls.setAutoAccelerate(false);
    gamepads = [rearPad(index, true)];
    expect(controls.rearView).toBe(true);
    expect(controls.sample(state, 0)).toEqual({ ...neutral, rearThrow: true });
    gamepads = [rearPad(index, false)];
    expect(controls.rearView).toBe(false);
  });

  it.each(['reset', 'disable', 'blur', 'hide'])('clears all hold inputs on %s', action => {
    const button = root.children.get('#rear-view')!;
    fire(win, 'keydown', { code: 'KeyB' });
    fire(button, 'pointerdown', { pointerType: 'touch', pointerId: 1 });
    gamepads = [rearPad(8, true)];
    expect(controls.rearView).toBe(true);

    if (action === 'reset') controls.reset();
    else if (action === 'disable') controls.setEnabled(false);
    else if (action === 'blur') fire(win, 'blur');
    else {
      Object.assign(document, { hidden: true });
      fire(document, 'visibilitychange');
      Object.assign(document, { hidden: false });
      fire(document, 'visibilitychange');
    }
    expect(controls.rearView).toBe(false);
    expect(button.classes.has('is-pressed')).toBe(false);
    if (action === 'disable') {
      fire(win, 'keydown', { code: 'KeyC' });
      fire(button, 'pointerdown', { pointerType: 'touch', pointerId: 2 });
      expect(controls.rearView).toBe(false);
      controls.setEnabled(true);
    }

    fire(win, 'keydown', { code: 'KeyB', repeat: true });
    expect(controls.rearView).toBe(false);
    gamepads = [rearPad(8, false)];
    expect(controls.rearView).toBe(false);
    gamepads = [rearPad(8, true)];
    expect(controls.rearView).toBe(true);
  });
});

describe('Controls steering direction (input -> sample -> sim)', () => {
  it.each([['ArrowRight'], ['KeyD']])('keyboard %s turns right on screen', (code) => {
    fire(win, 'keydown', { code: 'ArrowUp' }); // a key press turns auto-accelerate off
    fire(win, 'keydown', { code });
    expect(screenRightFromControls()).toBeGreaterThan(RIGHT);
  });

  it.each([['ArrowLeft'], ['KeyA']])('keyboard %s turns left on screen', (code) => {
    fire(win, 'keydown', { code: 'ArrowUp' }); // a key press turns auto-accelerate off
    fire(win, 'keydown', { code });
    expect(screenRightFromControls()).toBeLessThan(LEFT);
  });

  function touch(clientX: number): void {
    const pad = root.children.get('#steering-pad')!;
    const props = { pointerId: 1, pointerType: 'touch', button: 0, clientX, clientY: 100 };
    fire(pad, 'pointerdown', props);
    fire(pad, 'pointermove', props);
  }

  it('touch pad right of centre turns right on screen', () => {
    touch(190);
    expect(screenRightFromControls()).toBeGreaterThan(RIGHT);
  });

  it('touch pad left of centre turns left on screen', () => {
    touch(10);
    expect(screenRightFromControls()).toBeLessThan(LEFT);
  });

  function pad(axis: number, dpad?: 14 | 15): unknown {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    if (dpad !== undefined) buttons[dpad] = { pressed: true, value: 1 };
    return { connected: true, axes: [axis, 0], buttons };
  }

  it.each(['keyboard', 'gamepad', 'touch'])('keeps %s rightward steering right on the reflected canvas', device => {
    controls.mirrored = true;
    if (device === 'keyboard') fire(win, 'keydown', { code: 'ArrowRight' });
    if (device === 'gamepad') gamepads = [pad(1)];
    if (device === 'touch') touch(190);
    expect(-screenRightFromControls()).toBeGreaterThan(RIGHT);
  });

  it('gamepad stick right / D-pad right turns right on screen', () => {
    gamepads = [pad(1)];
    expect(screenRightFromControls()).toBeGreaterThan(RIGHT);
    gamepads = [pad(0, 15)];
    expect(screenRightFromControls()).toBeGreaterThan(RIGHT);
  });

  it('gamepad stick left / D-pad left turns left on screen', () => {
    gamepads = [pad(-1)];
    expect(screenRightFromControls()).toBeLessThan(LEFT);
    gamepads = [pad(0, 14)];
    expect(screenRightFromControls()).toBeLessThan(LEFT);
  });
});

// M12-25: the start dash counts throttle held in ticks 120..179, so a held accelerate must reach the sim
// during the countdown on every input path. Steer, drift and item stay neutral until GO.
describe('countdown start dash input', () => {
  const held = { ...neutral, throttle: 1 };
  function holdKeyboard(): void {
    for (const code of ['ArrowUp', 'ArrowLeft', 'Space', 'KeyE']) fire(win, 'keydown', { code });
  }
  function holdTouch(): void {
    const props = { pointerId: 1, pointerType: 'touch', button: 0, clientX: 10, clientY: 100 };
    fire(root.children.get('#accelerate')!, 'pointerdown', { ...props, pointerId: 2 });
    fire(root.children.get('#drift')!, 'pointerdown', { ...props, pointerId: 3 });
    fire(root.children.get('#use-item')!, 'pointerdown', { ...props, pointerId: 4 });
    fire(root.children.get('#steering-pad')!, 'pointerdown', props);
    fire(root.children.get('#steering-pad')!, 'pointermove', props);
  }
  function holdGamepad(): void {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    for (const index of [7, 2, 5, 14]) buttons[index] = { pressed: true, value: 1 };
    gamepads = [{ connected: true, axes: [-1, 0], buttons }];
  }

  it.each([['keyboard', holdKeyboard], ['touch', holdTouch], ['gamepad', holdGamepad]] as const)
  ('passes only a held %s accelerate before GO and earns the 1.0 s rocket start', (_, hold) => {
    controls.setAutoAccelerate(false);
    const state = createRace(1);
    const me = state.karts.find((kart) => kart.human)!;
    const step = () => stepRace(state, state.karts.map((kart) => kart.id === me.id ? controls.sample(state, me.id) : { ...neutral }));
    expect(controls.sample(state, me.id)).toEqual(neutral);
    while (state.tick < 155) step();
    hold();
    expect(controls.sample(state, me.id)).toEqual(held);
    const start = { x: me.x, z: me.z, heading: me.heading };
    while (state.phase === 'countdown') step();
    expect(state.tick).toBe(180);
    expect(me.boostTime).toBe(1.0);
    expect({ x: me.x, z: me.z, heading: me.heading }).toEqual(start);
    expect(state.events).toContainEqual({ type: 'boost', kartId: me.id, value: 2 });
    // After GO the same hold steers and drifts as usual.
    const racing = controls.sample(state, me.id);
    expect(racing.throttle).toBe(1);
    expect(racing.steer).not.toBe(0);
  });

  it('stays neutral before GO when the controls are disabled', () => {
    const state = createRace(1);
    const me = state.karts.find((kart) => kart.human)!;
    controls.setEnabled(false);
    fire(win, 'keydown', { code: 'ArrowUp' });
    expect(controls.sample(state, me.id)).toEqual(neutral);
  });
});

describe('touch steering sensitivity curve', () => {
  const levels = [1, 2, 3, 4, 5];

  it.each(levels)('level %i is monotone, odd, and reaches +-1 at the edges', (level) => {
    let prev = -Infinity;
    for (let raw = -1; raw <= 1.0001; raw += 0.01) {
      const out = touchSteerCurve(raw, level);
      expect(out).toBeGreaterThanOrEqual(prev);
      prev = out;
    }
    expect(touchSteerCurve(1, level)).toBeCloseTo(1, 10);
    expect(touchSteerCurve(-1, level)).toBeCloseTo(-1, 10);
    expect(touchSteerCurve(0.03, level)).toBe(0);
    expect(touchSteerCurve(-0.5, level)).toBe(-touchSteerCurve(0.5, level));
  });

  it('returns 0 for NaN input and the default curve for NaN level', () => {
    expect(touchSteerCurve(NaN, 3)).toBe(0);
    expect(touchSteerCurve(0.5, NaN)).toBe(touchSteerCurve(0.5, 3));
  });

  it('ignores key presses aimed at a form control but still switches to keyboard mode otherwise', () => {
    (win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: true });
    const touchControls = new Controls(root as unknown as HTMLElement);
    expect(touchControls.isTouch).toBe(true);
    const keyAt = (code: string, tagName: string): void => {
      const event = new Event('keydown', { cancelable: true });
      Object.defineProperty(event, 'code', { value: code });
      Object.defineProperty(event, 'target', { value: { tagName } });
      win.dispatchEvent(event);
    };
    keyAt('ArrowRight', 'INPUT');
    keyAt('Tab', 'BUTTON');
    expect(touchControls.isTouch).toBe(true);
    keyAt('ArrowRight', 'DIV');
    expect(touchControls.isTouch).toBe(false);
    touchControls.dispose();
  });

  it('is continuous at the dead-zone edge', () => {
    for (const level of levels) expect(touchSteerCurve(0.0401, level)).toBeLessThan(0.001);
  });

  it('is below linear near the centre except at the linear level, and gentler at lower levels', () => {
    const linear = (0.3 - 0.04) / 0.96;
    expect(touchSteerCurve(0.3, 5)).toBeCloseTo(linear, 10);
    for (const level of [1, 2, 3, 4]) expect(touchSteerCurve(0.3, level)).toBeLessThan(linear);
    for (let level = 1; level < 5; level++) expect(touchSteerCurve(0.3, level)).toBeLessThan(touchSteerCurve(0.3, level + 1));
  });

  it('applies the setting to the sampled touch steer (sim sign flip aside)', () => {
    const state = createRace(1);
    while (state.phase !== 'racing') stepRace(state, state.karts.map(() => ({ ...neutral })));
    const pad = root.children.get('#steering-pad')!;
    const props = { pointerId: 1, pointerType: 'touch', button: 0, clientX: 130, clientY: 100 };
    fire(pad, 'pointerdown', props);
    const at = (level: number): number => {
      controls.setSteerSensitivity(level);
      fire(pad, 'pointermove', props);
      return Math.abs(controls.sample(state, 0).steer);
    };
    const gentle = at(1);
    const sharp = at(5);
    expect(gentle).toBeGreaterThan(0);
    expect(gentle).toBeLessThan(sharp);
  });
});

describe('auto-accelerate preference (PC & touch)', () => {
  it('keeps auto-accelerate active during keyboard steering and yields to brake', () => {
    controls.setAutoAcceleratePreference(true);
    const state = createRace(1);
    while (state.phase !== 'racing') stepRace(state, state.karts.map(() => ({ ...neutral })));
    fire(win, 'keydown', { code: 'ArrowRight' });
    const steering = controls.sample(state, 0);
    expect(controls.autoAccelerate).toBe(true);
    expect(steering.throttle).toBe(1);
    expect(steering.steer).not.toBe(0);
    fire(win, 'keydown', { code: 'ArrowDown' });
    const braking = controls.sample(state, 0);
    expect(braking.brake).toBe(true);
    expect(braking.throttle).toBe(0);
  });

  it('toggles preference and dispatches auto-accelerate-change from the touch button', () => {
    const onChange = vi.fn();
    root.addEventListener('auto-accelerate-change', onChange);
    controls.setAutoAcceleratePreference(false);
    fire(root.children.get('#auto-accelerate')!, 'click');
    expect(controls.autoAccelerate).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    fire(root.children.get('#auto-accelerate')!, 'click');
    expect(controls.autoAccelerate).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('keeps auto-accelerate active with gamepad steering, supports LB item, and yields to brake', () => {
    controls.setAutoAcceleratePreference(true);
    const state = createRace(1);
    while (state.phase !== 'racing') stepRace(state, state.karts.map(() => ({ ...neutral })));
    const makePad = (pressedIndices: number[], axis = 0, mapping = 'standard') => ({
      connected: true,
      mapping,
      axes: [axis, 0],
      buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressedIndices.includes(i), value: pressedIndices.includes(i) ? 1 : 0 })),
    });
    // Idle virtual pad first, active standard pad second: pickGamepad must select the active pad.
    gamepads = [makePad([], 0, ''), makePad([4], 0.8, 'standard')];
    const frame = controls.sample(state, 0);
    expect(controls.autoAccelerate).toBe(true);
    expect(frame.throttle).toBe(1);
    expect(frame.steer).not.toBe(0);
    expect(frame.useItem).toBe(true);
    // Pressing B (1) brakes and cuts throttle to 0 even with auto-accelerate enabled.
    gamepads = [makePad([], 0, ''), makePad([1], 0, 'standard')];
    const braking = controls.sample(state, 0);
    expect(braking.brake).toBe(true);
    expect(braking.throttle).toBe(0);
  });

  it('emits rising-edge pulses from pollGamepadMenu for A, B and Start', () => {
    const makePad = (pressedIndices: number[]) => ({
      connected: true,
      mapping: 'standard',
      axes: [0, 0],
      buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressedIndices.includes(i), value: pressedIndices.includes(i) ? 1 : 0 })),
    });
    gamepads = [makePad([0, 9])];
    expect(controls.pollGamepadMenu()).toEqual({ confirm: true, cancel: false, pause: true });
    // Holding the same buttons does not re-fire.
    expect(controls.pollGamepadMenu()).toEqual({ confirm: false, cancel: false, pause: false });
    // Releasing and pressing B fires cancel once.
    gamepads = [makePad([1])];
    expect(controls.pollGamepadMenu()).toEqual({ confirm: false, cancel: true, pause: false });
    expect(controls.pollGamepadMenu()).toEqual({ confirm: false, cancel: false, pause: false });
  });
});
