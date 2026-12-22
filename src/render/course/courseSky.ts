import * as THREE from 'three';
import type { CourseTheme } from './CourseTheme';

export function skyPreset(theme: CourseTheme) {
  if (theme.sky) return theme.sky.preset;
  const { r, g, b } = new THREE.Color(theme.colors.skyTop);
  const luminance = 0.213 * r + 0.715 * g + 0.072 * b;
  return luminance === 0 ? 'space' : luminance < 0.0012 ? 'cave'
    : luminance < 0.035 ? 'night' : luminance < 0.09 ? 'dusk' : 'day';
}

export function courseSky(theme: CourseTheme, bake = false) {
  const preset = skyPreset(theme);
  const dark = preset !== 'day' && preset !== 'dusk';
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: !bake,
    defines: bake ? { BAKE_SKY: 1 } : preset === 'cave' ? { MINERAL_HAZE: 1 } : dark ? { STAR_FIELD: 1 }
      : theme.sky ? { SCULPTED_SKY: 1 } : {},
    uniforms: {
      top: { value: new THREE.Color(theme.colors.skyTop) },
      bottom: { value: new THREE.Color(theme.colors.skyBottom) },
      haze: { value: new THREE.Color(theme.fog.color) },
      ground: { value: new THREE.Color(theme.colors.ground) },
      keyDir: { value: new THREE.Vector3(...theme.lighting.sun.offset).normalize() },
      keyTint: { value: new THREE.Color(theme.lighting.sun.color).multiplyScalar(dark ? 0.38 : 1) },
      time: { value: 0 },
    },
    vertexShader: `
      varying vec3 ray;
      void main() {
        ray = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      ${preset === 'day' ? '#define DAY_CLOUDS' : ''}
      varying vec3 ray;
      uniform vec3 top, bottom, haze, ground, keyDir, keyTint;
      uniform float time;
      float hash21(vec2 p) {
        vec3 q = fract(p.xyx * vec3(.1031, .103, .0973));
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      float cloud(vec2 p) {
        vec2 i = floor(p), f = smoothstep(vec2(0.), vec2(1.), fract(p));
        return mix(mix(hash21(i), hash21(i+vec2(1,0)), f.x),
                   mix(hash21(i+vec2(0,1)), hash21(i+1.), f.x), f.y);
      }
      void main() {
        vec3 d = normalize(ray);
        float sun = max(0., dot(keyDir, d));
        vec3 col = mix(bottom, top, smoothstep(-.06, .76, d.y));
        #ifdef SCULPTED_SKY
          col = mix(bottom,top,smoothstep(-.055,.39,d.y));
          col = max(vec3(0.),mix(vec3(dot(col,vec3(.213,.715,.072))),col,1.32));
        #endif
        #ifdef BAKE_SKY
          col = mix(ground * .45, col, smoothstep(-.32, .12, d.y));
          col += keyTint * (4. * pow(sun, 32.) + 12. * pow(sun, 180.));
        #else
          vec2 p = d.xz / (.38 + max(d.y, 0.));
          #ifdef MINERAL_HAZE
            col += mix(vec3(.004,.043,.058),vec3(.05,.006,.04),cloud(p*2.)) * cloud(p*7.);
          #elif defined(STAR_FIELD)
            vec2 cell = p * 150.;
            float seed = hash21(floor(cell));
            float star = smoothstep(.989, .993, seed) * (.32 + .68 * fract(seed * 531.));
            col += vec3(.65,.8,1.) * star * (1. - smoothstep(.02,.28,length(fract(cell)-.5)));
            col += vec3(.028,.014,.052) * pow(cloud(p*3.) * cloud(p*6.), 2.);
          #else
            vec2 low = p * 3. + time * vec2(.014,.003);
            vec2 high = p * 6. - time * vec2(.006,.002);
            #ifdef DAY_CLOUDS
              float veil = smoothstep(.56,.82,cloud(high*.72)*.8+cloud(high*2.)*.2);
              float density = cloud(low*.82)*.71 + cloud(low*2.4)*.21 + cloud(low*6.)*.08;
              float base = smoothstep(.075,.115,d.y);
              float bank = base * smoothstep(.46,.66,density - .22*smoothstep(.18,.48,d.y));
              col = mix(col, bottom * 1.25, veil * .24);
            #else
              float veil = smoothstep(.52,.88,cloud(high)*.7+cloud(high*3.)*.3);
              float bank = smoothstep(.43,.77,cloud(low)*.62+cloud(low*2.4)*.26+cloud(low*6.)*.12);
              col = mix(col, bottom * 1.25, veil * .32);
            #endif
            #ifdef SCULPTED_SKY
              vec3 rim = mix(bottom*.83,keyTint*1.65,smoothstep(.23,.83,bank));
              col = mix(col, rim, bank*.82);
            #else
              col = mix(col, mix(bottom,vec3(1.4),bank), bank * .75);
            #endif
          #endif
          #ifndef MINERAL_HAZE
            col += keyTint * (.14 * pow(sun, 12.) + .49 * pow(sun, 110.) + 3. * smoothstep(.9993,.9996,sun));
            col = min(col, vec3(1.14));
          #endif
          #ifdef SCULPTED_SKY
            col = mix(haze, col, smoothstep(-.025,.085,d.y));
          #else
            col = mix(haze, col, smoothstep(-.035,.17,d.y));
          #endif
        #endif
        gl_FragColor = vec4(col,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(bake ? 10 : 600, 16, 12), material);
  sky.name = 'course:sky';
  sky.renderOrder = -100;
  return sky;
}
