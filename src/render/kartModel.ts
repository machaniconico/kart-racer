import { DEFAULT_KART_CUSTOM } from './kartCustom';
import * as THREE from 'three';
import { bake, tint } from './geometryBatch';
import { isKartClass, type KartClass } from '../sim/kartClasses';

export interface KartModelParts {
  root: THREE.Group;
  body: THREE.Group;
  wheels: THREE.Mesh[];
  paint: THREE.MeshStandardMaterial;
  tailLight: THREE.MeshStandardMaterial;
  exhaustCore: THREE.MeshStandardMaterial;
  driverHead: THREE.Group;
  steeringWheel: THREE.Object3D;
}

interface KartModelOptions {
  color: number;
  kartClass?: KartClass;
  number?: number;
  rimColor?: number;
  compact?: boolean;
}

type Point = readonly [number, number, number];
type PlanPoint = readonly [number, number];

const PROFILES = {
  balanced: { tip: 1.97, chin: 0.34, pod: 0.86, wing: 1.00, wingY: 1.24, pipe: 0.12, rear: 0.43, rearWidth: 0.37 },
  speed: { tip: 2.19, chin: 0.22, pod: 0.82, wing: 1.33, wingY: 1.03, pipe: 0.175, rear: 0.43, rearWidth: 0.39 },
  accel: { tip: 1.82, chin: 0.41, pod: 0.91, wing: 0.93, wingY: 1.21, pipe: 0.13, rear: 0.51, rearWidth: 0.52 },
  handling: { tip: 1.96, chin: 0.35, pod: 0.88, wing: 1.44, wingY: 1.52, pipe: 0.12, rear: 0.43, rearWidth: 0.37 },
} satisfies Record<KartClass, Record<string, number>>;

const METAL = { roughness: 0.24, metalness: 0.88, envMapIntensity: 1.15 };

// With scene.environment, Three replaces envMapIntensity with the scene value.
// Keep the shared PMREM and apply the finish's own intensity inside the IBL chunk.
function reflectiveFinish(options: THREE.MeshStandardMaterialParameters) {
  const material = new THREE.MeshStandardMaterial(options);
  material.onBeforeCompile = shader => {
    shader.uniforms.finishIntensity = { value: material.envMapIntensity };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <envmap_physical_pars_fragment>', 'uniform float finishIntensity;\n' +
        THREE.ShaderChunk.envmap_physical_pars_fragment.replaceAll('envMapIntensity', 'finishIntensity'))
      .replace('#include <opaque_fragment>', 'outgoingLight = min(outgoingLight - totalEmissiveRadiance, vec3(1.14)) + totalEmissiveRadiance;\n#include <opaque_fragment>');
  };
  return material;
}

let tread: THREE.CanvasTexture | undefined;
function tireTexture() {
  if (typeof document === 'undefined') return null;
  if (tread) return tread;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx?.createRadialGradient) return null;
  // Upper half wraps around the tread. Lower half holds the two circular caps.
  ctx.fillStyle = '#f9f9f9';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#adadad';
  for (const y of [12, 25, 37, 50]) ctx.fillRect(0, y, 128, 2);
  for (let x = 0; x < 128; x += 4) {
    ctx.fillRect(x, 3, 1, 11);
    ctx.fillRect(x + 2, 50, 1, 11);
  }
  const wall = ctx.createRadialGradient(64, 96, 0, 64, 96, 31);
  wall.addColorStop(0.65, '#ffffff');
  wall.addColorStop(0.74, '#a3a3a3');
  wall.addColorStop(0.91, '#fafafa');
  wall.addColorStop(1, '#bcbcbc');
  ctx.fillStyle = wall;
  ctx.fillRect(0, 64, 128, 64);
  tread = new THREE.CanvasTexture(canvas);
  tread.colorSpace = THREE.SRGBColorSpace;
  return tread;
}

function liveryTexture(number: number | undefined): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const raceNumber = typeof number === 'number' && Number.isFinite(number)
    ? THREE.MathUtils.clamp(Math.trunc(number), 1, 99) : 1;

  // Neutral base leaves paint.color available for live team recoloring.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = '#252a30';
  ctx.fillRect(200, 0, 112, 512);
  ctx.fillStyle = '#d0d3d8';
  ctx.fillRect(198, 0, 8, 512);
  ctx.fillRect(306, 0, 8, 512);
  ctx.fillStyle = '#111318';
  ctx.fillRect(162, 176, 188, 156);
  ctx.strokeStyle = '#e4e6ea';
  ctx.lineWidth = 6;
  ctx.strokeRect(166, 180, 180, 148);
  ctx.fillStyle = '#ffffff';
  ctx.font = raceNumber >= 10 ? 'bold 108px sans-serif' : 'bold 126px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(raceNumber), 256, 262);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Reuse the same silhouettes, pivots and finishes with fewer subdivisions for the rest of the field.
