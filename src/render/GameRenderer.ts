import { computeReplayCamera, type ReplayCameraMode } from './replayCamera';
import { CAMERA_FOLLOW_RATE, TELEPORT_DISTANCE, chaseCameraFloor, chaseCameraY, lookTargetY } from './chaseCamera';
export * from './chaseCamera';
import * as THREE from 'three';
import { FIXED_DT, TRICK_ANIM_DURATION, getTrack, projectToTrack, rollAt, sampleTrack, surfaceHeightAt, windAt } from '../sim';
import type { KartClass, KartState, Pose, RaceEvent, RaceState, Track, TrackId } from '../sim';
import { DEFAULT_KART_CUSTOM, type KartCustomization } from './kartCustom';
import { buildKartModel, updateKartModelMotion, type KartModelParts } from './kartModel';
import { QUALITY_SETTINGS, type QualitySettings, type QualityTier } from './adaptiveQuality';
import { PostProcessPipeline } from './postProcess';
import { DynamicLightPool } from './dynamicLights';
import { DriftSparkSystem } from './driftSparks';
import { SlipstreamVisuals } from './slipstreamVisuals';
import { cameraShake, addTrauma, type Impulse } from './cameraShake';
import { enableInstanceOpacity, ItemBurstSystem, type BurstKind } from './itemBurst';
import { widthAt } from '../sim/corridor';
import { surfaceAt } from '../sim/surfaces';
import { createDustState, DUST_LIFETIME, dustScale, markFade, updateDust, SURFACE_DUST_CAPACITY, DRIFT_SMOKE_CAPACITY, TIRE_MARK_CAPACITY } from './dust';
import type { DustEmitter, DustState } from './dust';
import { LOOK_AHEAD_DISTANCE, lookAheadOffset, trackTurn } from './cameraLookAhead';
import type { RenderSnapshot } from './snapshot';
import { kartRotationZ } from './kartRoll';
import { BASE_FOV, boostFov, racingEffectsKart } from './cameraFov';
import { SpeedLines, speedLineOpacity } from './speedLines';
import { FRONT_WHEEL_INDICES, frontWheelYaw, slipstreamLineOpacity, trickPitchAngle } from './kartDetail';
import { buildCourse, disposeObjectTree, type Course } from './course/buildCourse';
import { courseVisibility } from './course/courseVisibility';
import { configureOutput, courseLighting } from './course/courseLighting';
import { AtmosphereSystem, softParticleMap } from './course/atmosphere';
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
import { aurora } from './course/themes/aurora';
import { foundry } from './course/themes/foundry';
import { coral } from './course/themes/coral';
import { KartPlasmaBatches, attachKartEffects, boxCoreRadius, createBoxAnim, type BoxAnim, createEntityMesh, createWarmupMeshes, BOLT_TRAIL_COUNT, projectileTrailColor, projectileTrailSpark, createHitTracker, hitElapsed, stepBoxAnim, type HitTracker, entityPose, updateKartEffects, type KartEffectVisuals } from './itemVisuals';

