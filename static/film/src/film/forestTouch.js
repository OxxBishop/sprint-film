import * as THREE from 'three';
import { STYLE } from './style';

// The forest answers every touch, and every flower's light goes to the rider's lantern.
//  - touch(): light and a breath of wind ripple through the video itself, fireflies gather, leaves shake loose
//  - harvest(): a flower's light flies to the lantern, which burns brighter for the rest of the ride
// Two draw calls (drifting bits, flying lights); the ripples are part of the plate shader (see FOREST_GLSL).
export const MAX_RIPPLES = 6;
const BITS = 720, ORBS = 6, TRAIL = 56, FLY = 1.25, FLY_DELAY = 0.45, LIFE = 4.2;
export const FULL_LANTERN = 12; // flowers that fill the lantern

export function makeForestUniforms() {
  return {
    uRip: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4()) }, // screen x, y, age (s), radius (of screen height)
    uRipC: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4()) }, // colour, strength
    uRipN: { value: 0 },
    uLamp: { value: new THREE.Vector4(0, 0, 0, 1) }, // screen x, y, strength, aspect
  };
}
export const FOREST_GLSL = /* glsl */ `
  uniform vec4 uRip[${MAX_RIPPLES}], uRipC[${MAX_RIPPLES}], uLamp; uniform int uRipN;
  vec3 forestLight(vec2 p, inout vec2 uv) {
    vec3 L = vec3(0.0);
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      if (i >= uRipN) break;
      float age = uRip[i].z; vec2 d = (p - uRip[i].xy) * vec2(uLamp.w, 1.0) / uRip[i].w; float r = length(d);
      float front = 2.6 * (1.0 - exp(-age * 1.25)), x = (r - front) / (0.16 + 0.22 * front);
      float ring = exp(-x * x) * exp(-age * 1.1) * smoothstep(0.0, 0.12, age);
      float heart = exp(-r * r * 1.7) * (1.0 - exp(-age * 9.0)) * exp(-age * 0.8);
      uv -= d / max(r, 1e-3) / vec2(uLamp.w, 1.0) * ring * 0.007 * uRipC[i].w * sin(age * 11.0 - r * 5.0);
      L += uRipC[i].rgb * uRipC[i].w * (ring * 0.85 + heart * 0.95);
    }
    vec2 q = (p - uLamp.xy) * vec2(uLamp.w, 1.0);
    return L + vec3(1.0, 0.62, 0.26) * uLamp.z * exp(-dot(q, q) * 3.2);
  }
  // the light falls on what is there (leaves, bark, moss); only a breath of it hangs in the air
  vec3 forestLit(vec3 c, vec3 L) { float g = dot(c, vec3(0.3, 0.6, 0.1)); return 1.0 - (1.0 - clamp(c, 0.0, 1.0)) * exp(-(c * 2.1 + g * 0.5 + 0.035) * L); }
`;

const ease = (x) => x * x * (3 - 2 * x), clamp01 = (x) => Math.min(1, Math.max(0, x));
const LEAF = ['#e0a13a', '#c9642c', '#8fb24a', '#d8c04e', '#b3472f'], FLY_COL = ['#fff0b0', '#ffe08a', '#c8ffd8'];

