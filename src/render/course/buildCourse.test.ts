import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WebGLGeometries } from 'three/src/renderers/webgl/WebGLGeometries.js';
import { WebGLInfo } from 'three/src/renderers/webgl/WebGLInfo.js';
import { createRace, buildTrack, getTrack, projectToTrack, rollAt, sampleTrack, surfaceHeightAt } from '../../sim';
import type { Barrier, RaceState, SurfaceZone, Track, TrackId } from '../../sim';
import * as trackRegistry from '../../sim/tracks';
import { islandSplit } from '../../sim/tracks/features';
import { LEGACY_MEADOW } from '../../sim/tracks/legacyMeadow.fixture';
import { GameUI } from '../../ui/GameUI';
import { barrierCenterAt, barrierHalfWidthAt, exclusionAt, KART_RADIUS, widthAt } from '../../sim/corridor';
import { bankCourse, figureEightCourse, figureEightCrossings, stadiumSections } from '../../sim/elevation.fixture';
import { kartRotationZ, rolledLocalPointY } from '../kartRoll';
import { ItemBurstSystem } from '../itemBurst';
import { attachKartEffects, KartPlasmaBatches, updateKartEffects } from '../itemVisuals';
import { GameRenderer } from '../GameRenderer';
import { buildCourse, disposeObjectTree, place, terrainHeight, type Course } from './buildCourse';
import { CourseMaterials } from './courseMaterials';
import { buildMotion } from './motion';
import { RoadIndex } from './roadIndex';
import { meadow } from './themes/meadow';
import { canyon } from './themes/canyon';
import { snowpeak } from './themes/snowpeak';
import { neon } from './themes/neon';
import { harbor } from './themes/harbor';
import { forest } from './themes/forest';
import { volcano } from './themes/volcano';
import { skyline } from './themes/skyline';
import { dunes } from './themes/dunes';
import { garden } from './themes/garden';
import { speedway } from './themes/speedway';
import { bayou } from './themes/bayou';
import { cavern } from './themes/cavern';
import { temple } from './themes/temple';
import { serpentine } from './themes/serpentine';
import { lunar } from './themes/lunar';
import { summit } from './themes/summit';
import { chasm } from './themes/chasm';
import { velodrome } from './themes/velodrome';
import { spire } from './themes/spire';
import { aqueduct } from './themes/aqueduct';
import { aurora } from './themes/aurora';
import { foundry } from './themes/foundry';
import { coral } from './themes/coral';

// Full-grid CPU submission counts from Three with a stub GL context
// (640x360, seed 127, shadows and HDR passes included). Meshes count buildCourse only.
// M14 uses Chromium WebGL at 1280x720 with the same seed and full-frame counters.
type RenderBaseline = { drawCalls: number; triangles: number; meshes: number };
const RENDER_BASELINE: Record<TrackId, RenderBaseline | null> = {
  meadow: { drawCalls: 166, triangles: 129_242, meshes: 35 },
  canyon: { drawCalls: 180, triangles: 136_281, meshes: 48 },
  snowpeak: { drawCalls: 166, triangles: 126_480, meshes: 35 },
  neon: { drawCalls: 178, triangles: 122_062, meshes: 48 },
  harbor: { drawCalls: 171, triangles: 121_554, meshes: 46 },
  forest: { drawCalls: 170, triangles: 135_206, meshes: 39 },
  volcano: { drawCalls: 171, triangles: 138_828, meshes: 38 },
  skyline: { drawCalls: 176, triangles: 127_222, meshes: 46 },
  dunes: { drawCalls: 167, triangles: 108_399, meshes: 35 },
  garden: { drawCalls: 166, triangles: 128_580, meshes: 42 },
  speedway: { drawCalls: 168, triangles: 101_012, meshes: 34 },
  bayou: { drawCalls: 168, triangles: 98_397, meshes: 41 },
  cavern: { drawCalls: 163, triangles: 101_599, meshes: 34 },
  temple: { drawCalls: 177, triangles: 126_736, meshes: 46 },
  serpentine: { drawCalls: 162, triangles: 131_666, meshes: 28 },
  lunar: { drawCalls: 173, triangles: 106_789, meshes: 43 },
  summit: { drawCalls: 163, triangles: 114_812, meshes: 33 },
  chasm: { drawCalls: 165, triangles: 103_647, meshes: 34 },
  velodrome: { drawCalls: 162, triangles: 130_870, meshes: 30 },
  spire: { drawCalls: 169, triangles: 93_426, meshes: 45 },
  aqueduct: { drawCalls: 166, triangles: 132_642, meshes: 34 },
  aurora: { drawCalls: 165, triangles: 110_088, meshes: 35 },
  foundry: { drawCalls: 161, triangles: 97_470, meshes: 31 },
  coral: { drawCalls: 163, triangles: 106_638, meshes: 34 },
};

// Only the browser's text drawing context is supplied. All three objects and
// their dispose events are real; these tests run in Vitest's node environment.
const drawText = vi.fn();
beforeAll(() => {
  vi.stubGlobal('document', {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({
      fillRect() {}, fillText: drawText,
    }) }),
  });
});
afterAll(() => vi.unstubAllGlobals());

const courses: Course[] = [];
function build(...args: Parameters<typeof buildCourse>): Course {
  const course = buildCourse(...args);
  courses.push(course);
  return course;
}
afterEach(() => { courses.splice(0).forEach(course => course.dispose()); });

function islandTrack(scenery: 'rock' | 'building' = 'rock'): Track {
  return buildTrack({ ...LEGACY_MEADOW, scale: 1, controlPoints: [
    [0, 0, 0], [100, 0, 0], [200, 0, 0], [300, 0, 0], [400, 0, 0],
    [400, 0, 200], [0, 0, 200], [-100, 0, 200], [-100, 0, 0],
  ], ...islandSplit({ from: 100.37, to: 180.83, islandHalf: 6, laneWidth: 9, taper: 12,
    scenery, risky: 'inner', bend: 1 }), surfaces: [
    { kind: 'ice', from: 40, to: 50 }, { kind: 'ice', from: 70, to: 80 },
    { kind: 'dirt', from: 115, to: 130, offsetMin: 7, offsetMax: 15 },
    { kind: 'pit', from: 145, to: 155, offsetMin: 7, offsetMax: 15 },
  ] });
}

function meshCount(group: THREE.Group): number {
  let count = 0;
  group.traverse(object => { if (object instanceof THREE.Mesh) count++; });
  return count;
}

function hash(array: Float32Array): number {
  // Ignore signed zero and sub-pixel trigonometric differences across JS engines.
  const rounded = Int32Array.from(array, value => Math.round(value * 10000));
  let result = 0x811c9dc5;
  for (const byte of new Uint8Array(rounded.buffer)) {
    result = Math.imul(result ^ byte, 0x01000193);
  }
  return result >>> 0;
}

