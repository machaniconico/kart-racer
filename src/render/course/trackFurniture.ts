import * as THREE from 'three';
import { pennant } from './sceneryGeometry';
import { bake, bakeGeometry, tint } from '../geometryBatch';
import type { CourseMaterials } from './courseMaterials';

type Profile = readonly [number, number][];
function sweep(points: Profile, depth = 1, segments = 1, bevel = 0) {
  const outline = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(outline, {
    depth, steps: segments, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1,
  })
    .translate(0, 0, -depth / 2);
}

// Adjacent sections overlap. Sweep the visible skin only, omitting buried
// bottoms and internal end caps. A folded steel sheet is visible on both sides.
function strip(profile: Profile) {
  const positions: number[] = [], uv: number[] = [];
  for (let i = 1; i < profile.length; i++) {
    for (const [j, z] of [[i-1,-0.5],[i-1,0.5],[i,0.5],[i,0.5],[i,-0.5],[i-1,-0.5]]) {
      positions.push(...profile[j], z);
      uv.push(j / (profile.length - 1), z + 0.5);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  return geometry;
}

export function curbGeometry() {
  return strip([[-0.325,-0.08], [-0.2,0.08], [0.2,0.08], [0.325,-0.08]]);
}

export function railGeometry() {
  return strip([[0,-0.27], [-0.085,-0.18], [0,0], [-0.085,0.18], [0,0.27]]);
}

export function postGeometry() {
  // The base sits below the verge. Keep the tapered sides and exposed top
  // in ten triangles per post, including on the uncullable full-course path.
  const post = new THREE.BoxGeometry(0.21, 1.05, 0.22);
  const position = post.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) < 0) position.setX(i, position.getX(i) * 0.81);
  }
  const indices = Array.from(post.index!.array);
  const bottom = post.groups[3];
  indices.splice(bottom.start, bottom.count);
  post.clearGroups();
  post.setIndex(indices);
  post.computeVertexNormals();
  return post;
}

export function pillarGeometry() {
  return new THREE.LatheGeometry([[0, -0.5], [0.45, -0.5], [0.45, -0.44], [0.36, -0.41],
    [0.36, 0.39], [0.45, 0.44], [0.45, 0.49], [0.41, 0.5], [0, 0.5]].map(([x, y]) => new THREE.Vector2(x, y)), 8);
}

export function barrierGeometry() {
  return sweep([[-1, -0.6], [1, -0.6], [1, 0.42], [0.86, 0.6], [-0.86, 0.6], [-1, 0.42]], 1, 4);
}

function plate(w: number, h: number, depth: number, edge: number) {
  const bevel = Math.min(0.045, edge * 0.5, depth * 0.22);
  const x = w / 2 - bevel, y = h / 2 - bevel;
  return sweep([[-x+edge, -y], [x-edge, -y], [x, -y+edge], [x, y-edge],
    [x-edge, y], [-x+edge, y], [-x, y-edge], [-x, -y+edge]], depth - 2 * bevel, 1, bevel);
}

export function signFrame(height: number, lift: number) {
  return [
    tint(plate(5.08, height + 0.28, 0.18, 0.12).translate(0, 0, -0.11), 0xdde4ea),
    tint(plate(4.94, height + 0.14, 0.05, 0.06).translate(0, 0, -0.03), 0x182338),
    tint(plate(0.21, lift, 0.22, 0.04).translate(0, -lift / 2, -0.28), 0x8292a1),
  ];
}

export function paintedBatch(parts: THREE.BufferGeometry[], materials: CourseMaterials) {
  const paint = materials.get('metal', 0xffffff, THREE.FrontSide, true);
  return bake(parts, paint);
}

