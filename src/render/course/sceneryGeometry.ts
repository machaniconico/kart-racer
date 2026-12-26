import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import { bake, bakeGeometry, tint } from '../geometryBatch';

type Part = THREE.BufferGeometry;
type Point = [number, number, number];
const white = 0xffffff;
const tau = Math.PI * 2;

export function finish(color = white, roughness = 0.85, metalness = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, vertexColors: true });
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
  return tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
}

function rod(a: Point, b: Point, bottom: number, top: number, color: number, sides = 5, open = false) {
  const direction = new THREE.Vector3(...b).sub(new THREE.Vector3(...a));
  const mid = new THREE.Vector3(...a).addScaledVector(direction, 0.5);
  const geometry = new THREE.CylinderGeometry(top, bottom, direction.length(), sides, 1, open);
  return tint(
    geometry
      .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize()))
      .translate(mid.x, mid.y, mid.z),
    color
  );
}

function drum(bottom: number, top: number, low: number, high: number, color: number, sides = 8) {
  return rod([0, low, 0], [0, high, 0], bottom, top, color, sides);
}

// Build only exposed faces. Repeat vertices at seams for crisp strata, UVs and facet normals.
type Ring = [height: number, radius: number, color: number, shift?: number];
function strata(rings: Ring[], sides: number, variation = 0.14, scallop = 0, phase = 0) {
  const vertices: number[] = [],
    colors: number[] = [],
    uv: number[] = [];
  function vertex(level: number, i: number, light: THREE.Color) {
    const [y, r, , shift = 0] = rings[level];
    const a = ((i % sides) * tau) / sides;
    const radius = r * (1 - variation * (0.5 + 0.32 * Math.sin(3 * a) + 0.18 * Math.cos(2 * a)));
    vertices.push(
      Math.sin(a) * radius + shift,
      y + r * (variation * 0.22 * Math.sin(a + level + phase) - (i % 2) * scallop),
      Math.cos(a) * radius
    );
    uv.push(i / sides, level / (rings.length - 1));
    colors.push(light.r, light.g, light.b);
  }
  for (let j = 1; j < rings.length; j++)
    for (let i = 0; i < sides; i++) {
      const light = new THREE.Color(rings[j][2]).multiplyScalar(0.88 + 0.12 * Math.sin(i * 13 + j));
      if (rings[j - 1][1]) {
        vertex(j - 1, i, light);
        vertex(j - 1, i + 1, light);
        vertex(j, i, light);
      }
      if (rings[j][1]) {
        vertex(j, i, light);
        vertex(j - 1, i + 1, light);
        vertex(j, i + 1, light);
      }
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  return geometry;
}

export function trunk(height = 4, lean = 0) {
  return bakeGeometry([
    drum(0.72, 0.38, -0.45, 0.68, 0xb8a596, 6),
    rod([0, 0.55, 0], [lean, height, 0], 0.4, 0.21, white, 6, true),
    ...[-1, 1].map(s =>
      rod([lean * 0.57, height * 0.57, 0], [lean + 1.38 * s, height * 0.98, s * 0.45], 0.26, 0.11, 0xe5d2bc, 4, true)
    ),
  ]);
}

export function crown(style: 'oak' | 'blossom' | 'wind' = 'oak') {
  const wind = style === 'wind',
    flat = style === 'blossom' ? 0.68 : wind ? 0.76 : 1;
  const lobes: Point[] = [
    [-1.28, -0.25, 0.32],
    [1.36, 0.04, 0.45],
    [0, -0.32, -1.08],
    [wind ? 1.25 : 0, 1, 0],
  ];
  return bakeGeometry(
    lobes.map(([x, y, z], i) => {
      const lobe = new THREE.IcosahedronGeometry(1, 0);
      const p = lobe.getAttribute('position');
      tint(lobe, i === 3 ? 0xfffddf : 0xe0efdf);
      const colors = lobe.getAttribute('color');
      for (let j = 0; j < p.count; j++) {
        const sun = 0.78 + 0.36 * p.getY(j);
        colors.setXYZ(j, colors.getX(j) * sun, colors.getY(j) * sun, colors.getZ(j) * (sun + 0.08));
      }
      // Blend the facet and radial normals to round the crown without subdivisions.
      const n = lobe.getAttribute('normal'),
        v = new THREE.Vector3();
      for (let j = 0; j < p.count; j++) {
        v.fromBufferAttribute(n, j).lerp(new THREE.Vector3().fromBufferAttribute(p, j), 0.7).normalize();
        n.setXYZ(j, v.x, v.y, v.z);
      }
      return lobe.scale(i === 3 ? 2.12 : 1.8, 1.85 * flat, 1.85).translate(x + (wind ? 0.7 : 0), y * flat, z);
    })
  );
}

export function conifer(snow: boolean) {
  return bakeGeometry(
    [1, 0.81, 0.59].map((scale, i) =>
      strata(
        [
          [0, 0, 0],
          [0, 1, 0x173c45],
          [0.17, 0.91, 0x295c59],
          [1, 0, snow ? 0xf2fbff : 0x528274],
        ],
        8,
        0.09,
        0.12
      )
        .scale(2.4 * scale, 3.1 - i * 0.23, 2.4 * scale)
        .translate(0, -2.4 + i * 1.55, 0)
    )
  );
}

export function boulder(snow = false) {
  return strata(
    [
      [-0.9, 0.79, 0],
      [-0.12, 1, 0x918c91],
      [0.08, 0.87, 0xc5bcaf],
      [0.17, 0.88, 0x786d69],
      [0.68, 0.63, snow ? 0xe6f5ff : 0xd5cfc5, 0.14],
      [0.83, 0, white, 0.2],
    ],
    6,
    0.24
  );
}

export function mesa(split = false) {
  const shelf = () =>
    strata(
      [
        [-0.58, 1, 0],
        [-0.24, 0.74, 0xc8a694],
        [-0.2, 0.79, 0xffe5b9],
        [0.1, 0.69, 0xd0a08a, 0.06],
        [0.15, 0.62, 0x89483e, 0.06],
        [0.2, 0.72, 0xf7c496],
        [0.46, 0.66, white],
        [0.46, 0, 0xffdfbf],
      ],
      7,
      0.12
    );
  return split
    ? bakeGeometry([
        shelf().scale(0.54, 1, 0.85).translate(-0.39, 0, 0),
        shelf().scale(0.43, 0.8, 0.72).translate(0.41, -0.1, 0),
      ])
    : shelf();
}

export function cap() {
  return strata(
    [
      [-0.5, 0.64, 0],
      [0.23, 0.79, 0xffd591],
      [0.5, 0.69, white],
      [0.51, 0, white],
    ],
    7,
    0.12
  );
}

// Camera-relative distant layer inside the 650 m far plane. Draw before the
// terrain without writing depth so even the longest courses retain a skyline.
export function horizon(fog: number, ground: number, sky: number, seed: number) {
  const vertices: number[] = [],
    colors: number[] = [];
  const haze = new THREE.Color(fog),
    base = new THREE.Color(ground);
  const count = 160;
  for (const layer of [1, 0]) {
    const tone = haze
      .clone()
      .lerp(base, layer ? 0.22 : 0.47)
      .lerp(new THREE.Color(sky), 0.12);
    function vertex(i: number, level: number) {
      const a = ((i % count) * tau) / count,
        phase = seed + 5 * layer;
      const crest =
        35 +
        layer * 18 +
        13 * Math.cos(5 * a + phase) +
        10 * Math.sin(13 * a - phase) +
        6 * Math.sin(31 * a + phase) +
        5 * Math.cos(73 * a);
      const r = 490 + layer * 55 + 12 * Math.sin(7 * a) + level * 10;
      vertices.push(r * Math.sin(a), level ? crest * (level === 1 ? 0.48 : 1) : -40, r * Math.cos(a));
      colors.push(
        ...tone
          .clone()
          .multiplyScalar(0.89 + 0.09 * Math.cos(31 * a + phase))
          .lerp(haze, [1, 0.37, 0.08][level])
          .toArray()
      );
    }
    for (let i = 0; i < count; i++)
      for (let j = 0; j < 2; j++) {
        vertex(i, j);
        vertex(i, j + 1);
        vertex(i + 1, j);
        vertex(i + 1, j);
        vertex(i, j + 1);
        vertex(i + 1, j + 1);
      }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const ridge = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, depthWrite: false })
  );
  ridge.name = 'course:horizon';
  ridge.renderOrder = -90;
  return ridge;
}

