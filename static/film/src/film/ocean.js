import * as THREE from 'three';
import { STYLE, STYLE_GLSL } from './style';

// The drowned cathedral's sea (owner's reference: an anime ocean). Real displaced waves (Gerstner),
// hard-edged toon foam on the crests, a teal gradient. It starts at a ragged coastline just past the
// kneeling giant and runs to the horizon. Restyled per look like everything else.

export const SHORE_X = 104; // mean coastline (x); the 105-unit giant's nose stops at x ~ 102
export const shoreX = (z) => SHORE_X + 10 * Math.sin(z * 0.02) + 6 * Math.sin(z * 0.05 + 1.0);

// Wave set: direction (x, z), wavelength, amplitude, steepness. Long swells plus shorter chop.
const WAVES = [
  [0.80, 0.60, 70, 1.6, 0.55],
  [0.30, 0.95, 38, 0.9, 0.6],
  [0.95, -0.30, 22, 0.55, 0.7],
  [-0.40, 0.90, 13, 0.3, 0.75],
];
const G = 9.8;

// CPU height of the sea at (x, z), for floating the candles on it.
export function seaHeight(x, z, t) {
  const c = 0.08 + 0.92 * Math.min(1, Math.max(0, (x - shoreX(z) - 4) / 66));
  let y = 0;
  for (const [dx, dz, L, A] of WAVES) {
    const len = Math.hypot(dx, dz), k = (2 * Math.PI) / L, w = Math.sqrt(G * k);
    y += A * c * Math.sin(k * ((dx / len) * x + (dz / len) * z) - w * t);
  }
  return y;
}

const glslWaves = WAVES.map(([dx, dz, L, A, Q]) => {
  const len = Math.hypot(dx, dz);
  return `wave(vec2(${(dx / len).toFixed(4)}, ${(dz / len).toFixed(4)}), ${L.toFixed(1)}, ${A.toFixed(2)}, ${Q.toFixed(2)}, p0, P, T, B, crest);`;
}).join('\n        ');

