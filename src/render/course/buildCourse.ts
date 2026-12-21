import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { projectToTrack, rollAt, sampleTrack, surfaceHeightAt, wrapDistance } from '../../sim';
import type { Barrier, SurfaceZone, Track, TrackProjection, TrackSample } from '../../sim';
import { widthAt } from '../../sim/corridor';
import type { CourseTheme as BaseCourseTheme } from './CourseTheme';
import { buildMotion } from './motion';
import { CourseMaterials } from './courseMaterials';
import { CourseLabels } from './courseLabels';
import { courseSky, skyPreset } from './courseSky';
import { roadUV, terrainUV } from './courseSurfaceUV';
import { besideGrid } from './sceneryPlacement';
import { grandstand, pitControl, pennant, horizon } from './sceneryGeometry';
import { apexMarker, curbGeometry, gantry, paintedBatch, pillarGeometry, postGeometry, railGeometry, signFrame } from './trackFurniture';
import { trackTurn } from '../cameraLookAhead';
import { RoadIndex } from './roadIndex';

// Keep compatibility with callers of the original theme contract.
export interface CourseTheme extends BaseCourseTheme {
  readonly colors: BaseCourseTheme['colors'] & {
    readonly surfaces: Readonly<Partial<Record<SurfaceZone['kind'], number>>>;
    readonly barrier?: number;
    readonly motionBarrier?: number;
    readonly motionSpin?: number;
  };
}

const surfaceFallback = { dirt: 0x99683f, pit: 0x302724 };
// A prop must keep its complete footprint off the tapered nose. Narrowing a
// 4–8 m tall prop into the remaining sliver produces the old needle silhouettes.
const ISLAND_SCENERY_MIN_WIDTH = 3;
const ISLAND_SCENERY_CLEARANCE = 0.25;
type RibbonOffsets = (distance: number) => readonly [number, number];
type Span = { readonly from: number; readonly to: number };

/** Preserve the original arithmetic, including signed zero, on unbanked courses. */
function pointHeight(track: Track, point: TrackSample, offset: number): number {
  return rollAt(track, point.distance) === 0 ? point.y : surfaceHeightAt(track, point.distance, offset);
}

function withinSpan(track: Track, distance: number, span: Span): boolean {
  const d = wrapDistance(track, distance);
  return span.from <= span.to ? d >= span.from && d < span.to : d >= span.from || d < span.to;
}

export function material(color: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.8, flatShading: true });
}

/** Match the shoulder slope used by the ground ribbons. */
export function terrainHeight(track: Track, projection: TrackProjection): number {
  const offset = Math.abs(projection.offset);
  const { wallHalfWidth } = widthAt(track, projection.distance);
  if (track.def.decks?.some(deck => withinSpan(track, projection.distance, deck))) return -1.35;
  const height = rollAt(track, projection.distance) === 0 ? projection.height
    : surfaceHeightAt(track, projection.distance, Math.sign(projection.offset) * wallHalfWidth);
  return offset < wallHalfWidth + 22
    ? height + (-1.35 - height) * ((offset - wallHalfWidth) / 22) : -1.35;
}

type GroundPoint = readonly [x: number, y: number, z: number];
const DECK_GROUND_MARGIN = 0.6;

/** Project the slab, with a small lateral clearance, onto the ground. */
function deckFootprints(track: Track): GroundPoint[][] {
  const footprints: GroundPoint[][] = [];
  for (const span of track.def.decks ?? []) {
    const to = span.to < span.from ? span.to + track.length : span.to;
    const distances = sectionDistances(track, Math.max(1, Math.ceil(384 * (to - span.from) / track.length)),
      span.from, to, track.samples.map(point => point.distance));
    const edges = distances.map(d => {
      const p = sampleTrack(track, d), half = widthAt(track, d).wallHalfWidth + DECK_GROUND_MARGIN;
      return [-half, half].map((offset): GroundPoint => [p.x + p.nx * offset, 0, p.z + p.nz * offset]);
    });
    for (let i = 1; i < edges.length; i++) {
      footprints.push([edges[i - 1][0], edges[i][0], edges[i][1], edges[i - 1][1]]);
    }
  }
  return footprints;
}

/** Subtract a convex XZ footprint, interpolating Y to retain the original bank slope. */
function subtractFootprint(polygon: GroundPoint[], footprint: GroundPoint[]): GroundPoint[][] {
  const area = footprint.reduce((sum, a, i) => {
    const b = footprint[(i + 1) % footprint.length];
    return sum + a[0] * b[2] - b[0] * a[2];
  }, 0);
  const sides = footprint.map((a, i) => {
    const b = footprint[(i + 1) % footprint.length];
    return (p: GroundPoint): number => Math.sign(area)
      * ((b[0] - a[0]) * (p[2] - a[2]) - (b[2] - a[2]) * (p[0] - a[0]));
  });
  if (Math.abs(area) < 1e-10 || sides.some(side => polygon.every(p => side(p) <= 1e-9))) return [polygon];
  const kept: GroundPoint[][] = [];
  let remaining = polygon;
  for (const side of sides) {
    const inside: GroundPoint[] = [], outside: GroundPoint[] = [];
    for (let i = 0; i < remaining.length; i++) {
      const a = remaining[i], b = remaining[(i + 1) % remaining.length];
      const da = side(a), db = side(b);
      if (da >= 0) inside.push(a);
      if (da <= 0) outside.push(a);
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
        const t = da / (da - db);
        const point: GroundPoint = [a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
        inside.push(point);
        outside.push(point);
      }
    }
    if (outside.length >= 3) kept.push(outside);
    remaining = inside;
    if (remaining.length < 3) break;
  }
  return kept;
}