export function mountain(snow = false) {
  const parts: Part[] = [];
  // Broken shoulders, a shelf below the summit, and windward subsidiary spurs.
  for (const [x, h, z, w, lean] of [
    [0, 1, 0, 0.83, 0.16],
    [-0.49, 0.72, 0.09, 0.55, -0.09],
    [0.53, 0.81, -0.14, 0.52, 0.13],
    [-0.21, 0.55, -0.42, 0.42, -0.14],
    [0.34, 0.46, 0.45, 0.46, -0.1],
  ]) {
    const rings: Ring[] = [
      [-0.09, 1, 0],
      [0.34, 0.69, 0x9baab0],
      [0.55, 0.42, 0xbac3c3, lean],
      [0.6, 0.43, 0x919fa9, lean],
      [0.76, 0.26, 0xdad9ce, lean * 1.2],
      [0.88, 0.13, 0xe4e7ec, lean * 1.6],
      [1, 0, white, lean * 2],
    ];
    // Snow follows the same facets with an irregular lower edge and a
    // slight outward expansion to avoid coplanar fragments.
    const profile = h < 0.6 ? [rings[0], rings[3], rings[4], rings[6]] : rings;
    const start = snow ? profile.indexOf(rings[3]) : 0;
    const sides = h < 0.6 ? 6 : 8;
    const geometry = strata(profile.slice(start), sides, 0.29, 0.15, start);
    const p = geometry.getAttribute('position'),
      colors = geometry.getAttribute('color');
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (snow) {
        // Slide each lower vertex along its own slope, keeping the snow
        // attached to the rock even at deeply cut gullies.
        if (geometry.getAttribute('uv').getY(i) === 0) {
          const next = i % 6 === 0 ? i + 2 : i % 6 === 1 ? i + 4 : i + 1;
          const t = 0.35 + 0.25 * Math.sin(p.getX(i) * 17);
          const v = new THREE.Vector3()
            .fromBufferAttribute(p, i)
            .lerp(new THREE.Vector3().fromBufferAttribute(p, next), t);
          p.setXYZ(i, v.x, v.y, v.z);
        }
        p.setY(i, p.getY(i) + 0.004);
        const shade = Math.max(0, 0.76 - y);
        colors.setXYZ(i, 0.92 - shade, 0.97 - 0.62 * shade, 1);
      } else {
        const light = new THREE.Color()
          .fromBufferAttribute(colors, i)
          .lerp(new THREE.Color(0xb1c5ce), Math.max(0, 0.5 - y));
        colors.setXYZ(i, light.r, light.g, light.b);
      }
    }
    geometry.computeVertexNormals();
    parts.push(geometry.scale(w, h, w * 0.85).translate(x, -0.5, z));
  }
  return bakeGeometry(parts);
}

export function caldera() {
  // Shared radial samples keep the incandescent cracks flush with the rock.
  const sides = 24,
    parts: Part[] = [];
  const contour = [
    [-3, 19],
    [7, 15],
    [16, 11],
    [21, 10.3],
    [30, 6.7],
    [29, 4.8],
    [25, 3.8],
    [25, 0],
  ];
  const rings = contour.map(([y, r], j) =>
    Array.from({ length: sides }, (_, i): Point => {
      const a = (i * tau) / sides + 0.07 * Math.sin(j * 3 + i);
      const radius = r * (1 + 0.09 * Math.sin(i * 7) + 0.09 * (i % 2));
      const notch = j === 4 || j === 5 ? 1.5 * Math.sin(i * 4) - (i % 7 === 0 ? 3 : 0) : 0;
      return [radius * Math.sin(a), y + notch, radius * 0.87 * Math.cos(a)];
    })
  );
  const vertices: number[] = [],
    colors: number[] = [];
  for (let j = 1; j < rings.length; j++)
    for (let i = 0; i < sides; i++) {
      const k = (i + 1) % sides;
      const a = rings[j - 1][i],
        b = rings[j - 1][k],
        c = rings[j][i],
        d = rings[j][k];
      const tint = new THREE.Color(
        [0, 0x80737a, 0xa29799, 0x665861, 0xc4a9a0, 0x5a4950, 0xff521a, 0xff9614][j]
      ).multiplyScalar(i % 2 ? 0.74 : 1);
      vertices.push(...a, ...b, ...c);
      if (j < 7) vertices.push(...c, ...b, ...d);
      for (let n = 0; n < (j === 7 ? 3 : 6); n++) colors.push(...tint.toArray());
      if (j <= 4 && i % 4 === 0) {
        parts.push(rod(a, c, 0.09 + j * 0.045, 0.15 + j * 0.05, 0xff4b16, 5, true));
        if (j === 3) parts.push(rod(c, b, 0.16, 0.04, 0xff5017, 4, true));
      }
    }
  const shell = new THREE.BufferGeometry();
  shell.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  shell.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return bakeGeometry([shell, ...parts]);
}