it('fits a full-grid boost, aura, storm and explosion over each measured course baseline', () => {
  const scene = new THREE.Scene();
  const bursts = new ItemBurstSystem(scene);
  const plasma = new KartPlasmaBatches(scene);
  const effects = attachKartEffects(new THREE.Group());
  plasma.register(effects);
  for (const kart of createRace(127, { karts: 8 }).karts) {
    kart.boostTime = kart.effects.auraTime = 1;
    updateKartEffects(effects, kart, 0.1);
    plasma.add(effects);
    bursts.spawn('boost', kart.x, kart.y, kart.z);
    if (kart.id) {
      bursts.spawn('zap', kart.x, kart.y, kart.z);
      bursts.spawn('hit', kart.x, kart.y, kart.z);
    }
  }
  bursts.spawn('explosion', 0, 0, 0);
  let draws = 0, triangles = 0;
  for (const mesh of scene.children) {
    if (!(mesh instanceof THREE.InstancedMesh) || !mesh.count) continue;
    draws++;
    triangles += mesh.count * (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3;
  }
  expect(draws).toBe(9);
  for (const [id, baseline] of Object.entries(RENDER_BASELINE)) {
    if (!baseline) continue;
    expect(baseline.drawCalls + draws, id).toBeLessThanOrEqual(200);
    expect(baseline.triangles + triangles, id).toBeLessThanOrEqual(60 * getTrack(id as TrackId).length + 30_000);
  }
  bursts.dispose();
  disposeObjectTree(scene);
  effects.flame.material.dispose();
  effects.flameCore.material.dispose();
});

it.each([
  ['neon', neon, ['road', 'neon:buildings']],
  ['skyline', skyline, ['trunks']],
  ['velodrome', velodrome, ['road']],
  ['bayou', bayou, ['surface:pit']],
  ['volcano', volcano, ['surface:pit']],
] as const)('%s owns its theme overrides and releases shared maps once', (id, theme, names) => {
  const get = vi.spyOn(CourseMaterials.prototype, 'get');
  try {
    const course = build(getTrack(id), theme);
    const cached = get.mock.results.map(result => result.value);
    const releases = [];
    for (const name of names) {
      const mesh = course.group.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      const material = mesh.material;
      expect(cached).not.toContain(material);
      expect(cached.some(base => base.map === material.map)).toBe(true);
      releases.push(vi.spyOn(material, 'dispose'), vi.spyOn(material.map!, 'dispose'));
    }
    course.dispose();
    course.dispose();
    for (const release of releases) expect(release).toHaveBeenCalledOnce();
  } finally {
    get.mockRestore();
  }
});

describe('banked roads and elevated decks', () => {
  it('preserves the no-deck synthetic fixture geometry and scenery buffers', () => {
    const track = buildTrack({ ...LEGACY_MEADOW, ...figureEightCourse(), decks: undefined });
    const buffers: number[] = [];
    build(track, meadow).group.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      for (const name of ['position', 'normal', 'uv']) {
        const attribute = object.geometry.getAttribute(name);
        if (attribute) buffers.push(attribute.count, hash(Float32Array.from(attribute.array)));
      }
      const index = object.geometry.getIndex();
      if (index) buffers.push(index.count, hash(Float32Array.from(index.array)));
      if (object instanceof THREE.InstancedMesh) {
        buffers.push(object.count, hash(object.instanceMatrix.array as Float32Array));
        if (object.instanceColor) buffers.push(hash(object.instanceColor.array as Float32Array));
      }
    });
    const signature = buffers.reduce((value, entry) => Math.imul(value ^ entry, 0x01000193) >>> 0, 0x811c9dc5);
    // Includes tapered open-base posts, the folded rail profile and sculpted mountain normals.
    expect(signature).toBe(2147658189);
  });

  it('returns a camera position copy without constructing a WebGL renderer', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(1, 2, 3);
    const read = () => Reflect.apply(GameRenderer.prototype.getCameraPosition, { camera }, []);
    const position = read();
    expect(position).toEqual({ x: 1, y: 2, z: 3 });
    position.y = 100;
    expect(read()).toEqual({ x: 1, y: 2, z: 3 });
  });

  it.each(['meadow', 'canyon', 'snowpeak', 'neon'] as const)('%s keeps exact vertex and instance buffers with zero bank', id => {
    // Public courses may be banked; compare absent keys with explicit zero-roll keys.
    const original = buildTrack({ ...getTrack(id).def, bankKeys: undefined });
    const themes = { meadow, canyon, snowpeak, neon };
    const zeroBank = buildTrack({ ...original.def, bankKeys: [
      { distance: 0, roll: 0 }, { distance: original.length, roll: 0 },
    ] });
    const meshes = (course: Course): THREE.Mesh[] => {
      const result: THREE.Mesh[] = [];
      course.group.traverse(object => { if (object instanceof THREE.Mesh) result.push(object); });
      return result;
    };
    const before = meshes(build(original, themes[id]));
    const after = meshes(build(zeroBank, themes[id]));
    const buffers: number[] = [];
    for (const mesh of before) {
      for (const name of ['position', 'normal', 'uv']) {
        const attribute = mesh.geometry.getAttribute(name);
        if (attribute) buffers.push(attribute.count, hash(Float32Array.from(attribute.array)));
      }
      const index = mesh.geometry.getIndex();
      if (index) buffers.push(index.count, hash(Float32Array.from(index.array)));
      if (mesh instanceof THREE.InstancedMesh) {
        buffers.push(mesh.count, hash(mesh.instanceMatrix.array as Float32Array));
        if (mesh.instanceColor) buffers.push(hash(mesh.instanceColor.array as Float32Array));
      }
    }
    const signature = buffers.reduce((value, entry) => Math.imul(value ^ entry, 0x01000193) >>> 0, 0x811c9dc5);
    // Includes open-base posts, hollow cactus joints and varied beacon tower spacing.
    expect(signature).toBe({ meadow: 2992588576, canyon: 1106651946, snowpeak: 1411715525, neon: 3779856844 }[id]);
    expect(after).toHaveLength(before.length);
    before.forEach((mesh, i) => {
      expect(after[i].geometry.getAttribute('position').array).toEqual(mesh.geometry.getAttribute('position').array);
      expect(after[i].castShadow).toBe(mesh.castShadow);
      if (mesh instanceof THREE.InstancedMesh) {
        expect((after[i] as THREE.InstancedMesh).instanceMatrix.array).toEqual(mesh.instanceMatrix.array);
      }
    });
    expect(kartRotationZ(zeroBank, original.length / 3)).toBe(0);
  });

  it('uses sim surface heights for both ribbon edges, decals, curbs, rails, posts and place()', () => {
    const def = bankCourse(0.3);
    const { rightCorner: [from, to] } = stadiumSections(def);
    const track = buildTrack({ ...def, surfaces: [{ kind: 'ice', from, to, offsetMin: -5, offsetMax: 4 }] });
    const { group } = build(track, meadow);
    const distances = [...new Set([
      ...Array.from({ length: 385 }, (_, i) => i / 384 * track.length),
      ...def.bankKeys!.map(key => key.distance), from, to,
    ])].sort((a, b) => a - b);
    for (const [name, lift, offsets] of [
      ['road', 0.06, (d: number) => [-widthAt(track, d).roadHalfWidth, widthAt(track, d).roadHalfWidth]],
      ['shoulder:1', 0.01, (d: number) => [widthAt(track, d).roadHalfWidth, widthAt(track, d).wallHalfWidth]],
      ['line:-1', 0.075, (d: number) => [-(widthAt(track, d).roadHalfWidth - 0.16), -(widthAt(track, d).roadHalfWidth + 0.06)]],
    ] as const) {
      const vertices = (group.getObjectByName(name) as THREE.Mesh).geometry.getAttribute('position');
      expect(vertices.count).toBe(distances.length * 2);
      distances.forEach((d, i) => offsets(d).forEach((offset, side) => {
        expect(Math.abs(vertices.getY(i * 2 + side) - surfaceHeightAt(track, d, offset) - lift)).toBeLessThan(1e-6);
      }));
    }
    const decal = (group.getObjectByName('surface:ice') as THREE.Mesh).geometry.getAttribute('position');
    for (let i = 0; i < decal.count; i++) {
      expect(Math.abs(decal.getY(i) - surfaceHeightAt(track, from, i % 2 ? 4 : -5) - 0.1)).toBeLessThan(1e-6);
    }
    const sections = [...new Set([
      ...Array.from({ length: Math.floor(track.length / 3) + 1 }, (_, i) => i / Math.floor(track.length / 3) * track.length),
      ...def.bankKeys!.map(key => key.distance),
    ])].sort((a, b) => a - b);
    const matrix = new THREE.Matrix4();
    for (const [name, lift, extra] of [['curbs', 0.12, 0.32], ['rails', 0.83, 0], ['posts', 0.51, 0]] as const) {
      const mesh = group.getObjectByName(name) as THREE.InstancedMesh;
      sections.slice(0, -1).forEach((d, i) => {
        const middle = (d + sections[i + 1]) / 2;
        const width = widthAt(track, middle);
        for (const side of [0, 1]) {
          const offset = (side * 2 - 1) * (extra ? width.roadHalfWidth + extra : width.wallHalfWidth);
          mesh.getMatrixAt(i * 2 + side, matrix);
          expect(Math.abs(matrix.elements[13] - surfaceHeightAt(track, middle, offset) - lift)).toBeLessThan(1e-6);
        }
      });
    }
    const object = new THREE.Object3D(), d = (from + to) / 2;
    place(track, object, sampleTrack(track, d), 3, 0.28);
    expect(object.position.y).toBe(surfaceHeightAt(track, d, 3) + 0.28);
    const wall = widthAt(track, d).wallHalfWidth;
    const projection = { distance: d, offset: wall + 11, height: sampleTrack(track, d).y, heading: 0 };
    expect(terrainHeight(track, projection)).toBeCloseTo((surfaceHeightAt(track, d, wall) - 1.35) / 2, 12);
  });

  it.each([0.3, -0.3, 0])('rolls the kart toward the high side for roll %s at every heading', roll => {
    const def = bankCourse(roll), track = buildTrack(def);
    const { rightCorner: [from, to] } = stadiumSections(def);
    const d = (from + to) / 2;
    expect(kartRotationZ(track, d)).toBe(roll);
    for (const heading of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.37]) {
      const rotationZ = kartRotationZ(track, d);
      expect(Math.abs(rolledLocalPointY(heading, rotationZ, 3)
        - (surfaceHeightAt(track, d, 3) - surfaceHeightAt(track, d, 0)))).toBeLessThan(0.05);
    }
    expect(kartRotationZ(track, 0)).toBe(0);
    expect(kartRotationZ(track, from - 10)).toBeCloseTo(rollAt(track, from - 10), 12);
  });

  it('adds exactly a slab and one pillar batch with their existing shadow flags', () => {
    const def = { ...LEGACY_MEADOW, ...figureEightCourse() }, track = buildTrack(def);
    const { upper } = figureEightCrossings(def);
    const span = def.decks![0];
    const { group } = build(track, meadow);
    const plain = build(buildTrack({ ...def, decks: undefined }), meadow);
    expect(meshCount(group)).toBe(meshCount(plain.group) + 2);
    const deck = group.getObjectByName('decks') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(deck.castShadow).toBe(true);
    expect(deck.receiveShadow).toBe(true);
    expect(deck.material.color.getHex()).toBe(meadow.colors.road);
    const vertices = deck.geometry.getAttribute('position'), normals = deck.geometry.getAttribute('normal');
    const ys = Array.from({ length: vertices.count }, (_, i) => vertices.getY(i));
    expect(Math.max(...ys)).toBeCloseTo(surfaceHeightAt(track, upper, 0) + 0.06, 5);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.6, 5);
    const normalYs = Array.from({ length: normals.count }, (_, i) => normals.getY(i));
    expect(normalYs.some(y => y > 0.99)).toBe(true);
    expect(normalYs.some(y => y < -0.99)).toBe(true);
    expect(normalYs.some(y => Math.abs(y) < 0.01)).toBe(true);
    const cylinders: THREE.InstancedMesh[] = [];
    group.traverse(object => {
      if (object instanceof THREE.InstancedMesh && object.geometry.type === 'LatheGeometry'
        && object.name !== 'trunks') cylinders.push(object);
    });
    expect(cylinders).toHaveLength(1);
    const pillars = cylinders[0], matrix = new THREE.Matrix4();
    expect(pillars.name).toBe('deck-pillars');
    expect((pillars.material as THREE.MeshStandardMaterial).color.getHex()).toBe(meadow.colors.post);
    expect(pillars.castShadow).toBe(true);
    expect(pillars.receiveShadow).toBe(true);
    expect(pillars.count).toBeGreaterThan(0);
    expect(pillars.count).toBeLessThan((Math.ceil((span.to - span.from) / 20) + 1) * 2);
    for (let i = 0; i < pillars.count; i++) {
      pillars.getMatrixAt(i, matrix);
      const point = new THREE.Vector3().setFromMatrixPosition(matrix);
      expect(point.y - matrix.elements[5] / 2).toBeCloseTo(-1.35, 5);
      expect(point.y + matrix.elements[5] / 2).toBeCloseTo(surfaceHeightAt(track, upper, 0) + 0.06 - 0.6, 5);
    }
    expect(group.getObjectByName('rails')!.castShadow).toBe(false);
    expect((group.getObjectByName('road') as THREE.Mesh).castShadow).toBe(false);
  });

  it('removes scenery above the lower corridor while retaining surviving instance colors', () => {
    const def = figureEightCourse(), track = buildTrack(def);
    const { lower, upper } = figureEightCrossings(def);
    const center = sampleTrack(track, lower), high = sampleTrack(track, upper);
    const matrices = new THREE.Matrix4();
    for (const theme of [meadow, canyon, snowpeak, neon]) {
      const { group } = build(track, theme);
      for (const name of ['trunks', 'crowns', 'rocks', 'flowers', 'snowpeak:trunks', 'snowpeak:rocks',
        'canyon:cacti', 'canyon:stones', 'neon:buildings']) {
        const mesh = group.getObjectByName(name);
        if (!(mesh instanceof THREE.InstancedMesh)) continue;
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, matrices);
          const x = matrices.elements[12] - center.x, z = matrices.elements[14] - center.z;
          expect(Math.abs(x * center.tx + z * center.tz) < 19.9
            && Math.abs(x * center.nx + z * center.nz) < track.def.wallHalfWidth - 0.001).toBe(false);
        }
      }
    }
    const custom = { ...meadow, buildLandmarks() {}, buildProps(_track: Track, scene: THREE.Group) {
      const props = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial(), 3);
      [new THREE.Vector3(0, high.y + 1, 0), new THREE.Vector3(high.nx * 30, high.y + 1, high.nz * 30),
        new THREE.Vector3(400, 1, 400)].forEach((position, i) => {
        props.setMatrixAt(i, new THREE.Matrix4().makeTranslation(position));
        props.setColorAt(i, new THREE.Color(i === 2 ? 0x123456 : 0xffffff));
      });
      props.name = 'test-props';
      scene.add(props);
    } };
    const filtered = build(track, custom).group.getObjectByName('test-props') as THREE.InstancedMesh;
    expect(filtered.count).toBe(1);
    const color = new THREE.Color();
    filtered.getColorAt(0, color);
    expect(color.getHex()).toBe(0x123456);
  });

  it.each([0, -4])('keeps every pillar outside the variable-width lower road at height %s', lowerY => {
    const def = { ...LEGACY_MEADOW, ...figureEightCourse() };
    const { lower } = figureEightCrossings(def);
    const track = buildTrack({ ...def, controlPoints: def.controlPoints.map(([x, y, z]) => [x, y + lowerY, z]),
      widthKeys: [
        { distance: 0, roadHalfWidth: 9.36, wallHalfWidth: def.wallHalfWidth },
        { distance: lower - 40, roadHalfWidth: 11, wallHalfWidth: 16 },
        { distance: lower + 40, roadHalfWidth: 13, wallHalfWidth: 18 },
        { distance: lower + 80, roadHalfWidth: 9.36, wallHalfWidth: def.wallHalfWidth },
      ],
    });
    const { group } = build(track, { ...meadow, colors: { ...meadow.colors, deck: 0x123456, pillar: 0x654321 } });
    const pillars = group.getObjectByName('deck-pillars') as THREE.InstancedMesh;
    const matrix = new THREE.Matrix4();
    const center = sampleTrack(track, lower);
    expect(pillars.count).toBeGreaterThan(0);
    for (let i = 0; i < pillars.count; i++) {
      pillars.getMatrixAt(i, matrix);
      const x = matrix.elements[12] - center.x, z = matrix.elements[14] - center.z;
      const along = x * center.tx + z * center.tz;
      const offset = x * center.nx + z * center.nz;
      // The crossing branches are straight for ±40 m; this projection is
      // independent of the renderer's all-samples roadHeightAtXZ lookup.
      expect(Math.abs(along)).toBeLessThan(40);
      expect(Math.abs(offset)).toBeGreaterThan(widthAt(track, lower + along).wallHalfWidth + 0.45 - 1e-5);
      expect(matrix.elements[13] - matrix.elements[5] / 2).toBeCloseTo(-1.35, 5);
    }
    expect((pillars.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x654321);
    expect(((group.getObjectByName('decks') as THREE.Mesh).material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x123456);
    const ground = [-1, 1].map(side => group.getObjectByName(`ground:${side}`) as THREE.Mesh);
    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
    // Outside the deck cutout, retained terrain must also stay below a sunken
    // crossing. Inspect the ground ribbons, independent of the base plane.
    for (const along of [-30, -20, 20, 30]) for (const offset of [-10, 0, 10]) {
      const point = sampleTrack(track, lower + along);
      ray.ray.origin.set(point.x + point.nx * offset, 100, point.z + point.nz * offset);
      const hits = ray.intersectObjects(ground, false);
      expect(hits.length).toBeGreaterThan(0);
      expect(Math.max(...hits.map(hit => hit.point.y))).toBeLessThanOrEqual(lowerY + 1e-5);
    }
  });

  it.each([false, true])('limits ground cutouts to the deck projection plus 0.6 m and retains banks (taper: %s)', taper => {
    const def = { ...LEGACY_MEADOW, ...figureEightCourse() };
    const { lower, upper } = figureEightCrossings(def);
    const track = buildTrack({ ...def, widthKeys: taper ? [
      { distance: 0, roadHalfWidth: 9.36, wallHalfWidth: def.wallHalfWidth },
      { distance: upper - 20, roadHalfWidth: 9.36, wallHalfWidth: 12 },
      { distance: upper + 20, roadHalfWidth: 9.36, wallHalfWidth: 16 },
      { distance: upper + 40, roadHalfWidth: 9.36, wallHalfWidth: def.wallHalfWidth },
    ] : undefined });
    const deckMargin = 0.6; // metres per side beyond the deck's wallHalfWidth.
    const built = build(track, meadow), plain = build(buildTrack({ ...track.def, decks: undefined }), meadow);
    const grounds = (course: Course): THREE.Mesh[] => [-1, 1].map(side => course.group.getObjectByName(`ground:${side}`) as THREE.Mesh);
    const clipped = grounds(built), original = grounds(plain);
    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
    const hits = (meshes: THREE.Mesh[], x: number, z: number): THREE.Intersection[] => {
      ray.ray.origin.set(x, 100, z);
      return ray.intersectObjects(meshes, false);
    };
    const high = sampleTrack(track, upper);
    let removed = 0, retained = 0;
    // Probe the lower bank across the deck boundary and all the way to the
    // outer edge, so dropping a whole 22 m quad cannot satisfy this test.
    for (let along = -38.7; along < 39; along += 1.3) {
      const p = sampleTrack(track, lower + along), wall = widthAt(track, lower + along).wallHalfWidth;
      for (const side of [-1, 1]) for (let extra = 0.2; extra < 22; extra += 1.7) {
        const x = p.x + p.nx * side * (wall + extra), z = p.z + p.nz * side * (wall + extra);
        const deckAlong = (x - high.x) * high.tx + (z - high.z) * high.tz;
        const deckOffset = (x - high.x) * high.nx + (z - high.z) * high.nz;
        const cut = Math.abs(deckAlong) < 20 && Math.abs(deckOffset) < widthAt(track, upper + deckAlong).wallHalfWidth + deckMargin;
        const before = hits(original, x, z), after = hits(clipped, x, z);
        expect(before.length).toBeGreaterThan(0);
        if (cut) {
          expect(after, `inside projection at ${deckAlong}, ${deckOffset}`).toHaveLength(0);
          removed++;
        } else {
          const lowerBankY = -extra / 22 * 1.35;
          expect(after.some(hit => Math.abs(hit.point.y - lowerBankY) < 1e-4),
            `retained bank at ${deckAlong}, ${deckOffset}`).toBe(true);
          retained++;
        }
      }
    }
    expect(removed).toBeGreaterThan(50);
    expect(retained).toBeGreaterThan(500);
    // Immediately outside the cut, retain ground beside the upper slab at
    // terrain height; a suspended embankment must not block the lower lane.
    for (const along of [-19, -10, 0, 10, 19]) for (const side of [-1, 1]) {
      const p = sampleTrack(track, upper + along), wall = widthAt(track, upper + along).wallHalfWidth;
      for (const extra of [deckMargin - 0.01, deckMargin + 0.01, 21.5]) {
        const after = hits(clipped, p.x + p.nx * side * (wall + extra), p.z + p.nz * side * (wall + extra));
        if (extra < deckMargin) expect(after).toHaveLength(0);
        else expect(after.some(hit => Math.abs(hit.point.y + 1.35) < 1e-5)).toBe(true);
      }
    }
  });

  it('cuts wrapped and multiple deck spans without adding more batches', () => {
    const base = buildTrack(bankCourse(0));
    const track = buildTrack({ ...base.def, decks: [{ from: base.length - 10, to: 10 }, { from: 80, to: 120 }] });
    const { group } = build(track, meadow);
    expect(meshCount(group)).toBe(meshCount(build(base, meadow).group) + 2);
    for (const side of [-1, 1]) {
      const vertices = (group.getObjectByName(`ground:${side}`) as THREE.Mesh).geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) {
        const projection = projectToTrack(track, vertices.getX(i), vertices.getZ(i));
        // Inner edges project exactly to their own straight section.
        if (Math.abs(Math.abs(projection.offset) - track.def.wallHalfWidth) > 1e-3) continue;
        expect(projection.distance > 80.001 && projection.distance < 119.999).toBe(false);
        expect(projection.distance < 9.999 || projection.distance > track.length - 9.999,
          JSON.stringify({ projection, point: [vertices.getX(i), vertices.getY(i), vertices.getZ(i)] })).toBe(false);
      }
    }
  });
});

