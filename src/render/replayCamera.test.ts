import { expect, it } from 'vitest';
import { getTrack, sampleTrack } from '../sim';
import { widthAt } from '../sim/corridor';
import { computeReplayCamera, type ReplayCameraMode } from './replayCamera';

const track = getTrack('meadow');
const kart = sampleTrack(track, 10);
const shot = (mode: ReplayCameraMode, distance = 10) =>
  computeReplayCamera(mode, track, sampleTrack(track, distance), 0, 0.1, distance, kart.y);

it('places chase, onboard and heli along the kart heading', () => {
  for (const [mode, dz, dy, fov] of [['chase', -9.5, 5.1, 58], ['onboard', 1, 1.35, 68], ['heli', -13, 14, 50]] as const) {
    const view = shot(mode);
    expect(view.position).toEqual({ x: kart.x, y: kart.y + dy, z: kart.z + dz });
    expect(view.target.z).toBeGreaterThan(kart.z);
    expect(view.fov).toBe(fov);
  }
  expect(shot('onboard').target.y).toBeGreaterThan(shot('onboard').position.y);
});

it('pans from a fixed TV station outside the wall and cuts after passing it', () => {
  const view = shot('tv');
  const spacing = track.length / Math.round(track.length / 85);
  const station = sampleTrack(track, spacing);
  expect(view.fov).toBe(38);
  expect(view.position.y).toBe(station.y + 5.5);
  expect(Math.hypot(view.position.x - station.x, view.position.z - station.z))
    .toBeGreaterThan(widthAt(track, spacing).wallHalfWidth);
  expect(shot('tv', 40).position).toEqual(view.position);
  expect(shot('tv', 40).target).not.toEqual(view.target);
  expect(shot('tv', spacing + 1).position).not.toEqual(view.position);
});

it('keeps every coordinate finite across the finish line', () => {
  for (const mode of ['chase', 'tv', 'onboard', 'heli'] as const) {
    for (const distance of [-1, 0, track.length - 1, track.length]) {
      const { position, target, fov } = shot(mode, distance);
      expect([...Object.values(position), ...Object.values(target), fov].every(Number.isFinite)).toBe(true);
    }
  }
});