// A two-texel mask keeps the lava seams emissive without lighting the basalt
// faces or requiring another submission. Each stratum has separate vertices.
export function volcanicRock(geometry: Part, color: number) {
  const mask = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]), 2, 1);
  mask.colorSpace = THREE.SRGBColorSpace;
  mask.needsUpdate = true;
  const uv = geometry.getAttribute('uv'),
    tint = geometry.getAttribute('color');
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, tint.getX(i) > 4 * tint.getY(i) ? 0.75 : 0.25, 0.5);
  }
  const material = finish(color);
  material.emissiveMap = mask;
  material.emissive.setHex(0xff5014);
  material.emissiveIntensity = 1.7;
  return material;
}

export function basalt() {
  return bakeGeometry(
    [
      [0, 0, 1],
      [0.87, 0.28, 0.68],
      [-0.82, 0.41, 0.54],
    ].map(([x, z, h]) =>
      strata(
        [
          [-0.2, 0.58, 0],
          [2.7, 0.56, 0x897e89],
          [2.76, 0.54, 0xff5622],
          [4.8, 0.56, 0xbeb7cb],
          [5, 0.48, 0xded8d7],
          [5, 0, white],
        ],
        6,
        0
      )
        .scale(1, h, 1)
        .translate(x, -2.5, z)
    )
  );
}

export function charred() {
  return bakeGeometry([
    rod([0, -0.4, 0], [-0.32, 2, 0], 0.57, 0.31, 0x94777b),
    rod([-0.32, 1.86, 0], [0.22, 4.25, 0.1], 0.35, 0.14, white),
    rod([-0.29, 2, 0], [-1.3, 3.1, 0.1], 0.23, 0.1, 0xd3b7a3),
    rod([-1.3, 3, 0.1], [-1.19, 3.84, 0.3], 0.12, 0.03, white, 4),
    rod([0, 3, 0], [1.32, 3.72, 0], 0.2, 0.06, 0xac9999, 4),
  ]);
}

export function emberRoots() {
  return bakeGeometry(
    [0, 1, 2, 3].map(i => rod([-0.08, 0.71, 0], [1.28, 0, 0], 0.17, 0.04, white, 4).rotateY(i * 1.57))
  );
}

export function cactus(arms: boolean) {
  function rib(height: number, width: number) {
    const g = strata(
      [
        [0, 1, 0],
        [height - 0.25, 0.87, 0xd7eba8],
        [height, 0.48, 0xedffbe],
        [height + 0.04, 0, white],
      ],
      10,
      0
    );
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const a = Math.atan2(p.getX(i), p.getZ(i));
      const k = width * (0.91 + 0.09 * Math.cos(5 * a));
      p.setXYZ(i, p.getX(i) * k, p.getY(i), p.getZ(i) * k);
    }
    g.computeVertexNormals();
    return g;
  }
  if (!arms) return rib(5.3, 0.57).translate(0, -0.3, 0);
  return bakeGeometry(
    [-1, 1].flatMap(s => {
      const y = 2 + s * 0.48;
      return [
        rod([0, y, 0], [1.32 * s, y + 0.38, 0], 0.34, 0.39, 0xa8c982, 6, true),
        rib(1.8 - s * 0.21, 0.42).translate(1.24 * s, y + 0.16, 0),
      ];
    })
  );
}

export function dune() {
  return strata(
    [
      [-0.4, 1, 0],
      [0.45, 0.73, 0xdfbd93, 0.13],
      [0.91, 0.38, 0xffedca, 0.24],
      [1, 0, white, 0.5],
    ],
    9,
    0.18
  ).scale(1, 1.8, 0.86);
}

export function fan(flowers = false, palm = false) {
  const parts: Part[] = [];
  for (let i = 0; i < 7; i++) {
    const leaf = tint(new THREE.OctahedronGeometry(1), i % 2 ? 0xa4cd5d : 0x669849);
    leaf
      .scale(0.19, 0.09, 0.62)
      .rotateX(-0.38 - (i % 3) * 0.23)
      .translate(0, 0.28, 0.46);
    if (palm) leaf.scale(2, 1, 3).rotateX(0.44).translate(0, 5.45, 0);
    parts.push(leaf.rotateY((i * tau) / 7));
    if (flowers && i % 2)
      parts.push(
        tint(new THREE.OctahedronGeometry(0.25), [0xffd438, 0xff8881, white][(i - 1) / 2])
          .translate(0, 0.65, 0.48)
          .rotateY((i * tau) / 7)
      );
  }
  return bakeGeometry(parts);
}

export function stoneLantern() {
  const stone = 0xcac4b5;
  const parts = [
    drum(0.83, 0.68, 0, 0.34, stone),
    drum(0.36, 0.22, 0.3, 1.5, 0xaaa79e),
    drum(0.65, 0.82, 1.46, 1.66, stone),
    box(0.82, 0.64, 0.82, 0, 1.97, 0, 0xffcb73),
    drum(0.82, 1, 2.26, 2.38, 0x807e79),
    drum(1, 0.4, 2.38, 2.62, stone),
    drum(0.44, 0.16, 2.62, 2.79, 0xaaa8a1),
    drum(0.14, 0.09, 2.79, 3, stone),
  ];
  for (const x of [-0.47, 0.47]) for (const z of [-0.47, 0.47]) parts.push(box(0.14, 0.7, 0.14, x, 2, z, stone));
  return bakeGeometry(parts);
}

export function lighthouse() {
  const group = new THREE.Group(),
    navy = 0x314455,
    red = 0xe84b26;
  const tower = new THREE.LatheGeometry(
    [
      [2.6, 0],
      [2.6, 0.6],
      [2.28, 0.87],
      [2, 5],
      [1.85, 7.5],
      [1.5, 14.4],
      [2.4, 14.94],
    ].map(([x, y]) => new THREE.Vector2(x, y)),
    16
  );
  tint(tower, white);
  const parts: Part[] = [
    tower,
    drum(2.03, 1.88, 5, 7.5, red, 16),
    drum(2.62, 2.62, 14.9, 15.23, navy, 16),
    drum(1.78, 2, 17.38, 17.55, navy, 12),
    drum(2, 0.24, 17.55, 18.94, red, 12),
    drum(0.12, 0.06, 18.8, 20, navy),
    tint(new THREE.TorusGeometry(2.45, 0.069, 4, 16).rotateX(Math.PI / 2).translate(0, 16.14, 0), navy),
  ];
  for (let i = 0; i < 8; i++) {
    parts.push(
      box(0.11, 0.93, 0.11, 0, 15.66, 2.45, navy).rotateY((i * tau) / 8),
      box(0.14, 2.29, 0.14, 0, 16.3, 1.48, navy).rotateY((i * tau) / 8)
    );
    if (i % 2) parts.push(box(0.48, 1, 0.23, 0, 10, 1.71, navy).rotateY((i * tau) / 8));
  }
  const glass = finish(0xffebac, 0.12, 0.12);
  glass.emissive.setHex(0xffba43);
  glass.emissiveIntensity = 2.6;
  group.add(bake(parts, finish(white, 0.58, 0.09)), bake([drum(1.46, 1.46, 15.2, 17.4, white, 8)], glass));
  return group;
}