describe('Phase 2A scenery', () => {
  it.each([0x000000, 0x020202])('omits the horizon for inferred dark skies (%s)', skyTop => {
    const { sky } = build(getTrack('meadow'), { ...meadow, sky: undefined, colors: { ...meadow.colors, skyTop } });
    expect(sky.getObjectByName('course:horizon')).toBeUndefined();
  });

  it('keeps the volcano paving continuous and seats props in the rendered banks', () => {
    const { group } = build(getTrack('volcano'), volcano);
    const mesh = (name: string) => group.getObjectByName(name) as THREE.Mesh;
    expect(mesh('decks').material).toBe(mesh('road').material);
    const banks = [mesh('ground:-1'), mesh('ground:1')];
    const ray = new THREE.Raycaster(undefined, new THREE.Vector3(0, -1, 0));
    const matrix = new THREE.Matrix4();
    for (const name of ['rocks', 'trunks', 'volcano:lava-columns', 'flowers']) {
      const props = mesh(name) as THREE.InstancedMesh;
      props.geometry.computeBoundingBox();
      const bottom = props.geometry.boundingBox!.min.y;
      expect(props.count).toBeGreaterThan(0);
      for (let i = 0; i < props.count; i++) {
        props.getMatrixAt(i, matrix);
        ray.ray.origin.set(matrix.elements[12], 100, matrix.elements[14]);
        const ground = ray.intersectObjects(banks)[0]?.point.y ?? -1.45;
        expect(matrix.elements[13] + bottom * matrix.elements[5], name).toBeLessThanOrEqual(ground);
      }
    }
  });

  it.each([
    ['meadow', meadow, 'meadow:field-arch'], ['forest', forest, 'forest:grove'],
    ['garden', garden, 'garden:pavilion'], ['serpentine', serpentine, 'overlook'],
    ['snowpeak', snowpeak, 'snowpeak:glacier'], ['summit', summit, 'summit:guides'],
    ['canyon', canyon, 'canyon:natural-arch'], ['dunes', dunes, 'dunes:waystation'],
    ['volcano', volcano, 'volcano:caldera'], ['chasm', chasm, 'chasm:buttes'],
    ['harbor', harbor, 'harbor:boats'],
  ] as const)('%s batches tinted landmarks off both road levels and releases resources once', (id, theme, name) => {
    const track = getTrack(id);
    const course = build(track, theme);
    const mesh = course.group.getObjectByName(name) as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(mesh.count).toBeGreaterThan(1);
    expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mesh.material.vertexColors).toBe(true);
    const vertices = mesh.geometry.getAttribute('position');
    for (const attribute of ['normal', 'color', 'uv']) {
      const data = mesh.geometry.getAttribute(attribute);
      expect(data.count).toBe(vertices.count);
      expect(data.array.every(Number.isFinite)).toBe(true);
    }
    const road = new RoadIndex(track);
    const matrix = new THREE.Matrix4(), v = new THREE.Vector3();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      let radius = 0;
      for (let j = 0; j < vertices.count; j++) {
        v.fromBufferAttribute(vertices, j).applyMatrix4(matrix);
        radius = Math.max(radius, Math.hypot(v.x - matrix.elements[12], v.z - matrix.elements[14]));
      }
      for (const deck of [true, false]) {
        expect(road.heightAt(matrix.elements[12], matrix.elements[14], deck, radius)).toBeUndefined();
      }
    }
    const resources = new Set<{ addEventListener(type: 'dispose', callback: () => void): void }>();
    let triangles = 0;
    course.group.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      resources.add(object.geometry);
      if (object instanceof THREE.InstancedMesh) resources.add(object);
      for (const mat of Array.isArray(object.material) ? object.material : [object.material]) {
        resources.add(mat);
        for (const value of Object.values(mat)) if (value instanceof THREE.Texture) resources.add(value);
      }
      triangles += (object.geometry.index?.count ?? object.geometry.getAttribute('position').count) / 3
        * (object instanceof THREE.InstancedMesh ? object.count : 1) * (object.castShadow ? 2 : 1);
    });
    // Additional static check before frustum compaction. Browser counters also include racers and effects.
    expect(triangles).toBeLessThanOrEqual(60 * track.length + 30_000);
    const counts = Array.from(resources, resource => {
      const disposed = vi.fn();
      resource.addEventListener('dispose', disposed);
      return disposed;
    });
    course.dispose();
    course.dispose();
    for (const disposed of counts) expect(disposed).toHaveBeenCalledOnce();
  });

  it('overlaps consecutive rail spans on both sides of bends and straights', () => {
    const track = getTrack('meadow');
    const rails = build(track, meadow).group.getObjectByName('rails') as THREE.InstancedMesh;
    const a = new THREE.Matrix4(), b = new THREE.Matrix4();
    const start = new THREE.Vector3(), end = new THREE.Vector3(), axis = new THREE.Vector3();
    let least = Infinity;
    for (let i = 0; i < rails.count; i++) {
      rails.getMatrixAt(i, a);
      rails.getMatrixAt((i + 2) % rails.count, b);
      axis.setFromMatrixPosition(b).sub(start.setFromMatrixPosition(a)).normalize();
      end.set(0, 0, 0.5).applyMatrix4(a);
      start.set(0, 0, -0.5).applyMatrix4(b);
      least = Math.min(least, end.sub(start).dot(axis));
    }
    expect(least).toBeGreaterThan(0);
  });
});

describe('MEADOW appearance regression', () => {
  it('pins layout 3 seed-127 instance transforms and colors, including distant scenery', () => {
    const { group } = build(getTrack('meadow'), meadow);
    // Pin the linear tint buffers as well as per-instance colors and transforms.
    const golden = [
      ['trunks', 240, 1271931216, undefined, 0x927050, 1915490757],
      ['crowns', 240, 3137921069, 2025846097, 0xffffff, 1218715201],
      ['rocks', 72, 3019604564, undefined, 0xa3b7a6, 867491314],
      ['flowers', 192, 2828696889, undefined, 0xffffff, 3017395125],
      ['peaks', 16, 1853909837, 3119649530, 0x75b99d, 1189649121],
      ['meadow:field-arch', 2, 1623588292, undefined, 0xffffff, 2056605749],
      ['meadow:fences', 16, 1489261867, undefined, 0xffffff, 2548479933],
    ] as const;
    expect(group.getObjectByName('clouds')).toBeUndefined();
    for (const [name, count, matrix, color, baseColor, tint] of golden) {
      const mesh = group.getObjectByName(name) as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
      expect(mesh.count, name).toBe(count);
      expect(hash(mesh.instanceMatrix.array as Float32Array), name).toBe(matrix);
      expect(mesh.instanceColor ? hash(mesh.instanceColor.array as Float32Array) : undefined, name).toBe(color);
      expect(mesh.material.color.getHex(), name).toBe(baseColor);
      expect(mesh.material.vertexColors, name).toBe(true);
      expect(hash(Float32Array.from(mesh.geometry.getAttribute('color').array)), name).toBe(tint);
    }
  });

  it('preserves road, curbs, lighting, sky and fog colors', () => {
    const { group, sky } = build(getTrack('meadow'), meadow);
    const ribbons = group.children.filter((object): object is THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> =>
      object instanceof THREE.Mesh && /^(road$|shoulder:|ground:|line:|surface:)/.test(object.name));
    expect(ribbons.map(mesh => mesh.material.color.getHex())).toEqual([
      0x455359, 0x72ab4e, 0x629e4c, 0xf8f6d8, 0x72ab4e, 0x629e4c, 0xf8f6d8,
      0x99683f, 0xffbe62,
    ]);
    expect(meadow.colors.curb).toEqual([0xeb695f, 0xfff1d1]);
    expect(meadow.colors.sky).toBe(0xa3dce6);
    expect(meadow.fog).toEqual({ color: 0xaed4dc, near: 210, far: 540 });
    expect(meadow.lighting).toEqual({
      hemisphere: { sky: 0xd8f3ff, ground: 0x45633d, intensity: 1.35 },
      sun: { color: 0xfff1d4, intensity: 2.45, position: [70, 100, 40], offset: [55, 85, 35] },
    });
    const skyMaterial = sky.material as THREE.ShaderMaterial;
    expect(skyMaterial.uniforms.top.value.getHex()).toBe(0x299dec);
    expect(skyMaterial.uniforms.bottom.value.getHex()).toBe(0x9cdefd);
    const road = ribbons[0].geometry.getAttribute('position');
    // 384 divisions plus exact samples, width/bank keys and surface boundaries.
    expect(road.count).toBe(3356);
    for (let side = 0; side < 2; side++) {
      expect([road.getX(side), road.getY(side), road.getZ(side)]).toEqual([
        road.getX(road.count - 2 + side), road.getY(road.count - 2 + side), road.getZ(road.count - 2 + side),
      ]);
    }
  });
});

describe('track-driven surfaces', () => {
  it('draws each kind over its exact distance and lane bounds on a different track shape', () => {
    const base = getTrack('meadow');
    const track = buildTrack({
      ...base.def, widthKeys: [], bankKeys: [],
      scale: 1.25,
      roadHalfWidth: 6,
      surfaces: [
        { kind: 'ice', from: 40, to: 97 },
        { kind: 'boost', from: 173, to: 180, offsetMin: -4, offsetMax: -1 },
        { kind: 'jump', from: 240, to: 242.5, offsetMin: 0, offsetMax: 5 },
        { kind: 'dirt', from: 300, to: 325 },
        { kind: 'pit', from: 350, to: 355 },
      ],
    });
    const { group } = build(track, meadow);
    for (const zone of track.def.surfaces) {
      const surface = group.getObjectByName(`surface:${zone.kind}`) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(surface.material.color.getHex()).toBe(meadow.colors.surfaces[zone.kind]);
      expect(surface.material.color.getHex()).not.toBe(meadow.colors.road);
      const positions = surface.geometry.getAttribute('position');
      const segments = positions.count / 2 - 1;
      for (let i = 0; i <= segments; i++) {
        const point = sampleTrack(track, zone.from + i / segments * (zone.to - zone.from));
        for (const [side, offset] of [zone.offsetMin ?? -track.def.roadHalfWidth, zone.offsetMax ?? track.def.roadHalfWidth].entries()) {
          expect(positions.getX(i * 2 + side)).toBeCloseTo(point.x + point.nx * offset, 4);
          expect(positions.getY(i * 2 + side)).toBeCloseTo(point.y + (zone.kind === 'pit' ? -0.24 : 0.1), 4);
          expect(positions.getZ(i * 2 + side)).toBeCloseTo(point.z + point.nz * offset, 4);
        }
      }
      expect(surface.geometry.getIndex()!.count).toBe(segments * 6);
    }
  });

  it('draws a single zone that wraps the finish line along the track, not as one chord', () => {
    const base = getTrack('meadow');
    const surfaces: SurfaceZone[] = [{ kind: 'ice', from: base.length - 60, to: 60 }];
    const { group } = build(buildTrack({ ...base.def, widthKeys: [], bankKeys: [], surfaces }), meadow);
    const positions = (group.getObjectByName('surface:ice') as THREE.Mesh).geometry.getAttribute('position');
    const segments = Math.ceil(384 * 120 / base.length);
    expect(positions.count).toBe((segments + 1) * 2);
    const first = sampleTrack(base, base.length - 60);
    const last = sampleTrack(base, 60);
    expect(positions.getX(0)).toBeCloseTo(first.x + first.nx * -base.def.roadHalfWidth, 4);
    expect(positions.getZ(positions.count - 2)).toBeCloseTo(last.z + last.nz * -base.def.roadHalfWidth, 4);
  });

  it('joins surface zones split across the finish line without extending their bounds', () => {
    const base = getTrack('meadow');
    const surfaces: SurfaceZone[] = [
      { kind: 'ice', from: base.length - 8, to: base.length },
      { kind: 'ice', from: 0, to: 7 },
    ];
    const { group } = build(buildTrack({ ...base.def, widthKeys: [], bankKeys: [], surfaces }), meadow);
    const positions = (group.getObjectByName('surface:ice') as THREE.Mesh).geometry.getAttribute('position');
    const join = (Math.ceil(384 * 8 / base.length) + 1) * 2;
    for (let side = 0; side < 2; side++) {
      expect([positions.getX(join - 2 + side), positions.getY(join - 2 + side), positions.getZ(join - 2 + side)]).toEqual([
        positions.getX(join + side), positions.getY(join + side), positions.getZ(join + side),
      ]);
    }
  });

  it('includes width corners on both sides of a wrapped decal', () => {
    const base = getTrack('meadow');
    const track = buildTrack({ ...base.def, bankKeys: [], widthKeys: [
      { distance: 12.37, roadHalfWidth: 12, wallHalfWidth: 14.5 },
      { distance: base.length - 23.17, roadHalfWidth: 7.2, wallHalfWidth: 9 },
    ], surfaces: [{ kind: 'dirt', from: base.length - 40, to: 30 }] });
    const { group } = build(track, meadow);
    const vertices = (group.getObjectByName('surface:dirt') as THREE.Mesh).geometry.getAttribute('position');
    for (const d of [base.length - 40, base.length - 23.17, base.length, base.length + 12.37, base.length + 30]) {
      const point = sampleTrack(track, d);
      const half = widthAt(track, d).roadHalfWidth;
      for (let side = 0; side < 2; side++) {
        let nearest = Infinity;
        for (let i = side; i < vertices.count; i += 2) {
          nearest = Math.min(nearest, Math.hypot(vertices.getX(i) - point.x - point.nx * (side * 2 - 1) * half,
            vertices.getZ(i) - point.z - point.nz * (side * 2 - 1) * half));
        }
        expect(nearest, `wrapped width at ${d}`).toBeLessThan(0.001);
      }
    }
  });
});

