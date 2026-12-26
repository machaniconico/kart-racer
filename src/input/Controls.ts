import { mirrorInputFrame } from '../sim/mirror';
import type { InputFrame, InputSource, RaceState } from '../sim/types';
import { playerSteerToSim } from '../sim/steer';
import { applySteerAssist } from './assist';

type TouchAction = 'steer' | 'throttle' | 'brake' | 'drift' | 'item' | 'rearView';

const REAR_VIEW_KEYS = new Set(['KeyB', 'KeyC']);
const REAR_VIEW_BUTTONS = [8, 10, 11]; // Back/Select, L3, R3.
const GAME_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight', 'KeyE',
  ...REAR_VIEW_KEYS,
]);
const ITEM_KEYS = new Set(['ShiftLeft', 'ShiftRight', 'KeyE']);

const neutral = (): InputFrame => ({
  steer: 0, throttle: 0, brake: false, drift: false, useItem: false,
});
const STEER_DEADZONE = 0.04;
const SENSITIVITY_LEVELS = 5;
const SENSITIVITY_DEFAULT = 3;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Touch steering curve: sign(x) * n^gamma, where n is the input past the dead zone rescaled to 0..1.
 * Level 1 is gentlest (gamma 2.2), level 5 is linear (gamma 1.0).
 */
export function touchSteerCurve(raw: number, level: number): number {
  if (Number.isNaN(raw)) return 0;
  const lv = Number.isNaN(level) ? SENSITIVITY_DEFAULT : clamp(Math.round(level), 1, SENSITIVITY_LEVELS);
  const gamma = 1 + ((SENSITIVITY_LEVELS - lv) * 1.2) / (SENSITIVITY_LEVELS - 1);
  const magnitude = Math.abs(clamp(raw, -1, 1));
  if (magnitude < STEER_DEADZONE) return 0;
  return Math.sign(raw) * Math.pow((magnitude - STEER_DEADZONE) / (1 - STEER_DEADZONE), gamma);
}

/** Converts every local input device into the same fixed-tick simulation input. */
export class Controls implements InputSource {
  mirrored = false;
  private touchMode: boolean;
  private enabled = false;
  private auto = false;
  private touchAuto = true;
  private autoPreference: boolean | null = null;
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, { action: TouchAction; element: HTMLElement }>();
  private readonly listeners: Array<() => void> = [];
  private readonly pad: HTMLElement | null;
  private readonly knob: HTMLElement | null;
  private readonly autoButton: HTMLButtonElement | null;
  private steering = 0;
  private sensitivity = SENSITIVITY_DEFAULT;
  private assistPreference: boolean | null = null;
  private itemQueued = false;
  // A gamepad item button still held across reset() stays ignored until it is released.
  private gamepadItemSuppressed = false;
  private readonly suppressedRearViewButtons = new Set<number>();
  // Previous frame state of gamepad menu buttons so presses fire once on the rising edge.
  private prevGamepadMenu = { confirm: false, cancel: false, pause: false };
  // After reset(), auto-repeat from an item key held across the reset must not re-arm useItem.
  // Each key is unblocked only by its own fresh press or release.
  private readonly repeatBlockedItemKeys = new Set<string>();

  constructor(private readonly root: HTMLElement) {
    this.touchMode = window.matchMedia?.('(pointer: coarse)').matches === true;
    this.auto = this.isTouch;
    this.pad = root.querySelector<HTMLElement>('#steering-pad');
    this.knob = root.querySelector<HTMLElement>('#steering-knob');
    this.autoButton = root.querySelector<HTMLButtonElement>('#auto-accelerate');
    const rearViewButton = root.querySelector<HTMLElement>('#rear-view');
    root.classList.toggle('touch-device', this.isTouch);

    this.listen(window, 'keydown', this.onKeyDown as EventListener);
    this.listen(window, 'keyup', this.onKeyUp as EventListener);
    this.listen(window, 'blur', () => this.reset());
    this.listen(document, 'visibilitychange', () => {
      if (document.hidden) this.reset();
    });
    this.listen(root, 'pointerdown', ((event: PointerEvent) => {
      if (event.pointerType === 'touch' && event.target !== rearViewButton) this.setTouchMode(true);
    }) as EventListener, { capture: true });
    this.listen(root, 'contextmenu', (event) => {
      if (this.enabled) event.preventDefault();
    });
    // touch-action handles Pointer Events; these also cover older WebKit gestures.
    this.listen(root, 'touchmove', ((event: TouchEvent) => {
      const scrollable = event.target instanceof Element && event.target.closest('.results-content, .title-screen, .garage-controls, .pause-content');
      if (event.cancelable && (!scrollable || event.touches.length !== 1)) event.preventDefault();
    }) as EventListener, { passive: false });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      this.listen(root, type, (event) => {
        if (event.cancelable) event.preventDefault();
      }, { passive: false });
    }