export function piling() {
  return bakeGeometry([
    drum(0.38, 0.32, -7, 1.16, 0x865838),
    drum(0.38, 0.38, 0.95, 1.18, 0xb9a783),
    drum(0.35, 0.35, 0.33, 0.52, 0x394654),
    tint(new THREE.TorusGeometry(0.54, 0.16, 5, 10).rotateY(Math.PI / 2).translate(0.48, -0.38, 0), 0x28323a),
  ]);
}

export function boat() {
  return bakeGeometry([
    drum(0.74, 1, -0.45, 1.3, 0x254b64).scale(2, 1, 5),
    drum(1, 1.03, 1.25, 1.56, 0xf06538).scale(2, 1, 5),
    box(2.6, 1.6, 3, 0, 2, -1, white),
    box(2.7, 0.62, 3.1, 0, 2.44, -1, 0x468693),
    box(3, 0.22, 3.4, 0, 2.9, -1, white),
    drum(0.11, 0.06, 1.5, 7, 0xb09769),
    box(1.4, 0.78, 0.08, 0.7, 6.47, 0, 0xff5b32),
  ]);
}

export function guide(depth = 1) {
  return bakeGeometry([
    drum(0.36, 0.24, -depth, 2.8, 0x243746),
    drum(0.3, 0.3, 1.5, 1.93, 0xff6929),
    drum(0.36, 0.36, 2.35, 2.87, white),
    drum(0.42, 0.22, 2.87, 3.14, 0xff9a38),
  ]);
}

export function arch(natural = false) {
  const parts: Part[] = [];
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++)
      parts.push(
        box(1.85 - i * 0.14, 1.1, 2, s * 4, i * 1.05 + 0.47, 0, i % 2 ? 0xb19c81 : 0xe0cba3).rotateY(s * i * 0.025)
      );
  }
  for (let i = 0; i < 13; i++) {
    const a = ((i + 0.5) * Math.PI) / 13;
    const stone = box(1.23, 1.57 + (i === 6 ? 0.5 : 0), 2.1, 0, 4, 0, i % 3 ? 0xdac8a4 : 0xb6a58e);
    stone.rotateZ(a - Math.PI / 2).translate(0, 3, 0);
    parts.push(stone);
  }
  if (natural)
    for (const s of [-1, 1])
      parts.push(
        mesa()
          .scale(3.4, 7, 3)
          .translate(5.7 * s, 3, 0)
      );
  return bakeGeometry(parts);
}

export function fence() {
  const parts: Part[] = [];
  for (const x of [-4, 0, 4]) parts.push(box(0.26, 2.1, 0.26, x, 0.55, 0, 0x77503b));
  for (const y of [0.5, 1.23]) parts.push(box(8.32, 0.23, 0.14, 0, y, 0.17, 0xc69763));
  return bakeGeometry(parts);
}

export function shelter(garden: boolean) {
  const posts = garden ? 0x952d29 : 0x9b6038;
  const parts = [box(10, 1.6, 8, 0, 0, 0, 0xd6bd9a), box(9, 0.4, 7, 0, 1, 0, 0xf2debe)];
  for (const x of [-3.7, 3.7])
    for (const z of [-2.8, 2.8]) {
      parts.push(box(0.66, 5, 0.66, x, 3.6, z, posts), box(1, 0.65, 1, x, 5.6, z, 0xeeac59));
    }
  if (garden) {
    for (const i of [0, 1]) {
      const y = 6 + i * 2.35;
      parts.push(
        drum(7.8 - i * 2, 8.5 - i * 2, y, y + 0.37, 0x283d42, 4).rotateY(Math.PI / 4),
        drum(8.5 - i * 2, 3 - i * 2, y + 0.37, y + 2.4, 0x54746b, 4).rotateY(Math.PI / 4)
      );
    }
    parts.push(drum(0.52, 0.05, 10.6, 12.4, 0xefaf48));
  } else {
    parts.push(
      box(10, 0.82, 8, 0, 6, 0, 0xc28f61),
      box(7, 1, 6, 0, 6.82, 0, 0xebbd82),
      box(5, 5, 0.6, 0, 3.5, -3, 0xd5a273),
      drum(0.14, 0.09, 7, 11, posts),
      box(3, 1.2, 0.12, 1.5, 10, 0, 0xb73f31)
    );
  }
  return bakeGeometry(parts);
}

// Raised lookout on the outside of the hairpin, with an open view through the rails.
export function overlook() {
  const wood = 0x905937;
  const parts = [box(10, 0.55, 7, 0, 8, 0, wood)];
  for (const x of [-4.5, 0, 4.5])
    for (const z of [-3, 3]) {
      parts.push(box(0.55, 14, 0.55, x, 2.5, z, wood));
      if (x) parts.push(rod([x, 3, z], [0, 7.8, z], 0.28, 0.28, 0xb48252, 4));
    }
  for (const y of [8.75, 9.5]) {
    for (const z of [-3, 3]) parts.push(box(9.6, 0.2, 0.22, 0, y, z, 0xdcac61));
    for (const x of [-4.5, 4.5]) parts.push(box(0.22, 0.2, 6, x, y, 0, 0xdcac61));
  }
  parts.push(drum(0.11, 0.08, 8, 13, wood), box(2.8, 1, 0.08, 1.4, 12.4, 0, 0xde5525));
  return bakeGeometry(parts);
}