describe('variable widths and batched barriers', () => {
  it('follows 7.2 → 12 m widths at every ribbon sample and rail/post/curb instance, including the seam', () => {
    const base = getTrack('meadow');
    const track = buildTrack({ ...base.def, bankKeys: [], widthKeys: [
      { distance: 0, roadHalfWidth: 7.2, wallHalfWidth: 9 },
      { distance: 101.37, roadHalfWidth: 7.2, wallHalfWidth: 9 },
      { distance: 117.37, roadHalfWidth: 12, wallHalfWidth: 14.5 },
      { distance: 150.83, roadHalfWidth: 12, wallHalfWidth: 14.5 },
      { distance: 166.83, roadHalfWidth: 7.2, wallHalfWidth: 9 },
    ], surfaces: [{ kind: 'dirt', from: 0, to: base.length }] });
    const { group } = build(track, meadow);
    const bounds = (d: number, name: string): number[] => {
      const w = widthAt(track, d);
      if (name === 'road' || name === 'surface:dirt') return [-w.roadHalfWidth, w.roadHalfWidth];
      const [kind, sideText] = name.split(':');
      const side = Number(sideText);
      if (kind === 'shoulder') return [side * w.roadHalfWidth, side * w.wallHalfWidth];
      if (kind === 'ground') return [side * w.wallHalfWidth, side * (w.wallHalfWidth + 22)];
      return [side * (w.roadHalfWidth - 0.16), side * (w.roadHalfWidth + 0.06)];
    };
    for (const name of ['road', 'surface:dirt', 'shoulder:-1', 'shoulder:1', 'ground:-1', 'ground:1', 'line:-1', 'line:1']) {
      const positions = (group.getObjectByName(name) as THREE.Mesh).geometry.getAttribute('position');
      const distances = [...new Set([...Array.from({ length: 385 }, (_, i) => i / 384 * track.length),
        ...track.def.widthKeys!.map(key => key.distance), ...track.samples.map(point => point.distance)])].sort((a, b) => a - b);
      expect(positions.count).toBe(distances.length * 2);
      for (const [i, d] of distances.entries()) {
        const p = sampleTrack(track, d);
        bounds(d, name).forEach((offset, side) => {
          const x = positions.getX(i * 2 + side) - p.x;
          const z = positions.getZ(i * 2 + side) - p.z;
          expect(Math.abs(x * p.nx + z * p.nz - offset), name).toBeLessThan(0.01);
        });
      }
      if (name === 'road') {
        let section = 0;
        let maximumError = 0;
        // Include the curved portions and closing seam, not just the vertices.
        for (let d = 0; d < track.length; d += 0.05) {
          while (distances[section + 1] < d) section++;
          const t = (d - distances[section]) / (distances[section + 1] - distances[section]);
          const p = sampleTrack(track, d);
          bounds(d, name).forEach((offset, side) => {
            const a = section * 2 + side, b = a + 2;
            const x = positions.getX(a) * (1 - t) + positions.getX(b) * t - p.x;
            const z = positions.getZ(a) * (1 - t) + positions.getZ(b) * t - p.z;
            maximumError = Math.max(maximumError, Math.abs(x * p.nx + z * p.nz - offset));
          });
        }
        expect(maximumError).toBeLessThan(0.01);
      }
    }
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const count = Math.floor(track.length / 3);
    const stations = [...new Set([...Array.from({ length: count + 1 }, (_, i) => i / count * track.length),
      ...track.def.widthKeys!.map(key => key.distance)])].sort((a, b) => a - b);
    for (const name of ['rails', 'posts', 'curbs']) {
      const mesh = group.getObjectByName(name) as THREE.InstancedMesh;
      expect(mesh.count).toBe((stations.length - 1) * 2);
      for (let i = 0; i < mesh.count; i++) {
        const section = Math.floor(i / 2);
        const d = (stations[section] + stations[section + 1]) / 2;
        const p = sampleTrack(track, d);
        const w = widthAt(track, d);
        mesh.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix);
        const offset = (position.x - p.x) * p.nx + (position.z - p.z) * p.nz;
        expect(Math.abs(offset - (i % 2 * 2 - 1) * (name === 'curbs' ? w.roadHalfWidth + 0.32 : w.wallHalfWidth))).toBeLessThan(0.01);
      }
    }
  });

  // The first 300 m run along +X, so world X measures arc distance and -Z is
  // lateral offset. Cross sections below inspect mesh edges, not sampled widths.
  function straightTrack() {
    return buildTrack({ ...LEGACY_MEADOW, scale: 1, controlPoints: [
      [0, 0, 0], [100, 0, 0], [200, 0, 0], [300, 0, 0], [400, 0, 0],
      [400, 0, 200], [0, 0, 200], [-100, 0, 200], [-100, 0, 0],
    ], widthKeys: [
      { distance: 0, roadHalfWidth: 7.2, wallHalfWidth: 9 },
      { distance: 101.37, roadHalfWidth: 7.2, wallHalfWidth: 9 },
      { distance: 117.37, roadHalfWidth: 12, wallHalfWidth: 14.5 },
      { distance: 150.83, roadHalfWidth: 12, wallHalfWidth: 14.5 },
      { distance: 166.83, roadHalfWidth: 7.2, wallHalfWidth: 9 },
    ], surfaces: [{ kind: 'dirt', from: 95.13, to: 181.21 }] });
  }

  it('matches ribbon edges every 0.05 m through off-grid width corners and inserts zone endpoints', () => {
    const track = straightTrack();
    const { group } = build(track, meadow);
    for (const name of ['road', 'surface:dirt']) {
      const mesh = group.getObjectByName(name) as THREE.Mesh;
      const positions = mesh.geometry.getAttribute('position');
      for (const distance of [95.13, 101.37, 117.37, 150.83, 166.83, 181.21]) {
        expect(Array.from({ length: positions.count / 2 }, (_, i) => positions.getX(i * 2))
          .some(x => Math.abs(x - distance) < 0.0001)).toBe(true);
      }
      for (let step = 0; step <= 1700; step++) {
        const d = 96 + step * 0.05;
        for (let side = 0; side < 2; side++) {
          let offset: number | undefined;
          for (let row = 0; row < positions.count - 2; row += 2) {
            const a = row + side;
            const b = a + 2;
            const x0 = positions.getX(a), x1 = positions.getX(b);
            if (x0 <= d && d <= x1 && Math.abs(positions.getZ(a)) < 20) {
              const t = (d - x0) / (x1 - x0);
              offset = -(positions.getZ(a) * (1 - t) + positions.getZ(b) * t);
              break;
            }
          }
          expect(offset, `${name} side ${side} at ${d}`).toBeDefined();
          expect(Math.abs(offset! - (side * 2 - 1) * widthAt(track, d).roadHalfWidth)).toBeLessThan(0.01);
        }
      }
    }
  });

  it('places both ends of rails and curbs on widening and narrowing boundaries', () => {
    const track = straightTrack();
    const { group } = build(track, meadow);
    const matrix = new THREE.Matrix4();
    const endpoint = new THREE.Vector3();
    for (const name of ['rails', 'curbs']) {
      const mesh = group.getObjectByName(name) as THREE.InstancedMesh;
      let checked = 0;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        const center = new THREE.Vector3().setFromMatrixPosition(matrix);
        if (center.x < 98 || center.x > 172 || Math.abs(center.z) > 20) continue;
        for (const end of [-0.5, 0.5]) {
          endpoint.set(0, 0, end).applyMatrix4(matrix);
          const w = widthAt(track, endpoint.x);
          const half = name === 'rails' ? w.wallHalfWidth : w.roadHalfWidth + 0.32;
          expect(Math.abs(-endpoint.z - (i % 2 * 2 - 1) * half), `${name} at ${endpoint.x}`).toBeLessThan(0.01);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(80);
    }
  });

  it.each(['pillar', 'block'] as const)('batches three %s bodies and ice 2 + dirt 2 into three meshes', scenery => {
    const base = getTrack('meadow');
    const barriers: Barrier[] = [
      { from: 70, to: 90, center: -2, halfWidth: 2, taper: 4, scenery },
      { from: 180, to: 205, center: 3, halfWidth: 1, taper: 6, scenery },
      { from: base.length - 8, to: 8, center: 0, halfWidth: 1.5, taper: 4, scenery },
    ];
    const track = buildTrack({ ...base.def, widthKeys: [], bankKeys: [], barriers, surfaces: [
      { kind: 'ice', from: 40, to: 50 }, { kind: 'ice', from: 80, to: 90 },
      { kind: 'dirt', from: 120, to: 140 }, { kind: 'dirt', from: base.length - 10, to: 10 },
    ] });
    const { group } = build(track, meadow);
    const mesh = group.getObjectByName(`barriers:${scenery}`) as THREE.InstancedMesh;
    expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(mesh.count).toBe(3);
    expect(mesh.castShadow).toBe(true);
    expect(mesh.geometry.type).toBe(scenery === 'pillar' ? 'CylinderGeometry' : 'BoxGeometry');
    expect(group.children.filter(o => o.name.startsWith('barriers:'))).toHaveLength(1);
    const decals = group.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.name.startsWith('surface:'));
    expect(decals.map(o => o.name).sort()).toEqual(['surface:dirt', 'surface:ice']);
    for (const decal of decals) {
      const mat = decal.material as THREE.MeshStandardMaterial;
      expect(mat.polygonOffset).toBe(true);
      expect(mat.polygonOffsetFactor).toBe(-1);
      const zones = track.def.surfaces.filter(z => `surface:${z.kind}` === decal.name);
      const vertices = zones.reduce((sum, z) => sum + 2 * (1 + Math.ceil(384 * ((z.to - z.from + track.length) % track.length) / track.length)), 0);
      expect(decal.geometry.getAttribute('position').count).toBe(vertices);
      expect(decal.geometry.groups).toHaveLength(0); // A single material draw, even after merging.
    }
    // Resolve the actual instance morphs, as the renderer does. The tips must be
    // on the band endpoints, never on the radius-expanded collision caps.
    const pose = new THREE.Mesh(mesh.geometry, mesh.material);
    const point = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    barriers.forEach((barrier, index) => {
      mesh.getMorphAt(index, pose);
      mesh.getMatrixAt(index, matrix);
      const span = (barrier.to - barrier.from + track.length) % track.length;
      for (const distance of [barrier.from, barrier.from + span]) {
        const tip = sampleTrack(track, distance);
        let nearest = Infinity;
        for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
          pose.getVertexPosition(i, point).applyMatrix4(matrix);
          nearest = Math.min(nearest, Math.hypot(point.x - tip.x - tip.nx * barrier.center, point.z - tip.z - tip.nz * barrier.center));
        }
        expect(nearest).toBeLessThan(0.001);
      }
      const middle = sampleTrack(track, barrier.from + span / 2);
      for (const side of [-1, 1]) {
        let nearest = Infinity;
        for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
          pose.getVertexPosition(i, point).applyMatrix4(matrix);
          nearest = Math.min(nearest, Math.hypot(point.x - middle.x - middle.nx * (barrier.center + side * barrier.halfWidth),
            point.z - middle.z - middle.nz * (barrier.center + side * barrier.halfWidth)));
        }
        expect(nearest).toBeLessThan(0.001);
      }
    });
  });

  it('documents M1-01 Minor (3): the taper approximation permits at most 0.101 m of circle penetration', () => {
    const barrier: Barrier = { from: 40, to: 60, center: 0, halfWidth: 2, taper: 4, scenery: 'pillar' };
    const track = buildTrack({ ...straightTrack().def, barriers: [barrier] });
    const { group } = build(track, meadow);
    const mesh = group.getObjectByName('barriers:pillar') as THREE.InstancedMesh;
    const pose = new THREE.Mesh(mesh.geometry, mesh.material);
    mesh.getMorphAt(0, pose);
    mesh.getMatrixAt(0, pose.matrix);
    pose.matrixAutoUpdate = false;
    pose.updateMatrixWorld(true);
    const exclusion = exclusionAt(track, barrier, 42, 0)!;
    const bodyHalf = 1; // Halfway up the 0 → 2 m taper.
    expect(exclusion.max - bodyHalf).toBe(KART_RADIUS);
    // Measure the actual rendered side from the collision boundary. Removing
    // this penetration needs a true disk expansion in physics; shrinking the
    // visible band would violate the required ±0.01 m match to half(d).
    const normal = exclusion.normalAt(exclusion.max);
    const ray = new THREE.Raycaster(new THREE.Vector3(42, 0.6, -exclusion.max),
      new THREE.Vector3(-normal.d, 0, normal.offset));
    const normalClearance = ray.intersectObject(pose, false)[0].distance;
    expect(normalClearance).toBeCloseTo(KART_RADIUS / Math.hypot(1, 0.5), 4);
    expect(KART_RADIUS - normalClearance).toBeGreaterThan(0.1);
    expect(KART_RADIUS - normalClearance).toBeLessThan(0.101);
  });

  it.each(['pillar', 'block'] as const)('matches the visible %s taper to half(d) at 1, 2 and 3 m', scenery => {
    const base = straightTrack();
    const barriers: Barrier[] = [
      { from: 60, to: 80, center: -2, halfWidth: 2, taper: 4, scenery },
      { from: 110, to: 138, center: 3, halfWidth: 2, taper: 8, scenery },
      { from: 180, to: 186, center: 0, halfWidth: 2, taper: 4, scenery },
    ];
    const track = buildTrack({ ...base.def, barriers });
    const { group } = build(track, meadow);
    const mesh = group.getObjectByName(`barriers:${scenery}`) as THREE.InstancedMesh;
    if (scenery === 'pillar') {
      expect((mesh.geometry as THREE.CylinderGeometry).parameters.radialSegments % 12).toBe(0);
    }
    const pose = new THREE.Mesh(mesh.geometry, mesh.material);
    pose.matrixAutoUpdate = false;
    const ray = new THREE.Raycaster();
    barriers.forEach((barrier, index) => {
      mesh.getMorphAt(index, pose);
      mesh.getMatrixAt(index, pose.matrix);
      pose.updateMatrixWorld(true);
      for (const d of [barrier.from + 1, barrier.from + 2, barrier.from + 3,
        barrier.to - 1, barrier.to - 2, barrier.to - 3]) {
        const half = exclusionAt(track, barrier, d, 0)!.halfWidth - KART_RADIUS;
        for (const side of [-1, 1]) {
          // Raycast the rendered triangles at mid-height; vertex-only tests miss
          // a chord cutting across the taper join or a narrowed circular section.
          ray.set(new THREE.Vector3(d, 0.6, -(barrier.center + side * 10)), new THREE.Vector3(0, 0, side));
          const hits = ray.intersectObject(pose, false);
          expect(hits.length, `${scenery} at ${d}, side ${side}`).toBeGreaterThan(0);
          expect(Math.abs(10 - hits[0].distance - half)).toBeLessThan(0.01);
        }
      }
    });
  });

  it('temple reads as a jungle ruin: distinct ground and 3+ scenery kinds meadow lacks (M12-03)', () => {
    // Compare the authored palette in display sRGB, where HSL lightness is defined.
    const hsl = (hex: number) => new THREE.Color(hex).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
    const a = hsl(temple.colors.ground), b = hsl(meadow.colors.ground);
    const hueDiff = Math.min(Math.abs(a.h - b.h), 1 - Math.abs(a.h - b.h)) * 360;
    expect(hueDiff >= 25 || Math.abs(a.l - b.l) >= 0.12).toBe(true);
    expect(temple.colors.ground).toBe(0x3f6a3c);
    expect(temple.colors.road).toBe(0x8c8577);
    expect(temple.fog.color).toBe(0x9fb98a);
    const names = (theme: typeof temple) => {
      const found = new Set<string>();
      build(getTrack('temple'), theme).group.traverse(o => { if (o.name.startsWith('temple:') || o.name.startsWith('meadow:')) found.add(o.name.split(':')[1]!); });
      return found;
    };
    const kinds = names(temple);
    for (const kind of ['pyramids', 'mossColumns', 'arches', 'vines']) expect(kinds.has(kind), kind).toBe(true);
    const course = build(getTrack('temple'), temple);
    const counts = (n: string) => (course.group.getObjectByName(n) as THREE.InstancedMesh).count;
    expect(counts('temple:pyramids')).toBe(6);
    expect(counts('temple:mossColumns')).toBeGreaterThan(0);
    expect(counts('temple:arches')).toBeGreaterThan(0);
    expect(counts('temple:vines')).toBeGreaterThan(0);
    expect([counts('temple:mossColumns'), counts('temple:arches'), counts('temple:vines')]).toEqual([24, 18, 40]);
  });

  it('aqueduct pins ochre stone, turquoise water and linked four-span arcades', () => {
    expect(RENDER_BASELINE.aqueduct!.drawCalls).toBeLessThanOrEqual(Math.max(...Object.entries(RENDER_BASELINE)
      .filter(([id]) => id !== 'aqueduct').map(([, baseline]) => baseline!.drawCalls)));
    expect([aqueduct.colors.ground, aqueduct.colors.road, aqueduct.colors.deck, aqueduct.fog.color])
      .toEqual([0x96996b, 0x9a805a, 0xd8b878, 0xd8dfce]);
    const track = getTrack('aqueduct'), before = structuredClone(track);
    const { group } = build(track, aqueduct);
    const arches = group.getObjectByName('aqueduct:arches') as THREE.InstancedMesh;
    const water = group.getObjectByName('aqueduct:water') as THREE.InstancedMesh;
    expect(water.instanceMatrix.array).toEqual(arches.instanceMatrix.array);
    const end = new THREE.Vector3(), start = new THREE.Vector3(), pose = new THREE.Matrix4();
    for (let i = 0; i < water.count; i++) {
      water.getMatrixAt(i, pose);
      start.set(0, 11.07, -6).applyMatrix4(pose);
      if (i % 4) expect(start.distanceTo(end)).toBeLessThan(0.0001);
      end.set(0, 11.07, 6).applyMatrix4(pose);
    }
    const index = new RoadIndex(track), matrix = new THREE.Matrix4(), position = new THREE.Vector3();
    for (const [mesh, color] of [[arches, 0xc49b5d], [water, 0x328e9b]] as const) {
      expect(mesh.count).toBe(24);
      expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect((mesh.material as THREE.MeshStandardMaterial).color.getHex()).toBe(color);
      expect(mesh.instanceColor).toBeNull();
      expect(Array.isArray(mesh.material)).toBe(false);
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix);
        expect(index.heightAt(position.x, position.z, false, 10)).toBeUndefined();
        expect(index.heightAt(position.x, position.z, true, 10)).toBeUndefined();
      }
    }
    expect(track).toEqual(before);
  });

  it.each([0, Math.PI / 15])('aqueduct distinguishes both crossing levels and leaves open upper edges (bank %s)', roll => {
    const def = figureEightCourse(), { lower, upper } = figureEightCrossings(def);
    const track = buildTrack({ ...def, bankKeys: [
      { distance: upper - 40, roll: 0 }, { distance: upper - 20, roll },
      { distance: upper + 20, roll }, { distance: upper + 40, roll: 0 },
    ] });
    const index = new RoadIndex(track), low = sampleTrack(track, lower), high = sampleTrack(track, upper);
    expect(index.heightAt(high.x, high.z, true)).toBeCloseTo(high.y, 8);
    expect(index.heightAt(high.x, high.z, false)).toBeCloseTo(low.y, 8);
    expect(index.heightAt(high.x, high.z, true, 0, high.y - 0.6)).toBeUndefined();
    const { group } = build(track, aqueduct);
    const deck = group.getObjectByName('decks') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const road = group.getObjectByName('road') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect([road.material.color.getHex(), deck.material.color.getHex()]).toEqual([0x9a805a, 0xd8b878]);
    expect(group.children.filter(child => child.name.startsWith('aqueduct:'))).toHaveLength(5);
    const span = track.def.decks![0];
    for (const side of [-1, 1]) {
      const edge = group.getObjectByName(`aqueduct:fall-edge:${side}`) as THREE.Mesh;
      expect(edge.geometry.getAttribute('position').count).toBe(Math.ceil((span.to - span.from) / 2) * 24);
      const vertices = edge.geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) {
        const offset = (vertices.getX(i) - high.x) * high.nx + (vertices.getZ(i) - high.z) * high.nz;
        expect(Math.sign(offset)).toBe(side);
        expect(vertices.getY(i)).toBeLessThan(surfaceHeightAt(track, upper, offset) + 0.061);
      }
    }
    const plain = build(track, meadow), matrix = new THREE.Matrix4(), position = new THREE.Vector3();
    for (const name of ['rails', 'posts']) {
      const kept = group.getObjectByName(name) as THREE.InstancedMesh;
      const original = plain.group.getObjectByName(name) as THREE.InstancedMesh;
      const lowerMatrices: number[][] = [];
      let upperCount = 0;
      for (let i = 0; i < original.count; i++) {
        original.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix);
        const y = index.heightAt(position.x, position.z, true, 0.5);
        if (y !== undefined && Math.abs(position.y - y) < 1.5) upperCount++;
        else lowerMatrices.push(matrix.toArray());
      }
      expect(upperCount).toBeGreaterThan(0);
      expect(kept.count).toBe(original.count - upperCount);
      for (let i = 0; i < kept.count; i++) {
        kept.getMatrixAt(i, matrix);
        expect(matrix.toArray()).toEqual(lowerMatrices[i]);
      }
    }
  });

  it('aqueduct exposes the full upper fall spans while retaining the lower crossing road', () => {
    const track = getTrack('aqueduct'), index = new RoadIndex(track);
    const { group } = build(track, aqueduct);
    group.updateMatrixWorld(true);
    const surfaces = ['road', 'decks', 'shoulder:-1', 'shoulder:1', 'ground:-1', 'ground:1']
      .map(name => group.getObjectByName(name)!);
    const ray = new THREE.Raycaster();
    const heights = (distance: number, offset: number) => {
      const point = sampleTrack(track, distance);
      ray.set(new THREE.Vector3(point.x + point.nx * offset, point.y + 10, point.z + point.nz * offset),
        new THREE.Vector3(0, -1, 0));
      return ray.intersectObjects(surfaces, false).map(hit => hit.point.y);
    };
    const falls = track.def.surfaces.filter(zone => zone.kind === 'fall');
    expect(falls).toHaveLength(2);
    for (const fall of falls) {
      const side = fall.offsetMin! < 0 ? -1 : 1;
      const edge = group.getObjectByName(`aqueduct:fall-edge:${side}`) as THREE.Mesh;
      expect(edge.geometry.getAttribute('position').count).toBe(Math.ceil((fall.to - fall.from) / 2) * 24);
      const offset = (fall.offsetMin! + fall.offsetMax!) / 2;
      for (const distance of [fall.from + 5, (fall.from + fall.to) / 2, fall.to - 5,
        ...track.def.decks!.map(deck => (deck.from + deck.to) / 2)]) {
        // Ribbon triangles interpolate across changing bank keys (centimetre tolerance).
        expect(Math.abs(heights(distance, 0)[0] - surfaceHeightAt(track, distance, 0) - 0.06)).toBeLessThan(0.03);
        expect(heights(distance, offset).every(y => y < surfaceHeightAt(track, distance, offset) - 1)).toBe(true);
      }
    }
    const span = track.def.decks![0];
    const upper = track.samples.filter(point => point.distance > span.from && point.distance < span.to)
      .reduce((best, point) => Math.hypot(point.x, point.z) < Math.hypot(best.x, best.z) ? point : best);
    const lower = projectToTrack(track, upper.x, upper.z, undefined, 0);
    expect(index.heightAt(upper.x, upper.z, true)).toBeCloseTo(upper.y, 5);
    expect(index.heightAt(upper.x, upper.z, false)).toBeCloseTo(lower.height, 5);
    expect(upper.y - lower.height).toBeGreaterThan(10);
    expect(heights(lower.distance, 0).some(y => Math.abs(y - lower.height - 0.06) < 0.01)).toBe(true);
  });

  it.each([
    ['meadow', meadow], ['canyon', canyon], ['snowpeak', snowpeak], ['neon', neon],
    ['harbor', harbor], ['forest', forest], ['volcano', volcano], ['skyline', skyline],
    ['dunes', dunes], ['garden', garden], ['speedway', speedway], ['bayou', bayou],
    ['cavern', cavern], ['temple', temple], ['serpentine', serpentine], ['lunar', lunar],
    ['summit', summit], ['chasm', chasm], ['velodrome', velodrome], ['spire', spire],
    ['aqueduct', aqueduct], ['aurora', aurora], ['foundry', foundry], ['coral', coral],
  ] as const)('%s stays within its measured mesh budget', (id, theme) => {
    const track = getTrack(id);
    const motionMeshes = (track.def.barriers ?? []).filter(barrier => barrier.motion).length
      + track.def.surfaces.filter(zone => zone.kind === 'spin').length;
    const course = build(track, theme);
    const baseline = RENDER_BASELINE[id];
    if (baseline === null) {
      // Tripwire: replacing the scaffold requires a measured row in the same change.
      expect(trackRegistry.scaffoldIds(), id).toContain(id);
      expect(meshCount(course.group)).toBe(RENDER_BASELINE.meadow!.meshes);
      expect(theme).toEqual(meadow);
      return;
    }
    // A MEADOW-layout scaffold must not keep a stale render row (same guard as handling's BASELINE).
    expect(trackRegistry.scaffoldIds(), id).not.toContain(id);
    // Tripwire: every course needs measured, non-null render values (no pending rows).
    for (const value of Object.values(baseline)) expect(Number.isInteger(value) && value > 0, `${id} ${value}`).toBe(true);
    expect(meshCount(course.group)).toBe(baseline.meshes);
    const markers = course.group.getObjectByName('corner:markers') as THREE.InstancedMesh;
    expect(markers.count).toBeGreaterThan(0);
    const road = new RoadIndex(track);
    const point = new THREE.Vector3();
    course.group.updateMatrixWorld();
    for (const name of ['grid:grandstand', 'grid:control', 'grid:pennants']) {
      const mesh = course.group.getObjectByName(name) as THREE.Mesh | undefined;
      if (id === 'skyline' && name === 'grid:pennants') {
        expect(mesh).toBeInstanceOf(THREE.Mesh);
        const vertices = mesh!.geometry.getAttribute('position');
        const sockets = new Set<string>();
        for (let j = 0; j < vertices.count; j++) {
          point.fromBufferAttribute(vertices, j);
          const { distance, offset } = projectToTrack(track, point.x, point.z);
          const half = widthAt(track, distance).wallHalfWidth;
          expect(Math.abs(offset)).toBeGreaterThan(half - 0.2);
          if (point.y < sampleTrack(track, distance).y + 0.3)
            sockets.add(`${Math.sign(offset)}:${Math.round(distance > track.length / 2 ? distance - track.length : distance)}`);
        }
        expect(sockets.size).toBe(14);
        continue;
      }
      if (theme.terrain || id === 'cavern' || id === 'velodrome') {
        expect(mesh).toBeUndefined();
        continue;
      }
      expect(mesh).toBeInstanceOf(THREE.Mesh);
      const vertices = mesh!.geometry.getAttribute('position');
      let clear = true;
      for (let j = 0; j < vertices.count && clear; j++) {
        point.fromBufferAttribute(vertices, j).applyMatrix4(mesh!.matrixWorld);
        clear = road.heightAt(point.x, point.z, false, 0.35) === undefined
          && road.heightAt(point.x, point.z, true, 0.35) === undefined;
      }
      expect(clear, name).toBe(true);
    }
    expect(course.group.getObjectByName('motion')!.children).toHaveLength(motionMeshes);
  });
});

