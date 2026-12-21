import type * as THREE from 'three';
import type { CourseMaterials } from './courseMaterials';
import type { Track } from '../../sim';

export type AtmosphereKind =
  | 'petals' | 'pollen' | 'snow' | 'blizzard' | 'embers' | 'sand'
  | 'neonRain' | 'fireflies' | 'spray' | 'crystals' | 'stardust' | 'wind';

export interface AtmosphereSpec {
  readonly kind: AtmosphereKind;
  readonly color: number;
  readonly secondaryColor?: number;
  readonly count: number;
  readonly size: number;
  /** Downward fall speed in m/s (negative rises upward, e.g. volcanic embers). */
  readonly fallSpeed: number;
  /** Ambient horizontal sway/drift speed in m/s. */
  readonly driftSpeed: number;
  readonly opacity: number;
}

export interface SceneryBudget {
  readonly trees: number;
  readonly rocks: number;
  readonly flowers: number;
}

/** Theme builders attach owned resources to the course group for disposal. */
export interface CourseTheme {
  readonly colors: {
    readonly sky: number;
    readonly skyTop: number;
    readonly skyBottom: number;
    readonly ground: number;
    readonly road: number;
    readonly deck?: number;
    readonly pillar?: number;
    readonly shoulder: number;
    readonly line: number;
    readonly curb: readonly [number, number];
    readonly rail: number;
    readonly post: number;
    readonly dash: number;
    readonly gate: number;
    readonly bannerBackground: string;
    readonly bannerText: string;
    readonly checker: readonly [number, number];
    readonly signBackground: string;
    readonly signText: string;
    readonly surfaces: Readonly<Record<'ice' | 'boost' | 'jump', number>>;
    readonly dust?: number;
  };
  readonly fog: { readonly color: number; readonly near: number; readonly far: number };
  readonly terrain?: 'suspended' | 'plaza';
  readonly sky?: { readonly preset: 'day' | 'dusk' | 'night' | 'space' | 'cave' };
  readonly lighting: {
    readonly exposure?: number;
    readonly environmentIntensity?: number;
    readonly hemisphere: { readonly sky: number; readonly ground: number; readonly intensity: number };
    readonly sun: {
      readonly color: number;
      readonly intensity: number;
      readonly position: readonly [number, number, number];
      readonly offset: readonly [number, number, number];
    };
  };
  readonly signFractions: readonly number[];
  readonly budget: SceneryBudget;
  readonly atmosphere?: AtmosphereSpec;
  buildProps(track: Track, scene: THREE.Group, budget: SceneryBudget, materials?: CourseMaterials): void;
  buildLandmarks(track: Track, scene: THREE.Group, materials?: CourseMaterials): void;
}
