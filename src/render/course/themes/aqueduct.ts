import { CourseMaterials } from '../courseMaterials';
import * as kit from '../sceneryGeometry';
import * as THREE from 'three';
import { buildOpenDeckEdges } from '../openDeckEdges';
import { sampleTrack } from '../../../sim';
import { widthAt } from '../../../sim/corridor';
import type { CourseTheme } from '../buildCourse';
import { anchors } from '../sceneryPlacement';
import { RoadIndex } from '../roadIndex';
import { meadow } from './meadow';

export const aqueduct: CourseTheme = {
  ...meadow,
  colors: {
    ...meadow.colors,
    sky: 0xb9dde4, skyTop: 0x77b8d2, skyBottom: 0xe8e0bf,
    ground: 0x96996b, road: 0x9a805a, shoulder: 0xb49b70,
    deck: 0xd8b878, pillar: 0xb18a4f, line: 0xffedbd,
    curb: [0xe2c48a, 0x9c7747], rail: 0xd3b47c, post: 0x9c7747,
    dash: 0xe8d4a5, gate: 0xb18a4f, barrier: 0xb18a4f,
    bannerBackground: '#756040', bannerText: '#fff1cd',
    checker: [0xffedbd, 0x756040], signBackground: '#e2c48a', signText: '#51432d',
    surfaces: { ...meadow.colors.surfaces, dirt: 0xb49b70, fall: 0x328e9b },
    dust: 0xc4e2eb,
  },
  sky: { preset: 'day' },
  fog: { color: 0xd8dfce, near: 200, far: 600 },
  lighting: {
    exposure: 1.06, environmentIntensity: 0.39,
    hemisphere: { sky: 0xf2f5e3, ground: 0x807650, intensity: 2.25 },
    sun: { ...meadow.lighting.sun, color: 0xffe5b5 },
  },
  budget: { trees: 0, rocks: 24, flowers: 0 },
  atmosphere: { kind: 'spray', color: 0xd8f4ff, secondaryColor: 0x8cd6f0, count: 140, size: 0.48, fallSpeed: 1.5, driftSpeed: 2.2, opacity: 0.62 },
  buildProps(track, scene, budget, materials = new CourseMaterials()) {
    const arches = new THREE.InstancedMesh(kit.aqueductBay(),
      materials.get('concrete', 0xc49b5d, THREE.FrontSide, true), budget.rocks);
    // Sink the water slightly into the channel bed, whose top is at local y = 11.05.
    const water = new THREE.InstancedMesh(new THREE.BoxGeometry(3.2, 0.06, 12).translate(0, 11.07, 0),
      materials.get('water', 0x328e9b), budget.rocks);
    arches.name = 'aqueduct:arches';
    water.name = 'aqueduct:water';
    arches.receiveShadow = true;
    const index = new RoadIndex(track), transform = new THREE.Object3D();
    // Reserve the grid approach and both sides of the climb first, before
    // filling in the outer loop and return. Keep each four-bay run continuous.
    const spans = 4;
    const stations = [38, 1175, 1120, 490, 835, 1780];
    const centers: THREE.Vector2[] = [];
    let count = 0;
    for (const [i, station] of stations.entries()) {
      const point = sampleTrack(track, station);
      for (let attempt = 0; attempt < 48; attempt++) {
        const offset = ((i + attempt) % 2 ? -1 : 1)
          * (widthAt(track, point.distance).wallHalfWidth + 32 + Math.floor(attempt / 2) * 8);
        const center = new THREE.Vector2(point.x + point.nx * offset, point.z + point.nz * offset);
        if (centers.some(other => center.distanceTo(other) < 50)) continue;
        // Accept a complete arcade or retry it as a unit, including the end piers.
        const bays = Array.from({length: spans}, (_, j) => {
          const d = (j - (spans-1)/2)*12;
          return new THREE.Vector3(center.x + point.tx*d, -1.35, center.y + point.tz*d);
        });
        if (bays.some(p => index.heightAt(p.x,p.z,false,22) !== undefined
          || index.heightAt(p.x,p.z,true,22) !== undefined)) continue;
        centers.push(center);
        for (const bay of bays) {
          transform.position.copy(bay);
          transform.rotation.set(0, Math.atan2(point.tx, point.tz), 0);
          transform.updateMatrix();
          arches.setMatrixAt(count, transform.matrix);
          water.setMatrixAt(count++, transform.matrix);
        }
        break;
      }
    }
    arches.count = water.count = count;
    const groves = Array.from({ length: 44 }, (_, i) => track.length * (i + 0.5 + 0.32 * Math.sin(i * 17)) / 44);
    groves.push(1040, 1080, 1060, 1130, 1150, 1160, 1190, 1200, 1220, 1240, 1260, 1280);
    anchors(track, scene, 'aqueduct:cypress', kit.oliveGrove(), groves, -1,
      i => 6 + 21 * Math.sin(i * 3.7) ** 2, 1, kit.finish(), 0, true);
    scene.add(arches, water);
  },
  buildLandmarks: (track, scene) => buildOpenDeckEdges(track, scene, 'aqueduct', 0xb18a4f),
};
