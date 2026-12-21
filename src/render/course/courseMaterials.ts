import * as THREE from 'three';
import { courseTextures, type Finish } from './courseTextures';

// Roughness, metalness, relief, emission. Paint covers most of the underlying steel.
const recipes: Record<Finish, [number, number, number, number]> = {
  facade: [0.35, 0.46, 0.34, 0.8],
  wood: [0.69, 0, 0.37, 0], water: [0.26, 0, 0.61, 0], sand: [0.97, 0, 0.54, 0],
  asphalt: [0.89, 0, 0.32, 0], shoulder: [0.98, 0, 0.48, 0], ground: [1, 0, 0.47, 0],
  dirt: [1, 0, 0.64, 0], rock: [0.94, 0, 0.54, 0], ice: [0.32, 0, 0.14, 0], boost: [0.4, 0.1, 0.3, 1.4],
  jump: [0.66, 0, 0.3, 0.45], concrete: [0.95, 0, 0.4, 0], metal: [0.39, 0.74, 0.13, 0],
  paint: [0.64, 0.05, 0.18, 0], pit: [0.8, 0, 0.6, 0], lava: [0.74, 0, 0.65, 2.6],
  hazard: [0.48, 0.18, 0.32, 0.8], spin: [0.32, 0.54, 0.5, 1.1],
};

/** Three's Material.copy omits shader hooks, including the shared animation clock. */
export function cloneCourseMaterial(source: THREE.MeshStandardMaterial) {
  const clone = source.clone();
  clone.onBeforeCompile = source.onBeforeCompile;
  clone.customProgramCacheKey = source.customProgramCacheKey;
  return clone;
}

export class CourseMaterials {
  readonly timeUniform = { value: 0 };
  private readonly tiles = new Map<Finish, ReturnType<typeof courseTextures>>();
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>();

  get(finish: Finish, color: number, side: THREE.Side = THREE.FrontSide, vertexColors = false) {
    const key = [finish, color, side, vertexColors].join('/');
    const cached = this.materials.get(key);
    if (cached) return cached;
    const maps = this.tiles.get(finish) ?? courseTextures(finish);
    this.tiles.set(finish, maps);
    const [roughness, metalness, relief, glow] = recipes[finish];
    const material = new THREE.MeshStandardMaterial({
      ...maps, side, color, vertexColors, roughness, metalness, normalScale: new THREE.Vector2(relief, relief),
      envMapIntensity: metalness > 0.5 || finish === 'ice' ? 1.15 : 0.65,
      emissive: glow ? color : 0, emissiveMap: glow ? maps.map : null, emissiveIntensity: glow,
    });
    // A rotated, longer wavelength across both bank and field breaks up the
    // repeating nine-metre tile without another sampler or texture allocation.
    if (finish === 'ground') material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        #include <map_fragment>
        vec2 fieldUV = mat2(0.129,0.081,-0.081,0.129) * vMapUv;
        diffuseColor.rgb *= 0.68 + 0.42 * texture2D(map, fieldUV).rgb;
      `);
    };
    if (finish === 'shoulder') material.onBeforeCompile = shader => {
      shader.vertexShader = 'attribute float verge; varying float vVerge;\n' + shader.vertexShader
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvVerge = verge;');
      shader.fragmentShader = 'varying float vVerge;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
        #include <map_fragment>
        float apron = 1.0 - smoothstep(1.02, 1.12, vVerge);
        float seam = 1.0 - smoothstep(0.015, 0.055, abs(vVerge - 1.01));
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.55 + vec3(0.08), apron);
        diffuseColor.rgb *= 1.0 - 0.4 * seam;
      `);
    };
    if (finish === 'water' || finish === 'lava' || finish === 'boost') {
      material.customProgramCacheKey = () => 'flow:' + finish;
      material.onBeforeCompile = shader => {
        shader.uniforms.courseTime = this.timeUniform;
        const clock = 'uniform float courseTime;\n';
        let fragment = clock + shader.fragmentShader;
        if (finish === 'water') {
          // Blend the two tangent-space samples before Three applies normalScale and TBN.
          const ripples = THREE.ShaderChunk.normal_fragment_maps.replaceAll(
            'texture2D( normalMap, vNormalMapUv )',
            `mix(texture2D(normalMap, vNormalMapUv + vec2(.039,.017)*courseTime),
                 texture2D(normalMap, vNormalMapUv*1.63 + vec2(-.022,.031)*courseTime), .46)`);
          fragment = fragment.replace('#include <normal_fragment_maps>', ripples);
        } else if (finish === 'boost') {
          shader.vertexShader = clock + shader.vertexShader.replace('#include <uv_vertex>', `
            #include <uv_vertex>
            vMapUv.y -= courseTime * 1.18;
            vNormalMapUv = vEmissiveMapUv = vMapUv;
          `);
          fragment = fragment.replace('#include <emissivemap_fragment>', `
            #include <emissivemap_fragment>
            totalEmissiveRadiance *= 1. + .23 * sin(courseTime * 8. - vMapUv.y * 3.14);
          `);
        } else {
          fragment = fragment.replace('#include <map_fragment>', `
            vec2 flow = vMapUv + vec2(.026,-.043) * courseTime;
            vec2 eddy = vMapUv * 1.37 + vec2(-.044,.021) * courseTime;
            flow += .048 * sin(eddy.yx * 6.283);
            float magma = texture2D(map, flow).r + .48 * texture2D(map, eddy).r;
            diffuseColor.rgb *= magma;
          `).replace('#include <emissivemap_fragment>', `
            totalEmissiveRadiance *= magma * (1.1 + .24 * sin(courseTime * 2.7 + flow.x * 6.283));
          `);
        }
        shader.fragmentShader = fragment;
      };
    }
    this.materials.set(key, material);
    return material;
  }
}
