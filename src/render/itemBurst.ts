import * as THREE from 'three';
import type { RaceEvent } from '../sim/types';

const STORM_FLASH = Object.freeze({ color: '#c1e7ff', intensity: 0.54 });
const HIT_FLASH = Object.freeze({ color: '#ff6545', intensity: 0.42 });
const AURA_FLASH = Object.freeze({ color: '#ff5ce6', intensity: 0.34 });
const CYAN_FLASH = Object.freeze({ color: '#65e5ff', intensity: 0.32 });
const GOLD_FLASH = Object.freeze({ color: '#ffd65c', intensity: 0.28 });
const BLOCK_FLASH = Object.freeze({ color: '#4dffb8', intensity: 0.24 });
const USE_FLASH = Object.freeze({ color: '#ffe45e', intensity: 0.24 });

/**
 * HUD priority is independent of event order: storm > hit > aura_start > block > strong boost > use.
 * Only the local kart's events flash, except the global lightning `storm`. The caller drops the
 * flash entirely under prefers-reduced-motion (GameUI.flashScreen).
 */
export function itemScreenFlash(events: readonly RaceEvent[], localKartId: number): { color: string; intensity: number } | null {
  let hit = false;
  let aura = false;
  let block = false;
  let use = false;
  let boost = 0;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (event.type === 'storm') return STORM_FLASH;
    if (event.kartId !== localKartId) continue;
    if (event.type === 'hit') hit = true;
    else if (event.type === 'aura_start') aura = true;
    else if (event.type === 'block') block = true;
    else if (event.type === 'use') use = true;
    const value = event.value !== undefined && Number.isFinite(event.value) ? event.value : 0;
    if (event.type === 'boost' && value > boost) boost = value;
  }
  if (hit) return HIT_FLASH;
  if (aura) return AURA_FLASH;
  if (block) return BLOCK_FLASH;
  if (boost >= 3) return CYAN_FLASH;
  if (boost >= 2) return GOLD_FLASH;
  return use ? USE_FLASH : null;
}

export type BurstKind = 'use' | 'boost' | 'hit' | 'explosion' | 'zap' | 'shield' | 'trick' | 'landing';

interface BurstSlot {
  x: number; y: number; z: number;
  age: number; duration: number; radius: number; color: number;
  vx: number; vy: number; vz: number;
}

type DrawBurst = (slot: BurstSlot, progress: number, motion: number, matrix: THREE.Matrix4) => number;

function burstMaterial(blending: THREE.Blending): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({
    blending, transparent: true, depthWrite: false, toneMapped: false,
  });
  enableInstanceOpacity(material);
  return material;
}

export function enableInstanceOpacity(material: THREE.MeshBasicMaterial) {
  // A separate alpha attribute lets overlapping bursts fade independently without extra draws.
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float instanceOpacity;\nvarying float vInstanceOpacity;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvInstanceOpacity = instanceOpacity;',
    );
    shader.fragmentShader = 'varying float vInstanceOpacity;\n' + shader.fragmentShader.replace(
      '#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstanceOpacity;',
    );
  };
}

class BurstPool {
  readonly mesh: THREE.InstancedMesh;
  private readonly slots: BurstSlot[];
  private readonly alpha: THREE.InstancedBufferAttribute;
  private readonly matrix = new THREE.Matrix4();
  private readonly tint = new THREE.Color();
  private replace = 0;

  constructor(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material,
    private readonly capacity: number, private readonly draw: DrawBurst) {
    this.slots = Array.from({ length: capacity }, () => ({ x: 0, y: 0, z: 0, age: 0, duration: 0, radius: 0, color: 0, vx: 0, vy: 0, vz: 0 }));
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false; // Instances move in world space, outside the base geometry bounds.
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceOpacity', this.alpha);
    parent.add(this.mesh);
  }

  spawn(x: number, y: number, z: number, color: number, duration: number, radius: number, motion: number,
    vx = 0, vy = 0, vz = 0): void {
    const index = this.mesh.count < this.capacity ? this.mesh.count++ : this.replace++ % this.capacity;
    const slot = this.slots[index];
    slot.x = x; slot.y = y; slot.z = z;
    slot.vx = vx; slot.vy = vy; slot.vz = vz;
    slot.color = color; slot.age = 0; slot.duration = duration; slot.radius = radius;
    this.write(index, slot, 0, motion);
    this.commit();
  }

