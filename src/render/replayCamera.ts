import { sampleTrack, type Track } from '../sim';
import { widthAt } from '../sim/corridor';
import { BASE_FOV } from './cameraFov';
import { trackTurn } from './cameraLookAhead';
import { chaseCameraY, lookTargetY } from './chaseCamera';

export type ReplayCameraMode = 'chase' | 'tv' | 'onboard' | 'heli';
type Point = { x: number; y: number; z: number };

/** Heading zero points along +Z. Positive pitch looks uphill. */
export function computeReplayCamera(mode: ReplayCameraMode, track: Track, kartPos: Point,
  kartHeading: number, kartPitch: number, trackDistance: number, roadY: number) {
  const { x, y, z } = kartPos;
  const along = (distance: number, height: number) => ({
    x: x + Math.sin(kartHeading) * distance, y: height, z: z + Math.cos(kartHeading) * distance,
  });
  switch (mode) {
    case 'tv': {
      // Fit a whole number of stations so the seam has the same spacing.
      const spacing = track.length / Math.max(1, Math.round(track.length / 85));
      const station = (Math.floor(trackDistance / spacing) + 1) * spacing;
      const p = sampleTrack(track, station);
      const before = sampleTrack(track, station - 10);
      const after = sampleTrack(track, station + 10);
      const side = trackTurn(before.tx, before.tz, after.tx, after.tz) > 0 ? -1 : 1;
      const offset = side * (widthAt(track, p.distance).wallHalfWidth + 4);
      const position = { x: p.x + offset * p.nx, y: p.y + 5.5, z: p.z + offset * p.nz };
      return { position, target: along(0, y + 0.8), fov: 38 };
    }
    case 'onboard':
      return { position: along(1, y + 1.35), target: along(21, y + 1.35 + 20 * Math.tan(kartPitch)), fov: 68 };
    case 'heli':
      return { position: along(-13, y + 14), target: along(4, y), fov: 50 };
    case 'chase': {
      const position = along(-9.5, y);
      position.y = chaseCameraY(track, position.x, position.z, y, trackDistance);
      return { position, target: along(6, lookTargetY(track, y, roadY, y > roadY)), fov: BASE_FOV };
    }
  }
}