function ribbonGeometry(track: Track, roadIndex: RoadIndex, offsets: RibbonOffsets, lift = 0, slope = false,
  from = 0, to = track.length, boundaries: readonly number[] = [],
  cutouts: readonly SurfaceZone[] = [], omitted: readonly Span[] = []): THREE.BufferGeometry {
  let positions: number[] = [], uvs: number[] = [];
  let indices: number[] = [];
  let clipped = false;
  const footprints = slope && omitted.length ? deckFootprints(track) : [];
  const count = Math.max(1, Math.ceil(384 * (to - from) / track.length));
  // A variable-width edge must also follow the sampled centerline's corners;
  // otherwise a straight chord between width keys cuts inside curved sections.
  const distances = sectionDistances(track, count, from, to,
    [...boundaries, ...omitted.flatMap(span => [span.from, span.to]),
      ...track.def.surfaces.flatMap(zone => [zone.from, zone.to]),
      ...(track.def.widthKeys?.length ? track.samples.map(point => point.distance) : [])]);
  for (const distance of distances) {
    const p = sampleTrack(track, distance);
    for (const [j, offset] of offsets(distance).entries()) {
      if (!slope) uvs.push(...roadUV(track.length, distance, offset));
      positions.push(p.x + p.nx * offset, slope && j === 1 ? -1.35 : pointHeight(track, p, offset) + lift,
        p.z + p.nz * offset);
    }
  }
  // Keep the road beside a lane-sized pit, leaving its recessed floor visible.
  for (let i = 0; i < distances.length - 1; i++) {
    const a = distances[i], b = distances[i + 1];
    const middle = (a + b) / 2 % track.length;
    const onDeck = omitted.some(span => withinSpan(track, middle, span));
    if (onDeck && !slope) continue;
    if (footprints.length) {
      const n = i * 2;
      let groundHeight = -1.35;
      if (onDeck) {
        const ceiling = sampleTrack(track, middle).y - 0.6;
        // The 22 m halo sets terrain height only; it does not widen the cutout.
        groundHeight = Math.min(groundHeight, ...[n, n + 1, n + 2, n + 3].map(index =>
          roadIndex.heightAt(positions[index * 3], positions[index * 3 + 2], false, 22, ceiling) ?? -1.35));
      }
      for (const triangle of [[n, n + 2, n + 1], [n + 1, n + 2, n + 3]]) {
        // A suspended slab has flat terrain beside it, not a bank hanging over
        // the lower lane. Lower that terrain with any sunken crossing as well.
        let polygons = [triangle.map((index): GroundPoint => [positions[index * 3],
          onDeck ? groundHeight : positions[index * 3 + 1], positions[index * 3 + 2]])];
        for (const footprint of footprints) polygons = polygons.flatMap(polygon => subtractFootprint(polygon, footprint));
        for (const polygon of polygons) {
          const start = positions.length / 3;
          polygon.forEach(point => positions.push(...point));
          for (let j = 1; j < polygon.length - 1; j++) {
            const [a, b, c] = [polygon[0], polygon[j], polygon[j + 1]];
            // Adjacent footprints can leave a shared edge with zero area.
            if (Math.abs((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0])) > 1e-8) {
              indices.push(start, start + j, start + j + 1);
            }
          }
        }
      }
      continue;
    }
    const middleOffsets = offsets(middle);
    const holes = cutouts.filter(zone => withinSpan(track, middle, zone)
      && Math.min(...middleOffsets) < (zone.offsetMax ?? Infinity)
      && Math.max(...middleOffsets) > (zone.offsetMin ?? -Infinity));
    if (!holes.length) {
      const n = i * 2;
      indices.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
      continue;
    }
    clipped = true;
    let bands: [number, number][] = [[-Infinity, Infinity]];
    for (const hole of holes) {
      const left = hole.offsetMin ?? -Infinity, right = hole.offsetMax ?? Infinity;
      bands = bands.flatMap(([lo, hi]): [number, number][] => {
        if (right <= lo || left >= hi) return [[lo, hi]];
        const remaining: [number, number][] = [];
        if (left > lo) remaining.push([lo, left]);
        if (right < hi) remaining.push([right, hi]);
        return remaining;
      });
    }
    for (const [lo, hi] of bands) {
      // Negative-side ribbons run from right to left. Clip in lateral order,
      // then restore their winding; never emit a zero-width wall at a hole edge.
      if (Math.min(...middleOffsets) >= hi || Math.max(...middleOffsets) <= lo) continue;
      const n = positions.length / 3;
      for (const d of [a, b]) {
        const p = sampleTrack(track, d);
        const original = offsets(d);
        const left = Math.min(...original), right = Math.max(...original);
        const clipped = [Math.max(left, Math.min(right, lo)), Math.max(left, Math.min(right, hi))];
        if (original[0] > original[1]) clipped.reverse();
        for (const offset of clipped) {
          uvs.push(...roadUV(track.length, d, offset));
          positions.push(p.x + p.nx * offset, pointHeight(track, p, offset) + lift, p.z + p.nz * offset);
        }
      }
      indices.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    }
  }
  if (omitted.length || clipped) {
    // Compact away the original vertices replaced by clipped bank polygons.
    const compact: number[] = [], compactUV: number[] = [];
    const remap = new Map<number, number>();
    indices = indices.map(index => {
      if (!remap.has(index)) {
        remap.set(index, compact.length / 3);
        if (!slope) compactUV.push(uvs[index * 2], uvs[index * 2 + 1]);
        compact.push(...positions.slice(index * 3, index * 3 + 3));
      }
      return remap.get(index)!;
    });
    positions = compact;
    uvs = compactUV;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (slope) terrainUV(geo);
  else geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Keep corners in the width profile, including keys in the next lap of a wrapped zone. */
function sectionDistances(track: Track, count: number, from = 0, to = track.length,
  boundaries: readonly number[] = []): number[] {
  const distances = new Set(Array.from({ length: count + 1 }, (_, i) => from + i / count * (to - from)));
  for (const distance of [...(track.def.widthKeys ?? []).map(key => key.distance),
    ...(track.def.bankKeys ?? []).map(key => key.distance), ...boundaries]) {
    for (let lap = Math.floor(from / track.length); lap <= Math.floor(to / track.length); lap++) {
      const d = distance + lap * track.length;
      if (d > from && d < to) distances.add(d);
    }
  }
  return [...distances].sort((a, b) => a - b);
}

function ribbon(track: Track, roadIndex: RoadIndex, scene: THREE.Group, offsets: RibbonOffsets, mat: THREE.MeshStandardMaterial,
  lift = 0, slope = false, cutouts: readonly SurfaceZone[] = [], omitted: readonly Span[] = []): THREE.Mesh {
  const geo = ribbonGeometry(track, roadIndex, offsets, lift, slope, 0, track.length, [], cutouts, omitted);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

/** All course resources, including theme props and label textures, share one owner. */
export interface Course {
  readonly group: THREE.Group;
  readonly sky: THREE.Mesh;
  update(time: number, reducedMotion?: boolean, skyTime?: number): void;
  dispose(): void;
}

export function buildCourse(track: Track, theme: CourseTheme): Course {
  const roadIndex = new RoadIndex(track);
  const group = new THREE.Group();
  group.name = `course:${track.def.id}`;
  const sky = courseSky(theme);
  group.add(sky);
  const preset = skyPreset(theme);
  if (preset !== 'cave' && preset !== 'space')
    sky.add(horizon(theme.fog.color, theme.colors.ground, theme.colors.skyBottom, track.length));
  const materials = new CourseMaterials();
  const splitLabels = (track.def.splits ?? []).flatMap(split => split.lanes.map(lane =>
    (split.name ? split.name + ' ' : '') + (lane.risk ? 'SHORT' : 'SAFE')));
  const labels = new CourseLabels(theme.colors, splitLabels);
  const frames: THREE.BufferGeometry[] = [];
  buildRoad(track, theme, group, roadIndex, materials, labels, frames);
  const surfaces = new Map<Exclude<SurfaceZone['kind'], 'spin' | 'fall'>, THREE.BufferGeometry[]>();
  for (const zone of track.def.surfaces) {
    if (zone.kind === 'spin' || zone.kind === 'fall' || (zone.kind === 'pit' && theme.terrain === 'suspended')) continue;
    // Sampling beyond length also handles a single zone crossing the finish line.
    const to = zone.to < zone.from ? zone.to + track.length : zone.to;
    const geometry = ribbonGeometry(track, roadIndex, d => {
      const { roadHalfWidth } = widthAt(track, d);
      return [zone.offsetMin ?? -roadHalfWidth, zone.offsetMax ?? roadHalfWidth];
    }, zone.kind === 'pit' ? 0.06 - 0.3 : 0.1, false, zone.from, to, [],
    zone.kind === 'pit' ? [] : track.def.surfaces.filter(zone => zone.kind === 'pit'));
    const parts = surfaces.get(zone.kind) ?? [];
    parts.push(geometry);
    surfaces.set(zone.kind, parts);
  }
  buildPitRims(track, theme, group, roadIndex, materials);
  for (const [kind, parts] of surfaces) {
    const geometry = mergeGeometries(parts)!;
    parts.forEach(part => part.dispose());
    const color = kind === 'dirt' || kind === 'pit'
      ? theme.colors.surfaces[kind] ?? surfaceFallback[kind] : theme.colors.surfaces[kind];
    const finish = kind !== 'pit' ? kind : track.def.themeId === 'volcano' ? 'lava'
      : ['garden', 'bayou'].includes(track.def.themeId) ? 'water' : 'pit';
    const mat = materials.get(finish, color, THREE.DoubleSide);
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -1;
    mat.polygonOffsetUnits = -1;
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = `surface:${kind}`;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  buildBarriers(track, theme, group, materials);
  buildIslands(track, theme, group, roadIndex, materials, labels, frames);
  if (frames.length) {
    const signs = paintedBatch(frames, materials);
    signs.name = 'sign-frames';
    group.add(signs);
  }
  buildScenery(track, theme, group, roadIndex, materials);
  buildGrid(track, theme, group, roadIndex, materials);
  const motion = buildMotion(track, theme, group);
  return {
    group, sky,
    update(time, reducedMotion = false, skyTime = time) {
      motion.update(time);
      if (!reducedMotion) {
        sky.material.uniforms.time.value = skyTime;
        materials.timeUniform.value = skyTime;
      }
    },
    dispose() { motion.dispose(); disposeObjectTree(group); group.removeFromParent(); },
  };
}

/** Pair matching static surfaces in their parent's coordinate system. */
function mergePair(first: THREE.Mesh, second: THREE.Mesh) {
  const parts = [first, second].map(mesh => {
    mesh.updateMatrix();
    return mesh.geometry.applyMatrix4(mesh.matrix);
  });
  first.geometry = mergeGeometries(parts)!;
  first.position.setScalar(0);
  first.quaternion.identity();
  first.scale.setScalar(1);
  second.removeFromParent();
  parts.forEach(part => part.dispose());
}

/** Paint belongs on the lip, never suspended over the recessed floor/open air. */
function buildPitRims(track: Track, theme: CourseTheme, group: THREE.Group, roadIndex: RoadIndex,
  materials: CourseMaterials): void {
  const parts: THREE.BufferGeometry[] = [];
  for (const pit of track.def.surfaces.filter(zone => zone.kind === 'pit')) {
    const to = pit.to < pit.from ? pit.to + track.length : pit.to;
    const edges = (d: number): readonly [number, number] => {
      const half = widthAt(track, d).roadHalfWidth;
      return [pit.offsetMin ?? -half, pit.offsetMax ?? half];
    };
    // End caps lie on the approach/landing road. Side paint stays on surviving
    // asphalt only; there is no side stripe when the pit reaches the road edge.
    for (const [from, end] of [[pit.from - 0.18, pit.from], [to, to + 0.18]]) {
      parts.push(ribbonGeometry(track, roadIndex, edges, 0.075, false, from, end));
    }
    for (const side of [0, 1]) {
      const middle = (pit.from + to) / 2;
      if (Math.abs(edges(middle)[side]) >= widthAt(track, middle).roadHalfWidth) continue;
      parts.push(ribbonGeometry(track, roadIndex, d => {
        const edge = edges(d)[side];
        return side === 0 ? [edge - 0.18, edge] : [edge, edge + 0.18];
      }, 0.075, false, pit.from, to));
    }
  }
  if (!parts.length) return;
  const geometry = mergeGeometries(parts)!;
  parts.forEach(part => part.dispose());
  const paint = materials.get('paint', theme.colors.line, THREE.DoubleSide);
  const mesh = new THREE.Mesh(geometry, paint);
  mesh.name = 'pit-rims';
  mesh.receiveShadow = true;
  group.add(mesh);
}

export function buildScenery(track: Track, theme: CourseTheme, scene: THREE.Group,
  roadIndex = new RoadIndex(track), materials = new CourseMaterials()): void {
  const existing = new Set(scene.children);
  theme.buildProps(track, scene, theme.budget, materials);
  theme.buildLandmarks(track, scene, materials);
  if (!track.def.decks?.length) return;
  // Themes keep their original random sequence. Compact only the newly built
  // scenery, keeping instance colors paired with their surviving transforms.
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();
  const position = new THREE.Vector3();
  scene.updateMatrixWorld(true);
  for (const child of scene.children) {
    if (existing.has(child)) continue;
    child.traverse(object => {
      if (!(object instanceof THREE.InstancedMesh)) return;
      let kept = 0;
      for (let i = 0; i < object.count; i++) {
        object.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix).applyMatrix4(object.matrixWorld);
        // Include the removed 22 m embankment beside the upper road: scenery
        // there must not hang over the lower road either.
        const upper = roadIndex.heightAt(position.x, position.z, true, 22);
        const lower = upper === undefined ? undefined : roadIndex.heightAt(position.x, position.z, false, 0, upper - 0.6);
        if (upper !== undefined && lower !== undefined && lower < upper - 0.6) continue;
        object.setMatrixAt(kept, matrix);
        if (object.instanceColor) {
          object.getColorAt(i, color);
          object.setColorAt(kept, color);
        }
        kept++;
      }
      object.count = kept;
      object.instanceMatrix.needsUpdate = true;
      if (object.instanceColor) object.instanceColor.needsUpdate = true;
    });
  }
}

/** Examine both crossing branches instead of the single nearest XZ projection. */
export function roadHeightAtXZReference(track: Track, x: number, z: number, deck: boolean, margin = 0,
  ceiling = Infinity): number | undefined {
  let height: number | undefined;
  let nearestSquared = Infinity;
  for (let i = 0; i < track.samples.length; i++) {
    const a = track.samples[i], b = track.samples[(i + 1) % track.samples.length];
    const dx = b.x - a.x, dz = b.z - a.z;
    const lengthSquared = dx * dx + dz * dz;
    if (lengthSquared === 0) continue;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / lengthSquared));
    const d = a.distance + t * ((i + 1 === track.samples.length ? track.length : b.distance) - a.distance);
    if (Boolean(track.def.decks?.some(span => withinSpan(track, d, span))) !== deck) continue;
    const half = widthAt(track, d).wallHalfWidth + margin;
    const squared = (x - a.x - dx * t) ** 2 + (z - a.z - dz * t) ** 2;
    if (squared > half * half + 1e-8 || squared >= nearestSquared) continue;
    const point = sampleTrack(track, d);
    const offset = (x - point.x) * point.nx + (z - point.z) * point.nz;
    const y = pointHeight(track, point, offset);
    if (y >= ceiling) continue;
    nearestSquared = squared;
    height = y;
  }
  return height;
}