export function createForestTouch({ onArrive = null } = {}) {
  const group = new THREE.Group(); group.name = 'forest-touch';
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const attr = (g, name, n, size) => { const a = new THREE.BufferAttribute(new Float32Array(n * size), size); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(name, a); return a; };

  // --- leaves and fireflies
  const bg = new THREE.BufferGeometry(); attr(bg, 'position', BITS, 3);
  const aO = attr(bg, 'aO', BITS, 3), aV = attr(bg, 'aV', BITS, 3), aS = attr(bg, 'aS', BITS, 4), aC = attr(bg, 'aC', BITS, 3);
  for (let i = 0; i < BITS; i++) aS.setXYZW(i, -99, 1, 0, 1);
  const uniforms = { uTime: { value: 0 }, uRes: STYLE.uRes };
  const bits = new THREE.Points(bg, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, depthTest: true, toneMapped: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */ `
      uniform float uTime; uniform vec2 uRes; attribute vec3 aO, aV, aC; attribute vec4 aS; varying vec3 vC; varying vec4 vK;
      void main() {
        float age = uTime - aS.x, k = age / aS.y, S = aS.w, ph = fract(aS.x * 7.31 + aV.x * 3.7) * 6.283;
        if (k < 0.0 || k > 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
        vec3 p; float size;
        if (aS.z < 0.5) { // leaf: shaken off, then flutters down
          float drag = (1.0 - exp(-2.6 * age)) / 2.6;
          p = aO + aV * drag * S; p.y -= S * 0.34 * max(0.0, age - 0.25) * (1.0 - exp(-age));
          p.x += S * 0.22 * sin(age * 2.3 + ph) * min(1.0, age); p.z += S * 0.22 * cos(age * 1.9 + ph) * min(1.0, age);
          size = 0.085 * S;
        } else { // firefly: wakes nearby, gathers round the touch, then drifts up and away
          float in1 = 1.0 - exp(-2.2 * age), a = age * (1.3 + 0.8 * sin(ph)) + ph, r = mix(1.7, 0.42 + 0.25 * sin(ph * 3.0), in1) + 0.35 * max(0.0, age - 2.0);
          vec3 u = normalize(aV + 1e-4), s = normalize(cross(u, vec3(0.13, 1.0, 0.21)));
          p = aO + S * r * (u * cos(a) + s * sin(a)) + vec3(0.0, S * 0.16 * max(0.0, age - 1.2), 0.0);
          size = 0.060 * S;
        }
        vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(size * projectionMatrix[1][1] * uRes.y * 0.5 / max(0.3, -mv.z), 2.0, 60.0) * (aS.z < 0.5 ? 1.0 : 2.3);
        vC = aC; vK = vec4(smoothstep(0.0, 0.05, k) * (1.0 - smoothstep(0.72, 1.0, k)), aS.z, age * (2.0 + 2.0 * sin(ph)) + ph, 0.55 + 0.45 * sin(age * (5.0 + 3.0 * sin(ph)) + ph));
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vC; varying vec4 vK;
      void main() {
        vec2 q = (gl_PointCoord - 0.5) * 2.0;
        if (vK.y > 0.5) { float d = dot(q, q); float f = (exp(-18.0 * d) * 1.5 + exp(-3.6 * d) * 0.45) * smoothstep(1.0, 0.5, d) * vK.x * vK.w; gl_FragColor = vec4((vC + exp(-22.0 * d) * 0.5) * f, 0.0); return; }
        float c = cos(vK.z), s = sin(vK.z); q = vec2(c * q.x - s * q.y, s * q.x + c * q.y); q.x /= 0.35 + 0.65 * abs(cos(vK.z * 1.7));
        float w = 0.52 * (1.0 - q.y * q.y) * (1.0 - 0.25 * q.y), a = smoothstep(w, w - 0.14, abs(q.x)) * step(abs(q.y), 1.0);
        if (a * vK.x < 0.02) discard;
        vec3 col = vC * (0.62 + 0.38 * abs(cos(vK.z * 1.7))) * mix(0.72, 1.0, smoothstep(0.0, 0.10, abs(q.x))); a *= vK.x; gl_FragColor = vec4(col * a, a);
      }`,
  }));
  bits.name = 'forest-bits'; bits.frustumCulled = false; bits.renderOrder = 7; bits.userData.noTouch = true; bits.raycast = () => {};

  // --- lights flying to the lantern, plus the lantern's own halo (last point)
  const n = ORBS * TRAIL + 1, og = new THREE.BufferGeometry(), oP = attr(og, 'position', n, 3), oC = attr(og, 'aC', n, 3), oS = attr(og, 'aS', n, 2);
  const orbs = new THREE.Points(og, new THREE.ShaderMaterial({
    uniforms: { uRes: STYLE.uRes }, transparent: true, depthWrite: false, depthTest: false, toneMapped: false, blending: THREE.AdditiveBlending,
    vertexShader: `uniform vec2 uRes; attribute vec3 aC; attribute vec2 aS; varying vec3 vC; varying float vH;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = aS.x > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = clamp(aS.x * uRes.y, 0.0, 900.0); vC = aC; vH = aS.y; }`,
    fragmentShader: `varying vec3 vC; varying float vH;
      void main() { vec2 q = (gl_PointCoord - 0.5) * 2.0; float d = dot(q, q), e = smoothstep(1.0, 0.2, d);
        float f = vH > 0.5 ? exp(-3.4 * d) * 0.55 : exp(-16.0 * d) * 1.2 + exp(-3.2 * d) * 0.30; gl_FragColor = vec4((vC + (vH > 0.5 ? 0.0 : exp(-26.0 * d) * 0.8)) * f * e, 1.0); }`,
  }));
  orbs.name = 'forest-lights'; orbs.frustumCulled = false; orbs.renderOrder = 30; orbs.userData.noTouch = true; orbs.raycast = () => {};
  group.add(bits, orbs);

  const ripples = [], flying = [], _v = new THREE.Vector3(), _w = new THREE.Vector3(), _lamp = new THREE.Vector3(), col = new THREE.Color(), _inv = new THREE.Matrix4();
  let cursor = 0, now = 0, count = 0, shown = 0, flash = 0;
  const put = (at, kind, S, hex, vx, vy, vz, delay, life) => {
    const i = cursor; cursor = (cursor + 1) % BITS; col.set(hex);
    aO.setXYZ(i, at.x + vx * S * 0.25, at.y + vy * S * 0.25, at.z + vz * S * 0.25); aV.setXYZ(i, vx, vy, vz); aS.setXYZW(i, now + delay, life, kind, S); aC.setXYZ(i, col.r, col.g, col.b);
  };
  const touch = (at, { dist = 20, color = '#ffe9a0', strength = 1, leaves = 22, flies = 18 } = {}) => {
    const S = Math.max(0.5, dist * 0.17);
    ripples.push({ at: at.clone(), born: now, c: new THREE.Color(color), k: strength, S }); if (ripples.length > MAX_RIPPLES) ripples.shift();
    for (let i = 0; i < leaves; i++) { const a = rnd() * 6.283, u = 0.35 + rnd() * 1.25; put(at, 0, S, LEAF[Math.floor(rnd() * LEAF.length)], Math.cos(a) * u, 0.5 + rnd() * 1.5, Math.sin(a) * u, rnd() * 0.18, 2.4 + rnd() * 1.8); }
    for (let i = 0; i < flies; i++) { const a = rnd() * 6.283; put(at, 1, S, i % 3 ? FLY_COL[i % FLY_COL.length] : color, Math.cos(a), rnd() - 0.5, Math.sin(a), rnd() * 0.35, 2.8 + rnd() * 1.6); }
    for (const a of [aO, aV, aS, aC]) a.needsUpdate = true;
  };

  return {
    object: group, touch,
    harvest(at, color, camera) { // starts where the flower is, in the rider's own space, so the ride cannot outrun it
      if (flying.length >= ORBS) flying.shift();
      flying.push({ p: at.clone().applyMatrix4(_inv.copy(camera.matrixWorld).invert()), world: at.clone(), born: now + FLY_DELAY, c: new THREE.Color(color).lerp(new THREE.Color('#fff2c8'), 0.25), side: rnd() < 0.5 ? -1 : 1, done: false });
    },
    reset() { flying.length = 0; ripples.length = 0; count = 0; shown = 0; flash = 0; },
    get lit() { return count; },
    /** lampW: the lantern's world position, or null when it is not on screen. Returns how strongly the lantern burns (0..1) and its flash. */
    update(dt, { camera, lampW, plates = [], aspect = 16 / 9 }) {
      now += dt; uniforms.uTime.value = now;
      const full = clamp01(count / FULL_LANTERN) ** 0.6; // the first flower already shows
      shown += (full - shown) * (1 - Math.exp(-dt * 2.5)); flash *= Math.exp(-dt * 2.6);
      camera.updateMatrixWorld();
      while (ripples.length && now - ripples[0].born > LIFE) ripples.shift();
      let j = 0;
      if (lampW) _lamp.copy(lampW).applyMatrix4(_inv.copy(camera.matrixWorld).invert());
      for (let o = 0; o < ORBS; o++) {
        const f = flying[o];
        for (let k = 0; k < TRAIL; k++, j++) {
          const s = f && lampW ? (now - f.born - k * 0.007) / FLY : -1;
          if (!(s > 0 && s < 1)) { oS.setXY(j, 0, 0); continue; }
          const e = s * s * (1.9 - 0.9 * s), b = Math.sin(Math.PI * s);
          _v.lerpVectors(f.p, _lamp, e); const L = f.p.distanceTo(_lamp);
          _v.y += b * L * 0.16; _v.x += b * L * 0.10 * f.side; _v.applyMatrix4(camera.matrixWorld);
          const q = 1 - k / TRAIL; oP.setXYZ(j, _v.x, _v.y, _v.z); oC.setXYZ(j, f.c.r * q, f.c.g * q, f.c.b * q); oS.setXY(j, (k ? 0.034 : 0.10) * (0.35 + 0.65 * q) * Math.min(1, s * 8), 0);
        }
        if (f && !f.done && now - f.born > FLY) { f.done = true; count++; flash = 1; onArrive?.(count); }
      }
      while (flying.length && flying[0].done && now - flying[0].born > FLY + 0.5) flying.shift();
      const burn = clamp01(shown * 0.85 + flash * 0.45);
      if (lampW && burn > 0.01) { oP.setXYZ(j, lampW.x, lampW.y, lampW.z); oC.setXYZ(j, 1.0 * burn, 0.60 * burn, 0.22 * burn); oS.setXY(j, 0.22 + 0.30 * burn, 1); } else oS.setXY(j, 0, 0);
      oP.needsUpdate = oC.needsUpdate = oS.needsUpdate = true;
      const scr = (p) => { _w.copy(p).project(camera); return _w.z < 1 ? [_w.x * 0.5 + 0.5, _w.y * 0.5 + 0.5] : null; };
      const th = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * 2, lampS = lampW && scr(lampW);
      for (const u of plates) {
        if (!u?.uRip) continue; let m = 0;
        for (const r of ripples) { const s = scr(r.at); if (!s) continue; _v.copy(r.at).applyMatrix4(camera.matrixWorldInverse); u.uRip.value[m].set(s[0], s[1], now - r.born, Math.max(0.06, r.S / (Math.max(1, -_v.z) * th))); u.uRipC.value[m].set(r.c.r, r.c.g, r.c.b, r.k); m++; }
        u.uRipN.value = m; u.uLamp.value.set(lampS ? lampS[0] : 0, lampS ? lampS[1] : 0, lampS ? burn * 0.85 : 0, aspect);
      }
      return { burn, flash };
    },
    dispose() { bg.dispose(); og.dispose(); bits.material.dispose(); orbs.material.dispose(); },
  };
}