  update(dt: number, motion: number, durationScale: number): void {
    if (this.mesh.count === 0) return;
    for (let i = 0; i < this.mesh.count;) {
      const slot = this.slots[i];
      slot.age += dt;
      const progress = slot.age / (slot.duration * durationScale);
      if (progress >= 1) {
        // Recycle expired slots at the tail so only live instances are drawn.
        const last = --this.mesh.count;
        this.slots[i] = this.slots[last];
        this.slots[last] = slot;
      } else {
        this.write(i++, slot, progress, motion);
      }
    }
    if (this.mesh.count > 0) this.commit();
  }

  clear(): void {
    this.mesh.count = 0;
    this.replace = 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }

  private write(index: number, slot: BurstSlot, progress: number, motion: number): void {
    this.alpha.setX(index, motion * this.draw(slot, progress, motion, this.matrix));
    this.mesh.setMatrixAt(index, this.matrix);
    this.mesh.setColorAt(index, this.tint.setHex(slot.color));
  }

  private commit(): void {
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }
}

const drawRing: DrawBurst = (slot, t, motion, matrix) => {
  const radius = (0.38 + slot.radius * (1.045 - (1 - t) ** 3)) * 1.25 * motion;
  matrix.makeScale(radius, 1, radius).setPosition(slot.x, slot.y, slot.z);
  return 0.34 * (1 - t) ** 2;
};

const drawCore: DrawBurst = (slot, t, motion, matrix) => {
  // A barrier starts around the whole kart and holds its shape as the glow fades.
  const radius = (slot.vx > 0 ? slot.vx + (slot.radius - slot.vx) * (1 - (1 - t) ** 4)
    : 0.26 + Math.sin(t * Math.PI * 0.85) * slot.radius) * 1.2 * motion;
  matrix.makeScale(radius, radius, radius).setPosition(slot.x, slot.y, slot.z);
  return 0.28 * (1 - t) ** 2;
};

const drawSpark: DrawBurst = (slot, t, motion, matrix) => {
  // Let the cloud open up before its overlapping sparks reach peak brightness.
  const age = slot.age + 0.055;
  const scale = slot.radius * (1 - t * 0.72) * 1.55 * motion;
  matrix.makeScale(scale, scale * 1.6, scale).setPosition(
    slot.x + slot.vx * age * motion,
    slot.y + (slot.vy - 9 * age) * age * motion,
    slot.z + slot.vz * age * motion,
  );
  return 0.90 * THREE.MathUtils.smoothstep(t, 0, 0.12) * (1 - t);
};

// Reused scratch objects keep per-frame column composition allocation-free.
const UP = new THREE.Vector3(0, 1, 0);
const columnQuaternion = new THREE.Quaternion();
const columnPosition = new THREE.Vector3();
const columnScale = new THREE.Vector3();

/** Columns store height in `radius`, yaw in `vx`, base thickness in `vy` and spread in `vz`. */
const drawColumn: DrawBurst = (slot, t, motion, matrix) => {
  const height = slot.radius * motion;
  const width = slot.vy * (1 - 0.45 * t) * motion;
  columnQuaternion.setFromAxisAngle(UP, slot.vx);
  const spread = slot.vz * motion;
  columnPosition.set(slot.x + Math.cos(slot.vx) * spread, slot.y + height / 2, slot.z - Math.sin(slot.vx) * spread);
  matrix.compose(columnPosition, columnQuaternion, columnScale.set(width, height, width));
  return 0.96 * (1 - t * t);
};

// A unit cone starts at its base. Direction is precomputed once per ray.
const direction = new THREE.Vector3();
const drawSpike: DrawBurst = (slot, t, motion, matrix) => {
  const pillar = slot.vy === 1;
  const length = slot.radius * 1.3 * motion * (pillar ? 1 + t * 0.35 : 0.45 + Math.sin(t * Math.PI * 0.75));
  const width = (pillar ? 0.46 : 0.21) * (1 - t * t) * motion;
  const spread = pillar ? 0 : 2.6 + t * motion;
  columnQuaternion.setFromUnitVectors(UP, direction.set(slot.vx, slot.vy, slot.vz));
  columnPosition.set(slot.x + direction.x * spread, slot.y + direction.y * spread, slot.z + direction.z * spread);
  matrix.compose(columnPosition, columnQuaternion, columnScale.set(width, length, width));
  return pillar ? 0.18 * (1 - t) ** 2 : 0.9 * Math.min(1, t * 10) * (1 - t * t);
};

