import type { ProjectileKind, ProjectileState } from '../sim/itemTypes';
import { sameLevel } from '../sim/track';
import type { Projectile, RaceState } from '../sim/types';

export interface RearThreat {
  readonly kind: ProjectileKind;
  /** 0 (edge of warning range) .. 1 (on top of the kart). */
  readonly direction: '' | ' ←' | ' →';
  readonly urgency: number;
}

export const REAR_WARN_DISTANCE = 36;
/** Beyond this, a flat urgency > 0.6 means the projectile is within ~14 m. */
export const REAR_WARN_FLASH = 0.6;
const MAX_SIDE_DISTANCE = 8;
const MIN_BEHIND = 1;

const LABELS: Readonly<Record<ProjectileKind, string>> = {
  seeker: 'HOUND 接近',
  skycomet: 'COMET 接近',
  bolt: 'BOLT 接近',
  bomb: 'BOMB 接近',
};

export function rearThreatLabel(kind: ProjectileKind): string {
  return LABELS[kind];
}

/** Locked-on target of a seeker / skycomet; undefined when the field is absent. */
function targetOf(projectile: Projectile): number | null | undefined {
  return (projectile as Projectile & { target?: number | null }).target;
}

/**
 * Most urgent hostile projectile closing on the local kart: seekers (hound) locked onto it, bolts
 * (ricochet) and bombs within 36 m behind it, and skycomets targeting it from any direction.
 */
export function detectRearThreat(state: RaceState, localKartId: number, mirrored = false): RearThreat | null {
  if (state.phase !== 'racing') return null;
  const player = state.karts.find((kart) => kart.id === localKartId);
  if (!player || player.finishTime !== null) return null;
  if (!Number.isFinite(player.x) || !Number.isFinite(player.z) ||
    !Number.isFinite(player.heading) || !Number.isFinite(player.speed)) return null;
  const fx = Math.sin(player.heading);
  const fz = Math.cos(player.heading);
  const kvx = fx * player.speed;
  const kvz = fz * player.speed;

  let best: RearThreat | null = null;
  for (const projectile of state.projectiles) {
    if (projectile.ownerId === localKartId || !Number.isFinite(projectile.life) || projectile.life <= 0) continue;
    if (!Number.isFinite(projectile.x) || !Number.isFinite(projectile.z) || !Number.isFinite(projectile.heading)) continue;
    const dx = projectile.x - player.x;
    const dz = projectile.z - player.z;
    const dist = Math.hypot(dx, dz);
    if (dist > REAR_WARN_DISTANCE) continue;
    if (projectile.kind === 'skycomet') {
      if (targetOf(projectile) !== localKartId) continue;
    } else {
      if (projectile.kind === 'seeker' && targetOf(projectile) !== localKartId) continue;
      const behind = -(dx * fx + dz * fz);
      const side = Math.abs(dx * fz - dz * fx);
      if (behind < MIN_BEHIND || side > MAX_SIDE_DISTANCE) continue;
      if (projectile.kind === 'bolt' || projectile.kind === 'bomb') {
        // Match the flight speeds and blast radius in sim/items.ts.
        let speed = 53;
        let inBlastRange = false;
        if (projectile.kind === 'bomb') {
          const { speed: launchSpeed = 24, aux: fuse = projectile.life } = projectile as Projectile & ProjectileState;
          speed = projectile.bounces > 0 ? 0 : Math.max(0, launchSpeed - 24 * Math.max(0, 2.5 - fuse));
          // A bomb can still detonate close enough to hit without gaining on the kart.
          inBlastRange = dist <= 4.5 && sameLevel(player.y, projectile.y);
        }
        const rvx = Math.sin(projectile.heading) * speed - kvx;
        const rvz = Math.cos(projectile.heading) * speed - kvz;
        const closing = -(rvx * dx + rvz * dz);
        if (!(closing > 0) && !inBlastRange) continue;
      }
    }
    const urgency = Math.max(0, Math.min(1, 1 - dist / REAR_WARN_DISTANCE));
    if (!best || urgency > best.urgency) {
      // Positive lateral distance is left in the chase camera.
      const left = (dx * fz - dz * fx) * (mirrored ? -1 : 1);
      best = { kind: projectile.kind, urgency, direction: Math.abs(left) < 1 ? '' : left > 0 ? ' ←' : ' →' };
    }
  }
  return best;
}
