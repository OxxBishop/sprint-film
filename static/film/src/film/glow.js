import * as THREE from 'three';
import { STYLE, STYLE_GLSL } from './style';

// Light points from assets/bake/lights.json (placed in Blender on the textures): windows and lanterns
// on the giant's town, amber veins in its shell, candlelight in the cathedral's arches. Soft additive
// sprites in HDR so they bloom; strength follows the look (dark by day, alive at night and dawn).
export function glowPoints(positions, { color, size, gain = 1, base = 0, pulse = 0, stormOnly = false }) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions.flat(), 3));
  g.setAttribute('seed', new THREE.Float32BufferAttribute(positions.map((_, i) => i * 7.31), 1));
  const pts = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: { ...STYLE, uColor: { value: new THREE.Color(...color) }, uSize: { value: size }, uGain: { value: gain }, uBase: { value: base }, uPulse: { value: pulse }, uStormOnly: { value: stormOnly ? 1 : 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uSize, uTime, uPulse, uAmbient; uniform vec2 uRes; attribute float seed; varying float vFl; varying vec3 vSfW;
      void main(){
        vSfW = (modelMatrix * vec4(position, 1.0)).xyz;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uSize * projectionMatrix[1][1] * uRes.y * 0.5 / max(1.0, -mv.z), 1.0, 72.0);
        float tA = uTime * uAmbient;
        float flick = 0.5 + 0.5 * (sin(tA * (2.6 + fract(seed) * 2.4) + seed) * 0.55 + sin(tA * 8.3 + seed * 2.3) * 0.30 + sin(tA * 14.7 + seed * 0.7) * 0.15);
        vFl = 1.0 - uPulse * uAmbient * flick;
      }`,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL} uniform vec3 uColor; uniform float uGain, uBase, uStorm, uStormOnly; varying float vFl; varying vec3 vSfW;
      void main(){
        vec2 q = gl_PointCoord - 0.5; float d2 = dot(q, q);
        if (d2 > 0.25) discard;
        sfWorld = vSfW; float rim; float m = styleMask(rim);
        float stormW = (uFrom == 2 ? 1.0 - m : 0.0) + (uTo == 2 ? m : 0.0);
        float k = (uStormOnly > 0.5 ? stormW * uGain : uBase + uGain * mix(emissiveGain(uFrom), emissiveGain(uTo), m)) * vFl;
        gl_FragColor = vec4(uColor * exp(-d2 * 22.0) * k, 1.0);
      }`,
  }));
  pts.frustumCulled = false;
  return pts;
}