function hotChannel(value: number, amount: number): number {
  const channel = value & 255;
  return Math.round(channel + (255 - channel) * amount);
}

const whiten = (color: number, amount: number): number =>
  (hotChannel(color >> 16, amount) << 16) | (hotChannel(color >> 8, amount) << 8) | hotChannel(color, amount);

// Compress each half-circle toward its lateral axis to clear the chase camera's sightline.
function fanAngle(angle: number, heading: number, spread: number): number {
  const axis = Math.round(angle / Math.PI) * Math.PI;
  return axis + (angle - axis) * spread - heading;
}

// Size for four simultaneous effects on each of eight karts, even at maximum density.
const OVERLAP = 32;
const boltAngles = [0, 0.85, 2.55, 3.75, 5.45];
const styles = {
  trick:     { tint: 0xffea38, radius: 3.8, life: 0.44, core: 0.65, count: 22, speed: 6, rays: 12 },
  landing:   { tint: 0xffde9d, radius: 2.6, life: 0.22, core: 0.38, count: 12, speed: 4, rays: 6 },
  explosion: { tint: 0xff5824, radius: 10, life: 0.62, core: 4.2, count: 56, speed: 18, rays: 16 },
  zap:       { tint: 0x00dcff, radius: 7, life: 0.47, core: 2.6, count: 44, speed: 14, rays: 14 },
  boost:     { tint: 0xffad20, radius: 6.4, life: 0.46, core: 2.2, count: 38, speed: 17, rays: 12 },
  shield:    { tint: 0x18ff92, radius: 6, life: 0.54, core: 2.9, count: 36, speed: 8, rays: 10 },
  use:       { tint: 0xffe45e, radius: 6.5, life: 0.56, core: 2.3, count: 38, speed: 11, rays: 12 },
  hit:       { tint: 0xff163f, radius: 5.4, life: 0.43, core: 2.5, count: 36, speed: 14, rays: 12 },
} as const;

/** Fixed-size world-space pools. Spawn/update only write preallocated slots and attributes. */
export class ItemBurstSystem {
  // Only diffuse light adds. Alpha-composite the sharp details so crossings retain their hues.
  private readonly glow = burstMaterial(THREE.AdditiveBlending);
  private readonly detail = burstMaterial(THREE.NormalBlending);
  private readonly rings: BurstPool;
  private readonly cores: BurstPool;
  private readonly sparks: BurstPool;
  private readonly columns: BurstPool;
  private readonly spikes: BurstPool;
  private sparkPhase = 0;
  private reducedMotion = false;
  private disposed = false;