/** Bake in arch space, then shear every height so banked spans keep their XZ footprint. */
export function gantry(half: number, slope: number, color: number, materials: CourseMaterials) {
  const steel = 0xb8ccd9,
    trim = 0x1b2432;
  const width = 2 * half + 3;
  const parts = [
    tint(plate(width, 1.68, 0.72, 0.33).translate(0, 7, 0), color),
    tint(plate(width - 0.7, 0.14, 0.85, 0.06).translate(0, 7.8, 0), steel),
    tint(plate(half * 1.5 + 0.34, 1.36, 0.83, 0.11).translate(0, 7, 0), trim),
    tint(plate(5.7, 0.23, 0.48, 0.08).translate(0, 6.13, 0), steel),
  ];
  for (const side of [-1, 1]) {
    const x = side * (half + 1.1);
    parts.push(
      tint(plate(0.78, 7.5, 0.74, 0.22).translate(x, 3.75, 0), color),
      tint(plate(1.04, 0.82, 1, 0.15).translate(x, 0.41, 0), trim),
      tint(
        plate(0.34, 3.15, 0.54, 0.11)
          .rotateZ(side * 0.77)
          .translate(x - side, 5.42, 0),
        steel
      )
    );
    for (const z of [-0.38, 0.38]) {
      parts.push(tint(plate(0.38, 5.3, 0.08, 0.12).translate(x, 3.48, z), trim));
    }
    for (let i = 0; i < 6; i++) {
      parts.push(tint(new THREE.BoxGeometry(0.85, 0.1, 0.88).translate(x, 1.1 + i * 0.93, 0), steel));
    }
  }
  // Warren truss above the sign and a continuous visor over the lamp pods.
  parts.push(
    tint(new THREE.BoxGeometry(width, 0.16, 0.44).translate(0, 8.65, 0), trim),
    tint(plate(5.84, 0.18, 1.08, 0.07).translate(0, 6.04, -0.13), trim)
  );
  const bay = width / 16;
  for (let i = 0; i < 16; i++) {
    parts.push(
      tint(
        new THREE.BoxGeometry(Math.hypot(bay, 0.85), 0.13, 0.26)
          .rotateZ((i % 2 ? -1 : 1) * Math.atan2(0.85, bay))
          .translate((i - 7.5) * bay, 8.22, 0),
        steel
      )
    );
  }
  for (const side of [-1, 1]) {
    const x = side * (half + 1.1);
    parts.push(
      pennant(color, 0xffdc58)
        .rotateY(side < 0 ? Math.PI : 0)
        .translate(x, 5.6, 0),
      tint(
        sweep(
          [
            [0, 0],
            [1.45, 1.1],
            [1.45, 4],
            [0, 4.5],
          ],
          0.28
        )
          .rotateY(side < 0 ? Math.PI : 0)
          .translate(x, 3.6, 0),
        color
      )
    );
    for (const z of [-0.16, 0.16])
      for (let i = 0; i < 3; i++)
        parts.push(
          tint(
            new THREE.BoxGeometry(0.86, 0.19, 0.05)
              .rotateZ(side * 0.57)
              .translate(x + side * 0.9, 5.3 + i * 0.59, z),
            steel
          )
        );
  }
  const bulbs: THREE.BufferGeometry[] = [];
  for (let i = -2; i <= 2; i++) {
    const x = i * 1.04;
    parts.push(tint(plate(0.91, 1.66, 0.54, 0.16).translate(x, 5.34, 0), trim));
    [0xff2433, 0xffac14, 0x1dff82].forEach((rgb, j) => {
      const y = 5.84 - j * 0.5;
      parts.push(tint(new THREE.BoxGeometry(0.57, 0.055, 0.32).translate(x, y + 0.225, -0.41), trim));
      parts.push(
        tint(
          new THREE.CylinderGeometry(0.234, 0.234, 0.15, 10, 1, true).rotateX(Math.PI / 2).translate(x, y, -0.32),
          steel
        )
      );
      bulbs.push(
        tint(new THREE.SphereGeometry(0.19, 10, 4, -Math.PI, Math.PI).scale(1, 1, 0.42).translate(x, y, -0.4), rgb)
      );
    });
  }
  const frame = paintedBatch(parts, materials);
  frame.castShadow = frame.receiveShadow = true;
  const lights = bake(
    bulbs,
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.18,
      emissive: 0xffffff,
      emissiveIntensity: 0.85,
    })
  );
  // Multiply the emissive term by the per-lens tint within the single light batch.
  lights.material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      'totalEmissiveRadiance *= vColor.rgb;'
    );
  };
  const bank = new THREE.Matrix4().makeShear(slope, 0, 0, 0, 0, 0);
  for (const mesh of [frame, lights]) mesh.geometry.applyMatrix4(bank);
  return [frame, lights];
}

export function apexMarker(accent: number) {
  return bakeGeometry(
    [0x222b36, accent, 0xfffaf0, accent, 0xfffaf0].map((color, i) =>
      tint(new THREE.CylinderGeometry(0.17, 0.17, 0.245, 4, 1, i !== 4).translate(0, 1.07 + i * 0.245, 0), color)
    )
  );
}