function buildDecks(track: Track, theme: CourseTheme, scene: THREE.Group, roadIndex: RoadIndex,
  materials: CourseMaterials): void {
  if (!track.def.decks?.length) return;
  const positions: number[] = [];
  const indices: number[] = [];
  const uvs: number[] = [];
  const supports: { x: number; z: number; bottom: number; top: number }[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], face: 'flat' | 'side' | 'end' = 'flat'): void => {
    const n = positions.length / 3;
    for (const [x, y, z, u, v, depth] of [a, b, c, d]) {
      positions.push(x, y, z);
      uvs.push(face === 'side' ? depth : u, face === 'end' ? depth : v);
    }
    indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
  };
  for (const span of track.def.decks) {
    const to = span.to < span.from ? span.to + track.length : span.to;
    const count = Math.max(1, Math.ceil((to - span.from) / 20));
    const supportDistances = Array.from({ length: count + 1 }, (_, i) => span.from + i / count * (to - span.from));
    // The outer row can be longer than the centerline on a bend or width taper.
    for (let i = 1; i < supportDistances.length; i++) {
      const a = sampleTrack(track, supportDistances[i - 1]), b = sampleTrack(track, supportDistances[i]);
      const wa = widthAt(track, a.distance).wallHalfWidth - 0.6;
      const wb = widthAt(track, b.distance).wallHalfWidth - 0.6;
      if ([-1, 1].some(side => Math.hypot(b.x + b.nx * side * wb - a.x - a.nx * side * wa,
        b.z + b.nz * side * wb - a.z - a.nz * side * wa) > 20 + 1e-9)) {
        supportDistances.splice(i, 0, (supportDistances[i - 1] + supportDistances[i]) / 2);
        i--;
      }
    }
    const distances = sectionDistances(track, Math.max(1, Math.ceil(384 * (to - span.from) / track.length)),
      span.from, to, [...track.samples.map(point => point.distance), ...supportDistances]);
    const sections = distances.map(d => {
      const point = sampleTrack(track, d);
      const half = widthAt(track, d).wallHalfWidth;
      const top = [-half, half].map(offset => [point.x + point.nx * offset,
        pointHeight(track, point, offset) + 0.06, point.z + point.nz * offset, ...roadUV(track.length, d, offset), 0]);
      return [...top, ...top.map(([x, y, z, u, v]) => [x, y - 0.6, z, u, v, 0.6 / 5])];
    });
    for (let i = 0; i < sections.length - 1; i++) {
      const a = sections[i], b = sections[i + 1];
      quad(a[0], b[0], b[1], a[1]); // Top.
      quad(a[2], a[3], b[3], b[2]); // Underside.
      quad(a[0], a[2], b[2], b[0], 'side');
      quad(a[1], b[1], b[3], a[3], 'side');
    }
    const first = sections[0], last = sections[sections.length - 1];
    quad(first[0], first[1], first[3], first[2], 'end');
    quad(last[0], last[2], last[3], last[1], 'end');
    for (const d of supportDistances) {
      const point = sampleTrack(track, d);
      for (const side of [-1, 1]) {
        const offset = side * (widthAt(track, d).wallHalfWidth - 0.6);
        const x = point.x + point.nx * offset, z = point.z + point.nz * offset;
        const top = pointHeight(track, point, offset) + 0.06 - 0.6;
        // Decorative supports must not pass through a drivable lower branch.
        // Include the cylinder radius so even its outer face clears the lane.
        if (roadIndex.heightAt(x, z, false, 0.45, top) !== undefined) continue;
        const bottom = -1.35;
        if (top > bottom) supports.push({ x, z, bottom, top });
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  // Ember Caldera's bridge carries the same paving and station UVs across both joints.
  const pavement = track.def.themeId === 'volcano'
    ? materials.get('asphalt', theme.colors.road, THREE.DoubleSide)
    : materials.get('concrete', theme.colors.deck ?? theme.colors.road);
  const deck = new THREE.Mesh(geometry, pavement);
  deck.name = 'decks';
  deck.castShadow = true;
  deck.receiveShadow = true;
  const pillars = new THREE.InstancedMesh(pillarGeometry(),
    materials.get('concrete', theme.colors.pillar ?? theme.colors.post), supports.length);
  const transform = new THREE.Object3D();
  supports.forEach(({ x, z, bottom, top }, i) => {
    transform.position.set(x, (bottom + top) / 2, z);
    transform.scale.set(1, top - bottom, 1);
    transform.updateMatrix();
    pillars.setMatrixAt(i, transform.matrix);
  });
  pillars.name = 'deck-pillars';
  pillars.castShadow = true;
  pillars.receiveShadow = true;
  scene.add(deck, pillars);
}

function buildBarriers(track: Track, theme: CourseTheme, group: THREE.Group,
  materials: CourseMaterials): void {
  const batches = new Map<NonNullable<Barrier['scenery']>, Barrier[]>();
  for (const barrier of track.def.barriers ?? []) {
    if (barrier.motion) continue;
    const scenery = barrier.scenery ?? 'block';
    if (scenery === 'rock' || scenery === 'building') continue;
    const batch = batches.get(scenery) ?? [];
    batch.push(barrier);
    batches.set(scenery, batch);
  }
  for (const [scenery, barriers] of batches) {
    const spans = barriers.map(b => (b.to - b.from + track.length) % track.length);
    const segments = Math.max(4, Math.ceil(Math.max(...spans) / 4) * 4);
    const geometry = scenery === 'pillar'
      // Multiples of twelve include z = ±0.5, the two taper joins below.
      ? new THREE.CylinderGeometry(1, 1, 1, Math.ceil(Math.max(24, segments * 2) / 12) * 12)
      : new THREE.BoxGeometry(2, 1, 1, 1, 1, segments);
    const height = scenery === 'pillar' || scenery === 'building' ? 4 : 1.2;
    const mesh = new THREE.InstancedMesh(geometry, materials.get('concrete', theme.colors.barrier ?? theme.colors.post), barriers.length);
    const positions: THREE.BufferAttribute[] = [];
    const normals: THREE.BufferAttribute[] = [];
    const transform = new THREE.Matrix4();
    barriers.forEach((barrier, index) => {
      const span = spans[index];
      const taper = Math.min(barrier.taper ?? 4, span / 2);
      const origin = sampleTrack(track, barrier.from + span / 2);
      const shape = geometry.clone();
      const vertices = shape.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < vertices.count; i++) {
        // Four equal template sections put vertices exactly on both taper joins.
        const unit = scenery === 'pillar' ? (vertices.getZ(i) + 1) / 2 : vertices.getZ(i) + 0.5;
        const along = unit < 0.25 ? unit * 4 * taper : unit > 0.75
          ? span - (1 - unit) * 4 * taper : taper + (unit - 0.25) * 2 * (span - 2 * taper);
        const half = barrier.halfWidth * Math.min(1, along / (barrier.taper ?? 4), (span - along) / (barrier.taper ?? 4));
        const point = sampleTrack(track, barrier.from + along);
        // Flatten the circular plan into the physical band. Without normalization
        // the cylinder's x = ±sqrt(1-z²) leaves an invisible collision strip.
        const radius = scenery === 'pillar' ? Math.sqrt(Math.max(0, 1 - vertices.getZ(i) ** 2)) : 1;
        const lateral = radius > 1e-6 ? vertices.getX(i) / radius : 0;
        const offset = barrier.center + lateral * half;
        vertices.setXYZ(i, point.x + point.nx * offset - origin.x,
          pointHeight(track, point, offset) + 0.06 + (vertices.getY(i) + 0.5) * height - origin.y,
          point.z + point.nz * offset - origin.z);
      }
      shape.computeVertexNormals();
      positions.push(vertices);
      normals.push(shape.getAttribute('normal') as THREE.BufferAttribute);
      shape.dispose();
      mesh.setMatrixAt(index, transform.makeTranslation(origin.x, origin.y, origin.z));
    });
    // Per-instance morphs keep differently sized, curved and tapered bodies in one
    // draw per scenery. These are the physical bands, without the kart-radius halo.
    geometry.morphAttributes.position = positions;
    geometry.morphAttributes.normal = normals;
    const pose = new THREE.Mesh(geometry, mesh.material);
    barriers.forEach((_, index) => {
      pose.morphTargetInfluences!.fill(0);
      pose.morphTargetInfluences![index] = 1;
      mesh.setMorphAt(index, pose);
    });
    mesh.morphTexture!.needsUpdate = true;
    mesh.name = `barriers:${scenery}`;
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    group.add(mesh);
  }
}

function buildIslands(track: Track, theme: CourseTheme, group: THREE.Group, roadIndex: RoadIndex,
  materials: CourseMaterials, labels: CourseLabels, frames: THREE.BufferGeometry[]): void {
  for (const [index, split] of (track.def.splits ?? []).entries()) {
    const point = sampleTrack(track, split.from - 30);
    const wall = widthAt(track, split.from - 30).wallHalfWidth;
    const lanes = [...split.lanes].sort((a, b) => a.offsetMin - b.offsetMin);
    for (const [side, lane] of lanes.entries()) {
      const tag = lane.risk ? 'SHORT' : 'SAFE';
      const sign = labels.face(split.name ? `${split.name} ${tag}` : tag);
      const offset = (side === 0 ? -1 : 1) * (wall + 0.25);
      sign.name = `lane-sign:${index}:${side}`;
      sign.position.set(point.x + point.nx * offset, pointHeight(track, point, offset) + 3, point.z + point.nz * offset);
      sign.rotation.y = Math.atan2(-point.tx, -point.tz);
      sign.scale.set(4.8, 1.2, 1);
      addFrame(frames, sign, 1.2, 3);
      group.add(sign);
    }
  }
  const islands = (track.def.barriers ?? []).filter(b => !b.motion && (b.scenery === 'rock' || b.scenery === 'building'));
  if (!islands.length) return;
  const spanOf = (b: Barrier) => (b.to - b.from + track.length) % track.length;
  const halfAt = (b: Barrier, along: number) => b.halfWidth * Math.min(1,
    along / (b.taper ?? 4), (spanOf(b) - along) / (b.taper ?? 4));
  const parts = islands.map(b => {
    const span = spanOf(b), taper = Math.min(b.taper ?? 4, span / 2);
    return ribbonGeometry(track, roadIndex, d => {
      const half = halfAt(b, d - b.from);
      return [b.center - half, b.center + half];
    }, 0.06 + 0.15, false, b.from, b.from + span, [b.from + taper, b.from + span - taper]);
  });
  const geometry = mergeGeometries(parts)!;
  parts.forEach(part => part.dispose());
  const ground = materials.get('ground', theme.colors.ground, THREE.DoubleSide);
  const island = new THREE.Mesh(geometry, ground);
  island.name = 'islands';
  island.receiveShadow = true;
  group.add(island);

  for (const scenery of ['rock', 'building'] as const) {
    const bodies = islands.filter(b => b.scenery === scenery);
    if (!bodies.length) continue;
    const counts = bodies.map(b => Math.max(1, Math.floor(spanOf(b) / 6)));
    const shape = scenery === 'rock' ? new THREE.DodecahedronGeometry(1, 0) : new THREE.BoxGeometry(1, 1, 1);
    shape.computeBoundingBox();
    const size = shape.boundingBox!.getSize(new THREE.Vector3());
    shape.scale(1 / size.x, 1 / size.y, 1 / size.z);
    const glazed = scenery === 'building' && ['skyline', 'neon'].includes(track.def.themeId);
    const props = new THREE.InstancedMesh(shape, materials.get(glazed ? 'facade' : 'concrete', theme.colors.barrier ?? theme.colors.post,
      THREE.FrontSide, track.def.themeId === 'garden' && scenery === 'rock'),
      counts.reduce((sum, count) => sum + count, 0));
    const transform = new THREE.Object3D();
    let index = 0;
    bodies.forEach((b, bodyIndex) => {
      const span = spanOf(b), count = counts[bodyIndex];
      for (let i = 0; i < count; i++) {
        const along = (span - (count - 1) * 6) / 2 + i * 6;
        const point = sampleTrack(track, b.from + along);
        const height = scenery === 'rock' ? 4 - i % 3 : 4 + i % 5;
        const depth = scenery === 'rock' ? height : 4;
        const available = 2 * Math.min(halfAt(b, along - depth / 2), halfAt(b, along + depth / 2))
          - 2 * ISLAND_SCENERY_CLEARANCE;
        if (available < ISLAND_SCENERY_MIN_WIDTH) continue;
        const width = Math.min(scenery === 'rock' ? height : 4, available);
        transform.position.set(point.x + point.nx * b.center, pointHeight(track, point, b.center) + 0.21 + height / 2,
          point.z + point.nz * b.center);
        transform.rotation.set(0, Math.atan2(point.tx, point.tz), 0);
        transform.scale.set(width, height, depth);
        transform.updateMatrix();
        props.setMatrixAt(index++, transform.matrix);
      }
    });
    props.count = index;
    props.name = `island-scenery:${scenery}`;
    props.receiveShadow = true;
    // InstancedMesh has one shadow flag: the building batch includes heights > 4 m.
    props.castShadow = scenery === 'rock';
    group.add(props);
  }
}

/** Dispose shared resources once, including instancing buffers and every texture slot. */
export function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
      geometries.add(object.geometry);
      for (const mat of Array.isArray(object.material) ? object.material : [object.material]) materials.add(mat);
    }
    if (object instanceof THREE.InstancedMesh) object.dispose();
  });
  const collectTexture = (value: unknown): void => {
    if (value instanceof THREE.Texture) textures.add(value);
    else if (Array.isArray(value)) value.forEach(collectTexture);
  };
  for (const mat of materials) {
    Object.values(mat).forEach(collectTexture);
    if (mat instanceof THREE.ShaderMaterial) Object.values(mat.uniforms).forEach(uniform => collectTexture(uniform.value));
  }
  geometries.forEach(geometry => geometry.dispose());
  textures.forEach(texture => texture.dispose());
  materials.forEach(mat => mat.dispose());
  root.clear();
}

