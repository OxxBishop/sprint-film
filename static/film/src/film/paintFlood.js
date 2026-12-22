import * as THREE from 'three';
import { OPENING_PAINTING_URL } from './opening';
import { WAKE } from './wakePass';

// Way into the film (owner 2026-12-20): the painting's own wet paint floods the screen from the fingertips, then runs
// off and shows the rider's hands on the rail. One full-screen quad, drawn last, only while it is on.
export function createPaintFlood(url = OPENING_PAINTING_URL) {
  const tex = new THREE.TextureLoader().load(url);
  tex.colorSpace = THREE.NoColorSpace; // the pass writes screen colours straight out, like the film plate
  tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: tex }, uFrom: { value: new THREE.Vector2(0.66, 0.5) }, uAspect: { value: 1.78 },
      uCover: { value: 0 }, uClear: { value: 0 }, uTime: { value: 0 },
    },
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap; uniform vec2 uFrom; uniform float uAspect, uCover, uClear, uTime; varying vec2 vUv;
      // whole-number hash: the usual fract() one rounds differently on either side of a cell and tears the paint into wedges
      float h1(vec2 p) { uvec2 u = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u); uint n = (u.x ^ u.y) * 1597334673u; n ^= n >> 15; return float(n & 0xffffu) / 65535.0; }
      float n1(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(mix(h1(i), h1(i + vec2(1.0, 0.0)), f.x), mix(h1(i + vec2(0.0, 1.0)), h1(i + 1.0), f.x), f.y); }
      const mat2 R = mat2(0.80, 0.60, -0.60, 0.80);
      float fbm(vec2 p) { vec2 b = R * p, c = R * b; return 0.55 * n1(p) + 0.29 * n1(b * 2.1 + 3.1) + 0.16 * n1(c * 4.7 + 7.7); }
      // how thick the paint lies here: strokes pulled along the flow, like a loaded bristle brush
      float bristle(vec2 q, vec2 dir) { vec2 s = vec2(dot(q, dir), dot(q, vec2(-dir.y, dir.x)));
        return 0.6 * n1(vec2(s.x * 2.2, s.y * 46.0)) + 0.4 * n1(vec2(s.x * 4.0 + 9.0, s.y * 110.0)); }
      void main() {
        // owner 2026-12-22: the paint melts on the painting itself (gallery.js uMelt); this pass only takes the room to
        // black as the last of it runs off, and holds black until the eyes open (wakePass.jsx).
        float a = uClear > 0.0 ? 0.0 : smoothstep(0.80, 1.0, uCover);
        if (a < 0.003) discard;
        gl_FragColor = vec4(0.0, 0.0, 0.0, a);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  mesh.name = 'paint-flood'; mesh.frustumCulled = false; mesh.renderOrder = 100000; mesh.visible = false;
  mesh.raycast = () => {}; mesh.userData.noTouch = true;
  const p = new THREE.Vector3();
  return {
    object: mesh,
    // state = opening snapshot's flood; touch = world point under the fingertips while the gallery camera is live
    update(state, { aspect = 1.78, time = 0, camera = null, touch = null } = {}) {
      mesh.visible = Boolean(state) && (state.cover > 0 && state.clear < 1);
      WAKE.u = state && state.cover >= 1 && state.clear > 0 && state.clear < 1 ? state.clear : -1;
      if (!mesh.visible) return;
      const u = mat.uniforms;
      if (touch && camera) { p.copy(touch).project(camera); u.uFrom.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5); }
      u.uAspect.value = aspect; u.uTime.value = time;
      u.uCover.value = Math.pow(state.cover, 1.25); u.uClear.value = state.clear * state.clear * (3 - 2 * state.clear);
    },
    dispose() { tex.dispose(); mesh.geometry.dispose(); mat.dispose(); },
  };
}