const themes: Readonly<Record<TrackId, CourseTheme>> = {
  meadow, canyon, snowpeak, neon, harbor, forest, volcano, skyline,
  dunes, garden, speedway, bayou, cavern, temple, serpentine, lunar,
  summit, chasm, velodrome, spire, aqueduct, aurora, foundry, coral,
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const angleMix = (a: number, b: number, t: number) =>
  a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/** Karts respawned on this state's tick (callers that ran several ticks pass their own union to update()). */
export function respawnedKarts(events: readonly RaceEvent[], result = new Set<number>()): Set<number> {
  result.clear();
  for (const event of events) if (event.type === 'fall') result.add(event.kartId);
  return result;
}

function detachSharedItemMeshes(root: THREE.Object3D): void {
  const shared: THREE.Object3D[] = [];
  root.traverse(object => { if (object instanceof THREE.Mesh && (object.userData.pose || object.userData.sharedItem)) shared.push(object); });
  shared.forEach(object => object.removeFromParent());
}

/** Burst shape plus a vivid per-event tint; an absent color falls back to the burst's own default. */
interface EventBurst { kind: BurstKind; color?: number }
export const EVENT_BURSTS: Partial<Record<RaceEvent['type'], EventBurst>> = {
  pickup: { kind: 'use', color: 0x52f2ff },
  use: { kind: 'use', color: 0xffe45e },
  boost: { kind: 'boost', color: 0xff981f },
  auto_start: { kind: 'boost', color: 0x65e5ff },
  hit: { kind: 'hit' },
  block: { kind: 'shield', color: 0x4dffb8 },
  aura_start: { kind: 'shield', color: 0xff5ce6 },
};

interface KartVisual extends KartModelParts, KartCustomization {
  kartClass: KartClass;
  sparks: DriftSparkSystem;
  airTime: number;
  trickTime: number;
  hit: HitTracker;
  effects: KartEffectVisuals;
  speed: number;
  brakeUntil: number;
}

const EMPTY_WARMUP = [] as const;
const DUST_KINDS = ['surface', 'drift'] as const;

function uploadPrefix(attribute: THREE.BufferAttribute, count: number): void {
  if (typeof attribute.addUpdateRange === 'function') {
    attribute.clearUpdateRanges?.();
    attribute.addUpdateRange(0, count * attribute.itemSize);
  }
  attribute.needsUpdate = true;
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
  private environment: THREE.WebGLRenderTarget | null = null;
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
  private readonly boxCores: THREE.InstancedMesh<THREE.IcosahedronGeometry, THREE.MeshStandardMaterial>;
  private readonly boxRings: THREE.InstancedMesh;
  private readonly boltTrail: THREE.InstancedMesh;
  private readonly trailTint = new THREE.Color();
  private readonly trailSpark = { x: 0, z: 0, scale: 0 };
  private readonly wind = new SlipstreamVisuals();
  private readonly post: PostProcessPipeline;
  private qualityTier?: QualityTier;
  private shadowCadence: QualitySettings['shadowCadence'] = 1;
  private shadowFrame = 0;
  private readonly lights: DynamicLightPool;
  private trauma = 0;
  private readonly shake = { trauma: 0, pitch: 0, yaw: 0, roll: 0 };
  private impact = 0;
  private lightning = false;
  private superBoost = false;
  private readonly plasma = new KartPlasmaBatches(this.scene);
  private readonly itemBurst = new ItemBurstSystem(this.scene);
  private readonly boxAnims: BoxAnim[];
  private readonly activeEntities = new Set<number>();
  private readonly inferredRespawns = new Set<number>();
  private readonly entities = new Map<number, THREE.Mesh>();
  private dust: DustState;
  private readonly dustEmitters: DustEmitter[] = [];
  private readonly dustEmitterById: DustEmitter[] = [];
  private readonly dustMeshes: Record<'surface' | 'drift' | 'marks', THREE.InstancedMesh>;
  private dustWarmed = false;
  /** Time-attack ghost: a translucent copy of kart 0's body, outside the roster, minimap and shadows. */
  private ghost: { root: THREE.Group; body: THREE.Group; wheels: THREE.Object3D[] } | null = null;
  private readonly course: Course;
  private readonly atmosphere: AtmosphereSystem | null;
  private elapsed = 0;
  private resultsOrbit = 0;
  private cameraReady = false;
  private rearView = false;
  private prevRearView = false;
  private lastMode = '';
  private lastFocusId?: number;
  private readonly speedLines: SpeedLines;
  /** Kept so prefers-reduced-motion changes mid-race are followed; the listener is removed in dispose(). */
  private readonly motionQuery: MediaQueryList | undefined = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  private reducedMotion = this.motionQuery?.matches ?? false;
  private readonly onMotionChange = (event: { matches: boolean }): void => { this.reducedMotion = event.matches; };
  /** False when the WebGLRenderer was passed in; dispose() then leaves it (and its program cache) to the owner. */
  private owned: boolean;

  /** Pass `options.webgl` to reuse a live WebGLRenderer, so a rebuild hits its compiled-program cache. */
  constructor(private readonly canvas: HTMLCanvasElement, initial: RaceState, private readonly localKartId: number,
    options?: { webgl?: THREE.WebGLRenderer; custom?: KartCustomization; qualityTier?: QualityTier }) {
    this.track = getTrack(initial.trackId);
    const theme = themes[this.track.def.themeId];
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    this.owned = !options?.webgl;
    this.motionQuery?.addEventListener?.('change', this.onMotionChange);
    this.renderer = options?.webgl ?? new THREE.WebGLRenderer({ canvas, antialias: !mobile, powerPreference: 'high-performance' });
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.enabled = true;
    this.scene.fog = new THREE.Fog(theme.fog.color, theme.fog.near, theme.fog.far);
    const { hemisphere, sun } = theme.lighting;
    this.scene.add(new THREE.HemisphereLight(hemisphere.sky, hemisphere.ground, hemisphere.intensity));
    this.sun = new THREE.DirectionalLight(sun.color, sun.intensity);
    this.sun.castShadow = true;
    this.sun.position.set(...sun.position);
    this.sunOffset = new THREE.Vector3(...sun.offset);
    this.sun.shadow.mapSize.setScalar(1024);
    Object.assign(this.sun.shadow.camera, { left: -28, right: 28, top: 28, bottom: -28, near: 1, far: 230 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.035;
    this.scene.add(this.sun, this.sun.target, this.wind);
    this.lights = new DynamicLightPool(this.scene, theme);
    this.course = buildCourse(this.track, theme);
    this.scene.add(this.course.group);
    const cull = courseVisibility(this.course.group, this.sun, theme.fog.far);
    this.scene.onBeforeRender = () => {
      const { enabled, autoUpdate, needsUpdate } = this.renderer.shadowMap;
      cull(this.camera, enabled, enabled && (autoUpdate || needsUpdate));
    };
    this.setRoster(initial.karts, options?.custom);
    const cubeGeometry = new THREE.BoxGeometry(1.2, 1.2, 1.2);
    // Sized for the course, not this race: a time-attack race (no boxes) may build the renderer a later race reuses.
    const boxSlots = Math.max(initial.boxes.length, this.track.boxPoses.length);
    this.boxCubes = new THREE.InstancedMesh(cubeGeometry, new THREE.MeshPhysicalMaterial({
      color: 0x54edf9, transparent: true, opacity: 0.47, depthWrite: false,
      roughness: 0.12, metalness: 0.32, iridescence: 1, iridescenceIOR: 1.6,
      emissive: 0x1262bb, emissiveIntensity: 0.65,
    }), boxSlots);
    this.boxCores = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({
      color: 0xffed79, emissive: 0xffa818, emissiveIntensity: 2.2, roughness: 0.22, metalness: 0.28,
    }), boxSlots);
    this.boxRings = new THREE.InstancedMesh(new THREE.TorusGeometry(0.94, 0.075, 6, 20), new THREE.MeshStandardMaterial({
      color: 0xb6fff9, emissive: 0x18ffe7, emissiveIntensity: 1.3, metalness: 0.82, roughness: 0.17,
    }), boxSlots);
    this.boxAnims = Array.from({ length: boxSlots }, createBoxAnim);
    this.boxCubes.castShadow = true;
    for (const mesh of [this.boxCubes, this.boxCores, this.boxRings]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // The small set spans the course and bobs every frame; avoid stale instance bounds.
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
    // One instanced draw for every projectile tint, including the original bolt trail.
    this.boltTrail = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.29), new THREE.MeshBasicMaterial({
      toneMapped: false, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending,
    }), BOLT_TRAIL_COUNT * 16);
    this.boltTrail.count = 0;
    this.boltTrail.frustumCulled = false;
    this.boltTrail.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.boltTrail.setColorAt(0, this.trailTint);
    this.boltTrail.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.boltTrail);
    this.speedLines = new SpeedLines(canvas);
    this.dust = createDustState(initial.tick);
    const smokeMap = softParticleMap();
    const makePool = (name: string, capacity: number, color: number, marks = false) => {
      const geometry = marks ? new THREE.PlaneGeometry(0.26, 0.7).rotateX(-Math.PI / 2) : new THREE.PlaneGeometry(1.45, 1.45);
      const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({
        color, map: marks ? null : smokeMap, transparent: true, depthWrite: false, opacity: marks ? 0.32 : 0.28,
        polygonOffset: marks, polygonOffsetFactor: marks ? -1 : 0, polygonOffsetUnits: marks ? -1 : 0,
      }), capacity);
      enableInstanceOpacity(mesh.material);
      geometry.setAttribute('instanceOpacity', new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1)
        .setUsage(THREE.DynamicDrawUsage));
      if (!marks) {
        mesh.setColorAt(0, this.trailTint);
        mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      }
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
    this.post = new PostProcessPipeline(this.renderer, this.scene, this.camera, mobile);
    this.setQualityTier(options?.qualityTier ?? 0);
    try {
      this.environment = courseLighting(this.renderer, this.scene, theme);
      configureOutput(this.renderer, theme);
      this.renderer.setClearColor(theme.colors.sky);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** Apply solo cosmetics only to the local slot. Online rosters restore slot numbers and stock rims. */
  setRoster(karts: readonly { color: number; kartClass?: KartClass | undefined }[], custom?: KartCustomization): void {
    karts.forEach((kart, id) => {
      const local = id === this.localKartId ? custom : undefined;
      this.ensureKartVisual(id, local?.color ?? kart.color, kart.kartClass ?? 'balanced',
        local?.number ?? id + 1, local?.rimColor ?? DEFAULT_KART_CUSTOM.rimColor);
    });
    this.kartVisuals.forEach((visual, id) => { visual.root.visible = id < karts.length; });
  }

  setQualityTier(tier: QualityTier): void {
    if (this.qualityTier === tier) return;
    const settings = QUALITY_SETTINGS[tier];
    this.qualityTier = tier;
    this.post.setBloomEnabled(settings.bloom);
    this.shadowCadence = settings.shadowCadence;
    this.shadowFrame = 0;
    this.renderer.shadowMap.autoUpdate = this.shadowCadence === 1;
    this.renderer.shadowMap.needsUpdate = false;
    this.resize();
  }

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    const settings = QUALITY_SETTINGS[this.qualityTier ?? 0];
    const pixelRatio = Math.min(window.devicePixelRatio || 1, mobile ? settings.dprCapMobile : settings.dprCapDesktop);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.speedLines.resize(w, h);
    this.post.resize(w, h, settings.composerScale);
  }

  private buildKart(id: number, color: number, kartClass: KartClass, number: number, rimColor: number): KartVisual {
    const parts = buildKartModel({ color, kartClass, number, rimColor, compact: id !== this.localKartId });
    const sparks = new DriftSparkSystem();
    parts.root.add(sparks);
    const effects = attachKartEffects(parts.root);
    parts.body.add(effects.flame);
    this.plasma.register(effects);
    return { ...parts, color, number, rimColor, kartClass, sparks, hit: createHitTracker(), effects,
      airTime: 0, trickTime: 0, speed: 0, brakeUntil: -Infinity };
  }

  private ensureKartVisual(id: number, color: number, kartClass: KartClass,
    number = this.kartVisuals[id]?.number ?? id + 1,
    rimColor = this.kartVisuals[id]?.rimColor ?? DEFAULT_KART_CUSTOM.rimColor): KartVisual {
    const old = this.kartVisuals[id];
    if (old?.kartClass === kartClass && old.color === color && old.number === number && old.rimColor === rimColor) return old;
    const visual = this.buildKart(id, color, kartClass, number, rimColor);
    if (old) {
      old.root.removeFromParent();
      detachSharedItemMeshes(old.root);
      // The cone and exhaust geometries are shared; the two flame materials belong to this kart.
      old.effects.flame.removeFromParent();
      old.effects.flame.material.dispose();
      old.effects.flameCore.material.dispose();
      // The tread atlas is still in use by every other kart and its replacement.
      for (const wheel of old.wheels) (wheel.material as THREE.MeshStandardMaterial).map = null;
      disposeObjectTree(old.root);
    }
    this.kartVisuals[id] = visual;
    this.scene.add(visual.root);
    if (id === 0 && this.ghost) {
      const oldGhost = this.ghost;
      this.setGhost(false);
      this.setGhost(true);
      // updateGhost may already have positioned this frame's ghost before update().
      const ghost = this.ghost!;
      ghost.root.position.copy(oldGhost.root.position);
      ghost.root.rotation.copy(oldGhost.root.rotation);
      ghost.root.visible = oldGhost.root.visible;
      ghost.body.position.copy(oldGhost.body.position);
      ghost.body.rotation.copy(oldGhost.body.rotation);
      ghost.wheels.forEach((wheel, index) => wheel.rotation.copy(oldGhost.wheels[index].rotation));
    }
    return visual;
  }

  setRearView(active: boolean): void {
    this.rearView = active;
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
    // Exhaust follows the chassis, but a ghost only copies the model.
    body.remove(body.children[source.body.children.indexOf(source.effects.flame)]);
    const wheels = source.wheels.map((wheel) => body.children[source.body.children.indexOf(wheel)]);
    const ghostMaterial = new THREE.MeshStandardMaterial({ color: 0x9cddff, roughness: 0.8, map: null,
      transparent: true, opacity: 0.38, depthWrite: false });
    body.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      // The ghost owns its geometry and uses a single texture-free tint.
      object.geometry = object.geometry.clone();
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
   * `respawned`: all pose cuts since the prior frame, defaulting to this tick's events.
   * `events`: new one-shot events since the previous draw, never reused on interpolated frames.
   * An event array alone may also be supplied as the sixth argument.
   */
  update(state: RaceState, previous: RenderSnapshot, alpha: number, dt: number, mode: 'title' | 'garage' | 'lobby' | 'race' | 'results',
    respawnedOrEvents?: ReadonlySet<number> | readonly RaceEvent[], frameEvents: readonly RaceEvent[] = [],
    replay?: { mode: ReplayCameraMode; focusKartId: number; cut?: boolean }, aliveIds?: ReadonlySet<number>): void {
    const focusId = replay?.focusKartId ?? this.localKartId;
    const player = state.karts.find(kart => kart.id === focusId);
    const explicitCuts = respawnedOrEvents && 'has' in respawnedOrEvents;
    const events = explicitCuts ? frameEvents : respawnedOrEvents ?? frameEvents;
    const respawned = explicitCuts ? respawnedOrEvents
      : respawnedKarts(events.length ? events : state.events, this.inferredRespawns);
    if (state.trackId !== this.track.def.id) {
      throw new RangeError(`Renderer course ${this.track.def.id} does not match race course ${state.trackId}; recreate GameRenderer`);
    }
    this.elapsed += dt;
    this.course.update(state.time, this.reducedMotion, this.elapsed);
    this.wind.count = 0;
    this.plasma.clear();
    const view = replay ? `replay-${replay.mode}-${focusId}` : mode;
    const modeChanged = view !== this.lastMode || replay?.cut;
    if (modeChanged) { this.cameraReady = false; this.lastMode = view; this.resultsOrbit = 0; }
    const focusChanged = focusId !== this.lastFocusId;
    this.lastFocusId = focusId;
    if (replay?.cut) {
      // A seek must not leave particles, skid marks or a half-respawned box at the new time.
      this.itemBurst.clear();
      this.dust = createDustState(state.tick);
      state.boxes.forEach((box, i) => {
        this.boxAnims[i] = box.respawnTime > 0 ? { scale: 0, grow: 0 } : createBoxAnim();
      });
    }
    const driving = mode === 'race' && state.phase === 'racing';
    if (replay?.cut || focusChanged) this.superBoost = false;
    if (replay?.cut || focusChanged || !driving || this.reducedMotion || respawned.has(focusId)) {
      this.trauma = this.impact = 0;
      this.lightning = false;
    }
    let focusPitch = 0;
    for (const kart of state.karts) {
      const visual = this.ensureKartVisual(kart.id, kart.color, kart.kartClass ?? 'balanced');
      visual.root.visible = mode === 'garage' ? kart.id === this.localKartId
        : !aliveIds || aliveIds.has(kart.id) || (mode === 'results' && !replay && kart.id === this.localKartId);
      if (!visual.root.visible) continue;
      const fell = respawned.has(kart.id);
      const prev = fell ? kart : previous.karts[kart.id] ?? kart;
      visual.root.position.set(mix(prev.x, kart.x, alpha), mix(prev.y, kart.y, alpha), mix(prev.z, kart.z, alpha));
      visual.root.rotation.y = angleMix(prev.heading, kart.heading, alpha);
      visual.root.rotation.z = kartRotationZ(this.track, kart.trackDistance);
      const p = sampleTrack(this.track, kart.trackDistance);
      const next = sampleTrack(this.track, kart.trackDistance + 1);
      const slope = (next.y - p.y) * Math.cos(kart.heading - Math.atan2(p.tx, p.tz));
      const pitch = Math.atan(slope);
      if (replay && kart.id === focusId) focusPitch = pitch;
      visual.body.rotation.x = -pitch + trickPitchAngle(kart.trickAnimTime, TRICK_ANIM_DURATION, this.reducedMotion);
      visual.body.rotation.z = -kart.steer * Math.min(kart.speed / 32, 1) * 0.075;
      visual.body.position.y = kart.hopTime > 0 ? Math.sin(Math.min(1, kart.hopTime / 0.35) * Math.PI) * 0.48 : 0;
      if (kart.spinTime > 0) visual.body.rotation.y = kart.spinTime * 14;
      else visual.body.rotation.y = kart.driftTime > 0 ? kart.driftDirection * 0.19 : 0;
      for (const wheel of visual.wheels) wheel.rotation.x += kart.speed * dt / 0.43;
      const wheelYaw = frontWheelYaw(kart.steer);
      for (const index of FRONT_WHEEL_INDICES) visual.wheels[index]!.rotation.y = wheelYaw;
      const sinceHit = hitElapsed(visual.hit, kart.spinTime, fell, this.elapsed);
      visual.sparks.update(driving && !fell ? kart.driftTime : 0, kart.speed, this.elapsed, sinceHit, this.reducedMotion);
      if (driving && !fell && !this.reducedMotion && !replay?.cut) {
        if (visual.airTime > 0.18 && kart.airTime === 0) {
          this.itemBurst.spawn('landing', kart.x, kart.y + 0.13, kart.z);
          if (kart.id === focusId && visual.airTime > 0.25) this.kick('landing');
        }
        if (kart.trickAnimTime > visual.trickTime) this.itemBurst.spawn('trick', kart.x, kart.y + 0.8, kart.z);
      }
      visual.airTime = driving ? kart.airTime : 0;
      visual.trickTime = kart.trickAnimTime;
      // Countdown reuses boostTime/auraTime for other meanings: flame and aura only render while racing.
      const effectsKart = racingEffectsKart(kart, state.phase);
      updateKartEffects(visual.effects, effectsKart, this.elapsed, state.time, this.reducedMotion, sinceHit);
      this.plasma.add(visual.effects);
      if (driving) this.wind.submit(visual.root, kart.slipstreamTime, this.elapsed, this.reducedMotion);
      // Hold the light briefly so frames between simulation ticks don't flicker.
      if (fell || replay?.cut || state.phase !== 'racing') visual.brakeUntil = -Infinity;
      else if (visual.speed - kart.speed > 0.15) visual.brakeUntil = this.elapsed + 0.12;
      visual.speed = kart.speed;
      updateKartModelMotion(visual, { steer: kart.steer, speed: kart.speed,
        braking: this.elapsed < visual.brakeUntil, drifting: kart.driftTime > 0,
        boosting: effectsKart.boostTime > 0 || effectsKart.effects.autoTime > 0, reducedMotion: this.reducedMotion });
    }
    if (mode === 'race') {
      this.spawnItemBursts(state, events, player);
    } else if (modeChanged) {
      this.itemBurst.clear();
    }
    this.itemBurst.setHDR(this.post.enabled && !this.reducedMotion);
    this.itemBurst.update(dt, this.reducedMotion);
    this.boxCores.material.emissiveIntensity = 2.2 + (this.reducedMotion ? 0 : 0.8 * Math.sin(this.elapsed * Math.PI * 4));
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
      t3.rotation.set(1.1, t * 1.5 + i, 0, 'YXZ');
      t3.updateMatrix();
      this.boxRings.setMatrixAt(i, t3.matrix);
      t3.rotation.set(0, -t * 2 + i, 0, 'XYZ');
      t3.scale.setScalar(presence * boxCoreRadius(this.elapsed + i * 0.17, this.reducedMotion));
      t3.updateMatrix();
      this.boxCores.setMatrixAt(i, t3.matrix);
    });
    this.boxCubes.count = this.boxCores.count = this.boxRings.count = Math.min(state.boxes.length, this.boxCubes.instanceMatrix.count);
    this.boxCubes.instanceMatrix.needsUpdate = true;
    this.boxCores.instanceMatrix.needsUpdate = true;
    this.boxRings.instanceMatrix.needsUpdate = true;
    const active = this.activeEntities;
    active.clear();
    const projectileCount = state.projectiles.length;
    const entityCount = projectileCount + state.traps.length;
    for (let i = 0; i < entityCount; i++) {
      const item = i < projectileCount ? state.projectiles[i] : state.traps[i - projectileCount];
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
      const tint = projectileTrailColor(item.kind);
      if (tint === null) continue;
      const mesh = this.entities.get(item.id)!;
      const heading = angleMix(previous.entities.get(item.id)?.heading ?? item.heading, item.heading, alpha);
      for (let k = 0; k < BOLT_TRAIL_COUNT && trail < this.boltTrail.instanceMatrix.count; k++, trail++) {
        const spark = projectileTrailSpark(item.kind, heading, k, this.trailSpark);
        const wave = this.reducedMotion ? 0 : Math.sin(this.elapsed * 23 - k * 1.4);
        const size = spark.scale * (1 + wave * 0.12);
        this.transform.position.set(mesh.position.x + spark.x, mesh.position.y + wave * k * 0.035, mesh.position.z + spark.z);
        this.transform.rotation.set(0, heading, k + wave, 'XYZ');
        this.transform.scale.set(size, size, size * (1.85 + wave * 0.24));
        this.trailTint.setHex(tint).multiplyScalar(1.65 - k * 0.16);
        this.transform.updateMatrix();
        this.boltTrail.setMatrixAt(trail, this.transform.matrix);
        this.boltTrail.setColorAt(trail, this.trailTint);
      }
    }
    this.boltTrail.count = trail;
    if (trail) {
      this.boltTrail.instanceMatrix.needsUpdate = true;
      this.boltTrail.instanceColor!.needsUpdate = true;
    }
    for (const [id, mesh] of this.entities) if (!active.has(id)) {
      this.scene.remove(mesh);
      this.entities.delete(id);
    }
    const playerVisual = player ? this.kartVisuals[focusId] : undefined;
    const lookingBack = mode === 'race' && this.rearView && !replay && !!playerVisual;
    const resultsHero = mode === 'results' && !replay && !!playerVisual;
    let chaseStation: number | null = null;
    let shotFov: number | undefined;
    if (mode === 'garage' && playerVisual) {
      const { position: p, rotation } = playerVisual.root;
      const heading = rotation.y + THREE.MathUtils.degToRad(42) + (this.reducedMotion ? 0 : this.elapsed * 0.45);
      this.desiredCamera.set(p.x + Math.sin(heading) * 4.1, p.y + 1.48, p.z + Math.cos(heading) * 4.1);
      this.desiredTarget.set(p.x, p.y + 0.78, p.z);
      shotFov = 40;
    } else if (replay && replay.mode !== 'chase' && player && playerVisual) {
      const { position, rotation } = playerVisual.root;
      const roadY = surfaceHeightAt(this.track, player.trackDistance, player.lateralOffset);
      const shot = computeReplayCamera(replay.mode, this.track, position, rotation.y,
        focusPitch, player.trackDistance, roadY);
      this.desiredCamera.copy(shot.position);
      this.desiredTarget.copy(shot.target);
      shotFov = shot.fov;
    } else if (resultsHero && player) {
      const { position: p, rotation } = playerVisual.root;
      if (this.reducedMotion) this.resultsOrbit = 0;
      else if (!modeChanged) this.resultsOrbit = (this.resultsOrbit + dt * 0.32) % (2 * Math.PI);
      const heading = rotation.y + THREE.MathUtils.degToRad(32) + this.resultsOrbit;
      const dx = Math.sin(heading) * 6.2, dz = Math.cos(heading) * 6.2;
      const here = sampleTrack(this.track, player.trackDistance);
      const station = player.trackDistance + dx * here.tx + dz * here.tz;
      const y = chaseCameraFloor(this.track, p.x + dx, p.y + 2.35, p.z + dz, station);
      this.desiredCamera.set(p.x + dx, y, p.z + dz);
      this.desiredTarget.set(p.x + Math.sin(rotation.y) * 0.35, p.y + 0.95, p.z + Math.cos(rotation.y) * 0.35);
      shotFov = 48;
    } else if (mode === 'title' && playerVisual) {
      // Keep the selected model clear of the title controls, not at the back of the wide lobby shot.
      const p = playerVisual.root.position;
      const heading = playerVisual.root.rotation.y + (this.reducedMotion ? 0 : Math.sin(this.elapsed * 0.45) * 0.15);
      const s = Math.sin(heading), c = Math.cos(heading);
      this.desiredCamera.set(p.x - s * 9 - c * 7, p.y + 6.7, p.z - c * 9 + s * 7);
      this.desiredTarget.set(p.x + s * 2 + c * 2.4, p.y + 1.1, p.z + c * 2 - s * 2.4);
    } else if (mode === 'lobby' || !player || !playerVisual) {
      const p = sampleTrack(this.track, this.track.length - 8);
      const orbit = this.reducedMotion ? 0 : Math.sin(this.elapsed * 0.08) * 0.12;
      const heading = Math.atan2(p.tx, p.tz) + orbit;
      this.desiredCamera.set(p.x - Math.sin(heading) * 30 - p.nx * 19, p.y + 18, p.z - Math.cos(heading) * 30 - p.nz * 19);
      this.desiredTarget.set(p.x + p.tx * 15 + p.nx * 8, p.y + 1.5, p.z + p.tz * 15 + p.nz * 8);
    } else {
      const playerPosition = playerVisual.root.position;
      // A respawn cuts the camera too. A rendered jump beyond any frame's travel also cuts (backstop
      // for a caller that lost the event), instead of sweeping across the gap.
      if (lookingBack !== this.prevRearView || respawned.has(focusId)
        || playerPosition.distanceTo(this.lastPlayerPosition) > TELEPORT_DISTANCE) {
        this.cameraReady = false;
      }
      this.lastPlayerPosition.copy(playerPosition);
      const heading = playerVisual.root.rotation.y;
      const swing = this.reducedMotion ? 0 : player.driftDirection * Math.min(player.driftTime, 1) * 1.1;
      const distance = this.reducedMotion ? 10 : 9.5 + Math.max(0, player.speed - 20) * 0.055;
      const direction = lookingBack ? -1 : 1;
      const s = Math.sin(heading), c = Math.cos(heading);
      const cameraX = playerPosition.x - direction * s * distance + direction * c * swing;
      const cameraZ = playerPosition.z - direction * c * distance - direction * s * swing;
      this.desiredCamera.set(cameraX, chaseCameraY(this.track, cameraX, cameraZ, playerPosition.y, player.trackDistance), cameraZ);
      const here = sampleTrack(this.track, player.trackDistance);
      if (!lookingBack) {
        const ahead = sampleTrack(this.track, player.trackDistance + LOOK_AHEAD_DISTANCE);
        const alignment = s * here.tx + c * here.tz;
        const lookTarget = lookAheadOffset(trackTurn(here.tx, here.tz, ahead.tx, ahead.tz), this.reducedMotion, alignment);
        // +lateral along the track itself is (tz, -tx): (cos h, -sin h) with (sin h, cos h) = (tx, tz).
        const blend = this.cameraReady ? 1 - Math.exp(-dt * 3) : 1;
        this.lookAhead.x += (lookTarget * here.tz - this.lookAhead.x) * blend;
        this.lookAhead.z += (-lookTarget * here.tx - this.lookAhead.z) * blend;
      }
      const roadY = rollAt(this.track, player.trackDistance) === 0 ? here.y
        : surfaceHeightAt(this.track, player.trackDistance, player.lateralOffset);
      this.desiredTarget.set(playerPosition.x + direction * s * 6 + (lookingBack ? 0 : this.lookAhead.x),
        lookTargetY(this.track, playerPosition.y, roadY, player.airTime > 0),
        playerPosition.z + direction * c * 6 + (lookingBack ? 0 : this.lookAhead.z));
      chaseStation = player.trackDistance;
    }
    this.prevRearView = lookingBack;
    const follow = this.cameraReady && shotFov === undefined ? 1 - Math.exp(-dt * CAMERA_FOLLOW_RATE) : 1;
    if (follow === 1) this.camera.position.copy(this.desiredCamera);
    else this.camera.position.lerp(this.desiredCamera, follow);
    if (chaseStation !== null && playerVisual) {
      // The signed offset places the floor hint ahead of or behind the kart along the track.
      const kart = playerVisual.root.position, camera = this.camera.position;
      const heading = playerVisual.root.rotation.y;
      const along = (kart.x - camera.x) * Math.sin(heading) + (kart.z - camera.z) * Math.cos(heading);
      const here = sampleTrack(this.track, chaseStation);
      const alignment = Math.sin(heading) * here.tx + Math.cos(heading) * here.tz;
      camera.y = chaseCameraFloor(this.track, camera.x, camera.y, camera.z, chaseStation - along * alignment);
    }
    if (follow === 1) this.cameraTarget.copy(this.desiredTarget);
    else this.cameraTarget.lerp(this.desiredTarget, follow);
    this.camera.lookAt(this.cameraTarget);
    this.cameraReady = true;
    const kicking = chaseStation !== null && player;
    const fov = shotFov ?? (kicking
      ? boostFov(replay && modeChanged ? BASE_FOV : this.camera.fov, { boostTime: player.boostTime, phase: state.phase, reducedMotion: this.reducedMotion }, dt)
      : BASE_FOV);
    // Fit the whole kart even when the preview is narrower than the car is long.
    const aspect = this.camera.aspect;
    // Match the responsive results card breakpoints in finish.css.
    const height = this.canvas.clientHeight || window.innerHeight || 0;
    const sideBySide = aspect >= 1.2 && height >= 481;
    const shortLandscape = aspect > 1 && height > 0 && height <= 480;
    const zoom = mode === 'garage' ? Math.min(1, aspect / 1.55)
      : resultsHero && !sideBySide && !shortLandscape ? Math.min(0.85, aspect / 0.74) : 1;
    if (fov !== this.camera.fov || zoom !== this.camera.zoom) {
      this.camera.fov = fov;
      this.camera.zoom = zoom;
      this.camera.updateProjectionMatrix();
    }
    if (resultsHero && aspect > 0 && !shortLandscape) {
      const x = sideBySide ? aspect / 4 : 0;
      const y = sideBySide ? 0 : 0.22;
      const view = this.camera.view;
      if (!view?.enabled || view.width !== aspect || view.offsetX !== x || view.offsetY !== y) {
        this.camera.setViewOffset(aspect, 1, x, y, aspect, 1);
      }
    } else if (this.camera.view?.enabled) this.camera.clearViewOffset();
    const boost = !!(driving && player && player.boostTime > 0);
    if (!boost) this.superBoost = false;
    const auto = this.superBoost || !!(driving && player && player.effects.autoTime > 0);
    this.lights.update(playerVisual?.root, boost, auto, driving && player ? player.driftTime : 0, dt, this.reducedMotion);
    const shake = cameraShake(this.trauma, this.elapsed, dt, this.reducedMotion || !kicking, this.lightning, this.shake);
    this.trauma = shake.trauma;
    if (!this.trauma) this.lightning = false;
    // lookAt rebuilds orientation each frame, so impulses never enter follow smoothing.
    if (shake.pitch || shake.yaw || shake.roll) {
      this.camera.rotateX(shake.pitch);
      this.camera.rotateY(shake.yaw);
      this.camera.rotateZ(shake.roll);
    }
    this.updateDust(state, respawned, aliveIds);
    const opacity = !replay && !lookingBack && kicking && driving ? slipstreamLineOpacity(
      speedLineOpacity(player.speed, auto ? 1 : player.boostTime, this.reducedMotion), player.slipstreamTime, this.reducedMotion) : 0;
    this.speedLines.update(opacity, auto ? 'auto' : boost ? 'boost' : player && player.slipstreamTime > 0 ? 'slipstream' : 'normal', dt);
    this.course.sky.position.copy(this.camera.position);
    // Without a local kart (spectating, roster mismatch) the sun follows the camera target instead.
    const sunAnchor = playerVisual ? playerVisual.root.position : this.cameraTarget;
    this.sun.position.copy(sunAnchor).add(this.sunOffset);
    this.sun.target.position.copy(sunAnchor);
    this.atmosphere?.update(sunAnchor, this.elapsed, windAt(this.track, state.time), this.reducedMotion);
    // Warm the driving looks before the first drift or boost.
    const drivingWarmup = this.dustWarmed ? EMPTY_WARMUP : this.kartVisuals.slice(0, 1)
      .flatMap(visual => [visual.sparks, visual.effects.flame])
      .map(mesh => ({ mesh, visible: mesh.visible, culled: mesh.frustumCulled, scale: mesh.scale.clone() }));
    for (const { mesh } of drivingWarmup) {
      mesh.visible = true;
      mesh.frustumCulled = false;
      mesh.scale.setScalar(0);
    }
    // The first course frame submits all three pools, even with no particles yet. Zero scale
    // prevents visible pixels; count=1 and disabled culling ensure an actual shader compilation.
    const warmingPools = this.dustWarmed ? EMPTY_WARMUP : [...Object.values(this.dustMeshes), this.boltTrail].filter(mesh => mesh.count === 0);
    if (warmingPools.length) {
      this.transform.scale.setScalar(0);
      this.transform.updateMatrix();
      for (const mesh of warmingPools) {
        mesh.count = 1;
        mesh.setMatrixAt(0, this.transform.matrix);
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
    // Every vertex-colored PBR item look is drawn once per WebGLRenderer,
    // invisibly, so its first in-race appearance never compiles a program.
    const itemWarmup = itemLooksWarmed.has(this.renderer) ? EMPTY_WARMUP : createWarmupMeshes();
    itemLooksWarmed.add(this.renderer);
    if (itemWarmup.length) this.scene.add(...itemWarmup);
    if (this.shadowCadence > 1) {
      this.renderer.shadowMap.needsUpdate = !!modeChanged || this.shadowFrame === 0;
      this.shadowFrame = (this.shadowFrame + 1) % this.shadowCadence;
    }
    this.post.render(dt, boost || auto ? 1 : 0, this.impact, this.reducedMotion);
    this.impact = Math.max(0, this.impact - dt * 5);
    itemWarmup.forEach(mesh => mesh.removeFromParent());
    for (const { mesh, visible, culled, scale } of drivingWarmup) {
      mesh.visible = visible;
      mesh.frustumCulled = culled;
      mesh.scale.copy(scale);
    }
    for (const mesh of warmingPools) mesh.count = 0;
    this.dustWarmed = true;
  }

  capturePhoto(renderFn?: () => void, mirrored = false): string | null {
    try {
      // Read synchronously before the browser discards the drawing buffer.
      if (renderFn) renderFn();
      else this.post.render(0, 0, this.impact, this.reducedMotion);
      let image = this.renderer.domElement;
      if (mirrored) {
        const copy = document.createElement('canvas');
        copy.width = image.width;
        copy.height = image.height;
        const ctx = copy.getContext('2d');
        if (!ctx) return null;
        ctx.setTransform(-1, 0, 0, 1, image.width, 0);
        ctx.drawImage(image, 0, 0);
        image = copy;
      }
      const png = image.toDataURL('image/png');
      return png.startsWith('data:image/png') ? png : null;
    } catch {
      return null;
    }
  }

  private kick(kind: Impulse, distance = 0) {
    if (this.reducedMotion) return;
    this.trauma = addTrauma(this.trauma, kind, distance);
    if (kind === 'storm') this.lightning = true;
    if (kind === 'storm' || kind === 'hit' || kind === 'explosion') {
      this.impact = Math.max(this.impact, addTrauma(0, kind, distance));
    }
  }

  private spawnItemBursts(state: RaceState, events: readonly RaceEvent[], player: KartState | undefined): void {
    for (const event of events) {
      if (event.type === 'storm') {
        this.kick('storm');
        const targets = event.value ?? 0;
        const strike = player && (targets & (1 << player.id)) ? player
          : state.karts.find(kart => targets & (1 << kart.id)) ?? player;
        if (strike) this.lights.flash('storm', strike.x, strike.y + 1, strike.z);
        for (const kart of state.karts) {
          if (targets & (1 << kart.id)) this.itemBurst.spawn('zap', kart.x, kart.y + 0.25, kart.z, undefined, kart.heading);
        }
        continue;
      }
      if (event.type === 'explode' && event.x !== undefined && event.z !== undefined) {
        // The event carries world XZ, not height. A hit recipient disambiguates stacked road decks.
        const target = state.karts.find(kart => (event.value ?? 0) & (1 << kart.id));
        const p = projectToTrack(this.track, event.x, event.z, target?.trackDistance, target?.y);
        const y = surfaceHeightAt(this.track, p.distance, p.offset);
        this.lights.flash('explosion', event.x, y + 1.1, event.z);
        if (player) this.kick('explosion', Math.hypot(event.x - player.x, y - player.y, event.z - player.z));
        this.itemBurst.spawn('explosion', event.x, y + 0.7, event.z);
        continue;
      }
      const burst = EVENT_BURSTS[event.type];
      const kart = state.karts[event.kartId];
      if (!burst || !kart) continue;
      const { kind } = burst;
      if (kind === 'hit') {
        this.lights.flash('hit', kart.x, kart.y + 1, kart.z);
        if (kart === player) this.kick('hit');
      }
      if (kind === 'boost') {
        if (kart === player) {
          this.superBoost = (event.value ?? 0) >= 3;
          this.kick('boost');
          this.lights.flash(this.superBoost || event.type === 'auto_start' ? 'auto' : 'boost',
            kart.x - Math.sin(kart.heading) * 1.8, kart.y + 0.8, kart.z - Math.cos(kart.heading) * 1.8);
        }
        this.itemBurst.spawn(kind, kart.x - Math.sin(kart.heading) * 1.4, kart.y + 0.55,
          kart.z - Math.cos(kart.heading) * 1.4, (event.value ?? 0) >= 3 ? 0x65e5ff : burst.color, kart.heading);
      } else {
        this.itemBurst.spawn(kind, kart.x, kart.y + 0.8, kart.z, burst.color, kart.heading);
      }
    }
  }

  private updateDust(state: RaceState, respawned: ReadonlySet<number>, aliveIds?: ReadonlySet<number>): void {
    const transform = this.dustTransform;
    if (state.tick !== this.dust.tick) {
      const emitters = this.dustEmitters;
      emitters.length = 0;
      if (state.phase === 'racing') {
        for (const kart of state.karts) {
          if (respawned.has(kart.id) || (aliveIds && !aliveIds.has(kart.id))) continue;
          const here = sampleTrack(this.track, kart.trackDistance);
          const ahead = sampleTrack(this.track, kart.trackDistance + 1);
          const emitter = this.dustEmitterById[kart.id] ??= {
            id: kart.id, x: 0, y: 0, z: 0, heading: 0, speed: 0, airTime: 0, driftTime: 0,
            grass: false, dirt: false, pitch: 0, roll: 0,
          };
          emitter.x = kart.x;
          emitter.y = kart.y;
          emitter.z = kart.z;
          emitter.heading = kart.heading;
          emitter.speed = kart.speed;
          emitter.airTime = kart.airTime;
          emitter.driftTime = kart.driftTime;
          emitter.grass = Math.abs(kart.lateralOffset) > widthAt(this.track, kart.trackDistance).roadHalfWidth;
          emitter.dirt = surfaceAt(this.track, kart.trackDistance, kart.lateralOffset) === 'dirt';
          emitter.pitch = -Math.atan((ahead.y - here.y) * Math.cos(kart.heading - Math.atan2(here.tx, here.tz)));
          emitter.roll = kartRotationZ(this.track, kart.trackDistance);
          emitters.push(emitter);
        }
      }
      this.dust = updateDust(this.dust, state.tick, emitters, this.localKartId);
    }
    for (const kind of DUST_KINDS) {
      const mesh = this.dustMeshes[kind];
      let count = 0;
      const alpha = mesh.geometry.getAttribute('instanceOpacity') as THREE.BufferAttribute;
      for (const particle of this.dust[kind].slots) {
        if (!particle) continue;
        const age = (state.tick - particle.born) * FIXED_DT;
        transform.position.set(particle.x + particle.vx * age, particle.y + 0.9 * age, particle.z + particle.vz * age);
        transform.quaternion.copy(this.camera.quaternion);
        alpha.setX(count, (1 - age / DUST_LIFETIME) ** 2 * (this.reducedMotion ? 0.6 : 1.6));
        mesh.setColorAt(count, this.trailTint.setHex(particle.tint));
        transform.scale.setScalar(dustScale(age));
        transform.updateMatrix();
        mesh.setMatrixAt(count++, transform.matrix);
      }
      mesh.count = count;
      if (count) {
        uploadPrefix(mesh.instanceColor!, count);
        uploadPrefix(alpha, count);
        uploadPrefix(mesh.instanceMatrix, count);
      }
    }
    const mesh = this.dustMeshes.marks;
    const alpha = mesh.geometry.getAttribute('instanceOpacity') as THREE.BufferAttribute;
    let count = 0;
    const { slots, next } = this.dust.marks;
    for (let i = 0; i < slots.length; i++) {
      const mark = slots[i];
      if (!mark) continue;
      transform.position.set(mark.x, mark.y, mark.z);
      transform.rotation.set(mark.pitch, mark.heading, mark.roll, 'YXZ');
      const fade = markFade((state.tick - mark.born) * FIXED_DT, (i - next + slots.length) % slots.length + 1);
      if (!fade) continue;
      alpha.setX(count, fade);
      transform.scale.set(0.65 + fade * 0.35, 1, 1);
      transform.updateMatrix();
      mesh.setMatrixAt(count++, transform.matrix);
    }
    mesh.count = count;
    if (count) {
      uploadPrefix(alpha, count);
      uploadPrefix(mesh.instanceMatrix, count);
    }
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

  /** Three normally resets its counters after shadow rendering. Profile a
   * complete frame without changing the shared renderer's reset policy. */
  measureFullFrame(draw: () => void) {
    const { info } = this.renderer;
    const previous = info.autoReset;
    try {
      info.autoReset = false;
      info.reset();
      draw();
      return { drawCalls: info.render.calls, triangles: info.render.triangles };
    } finally {
      info.autoReset = previous;
    }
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
   * - Both additive aura rings detach together via the sharedItem flag.
   * - Flame and exhaust geometry only; disposing it is harmless (re-uploaded on next use), so the
   *   kart flame mesh is disposed with the tree as before.
   */
  disposeScene(): void {
    this.scene.onBeforeRender = THREE.Scene.prototype.onBeforeRender;
    this.scene.environment = null;
    this.environment?.dispose();
    this.environment = null;
    this.motionQuery?.removeEventListener?.('change', this.onMotionChange);
    this.post.dispose();
    this.itemBurst.dispose();
    detachSharedItemMeshes(this.scene);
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
