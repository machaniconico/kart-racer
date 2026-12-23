import { quantizeInput } from '../ghost/codec';
import { MAX_GHOST_TICKS } from '../ghost/record';
import { createRace, getAIInput, stepRace, type InputFrame, type RaceOptions, type RaceState } from '../sim';

export interface ReplayOptions extends RaceOptions {
  mirrored?: boolean;
  seed: number;
  autoRun: boolean;
}

export interface ReplayData extends ReplayOptions {
  frames: InputFrame[];
}

export class ReplayRecorder {
  private readonly frames: InputFrame[] = [];

  constructor(private readonly options: ReplayOptions) {}

  /** The live race must consume this exact frame, including during countdown. */
  push(input: InputFrame): InputFrame {
    return this.pushQuantized(quantizeInput(input));
  }

  /** Time attack already quantizes through GhostRecorder. */
  pushQuantized(frame: InputFrame): InputFrame {
    if (this.frames.length < MAX_GHOST_TICKS) this.frames.push(frame);
    return frame;
  }

  finish(): ReplayData {
    return { ...this.options, frames: this.frames.slice() };
  }
}

const INTERVAL = 300;

export class ReplayPlayer {
  state: RaceState;
  private readonly checkpoints = new Map<number, RaceState>();

  constructor(private readonly data: ReplayData) {
    this.state = createRace(data.seed, data);
  }

  get totalTicks(): number { return this.data.frames.length; }
  get currentTick(): number { return this.state.tick; }
  get finished(): boolean { return this.currentTick >= this.totalTicks || this.state.phase === 'finished'; }

  step(): void {
    if (this.finished) return;
    const input = this.data.frames[this.currentTick];
    stepRace(this.state, this.state.karts.map(({ id }) => id === 0 ? input : getAIInput(this.state, id)));
    // Cache only during playback. Never clone simulation state in the live race.
    if (this.currentTick % INTERVAL === 0 && !this.checkpoints.has(this.currentTick)) {
      this.checkpoints.set(this.currentTick, structuredClone(this.state));
    }
  }

  seek(targetTick: number): void {
    const target = Math.max(0, Math.min(this.totalTicks, Math.floor(targetTick) || 0));
    const station = Math.floor(target / INTERVAL) * INTERVAL;
    if (target < this.currentTick || station > this.currentTick) {
      const cached = this.checkpoints.get(station);
      if (cached) this.state = structuredClone(cached);
      else if (target < this.currentTick) this.state = createRace(this.data.seed, this.data);
    }
    while (this.currentTick < target && !this.finished) this.step();
  }
}