// Three aligned batches share a unit footprint, centred on the main shaft.
// Scale the UV span with each setback so the upper storeys keep their pitch.
function tower(style: number, elevated: boolean) {
  const tiers: Part[] = [],
    trim: Part[] = [],
    lights: Part[] = [];
  function tier(x: number, w: number, d: number, base: number, height: number, pitch = 0) {
    const pane = box(w, height, d, x, base + height / 2, 0, white);
    const uv = pane.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w, uv.getY(i) * height * 2);
    const cornice = box(w + 0.018, 0.014, d + 0.018, x, base + height, 0, 0xc7dce7);
    const band = box(w + 0.012, 0.007, d + 0.012, x, base + height - 0.011, 0, white);
    if (pitch)
      for (const part of [pane, cornice, band]) {
        const p = part.getAttribute('position');
        for (let i = 0; i < p.count; i++) if (p.getY(i) > base + 0.01) p.setY(i, p.getY(i) + pitch * p.getX(i));
        part.computeVertexNormals();
      }
    tiers.push(pane);
    trim.push(cornice);
    lights.push(band);
  }
  trim.push(box(1.08, 0.15, 1.08, 0, -0.48, 0, 0x758a9c), box(1.12, 0.018, 1.12, 0, -0.41, 0, white));
  if (elevated) {
    // Even the shortest tower on the high deck extends below the cloud layer.
    trim.push(box(1.24, 6, 1.24, 0, -3.54, 0, 0x7e91aa));
    for (const x of [-0.53, 0.53]) trim.push(box(0.13, 6, 1.3, x, -3.54, 0, 0xaec2d8));
  }
  tier(0, 1, 1, -0.405, 0.12);
  if (style === 0) {
    tier(0, 0.84, 0.84, -0.285, 0.55);
    tier(0, 0.67, 0.67, 0.265, 0.135);
    tier(0, 0.46, 0.46, 0.4, 0.1);
    trim.push(drum(0.048, 0.009, 0.5, 0.69, white, 6));
    lights.push(drum(0.022, 0.018, 0.68, 0.705, white, 5));
  } else if (style === 1) {
    tier(0, 0.84, 0.76, -0.285, 0.68, 0.29);
    for (const side of [-1, 1]) {
      trim.push(box(0.05, 0.8, 0.04, 0.36, 0.115, side * 0.39, white));
      lights.push(box(0.025, 0.71, 0.025, 0.36, 0.14, side * 0.415, white));
    }
  } else {
    tier(-0.31, 0.31, 0.69, -0.285, 0.78);
    tier(0.31, 0.31, 0.69, -0.285, 0.64);
    tier(0, 0.31, 0.48, 0.17, 0.09);
    trim.push(box(0.34, 0.022, 0.51, 0, 0.17, 0, 0x879aba));
  }
  return [tiers, trim, lights].map(parts => {
    const geometry = mergeGeometries(parts)!;
    parts.forEach(part => part.dispose());
    return geometry;
  });
}

/** Interleave silhouettes along the route, sharing the three finishes across districts. */
export function cityBlocks(
  scene: THREE.Group,
  count: number,
  names: string[],
  finishes: THREE.Material[],
  elevated = false
) {
  // Keep the beacon silhouette dominant in the neon district, with the
  // two shorter profiles interspersed. Elevated districts use equal shares.
  const pattern = elevated ? [0, 1, 2] : [0, 1, 0, 2, 0];
  const capacities = [0, 0, 0];
  for (let i = 0; i < count; i++) capacities[pattern[i % pattern.length]]++;
  const batches = Array.from({ length: 3 }, (_, style) =>
    tower(style, elevated).map((geometry, layer) => {
      const mesh = new THREE.InstancedMesh(geometry, finishes[layer], capacities[style]);
      mesh.name = names[layer] + (style ? ':' + style : '');
      mesh.count = 0;
      scene.add(mesh);
      return mesh;
    })
  );
  return (i: number, matrix: THREE.Matrix4, color: number, glow?: number) => {
    const batch = batches[pattern[i % pattern.length]],
      slot = batch[0].count;
    for (const mesh of batch) mesh.setMatrixAt(mesh.count++, matrix);
    batch[0].setColorAt(slot, new THREE.Color(color));
    if (glow !== undefined) batch[2].setColorAt(slot, new THREE.Color(glow));
  };
}

export function cypress() {
  const parts = [trunk(6.4, 0.3)];
  for (let i = 0; i < 5; i++)
    parts.push(rod([1.52, -0.35, 0], [0.12, 2.4, 0], 0.48, 0.16, 0xc8b49c, 4, true).rotateY(i * tau / 5));
  return bakeGeometry(parts).translate(0, -3, 0);
}

export function mossCrown() {
  const parts = [crown('wind').scale(1.05, 1.35, 1.05)];
  for (let i = 0; i < 11; i++)
    parts.push(rod([1.45, -2.3 - (i % 4) * 0.57, 0], [1.55, 0, 0], 0.025, 0.26,
      i % 2 ? 0x86af72 : 0x537f57, 3, true).rotateY(i * tau / 11));
  return bakeGeometry(parts);
}

export function cattails() {
  const parts = [fan().scale(0.7, 2.4, 0.7)];
  for (const x of [-0.26, 0.31]) {
    const y = 2.2 + x;
    parts.push(rod([0, 0, 0], [x, y, 0], 0.06, 0.035, 0x7eaf78, 3, true),
      drum(0.12, 0.09, y, y + 0.5, 0xaa6844, 4).translate(x, 0, 0));
  }
  return bakeGeometry(parts).translate(0, -1.4, 0);
}

export function boathouse() {
  const parts = [box(9, 0.45, 7, 0, 2, 0, 0x965c39), box(7, 3.8, 5, 0, 4, 0, 0xb97848),
    box(7.06, 1.2, 3.4, 0, 4.42, 0, 0xffcb72), box(2.6, 3.4, 5.06, 0, 3.92, 0, 0x302734)];
  for (const s of [-1, 1]) {
    parts.push(box(5, 0.38, 8, 0, 0, 0, 0x386762).rotateZ(-s * 0.42).translate(s * 2.2, 6.66, 0),
      box(1.35, 1.3, 5.1, s * 2.38, 4.42, 0, 0xffd581));
    for (const z of [-3, 3]) {
      parts.push(drum(0.33, 0.23, -1, 5.9, 0x59382b).translate(s * 4, 0, z),
        rod([s * 4, 0, z], [s * 2.1, 2, z], 0.16, 0.16, 0x704938, 4));
    }
  }
  return bakeGeometry(parts);
}

// Square rings rotated onto their flats give a crisp chamfer without rounded-box tessellation.
export function ashlar() {
  return strata([[-0.5, 0, white], [-0.5, 0.65, white], [-0.46, 0.707, 0xada7a0], [0.43, 0.707, 0xe8dfca],
    [0.5, 0.65, white], [0.5, 0, 0xe6e2d2]], 4, 0).rotateY(Math.PI / 4);
}

export function templeTier() {
  const parts = [ashlar().scale(0.94, 1, 0.94), box(1, 0.13, 1, 0, 0.41, 0, 0x84915f)];
  for (let i = 0; i < 7; i++)
    parts.push(box(0.22, 0.16, 1.35 - i * 0.065, 0, -0.42 + i * 0.14, 0, i % 2 ? 0xe0c392 : 0xc5a77c));
  return bakeGeometry(parts);
}

export function column(broken = false) {
  const profile = broken
    ? [[0.5, -0.5], [0.46, -0.37], [0.35, -0.35], [0.31, 0.28], [0, 0.28]]
    : [[0.5, -0.5], [0.46, -0.37], [0.35, -0.35], [0.31, 0.32], [0.48, 0.38], [0.5, 0.5], [0, 0.5]];
  const shaft = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 16);
  const p = shaft.getAttribute('position');
  const colors: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getX(i), p.getZ(i));
    const neck = Math.abs(p.getY(i)) < 0.36;
    const flute = neck ? 0.92 + 0.08 * Math.cos(a * 8) : 1;
    const fracture = broken && p.getY(i) > 0 ? p.getX(i) * 0.42 + p.getZ(i) * Math.sin(a * 3) * 0.18 : 0;
    p.setXYZ(i, p.getX(i) * flute, p.getY(i) - fracture, p.getZ(i) * flute);
    const color = new THREE.Color(neck ? 0xeacda1 : broken ? 0x79904e : 0xa9a675);
    colors.push(color.r, color.g, color.b);
  }
  shaft.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  shaft.computeVertexNormals();
  return shaft;
}