function primitives(compact: boolean) {
  function bevel(shape: THREE.Shape, depth: number, edge: number): THREE.ExtrudeGeometry {
    return new THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: true, bevelThickness: edge, bevelSize: edge, bevelSegments: compact ? 1 : 3, curveSegments: compact ? 1 : 7,
    });
  }

  /** Smooth outline in the kart's XZ plane, extruding from y upward. */
  function shell(points: readonly PlanPoint[], y: number, depth: number, edge: number, corner = 0.2): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    points.forEach(([x, z], index) => {
      const [px, pz] = points[(index + points.length - 1) % points.length]!;
      const [nx, nz] = points[(index + 1) % points.length]!;
      const entry: [number, number] = [THREE.MathUtils.lerp(x, px, corner), -THREE.MathUtils.lerp(z, pz, corner)];
      const exit: [number, number] = [THREE.MathUtils.lerp(x, nx, corner), -THREE.MathUtils.lerp(z, nz, corner)];
      if (index === 0) shape.moveTo(...entry);
      else shape.lineTo(...entry);
      shape.quadraticCurveTo(x, -z, ...exit);
    });
    shape.closePath();
    return bevel(shape, depth, edge).rotateX(-Math.PI / 2).translate(0, y, 0);
  }

  function plate(x: number, y: number, z: number, width: number, height: number, depth: number, edge = 0.025): THREE.BufferGeometry {
    return shell([[-width / 2, -depth / 2], [width / 2, -depth / 2], [width / 2, depth / 2], [-width / 2, depth / 2]],
      y - height / 2, height, edge).translate(x, 0, z);
  }

  function sphere(x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry {
    return new THREE.SphereGeometry(1, compact ? 7 : 16, compact ? 5 : 10).scale(w, h, d).translate(x, y, z);
  }

  function strut(from: Point, to: Point, radius: number, endRadius = radius): THREE.BufferGeometry {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const axis = b.clone().sub(a);
    const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.clone().normalize());
    return new THREE.CylinderGeometry(endRadius, radius, axis.length(), compact ? 5 : 12)
      .applyQuaternion(orientation).translate(...a.lerp(b, 0.5).toArray());
  }
  return { shell, plate, sphere, strut };
}

function noseUV(geometry: THREE.BufferGeometry, tip: number, withLivery: boolean): void {
  const pos = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  const normals = geometry.getAttribute('normal');
  for (let i = 0; i < pos.count; i++) {
    if (withLivery && normals.getY(i) > 0.99) {
      uv.setXY(i, 0.5 + pos.getX(i) / 1.12, (pos.getZ(i) - 0.10) / (tip - 0.10));
    } else {
      uv.setXY(i, 0.06, 0.5); // plain section of the canvas
    }
  }
}

function makeWheel(x: number, z: number, radius: number, width: number, rubber: THREE.MeshStandardMaterial,
  rim: THREE.MeshStandardMaterial, rimColor: number, compact: boolean): THREE.Mesh {
  const tire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, compact ? 12 : 22), rubber);
  if (rubber.map) {
    const { uv, normal } = tire.geometry.attributes;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      if (normal.getY(i) === 0) uv.setXY(i, u, 0.52 + v * 0.46);
      else uv.setXY(i, 0.5 + (u - 0.5) * 0.48, 0.25 + (v - 0.5) * 0.48);
    }
  }
  tire.rotation.order = 'YXZ';
  tire.rotation.z = Math.PI / 2;
  tire.position.set(x, radius, z);
  const sign = -Math.sign(x); // local +Y points left after the axle rotation
  const face = sign * width / 2;
  const r = radius * 0.72;
  if (compact) {
    // Flat outward-facing details replace the two capped cylinders in the AI batch.
    const details = [
      tint(new THREE.RingGeometry(r * 0.82, r, 12), 0xbfcad4),
      tint(new THREE.RingGeometry(r * 0.74, r * 0.82, 12), rimColor),
      tint(new THREE.CircleGeometry(r * 0.25, 8).translate(0, 0, 0.006), 0xa6bbcd),
    ];
    for (let i = 0; i < 5; i++) {
      details.push(tint(new THREE.PlaneGeometry(0.055, r * 0.65)
        .translate(0, r * 0.51, 0.003).rotateZ(i * Math.PI * 2 / 5), 0xd9e3ed));
    }
    for (const part of details) {
      const uv = part.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5, 0.25);
      part.rotateX(-sign * Math.PI / 2).translate(0, face + sign * 0.012, 0);
    }
    const wheel = bake([tint(tire.geometry, 0x22262b), ...details], rubber);
    wheel.rotation.copy(tire.rotation);
    wheel.position.copy(tire.position);
    return wheel;
  }
  const details = [
    tint(new THREE.CylinderGeometry(r, r, 0.024, 22).translate(0, face, 0), 0x272b33),
    tint(new THREE.TorusGeometry(r * 0.91, 0.025, 8, 24).rotateX(Math.PI / 2).translate(0, face + sign * 0.024, 0), 0xbfcad4),
    tint(new THREE.TorusGeometry(r * 0.74, 0.014, 6, 24).rotateX(Math.PI / 2).translate(0, face + sign * 0.021, 0), rimColor),
    tint(new THREE.CylinderGeometry(r * 0.25, r * 0.25, 0.096, 16).translate(0, face + sign * 0.028, 0), 0xa6bbcd),
  ];
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 2 / 5;
    details.push(tint(new THREE.BoxGeometry(0.060, 0.036, r * 0.78).translate(0, face + sign * 0.024, r * 0.49)
      .rotateY(angle), 0xd9e3ed));
  }
  tire.add(bake(details, rim));
  return tire;
}