function motionTrack(rate = 0.75, phase = 0): Track {
  return buildTrack({ ...islandTrack().def, widthKeys: undefined, splits: undefined, racingLine: [],
    barriers: [
      { from: 60, to: 80, center: -2, halfWidth: 2, taper: 4, scenery: 'block',
        motion: { kind: 'sweep', amplitude: 3, period: 8, phase } },
      { from: 110, to: 138, center: 3, halfWidth: 2, taper: 8, scenery: 'pillar',
        motion: { kind: 'gate', amplitude: 0, period: 8, phase, minWidth: 0.5 } },
    ], surfaces: [{ kind: 'spin', from: 180, to: 190, offsetMin: -2, offsetMax: 8, rate }],
  });
}

describe('moving bands and spin floors', () => {
  it.each([0.75, -0.75])('matches sim positions, widths and heading at each quarter cycle (rate %s)', rate => {
    const track = motionTrack(rate);
    const course = build(track, neon);
    const motionGroup = course.group.getObjectByName('motion') as THREE.Group;
    expect(motionGroup).toBeInstanceOf(THREE.Group);
    expect(motionGroup.parent).toBe(course.group);
    expect(motionGroup.children).toHaveLength(3);
    expect(course.group.getObjectByName('barriers:block')).toBeUndefined();
    expect(course.group.getObjectByName('barriers:pillar')).toBeUndefined();
    expect(course.group.getObjectByName('surface:spin')).toBeUndefined();
    const period = track.def.barriers![0].motion!.period;
    // Seek backwards too: a predictor correction must not accumulate rotation.
    for (const time of [0, period / 4, period / 2, period / 4, 0]) {
      course.update(time);
      track.def.barriers!.forEach((barrier, index) => {
        const mesh = motionGroup.getObjectByName(`motion:barrier:${index}`) as THREE.Mesh;
        const point = sampleTrack(track, (barrier.from + barrier.to) / 2);
        const center = barrierCenterAt(barrier, time);
        expect(mesh.position.x).toBeCloseTo(point.x + point.nx * center, 6);
        expect(mesh.position.z).toBeCloseTo(point.z + point.nz * center, 6);
        const lateral = (mesh.position.x - point.x) * point.nx + (mesh.position.z - point.z) * point.nz;
        expect(lateral).toBeCloseTo(center, 6);
        expect(mesh.scale.x).toBeCloseTo(barrierHalfWidthAt(barrier, time), 6);
        expect(mesh.scale.y).toBe(1);
        expect(mesh.scale.z).toBe(1);
      });
      const disc = motionGroup.getObjectByName('motion:spin:0') as THREE.Mesh<THREE.CircleGeometry>;
      expect(disc.rotation.y).toBeCloseTo(rate * time, 6);
      expect(disc.rotation.x).toBe(0);
      expect(disc.rotation.z).toBe(0);
      expect(disc.geometry.parameters.radius).toBe(5);
      const point = sampleTrack(track, 185);
      expect(disc.position.x).toBeCloseTo(point.x + point.nx * 3, 6);
      expect(disc.position.z).toBeCloseTo(point.z + point.nz * 3, 6);
      expect(disc.position.y).toBeCloseTo(point.y + 0.12, 6);
    }
  });

  it('initializes nonzero phases and gives exactly three single-material draws without shadow passes', () => {
    const track = motionTrack(0.75, Math.PI / 3);
    const plain = build(buildTrack({ ...track.def, barriers: [], surfaces: [] }), meadow);
    const course = build(track, meadow);
    expect(meshCount(course.group) - meshCount(plain.group)).toBe(3);
    const motionGroup = course.group.getObjectByName('motion')!;
    motionGroup.children.forEach(object => {
      expect(object).toBeInstanceOf(THREE.Mesh);
      expect(object).not.toBeInstanceOf(THREE.InstancedMesh);
      const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(Array.isArray(mesh.material)).toBe(false);
      expect(mesh.castShadow).toBe(false);
      expect(mesh.material.emissiveIntensity).toBeGreaterThan(0);
    });
    track.def.barriers!.forEach((barrier, index) => {
      const mesh = motionGroup.getObjectByName(`motion:barrier:${index}`) as THREE.Mesh;
      const point = sampleTrack(track, (barrier.from + barrier.to) / 2);
      expect(mesh.position.z).toBeCloseTo(point.z + point.nz * barrierCenterAt(barrier, 0), 6);
      expect(mesh.scale.x).toBeCloseTo(barrierHalfWidthAt(barrier, 0), 6);
      expect((mesh.material as THREE.MeshStandardMaterial).emissive.getHex()).toBe(meadow.colors.barrier ?? meadow.colors.post);
    });
    const disc = motionGroup.getObjectByName('motion:spin:0') as THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial>;
    expect(disc.material.emissive.getHex()).toBe(meadow.colors.surfaces.spin);
    expect(disc.material.map).toBeInstanceOf(THREE.DataTexture);
    expect(disc.material.emissiveMap).toBe(disc.material.map);
    const pixels = (disc.material.map as THREE.DataTexture).image.data!;
    expect(new Set(pixels).size).toBeGreaterThan(1);
  });

  it('keeps static bands batched and uses NEON emissive colors only for motion', () => {
    const base = motionTrack();
    const track = buildTrack({ ...base.def, barriers: [...base.def.barriers!,
      { from: 230, to: 250, center: 0, halfWidth: 2, scenery: 'block' },
    ] });
    const course = build(track, neon);
    const batch = course.group.getObjectByName('barriers:block') as THREE.InstancedMesh;
    expect(batch.count).toBe(1);
    const band = course.group.getObjectByName('motion:barrier:0') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const disc = course.group.getObjectByName('motion:spin:0') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(band.material.emissive.getHex()).toBe(neon.colors.motionBarrier);
    expect(disc.material.emissive.getHex()).toBe(neon.colors.motionSpin);
  });

  it('clears and detaches motion, returning renderer geometry memory to its pre-course value', () => {
    // Use Three's real renderer memory accounting in Node. Only GPU buffer/VAO
    // deletion is stubbed; WebGLGeometries owns increments and dispose listeners.
    const gl = {} as WebGLRenderingContext;
    const renderer = { info: new WebGLInfo(gl) };
    // @types/three omits the fourth bindingStates argument present in r180.
    const geometries = Reflect.construct(WebGLGeometries, [gl, { remove() {} }, renderer.info,
      { releaseStatesOfGeometry() {} }]) as WebGLGeometries;
    const existing = new THREE.Mesh(new THREE.BoxGeometry());
    geometries.get(existing, existing.geometry);
    const before = renderer.info.memory.geometries;
    const course = build(motionTrack(), neon);
    const motionGroup = course.group.getObjectByName('motion')!;
    const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>();
    course.group.traverse(object => {
      if (object instanceof THREE.Mesh) geometries.get(object, object.geometry);
    });
    motionGroup.children.forEach(object => {
      const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      resources.add(mesh.geometry).add(mesh.material);
      if (mesh.material.map) resources.add(mesh.material.map);
    });
    const disposals = [...resources].map(resource => {
      const disposed = vi.fn();
      resource.addEventListener('dispose', disposed);
      return disposed;
    });
    expect(renderer.info.memory.geometries).toBeGreaterThan(before + 3);
    course.dispose();
    course.dispose();
    expect(motionGroup.children).toHaveLength(0);
    expect(motionGroup.parent).toBeNull();
    expect(course.group.children).not.toContain(motionGroup);
    expect(course.group.getObjectByName('motion')).toBeUndefined();
    expect(renderer.info.memory.geometries).toBe(before);
    disposals.forEach(disposed => expect(disposed).toHaveBeenCalledOnce());
    existing.geometry.dispose();
    (existing.material as THREE.Material).dispose();
  });

  it('disposes the standalone motion owner without removing its parent or siblings', () => {
    const parent = new THREE.Group();
    const sibling = new THREE.Group();
    parent.add(sibling);
    const updater = buildMotion(motionTrack(), neon, parent);
    const motionGroup = parent.getObjectByName('motion')!;
    updater.update(2);
    updater.dispose();
    expect(motionGroup.children).toHaveLength(0);
    expect(motionGroup.parent).toBeNull();
    expect(parent.children).toEqual([sibling]);
  });
});

