import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import { STYLE, STYLE_GLSL } from './style';

// Linework on every edge in the frame, drawn in the style of whatever look that pixel is in.
// Edges come from depth (silhouettes, creases between objects) and from colour (detail inside a
// surface). Each pixel's world position is rebuilt from depth, so lines switch style with the same
// front that travels through the world (style.js styleMask).
const fragment = /* glsl */ `
  ${STYLE_GLSL}
  uniform mat4 uProjInv, uCamWorld; uniform float uNear, uFar;

  float linZ(float d){ return (uNear * uFar) / (uFar - d * (uFar - uNear)); }
  float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }

  // Per look: line colour, width in pixels, strength, wobble (disabled to prevent boiling jitter), break-up (dry brush), and local-albedo tint weight.
  float ceW = 0.28; // how much inner (colour) detail each look draws
  void lineFor(int id, out vec3 col, out float w, out float k, out float wob, out float brk, out float tint){
    col = vec3(0.10, 0.09, 0.09); w = 1.0; k = 0.0; wob = 0.0; brk = 0.0; tint = 0.55;
    if (id == 5) { col = vec3(0.29, 0.27, 0.25); w = 1.15; k = 0.80; wob = 0.0; brk = 0.25; tint = 0.24; }  // Pencil: warm #4A4540 graphite, steady line
    else if (id == 6) { col = vec3(0.16, 0.11, 0.18); w = 1.65; k = 0.78; wob = 0.0; brk = 0.20; tint = 0.28; } // Graphic desert canyon: warm sepia-indigo tapered brush ink (#2A1B2E)
    else if (id == 1) { col = vec3(0.06, 0.11, 0.24); w = 1.20; k = 0.50; wob = 0.0; brk = 0.35; tint = 0.45; } // Van Gogh / Ruin: deep nocturnal cobalt ink
    else if (id == 2) { col = vec3(0.04, 0.07, 0.13); w = 1.15; k = 0.54; wob = 0.0; brk = 0.25; tint = 0.40; } // Storm: deep navy #0B1220
    else if (id == 3) { col = vec3(0.14, 0.12, 0.24); w = 0.90; k = 0.14; wob = 0.0; brk = 0.28; tint = 0.68; } // Dawn / Cathedral Finale: whisper-soft tinted violet line
    else if (id == 4) { col = vec3(0.06, 0.14, 0.12); w = 0.90; k = 0.05; wob = 0.0; brk = 0.24; tint = 0.65; } // Lush: subtle albedo-tinted botanical contour
    else { col = vec3(0.14, 0.12, 0.12); w = 0.90; k = 0.12; wob = 0.0; brk = 0.20; tint = 0.65; }               // Painterly day
  }

  float edgeAt(vec2 uv, float w){
    vec2 o = texelSize * w;
    float dc = linZ(readDepth(uv));
    float dz = abs(linZ(readDepth(uv + vec2(o.x, 0.0))) - linZ(readDepth(uv - vec2(o.x, 0.0))))
             + abs(linZ(readDepth(uv + vec2(0.0, o.y))) - linZ(readDepth(uv - vec2(0.0, o.y))));
    float ze = smoothstep(0.022, 0.065, dz / max(dc, 1.0));                  // silhouette and crease lines
    float lc = abs(lum(texture2D(inputBuffer, uv + vec2(o.x, 0.0)).rgb) - lum(texture2D(inputBuffer, uv - vec2(o.x, 0.0)).rgb))
             + abs(lum(texture2D(inputBuffer, uv + vec2(0.0, o.y)).rgb) - lum(texture2D(inputBuffer, uv - vec2(0.0, o.y)).rgb));
    float ce = smoothstep(0.20, 0.36, lc) * ceW * (1.0 - smoothstep(38.0, 110.0, dc)); // inner detail lines, per look, near only
    return max(ze, ce);
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor){
    // World position of this pixel, for the travelling style front.
    vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0); v /= v.w;
    sfWorld = depth >= 0.9999 ? cameraPosition + normalize((uCamWorld * vec4(v.xyz, 0.0)).xyz) * 900.0 : (uCamWorld * v).xyz;
    float rim; float m = styleMask(rim);

    vec3 ca, cb; float wa, wb, ka, kb, oa, ob, ba, bb, ta, tb;
    lineFor(uFrom, ca, wa, ka, oa, ba, ta); lineFor(uTo, cb, wb, kb, ob, bb, tb);
    float ce5 = (uFrom == 5 ? 1.0 - m : 0.0) + (uTo == 5 ? m : 0.0);
    ceW = mix(0.24, 0.52, ce5);
    vec3 lc = mix(ca, cb, m);
    float lw = mix(wa, wb, m), lk = mix(ka, kb, m), wob = mix(oa, ob, m), brk = mix(ba, bb, m), lt = mix(ta, tb, m);

    // Distance taper: smoothly narrow line width and strength with depth so midground/background stays atmospheric.
    float dc = linZ(depth);
    float distTaper = 1.0 - smoothstep(65.0, 260.0, dc);
    float taperedW = lw * (0.55 + 0.45 * distTaper);

    // Steady hand-drawn contour with static canvas-grain dry-brush break-up (zero 8 Hz boiling jitter).
    float e = edgeAt(uv, taperedW) * lk * distTaper;
    e *= 1.0 - brk * step(0.58, sfNoise(uv * vec2(240.0, 36.0)));              // static dry-brush break-up
    if (depth >= 0.9999) e = 0.0;                                             // nothing to outline in the sky
    if (cameraPosition.y > 600.0) e = 0.0;                                    // clean museum gallery (no world ink bleed)
    // Tint line colour toward a darkened version of the local surface colour (albedo * 0.52) so lines feel painted, never harsh black wireframes.
    vec3 surfDisp = toDisp(inputColor.rgb);
    vec3 tintedLine = mix(lc, surfDisp * 0.52, lt);
    outputColor = vec4(mix(inputColor.rgb, toLin(tintedLine), clamp(e, 0.0, 1.0)), inputColor.a);
  }
`;

export class StyleEdgesEffect extends Effect {
  constructor(camera) {
    const uniforms = new Map(Object.entries(STYLE));
    uniforms.set('uProjInv', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uCamWorld', new THREE.Uniform(new THREE.Matrix4()));
    uniforms.set('uNear', new THREE.Uniform(camera.near));
    uniforms.set('uFar', new THREE.Uniform(camera.far));
    super('StyleEdgesEffect', fragment, { attributes: EffectAttribute.DEPTH, uniforms });
    this.camera = camera;
  }

  update() {
    const c = this.camera;
    this.uniforms.get('uProjInv').value.copy(c.projectionMatrixInverse);
    this.uniforms.get('uCamWorld').value.copy(c.matrixWorld);
    this.uniforms.get('uNear').value = c.near;
    this.uniforms.get('uFar').value = c.far;
  }
}
