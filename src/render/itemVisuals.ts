import * as THREE from 'three';
import { bakeGeometry, tint } from './geometryBatch';
import type { KartState } from '../sim/types';
import type { ProjectileKind, TrapKind } from '../sim/itemTypes';
import { orbitPosition } from '../sim/items';

const motionPreference = typeof window === 'undefined' ? null : window.matchMedia('(prefers-reduced-motion: reduce)');

/** Lift above the track and whether the mesh spins instead of following its heading. */
export interface EntityPose { lift: number; spin: boolean }

interface EntityLook { geometry: THREE.BufferGeometry; material: THREE.Material; pose: EntityPose }
type EntityKind = ProjectileKind | TrapKind | 'orbit';

const looks = new Map<EntityKind, EntityLook>();

/** Vertex colors keep multi-part silhouettes in one mesh/material and one draw. */
function coloredParts(parts: [THREE.BufferGeometry, number][]): THREE.BufferGeometry {
  return bakeGeometry(parts.map(([geometry, color]) => tint(geometry, color)));
}

function multicolor(geometry: THREE.BufferGeometry, lift: number, spin: boolean): EntityLook {
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true, metalness: 0.52, roughness: 0.23, emissive: 0xffffff, emissiveIntensity: 1.15,
  });
  // Preserve the dark bomb casing and bright fuse under the same emissive material.
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vColor.rgb;');
  };
  return { geometry, material, pose: { lift, spin } };
}

function look(kind: EntityKind): EntityLook {
  let entry = looks.get(kind);
  if (!entry) {
    switch (kind) {
      case 'bolt':
        entry = multicolor(coloredParts([
          [new THREE.IcosahedronGeometry(0.56), 0xffb512],
          [new THREE.TorusGeometry(0.58, 0.065, 4, 12).rotateX(1.1), 0xfff6b0],
        ]), 0.7, true);
        break;
      case 'trap':
        entry = multicolor(coloredParts([
          [new THREE.ConeGeometry(0.8, 0.45, 6), 0xff1652],
          [new THREE.CylinderGeometry(0.52, 0.61, 0.06, 6).translate(0, -0.08, 0), 0xffbd64],
          [new THREE.OctahedronGeometry(0.17).translate(0, 0.24, 0), 0xffecdb],
        ]), 0.22, false);
        break;
      case 'seeker':
        entry = multicolor(coloredParts([
          [new THREE.ConeGeometry(0.47, 1.5, 6).rotateX(Math.PI / 2), 0xff6170],
          [new THREE.BoxGeometry(1.4, 0.12, 0.5).translate(0, 0, -0.35), 0xffe9af],
          [new THREE.BoxGeometry(0.12, 0.9, 0.45).translate(0, 0.15, -0.38), 0xffe9af],
        ]), 0.8, false);
        break;
      case 'skycomet':
        entry = multicolor(coloredParts([
          [new THREE.IcosahedronGeometry(0.68, 0), 0x64e5ff],
          [new THREE.ConeGeometry(0.5, 1.65, 5).rotateX(-Math.PI / 2).translate(0, 0, -0.85), 0xfff2af],
        ]), 1.9, false);
        break;
      case 'bomb':
        entry = multicolor(coloredParts([
          [new THREE.SphereGeometry(0.62, 10, 8), 0x343c51],
          [new THREE.CylinderGeometry(0.10, 0.10, 0.4, 5).translate(0, 0.69, 0), 0xffd86b],
          [new THREE.OctahedronGeometry(0.18).translate(0, 0.94, 0), 0xff704d],
        ]), 0.63, true);
        break;
      case 'decoy':
        entry = multicolor(coloredParts([
          [new THREE.BoxGeometry(1.3, 1.3, 1.3).applyMatrix4(new THREE.Matrix4()
            .makeRotationFromEuler(new THREE.Euler(Math.PI / 5, 0, Math.PI / 4))), 0x9ce9d2],
          [new THREE.OctahedronGeometry(0.62).translate(0, 0.2, 0), 0xffe1a3],
        ]), 1.5, true);
        break;
      case 'orbit':
        entry = look('bolt');
        break;
    }
    looks.set(kind, entry);
  }
  return entry;
}

/** Meshes share geometry and material per kind; the pose is kept in userData. */
export function createEntityMesh(kind: EntityKind): THREE.Mesh {
  const entry = look(kind);
  const mesh = new THREE.Mesh(entry.geometry, entry.material);
  // A shadow pass would double the draw cost of each small projectile.
  mesh.castShadow = false;
  mesh.userData.pose = entry.pose;
  return mesh;
}

export const entityPose = (mesh: THREE.Mesh): EntityPose => mesh.userData.pose as EntityPose;