function addDriver(body: THREE.Group, color: number, dark: THREE.BufferGeometry[], metal: THREE.BufferGeometry[], compact: boolean) {
  const { plate, sphere, strut } = primitives(compact);
  dark.push(plate(0, 0.99, -0.40, 0.67, 0.45, 0.62, 0.05),
    sphere(0, 1.26, -0.24, 0.30, 0.38, 0.22));
  for (const side of [-1, 1]) {
    const shoulder: Point = [side * 0.25, 1.49, -0.22];
    const elbow: Point = [side * 0.38, 1.27, 0.04];
    const wrist: Point = [side * 0.21, 1.33, 0.38];
    dark.push(strut(shoulder, elbow, 0.106, 0.087), strut(elbow, wrist, 0.087, 0.064));
    metal.push(sphere(...shoulder, 0.125, 0.13, 0.13), sphere(...wrist, 0.084, 0.095, 0.078));
  }

  const driverHead = new THREE.Group();
  driverHead.rotation.order = 'YXZ';
  driverHead.position.set(0, 1.54, -0.18); // neck pivot
  const shellGeometry = new THREE.SphereGeometry(1, compact ? 10 : 22, compact ? 7 : 14).scale(0.385, 0.40, 0.37).translate(0, 0.32, 0);
  const stripe = new THREE.SphereGeometry(1, compact ? 2 : 6, compact ? 7 : 14, Math.PI / 2 - 0.17, 0.34, 0.03, Math.PI - 0.06)
    .scale(0.389, 0.405, 0.375).translate(0, 0.32, 0);
  const rearStripe = stripe.clone().rotateY(Math.PI);
  const helmet = reflectiveFinish({ vertexColors: true, roughness: 0.38, metalness: 0.12 });
  const visor = reflectiveFinish({ color: 0x101824, roughness: 0.09, metalness: 0.18, envMapIntensity: 1.45 });
  const visorGeometry = new THREE.SphereGeometry(1, compact ? 10 : 22, compact ? 7 : 14, 0.30, Math.PI - 0.60, 1.12, 0.76)
    .scale(0.390, 0.410, 0.382).translate(0, 0.32, 0.019);
  driverHead.add(bake([tint(shellGeometry, color), tint(stripe, 0xffefc5), tint(rearStripe, 0xffefc5)], helmet),
    new THREE.Mesh(visorGeometry, visor));
  body.add(driverHead);

  const mount = new THREE.Group();
  mount.position.set(0, 1.33, 0.40);
  mount.rotation.x = -0.42;
  const steeringWheel = bake([
    new THREE.TorusGeometry(0.206, 0.033, compact ? 4 : 8, compact ? 9 : 22), new THREE.BoxGeometry(0.35, 0.049, 0.042),
    new THREE.BoxGeometry(0.053, 0.17, 0.042).translate(0, -0.08, 0),
  ], visor);
  mount.add(steeringWheel);
  body.add(mount);
  return { driverHead, steeringWheel };
}

