import { projectToTrack, rollAt, sampleTrack, surfaceHeightAt, type Track } from '../sim';
import { widthAt } from '../sim/corridor';

/** Chase camera lift above the kart. */
export const CHASE_CAMERA_LIFT = 5.1;
/** Minimum height of the chase camera over the kart's own road at the camera's XZ. */
export const CHASE_ROAD_CLEARANCE = 1.5;
/** Camera and look-target follow rate (1/s). */
export const CAMERA_FOLLOW_RATE = 7;
/** Height of the look target above the kart. */
export const LOOK_TARGET_LIFT = 1.35;
/** A rendered kart moving farther than this between frames was teleported (respawn), not driven. */
export const TELEPORT_DISTANCE = 15;

/**
 * Height of the road under (x, z) near `hintDistance`. The projection is windowed around that
 * station; beyond the window its global search is level-hinted by the road height there (never an
 * airborne kart's height), so a crossing road above or below the camera is ignored.
 */
export function ownRoadHeightAt(track: Track, x: number, z: number, hintDistance: number): number {
  const p = projectToTrack(track, x, z, hintDistance, sampleTrack(track, hintDistance).y);
  if (rollAt(track, p.distance) === 0) return p.height;
  const half = widthAt(track, p.distance).wallHalfWidth;
  return surfaceHeightAt(track, p.distance, Math.max(-half, Math.min(half, p.offset)));
}

/**
 * Chase camera height at (x, z): the fixed lift above the kart, raised only when the road behind
 * (a crest or plunge) would come within CHASE_ROAD_CLEARANCE of the camera. Elsewhere it is
 * exactly kartY + CHASE_CAMERA_LIFT, so ordinary courses render unchanged.
 */
export function chaseCameraY(track: Track, x: number, z: number, kartY: number, kartDistance: number): number {
  return Math.max(kartY + CHASE_CAMERA_LIFT, ownRoadHeightAt(track, x, z, kartDistance) + CHASE_ROAD_CLEARANCE);
}

/**
 * The smoothed camera trails the desired point, so the clearance is enforced again at its final
 * XZ. `hintDistance` is the camera's own station (the kart's, less the trail along the track).
 * Returns `y` itself whenever it already clears the road, which every legacy course does.
 */
export function chaseCameraFloor(track: Track, x: number, y: number, z: number, hintDistance: number): number {
  return Math.max(y, ownRoadHeightAt(track, x, z, hintDistance) + CHASE_ROAD_CLEARANCE);
}

/**
 * Look-target height. On a physics (M11) course an airborne kart's target rides half the jump arc
 * above the road under it, so a 6 m jump bobs the view by 3 m; the arc is zero at take-off and
 * landing, so there is no step. Otherwise (grounded, or any legacy course) it is exactly
 * kartY + LOOK_TARGET_LIFT, as before.
 */
export function lookTargetY(track: Track, kartY: number, roadY: number, airborne: boolean): number {
  return (airborne && track.def.physics !== undefined ? (kartY + roadY) / 2 : kartY) + LOOK_TARGET_LIFT;
}