/** Item box timings: shrink after a pickup, then grow back with an ease-out once it respawns. */
export const BOX_SHRINK_TIME = 0.15;
export const BOX_GROW_TIME = 0.4;
export interface BoxAnim { scale: number; grow: number }
export const createBoxAnim = (): BoxAnim => ({ scale: 1, grow: 1 });

/** Advances one box's presence scale by dt seconds; `active` is respawnTime <= 0. */
export function stepBoxAnim(anim: BoxAnim, active: boolean, dt: number): number {
  if (active) {
    if (anim.grow < 1) {
      anim.grow = Math.min(1, anim.grow + dt / BOX_GROW_TIME);
      anim.scale = 1 - (1 - anim.grow) ** 3;
    } else anim.scale = 1;
  } else {
    anim.grow = 0;
    anim.scale = Math.max(0, anim.scale - dt / BOX_SHRINK_TIME);
  }
  return anim.scale;
}

/** Core pulse radius: 2 Hz between 0.55 and 0.75. Reduced motion holds the midpoint. */
export const boxCoreRadius = (elapsed: number, reducedMotion: boolean): number =>
  0.65 + (reducedMotion ? 0 : Math.sin(elapsed * Math.PI * 4) * 0.1);

/** Hit squash: scale y dips to 0.7 and returns within 0.2 s of the hit, whatever spinTime it started at. */
export const HIT_SQUASH_TIME = 0.2;
export const hitSquash = (age: number): number =>
  age >= 0 && age < HIT_SQUASH_TIME ? 1 - 0.3 * Math.sin(Math.PI * age / HIT_SQUASH_TIME) : 1;

/** Per-kart hit origin: a rising spinTime marks a hit; a fall respawn (also sets spinTime) is not one. */
export interface HitTracker { spin: number; at: number }
export const createHitTracker = (): HitTracker => ({ spin: 0, at: -Infinity });

/** Seconds since the last hit (Infinity if none), advancing the tracker with this frame's spinTime. */
export function hitElapsed(tracker: HitTracker, spinTime: number, fell: boolean, now: number): number {
  if (spinTime > tracker.spin + 1e-9) tracker.at = fell ? -Infinity : now;
  tracker.spin = spinTime;
  return now - tracker.at;
}

export const BOLT_TRAIL_COUNT = 8;

const trailColors: Record<ProjectileKind, number | null> = {
  bolt: 0xffdc41, seeker: 0xff5340, skycomet: 0x64e5ff, bomb: null,
};

/** A null tint means this projectile has no trail. */
export const projectileTrailColor = (kind: ProjectileKind): number | null => trailColors[kind];

interface TrailSpark { x: number; z: number; scale: number }

/** Compute a spark offset behind the heading. Pass a reusable output for the render loop. */
export function projectileTrailSpark(kind: ProjectileKind, heading: number, index: number,
  out: TrailSpark = { x: 0, z: 0, scale: 0 }): TrailSpark {
  const back = kind === 'skycomet' ? 1.2 + index * 0.94
    : kind === 'seeker' ? 1.0 + index * 0.8 : 0.85 + index * 0.65;
  out.x = -Math.sin(heading) * back;
  out.z = -Math.cos(heading) * back;
  const taper = 1 - index / BOLT_TRAIL_COUNT;
  out.scale = (kind === 'skycomet' ? 2.35 : kind === 'seeker' ? 1.95 : 1.65) * (0.15 + 0.85 * taper ** 1.3);
  return out;
}

/** Legacy bolt offsets and falloff. */
export function boltTrailSpark(heading: number, index: number): TrailSpark {
  return projectileTrailSpark('bolt', heading, index);
}

/** One mesh per entity look, for a zero-scale first render that compiles every effect program. */
export function createWarmupMeshes(): THREE.Mesh[] {
  return (['bolt', 'trap', 'seeker', 'skycomet', 'bomb', 'decoy'] as const).map((kind) => {
    const mesh = createEntityMesh(kind);
    mesh.frustumCulled = false;
    mesh.scale.setScalar(0);
    return mesh;
  });
}

type EmissiveMaterial = THREE.MeshLambertMaterial | THREE.MeshStandardMaterial;
interface AuraMaterial { material: EmissiveMaterial; emissive: THREE.Color; intensity: number }

export interface KartEffectVisuals {
  root: THREE.Group;
  ring: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  exhaust: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  flame: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  twin: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  twinCore: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  twinExhaust: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  flameCore: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  tiltRing: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  orbit: THREE.Mesh[];
  held: THREE.Mesh;
  auraMaterials: AuraMaterial[];
}

