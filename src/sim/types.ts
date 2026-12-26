import type { SpeedClass } from './speedClass';
import type { ItemType, KartEffects, ProjectileKind, ProjectileState, TrapKind } from './itemTypes';
import type { KartClass } from './kartClasses';
export type { SpeedClass } from './speedClass';
export type { ItemType } from './itemTypes';

export interface InputFrame {
  steer: number;
  throttle: number;
  brake: boolean;
  drift: boolean;
  useItem: boolean;
  /** Rear-throw request; only `true` is meaningful. Absent in canonical frames when not active. */
  rearThrow?: boolean;
}

export interface InputSource {
  sample(state: RaceState, kartId: number): InputFrame;
}

export interface RacerSpec {
  name: string; color: number; human: boolean;
  /** Omitted or 'balanced' keeps every multiplier at 1 (legacy behaviour). */
  kartClass?: KartClass;
}
/** Profiles are in slot order; omitted slots use CPU defaults. */
export type CpuLevel = 'easy' | 'normal' | 'hard';
export const CPU_LEVELS: readonly CpuLevel[] = ['easy', 'normal', 'hard'];
export function isCpuLevel(value: unknown): value is CpuLevel {
  return (CPU_LEVELS as readonly unknown[]).includes(value);
}
export type CreateRaceOptions = RaceOptions;
export interface RaceOptions {
  speedClass?: SpeedClass;
  trackId?: TrackId; racers?: readonly RacerSpec[]; laps?: number;
  /** Defaults to 'normal', which keeps the CPU formulas bit-exact. */
  cpuLevel?: CpuLevel;
  /** 1 to 8 karts; defaults to 8. */
  karts?: number;
  /** Defaults to true. */
  itemBoxes?: boolean;
}
export interface Pose { x: number; y: number; z: number; heading: number }
export interface KartState extends Pose {
  id: number;
  name: string;
  color: number;
  human: boolean;
  /** Absent means 'balanced'; createRace only sets it for other classes so legacy state JSON is unchanged. */
  kartClass?: KartClass;
  effects: KartEffects;
  speed: number;
  steer: number;
  trackDistance: number;
  lateralOffset: number;
  lap: number;
  nextCheckpoint: number;
  lapStartTime: number;
  lapTimes: number[];
  finishTime: number | null;
  driftTime: number;
  driftDirection: number;
  /** Racing: boost seconds left. Countdown: seconds of throttle held in the start-dash window (race.ts). */
  boostTime: number;
  spinTime: number;
  hopTime: number;
  airTime: number;
  trickArmed: boolean;
  trickAnimTime: number;
  slipstreamTime: number;
  item: ItemType | null;
  wrongWay: boolean;
  startedLap: boolean;
  lapProgress: number;
  lapValid: boolean;
  previousDrift: boolean;
  previousItem: boolean;
  aiPhase: number;
  hitCooldown: number;
  /** Index into track.def.barriers of the last band touched; -1 = none. */
  lastBand: number;
}
export interface ItemBox extends Pose { id: number; respawnTime: number }
export interface Projectile extends Pose, ProjectileState {
  kind: ProjectileKind;
  id: number; ownerId: number; life: number; bounces: number;
}
export interface Trap extends Pose { kind: TrapKind; id: number; ownerId: number; life: number; age: number }
export interface RaceEvent {
  type: 'countdown' | 'go' | 'pickup' | 'hit' | 'boost' | 'lap' | 'finish' | 'use' |
    'block' | 'explode' | 'storm' | 'ink' | 'aura_start' | 'auto_start' | 'fall';
  kartId: number;
  value?: number;
  x?: number;
  z?: number;
}
export interface RaceState {
  speedClass?: SpeedClass;
  trackId: TrackId;
  laps: number;
  tick: number;
  seed: number;
  phase: 'countdown' | 'racing' | 'finished';
  countdown: number;
  racingTicks: number;
  time: number;
  karts: KartState[];
  boxes: ItemBox[];
  projectiles: Projectile[];
  traps: Trap[];
  events: RaceEvent[];
  nextEntityId: number;
  cpuLevel: CpuLevel;
}
export interface TrackSample {
  x: number; y: number; z: number;
  tx: number; tz: number; nx: number; nz: number;
  distance: number;
}
export interface TrackProjection {
  distance: number; offset: number; height: number; heading: number;
}

export type TrackId = 'meadow' | 'canyon' | 'snowpeak' | 'neon' | 'harbor' | 'forest' | 'volcano' | 'skyline'
  | 'dunes' | 'garden' | 'speedway' | 'bayou' | 'cavern' | 'temple' | 'serpentine' | 'lunar'
  | 'summit' | 'chasm' | 'velodrome' | 'spire' | 'aqueduct' | 'aurora' | 'foundry' | 'coral';