export function buildOcean({ size = 2400, segments = 200 } = {}) {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2);
  geo.translate(SHORE_X - 40 + size / 2, 0, -6); // the sea's near edge sits a little inland; the shore mask cuts it
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE },
    transparent: true,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vW; varying vec3 vN; varying float vCrest; varying float vDist;
      float sfCalm = 1.0;
      void wave(vec2 d, float L, float A0, float Q, vec2 p0, inout vec3 P, inout vec3 T, inout vec3 B, inout float crest){
        float A = A0 * sfCalm;
        float k = 6.2831853 / L, w = sqrt(9.8 * k), f = k * dot(d, p0) - w * uTime;
        float qa = Q * A;
        P += vec3(d.x * qa * cos(f), A * sin(f), d.y * qa * cos(f));
        T += vec3(-d.x * d.x * Q * k * A * sin(f), d.x * k * A * cos(f), -d.x * d.y * Q * k * A * sin(f));
        B += vec3(-d.x * d.y * Q * k * A * sin(f), d.y * k * A * cos(f), -d.y * d.y * Q * k * A * sin(f));
        crest += A * sin(f);
      }
      float shoreXv(float z){ return ${SHORE_X.toFixed(1)} + 10.0 * sin(z * 0.02) + 6.0 * sin(z * 0.05 + 1.0); }
      void main(){
        vec2 p0 = position.xz;
        sfCalm = 0.08 + 0.92 * smoothstep(shoreXv(p0.y) + 4.0, shoreXv(p0.y) + 70.0, p0.x); // swells build only offshore
        vec3 P = vec3(p0.x, 0.0, p0.y), T = vec3(1.0, 0.0, 0.0), B = vec3(0.0, 0.0, 1.0); float crest = 0.0;
        ${glslWaves}
        vN = normalize(cross(B, T));
        vCrest = crest / 3.35;                          // -1..1 across the summed amplitudes
        vW = P;
        vec4 mv = viewMatrix * vec4(P, 1.0); vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      varying vec3 vW; varying vec3 vN; varying float vCrest; varying float vDist;
      float shoreX(float z){ return ${SHORE_X.toFixed(1)} + 10.0 * sin(z * 0.02) + 6.0 * sin(z * 0.05 + 1.0); }

      // The sea in each look. base: the anime sea; foam: 0..1 hard foam.
      vec3 seaLook(int id, vec3 base, float foam, float fres){
        vec3 white = vec3(0.96, 0.99, 1.0);
        vec3 c;
        if (id == 5) {                       // watercolour wash
          c = mix(vec3(0.97, 0.95, 0.90), mix(vec3(0.35, 0.58, 0.72), base, 0.4), 0.7 - 0.25 * sfFbm(vW.xz * 0.03));
          c = mix(c, vec3(0.98, 0.97, 0.93), foam * 0.8);
        } else if (id == 6) {                // flat cartoon water, white wave lines
          c = mix(vec3(0.22, 0.62, 0.72), vec3(0.32, 0.74, 0.80), step(0.0, vCrest));
          c = mix(c, vec3(1.0), step(0.5, foam));
        } else if (id == 2) {                // icy: cold violet, frozen foam
          c = mix(vec3(0.20, 0.24, 0.48), vec3(0.62, 0.68, 0.92), fres);
          c = mix(c, vec3(0.88, 0.92, 1.0), foam * 0.7);
        } else if (id == 1) {                // Van Gogh: cobalt water laid in swirling strokes
          c = mix(vec3(0.04, 0.10, 0.32), vec3(0.18, 0.36, 0.70), fres);
          c = mix(c, vec3(0.85, 0.82, 0.45), foam * 0.6);
          c = vanGogh(c, gl_FragCoord.xy);
        } else if (id == 4) {                // lush daylight: clear teal-green
          c = mix(base * vec3(0.85, 1.05, 0.95), white, foam);
        } else if (id == 0) {                // painterly day
          c = mix(base * 0.95, white, foam * 0.9);
        } else {                             // dawn: the native anime sea, warmed by the low sun
          c = mix(base, base * vec3(1.15, 0.95, 0.85) + vec3(0.12, 0.05, 0.0), fres * 0.6);
          c = mix(c, vec3(1.0, 0.95, 0.88), foam);
        }
        vec2 fr = id == 3 ? vec2(260.0, 820.0) : fogRange(id);
        return mix(c, fogCol(id), smoothstep(fr.x, fr.y, vDist) * (id == 3 ? 0.94 : 1.0));
      }

      void main(){
        sfWorld = vW; float rim; float m = styleMask(rim);
        vec3 V = normalize(cameraPosition - vW);
        // Smooth distance attenuation on wave normals & toon foam beyond 240-660u kills horizon zebra moiré stripes!
        float farSoft = 1.0 - smoothstep(240.0, 660.0, vDist);
        vec3 Nsmooth = normalize(mix(vec3(0.0, 1.0, 0.0), normalize(vN), 0.25 + 0.75 * farSoft));
        float fres = pow(1.0 - clamp(dot(Nsmooth, V), 0.0, 1.0), 3.0);
        float crestSoft = vCrest * (0.25 + 0.75 * farSoft);
        // Anime sea: deep teal in the troughs, bright cyan on the faces.
        vec3 base = mix(vec3(0.02, 0.30, 0.45), vec3(0.05, 0.62, 0.72), smoothstep(-0.6, 0.6, crestSoft));
        base = mix(base, vec3(0.45, 0.85, 0.92), fres * 0.5);
        // Ground the drowned cathedral in the sea: soft contact shadow & surf collar around its base (310, -12)
        vec2 cRel = (vW.xz - vec2(310.0, -12.0)) / vec2(128.0, 56.0);
        float cDist = length(cRel);
        float cathShadow = 1.0 - smoothstep(0.65, 1.38, cDist);
        base *= 1.0 - cathShadow * 0.38;
        // Toon foam: smoothstep near crests and faded cleanly with distance so distant sea never aliases into stripes.
        float streak = sfNoise(vec2(vW.x * 0.08 + vW.z * 0.06, (vW.z - vW.x * 0.75) * 0.45) + uTime * 0.05);
        float foam = smoothstep(0.50, 0.62, smoothstep(0.25, 0.9, vCrest) + (streak - 0.5) * 0.7) * farSoft;
        foam = max(foam, smoothstep(0.78, 0.88, sfNoise(vW.xz * 0.35 + uTime * 0.2)) * smoothstep(0.08, 0.22, vCrest) * 0.75 * farSoft);
        // Subtle foaming surf lapping against the drowned cathedral stonework
        float cathSurf = exp(-pow((cDist - 0.96 + (streak - 0.5) * 0.14) * 7.5, 2.0)) * (0.45 + 0.55 * sin(uTime * 1.6 + vW.z * 0.08));
        foam = max(foam, cathSurf * 0.85);
        // Coastline: a ragged edge with a band of surf.
        float sx = shoreX(vW.z) + (sfNoise(vW.xz * 0.12) - 0.5) * 5.0;
        float alpha = smoothstep(sx - 1.5, sx + 1.5, vW.x);
        foam = max(foam, smoothstep(sx + 5.0, sx + 2.5, vW.x - sin(uTime * 1.2 + vW.z * 0.15) * 1.5) * alpha * (0.35 + 0.65 * farSoft));
        vec3 c = mix(seaLook(uFrom, base, foam, fres), seaLook(uTo, base, foam, fres), m);
        c = applyRim(c, rim);
        gl_FragColor = vec4(toLin(c), alpha);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.userData.noTouch = true;
  return mesh;
}