const flameGeometry = new THREE.ConeGeometry(0.175, 1.56, 10).translate(0, 0.78, 0);
const exhaustGeometry = new THREE.TorusGeometry(0.18, 0.035, 4, 16).rotateX(Math.PI / 2);
const ringGeometry = new THREE.TorusGeometry(1.75, 0.105, 5, 28);
function plasma(color: number, opacity: number) {
  return new THREE.MeshBasicMaterial({ color, toneMapped: false, transparent: true,
    depthWrite: false, blending: THREE.AdditiveBlending, opacity });
}

// Both aura rings use the same frame clock and detach together on course changes.
const ringMaterial = plasma(0x57eaff, 0.9);
const tiltRingMaterial = plasma(0xffd65c, 0.9);

function plasmaBatch(geometry: THREE.BufferGeometry, opacity: number, capacity = 16) {
  const mesh = new THREE.InstancedMesh(geometry, plasma(0xffffff, opacity), capacity);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3 * capacity), 3).setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  return mesh;
}

function submit(batch: THREE.InstancedMesh, source: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>) {
  if (batch.count >= batch.instanceMatrix.count) return;
  batch.setMatrixAt(batch.count, source.matrixWorld);
  batch.setColorAt(batch.count++, source.material.color);
  batch.instanceMatrix.needsUpdate = true;
  batch.instanceColor!.needsUpdate = true;
}

/** Four scene-owned draws even when all eight karts boost with an aura. */
export class KartPlasmaBatches {
  private readonly plume = plasmaBatch(flameGeometry, 0.58);
  private readonly core = plasmaBatch(flameGeometry, 0.81);
  private readonly exhaust = plasmaBatch(exhaustGeometry, 0.49);
  // The source aura geometry stays attached to shared materials across scene rebuilds.
  private readonly rings = plasmaBatch(ringGeometry.clone(), 0.9, 16);

  constructor(scene: THREE.Scene) {
    scene.add(this.plume, this.core, this.exhaust, this.rings);
  }

  register(effects: KartEffectVisuals) {
    // Retain the kart-local transforms for animation, render only the instances.
    effects.flame.traverse(mesh => mesh.layers.disable(0));
    effects.ring.traverse(mesh => mesh.layers.disable(0));
  }

  clear() {
    this.plume.count = this.core.count = this.exhaust.count = this.rings.count = 0;
  }

  add(effects: KartEffectVisuals) {
    if (effects.flame.visible) {
      effects.flame.updateWorldMatrix(true, true);
      submit(this.plume, effects.flame);
      submit(this.core, effects.flameCore);
      submit(this.exhaust, effects.exhaust);
      submit(this.plume, effects.twin);
      submit(this.core, effects.twinCore);
      submit(this.exhaust, effects.twinExhaust);
    }
    if (effects.ring.visible) {
      effects.ring.updateWorldMatrix(true, true);
      submit(this.rings, effects.ring);
      submit(this.rings, effects.tiltRing);
    }
  }
}

/** Attach once; all per-frame changes reuse meshes and existing kart materials. */
export function attachKartEffects(root: THREE.Group): KartEffectVisuals {
  const materials = new Set<EmissiveMaterial>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material instanceof THREE.MeshLambertMaterial || material instanceof THREE.MeshStandardMaterial) materials.add(material);
    }
  });
  const auraMaterials = [...materials].map((material) => ({ material, emissive: material.emissive.clone(), intensity: material.emissiveIntensity }));
  const flame = new THREE.Mesh(flameGeometry, plasma(0xffd863, 0.58));
  flame.rotation.x = -Math.PI / 2;
  flame.position.set(-0.43, 0.66, -1.58);
  const flameCore = new THREE.Mesh(flameGeometry, plasma(0xff6344, 0.95));
  flameCore.scale.set(0.46, 0.74, 0.46);
  const exhaust = new THREE.Mesh(exhaustGeometry, flameCore.material);
  const twin = flame.clone();
  twin.rotation.x = 0;
  twin.position.set(0.86, 0, 0);
  const twinCore = flameCore.clone(), twinExhaust = exhaust.clone();
  twin.add(twinCore, twinExhaust);
  flame.add(flameCore, exhaust, twin);
  const ring = new THREE.Mesh(ringGeometry, ringMaterial);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.6;
  ring.castShadow = false;
  ring.userData.sharedItem = true;
  const tiltRing = new THREE.Mesh(ringGeometry, tiltRingMaterial);
  tiltRing.rotation.x = Math.PI / 3;
  tiltRing.scale.setScalar(1.05);
  ring.add(tiltRing);
  const orbit = Array.from({ length: 3 }, () => createEntityMesh('orbit'));
  const held = createEntityMesh('trap');
  for (const mesh of [flame, ring, ...orbit, held]) {
    mesh.visible = false;
    root.add(mesh);
  }
  return { root, ring, exhaust, twin, twinCore, twinExhaust, flame, flameCore, tiltRing, orbit, held, auraMaterials };
}

