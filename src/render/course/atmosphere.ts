import * as THREE from 'three';
import type { AtmosphereSpec } from './CourseTheme';

const BOX_XZ = 64;
const BOX_Y = 26;
const HALF_XZ = BOX_XZ / 2;

export function softParticleMap(): THREE.DataTexture {
  const size = 32;
  const pixels = new Uint8Array(size * size * 4).fill(255);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const radius = Math.hypot(x - center, y - center) / center;
      pixels[(y * size + x) * 4 + 3] = Math.round(255 * (1 - THREE.MathUtils.smoothstep(radius, 0, 1)));
    }
  }
  const map = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

function wrap(value: number, span: number): number {
  const r = value % span;
  return r < 0 ? r + span : r;
}

/** Deterministic PRNG (Mulberry32) so particle layouts stay reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Single-draw-call camera/kart-anchored ambient particle volume for course atmosphere
 * (snow, embers, petals, sandstorms, neon rain, fireflies, stardust, wind streaks).
 */
export class AtmosphereSystem {
  readonly points: THREE.Points;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.PointsMaterial;
  private readonly map = softParticleMap();
  private readonly base: Float32Array;
  private readonly phase: Float32Array;
  private readonly positions: Float32Array;

  constructor(private readonly spec: AtmosphereSpec) {
    const count = Math.max(0, Math.min(240, Math.round(spec.count)));
    this.base = new Float32Array(count * 3);
    this.phase = new Float32Array(count);
    this.positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const primary = new THREE.Color(spec.color);
    const secondary = new THREE.Color(spec.secondaryColor ?? spec.color);
    const mixed = new THREE.Color();
    const rand = mulberry32(spec.color ^ (count * 2654435761));

    for (let i = 0; i < count; i++) {
      this.base[i * 3] = rand() * BOX_XZ;
      this.base[i * 3 + 1] = rand() * BOX_Y;
      this.base[i * 3 + 2] = rand() * BOX_XZ;
      this.phase[i] = rand() * Math.PI * 2;
      mixed.copy(primary).lerp(secondary, rand());
      colors[i * 3] = mixed.r;
      colors[i * 3 + 1] = mixed.g;
      colors[i * 3 + 2] = mixed.b;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.material = new THREE.PointsMaterial({
      size: spec.size,
      map: this.map,
      alphaTest: 0.02,
      vertexColors: true,
      toneMapped: false,
      transparent: true,
      opacity: spec.opacity,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = `atmosphere:${spec.kind}`;
    this.points.frustumCulled = false;
  }

  update(anchor: THREE.Vector3, time: number, windStrength: number, reducedMotion: boolean): void {
    this.points.visible = !reducedMotion;
    if (reducedMotion) return;
    const count = this.phase.length;
    const { fallSpeed, driftSpeed } = this.spec;
    const windDrift = windStrength * 3.2;
    const ax = anchor.x - HALF_XZ;
    const ay = anchor.y - 3;
    const az = anchor.z - HALF_XZ;

    for (let i = 0; i < count; i++) {
      const idx = i * 3;
      const p = this.phase[i]!;
      const swayX = Math.sin(time * 1.4 + p) * 1.1;
      const swayZ = Math.cos(time * 1.1 + p * 1.3) * 1.1;
      const x = wrap(this.base[idx]! + time * (driftSpeed + windDrift) + swayX - ax, BOX_XZ) + ax;
      const y = wrap(this.base[idx + 1]! - time * fallSpeed - ay, BOX_Y) + ay;
      const z = wrap(this.base[idx + 2]! + time * (driftSpeed * 0.45) + swayZ - az, BOX_XZ) + az;
      this.positions[idx] = x;
      this.positions[idx + 1] = y;
      this.positions[idx + 2] = z;
    }
    const attr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
  }

  dispose(): void {
    this.points.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.map.dispose();
  }
}