function buildRoad(track: Track, theme: CourseTheme, scene: THREE.Group, roadIndex: RoadIndex,
  materials: CourseMaterials, labels: CourseLabels, frames: THREE.BufferGeometry[]): void {
  const transform = new THREE.Object3D();
  const colors = theme.colors;
  const terrain = track.def.themeId === 'harbor' ? 'water' : track.def.themeId === 'dunes' ? 'sand' : 'ground';
  const pits = track.def.surfaces.filter(zone => zone.kind === 'pit');
  if (theme.terrain !== 'suspended') {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1800, 1800),
      materials.get(terrain, colors.ground));
    ground.rotation.x = -Math.PI / 2;
    terrainUV(ground.geometry, true);
    ground.position.y = -1.45;
    ground.receiveShadow = true;
    scene.add(ground);
  }
  ribbon(track, roadIndex, scene, d => {
    const { roadHalfWidth } = widthAt(track, d);
    return [-roadHalfWidth, roadHalfWidth];
  }, materials.get(track.def.themeId === 'velodrome' ? 'wood' : 'asphalt', colors.road, THREE.DoubleSide), 0.06, false, pits, track.def.decks).name = 'road';
  for (const side of [-1, 1]) {
    const shoulder = ribbon(track, roadIndex, scene, d => {
      const w = widthAt(track, d);
      return [side * w.roadHalfWidth, side * w.wallHalfWidth];
    }, materials.get('shoulder', colors.shoulder, THREE.DoubleSide), 0.01, false, pits, track.def.decks);
    shoulder.name = `shoulder:${side}`;
    // Bake distance from the curb into the existing cut ribbon, including
    // clipped pit vertices. The apron inherits its holes and exact banking.
    const uv = shoulder.geometry.getAttribute('uv');
    const verge = new Float32Array(uv.count);
    for (let i = 0; i < uv.count; i++) {
      const station = uv.getY(i) * track.length / Math.max(1, Math.round(track.length / 5));
      verge[i] = Math.abs(uv.getX(i) - 0.5)*5 - widthAt(track, station).roadHalfWidth;
    }
    shoulder.geometry.setAttribute('verge', new THREE.BufferAttribute(verge, 1));
    if (!theme.terrain) ribbon(track, roadIndex, scene, d => {
      const { wallHalfWidth } = widthAt(track, d);
      return [side * wallHalfWidth, side * (wallHalfWidth + 22)];
    }, materials.get(terrain, colors.ground, THREE.DoubleSide), 0, true, [], track.def.decks).name = `ground:${side}`;
    ribbon(track, roadIndex, scene, d => {
      const { roadHalfWidth } = widthAt(track, d);
      return [side * (roadHalfWidth - 0.16), side * (roadHalfWidth + 0.06)];
    }, materials.get('paint', colors.line, THREE.DoubleSide), 0.075, false, pits).name = `line:${side}`;
  }
  // Serpentine's continuous paired ribbons share finishes and culling bounds.
  if (track.def.themeId === 'serpentine') {
    for (const kind of ['ground', 'shoulder', 'line']) {
      const left = scene.getObjectByName(kind + ':-1');
      const right = scene.getObjectByName(kind + ':1');
      if (left instanceof THREE.Mesh && right instanceof THREE.Mesh) mergePair(left, right);
    }
  }
  buildDecks(track, theme, scene, roadIndex, materials);
  const distances = sectionDistances(track, Math.floor(track.length / 3), 0, track.length,
    pits.flatMap(pit => [pit.from, pit.to]));
  const count = distances.length - 1;
  const curb = new THREE.InstancedMesh(curbGeometry(), materials.get('paint', 0xffffff), count * 2);
  const rails = new THREE.InstancedMesh(railGeometry(), materials.get('metal', colors.rail, THREE.DoubleSide), count * 2);
  const posts = new THREE.InstancedMesh(postGeometry(), materials.get('paint', colors.post), count * 2);
  const dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.13, 1.8).rotateX(-Math.PI / 2), materials.get('paint', colors.dash), Math.floor(count / 3));
  const markerPoses: THREE.Matrix4[] = [];
  let lastMarker = -Infinity;
  let curbCount = 0, railCount = 0, postCount = 0, dashCount = 0;
  // Include the whole wall/curb footprint, rather than just its centre. The
  // stations above split ribbons at the lips; the small margin covers curvature.
  const touchesPit = (from: number, to: number, offset: number, half: number): boolean => pits.some(pit => {
    const overlaps = [from, (from + to) / 2, to].some(d => withinSpan(track, d, pit));
    const roadHalf = widthAt(track, (from + to) / 2).roadHalfWidth;
    return overlaps && offset + half > (pit.offsetMin ?? -roadHalf)
      && offset - half < (pit.offsetMax ?? roadHalf);
  });
  const vertex = new THREE.Vector3();
  const crossesPitLip = (mesh: THREE.InstancedMesh, distance: number): boolean => pits.some(pit => {
    // On bends a straight rail's corner can cross the lip even when its centre
    // station does not. Project the actual footprint near either end of a pit.
    if (![pit.from, pit.to].some(d => Math.abs((d - distance + track.length * 1.5) % track.length - track.length / 2) < 6)) return false;
    const vertices = mesh.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      vertex.fromBufferAttribute(vertices, i).applyMatrix4(transform.matrix);
      const p = projectToTrack(track, vertex.x, vertex.z, distance, vertex.y);
      const half = widthAt(track, p.distance).roadHalfWidth;
      if (withinSpan(track, p.distance, pit) && p.offset > (pit.offsetMin ?? -half)
        && p.offset < (pit.offsetMax ?? half)) return true;
    }
    return false;
  });
  for (let i = 0; i < count; i++) {
    const from = distances[i]!;
    const to = distances[i + 1]!;
    const length = to - from;
    const p = sampleTrack(track, (from + to) / 2);
    const { roadHalfWidth, wallHalfWidth } = widthAt(track, p.distance);
    const startWidth = widthAt(track, from);
    const endWidth = widthAt(track, to);
    const a = sampleTrack(track, from), b = sampleTrack(track, to);
    const taper = Math.max(Math.abs(startWidth.wallHalfWidth - widthAt(track, from - 0.1).wallHalfWidth),
      Math.abs(endWidth.wallHalfWidth - widthAt(track, to + 0.1).wallHalfWidth)) / 0.1;
    for (let s = 0; s < 2; s++) {
      const side = s * 2 - 1;
      place(track, transform, p, side * (roadHalfWidth + 0.32), 0.12);
      const roadSlope = side * (endWidth.roadHalfWidth - startWidth.roadHalfWidth) / length;
      transform.rotation.y += Math.atan(roadSlope);
      transform.scale.z = (length + (track.def.widthKeys?.length ? 0 : 0.1)) * Math.hypot(1, roadSlope);
      transform.updateMatrix();
      if (!touchesPit(from - 0.2, to + 0.2, side * (roadHalfWidth + 0.32), 0.35) && !crossesPitLip(curb, p.distance)) {
        curb.setMatrixAt(curbCount, transform.matrix);
        curb.setColorAt(curbCount++, new THREE.Color(i % 2 ? colors.curb[1] : colors.curb[0]));
      }
      place(track, transform, p, side * wallHalfWidth, 0.83);
      // The outside wall travels farther than the centreline. Span the actual
      // chord in 3D, with a short lap at each joint (limited at width keys).
      const left = side * startWidth.wallHalfWidth, right = side * endWidth.wallHalfWidth;
      const dx = b.x + b.nx * right - a.x - a.nx * left;
      const dz = b.z + b.nz * right - a.z - a.nz * left;
      const dy = pointHeight(track,b,right) - pointHeight(track,a,left);
      const chord = Math.hypot(dx,dy,dz);
      const overlap = Math.min(0.16, 0.016 / Math.max(0.001, taper, Math.abs(right-left) / length));
      transform.rotation.y = Math.atan2(dx,dz);
      transform.rotation.x = -Math.atan2(dy,Math.hypot(dx,dz));
      // Preserve the sampled centre at tapers and banks. On tight curves the
      // two ends can be asymmetric about that centre, so cover the longer half.
      const start = Math.hypot(a.x + a.nx * left - transform.position.x, a.z + a.nz * left - transform.position.z);
      const end = Math.hypot(b.x + b.nx * right - transform.position.x, b.z + b.nz * right - transform.position.z);
      transform.scale.z = Math.max(chord, Math.hypot(2 * Math.max(start, end), dy)) + overlap;
      transform.updateMatrix();
      if (!touchesPit(from - 0.2, to + 0.2, side * wallHalfWidth, 0.14) && !crossesPitLip(rails, p.distance)) {
        rails.setMatrixAt(railCount++, transform.matrix);
      }
      place(track, transform, p, side * wallHalfWidth, 0.51);
      if (!touchesPit(p.distance - 0.2, p.distance + 0.2, side * wallHalfWidth, 0.14) && !crossesPitLip(posts, p.distance)) {
        posts.setMatrixAt(postCount++, transform.matrix);
        // Mount directly on the outer posts. Sample ahead so the first pair
        // signals entry before the corner fills the camera.
        if (p.distance - lastMarker >= 8) {
          const a = sampleTrack(track, p.distance - 5), b = sampleTrack(track, p.distance + 23);
          const bend = trackTurn(a.tx, a.tz, b.tx, b.tz);
          if (side * bend < -0.21) {
            const { x, y, z } = transform.position;
            markerPoses.push(new THREE.Matrix4().makeTranslation(x, y - 0.51, z));
            lastMarker = p.distance;
          }
        }
      }
    }
    if (i % 3 === 0 && i / 3 < dashes.count) {
      place(track, transform, p, 0, 0.085);
      if (!touchesPit(p.distance - 0.9, p.distance + 0.9, 0, 0.065)) dashes.setMatrixAt(dashCount++, transform.matrix);
    }
  }
  curb.count = curbCount;
  rails.count = railCount;
  posts.count = postCount;
  dashes.count = dashCount;
  curb.name = 'curbs';
  rails.name = 'rails';
  posts.name = 'posts';
  rails.castShadow = false;
  const markers = new THREE.InstancedMesh(apexMarker(colors.motionBarrier ?? 0xe33e29),
    materials.get('paint', 0xffffff, THREE.FrontSide, true), markerPoses.length);
  markerPoses.forEach((pose, i) => markers.setMatrixAt(i, pose));
  markers.name = 'corner:markers';
  scene.add(curb, rails, posts, dashes, markers);
  // Procedural checkered start line and gantry.
  const start = sampleTrack(track, 0);
  const { roadHalfWidth: startHalfWidth } = widthAt(track, 0);
  const arch = new THREE.Group();
  arch.position.set(start.x, pointHeight(track, start, 0), start.z);
  arch.rotation.order = 'YXZ';
  arch.rotation.y = Math.atan2(start.tx, start.tz);
  // Keep local XZ widths unchanged while shearing the gantry and checker heights.
  const slope = pointHeight(track, start, 1) - start.y;
  arch.add(...gantry(startHalfWidth, slope, colors.gate, materials));
  const banner = labels.face('POCKET CIRCUIT');
  banner.geometry.scale(startHalfWidth * 1.5, 1.12, 1);
  banner.geometry.applyMatrix4(new THREE.Matrix4().makeShear(-slope, 0, 0, 0, 0, 0));
  banner.position.set(0, 7, -0.425);
  banner.rotation.y = Math.PI;
  const rear = labels.face('POCKET CIRCUIT');
  rear.geometry.scale(startHalfWidth * 1.5, 1.12, 1);
  rear.geometry.applyMatrix4(new THREE.Matrix4().makeShear(slope, 0, 0, 0, 0, 0));
  rear.position.set(0, 7, 0.425);
  arch.add(banner, rear);
  if (track.def.themeId === 'serpentine') mergePair(banner, rear);
  const line = new THREE.InstancedMesh(new THREE.PlaneGeometry(startHalfWidth / 8, 0.75).rotateX(-Math.PI / 2),
    materials.get('paint', 0xffffff), 48);
  transform.scale.set(1, 1, 1);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 3; z++) {
      const offset = (x - 7.5) * startHalfWidth / 8;
      transform.position.set(offset, 0.09 + (pointHeight(track, start, offset) - start.y), (z - 1) * 0.75);
      transform.rotation.set(0, 0, rollAt(track, 0));
      transform.scale.x = 1 / Math.cos(rollAt(track, 0));
      transform.updateMatrix();
      line.setMatrixAt(x * 3 + z, transform.matrix);
      line.setColorAt(x * 3 + z, new THREE.Color((x + z) % 2 ? colors.checker[1] : colors.checker[0]));
    }
  }
  arch.add(line);
  scene.add(arch);
  // Positive lateral is screen-left when looking along the forward tangent.
  for (const direction of [-1, 1]) {
    const points = theme.signFractions.map(f => sampleTrack(track, track.length * f)).filter(p => {
      const ahead = sampleTrack(track, p.distance + 32);
      return (trackTurn(p.tx, p.tz, ahead.tx, ahead.tz) < 0 ? -1 : 1) === direction;
    });
    if (!points.length) continue;
    const face = labels.face(direction > 0 ? '‹ ‹ ‹' : '› › ›');
    const signs = new THREE.InstancedMesh(face.geometry, face.material, points.length);
    signs.name = 'chevrons:' + direction;
    points.forEach((p, i) => {
      const offset = -direction * (widthAt(track, p.distance).wallHalfWidth + 0.35);
      face.position.set(p.x + p.nx * offset, pointHeight(track, p, offset) + 2.5, p.z + p.nz * offset);
      face.rotation.y = Math.atan2(-p.tx + direction * p.nx * 0.45, -p.tz + direction * p.nz * 0.45);
      face.scale.set(4.8, 1.8, 1);
      face.updateMatrix();
      signs.setMatrixAt(i, face.matrix);
      addFrame(frames, face, 1.8, 2.5);
    });
    scene.add(signs);
  }
}