export function relic() {
  return bakeGeometry([ashlar().scale(1.8, 3, 1.55), box(2, 0.35, 1.8, 0, 1, 0, 0xe8ad51),
    box(0.4, 1, 1.94, 0, 0, 0, 0xffd668), box(1, 0.18, 1.64, 0, -0.86, 0, 0x422e25),
    ...[-1, 1].map(s => box(0.4, 0.28, 1.63, s * 0.48, 0.3, 0, 0x293930))]);
}

export function vine() {
  const parts = [rod([0.22, -2.5, 0], [0, 0, 0], 0.035, 0.1, 0x49632a, 4)];
  for (let i = 0; i < 5; i++)
    parts.push(tint(new THREE.OctahedronGeometry(1).scale(0.21, 0.42, 0.1).rotateZ(i % 2 ? -0.65 : 0.65)
      .translate(i % 2 ? -0.12 : 0.31, -0.45 * i, 0), i % 2 ? 0x659744 : 0x98b548));
  return bakeGeometry(parts);
}

export function crystals(height: number) {
  const parts: Part[] = [];
  for (const s of [-1, 0, 1]) {
    const h = s === 0 ? height : height * (0.56 + s * 0.09);
    parts.push(strata([[0, 0.78, white], [h * 0.4, 0.69, 0x394464], [h * 0.44, 0.7, white],
      [h * 0.8, 0.61, 0x91a3ca], [h, 0, white, 0.16]], 5, 0.08)
      .rotateZ(-s * 0.33).translate(s * 0.61, -height / 2, s * 0.43));
  }
  return bakeGeometry(parts);
}

export function aqueductBay() {
  const parts = [box(4.4, 0.5, 12, 0, 10.8, 0, white), box(3.6, 0.95, 12, 0, 10.12, 0, 0xeadabe)];
  for (const s of [-1, 1]) {
    // Each bay owns half a buttress, meeting the next at z = +/-6.
    parts.push(
      ashlar()
        .scale(3.5, 5.2, 1.05)
        .translate(0, 1.32, s * 5.475),
      box(4.1, 0.42, 1.25, 0, 3.86, s * 5.375, 0xeaceab),
      box(4.5, 1.4, 1.4, 0, 0, s * 5.3, 0xcdbda6),
      box(3.1, 5.7, 1.15, 0, 6.85, s * 5.425, 0xcdbda6),
      box(0.6, 0.8, 12, s * 1.9, 11.2, 0, white),
      box(0.8, 0.16, 12, s * 1.9, 11.61, 0, 0xffedd4)
    );
  }
  // Taper each wedge towards the intrados, leaving a narrow mortar joint.
  for (let i = 0; i < 11; i++) {
    const stone = ashlar().scale(i === 5 ? 4.1 : 3.72, i === 5 ? 1.55 : 1.2, 1);
    const p = stone.getAttribute('position');
    for (let j = 0; j < p.count; j++) p.setZ(j, p.getZ(j) * (6 + p.getY(j)) * 0.283);
    stone.computeVertexNormals();
    parts.push(
      stone
        .translate(0, 6, 0)
        .rotateX(((i - 5) * Math.PI) / 11)
        .translate(0, 4, 0)
    );
  }
  return bakeGeometry(parts);
}

export function floodMast(height: number) {
  const parts = [drum(0.88, 0.36, -height / 2, height / 2, 0x89939e, 6),
    drum(1.4, 1.1, -height / 2, 2 - height / 2, 0xa9b6c5),
    box(0.7, 3.2, 10, 0, height / 2, 0, 0x344053)];
  for (const s of [-1, 1])
    parts.push(rod([0, height / 2 - 5, 0], [0, height / 2, s * 4], 0.25, 0.19, 0xbac8cd, 4));
  return bakeGeometry(parts);
}

export function floodArray() {
  const parts: Part[] = [];
  for (let i = -2; i <= 2; i++) for (const row of [-0.72, 0.72])
    parts.push(box(0.58, 1.12, 1.56, -0.52, row, i * 1.89, white));
  return bakeGeometry(parts);
}

export function canopy(width: number, length: number) {
  const parts = [box(width, 0.48, length, 0, 0, 0, white)];
  for (const z of [-0.42, 0.42]) {
    parts.push(box(width, 0.25, 0.32, 0, -1.75, z * length, 0x576975));
    for (let i = 0; i < 8; i++) {
      const x = width * (i / 8 - 0.5);
      parts.push(rod([x, i % 2 ? -1.75 : 0, z * length],
        [x + width / 8, i % 2 ? 0 : -1.75, z * length], 0.16, 0.16, 0x79919d, 4, true));
    }
  }
  return bakeGeometry(parts);
}

export function bleachers() {
  const parts = [box(6, 0.44, 50, 0, -0.78, 0, 0x858b97)];
  for (let j = 0; j < 3; j++) {
    const x = j * 2 - 2;
    parts.push(box(2, 0.6 + j * 0.65, 50, x, -0.36 + j * 0.325, 0, white));
    for (const z of [-22, 0, 22]) parts.push(box(2, 0.12, 1.8, x, j * 0.65, z, 0x778495));
  }
  return bakeGeometry(parts);
}

