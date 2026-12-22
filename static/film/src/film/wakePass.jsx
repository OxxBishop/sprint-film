import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

// Waking up (owner 2026-12-22): after the paint melts to black, the rider's eyes open. Layered like the classic game
// wake-ups: a soft slit of over-bright, blurred light; the lids drop again; then open wide while a doubled image
// pulls together, the focus sharpens and the light settles. Mounted only during the opening HANDS phase; paintFlood
// writes the progress into WAKE each frame (-1 = off).
export const WAKE = { u: -1 };

const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// s = seconds into the 2.7 s wake
function wakeCurve(s) {
  const open = s < 0.55 ? 0.24 * sstep(0.05, 0.55, s)
    : s < 0.95 ? 0.24 - 0.21 * sstep(0.55, 0.95, s)
      : 0.03 + 0.97 * sstep(0.95, 2.0, s);
  const blur = s < 0.95 ? 6.0 : s < 2.0 ? 6.0 - 3.6 * sstep(0.95, 2.0, s) : 2.4 - 2.4 * sstep(2.0, 2.7, s);
  const dbl = s < 0.95 ? 0.040 : s < 2.0 ? 0.040 - 0.026 * sstep(0.95, 2.0, s) : 0.014 - 0.014 * sstep(2.0, 2.65, s);
  const expo = s < 0.95 ? 1.75 : s < 2.0 ? 1.75 - 0.55 * sstep(0.95, 2.0, s) : 1.2 - 0.2 * sstep(2.0, 2.7, s);
  return { open, blur, dbl, expo };
}

export function WakePass({ duration = 2.7 }) {
  const { gl, scene, camera, size } = useThree();
  const rt = useMemo(() => {
    const t = new THREE.WebGLRenderTarget(4, 4, { type: THREE.UnsignedByteType, depthBuffer: true });
    // render the scene into the target exactly as it lands on screen (sRGB-encoded, raw plate untouched)
    t.isXRRenderTarget = true; // three r170: target colour space follows texture.colorSpace only for XR targets
    t.texture.colorSpace = THREE.SRGBColorSpace;
    t.texture.generateMipmaps = true;
    t.texture.minFilter = THREE.LinearMipmapLinearFilter;
    return t;
  }, []);
  const quad = useMemo(() => {
    const mat = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: rt.texture }, uOpen: { value: 0 }, uBlur: { value: 6 }, uDbl: { value: 0.04 }, uExpo: { value: 2 }, uAspect: { value: 1.78 } },
      depthTest: false, depthWrite: false, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tScene; uniform float uOpen, uBlur, uDbl, uExpo, uAspect; varying vec2 vUv;
        vec3 soft(vec2 uv, float lod) {
          vec3 c = vec3(0.0); float r = exp2(lod) / 1080.0;
          const int N = 24;
          for (int i = 0; i < N; i++) { float a = float(i) * 2.39996; float d = sqrt((float(i) + 0.5) / float(N));
            c += textureLod(tScene, clamp(uv + vec2(cos(a), sin(a)) * d * r * vec2(1.0 / uAspect, 1.0) * 2.0, 0.001, 0.999), lod).rgb; }
          return c / float(N);
        }
        void main() {
          vec2 off = vec2(uDbl, uDbl * 0.18);
          vec3 c = mix(soft(vUv - off, uBlur), soft(vUv + off, uBlur), 0.42);       // two eyes not yet converged
          vec3 glow = soft(vUv, min(uBlur + 2.0, 7.5));
          c = c * uExpo + glow * max(0.0, uExpo - 1.0) * 0.45;                      // light floods the waking eye
          c = c / (1.0 + max(0.0, uExpo - 1.0) * 0.35 * c);
          float g = dot(c, vec3(0.299, 0.587, 0.114)); c = mix(vec3(g), c, 0.55 + 0.45 * uOpen);
          // lids: curved, very soft edges; the light through the skin tints them warm while they are nearly shut
          vec2 e = (vUv - 0.5) * vec2(uAspect, 1.0);
          float wx = e.x / (0.5 * uAspect + 0.2);
          float curve = sqrt(max(0.0, 1.0 - wx * wx));
          float top = -0.03 + uOpen * (0.66 * curve + 0.22), bot = -0.05 - uOpen * (0.58 * curve + 0.20);
          float fe = mix(0.22, 0.10, uOpen);
          float lids = max(smoothstep(top - fe, top + fe * 1.4, e.y), 1.0 - smoothstep(bot - fe * 1.4, bot + fe, e.y));
          float vig = (1.0 - uOpen) * 0.6 * smoothstep(0.2, 1.0, length(e * vec2(0.75, 1.15)));
          float k = clamp(max(lids, vig), 0.0, 1.0);
          vec3 skin = vec3(0.11, 0.035, 0.02) * (1.0 - uOpen) * (1.0 - smoothstep(0.0, 0.9, length(e)));
          gl_FragColor = vec4(mix(c, skin, k), 1.0);
        }`,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    m.frustumCulled = false;
    const s = new THREE.Scene(); s.add(m);
    return { s, mat, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
  }, [rt]);
  useEffect(() => {
    // warm up while the paint is still melting, so the eyes never open on a shader-compile hitch
    try {
      rt.setSize(gl.domElement.width, gl.domElement.height);
      gl.compile(quad.s, quad.cam);
      gl.setRenderTarget(rt); gl.render(quad.s, quad.cam); gl.setRenderTarget(null);
    } catch { /* best effort */ }
    return () => { rt.dispose(); quad.mat.dispose(); };
  }, [gl, rt, quad]);
  useFrame(() => {
    const u = WAKE.u;
    if (!(u > 0 && u < 1)) { gl.setRenderTarget(null); gl.render(scene, camera); return; }
    const w = gl.domElement.width, h = gl.domElement.height;
    if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
    const k = wakeCurve(u * duration);
    const U = quad.mat.uniforms;
    U.uOpen.value = k.open; U.uBlur.value = k.blur; U.uDbl.value = k.dbl; U.uExpo.value = k.expo; U.uAspect.value = size.width / size.height;
    gl.setRenderTarget(rt); gl.clear(); gl.render(scene, camera);
    gl.setRenderTarget(null); gl.render(quad.s, quad.cam);
  }, 1);
  return null;
}
