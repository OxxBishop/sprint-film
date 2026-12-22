import * as THREE from 'three';
import { Effect } from 'postprocessing';

// Lightweight, ANGLE D3D11-safe directional wet-paint brushstroke smear post effect
// matching the owner's transition reference (tweeload_lbjjhl.mov):
// vivid directional streaks of actual scene colours + subtle translucent pigment bloom,
// zero loops, zero arrays, zero early returns; 0-cost passthrough when uSmearAmt <= 0.001.
export const SMEAR = {
  uSmearAmt: { value: 0 },
  uSmearCenter: { value: new THREE.Vector2(0.56, 0.44) },
  uSmearFront: { value: 0 },
  uSmearWidth: { value: 0.34 },
  uSmearMode: { value: 0 }, // 0=radial wet-paint, 1=diagonal frost slash, 2=cel dust snap, 3=Starry Night curl, 4=sunrise burn
  uSmearTint: { value: new THREE.Vector3(0.98, 0.86, 0.52) },
  uSmearTime: { value: 0 },
};

const fragment = /* glsl */ `
  uniform float uSmearAmt, uSmearFront, uSmearWidth, uSmearMode, uSmearTime;
  uniform vec2 uSmearCenter;
  uniform vec3 uSmearTint;

  float smHash(vec2 p){
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float smNoise(vec2 p){
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = smHash(i), b = smHash(i + vec2(1.0, 0.0));
    float c = smHash(i + vec2(0.0, 1.0)), d = smHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
    float amt = clamp(uSmearAmt, 0.0, 1.0);
    if (amt <= 0.001) {
      outputColor = inputColor;
    } else {
      float asp = resolution.x / max(resolution.y, 1.0);
      vec2 duv = (uv - uSmearCenter) * vec2(asp, 1.0);
      float n1 = smNoise(uv * vec2(4.2 * asp, 4.2) + vec2(uSmearTime * 0.35, -uSmearTime * 0.25));
      float n2 = smNoise(uv * vec2(11.0 * asp, 11.0) - vec2(uSmearTime * 0.55, uSmearTime * 0.4));
      float turb = (n1 * 0.65 + n2 * 0.35) - 0.5;

      float dist = length(duv) + turb * 0.22;
      if (uSmearMode > 0.5 && uSmearMode < 1.5) {
        dist = (1.0 - uv.x) * 0.92 + (1.0 - uv.y) * 0.38 + turb * 0.16;
      } else if (uSmearMode > 1.5 && uSmearMode < 2.5) {
        dist = length((uv - vec2(0.5, 0.32)) * vec2(asp, 1.0)) + turb * 0.14;
      } else if (uSmearMode > 2.5 && uSmearMode < 3.5) {
        float ang = atan(duv.y, duv.x);
        dist = length(duv) * 0.85 + sin(ang * 2.0 + length(duv) * 4.5 - uSmearTime * 1.8) * 0.10 + turb * 0.20;
      } else if (uSmearMode > 3.5) {
        dist = length((uv - uSmearCenter) * vec2(asp, 1.0)) * 0.82 + turb * 0.14;
      }

      float band = 1.0 - smoothstep(0.0, max(uSmearWidth, 0.08), abs(dist - uSmearFront));
      float fullVeil = smoothstep(0.86, 1.18, uSmearWidth) * 0.45;
      float mask = clamp(max(band, fullVeil) * amt, 0.0, 1.0);

      vec2 radDir = normalize(duv + vec2(1e-4, 1e-4));
      vec2 tanDir = vec2(-radDir.y, radDir.x);
      vec2 brushDir = normalize(mix(vec2(0.94, 0.34), radDir * 0.55 + tanDir * 0.72, 0.38) + vec2(turb * 0.32, -turb * 0.24));
      if (uSmearMode > 0.5 && uSmearMode < 1.5) {
        brushDir = normalize(vec2(-0.92, -0.39) + vec2(turb * 0.25, -turb * 0.18));
      } else if (uSmearMode > 2.5 && uSmearMode < 3.5) {
        brushDir = normalize(tanDir * 0.85 + vec2(0.35, -0.25) + vec2(turb * 0.35, turb * 0.25));
      }

      // Crisp directional wet-paint bristle smear of REAL scene colours (tweeload_lbjjhl.mov style, ZERO opaque beige fog!)
      float stride = mask * (0.042 + 0.022 * fullVeil);
      vec2 stepUv = brushDir * vec2(stride / max(asp, 1.0), stride);
      vec3 c0 = texture2D(inputBuffer, clamp(uv - stepUv * 1.45, 0.002, 0.998)).rgb;
      vec3 c1 = texture2D(inputBuffer, clamp(uv - stepUv * 0.75, 0.002, 0.998)).rgb;
      vec3 c2 = inputColor.rgb;
      vec3 c3 = texture2D(inputBuffer, clamp(uv + stepUv * 0.62, 0.002, 0.998)).rgb;
      vec3 c4 = texture2D(inputBuffer, clamp(uv + stepUv * 1.25, 0.002, 0.998)).rgb;
      vec3 c5 = texture2D(inputBuffer, clamp(uv + stepUv * 1.90, 0.002, 0.998)).rgb;
      vec3 smeared = c0 * 0.13 + c1 * 0.19 + c2 * 0.24 + c3 * 0.19 + c4 * 0.15 + c5 * 0.10;

      vec2 rotUv = vec2(dot(uv, brushDir), dot(uv, vec2(-brushDir.y, brushDir.x)));
      float bristle = smNoise(vec2(rotUv.x * 8.0, rotUv.y * 62.0));
      smeared *= 0.90 + 0.22 * bristle * mask;

      // Subtle translucent pigment kiss ONLY on the leading brushstroke ridge (never turns the whole frame opaque beige!)
      vec3 tintLin = pow(max(uSmearTint, 0.0), vec3(2.2));
      float edgeGlow = band * amt * 0.12 * (0.55 + 0.45 * n2);
      vec3 outCol = mix(smeared, mix(smeared, tintLin, 0.35) + tintLin * 0.05, edgeGlow);
      outputColor = vec4(mix(inputColor.rgb, outCol, smoothstep(0.0, 0.22, mask)), inputColor.a);
    }
  }
`;

export class BrushSmearEffect extends Effect {
  constructor() {
    const uniforms = new Map(Object.entries(SMEAR));
    super('BrushSmearEffect', fragment, { uniforms });
  }
}