export function place(track: Track, object: THREE.Object3D, point: TrackSample, offset: number, lift: number): void {
  object.position.set(point.x + point.nx * offset, pointHeight(track, point, offset) + lift, point.z + point.nz * offset);
  const next = sampleTrack(track, point.distance + 0.5);
  object.rotation.set(-Math.atan2(pointHeight(track, next, offset) - pointHeight(track, point, offset), 0.5),
    Math.atan2(point.tx, point.tz), rollAt(track, point.distance), 'YXZ');
  object.scale.set(1, 1, 1);
  object.updateMatrix();
}

function addFrame(frames: THREE.BufferGeometry[], face: THREE.Mesh, height: number, lift: number) {
  const matrix = new THREE.Matrix4().makeRotationFromEuler(face.rotation).setPosition(face.position);
  for (const part of signFrame(height, lift)) frames.push(part.applyMatrix4(matrix));
}

function buildGrid(
  track: Track,
  theme: CourseTheme,
  group: THREE.Group,
  road: RoadIndex,
  materials: CourseMaterials
) {
  // No foundations in midair, inside the cavern or through the stadium bowl.
  if (theme.terrain === 'plaza' || ['cavern', 'velodrome'].includes(track.def.themeId)) return;
  const { gate, line, curb } = theme.colors;
  const suspended = theme.terrain === 'suspended';
  if (!suspended) for (const side of [1, -1]) {
    const stand = side === 1;
    for (const station of [14, 24, -13]) {
      const pose = besideGrid(track, road, station, side, 7.2, stand ? 20 : 15, 2.5);
      if (!pose) continue;
      // Extend the plinth down to the field on steeply elevated starts.
      const foundation = Math.max(2, pose.elements[13] + 1.6);
      const paint = materials.get('paint', 0xffffff, THREE.FrontSide, true);
      const mesh = new THREE.Mesh((stand ? grandstand : pitControl)(gate, line, foundation), paint);
      mesh.name = stand ? 'grid:grandstand' : 'grid:control';
      mesh.applyMatrix4(pose);
      mesh.receiveShadow = true;
      group.add(mesh);
      break;
    }
  }
  const flags: THREE.BufferGeometry[] = [];
  const mount = new THREE.Object3D();
  for (const side of [-1, 1])
    for (const [i, station] of [-21, -12, -4, 5, 14, 23, 32].entries()) {
      if (suspended) {
        // Clamp the socket to the rail at 0.83 m, with the fabric flying outboard.
        place(track, mount, sampleTrack(track, station), side * widthAt(track, station).wallHalfWidth, 0.83);
        flags.push(pennant(i % 2 ? gate : curb[1], line)
          .rotateY(side > 0 ? -0.48 : Math.PI + 0.48).applyMatrix4(mount.matrix));
        continue;
      }
      const pose = besideGrid(track, road, station, side, 1, 4.4, 1.35);
      if (pose)
        flags.push(
          pennant(station % 2 ? gate : curb[0], line)
            .rotateY(-1.45)
            .applyMatrix4(pose)
        );
    }
  if (flags.length) {
    const poles = paintedBatch(flags, materials);
    poles.name = 'grid:pennants';
    group.add(poles);
  }
}
