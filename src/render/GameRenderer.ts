import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FIXED_DT, TRICK_ANIM_DURATION, getTrack, projectToTrack, rollAt, sampleTrack, surfaceHeightAt, windAt } from '../sim';
import type { KartState, Pose, RaceEvent, RaceState, Track, TrackId } from '../sim';
import { widthAt } from '../sim/corridor';
import { surfaceAt } from '../sim/surfaces';
import { createDustState, dustScale, updateDust, SURFACE_DUST_CAPACITY, DRIFT_SMOKE_CAPACITY, TIRE_MARK_CAPACITY } from './dust';
import type { DustState } from './dust';
import { LOOK_AHEAD_DISTANCE, lookAheadOffset, trackTurn } from './cameraLookAhead';
import type { RenderSnapshot } from './snapshot';
import { kartRotationZ } from './kartRoll';
import { BASE_FOV, boostFov, racingEffectsKart } from './cameraFov';
import { SpeedLines, speedLineOpacity } from './speedLines';
import { FRONT_WHEEL_INDICES, frontWheelYaw, slipstreamLineOpacity, trickPitchAngle } from './kartDetail';
import { buildCourse, disposeObjectTree, type Course } from './course/buildCourse';
import { AtmosphereSystem } from './course/atmosphere';
import type { CourseTheme } from './course/CourseTheme';
import { meadow } from './course/themes/meadow';
import { canyon } from './course/themes/canyon';
import { snowpeak } from './course/themes/snowpeak';
import { neon } from './course/themes/neon';
import { harbor } from './course/themes/harbor';
import { forest } from './course/themes/forest';
import { volcano } from './course/themes/volcano';
import { skyline } from './course/themes/skyline';
import { dunes } from './course/themes/dunes';
import { garden } from './course/themes/garden';
import { speedway } from './course/themes/speedway';
import { bayou } from './course/themes/bayou';
import { cavern } from './course/themes/cavern';
import { temple } from './course/themes/temple';
import { serpentine } from './course/themes/serpentine';
import { lunar } from './course/themes/lunar';
import { summit } from './course/themes/summit';
import { chasm } from './course/themes/chasm';
import { velodrome } from './course/themes/velodrome';
import { spire } from './course/themes/spire';
import { aqueduct } from './course/themes/aqueduct';
import { attachKartEffects, boxCoreRadius, createBoxAnim, type BoxAnim, createEntityMesh, createWarmupMeshes, BOLT_TRAIL_COUNT, boltTrailSpark, createHitTracker, hitElapsed, HIT_SQUASH_TIME, stepBoxAnim, type HitTracker, entityPose, updateKartEffects, type KartEffectVisuals } from './itemVisuals';

const themes: Readonly<Record<TrackId, CourseTheme>> = {
  meadow, canyon, snowpeak, neon, harbor, forest, volcano, skyline,
  dunes, garden, speedway, bayou, cavern, temple, serpentine, lunar,
  summit, chasm, velodrome, spire, aqueduct,
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const angleMix = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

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

/** Karts respawned on this state's tick (callers that ran several ticks pass their own union to update()). */
export function respawnedKarts(events: readonly RaceEvent[]): Set<number> {
  return new Set(events.filter((event) => event.type === 'fall').map((event) => event.kartId));
}

function material(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, flatShading: true });
}

function box(w: number, h: number, d: number, mat: THREE.Material): THREE.Mesh {
  return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
}

interface KartVisual {
  root: THREE.Group;
  body: THREE.Group;
  wheels: THREE.Mesh[];
  paint: THREE.MeshLambertMaterial;
  sparks: THREE.InstancedMesh;
  hit: HitTracker;
  effects: KartEffectVisuals;
}

/**
 * WebGLRenderers whose program cache already holds every item effect look. The looks' materials are
 * module-scope and never disposed, and every course uses the same fog type and light set, so their
 * programs survive course rebuilds on a shared WebGLRenderer. Redrawing the vertex-colored looks in
 * each rebuild's first frame still cost ~150-250 ms of GPU time per lobby course switch (M12-08).
 */
const itemLooksWarmed = new WeakSet<THREE.WebGLRenderer>();