export function buildKartModel({ color, kartClass, number, rimColor = DEFAULT_KART_CUSTOM.rimColor, compact = false }: KartModelOptions): KartModelParts {
  const { shell, plate, strut } = primitives(compact);
  const kind = isKartClass(kartClass) ? kartClass : 'balanced';
  const p = PROFILES[kind];
  const root = new THREE.Group();
  root.rotation.order = 'YXZ';
  const body = new THREE.Group();
  root.add(body);
  const paint = reflectiveFinish({ color, roughness: 0.30, metalness: 0.14, envMapIntensity: 0.95, map: liveryTexture(number) });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x20262e, roughness: 0.54, metalness: 0.19 });
  const alloy = reflectiveFinish({ color: 0xabb7c6, ...METAL, roughness: 0.30 });
  const rubber = new THREE.MeshStandardMaterial({ color: compact ? 0xffffff : 0x22262b, vertexColors: compact,
    roughness: 0.86, metalness: 0, map: tireTexture() });
  const rim = compact ? rubber : reflectiveFinish({ vertexColors: true, ...METAL });
  const tailLight = new THREE.MeshStandardMaterial({ color: 0xc81c2e, emissive: 0xff2838, emissiveIntensity: 0.25 });
  const exhaustCore = new THREE.MeshStandardMaterial({
    color: 0x141518, roughness: 0.95, metalness: 0, emissive: 0xff6820, emissiveIntensity: 0.1,
  });

  const nose = shell([[-0.49, 0.09], [0.49, 0.09], [p.chin, p.tip - 0.16], [p.chin * 0.68, p.tip],
    [-p.chin * 0.68, p.tip], [-p.chin, p.tip - 0.16]], 0.73, 0.22, 0.065);
  const painted = [nose];
  const dark = [
    new THREE.BoxGeometry(1.33, 0.06, 2.24).translate(0, 0.11, -0.08),
    shell([[-0.72, -1.32], [0.72, -1.32], [0.86, -0.32], [0.63, 1.16], [-0.63, 1.16], [-0.86, -0.32]], 0.2, 0.41, 0.065),
    shell([[-0.95, -1.58], [0.95, -1.58], [0.63, -1.13], [-0.63, -1.13]], 0.41, 0.085, 0.035),
  ];
  const metal: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  const cores: THREE.BufferGeometry[] = [];
  const wing = (span: number, y: number, z: number, chord: number) => shell([
    [-span, z - chord * 0.42], [-span * 0.92, z + chord * 0.58], [0, z + chord * 0.35],
    [span * 0.92, z + chord * 0.58], [span, z - chord * 0.42],
  ], y, 0.064, 0.035);
  // At full lock the tire reaches z <= 0.94 + hypot(0.42, 0.175).
  // Leave room for the lower blade's setback, chord and bevel as well.
  const frontZ = p.tip - 0.10;
  dark.push(new THREE.BoxGeometry(0.26, 0.2, 0.22).translate(0, 0.64, frontZ));
  const frontSpan = kind === 'handling' ? 1.18 : 1.06;
  painted.push(wing(frontSpan, 0.51, frontZ, 0.39), wing(p.wing, p.wingY, -1.36, 0.46));
  if (kind === 'handling') painted.push(wing(p.wing - 0.06, p.wingY - 0.24, -1.42, 0.32));
  dark.push(wing(frontSpan + 0.025, 0.465, frontZ - 0.02, 0.43));
  for (const x of [-0.42, 0, 0.42]) dark.push(plate(x, 0.42, -1.45, 0.04, 0.18, 0.42, 0.012));

  for (const s of [-1, 1]) {
    const podX = s * p.pod;
    painted.push(shell([[s * 0.51, 0.59], [s * (p.pod + 0.19), 0.41], [s * (p.pod + 0.24), -0.47],
      [s * 0.60, -0.72], [s * 0.43, -0.31]], 0.53, 0.25, 0.051));
    const intakeX = podX - s * 0.12;
    dark.push(plate(intakeX, 0.70, 0.547, 0.28, 0.15, 0.10));
    for (const dx of [-0.069, 0, 0.069]) metal.push(plate(intakeX + dx, 0.70, 0.608, 0.014, 0.11, 0.012, 0.004));
    const endHeight = kind === 'handling' ? 0.43 : 0.23;
    painted.push(plate(s * (p.wing - 0.006), p.wingY + 0.12 - endHeight / 2, -1.36, 0.066, endHeight, kind === 'handling' ? 0.69 : 0.52),
      plate(s * (frontSpan - 0.025), 0.58, frontZ, 0.052, 0.18, 0.40));
    if (kind === 'handling') painted.push(wing(0.225, 0.68, frontZ + 0.045, 0.23).translate(s * 0.94, 0, 0));
    dark.push(strut([s * 0.60, 0.55, -1.27], [s * 0.76, p.wingY + 0.03, -1.40], 0.061, 0.042));
    lights.push(plate(s * 0.73, 0.68, -1.47, 0.25, 0.075, 0.085, 0.019));

    const pipeX = s * 0.43;
    const pipeY = 0.66;
    // A revolved wall keeps the tip open so the emissive insert reads as a recessed core.
    const pipe = new THREE.LatheGeometry([
      new THREE.Vector2(p.pipe * 0.70, 0), new THREE.Vector2(p.pipe * 0.87, 0.06), new THREE.Vector2(p.pipe, 0.41),
      new THREE.Vector2(p.pipe * 1.10, 0.47), new THREE.Vector2(p.pipe * 1.04, 0.50),
      new THREE.Vector2(p.pipe * 0.79, 0.50), new THREE.Vector2(p.pipe * 0.77, 0.44), new THREE.Vector2(p.pipe * 0.74, 0.27),
    ], compact ? 8 : 22).rotateX(-Math.PI / 2).translate(pipeX, pipeY, -1.20);
    metal.push(pipe);
    cores.push(new THREE.CircleGeometry(p.pipe * 0.79, 22).rotateY(Math.PI).translate(pipeX, pipeY, -1.57));

    for (const z of [-0.95, 0.94]) {
      metal.push(strut([s * 0.43, 0.62, z - 0.22], [s * 1.02, 0.43, z], 0.037),
        strut([s * 0.45, 0.48, z + 0.22], [s * 1.02, 0.43, z], 0.043));
    }
  }
  if (kind === 'accel') {
    painted.push(plate(0, 1.22, -0.91, 0.87, 0.45, 0.69, 0.055));
    dark.push(plate(0, 1.29, -0.55, 0.66, 0.22, 0.075, 0.029));
  }

  const rollBar = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.43, 0.75, -0.58), new THREE.Vector3(-0.41, 1.57, -0.62),
    new THREE.Vector3(-0.27, 1.85, -0.65), new THREE.Vector3(0, 1.91, -0.65),
    new THREE.Vector3(0.27, 1.85, -0.65), new THREE.Vector3(0.41, 1.57, -0.62), new THREE.Vector3(0.43, 0.75, -0.58),
  ]);
  metal.push(new THREE.TubeGeometry(rollBar, compact ? 9 : 28, 0.044, compact ? 4 : 8, false));
  const { driverHead, steeringWheel } = addDriver(body, color, dark, metal, compact);

  painted.forEach((part) => noseUV(part, p.tip, part === nose));
  const chassis = bake(dark, carbon);
  chassis.castShadow = true;
  body.add(chassis, bake(painted, paint), bake(metal, alloy), bake(lights, tailLight), bake(cores, exhaustCore));

  const wheels: THREE.Mesh[] = [];
  for (const x of [-1.02, 1.02]) for (const z of [-0.95, 0.94]) {
    const wheel = makeWheel(x, z, z < 0 ? p.rear : 0.42, z < 0 ? p.rearWidth : 0.35, rubber, rim, rimColor, compact);
    body.add(wheel);
    wheels.push(wheel);
  }
  return { root, body, wheels, paint, tailLight, exhaustCore, driverHead, steeringWheel };
}

interface KartModelMotion {
  steer?: number | undefined;
  speed: number;
  braking: boolean;
  drifting: boolean;
  boosting: boolean;
  reducedMotion: boolean;
}

/** Sets the supplied model's pose and glow with no history, timing, or renderer dependencies. */
export function updateKartModelMotion(parts: KartModelParts, motion: KartModelMotion): void {
  parts.tailLight.emissiveIntensity = motion.braking || motion.drifting ? 1.6 : 0.25;
  parts.exhaustCore.emissiveIntensity = motion.boosting ? 2.2 : 0.1;
  const { steer, speed, reducedMotion } = motion;
  const turn = !reducedMotion && typeof steer === 'number' && Number.isFinite(steer)
    ? THREE.MathUtils.clamp(steer, -1, 1) : 0;
  const pace = Number.isFinite(speed) ? THREE.MathUtils.clamp(speed / 32, 0, 1) : 0;
  parts.driverHead.rotation.z = turn ? -turn * (0.08 + 0.08 * pace) : 0;
  parts.driverHead.rotation.y = turn ? turn * 0.20 : 0;
  parts.steeringWheel.rotation.z = turn ? -turn * 0.55 : 0;
}