  /** Attach to an untransformed scene root; x/y/z are the effect's world-space origin. */
  constructor(parent: THREE.Object3D) {
    this.rings = new BurstPool(parent, new THREE.RingGeometry(0.58, 1, 40).rotateX(-Math.PI / 2), this.glow, 3 * OVERLAP, drawRing);
    this.cores = new BurstPool(parent, new THREE.IcosahedronGeometry(1, 1), this.glow, 2 * OVERLAP, drawCore);
    this.sparks = new BurstPool(parent, new THREE.OctahedronGeometry(1), this.detail, 56 * OVERLAP, drawSpark);
    const lightning = new THREE.CylinderGeometry(0.14, 0.21, 1, 5, 6);
    // Short reversals between long diagonals make a lightning silhouette at racing speed.
    const levels = [0, 0.22, 0.27, 0.53, 0.58, 0.83, 1];
    const bends = [0, 1.15, 0.25, 1.6, 0.55, 1.85, 1.2];
    const vertices = lightning.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      const level = Math.round((vertices.getY(i) + 0.5) * 6);
      vertices.setXY(i, vertices.getX(i) + bends[level], levels[level] - 0.5);
    }
    this.columns = new BurstPool(parent, lightning, this.detail, 5 * OVERLAP, drawColumn);
    this.spikes = new BurstPool(parent, new THREE.ConeGeometry(1, 1, 4, 1, true).translate(0, 0.5, 0),
      this.detail, 17 * OVERLAP, drawSpike);
  }

  /** Scale linear energy independently from the per-particle fade and tint. */
  setHDR(enabled: boolean) {
    this.glow.color.setScalar(enabled ? 5.0 : 1);
    this.detail.color.setScalar(enabled ? 2.15 : 1);
  }

  spawn(kind: BurstKind, x: number, y: number, z: number, color?: number, heading = 0): void {
    if (this.disposed || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(heading)) return;
    const motion = this.reducedMotion ? 0.48 : 1;
    const style = styles[kind];
    const tint = color ?? style.tint;
    const hot = whiten(tint, 0.2);
    const blast = kind === 'explosion';
    const zap = kind === 'zap';
    const radialBurst = blast || kind === 'trick' || kind === 'landing';
    const accent = blast ? 0xffb421 : zap ? 0xff18ce : whiten(tint, 0.08);
    this.rings.spawn(x, y + 0.08, z, tint, style.life, style.radius, motion);
    if (blast) this.rings.spawn(x, y + 0.14, z, accent, 0.51, 7, motion);
    this.rings.spawn(x, y + 0.2, z, whiten(tint, 0.1), style.life * 0.75, style.radius * (blast ? 0.42 : 0.56), motion);
    this.cores.spawn(x, y + (zap ? 0.55 : 0), z, tint, style.life * 0.78, style.core * 0.82, motion, kind === 'shield' ? 1.65 : 0);
    if (blast) this.cores.spawn(x, y, z, hot, 0.29, 1.65, motion);

    if (zap) {
      for (let i = 0; i < boltAngles.length; i++) {
        const yaw = boltAngles[i] - heading;
        this.columns.spawn(x, y, z,
          i % 2 ? accent : tint, 0.44 - i * 0.018, 18 - i, motion, -yaw, 1 - i * 0.06, i % 2 ? 2.7 : 3.2);
      }
    } else if (blast || kind === 'shield' || kind === 'use') {
      this.spikes.spawn(x, y - 0.7, z, blast ? accent : tint, style.life, blast ? 15 : kind === 'use' ? 13 : 10,
        motion, 0, 1, 0);
    }

    const { rays, count, speed } = style;
    for (let i = 0; i < rays; i++) {
      const angle = i * Math.PI * 2 / rays + this.sparkPhase;
      const yaw = radialBurst ? angle : fanAngle(angle, heading, 0.5);
      const rise = 0.06 + (i % 4) * 0.22;
      const horizontal = Math.sqrt(1 - rise * rise);
      this.spikes.spawn(x, y, z, i % 2 ? tint : hot, 0.24 + (i % 3) * 0.04,
        style.radius * (i % 2 ? 0.5 : 0.34), motion, Math.cos(yaw) * horizontal, rise, Math.sin(yaw) * horizontal);
    }
    const turn = Math.PI * 2;
    const phase = this.sparkPhase;
    this.sparkPhase = (phase + 2.399963) % turn;
    for (let i = 0; i < count; i++) {
      const angle = phase + i * turn / count;
      const radial = speed * (0.62 + (i % 5) * 0.095);
      // Keep the initial clearance even when reduced motion shortens the trajectory.
      const yaw = radialBurst ? angle : fanAngle(angle, heading, 0.62);
      const dx = Math.cos(yaw), dz = Math.sin(yaw);
      const offset = 1.9 + (i % 5) * 0.24;
      this.sparks.spawn(x + dx * offset, y, z + dz * offset, i % 3 === 0 ? hot : i % 3 === 1 ? accent : tint,
        0.46 + (i % 4) * 0.04, 0.055 + (i % 4) * 0.015, motion,
        dx * radial, 3.4 + (i % 7) * (zap || kind === 'shield' ? 1.65 : 0.95), dz * radial);
    }
  }

  update(dt: number, reducedMotion: boolean): void {
    if (this.disposed || !Number.isFinite(dt) || dt < 0) return;
    this.reducedMotion = reducedMotion;
    const motion = reducedMotion ? 0.48 : 1;
    const durationScale = reducedMotion ? 0.58 : 1;
    this.rings.update(dt, motion, durationScale);
    this.cores.update(dt, motion, durationScale);
    this.sparks.update(dt, motion, durationScale);
    this.columns.update(dt, motion, durationScale);
    this.spikes.update(dt, motion, durationScale);
  }

  clear(): void {
    this.rings.clear();
    this.cores.clear();
    this.sparks.clear();
    this.columns.clear();
    this.spikes.clear();
    this.sparkPhase = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.rings.dispose();
    this.cores.dispose();
    this.sparks.dispose();
    this.columns.dispose();
    this.spikes.dispose();
    this.glow.dispose();
    this.detail.dispose();
  }
}