    this.bindPointer(this.pad, 'steer');
    this.bindPointer(root.querySelector<HTMLElement>('#accelerate'), 'throttle');
    this.bindPointer(root.querySelector<HTMLElement>('#brake'), 'brake');
    this.bindPointer(root.querySelector<HTMLElement>('#drift'), 'drift');
    this.bindPointer(rearViewButton, 'rearView');
    const itemButton = root.querySelector<HTMLElement>('#use-item');
    this.bindPointer(itemButton, 'item');
    if (itemButton) {
      this.listen(itemButton, 'click', (event) => {
        // Pointer presses are held via this.pointers. Keyboard/AT activation is a one-tick pulse.
        if (this.enabled && (event as MouseEvent).detail === 0) this.itemQueued = true;
      });
    }
    if (this.autoButton) {
      this.listen(this.autoButton, 'click', () => {
        this.setAutoAcceleratePreference(!this.autoAccelerate);
        this.root.dispatchEvent(new Event('auto-accelerate-change'));
      });
    }
    this.applyAutoAccelerate(this.auto);
  }

  get isTouch(): boolean {
    return this.touchMode;
  }

  get autoAccelerate(): boolean {
    return this.autoPreference ?? this.auto;
  }

  get rearView(): boolean {
    if (!this.enabled) return false;
    const pad = this.pickGamepad();
    let gamepadHeld = false;
    for (const index of REAR_VIEW_BUTTONS) {
      if (!pad?.buttons[index]?.pressed) this.suppressedRearViewButtons.delete(index);
      else if (!this.suppressedRearViewButtons.has(index)) gamepadHeld = true;
    }
    for (const key of REAR_VIEW_KEYS) if (this.keys.has(key)) return true;
    return gamepadHeld || this.hasPointer('rearView');
  }

  setAutoAccelerate(value: boolean): void {
    this.touchAuto = value;
    this.applyAutoAccelerate(value);
  }

  setAutoAcceleratePreference(enabled: boolean): void {
    this.autoPreference = enabled;
    this.touchAuto = enabled;
    this.applyAutoAccelerate(enabled);
  }

  get steerSensitivity(): number {
    return this.sensitivity;
  }

  setSteerSensitivity(level: number): void {
    this.sensitivity = Number.isNaN(level) ? SENSITIVITY_DEFAULT : clamp(Math.round(level), 1, SENSITIVITY_LEVELS);
  }

  get steerAssist(): boolean {
    return this.assistPreference ?? this.isTouch;
  }

  setSteerAssist(enabled: boolean): void {
    this.assistPreference = enabled;
  }

  private applyAutoAccelerate(value: boolean): void {
    this.auto = value;
    this.autoButton?.setAttribute('aria-pressed', String(value));
    this.autoButton?.classList.toggle('active', value);
  }

  setEnabled(value: boolean): void {
    if (this.enabled === value) return;
    this.enabled = value;
    this.reset();
  }

  sample(state: RaceState, kartId: number): InputFrame {
    const gamepad = this.readGamepad();
    if (gamepad.steer !== 0 || gamepad.throttle > 0 || gamepad.brake || gamepad.drift || gamepad.useItem) {
      // A fresh gamepad press switches devices without becoming a held-across-reset press.
      const suppressed = this.gamepadItemSuppressed;
      this.setTouchMode(false);
      this.gamepadItemSuppressed = suppressed;
    }
    if (!gamepad.useItem) this.gamepadItemSuppressed = false;
    if (this.gamepadItemSuppressed) gamepad.useItem = false;

    if (!this.enabled || state.phase !== 'racing') {
      this.itemQueued = false;
      // Start dash (M12-25): before GO only throttle reaches the sim; steer, drift and items stay neutral.
      return this.enabled && state.phase === 'countdown' ? { ...neutral(), throttle: this.countdownThrottle(gamepad) } : neutral();
    }

    const left = this.keys.has('ArrowLeft') || this.keys.has('KeyA');
    const right = this.keys.has('ArrowRight') || this.keys.has('KeyD');
    const keyboardSteer = Number(right) - Number(left);
    const steer = keyboardSteer !== 0 ? keyboardSteer : (this.hasPointer('steer') ? this.steering : gamepad.steer);
    const brake = this.keys.has('ArrowDown') || this.keys.has('KeyS') || this.hasPointer('brake') || gamepad.brake;
    const accelerating = this.autoAccelerate || this.keys.has('ArrowUp') || this.keys.has('KeyW') || this.hasPointer('throttle');
    const frame: InputFrame = {
      steer: playerSteerToSim(clamp(steer, -1, 1)),
      throttle: brake ? 0 : Math.max(Number(accelerating), gamepad.throttle),
      brake,
      drift: this.keys.has('Space') || this.hasPointer('drift') || gamepad.drift,
      useItem: this.itemQueued || this.itemHeld() || gamepad.useItem,
      ...(this.rearView ? { rearThrow: true } : {}),
    };
    this.itemQueued = false;
    const kart = state.karts.find((candidate) => candidate.id === kartId);
    const input = mirrorInputFrame(frame, this.mirrored);
    return this.steerAssist && kart ? applySteerAssist(state, kart, input, 1) : input;
  }

  private countdownThrottle(gamepad: InputFrame): number {
    const brake = this.keys.has('ArrowDown') || this.keys.has('KeyS') || this.hasPointer('brake') || gamepad.brake;
    const accelerating = this.autoAccelerate || this.keys.has('ArrowUp') || this.keys.has('KeyW') || this.hasPointer('throttle');
    return brake ? 0 : Math.max(Number(accelerating), gamepad.throttle);
  }

  reset(): void {
    this.keys.clear();
    this.itemQueued = false;
    this.gamepadItemSuppressed = this.readGamepad().useItem;
    // An already-held button must be released before it can rearm the camera after a reset.
    const pad = this.pickGamepad();
    this.suppressedRearViewButtons.clear();
    for (const index of REAR_VIEW_BUTTONS) {
      if (pad?.buttons[index]?.pressed) this.suppressedRearViewButtons.add(index);
    }
    for (const key of ITEM_KEYS) this.repeatBlockedItemKeys.add(key);
    const held = [...this.pointers.entries()];
    this.pointers.clear();
    for (const [pointerId, { element }] of held) {
      element.classList.remove('is-pressed');
      try {
        if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
      } catch { /* The browser may already have cancelled the pointer. */ }
    }
    this.steering = 0;
    this.moveKnob(0, 0);
  }

  dispose(): void {
    this.enabled = false;
    this.reset();
    for (const remove of this.listeners) remove();
    this.listeners.length = 0;
  }

  private listen(target: EventTarget, type: string, handler: EventListener, options?: AddEventListenerOptions): void {
    target.addEventListener(type, handler, options);
    this.listeners.push(() => target.removeEventListener(type, handler, options));
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Keys aimed at a form control (e.g. the sensitivity slider) and Tab navigation are not driving input.
    const tag = (event.target as Element | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || event.code === 'Tab') return;
    // Shift alone (e.g. Shift+Tab in a menu) is not gameplay while the race is not accepting input.
    if (!this.enabled && ITEM_KEYS.has(event.code) && event.code.startsWith('Shift')) return;
    if (REAR_VIEW_KEYS.has(event.code)) {
      if (event.repeat && !this.keys.has(event.code)) return;
    } else {
      this.setTouchMode(false);
      if (this.autoPreference === null) this.applyAutoAccelerate(false);
    }
    if (!this.enabled || !GAME_KEYS.has(event.code)) return;
    event.preventDefault();
    if (this.repeatBlockedItemKeys.has(event.code)) {
      if (event.repeat) return;
      this.repeatBlockedItemKeys.delete(event.code);
    }
    this.keys.add(event.code);
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (this.enabled && GAME_KEYS.has(event.code)) event.preventDefault();
    this.keys.delete(event.code);
    this.repeatBlockedItemKeys.delete(event.code);
  };

  private setTouchMode(value: boolean): void {
    if (this.touchMode === value) return;
    this.reset();
    this.touchMode = value;
    this.root.classList.toggle('touch-device', value);
    this.applyAutoAccelerate(this.autoPreference ?? (value ? this.touchAuto : false));
    this.root.dispatchEvent(new Event('input-device-change'));
  }

  private bindPointer(element: HTMLElement | null, action: TouchAction): void {
    if (!element) return;
    this.listen(element, 'control-disabled', () => {
      for (const [pointerId, pointer] of this.pointers) {
        if (pointer.element !== element) continue;
        this.pointers.delete(pointerId);
        try {
          if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
        } catch { /* The pointer may already have ended. */ }
      }
      element.classList.remove('is-pressed');
      if (action === 'item') this.itemQueued = false;
    });
    this.listen(element, 'pointerdown', ((event: PointerEvent) => {
      if (!this.enabled || element.matches(':disabled') || (event.pointerType === 'mouse' && event.button !== 0)) return;
      if (action === 'steer' && this.hasPointer('steer')) return;
      this.pointers.set(event.pointerId, { action, element });
      element.classList.add('is-pressed');
      try { element.setPointerCapture(event.pointerId); } catch { /* Capture is best effort. */ }
      if (action === 'steer') this.updateSteering(event);
    }) as EventListener);
    this.listen(element, 'pointermove', ((event: PointerEvent) => {
      if (this.pointers.get(event.pointerId)?.action === 'steer') this.updateSteering(event);
    }) as EventListener);
    const release = ((event: PointerEvent) => {
      const pointer = this.pointers.get(event.pointerId);
      if (!pointer) return;
      this.pointers.delete(event.pointerId);
      if (![...this.pointers.values()].some((held) => held.element === element)) element.classList.remove('is-pressed');
      if (pointer.action === 'steer') {
        this.steering = 0;
        this.moveKnob(0, 0);
      }
    }) as EventListener;
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) this.listen(element, type, release);
  }

  private updateSteering(event: PointerEvent): void {
    if (!this.pad) return;
    const bounds = this.pad.getBoundingClientRect();
    const radius = Math.max(1, Math.min(bounds.width, bounds.height) * 0.36);
    let x = event.clientX - bounds.left - bounds.width / 2;
    let y = event.clientY - bounds.top - bounds.height / 2;
    const distance = Math.hypot(x, y);
    if (distance > radius) { x *= radius / distance; y *= radius / distance; }
    const raw = clamp(x / radius, -1, 1);
    this.steering = touchSteerCurve(raw, this.sensitivity);
    this.moveKnob(x, y);
  }

  private moveKnob(x: number, y: number): void {
    if (this.knob) this.knob.style.transform = `translate(${x}px, ${y}px)`;
  }

  private itemHeld(): boolean {
    for (const key of ITEM_KEYS) if (this.keys.has(key)) return true;
    return this.hasPointer('item');
  }

  private hasPointer(action: TouchAction): boolean {
    for (const pointer of this.pointers.values()) if (pointer.action === action) return true;
    return false;
  }

  /** Polls gamepad menu/system buttons (A=confirm, B=cancel, Start/Options=pause) as rising-edge pulses. */
  pollGamepadMenu(): { confirm: boolean; cancel: boolean; pause: boolean } {
    const pad = this.pickGamepad();
    const pressed = (index: number): boolean => pad?.buttons[index]?.pressed ?? false;
    const now = {
      confirm: pressed(0),
      cancel: pressed(1),
      pause: pressed(9),
    };
    const pulse = {
      confirm: now.confirm && !this.prevGamepadMenu.confirm,
      cancel: now.cancel && !this.prevGamepadMenu.cancel,
      pause: now.pause && !this.prevGamepadMenu.pause,
    };
    this.prevGamepadMenu = now;
    return pulse;
  }

  private pickGamepad(): Gamepad | undefined {
    try {
      const pads = navigator.getGamepads?.();
      if (!pads) return undefined;
      const connected = [...pads].filter((candidate): candidate is Gamepad => Boolean(candidate?.connected));
      if (connected.length <= 1) return connected[0];
      // Prefer a pad currently receiving input, then standard-mapped pads, then the first connected pad.
      const isActive = (pad: Gamepad): boolean =>
        pad.buttons.some((button) => button?.pressed || (button?.value ?? 0) > 0.2) ||
        pad.axes.some((axis) => Math.abs(axis ?? 0) > 0.2);
      return connected.find(isActive) ?? connected.find((pad) => pad.mapping === 'standard') ?? connected[0];
    } catch {
      // Sandboxed documents and some browsers disable Gamepad API access.
      return undefined;
    }
  }

  private readGamepad(): InputFrame {
    const pad = this.pickGamepad();
    if (!pad) return neutral();
    const value = (index: number): number => pad.buttons[index]?.value ?? 0;
    const pressed = (index: number): boolean => pad.buttons[index]?.pressed ?? false;
    const axis = pad.axes[0] ?? 0;
    const stick = Math.abs(axis) > 0.14 ? Math.sign(axis) * (Math.abs(axis) - 0.14) / 0.86 : 0;
    return {
      steer: clamp(pressed(14) || pressed(15) ? Number(pressed(15)) - Number(pressed(14)) : stick, -1, 1),
      throttle: clamp(Math.max(value(7), value(0)), 0, 1),
      brake: value(6) > 0.2 || pressed(1),
      drift: pressed(2),
      useItem: pressed(5) || pressed(4) || pressed(3),
    };
  }
}