export interface WidthKey {
  readonly distance: number;
  readonly roadHalfWidth: number;
  readonly wallHalfWidth: number;
}
/** Bank in radians; |roll| ≤ 0.35 (0.9 with physics), > 0 raises the +offset side. */
export interface BankKey { readonly distance: number; readonly roll: number }
/** Deterministic motion evaluated at racingTicks × FIXED_DT seconds; countdown time is zero. */
export interface BarrierMotion {
  /** Sweep moves the lateral centre; gate varies the half-width about a fixed centre. */
  readonly kind: 'sweep' | 'gate';
  /** Nonnegative sweep displacement amplitude in metres; unused for gates. */
  readonly amplitude: number;
  /** Positive duration of one full cycle in seconds. */
  readonly period: number;
  /** Finite angular phase in radians; zero starts at the static geometry. */
  readonly phase: number;
  /** Gate's minimum half-width in metres (required for gates), greater than zero. */
  readonly minWidth?: number;
}
export interface Barrier {
  readonly from: number;
  readonly to: number;
  readonly center: number;
  readonly halfWidth: number;
  readonly taper?: number;
  readonly motion?: BarrierMotion;
  readonly scenery?: 'pillar' | 'rock' | 'building' | 'block';
}
export interface SplitSection {
  readonly name?: string;
  readonly from: number;
  readonly to: number;
  readonly lanes: readonly { readonly offsetMin: number; readonly offsetMax: number; readonly risk: 0 | 1 }[];
}

export interface SurfaceZone {
  readonly kind: 'ice' | 'boost' | 'jump' | 'dirt' | 'pit' | 'spin' | 'fall';
  readonly from: number;
  readonly to: number;
  readonly offsetMin?: number;
  readonly offsetMax?: number;
  /** Spin angular velocity in rad/s; required for spin zones, with 0 < |rate| ≤ 1.5. */
  readonly rate?: number;
  /** Jump flight time in seconds, in (0, 2.55]; omitted means 0.8. */
  readonly duration?: number;
  /** Jump arc height in metres; omitted means 2.0. */
  readonly height?: number;
  /** Required for fall zones: centreline respawn distance in lap metres. */
  readonly respawnAt?: number;
}

export interface CourseTraits {
  /** Jump flight time and arc height multiplier (e.g. 1.45 on low-gravity LUNAR). */
  readonly jumpDurationScale?: number;
  /** Base max-speed multiplier (clamped to [0.94, 1.08]). */
  readonly topSpeedScale?: number;
  /** Normal-road grip and steering response multiplier (clamped to [0.82, 1.15]). */
  readonly gripScale?: number;
  /** Drift mini-turbo charge rate multiplier (clamped to [0.85, 1.3]). */
  readonly driftChargeScale?: number;
  /** Additional boost max-speed multiplier (clamped to [0.95, 1.08]). */
  readonly boostScale?: number;
  /** Periodic lateral crosswind in m/s (strength clamped to [-2.2, 2.2]). */
  readonly wind?: { readonly strength: number; readonly period: number };
}

export interface TrackDef {
  readonly id: TrackId;
  readonly name: string;
  readonly controlPoints: readonly (readonly [x: number, y: number, z: number])[];
  readonly scale: number;
  readonly samplesPerSegment: number;
  readonly spline?: 'uniform' | 'centripetal';
  readonly roadHalfWidth: number;
  readonly wallHalfWidth: number;
  readonly checkpointCount: number;
  readonly boxRows: readonly number[];
  readonly boxLanes: readonly number[];
  readonly racingLine: readonly { readonly distance: number; readonly offset: number }[];
  readonly surfaces: readonly SurfaceZone[];
  readonly themeId: TrackId;
  readonly layoutVersion?: number;
  /** Opts into extreme-course validation and physics; absent preserves legacy behavior. */
  readonly physics?: { readonly maxRoll?: number };
  /** Course-specific driving feel modifiers (low gravity, crosswind, grip, speed, drift charge). */
  readonly traits?: CourseTraits;
  readonly widthKeys?: readonly WidthKey[];
  /** Linearly interpolated roll (rollAt), wrapping across the seam like widthKeys; absent means 0. */
  readonly bankKeys?: readonly BankKey[];
  readonly barriers?: readonly Barrier[];
  readonly splits?: readonly SplitSection[];
  /** Elevated sections in arc-length metres, for rendering only (supports under the upper pass). */
  readonly decks?: readonly { readonly from: number; readonly to: number }[];
  /** Fraction of checkpoint spacing, applied to gates 1..n-1; gate 0 stays at zero. */
  readonly checkpointPhase?: number;
  /** CPU-only max-speed factor for this course (race.ts clamps it to [0.95, 1.06]); absent means 1. */
  readonly cpuPace?: number;
}

export interface Track {
  readonly def: TrackDef;
  readonly samples: readonly Readonly<TrackSample>[];
  readonly length: number;
  readonly checkpointDistances: readonly number[];
  readonly boxPoses: readonly Readonly<Pose>[];
}