/** Sweep the seating cross-section around the actual bowl, including its two tight caps. */
export function seatingBowl(path: { x: number; z: number; nx: number; nz: number }[], accent: number) {
  const profile: Point[] = [[51, -1.5, 0], [51, 12, 0x493555]];
  for (let i = 0; i < 8; i++) {
    const x = 51 + i * 2.25;
    profile.push([x, 13 + i, i % 3 === 1 ? accent : 0x9d608d], [x + 2.25, 13 + i, 0x57314c]);
  }
  profile.push([69, -1.5, 0x483c56]);
  const positions: number[] = [], colors: number[] = [];
  for (let i = 0; i < path.length; i++) {
    const a = path[i], b = path[(i + 1) % path.length];
    for (let j = 1; j < profile.length; j++) {
      const lo = profile[j - 1], hi = profile[j];
      const color = new THREE.Color(i % 8 === 0 ? 0xd4c2a9 : hi[2]);
      function vertex(p: typeof a, [x, y]: Point) {
        positions.push(p.x + x * p.nx, y, p.z + x * p.nz);
        colors.push(color.r, color.g, color.b);
      }
      vertex(a, lo); vertex(b, lo); vertex(a, hi);
      vertex(a, hi); vertex(b, lo); vertex(b, hi);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

export function foundation() {
  return bakeGeometry([ashlar().scale(12, 1.6, 12).translate(0, -0.7, 0),
    ashlar().scale(9, 1, 9).translate(0, 0.5, 0), box(7, 0.5, 7, 0, 1.25, 0, 0x398884)]);
}

export function switchback() {
  const jade = 0x168f91, ivory = 0xe5f3ef;
  // Bound each pier and span separately so the camera can pass between levels.
  const sections: Part[] = [];
  const roof = [box(184, 3, 84, 0, 80, 80, ivory)];
  for (const x of [-90, 90]) for (const z of [40, 120]) {
    const parts = [box(4, 80, 4, x, 39, z, jade), foundation().translate(x, 0, z)];
    for (const y of [17, 35, 53, 79]) {
      parts.push(box(7, 4, 7, x, y, z, ivory));
      // Knee braces stay on the longitudinal frames, away from the return road at x=0.
      parts.push(rod([x, y - 13, z], [x * 0.67, y, z], 1.1, 1.1, jade, 4));
    }
    sections.push(bakeGeometry(parts));
  }
  for (const y of [17, 35, 53]) {
    for (const z of [40, 120]) sections.push(box(184, 3, 4, 0, y, z, ivory));
    // Lift the eastern span above the climb and chase camera.
    for (const x of [-90, 90]) sections.push(box(6, 2, 84, x, x > 0 && y === 35 ? 41 : y, 80, jade));
  }
  for (const z of [40, 120]) for (let i = 0; i < 12; i++) {
    const x = -90 + 15 * i;
    roof.push(rod([x, i % 2 ? 79 : 53, z], [x + 15, i % 2 ? 53 : 79, z], 0.85, 0.85, jade, 4));
  }
  roof.push(drum(19, 15, 81, 85, jade, 12).translate(0, 0, 80),
    drum(12, 9, 85, 88, ivory, 12).translate(0, 0, 80));
  sections.push(bakeGeometry(roof));
  return sections;
}

export function beacon() {
  return bakeGeometry([drum(6, 4, 88, 97, white), drum(4, 0.25, 97, 110, white),
    tint(new THREE.TorusGeometry(10, 0.65, 5, 20).rotateX(Math.PI / 2).translate(0, 94, 0), white)])
    .translate(0, 0, 80);
}

export function crater() {
  return strata([[-0.5, 4.5, white], [0.42, 3.5, 0xa2a1ae], [0.64, 3, 0xeae8db],
    [0.18, 2.3, 0x696678], [0.06, 1.7, 0x383443], [0.06, 0, 0x252334]], 15, 0.35, 0.055);
}

export function marker() {
  return bakeGeometry([drum(0.67, 0.42, -1.1, -0.52, 0x515561), drum(0.39, 0.34, -0.52, 0.35, white),
    drum(0.28, 0.28, 0.35, 0.78, 0x59e5ff), drum(0.42, 0.35, 0.78, 0.91, 0x697583)]);
}

export function habitatRib(radius: number) {
  const parts = [tint(new THREE.TorusGeometry(radius, 0.35, 6, 24, Math.PI), white)];
  for (let i = 0; i <= 8; i++)
    parts.push(box(0.94, 1.35, 1.08, radius, 0, 0, i % 2 ? 0x495867 : 0xe9ab42).rotateZ(i * Math.PI / 8));
  return bakeGeometry(parts);
}

export function pitWall() {
  const parts = [box(1, 2, 24, 0, 0.6, 0, 0xbdbbb7), box(1.1, 0.28, 24, 0, 1.7, 0, 0xdb362a)];
  for (let i = -2; i <= 2; i++) {
    const z = i * 4.8;
    parts.push(box(0.3, 3, 0.32, 0, 3, z, 0x465360), box(1, 1.6, 3, 0, 4, z, 0x1a3447),
      box(1.04, 0.28, 2.6, 0, 4.3, z, i % 2 ? 0xe44225 : 0xffd43c));
  }
  return bakeGeometry(parts);
}

export function seatingRib() {
  const parts = [box(0.72, 14.5, 1.3, -9, 5.75, 0, 0x878399)];
  for (let i = 0; i < 8; i++)
    parts.push(box(2.25, 1.2, 1.3, -7.875 + i * 2.25, 12.6 + i, 0, 0xd2bdad));
  return bakeGeometry(parts);
}

// Local -X faces the circuit. The buried plinth absorbs the slope of the bank.
export function grandstand(accent: number, stripe: number, depth: number) {
  const steel = 0x394958,
    parts = [
      box(6, depth + 0.65, 19, 0, (0.65 - depth) / 2, 0, steel),
      box(7, 0.25, 20, 0, 6.5, 0, 0xf0ede0).rotateZ(-0.09).translate(-0.58, 0, 0),
      box(0.2, 0.52, 20, -3.45, 6.7, 0, accent),
    ];
  // Compress the crowd palette toward a shared midtone before baking vertex colors.
  const midtone = new THREE.Color(0x858991);
  const jerseys = [stripe, 0xffbb41, 0x407abc, accent, 0xff624d, 0xfff4e2];
  for (let row = 0; row < 5; row++) {
    const x = -2.4 + row * 1.15,
      y = 1 + row * 0.61;
    const shaded = (hex: number) => new THREE.Color(hex).lerp(midtone, 0.30).multiplyScalar(1 - row * 0.05).getHex();
    const shirts = jerseys.map(shaded);
    const faces = [shaded(0xe7ad78), shaded(0x835338)];
    parts.push(
      box(1.2, y, 19, x, y / 2, 0, 0x8595a3),
      box(0.11, 0.16, 19, x - 0.6, y, 0, shaded(row % 2 ? stripe : accent))
    );
    for (let seat = 0; seat < 21; seat++) {
      if (seat % 7 === 3 || (seat * 7 + row * 5) % 13 === 0) continue;
      const h = 0.48 + ((seat * 3 + row) % 5) * 0.06,
        z = (seat - 10) * 0.87;
      parts.push(
        box(0.46, h, 0.59, x, y + h / 2, z, shirts[(seat * 5 + row * row) % shirts.length]),
        box(0.33, 0.32, 0.34, x - 0.05, y + h + 0.15, z, (seat + row) % 3 ? faces[0] : faces[1])
      );
    }
  }
  for (const z of [-9.3, -3, 3, 9.3]) {
    parts.push(
      box(0.22, 6, 0.22, 2.85, 3, z, steel),
      rod([2.85, 4.45, z], [-2.95, 6.6, z], 0.13, 0.08, steel, 4),
      box(6.8, 0.18, 0.18, 0, 0, 0, steel).rotateZ(-0.09).translate(0, 6.27, z)
    );
  }
  return bakeGeometry(parts);
}

export function pitControl(accent: number, stripe: number, depth: number) {
  const glass = 0x284956,
    trim = 0xe5e8e5;
  const parts = [
    box(5, depth + 3.6, 14, 0, (3.6 - depth) / 2, 0, trim),
    box(6, 0.38, 14.6, 0, 3.7, 0, accent),
    box(4.2, 3, 7, 0, 5.2, 2, trim),
    box(5, 2.1, 8, -0.25, 6, 2, glass),
    box(5.6, 0.28, 8.6, -0.25, 7.15, 2, trim),
    box(5.3, 0.28, 8.3, -0.25, 4.9, 2, stripe),
    drum(0.09, 0.045, 7.2, 10.3, glass).translate(1, 0, 4),
    drum(0.17, 0.17, 10.2, 10.55, 0xff4928).translate(1, 0, 4),
  ];
  for (let i = -1; i <= 1; i++) {
    parts.push(box(0.15, 3, 4, -2.55, 1.5, i * 4.5, glass), box(0.22, 0.25, 4, -2.6, 3.1, i * 4.5, stripe));
    for (let j = 1; j < 6; j++) parts.push(box(0.09, 0.07, 4, -2.65, j * 0.5, i * 4.5, 0x72929e));
  }
  for (let i = -2; i <= 6; i += 2) parts.push(box(0.16, 2.2, 0.12, -2.76, 6, i, trim));
  return bakeGeometry(parts);
}

// Three folded, tapered panels reads from either side of the grid.
export function pennant(accent: number, stripe: number) {
  const parts = [drum(0.087, 0.05, -0.65, 5.8, 0xbccad3, 6), drum(0.18, 0.13, -0.4, 0.54, accent, 6)];
  for (let i = 0; i < 3; i++) {
    const panel = box(0.68, 1, 0.045, 0, 0, 0, i === 1 ? stripe : accent);
    const p = panel.getAttribute('position');
    for (let j = 0; j < p.count; j++) {
      const t = i + 0.5 + p.getX(j) / 0.68;
      p.setXYZ(j, t * 0.68, 5.09 + p.getY(j) * (1.24 - 0.39 * t) - t * 0.075, p.getZ(j) + 0.19 * Math.sin(t * 2));
    }
    panel.computeVertexNormals();
    parts.push(panel);
  }
  return bakeGeometry(parts);
}

export function oliveGrove() {
  const parts: Part[] = [];
  for (const [x, z, h] of [
    [0, 0, 8],
    [-1.8, 1, 5.7],
    [1.65, 1.6, 6.5],
  ]) {
    parts.push(
      drum(0.19, 0.14, -0.55, 2, 0x765035, 5).translate(x, 0, z),
      strata(
        [
          [1, 0, 0],
          [1.8, 0.92, 0x324a2b],
          [h * 0.63, 0.73, 0x476139],
          [h, 0, 0x728243],
        ],
        7
      ).translate(x, 0, z)
    );
  }
  for (let i = 0; i < 5; i++)
    parts.push(
      tint(new THREE.IcosahedronGeometry(1), i % 2 ? 0xae9782 : 0xd0bf9f)
        .scale(1.4, 0.56 + (i % 3) * 0.33, 1.3)
        .rotateY(i)
        .translate(2.7 * Math.sin(i * 2), 0.23, 2.4 * Math.cos(i * 2))
    );
  // Short courses of weathered limestone beside the trees.
  for (let i = 0; i < 4; i++)
    parts.push(box(1.53, 1.3 - i * 0.14, 0.8, i * 1.56 - 2.34, 0.1, -2, i % 2 ? 0xc4a471 : 0xb99662));
  return bakeGeometry(parts);
}

/** Fold a ribbon along the road, fading each ray into the sky at both ends. */
export function auroraCurtain() {
  const ribbon = new THREE.PlaneGeometry(36, 54, 24, 3);
  const position = ribbon.getAttribute('position');
  const colors: number[] = [];
  for (let i = 0; i < position.count; i++) {
    const z = position.getX(i), v = position.getY(i) / 54 + 0.5;
    const fold = Math.sin(z * 0.28);
    position.setXYZ(i, 4 * fold + v * 3, 28 + 6 * fold + v * (54 + 9 * Math.sin(z * 0.27)), z);
    const alpha = Math.sin(Math.PI * v) * Math.cos(z * Math.PI / 36) ** 2;
    colors.push(1, 1, 1, alpha * (0.6 + 0.3 * Math.sin(z * 1.1)));
  }
  ribbon.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  return ribbon;
}

export function gear() {
  const steel = 0x94a4b5;
  const parts = [
    tint(new THREE.TorusGeometry(3.5, 0.65, 6, 12), steel),
    rod([0, 0, -1], [0, 0, 1], 1.3, 1.3, 0xff992e, 12),
  ];
  for (let i = 0; i < 12; i++) {
    const angle = tau * i / 12;
    parts.push(box(1, 1.4, 1, 0, 4.3, 0, steel).rotateZ(angle));
    if (i % 2 === 0) parts.push(box(0.65, 3, 0.7, 0, 2, 0, 0x505d70).rotateZ(angle));
  }
  return bakeGeometry(parts).translate(0, 4.6, 0);
}

export function furnace() {
  return bakeGeometry([
    drum(7, 6, -2, 7, 0x443b48), drum(6, 6, 7, 9, 0xff7024),
    drum(6.4, 4, 9, 15, 0x845447), drum(4, 4, 15, 16, 0xffbd42),
    drum(4, 2, 16, 21, 0x534758), drum(2, 2, 21, 30, 0x37354a),
    drum(2.4, 2.4, 29, 30, 0xff7733),
    ...[-1, 1].map(side => drum(1, 1, -1, 17, 0xad8172).translate(side * 6, 0, 0)),
  ]);
}

export function reef() {
  const parts = [drum(3.6, 2.4, -1, 1.3, 0x438d92)];
  for (let i = -1; i <= 1; i++) {
    const color = i === 0 ? 0xff586c : 0xff954f;
    const fork: Point = [2 * i, 4 - Math.abs(i), i];
    parts.push(rod([i, 1, 0], fork, 0.68, 0.45, color));
    for (const side of [-1, 1]) {
      const tip: Point = [fork[0] + side, fork[1] + 1.5, i + side * 0.45];
      parts.push(rod(fork, tip, 0.46, 0.3, color),
        rod(tip, [tip[0], tip[1] + 1, tip[2]], 0.31, 0.18, 0xffcd94));
    }
  }
  return bakeGeometry(parts);
}

export function reefArch() {
  return bakeGeometry([arch(true), reef().scale(0.65, 0.65, 0.65).translate(0, 7.5, 0)]);
}