/** Pass state.time to synchronize orbit phase online, independently of decorative motion. */
export function updateKartEffects(effects: KartEffectVisuals, kart: KartState, elapsed: number,
  raceTime = elapsed, reducedMotion = motionPreference?.matches ?? false, sinceHit = Infinity): void {
  const animationTime = reducedMotion ? 0 : elapsed;
  const scale = kart.effects.shrinkTime > 0 ? 0.6 : 1;
  effects.root.scale.set(scale, scale * hitSquash(sinceHit), scale);
  const auto = kart.effects.autoTime > 0;
  effects.flame.visible = kart.boostTime > 0 || auto;
  effects.flame.material.color.setHex(auto ? 0x65e5ff : 0xffd863);
  if (effects.flame.visible) {
    const pulse = 0.65 * Math.sin(animationTime * 52) + 0.35 * Math.sin(animationTime * 87);
    // The parent scale also amplifies the core and shock ring, including their flicker.
    const width = (auto ? 2.15 : 1.65) * 1.3;
    const length = (auto ? 2.55 : 1.85) * 1.3 * (1 + pulse * 0.16);
    effects.flame.scale.set(width, length, width);
    // The cone starts at its local origin. Counter-scale the sibling offset
    // so both mouths stay seated on the pipes throughout the flicker.
    effects.twin.position.x = 0.86 / width;
    effects.twin.scale.y = 1 - pulse * 0.22;
    effects.flameCore.material.color.setHex(auto ? 0xaaffff : 0xffe3a8).multiplyScalar(2.2);
    effects.flameCore.scale.y = 0.74 + (reducedMotion ? 0 : Math.cos(animationTime * 57) * 0.12);
    effects.exhaust.position.y = 0.22 + pulse * 0.11;
    effects.exhaust.scale.setScalar(0.87 + pulse * 0.13);
    effects.twinCore.scale.copy(effects.flameCore.scale);
    effects.twinExhaust.position.copy(effects.exhaust.position);
    effects.twinExhaust.scale.copy(effects.exhaust.scale);
  }

  const aura = kart.effects.auraTime > 0;
  const auraPulse = Math.sin(animationTime * 6);
  effects.ring.visible = aura;
  effects.ring.scale.setScalar(reducedMotion ? 1 : 1.2 + auraPulse * 0.16);
  effects.ring.rotation.z = aura ? animationTime * 2.8 : 0;
  if (aura) {
    effects.ring.material.color.setHSL(reducedMotion ? 0.52 : animationTime * 0.8 + 0.48, 1, 0.51);
    const ringColor = effects.tiltRing.material.color;
    if (reducedMotion) ringColor.setHex(0xffd65c);
    else ringColor.setHSL(0.12 + (animationTime * 0.8) % 1, 1, 0.53);
  }
  const auraIntensity = reducedMotion ? 0.6 : 1.32 + auraPulse * 0.42;
  for (const { material, emissive, intensity } of effects.auraMaterials) {
    if (aura) {
      material.emissive.copy(effects.tiltRing.material.color);
      material.emissiveIntensity = auraIntensity;
    } else {
      material.emissive.copy(emissive);
      material.emissiveIntensity = intensity;
    }
  }

  const orbitLook = look(kart.effects.orbitKind === 1 ? 'trap' : 'bolt');
  effects.orbit.forEach((mesh, index) => {
    // The sim gives the guard no hitbox while its roulette is still spinning.
    mesh.visible = kart.effects.orbitKind > 0 && index < kart.effects.orbitCount && kart.effects.rouletteTime <= 0;
    if (!mesh.visible) return;
    mesh.geometry = orbitLook.geometry;
    mesh.material = orbitLook.material;
    // Compensate the parent transform so the defensive radius stays 2.2m.
    const offset = orbitPosition(raceTime, index);
    const sin = Math.sin(effects.root.rotation.y);
    const cos = Math.cos(effects.root.rotation.y);
    mesh.position.set((offset.x * cos - offset.z * sin) / scale, 0.7 / scale,
      (offset.x * sin + offset.z * cos) / scale);
    mesh.scale.setScalar(1 / scale);
    mesh.rotation.y = animationTime * 9;
  });

  const heldItem = kart.item;
  const hold = kart.effects.holding > 0 && (heldItem === 'trap' || heldItem === 'bolt' || heldItem === 'decoy' || heldItem === 'bomb');
  effects.held.visible = hold;
  if (hold) {
    const heldLook = look(heldItem);
    effects.held.geometry = heldLook.geometry;
    effects.held.material = heldLook.material;
    effects.held.position.set(0, heldLook.pose.lift / scale, -2.2 / scale);
    effects.held.scale.setScalar(1 / scale);
    effects.held.rotation.y = heldLook.pose.spin ? animationTime * 9 : 0;
  }
}