/** Rendering owns all three objects; the serializable simulation stays unaware of them. */
export class GameRenderer {
  private readonly track: Track;
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.2, 650);
  private readonly sun: THREE.DirectionalLight;
  private readonly cameraTarget = new THREE.Vector3();
  private readonly desiredCamera = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();
  // World-space (x, z) look-at shift, so a kart flipping round mid-blend cannot mirror it outward.
  private readonly lookAhead = { x: 0, z: 0 };
  private readonly lastPlayerPosition = new THREE.Vector3();
  private readonly sunOffset: THREE.Vector3;
  private readonly transform = new THREE.Object3D();
  private readonly dustTransform = new THREE.Object3D();
  private readonly kartVisuals: KartVisual[] = [];
  private readonly boxCubes: THREE.InstancedMesh;
  private readonly boxCores: THREE.InstancedMesh;
  private readonly boxRings: THREE.InstancedMesh;
  private readonly boltTrail: THREE.InstancedMesh;
  private readonly boxAnims: BoxAnim[];
  private readonly entities = new Map<number, THREE.Mesh>();
  private dust: DustState;
  private readonly dustMeshes: Record<'surface' | 'drift' | 'marks', THREE.InstancedMesh>;
  private dustWarmed = false;
  /** Time-attack ghost: a translucent copy of kart 0's body, outside the roster, minimap and shadows. */
  private ghost: { root: THREE.Group; body: THREE.Group; wheels: THREE.Object3D[] } | null = null;
  private readonly course: Course;
  private readonly atmosphere: AtmosphereSystem | null;
  private elapsed = 0;
  private cameraReady = false;
  private lastMode = '';
  private readonly speedLines: SpeedLines;
  private reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** False when the WebGLRenderer was passed in; dispose() then leaves it (and its program cache) to the owner. */
  private owned: boolean;

  /** Pass `options.webgl` to reuse a live WebGLRenderer, so a rebuild hits its compiled-program cache. */
  constructor(private readonly canvas: HTMLCanvasElement, initial: RaceState, private readonly localKartId: number,
    options?: { webgl?: THREE.WebGLRenderer }) {
    this.track = getTrack(initial.trackId);
    const theme = themes[this.track.def.themeId];
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    this.owned = !options?.webgl;
    this.renderer = options?.webgl ?? new THREE.WebGLRenderer({ canvas, antialias: !mobile, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = mobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(theme.colors.sky);
    this.scene.fog = new THREE.Fog(theme.fog.color, theme.fog.near, theme.fog.far);
    const { hemisphere, sun } = theme.lighting;
    this.scene.add(new THREE.HemisphereLight(hemisphere.sky, hemisphere.ground, hemisphere.intensity));
    this.sun = new THREE.DirectionalLight(sun.color, sun.intensity);
    this.sun.position.set(...sun.position);
    this.sunOffset = new THREE.Vector3(...sun.offset);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    Object.assign(this.sun.shadow.camera, { left: -38, right: 38, top: 38, bottom: -38, near: 1, far: 230 });
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 0.08;
    this.scene.add(this.sun, this.sun.target);
    this.course = buildCourse(this.track, theme);
    this.scene.add(this.course.group);
    this.setRoster(initial.karts);
    const cubeGeometry = new THREE.BoxGeometry(1.2, 1.2, 1.2);
    // Sized for the course, not this race: a time-attack race (no boxes) may build the renderer a later race reuses.
    const boxSlots = Math.max(initial.boxes.length, this.track.boxPoses.length);
    this.boxCubes = new THREE.InstancedMesh(cubeGeometry, material(0x9ce9d2), boxSlots);
    this.boxCores = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), material(0xfff4a3), boxSlots);
    this.boxRings = new THREE.InstancedMesh(new THREE.TorusGeometry(0.75, 0.06, 6, 20), material(0xc9fff0), boxSlots);
    this.boxAnims = Array.from({ length: boxSlots }, createBoxAnim);
    this.boxCubes.castShadow = true;
    for (const mesh of [this.boxCubes, this.boxCores, this.boxRings]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // The small set spans the course and bobs every frame; avoid stale instance bounds.
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
    // Same MeshBasicMaterial + instancing as the kart spark pools, so it reuses their program.
    this.boltTrail = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.13), new THREE.MeshBasicMaterial({ color: 0xffdc41 }),
      BOLT_TRAIL_COUNT * 16);
    this.boltTrail.count = 0;
    this.boltTrail.frustumCulled = false;
    this.boltTrail.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.boltTrail);
    this.speedLines = new SpeedLines(canvas);
    this.dust = createDustState(initial.tick);
    const smokeGeometry = new THREE.IcosahedronGeometry(0.5, 0);
    const makePool = (name: string, capacity: number, color: number, marks = false) => {
      const geometry = marks ? new THREE.PlaneGeometry(0.26, 0.7).rotateX(-Math.PI / 2) : smokeGeometry;
      const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({
        color, transparent: true, depthWrite: false, opacity: marks ? 0.32 : 0.28,
        polygonOffset: marks, polygonOffsetFactor: marks ? -1 : 0, polygonOffsetUnits: marks ? -1 : 0,
      }), capacity);
      mesh.name = name;
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(mesh);
      return mesh;
    };
    this.dustMeshes = {
      surface: makePool('surface-dust', SURFACE_DUST_CAPACITY, theme.colors.dust ?? 0xd8caa8),
      drift: makePool('drift-smoke', DRIFT_SMOKE_CAPACITY, 0xf0f0f0),
      marks: makePool('tire-marks', TIRE_MARK_CAPACITY, 0x1a1410, true),
    };
    this.atmosphere = theme.atmosphere ? new AtmosphereSystem(theme.atmosphere) : null;
    if (this.atmosphere) this.scene.add(this.atmosphere.points);
    this.resize();
  }

  /** Repaint karts by id (array index); missing karts are built, extra ones hidden. */
  setRoster(karts: readonly { color: number }[]): void {
    karts.forEach((kart, id) => {
      if (!this.kartVisuals[id]) {
        const visual = this.buildKart(kart.color);
        this.kartVisuals[id] = visual;
        this.scene.add(visual.root);
      }
      this.kartVisuals[id].paint.color.setHex(kart.color);
    });
    this.kartVisuals.forEach((visual, id) => { visual.root.visible = id < karts.length; });
  }

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));
    this.renderer.shadowMap.type = mobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.speedLines.resize(w, h);
  }

  private buildKart(color: number): KartVisual {
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';
    const body = new THREE.Group();
    root.add(body);
    const paint = material(color);
    const dark = material(0x243f43);
    const ivory = material(0xfffce4);
    const chassis = box(1.8, 0.48, 2.8, paint);
    chassis.position.y = 0.65;
    chassis.castShadow = true;
    body.add(chassis);
    const nose = box(1.3, 0.32, 1.3, paint);
    nose.position.set(0, 0.97, 0.77);
    body.add(nose);
    const stripe = box(0.27, 0.02, 1.2, ivory);
    stripe.position.set(0, 1.14, 0.77);
    body.add(stripe);
    const bumper = box(2.1, 0.22, 0.28, dark);
    bumper.position.set(0, 0.55, 1.45);
    body.add(bumper);
    const rear = bumper.clone();
    rear.position.z = -1.45;
    body.add(rear);
    const spoiler = box(2.3, 0.18, 0.5, paint);
    spoiler.position.set(0, 1.2, -1.3);
    body.add(spoiler);
    for (const x of [-0.7, 0.7]) {
      const support = box(0.12, 0.5, 0.15, dark);
      support.position.set(x, 1, -1.3);
      body.add(support);
    }
    const wheels: THREE.Mesh[] = [];
    const wheelGeometry = new THREE.CylinderGeometry(0.43, 0.43, 0.36, 10);
    const hubGeometry = new THREE.CylinderGeometry(0.19, 0.19, 0.38, 8);
    for (const x of [-1.02, 1.02]) for (const z of [-0.95, 0.94]) {
      const wheel = new THREE.Mesh(wheelGeometry, dark);
      wheel.rotation.order = 'YXZ'; // yaw outermost: steering turns the axle, spin stays about the axle
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, 0.45, z);
      const hub = new THREE.Mesh(hubGeometry, ivory);
      wheel.add(hub);
      body.add(wheel);
      wheels.push(wheel);
    }
    const seat = box(0.8, 0.6, 0.65, dark);
    seat.position.set(0, 1.05, -0.5);
    body.add(seat);
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.36, 0.65, 7), ivory);
    torso.position.set(0, 1.32, -0.22);
    body.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.46, 12, 8), paint);
    head.position.set(0, 1.92, -0.18);
    body.add(head);
    const visor = new THREE.Mesh(new THREE.SphereGeometry(0.37, 10, 6), dark);
    visor.scale.set(1, 0.52, 0.45);
    visor.position.set(0, 1.93, 0.18);
    body.add(visor);
    const helmetStripe = box(0.16, 0.07, 0.67, ivory);
    helmetStripe.position.set(0, 2.34, -0.18);
    body.add(helmetStripe);
    const steering = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.045, 4, 10), dark);
    steering.position.set(0, 1.25, 0.45);
    steering.rotation.x = -0.45;
    body.add(steering);
    // Batch small static details by material; only the separate chassis casts a shadow.
    const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const originals = new Set<THREE.BufferGeometry>();
    for (const child of [...body.children]) {
      if (!(child instanceof THREE.Mesh) || child === chassis || wheels.includes(child)) continue;
      child.updateMatrix();
      const mat = child.material as THREE.Material;
      const parts = batches.get(mat) ?? [];
      parts.push(child.geometry.clone().applyMatrix4(child.matrix));
      batches.set(mat, parts);
      originals.add(child.geometry);
      body.remove(child);
    }
    for (const [mat, parts] of batches) {
      const merged = mergeGeometries(parts);
      if (merged) body.add(new THREE.Mesh(merged, mat));
      parts.forEach((part) => part.dispose());
    }
    originals.forEach((geo) => geo.dispose());
    const sparks = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.13), new THREE.MeshBasicMaterial({ color: 0x64e3ff }), 12);
    root.add(sparks);
    return { root, body, wheels, paint, sparks, hit: createHitTracker(), effects: attachKartEffects(root) };
  }

  /** Builds (or disposes) the ghost kart; a course rebuild disposes it with the scene. */
  setGhost(enabled: boolean): void {
    if (!enabled) {
      if (this.ghost) {
        this.scene.remove(this.ghost.root);
        disposeObjectTree(this.ghost.root);
        this.ghost = null;
      }
      return;
    }
    if (this.ghost) return;
    const source = this.kartVisuals[0];
    if (!source) return;
    const root = new THREE.Group();
    root.rotation.order = 'YXZ';
    const body = source.body.clone();
    const wheels = source.wheels.map((wheel) => body.children[source.body.children.indexOf(wheel)]);
    const materials = new Map<THREE.Material, THREE.Material>();
    body.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      // Own every geometry and material so disposing the ghost never touches the source kart.
      object.geometry = object.geometry.clone();
      const original = object.material as THREE.Material;
      let ghostMaterial = materials.get(original);
      if (!ghostMaterial) {
        ghostMaterial = original.clone();
        Object.assign(ghostMaterial, { transparent: true, opacity: 0.4, depthWrite: false });
        materials.set(original, ghostMaterial);
      }
      object.material = ghostMaterial;
      object.castShadow = false;
      object.receiveShadow = false;
    });
    root.add(body);
    root.visible = false;
    this.scene.add(root);
    this.ghost = { root, body, wheels };
  }

  /**
   * Same pose formulas as the roster karts in update(); null hides the ghost. `respawned` is the
   * ghost replay's own fall (any tick of this frame); a jump beyond any frame's travel is a backstop.
   */
  updateGhost(kart: KartState | null, prev: Pose | null, alpha: number, dt: number, respawned = false): void {
    if (!this.ghost) return;
    this.ghost.root.visible = kart !== null;
    if (!kart) return;
    const { root, body, wheels } = this.ghost;
    const from = prev && !respawned && Math.hypot(prev.x - kart.x, prev.z - kart.z) <= TELEPORT_DISTANCE ? prev : kart;
    root.position.set(mix(from.x, kart.x, alpha), mix(from.y, kart.y, alpha), mix(from.z, kart.z, alpha));
    root.rotation.y = angleMix(from.heading, kart.heading, alpha);
    root.rotation.z = kartRotationZ(this.track, kart.trackDistance);
    const p = sampleTrack(this.track, kart.trackDistance);
    const next = sampleTrack(this.track, kart.trackDistance + 1);
    const slope = (next.y - p.y) * Math.cos(kart.heading - Math.atan2(p.tx, p.tz));
    body.rotation.x = -Math.atan(slope);
    body.rotation.z = -kart.steer * Math.min(kart.speed / 32, 1) * 0.075;
    body.position.y = kart.hopTime > 0 ? Math.sin(Math.min(1, kart.hopTime / 0.35) * Math.PI) * 0.48 : 0;
    if (kart.spinTime > 0) body.rotation.y = kart.spinTime * 14;
    else body.rotation.y = kart.driftTime > 0 ? kart.driftDirection * 0.19 : 0;
    for (const wheel of wheels) {
      wheel.rotation.x += kart.speed * dt / 0.43;
      wheel.rotation.y = wheel.position.z > 0 ? kart.steer * 0.3 : 0;
    }
  }

  get ghostVisible(): boolean { return this.ghost?.root.visible ?? false; }

  /** Sum of the ghost wheels' spin angles (debug bridge); null when no ghost exists. */
  get ghostWheelSpin(): number | null {
    return this.ghost ? this.ghost.wheels.reduce((sum, wheel) => sum + wheel.rotation.x, 0) : null;
  }

  /**
   * `respawned`: karts whose pose jumped (a fall respawn) on any tick since the last frame. They
   * are drawn at the new pose, and the local one cuts the camera. Defaults to this tick's events.
   */
  update(state: RaceState, previous: RenderSnapshot, alpha: number, dt: number, mode: 'title' | 'lobby' | 'race' | 'results',
    respawned: ReadonlySet<number> = respawnedKarts(state.events)): void {
    if (state.trackId !== this.track.def.id) {
      throw new RangeError(`Renderer course ${this.track.def.id} does not match race course ${state.trackId}; recreate GameRenderer`);
    }
    this.elapsed += dt;
    this.course.update(state.time);
    this.updateDust(state, respawned);
    if (mode !== this.lastMode) { this.cameraReady = false; this.lastMode = mode; }
    for (const kart of state.karts) {
      const visual = this.kartVisuals[kart.id];
      const prev = respawned.has(kart.id) ? kart : previous.karts[kart.id] ?? kart;
      visual.root.position.set(mix(prev.x, kart.x, alpha), mix(prev.y, kart.y, alpha), mix(prev.z, kart.z, alpha));
      visual.root.rotation.y = angleMix(prev.heading, kart.heading, alpha);
      visual.root.rotation.z = kartRotationZ(this.track, kart.trackDistance);
      const p = sampleTrack(this.track, kart.trackDistance);
      const next = sampleTrack(this.track, kart.trackDistance + 1);
      const slope = (next.y - p.y) * Math.cos(kart.heading - Math.atan2(p.tx, p.tz));
      visual.body.rotation.x = -Math.atan(slope) + trickPitchAngle(kart.trickAnimTime, TRICK_ANIM_DURATION, this.reducedMotion);
      visual.body.rotation.z = -kart.steer * Math.min(kart.speed / 32, 1) * 0.075;
      visual.body.position.y = kart.hopTime > 0 ? Math.sin(Math.min(1, kart.hopTime / 0.35) * Math.PI) * 0.48 : 0;
      if (kart.spinTime > 0) visual.body.rotation.y = kart.spinTime * 14;
      else visual.body.rotation.y = kart.driftTime > 0 ? kart.driftDirection * 0.19 : 0;
      for (const wheel of visual.wheels) wheel.rotation.x += kart.speed * dt / 0.43;
      const wheelYaw = frontWheelYaw(kart.steer);
      for (const index of FRONT_WHEEL_INDICES) visual.wheels[index]!.rotation.y = wheelYaw;
      const sinceHit = hitElapsed(visual.hit, kart.spinTime, respawned.has(kart.id), this.elapsed);
      visual.sparks.visible = kart.driftTime > 0.15 || sinceHit < HIT_SQUASH_TIME;
      if (visual.sparks.visible) {
        (visual.sparks.material as THREE.MeshBasicMaterial).color.setHex(kart.driftTime >= 1.5 ? 0xffae48 : kart.driftTime >= 0.65 ? 0x47dfff : 0xe2f7ea);
        for (let j = 0; j < visual.sparks.count; j++) {
          const t = ((this.elapsed * 2 + j / 12) % 1);
          this.transform.position.set((j % 2 ? -1 : 1) * (1.02 + t * 0.5), 0.2 + Math.sin(t * Math.PI) * 0.55, -1 - t * 2.4);
          this.transform.rotation.set(t * 6, t * 8, 0);
          this.transform.scale.setScalar(1 - t * 0.65);
          this.transform.updateMatrix();
          visual.sparks.setMatrixAt(j, this.transform.matrix);
        }
        visual.sparks.instanceMatrix.needsUpdate = true;
      }
      // Countdown reuses boostTime/auraTime for other meanings: flame and aura only render while racing.
      updateKartEffects(visual.effects, racingEffectsKart(kart, state.phase), this.elapsed, state.time, this.reducedMotion, sinceHit);
    }
    state.boxes.forEach((item, i) => {
      const presence = stepBoxAnim(this.boxAnims[i] ??= createBoxAnim(), item.respawnTime <= 0, dt);
      const t = this.reducedMotion ? 0 : this.elapsed;
      const bob = this.reducedMotion ? 0 : Math.sin(this.elapsed * 2.6 + i) * 0.2;
      const t3 = this.transform;
      t3.position.set(item.x, item.y + 1.5 + bob, item.z);
      t3.scale.setScalar(presence);
      t3.rotation.set(t * 0.6 + i, t * 1.2 + i, 0);
      t3.updateMatrix();
      this.boxCubes.setMatrixAt(i, t3.matrix);
      t3.rotation.set(Math.PI / 2, t * 1.5 + i, 0);
      t3.updateMatrix();
      this.boxRings.setMatrixAt(i, t3.matrix);
      t3.rotation.set(0, 0, 0);
      t3.scale.setScalar(presence * boxCoreRadius(this.elapsed + i * 0.17, this.reducedMotion));
      t3.updateMatrix();
      this.boxCores.setMatrixAt(i, t3.matrix);
    });
    this.boxCubes.count = this.boxCores.count = this.boxRings.count = Math.min(state.boxes.length, this.boxCubes.instanceMatrix.count);
    this.boxCubes.instanceMatrix.needsUpdate = true;
    this.boxCores.instanceMatrix.needsUpdate = true;
    this.boxRings.instanceMatrix.needsUpdate = true;
    const active = new Set<number>();
    for (const item of [...state.projectiles, ...state.traps]) {
      active.add(item.id);
      let mesh = this.entities.get(item.id);
      if (!mesh) {
        mesh = createEntityMesh(item.kind);
        this.entities.set(item.id, mesh);
        this.scene.add(mesh);
      }
      const pose = entityPose(mesh);
      const prev = previous.entities.get(item.id) ?? item;
      mesh.position.set(mix(prev.x, item.x, alpha), mix(prev.y, item.y, alpha) + pose.lift, mix(prev.z, item.z, alpha));
      mesh.rotation.y = pose.spin ? this.elapsed * 9 : angleMix(prev.heading, item.heading, alpha);
    }
    let trail = 0;
    for (const item of state.projectiles) {
      if (item.kind !== 'bolt') continue;
      const mesh = this.entities.get(item.id)!;
      for (let k = 0; k < BOLT_TRAIL_COUNT && trail < this.boltTrail.instanceMatrix.count; k++, trail++) {
        const spark = boltTrailSpark(item.heading, k);
        this.transform.position.set(mesh.position.x + spark.x, mesh.position.y, mesh.position.z + spark.z);
        this.transform.rotation.set(k, k * 2, 0);
        this.transform.scale.setScalar(spark.scale);
        this.transform.updateMatrix();
        this.boltTrail.setMatrixAt(trail, this.transform.matrix);
      }
    }
    this.boltTrail.count = trail;
    this.boltTrail.instanceMatrix.needsUpdate = true;
    for (const [id, mesh] of this.entities) if (!active.has(id)) {
      this.scene.remove(mesh);
      this.entities.delete(id);
    }
    const player = state.karts.find((kart) => kart.id === this.localKartId);
    const playerVisual = player ? this.kartVisuals[this.localKartId] : undefined;
    let chaseStation: number | null = null;
    if (mode === 'title' || mode === 'lobby' || !player || !playerVisual) {
      const p = sampleTrack(this.track, this.track.length - 8);
      const orbit = this.reducedMotion ? 0 : Math.sin(this.elapsed * 0.08) * 0.12;
      const heading = Math.atan2(p.tx, p.tz) + orbit;
      this.desiredCamera.set(p.x - Math.sin(heading) * 30 - p.nx * 19, p.y + 18, p.z - Math.cos(heading) * 30 - p.nz * 19);
      this.desiredTarget.set(p.x + p.tx * 15 + p.nx * 8, p.y + 1.5, p.z + p.tz * 15 + p.nz * 8);
    } else {
      const playerPosition = playerVisual.root.position;
      // A respawn cuts the camera too. A rendered jump beyond any frame's travel also cuts (backstop
      // for a caller that lost the event), instead of sweeping across the gap.
      if (respawned.has(this.localKartId) || playerPosition.distanceTo(this.lastPlayerPosition) > TELEPORT_DISTANCE) {
        this.cameraReady = false;
      }
      this.lastPlayerPosition.copy(playerPosition);
      const heading = playerVisual.root.rotation.y;
      const swing = this.reducedMotion ? 0 : player.driftDirection * Math.min(player.driftTime, 1) * 1.1;
      const distance = this.reducedMotion ? 10 : 9.5 + Math.max(0, player.speed - 20) * 0.055;
      const cameraX = playerPosition.x - Math.sin(heading) * distance + Math.cos(heading) * swing;
      const cameraZ = playerPosition.z - Math.cos(heading) * distance - Math.sin(heading) * swing;
      this.desiredCamera.set(cameraX, chaseCameraY(this.track, cameraX, cameraZ, playerPosition.y, player.trackDistance), cameraZ);
      const here = sampleTrack(this.track, player.trackDistance);
      const ahead = sampleTrack(this.track, player.trackDistance + LOOK_AHEAD_DISTANCE);
      const alignment = Math.sin(heading) * here.tx + Math.cos(heading) * here.tz;
      const lookTarget = lookAheadOffset(trackTurn(here.tx, here.tz, ahead.tx, ahead.tz), this.reducedMotion, alignment);
      // +lateral along the track itself is (tz, -tx): (cos h, -sin h) with (sin h, cos h) = (tx, tz).
      const blend = this.cameraReady ? 1 - Math.exp(-dt * 3) : 1;
      this.lookAhead.x += (lookTarget * here.tz - this.lookAhead.x) * blend;
      this.lookAhead.z += (-lookTarget * here.tx - this.lookAhead.z) * blend;
      const roadY = rollAt(this.track, player.trackDistance) === 0 ? here.y
        : surfaceHeightAt(this.track, player.trackDistance, player.lateralOffset);
      this.desiredTarget.set(playerPosition.x + Math.sin(heading) * 6 + this.lookAhead.x,
        lookTargetY(this.track, playerPosition.y, roadY, player.airTime > 0), playerPosition.z + Math.cos(heading) * 6 + this.lookAhead.z);
      chaseStation = player.trackDistance;
    }
    const follow = this.cameraReady ? 1 - Math.exp(-dt * CAMERA_FOLLOW_RATE) : 1;
    this.camera.position.lerp(this.desiredCamera, follow);
    if (chaseStation !== null && playerVisual) {
      // The camera trails along the kart's travel; facing against the track, it trails ahead.
      const kart = playerVisual.root.position, camera = this.camera.position;
      const heading = playerVisual.root.rotation.y;
      const along = (kart.x - camera.x) * Math.sin(heading) + (kart.z - camera.z) * Math.cos(heading);
      const here = sampleTrack(this.track, chaseStation);
      const alignment = Math.sin(heading) * here.tx + Math.cos(heading) * here.tz;
      camera.y = chaseCameraFloor(this.track, camera.x, camera.y, camera.z, chaseStation - along * alignment);
    }
    this.cameraTarget.lerp(this.desiredTarget, follow);
    this.camera.lookAt(this.cameraTarget);
    this.cameraReady = true;
    const kicking = chaseStation !== null && player;
    const fov = kicking
      ? boostFov(this.camera.fov, { boostTime: player.boostTime, phase: state.phase, reducedMotion: this.reducedMotion }, dt)
      : BASE_FOV;
    if (fov !== this.camera.fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    this.speedLines.update(kicking && state.phase === 'racing' ? slipstreamLineOpacity(speedLineOpacity(player.speed, player.boostTime, this.reducedMotion), player.slipstreamTime, this.reducedMotion) : 0);
    this.course.sky.position.copy(this.camera.position);
    // Without a local kart (spectating, roster mismatch) the sun follows the camera target instead.
    const sunAnchor = playerVisual ? playerVisual.root.position : this.cameraTarget;
    this.sun.position.copy(sunAnchor).add(this.sunOffset);
    this.sun.target.position.copy(sunAnchor);
    this.atmosphere?.update(sunAnchor, this.elapsed, windAt(this.track, state.time), this.reducedMotion);
    // Basic materials still have distinct instanced/opaque variants. A first drift also reveals
    // the existing sparks and boost flame; warm one representative of each without changing looks.
    const drivingWarmup = this.dustWarmed ? [] : this.kartVisuals.slice(0, 1)
      .flatMap(visual => [visual.sparks, visual.effects.flame])
      .map(mesh => ({ mesh, visible: mesh.visible, culled: mesh.frustumCulled, scale: mesh.scale.clone() }));
    for (const { mesh } of drivingWarmup) {
      mesh.visible = true;
      mesh.frustumCulled = false;
      mesh.scale.setScalar(0);
    }
    // The first course frame submits all three pools, even with no particles yet. Zero scale
    // prevents visible pixels; count=1 and disabled culling ensure an actual shader compilation.
    if (!this.dustWarmed) {
      this.transform.scale.setScalar(0);
      this.transform.updateMatrix();
      for (const mesh of [...Object.values(this.dustMeshes), this.boltTrail]) {
        mesh.count = 1;
        mesh.setMatrixAt(0, this.transform.matrix);
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
    // Every item effect look (lambert and vertex-colored variants) is drawn once per WebGLRenderer,
    // invisibly, so its first in-race appearance never compiles a program.
    const itemWarmup = itemLooksWarmed.has(this.renderer) ? [] : createWarmupMeshes();
    itemLooksWarmed.add(this.renderer);
    if (itemWarmup.length) this.scene.add(...itemWarmup);
    this.renderer.render(this.scene, this.camera);
    itemWarmup.forEach(mesh => mesh.removeFromParent());
    for (const { mesh, visible, culled, scale } of drivingWarmup) {
      mesh.visible = visible;
      mesh.frustumCulled = culled;
      mesh.scale.copy(scale);
    }
    if (!this.dustWarmed) {
      for (const mesh of [...Object.values(this.dustMeshes), this.boltTrail]) mesh.count = 0;
      this.dustWarmed = true;
    }
  }

  private updateDust(state: RaceState, respawned: ReadonlySet<number>): void {
    const transform = this.dustTransform;
    const emitters = state.phase === 'racing' ? state.karts.filter(kart => !respawned.has(kart.id)).map(kart => {
      const here = sampleTrack(this.track, kart.trackDistance);
      const ahead = sampleTrack(this.track, kart.trackDistance + 1);
      return { ...kart,
        grass: Math.abs(kart.lateralOffset) > widthAt(this.track, kart.trackDistance).roadHalfWidth,
        dirt: surfaceAt(this.track, kart.trackDistance, kart.lateralOffset) === 'dirt',
        pitch: -Math.atan((ahead.y - here.y) * Math.cos(kart.heading - Math.atan2(here.tx, here.tz))),
        roll: kartRotationZ(this.track, kart.trackDistance),
      };
    }) : [];
    this.dust = updateDust(this.dust, state.tick, emitters, this.localKartId);
    for (const kind of ['surface', 'drift'] as const) {
      const mesh = this.dustMeshes[kind];
      let count = 0;
      for (const particle of this.dust[kind].slots) {
        if (!particle) continue;
        const age = (state.tick - particle.born) * FIXED_DT;
        transform.position.set(particle.x + particle.vx * age, particle.y + 0.9 * age, particle.z + particle.vz * age);
        transform.rotation.set(0, 0, 0);
        transform.scale.setScalar(dustScale(age));
        transform.updateMatrix();
        mesh.setMatrixAt(count++, transform.matrix);
      }
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    }
    const mesh = this.dustMeshes.marks;
    let count = 0;
    for (const mark of this.dust.marks.slots) {
      if (!mark) continue;
      transform.position.set(mark.x, mark.y, mark.z);
      transform.rotation.set(mark.pitch, mark.heading, mark.roll, 'YXZ');
      transform.scale.setScalar(1);
      transform.updateMatrix();
      mesh.setMatrixAt(count++, transform.matrix);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  }

  get courseGroup(): THREE.Group {
    return this.course.group;
  }

  getTrackId(): TrackId {
    return this.track.def.id;
  }

  getCameraPosition(): { x: number; y: number; z: number } {
    const { x, y, z } = this.camera.position;
    return { x, y, z };
  }

  getDrawCalls(): number {
    return this.renderer.info.render.calls;
  }

  /** Live compiled shader programs in the (possibly shared) WebGLRenderer. */
  get programCount(): number {
    return this.renderer.info.programs?.length ?? 0;
  }

  /**
   * Disposes everything this instance built except the WebGLRenderer.
   * Module-scope resources shared across GameRenderer instances must keep their materials:
   * material.dispose() releases its program, and three deletes a program whose usedTimes reaches 0.
   * Shared today (src/render/itemVisuals.ts):
   * - `looks`: one geometry + material per entity kind (bolt/trap/seeker/skycomet/bomb/decoy/orbit),
   *   used by createEntityMesh() for projectiles/traps and each kart's orbit/held meshes. Detached
   *   here without disposal (marked by userData.pose, which only createEntityMesh sets).
   * - `flameGeometry`: geometry only; disposing it is harmless (re-uploaded on next use), so the
   *   kart flame mesh is disposed with the tree as before.
   */
  disposeScene(): void {
    const shared: THREE.Object3D[] = [];
    this.scene.traverse((object) => { if (object instanceof THREE.Mesh && object.userData.pose) shared.push(object); });
    shared.forEach((object) => object.removeFromParent());
    this.entities.clear();
    this.course.dispose();
    this.atmosphere?.dispose();
    this.speedLines.dispose();
    disposeObjectTree(this.scene);
    this.sun.dispose();
  }

  /** Hands the shared WebGLRenderer's ownership to `next`, so the current GameRenderer's dispose() frees it. */
  transferRendererTo(next: GameRenderer): void {
    if (next.renderer !== this.renderer) throw new Error('transferRendererTo: next does not share this WebGLRenderer');
    next.owned = this.owned;
    this.owned = false;
  }

  dispose(): void {
    this.disposeScene();
    if (this.owned) this.renderer.dispose();
  }
}