describe('M6-09 pit rims and island clearance on real courses', () => {
  it.each([['volcano', volcano], ['skyline', skyline], ['canyon', canyon]] as const)(
    '%s pit decals follow the rim road height within 0.05 m', (id, theme) => {
      const track = getTrack(id);
      const { group } = build(track, theme);
      const pits = track.def.surfaces.filter(zone => zone.kind === 'pit');
      expect(pits.length).toBeGreaterThan(0);
      // The dark pit floor is recessed (and SKYLINE removes it for open air).
      // Warning paint is a separate decal on surviving asphalt at the rim.
      const vertices = (group.getObjectByName('pit-rims') as THREE.Mesh).geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) {
        const p = projectToTrack(track, vertices.getX(i), vertices.getZ(i), undefined, vertices.getY(i));
        expect(Math.abs(vertices.getY(i) - surfaceHeightAt(track, p.distance, p.offset) - 0.06),
          `${id} decal vertex ${i}`).toBeLessThanOrEqual(0.05);
      }
    });

  it.each([['volcano', volcano], ['skyline', skyline], ['canyon', canyon]] as const)(
    '%s has no wall or edge-ribbon vertices inside a pit', (id, theme) => {
      const track = getTrack(id);
      const { group } = build(track, theme);
      const pits = track.def.surfaces.filter(zone => zone.kind === 'pit');
      const matrix = new THREE.Matrix4(), point = new THREE.Vector3();
      let checked = 0;
      for (const name of ['rails', 'posts', 'curbs', 'line:-1', 'line:1', 'shoulder:-1', 'shoulder:1']) {
        const mesh = group.getObjectByName(name) as THREE.Mesh;
        const vertices = mesh.geometry.getAttribute('position');
        const count = mesh instanceof THREE.InstancedMesh ? mesh.count : 1;
        for (let instance = 0; instance < count; instance++) {
          if (mesh instanceof THREE.InstancedMesh) mesh.getMatrixAt(instance, matrix);
          else matrix.identity();
          for (let i = 0; i < vertices.count; i++) {
            point.fromBufferAttribute(vertices, i).applyMatrix4(matrix);
            // Local pit projections avoid confusing SKYLINE's two crossing levels.
            for (const pit of pits) {
              const center = sampleTrack(track, (pit.from + pit.to) / 2);
              if (Math.hypot(point.x - center.x, point.z - center.z) > 40) continue;
              const p = projectToTrack(track, point.x, point.z, center.distance, point.y);
              // sampleTrack interpolates normals, whereas projection uses the
              // centreline chords: rim vertices differ by < 0.1 m on bends.
              const lipTolerance = mesh instanceof THREE.InstancedMesh ? 0.02 : 0.1;
              if (p.distance <= pit.from + lipTolerance || p.distance >= pit.to - lipTolerance) continue;
              checked++;
              const half = widthAt(track, p.distance).roadHalfWidth;
              expect(p.offset > (pit.offsetMin ?? -half) + 0.01
                && p.offset < (pit.offsetMax ?? half) - 0.01, `${id} ${name} at ${p.distance}/${p.offset}`).toBe(false);
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(0);
    });

  it.each([['harbor', harbor], ['skyline', skyline], ['canyon', canyon], ['neon', neon]] as const)(
    '%s scatters no scenery in island sections narrower than 3 m', (id, theme) => {
      const track = getTrack(id);
      const { group } = build(track, theme);
      const islands = track.def.barriers!.filter(b => b.scenery === 'rock' || b.scenery === 'building');
      expect(islands.length).toBeGreaterThan(0);
      const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), scale = new THREE.Vector3();
      for (const barrier of islands) {
        const halfAt = (d: number) => barrier.halfWidth * Math.min(1,
          (d - barrier.from) / barrier.taper!, (barrier.to - d) / barrier.taper!);
        const props = group.getObjectByName(`island-scenery:${barrier.scenery}`) as THREE.InstancedMesh;
        expect(props.count).toBeGreaterThan(0);
        const candidates = Math.floor((barrier.to - barrier.from) / 6);
        expect(props.count).toBeLessThan(candidates); // Both actual tapered noses reproduce the old needles.
        for (let i = 0; i < props.count; i++) {
          props.getMatrixAt(i, matrix);
          position.setFromMatrixPosition(matrix);
          scale.setFromMatrixScale(matrix);
          const p = projectToTrack(track, position.x, position.z, undefined, position.y - scale.y / 2);
          const half = halfAt(p.distance);
          expect(2 * half, `${id} scenery at ${p.distance}`).toBeGreaterThanOrEqual(3 - 1e-4);
          expect(scale.x).toBeGreaterThanOrEqual(2 - 1e-4);
          // The complete footprint fits the tapered island, with 0.25 m on each side.
          for (const d of [p.distance - scale.z / 2, p.distance + scale.z / 2]) {
            expect(scale.x + 0.5).toBeLessThanOrEqual(2 * halfAt(d) + 1e-3);
          }
        }
      }
    });
});

describe('island splits', () => {
  it.each(['rock', 'building'] as const)('draws the %s island body and scenery every 6 m where its footprint clears the nose', scenery => {
    const track = islandTrack(scenery);
    const barrier = track.def.barriers![0];
    const { group } = build(track, canyon);
    const ribbon = group.getObjectByName('islands') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(ribbon.material.color.getHex()).toBe(canyon.colors.ground);
    const vertices = ribbon.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      const distance = vertices.getX(i);
      const half = barrier.halfWidth * Math.min(1, (distance - barrier.from) / barrier.taper!,
        (barrier.to - distance) / barrier.taper!);
      expect(-vertices.getZ(i)).toBeCloseTo(barrier.center + (i % 2 * 2 - 1) * half, 4);
      expect(vertices.getY(i)).toBeCloseTo(0.06 + 0.15, 4);
    }
    for (const d of [barrier.from, barrier.from + barrier.taper!, barrier.to - barrier.taper!, barrier.to]) {
      expect(Array.from({ length: vertices.count }, (_, i) => vertices.getX(i)).some(x => Math.abs(x - d) < 0.001)).toBe(true);
    }
    expect(group.children.filter(o => o.name.startsWith('island-scenery:'))).toHaveLength(1);
    expect(group.children.some(o => o.name === `barriers:${scenery}`)).toBe(false);
    const props = group.getObjectByName(`island-scenery:${scenery}`) as THREE.InstancedMesh;
    expect(props).toBeInstanceOf(THREE.InstancedMesh);
    expect(props.count).toBeGreaterThan(0);
    expect(props.count).toBeLessThan(Math.floor((barrier.to - barrier.from) / 6));
    expect(props.geometry.type).toBe(scenery === 'rock' ? 'DodecahedronGeometry' : 'BoxGeometry');
    const matrix = new THREE.Matrix4();
    const heights: number[] = [];
    const positions: number[] = [];
    props.geometry.computeBoundingBox();
    for (let i = 0; i < props.count; i++) {
      props.getMatrixAt(i, matrix);
      const bounds = props.geometry.boundingBox!.clone().applyMatrix4(matrix);
      const height = bounds.max.y - bounds.min.y;
      heights.push(height);
      positions.push(new THREE.Vector3().setFromMatrixPosition(matrix).x);
      expect(height).toBeGreaterThanOrEqual(scenery === 'rock' ? 2 : 4);
      expect(height).toBeLessThanOrEqual(scenery === 'rock' ? 4 : 8);
      expect(bounds.min.y).toBeCloseTo(0.21, 5);
      if (props.castShadow) expect(height).toBeLessThanOrEqual(4);
    }
    expect(Math.max(...heights)).toBeGreaterThanOrEqual(4);
    positions.slice(1).forEach((x, i) => expect(x - positions[i]).toBeCloseTo(6, 4));
  });

  it.each([undefined, 'CANYON FORK'])('places two lane labels outside the walls 30 m before the nose (%s)', name => {
    const base = islandTrack();
    const split = { ...base.def.splits![0], name };
    const track = buildTrack({ ...base.def, splits: [split] });
    drawText.mockClear();
    const { group } = build(track, canyon);
    const signs = group.children.filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.name.startsWith('lane-sign:'));
    expect(signs).toHaveLength(2);
    expect(drawText.mock.calls.map(call => call[0]).filter(text => /SHORT|SAFE/.test(String(text))))
      .toEqual(name ? [`${name} SAFE`, `${name} SHORT`] : ['SAFE', 'SHORT']);
    signs.forEach((sign, side) => {
      expect(sign.position.x).toBeCloseTo(split.from - 30, 4);
      expect(Math.abs(sign.position.x - (track.def.barriers![0].from - 30))).toBeLessThanOrEqual(1);
      expect(Math.abs(sign.position.z)).toBeGreaterThanOrEqual(widthAt(track, split.from - 30).wallHalfWidth + 0.25);
      expect(Math.sign(-sign.position.z)).toBe(side === 0 ? -1 : 1);
      expect((sign.material as THREE.MeshBasicMaterial).map).toBeInstanceOf(THREE.CanvasTexture);
      const normal = new THREE.Vector3(0, 0, 1).applyEuler(sign.rotation);
      const point = sampleTrack(track, split.from - 30);
      expect(normal.dot(new THREE.Vector3(-point.tx, 0, -point.tz))).toBeCloseTo(1, 5);
    });
  });

  it('merges ice 2 + dirt 1 + pit 1 into three decals and exposes a pit 0.3 m below the road', () => {
    const track = islandTrack();
    const { group } = build(track, canyon);
    const decals = group.children.filter(o => o.name.startsWith('surface:'));
    expect(decals.map(o => o.name).sort()).toEqual(['surface:dirt', 'surface:ice', 'surface:pit']);
    const pit = group.getObjectByName('surface:pit') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(pit.material.color.getHex()).toBe(canyon.colors.surfaces.pit);
    const vertices = pit.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) expect(vertices.getY(i)).toBeCloseTo(0.06 - 0.3, 4);
    group.updateMatrixWorld(true);
    const road = group.getObjectByName('road')!;
    for (const [distance, offset, expected] of [[150, 11, 'surface:pit'], [150, -11, 'road'], [144, 11, 'road'], [156, 11, 'road']] as const) {
      const ray = new THREE.Raycaster(new THREE.Vector3(distance, 10, -offset), new THREE.Vector3(0, -1, 0));
      expect(ray.intersectObjects([road, pit], false)[0]?.object.name).toBe(expected);
    }
  });

  // Island mesh budget, measured against the same course without islands and splits (CANYON and NEON each
  // measured +4 with one island): one merged island ribbon + one batch per scenery kind + two lane signs per
  // split. For one island +N = 4 (ribbon 1 + scenery 1 + signs 2); mixing rock and building adds one more
  // batch, +M = 5. Ribbon and scenery batches are per course (see the two-split test), so a second island adds
  // only its two signs. Pit decals are counted separately (+1 in the fixture below).
  const isIsland = (b: Barrier) => !b.motion && (b.scenery === 'rock' || b.scenery === 'building');
  const withoutIslands = (track: Track): Track => buildTrack({ ...track.def, splits: [],
    barriers: (track.def.barriers ?? []).filter(b => !isIsland(b)) });
  const islandBudget = (track: Track): number => {
    const kinds = new Set((track.def.barriers ?? []).filter(isIsland).map(b => b.scenery));
    return (kinds.size ? 1 + kinds.size : 0) + 2 * (track.def.splits ?? []).length;
  };

  it.each(['canyon', 'neon'] as const)('%s islands cost exactly the per-island budget', id => {
    const track = getTrack(id);
    const theme = id === 'canyon' ? canyon : neon;
    expect(islandBudget(track)).toBe(4);
    expect(meshCount(build(track, theme).group)).toBe(meshCount(build(withoutIslands(track), theme).group) + 4);
  });

  it.each(['rock', 'building'] as const)('adds four meshes plus the pit floor and rim decals for a %s island', scenery => {
    const track = islandTrack(scenery);
    const plain = buildTrack({ ...track.def, barriers: [], splits: [], surfaces: track.def.surfaces.filter(z => z.kind !== 'pit') });
    expect(meshCount(build(track, canyon).group)).toBe(meshCount(build(plain, canyon).group) + islandBudget(track) + 2);
  });

  it('adds one more batch when rock and building islands are mixed', () => {
    const track = islandTrack('rock');
    const mixed = buildTrack({ ...track.def, barriers: [...track.def.barriers!,
      { ...track.def.barriers![0]!, scenery: 'building' as const }] });
    expect(islandBudget(mixed)).toBe(5);
    expect(meshCount(build(mixed, canyon).group)).toBe(meshCount(build(track, canyon).group) + 1);
  });

  // Batching is per course, not per island: all islands share one ribbon mesh, and scenery is one InstancedMesh
  // per kind (rock, building) over every island. So mixing kinds adds exactly one batch for the whole course,
  // whether one island mixes them or each of two islands does; only the two lane signs scale with splits.
  it.each([
    ['both splits mixed', ['rock', 'building'], ['rock', 'building']],
    ['one kind per island', ['rock'], ['building']],
  ] as const)('counts a two-split course once per batch (%s)', (_label, first, second) => {
    const track = islandTrack('rock');
    const [barrier] = track.def.barriers!;
    const [split] = track.def.splits!;
    const shift = 250;
    const barriers = [
      ...first.map(scenery => ({ ...barrier!, scenery })),
      ...second.map(scenery => ({ ...barrier!, from: barrier!.from + shift, to: barrier!.to + shift, scenery })),
    ];
    const two = buildTrack({ ...track.def, barriers,
      splits: [split!, { ...split!, from: split!.from + shift, to: split!.to + shift }] });
    expect(islandBudget(two)).toBe(7);
    expect(meshCount(build(two, canyon).group)).toBe(meshCount(build(withoutIslands(two), canyon).group) + 7);
  });

  it('builds lane signs for splits alone, without rock or building scenery', () => {
    const track = islandTrack();
    const signsOnly = buildTrack({ ...track.def, barriers: [] });
    drawText.mockClear();
    const { group } = build(signsOnly, canyon);
    expect(group.children.filter(o => o.name.startsWith('lane-sign:'))).toHaveLength(2);
    expect(group.getObjectByName('islands')).toBeUndefined();
    expect(drawText.mock.calls.map(call => call[0]).filter(text => ['SHORT', 'SAFE'].includes(text)).sort())
      .toEqual(['SAFE', 'SHORT']);
  });
});

