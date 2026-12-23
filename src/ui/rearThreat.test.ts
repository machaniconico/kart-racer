import { describe, expect, it } from 'vitest';
import { createRace } from '../sim/race';
import type { Projectile, RaceState } from '../sim/types';
import { detectRearThreat, rearThreatLabel } from './rearThreat';

function racing(): RaceState {
  const state = createRace(1, { trackId: 'meadow' });
  state.phase = 'racing';
  return state;
}

/** A projectile `behind` metres behind kart 0 (negative = ahead) and `side` metres to its right. */
function shot(state: RaceState, kind: Projectile['kind'], behind: number, side = 0, ownerId = 1, target?: number | null): Projectile {
  const player = state.karts[0]!;
  const fx = Math.sin(player.heading), fz = Math.cos(player.heading);
  const projectile = {
    id: 900 + state.projectiles.length, kind, ownerId, heading: player.heading, life: 4, bounces: 0, y: player.y,
    x: player.x - fx * behind + fz * side, z: player.z - fz * behind - fx * side,
    ...(target === undefined ? {} : { target }),
  } as Projectile;
  state.projectiles.push(projectile);
  return projectile;
}

describe('detectRearThreat', () => {
  it('returns null when no hostile projectile is behind the player', () => {
    expect(detectRearThreat(racing(), 0)).toBeNull();
  });

  it('detects a hostile seeker (hound) approaching from behind, with urgency rising as it closes', () => {
    const far = racing();
    shot(far, 'seeker', 30, 0, 1, 0);
    const near = racing();
    shot(near, 'seeker', 8, 0, 1, 0);
    const farThreat = detectRearThreat(far, 0)!;
    const nearThreat = detectRearThreat(near, 0)!;
    expect(farThreat.kind).toBe('seeker');
    expect(nearThreat.urgency).toBeGreaterThan(0.6);
    expect(nearThreat.urgency).toBeGreaterThan(farThreat.urgency);
    expect(nearThreat.urgency).toBeLessThanOrEqual(1);
  });

  it('ignores own projectiles, projectiles ahead, beyond 36 m, or too far to the side', () => {
    const state = racing();
    shot(state, 'bolt', 10, 0, 0);
    shot(state, 'bolt', -10);
    shot(state, 'bolt', 40);
    shot(state, 'bomb', 10, 12);
    expect(detectRearThreat(state, 0)).toBeNull();
  });

  it('ignores seekers locked onto someone else but warns for bolts and bombs behind', () => {
    const state = racing();
    shot(state, 'seeker', 8, 0, 1, 3);
    expect(detectRearThreat(state, 0)).toBeNull();
    shot(state, 'bomb', 20);
    expect(detectRearThreat(state, 0)!.kind).toBe('bomb');
  });

  it('warns for a skycomet targeting the player even from ahead', () => {
    const state = racing();
    shot(state, 'skycomet', -15, 0, 1, 0);
    expect(detectRearThreat(state, 0)!.kind).toBe('skycomet');
    const other = racing();
    shot(other, 'skycomet', -15, 0, 1, 2);
    expect(detectRearThreat(other, 0)).toBeNull();
  });

  it('is silent outside racing and after the player finished', () => {
    const state = racing();
    shot(state, 'bolt', 8);
    state.phase = 'countdown';
    expect(detectRearThreat(state, 0)).toBeNull();
    state.phase = 'racing';
    state.karts[0]!.finishTime = 50;
    expect(detectRearThreat(state, 0)).toBeNull();
  });

  it('does not warn for a bolt or bomb behind the player that is moving away', () => {
    for (const kind of ['bolt', 'bomb'] as const) {
      const state = racing();
      const player = state.karts[0]!;
      player.heading = 0; // facing +Z, stationary
      player.speed = 0;
      const p = shot(state, kind, 5);
      p.heading = Math.PI; // flying -Z, away from the kart
      expect(detectRearThreat(state, 0)).toBeNull();
      p.heading = 0; // flying +Z, toward the kart
      expect(detectRearThreat(state, 0)!.kind).toBe(kind);
    }
  });

  it('ignores a 24 m/s bomb 5 m behind a kart pulling away at 40 m/s', () => {
    const state = racing();
    const player = state.karts[0]!;
    player.heading = 0; // +Z for both the kart and the bomb
    player.speed = 40;
    Object.assign(shot(state, 'bomb', 5), { speed: 24, life: 2.5, aux: 2.5 });
    expect(detectRearThreat(state, 0)).toBeNull();
  });

  it('warns for a 53 m/s bolt gaining on a kart moving at 40 m/s', () => {
    const state = racing();
    const player = state.karts[0]!;
    player.heading = 0;
    player.speed = 40;
    shot(state, 'bolt', 5);
    expect(detectRearThreat(state, 0)?.kind).toBe('bolt');
  });

  it('ignores a bomb that has stopped after touching a wall', () => {
    const state = racing();
    state.karts[0]!.speed = 0;
    Object.assign(shot(state, 'bomb', 5), { speed: 60, life: 2, aux: 2, bounces: 1 });
    expect(detectRearThreat(state, 0)).toBeNull();
  });

  it('warns for a stopped bomb about to detonate within blast range', () => {
    const state = racing();
    state.karts[0]!.speed = 0;
    Object.assign(shot(state, 'bomb', 4), { speed: 24, life: 0.01, aux: 0.01 });
    expect(detectRearThreat(state, 0)?.kind).toBe('bomb');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])('ignores a bolt with life %s', (life) => {
    const state = racing();
    shot(state, 'bolt', 5).life = life;
    expect(detectRearThreat(state, 0)).toBeNull();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'returns null when the local kart has speed %s', (speed) => {
      const state = racing();
      state.karts[0]!.speed = speed;
      shot(state, 'seeker', 5, 0, 1, 0);
      expect(detectRearThreat(state, 0)).toBeNull();
    },
  );

  it('skips projectiles (and players) with non-finite coordinates', () => {
    const state = racing();
    const p = shot(state, 'bolt', 5);
    p.x = Number.NaN;
    expect(detectRearThreat(state, 0)).toBeNull();
    p.x = 0;
    p.z = Number.POSITIVE_INFINITY;
    expect(detectRearThreat(state, 0)).toBeNull();
    const other = racing();
    shot(other, 'bolt', 5);
    other.karts[0]!.x = Number.NaN;
    expect(detectRearThreat(other, 0)).toBeNull();
  });

  it('picks the most urgent threat and labels kinds', () => {
    const state = racing();
    shot(state, 'bolt', 30);
    shot(state, 'bomb', 6);
    const threat = detectRearThreat(state, 0)!;
    expect(threat.kind).toBe('bomb');
    expect(rearThreatLabel('seeker')).toMatch(/HOUND/);
  });
});

it('reflects an off-centre warning without changing urgency', () => {
  const state = racing();
  shot(state, 'bolt', 10, 3);
  const normal = detectRearThreat(state, 0)!;
  expect(normal.direction).toBe(' ←');
  expect(detectRearThreat(state, 0, true)).toEqual({ ...normal, direction: ' →' });
});
