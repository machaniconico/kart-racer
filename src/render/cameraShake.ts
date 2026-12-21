export type Impulse = 'explosion' | 'storm' | 'hit' | 'boost' | 'landing';
const strength = { explosion: 1, storm: 0.83, hit: 0.68, boost: 0.44, landing: 0.55 };

export function addTrauma(trauma: number, event: Impulse, distance = 0) {
  const falloff = event === 'explosion' ? Math.max(0, 1 - distance / 28) : 1;
  return Math.min(1, Math.max(0, trauma + strength[event] * falloff));
}

export function cameraShake(trauma: number, time: number, dt: number, reduced: boolean, lightning = false) {
  const level = reduced ? 0 : Math.max(0, Math.min(1, trauma));
  const intensity = level * level;
  const phase = time * (lightning ? 139 : 83);
  return {
    trauma: Math.max(0, level - dt * 2.85),
    pitch: 0.022 * intensity * Math.cos(phase * 1.31),
    yaw: 0.016 * intensity * Math.sin(phase),
    roll: 0.029 * intensity * Math.sin(phase * 0.73),
  };
}