describe('minimap lane drawing', () => {
  class RecordedPath {
    readonly segments: number[][] = [];
    private current = [0, 0];
    moveTo(x: number, y: number) { this.current = [x, y]; }
    lineTo(x: number, y: number) {
      this.segments.push([...this.current, x, y]);
      this.current = [x, y];
    }
  }

  it.each([false, true])('leaves the island center clear and strokes both lane centers (wrapped: %s)', wrapped => {
    const base = islandTrack();
    const split = base.def.splits![0];
    const track = wrapped ? buildTrack({ ...base.def, splits: [{ ...split, from: base.length - 40, to: 180.83 }] }) : base;
    vi.stubGlobal('Path2D', RecordedPath);
    const lookup = vi.spyOn(trackRegistry, 'getTrack').mockReturnValue(track);
    try {
      const strokes: { path: RecordedPath; width: number; color: string }[] = [];
      const context = { lineWidth: 0, strokeStyle: '', setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
        stroke(path?: RecordedPath) { if (path) strokes.push({ path, width: this.lineWidth, color: this.strokeStyle }); } };
      // Node has no canvas rasterizer: exercise the real prepareMap/drawMap and
      // inspect every submitted stroke, including outline widths, in pixel space.
      const ui = Object.assign(Object.create(GameUI.prototype), { mapContext: context }) as {
        prepareMap(track: Track): void; drawMap(state: RaceState): void;
        mapScale: number; mapOffsetX: number; mapOffsetZ: number;
      };
      ui.prepareMap(track);
      ui.drawMap({ trackId: track.def.id, karts: [] } as unknown as RaceState);
      const hits = (distance: number, offset: number) => {
        const p = sampleTrack(track, distance);
        const x = (p.x + p.nx * offset) * ui.mapScale + ui.mapOffsetX;
        const y = (p.z + p.nz * offset) * ui.mapScale + ui.mapOffsetZ;
        return strokes.filter(stroke => stroke.path.segments.some(([ax, ay, bx, by]) => {
          const dx = bx - ax, dy = by - ay;
          const t = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
          if (t < 0 || t > 1) return false; // Canvas paths use the default butt caps.
          return Math.hypot(x - ax - t * dx, y - ay - t * dy) <= stroke.width / 2;
        }));
      };
      expect(hits(140, 0)).toHaveLength(0);
      for (const lane of split.lanes) {
        expect(hits(140, (lane.offsetMin + lane.offsetMax) / 2).at(-1)?.color).toBe('rgba(255, 255, 255, .7)');
      }
      if (wrapped) expect(hits(track.length - 20, 0)).toHaveLength(0);
      else expect(hits(50, 0).at(-1)?.color).toBe('rgba(255, 255, 255, .7)');
    } finally {
      lookup.mockRestore();
    }
  });
});

