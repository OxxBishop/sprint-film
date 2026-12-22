import * as THREE from 'three';
import { STYLE, STYLE_GLSL } from './style';

// The particle band that rides a style change through the world (the xrarchitect reference: the change
// arrives in a burst that hides the seam). Particles sit on the expanding front around the giant; what
// they are depends on the look being entered.
//   -> DAY (pencil floods to colour): watercolour flecks   -> LUSH: leaves     -> STORM: ice and snow
//   -> LOONEY: cartoon dust puffs with ink rims          -> NIGHT: ink drops with cyan sparks
//   -> DAWN: gold sparks and sea spray
export function buildFront(count = 1400) {
  const ang = new Float32Array(count), h = new Float32Array(count), j = new Float32Array(count), s = new Float32Array(count);
  let k = 7;
  const r = () => ((k = (k * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < count; i++) { ang[i] = r() * Math.PI * 2; h[i] = Math.pow(r(), 2.6); j[i] = r() - 0.5; s[i] = r(); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3)); // unused; computed in the shader
  g.setAttribute('aAng', new THREE.BufferAttribute(ang, 1));
  g.setAttribute('aH', new THREE.BufferAttribute(h, 1));
  g.setAttribute('aJ', new THREE.BufferAttribute(j, 1));
  g.setAttribute('aS', new THREE.BufferAttribute(s, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE },
    transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uWipe, uRadius, uTime; uniform vec3 uFront; uniform vec2 uRes;
      attribute float aAng, aH, aJ, aS; varying float vS; varying float vA; varying vec3 vSfW; varying float vBig;
      void main(){
        vS = aS;
        float live = step(0.001, uWipe) * step(uWipe, 0.999);
        // The burst rides the transforming wave: flecks and streaks on its edge, big soft puffs of the new
        // world's colour among them (the reference's dust cloud as each object re-forms).
        vBig = step(0.6, fract(aS * 7.31));
        float rr = uRadius + aJ * (vBig > 0.5 ? 30.0 : 14.0) + sin(uTime * 2.0 + aS * 40.0) * 3.0;
        vec3 p = uFront + vec3(cos(aAng) * rr, aH * (vBig > 0.5 ? 30.0 : 45.0) + sin(uTime * 1.3 + aS * 9.0) * 2.0, sin(aAng) * rr);
        vSfW = p;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float size = vBig > 0.5 ? mix(6.0, 16.0, aS) : mix(0.5, 1.5, aS * aS) * (aS > 0.97 ? 3.0 : 1.0);
        gl_PointSize = live * clamp(size * projectionMatrix[1][1] * uRes.y * 0.5 / max(1.0, -mv.z), 0.0, 380.0);
        vA = live * (1.0 - smoothstep(0.75, 1.0, aH)) * (0.6 + 0.4 * sin(uTime * 1.5 + aS * 20.0));
      }`,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL} varying float vS; varying float vA; varying vec3 vSfW; varying float vBig;
      void main(){
        sfWorld = vSfW; float rimF; styleMask(rimF); // uTo = the world beyond this border
        vec2 q = gl_PointCoord - 0.5;
        float d = length(q);
        vec4 c = vec4(0.0);
        int t = uTo;
        if (t == 4) {          // leaves: a rotated ellipse with a midrib
          float a = vS * 6.283 + uTime; vec2 r = mat2(cos(a), -sin(a), sin(a), cos(a)) * q;
          float leaf = step(length(r * vec2(1.0, 2.4)), 0.42);
          c = vec4(mix(vec3(0.22, 0.48, 0.12), vec3(0.55, 0.78, 0.22), vS) * (1.0 - 0.3 * step(abs(r.y), 0.02)), leaf);
        } else if (t == 2) {   // ice shards and snow
          float shard = step(abs(q.x) + abs(q.y) * 0.35, 0.18) * step(0.5, vS);
          float snow = step(d, 0.22) * step(vS, 0.5);
          c = vec4(vec3(0.85, 0.92, 1.15), max(shard, snow) * 0.9);
        } else if (t == 6) {   // cartoon dust puffs with an ink rim
          float puff = step(d, 0.48 - 0.05 * sin(atan(q.y, q.x) * 5.0 + vS * 10.0));
          float ink = puff * step(0.40 - 0.05 * sin(atan(q.y, q.x) * 5.0 + vS * 10.0), d);
          c = vec4(mix(vec3(0.98, 0.96, 0.9), vec3(0.05), ink), puff);
        } else if (t == 1) {   // ink drops, some with cyan sparks
          float drop = smoothstep(0.5, 0.35, d);
          c = vS > 0.85 ? vec4(vec3(0.3, 1.8, 1.6), smoothstep(0.25, 0.0, d)) : vec4(vec3(0.03, 0.05, 0.14), drop * 0.85);
        } else if (t == 3) {   // gold sparks and sea spray
          c = vS > 0.6 ? vec4(vec3(1.3, 0.95, 0.45), smoothstep(0.3, 0.0, d)) : vec4(vec3(0.85, 0.97, 1.0), smoothstep(0.5, 0.2, d) * 0.7);
        } else {               // watercolour flecks: soft pigment blots with a darker pooled edge
          vec3 pig = mix(mix(vec3(0.85, 0.45, 0.35), vec3(0.35, 0.55, 0.85), step(0.33, vS)), vec3(0.95, 0.78, 0.35), step(0.66, vS));
          float blot = smoothstep(0.5, 0.3, d + (sfNoise(q * 6.0 + vS * 20.0) - 0.5) * 0.25);
          c = vec4(pig * mix(1.0, 0.7, smoothstep(0.25, 0.45, d)), blot * 0.6);
        }
        if (vBig > 0.5) {   // soft smoke tinted by the world beyond the border
          vec3 tint = t == 4 ? vec3(0.55, 0.80, 0.40) : t == 2 ? vec3(0.80, 0.86, 1.0) : t == 6 ? vec3(1.0, 0.95, 0.86)
                    : t == 1 ? vec3(0.20, 0.32, 0.75) : t == 3 ? vec3(1.0, 0.80, 0.55) : vec3(0.92, 0.86, 0.75);
          float puff = smoothstep(0.5, 0.0, d) * (0.6 + 0.4 * sfNoise(q * 5.0 + vS * 30.0 + uTime * 0.2));
          c = vec4(tint, puff * 0.42);
        }
        c.a *= vA;
        if (c.a < 0.02) discard;
        gl_FragColor = vec4(toLin(c.rgb), c.a);
      }`,
  });
  const pts = new THREE.Points(g, mat);
  pts.frustumCulled = false;
  return pts;
}