describe('course resource ownership', () => {
  it.each([
    ['meadow', meadow], ['canyon', canyon], ['snowpeak', snowpeak], ['neon', neon],
    ['aqueduct', aqueduct], ['aurora', aurora], ['foundry', foundry], ['coral', coral],
  ] as const)('%s releases every geometry, material, label texture and instance buffer on repeated disposal', (id, theme) => {
    const scene = new THREE.Scene();
    for (let iteration = 0; iteration < 2; iteration++) {
      const island = islandSplit({ from: 240, to: 320, islandHalf: 6, laneWidth: 9, taper: 12,
        scenery: iteration === 0 ? 'rock' : 'building', risky: 'inner', bend: 1 });
      const course = build(buildTrack({ ...getTrack(id).def, ...island,
        barriers: [...island.barriers, { from: 80, to: 100, center: 0, halfWidth: 2, scenery: 'block' }],
        surfaces: [{ kind: 'dirt', from: 110, to: 140 }, { kind: 'dirt', from: 170, to: 200 },
          { kind: 'pit', from: 280, to: 290, offsetMin: 7, offsetMax: 15 }],
      }), theme);
      scene.add(course.group);
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const textures = new Set<THREE.Texture>();
      const instances = new Set<THREE.InstancedMesh>();
      course.group.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        geometries.add(object.geometry);
        for (const mat of Array.isArray(object.material) ? object.material : [object.material]) {
          materials.add(mat);
          for (const value of Object.values(mat)) if (value instanceof THREE.Texture) textures.add(value);
        }
        if (object instanceof THREE.InstancedMesh) {
          instances.add(object);
          if (object.morphTexture) textures.add(object.morphTexture);
        }
      });
      expect(geometries.size).toBeGreaterThan(20);
      // Meadow adds mountain rock, and Snowpeak adds both mountain rock and summit ice.
      const sets = { meadow: 9, canyon: 8, snowpeak: 10, neon: 9, aqueduct: 9, aurora: 9, foundry: 8, coral: 9 }[id];
      expect(textures.size).toBe(sets * 3 + 2); // One shared atlas and one morph texture.
      expect([...textures].filter(t => t instanceof THREE.CanvasTexture)).toHaveLength(1);
      for (const name of ['islands', `island-scenery:${iteration === 0 ? 'rock' : 'building'}`,
        'lane-sign:0:0', 'lane-sign:0:1', 'surface:pit']) {
        const mesh = course.group.getObjectByName(name) as THREE.Mesh;
        expect(mesh).toBeInstanceOf(THREE.Mesh);
        expect(geometries.has(mesh.geometry)).toBe(true);
      }
      let geometryDisposals = 0;
      const initialGeometries = geometries.size;
      geometries.forEach(geometry => geometry.addEventListener('dispose', () => { geometries.delete(geometry); geometryDisposals++; }));
      materials.forEach(mat => mat.addEventListener('dispose', () => materials.delete(mat)));
      let textureDisposals = 0;
      const initialTextures = textures.size;
      textures.forEach(texture => texture.addEventListener('dispose', () => { textures.delete(texture); textureDisposals++; }));
      instances.forEach(mesh => mesh.addEventListener('dispose', () => instances.delete(mesh)));
      course.dispose();
      course.dispose();
      expect(geometries.size).toBe(0);
      expect(materials.size).toBe(0);
      expect(textures.size).toBe(0);
      expect(textureDisposals).toBe(initialTextures);
      expect(instances.size).toBe(0);
      expect(geometryDisposals).toBe(initialGeometries);
      expect(course.group.children).toHaveLength(0);
      expect(scene.children).toHaveLength(0);
    }
  });

  it('owns custom props and landmarks, shared textures, non-map slots and shader textures', () => {
    const track = getTrack('meadow');
    const geometry = new THREE.BoxGeometry();
    const shared = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const normal = shared.clone();
    const uniformTexture = shared.clone();
    const material = new THREE.MeshStandardMaterial({ map: shared, emissiveMap: shared, normalMap: normal });
    const shader = new THREE.ShaderMaterial({ uniforms: { maps: { value: [shared, uniformTexture] } } });
    const disposalCounts = new Map<THREE.BufferGeometry | THREE.Material | THREE.Texture, number>();
    for (const resource of [geometry, shared, normal, uniformTexture, material, shader]) {
      disposalCounts.set(resource, 0);
      resource.addEventListener('dispose', () => disposalCounts.set(resource, disposalCounts.get(resource)! + 1));
    }
    const buildProps = vi.fn((input, group, budget) => {
      expect(input).toBe(track);
      expect(budget).toEqual({ trees: 1, rocks: 0, flowers: 0 });
      group.add(new THREE.Mesh(geometry, [material, shader]));
    });
    const buildLandmarks = vi.fn((input, group) => {
      expect(input).toBe(track);
      group.add(new THREE.Mesh(geometry, material));
    });
    const course = build(track, { ...meadow, budget: { trees: 1, rocks: 0, flowers: 0 }, buildProps, buildLandmarks });
    expect(buildProps).toHaveBeenCalledOnce();
    expect(buildLandmarks).toHaveBeenCalledOnce();
    course.dispose();
    course.dispose();
    expect([...disposalCounts.values()]).toEqual([1, 1, 1, 1, 1, 1]);
  });
});

describe('fall zones stay open', () => {
  it.each([['summit', summit], ['chasm', chasm]] as const)('%s builds no road, shoulder, grass, paint, curb or wall over a fall zone', (id, theme) => {
    const track = getTrack(id);
    const falls = track.def.surfaces.filter(zone => zone.kind === 'fall');
    expect(falls.length).toBeGreaterThan(0);
    // Strictly inside, so geometry ending exactly on a zone edge (the summit wall line) passes.
    const inFall = (point: THREE.Vector3): boolean => {
      const p = projectToTrack(track, point.x, point.z, undefined, point.y);
      return falls.some(zone => p.distance > zone.from + 0.05 && p.distance < zone.to - 0.05
        && p.offset > (zone.offsetMin ?? -Infinity) + 0.05 && p.offset < (zone.offsetMax ?? Infinity) - 0.05);
    };
    const course = build(track, theme);
    const point = new THREE.Vector3(), matrix = new THREE.Matrix4();
    let checked = 0;
    for (const name of ['road', 'shoulder:-1', 'shoulder:1', 'ground:-1', 'ground:1', 'line:-1', 'line:1']) {
      const mesh = course.group.getObjectByName(name) as THREE.Mesh;
      const positions = mesh.geometry.getAttribute('position'), index = mesh.geometry.index!;
      for (let i = 0; i < index.count; i += 3) {
        point.set(0, 0, 0);
        for (let j = 0; j < 3; j++) point.add(new THREE.Vector3().fromBufferAttribute(positions, index.getX(i + j)));
        expect(inFall(point.divideScalar(3)), `${name} triangle ${i / 3}`).toBe(false);
        checked++;
      }
    }
    // Curbs, rails, posts and the unnamed centre dashes: every corner of every instance.
    const instanced = course.group.children.filter((child): child is THREE.InstancedMesh =>
      child instanceof THREE.InstancedMesh && ['curbs', 'rails', 'posts', ''].includes(child.name));
    expect(instanced).toHaveLength(4);
    for (const mesh of instanced) {
      const vertices = mesh.geometry.getAttribute('position');
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        for (let v = 0; v < vertices.count; v++) {
          expect(inFall(point.fromBufferAttribute(vertices, v).applyMatrix4(matrix)), `${mesh.name || 'dashes'} ${i}`).toBe(false);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });
});

describe('Phase 1 course finishes', () => {
  it('keeps signed lateral UVs at pit cuts and an integer station repeat at the lap seam', () => {
    const track = islandTrack();
    const { group } = build(track, meadow);
    const road = group.getObjectByName('road') as THREE.Mesh;
    const uv = road.geometry.getAttribute('uv');
    const positions = road.geometry.getAttribute('position');
    const repeats = Math.round(track.length / 5);
    let pitEdge = false, seam = false;
    for (let i = 0; i < uv.count; i++) {
      const station = uv.getY(i) / repeats * track.length;
      const point = sampleTrack(track, station);
      const offset = (uv.getX(i) - 0.5) * 5;
      expect(positions.getX(i)).toBeCloseTo(point.x + point.nx * offset, 2);
      expect(positions.getZ(i)).toBeCloseTo(point.z + point.nz * offset, 2);
      if (Math.abs(offset - 7) < 1e-4 && station > 145 && station < 155) pitEdge = true;
      if (uv.getY(i) === repeats) seam = true;
    }
    expect(pitEdge && seam).toBe(true);
  });

  it('maps clipped terrain in world space and uses packed, shared PBR maps', () => {
    const { group } = build(getTrack('aqueduct'), aqueduct);
    for (const name of ['road', 'ground:1', 'ground:-1', 'line:1', 'shoulder:-1', 'decks', 'deck-pillars',
      'rails', 'posts', 'curbs']) {
      const { geometry, material } = group.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(material).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect(material.map).toBeInstanceOf(THREE.DataTexture);
      expect(material.map!.colorSpace).toBe(THREE.SRGBColorSpace);
      expect(material.normalMap!.colorSpace).toBe(THREE.NoColorSpace);
      expect(material.roughnessMap).toBe(material.metalnessMap);
      expect(material.roughnessMap!.generateMipmaps).toBe(true);
      const p = geometry.getAttribute('position'), uv = geometry.getAttribute('uv');
      expect(uv.count).toBe(p.count);
      expect(uv.array.every(Number.isFinite)).toBe(true);
      if (name.startsWith('ground:')) for (let i = 0; i < p.count; i++) {
        expect(uv.getX(i)).toBeCloseTo(p.getX(i) / 9, 4);
        expect(uv.getY(i)).toBeCloseTo(p.getZ(i) / 9, 4);
      }
    }
  });

  it('freezes clouds independently of simulation time and aligns the key light', () => {
    const course = build(motionTrack(), meadow);
    const { uniforms } = course.sky.material as THREE.ShaderMaterial;
    expect(uniforms.keyDir.value).toEqual(new THREE.Vector3(...meadow.lighting.sun.offset).normalize());
    course.update(1, false, 7);
    course.update(3, true, 9);
    expect(uniforms.time.value).toBe(7);
    expect(course.group.getObjectByName('motion:spin:0')!.rotation.y).toBe(2.25);
    expect((build(getTrack('neon'), neon).sky.material as THREE.ShaderMaterial).defines).toHaveProperty('STAR_FIELD');
  });
});

describe('Phase 2B landmarks', () => {
  it.each([
    ['meadow', meadow, 'grid:grandstand'], ['forest', forest, 'grid:control'],
    ['garden', garden, 'grid:pennants'], ['serpentine', serpentine, 'corner:markers'],
    ['snowpeak', snowpeak, 'snowpeak:mountains'], ['summit', summit, 'summit:snowcaps'],
    ['canyon', canyon, 'grid:grandstand'], ['dunes', dunes, 'grid:control'],
    ['volcano', volcano, 'volcano:caldera'], ['chasm', chasm, 'grid:grandstand'],
    ['harbor', harbor, 'grid:pennants'],
    ['neon', neon, 'neon:buildings'], ['skyline', skyline, 'trunks'],
    ['bayou', bayou, 'bayou:boathouse'], ['temple', temple, 'temple:pyramids'],
    ['cavern', cavern, 'cavern:geodes'], ['aqueduct', aqueduct, 'aqueduct:arches'],
    ['speedway', speedway, 'speedway:canopies'], ['velodrome', velodrome, 'velodrome:bowl'],
    ['spire', spire, 'spire:crown'], ['lunar', lunar, 'lunar:habitat-rib'],
  ] as const)('%s builds sculpted landmarks without a DOM and releases all attached resources once', (id, theme, name) => {
    const original = document;
    vi.stubGlobal('document', undefined);
    try {
      const course = build(getTrack(id), theme);
      const mesh = course.group.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(36);
      if (mesh instanceof THREE.InstancedMesh) expect(mesh.count).toBeGreaterThan(0);
      if (id === 'neon' || id === 'skyline') {
        expect(mesh.material.emissiveMap).toBeInstanceOf(THREE.DataTexture);
        expect(mesh.material.emissiveMap!.colorSpace).toBe(THREE.SRGBColorSpace);
        expect(mesh.material.normalMap).toBeInstanceOf(THREE.DataTexture);
      }
      if (id === 'lunar') expect(course.group.getObjectByName('lunar:earth')!.parent).toBe(course.sky);
      const resources = new Set<{ addEventListener(type: 'dispose', listener: () => void): void }>();
      course.group.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        resources.add(object.geometry);
        if (object instanceof THREE.InstancedMesh) {
          resources.add(object);
          if (object.morphTexture) resources.add(object.morphTexture);
        }
        for (const mat of Array.isArray(object.material) ? object.material : [object.material]) {
          resources.add(mat);
          for (const value of Object.values(mat)) if (value instanceof THREE.Texture) resources.add(value);
        }
      });
      const counts = Array.from(resources, resource => {
        let calls = 0;
        resource.addEventListener('dispose', () => calls++);
        return () => calls;
      });
      course.dispose();
      course.dispose();
      expect(counts.every(count => count() === 1)).toBe(true);
    } finally {
      vi.stubGlobal('document', original);
    }
  });
});

it.each([
  ['volcano', volcano, 'surface:pit', 'lava'],
  ['bayou', bayou, 'surface:pit', 'water'],
  ['speedway', speedway, 'surface:boost', 'boost'],
] as const)('%s keeps the surface clock through theme overrides and freezes with reduced motion', (id, theme, name, finish) => {
  const course = build(getTrack(id), theme);
  const mesh = course.group.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  const material = mesh.material;
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} } as Parameters<typeof material.onBeforeCompile>[0];
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  expect(material.customProgramCacheKey()).toBe('flow:' + finish);
  if (finish === 'lava') expect(material.emissiveIntensity).toBe(2.6);
  expect(shader.fragmentShader).toContain('courseTime');
  course.update(1, false, 4);
  expect(shader.uniforms.courseTime.value).toBe(4);
  course.update(2, true, 5);
  expect(shader.uniforms.courseTime.value).toBe(4);
});
