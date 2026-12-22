import * as THREE from 'three';
import { OPENING_PAINTING_URL, RETICLE_ANCHOR } from './opening';

// Task 24(2)-(4) & Task 20b: Real-scale 3D Painting Object inside a cheap, precompiled Three.js gallery pocket.
// Real museum dimensions (1.12 m x 0.63 m, exact 16:9) so standing ~1.00 m away frames the painting at ~70.4%
// of the 48 deg viewport (65-75% spec) AND puts the canvas naturally within real human arm's reach for hands.glb!
// - Canvas with physical stretcher thickness, procedural weave + impasto brush-ridge normal map,
//   faint varnish sheen catching the overhead picture light, and D3D-safe liquid paint ripple/bleed shader.
// - Moulded dark-wood frame (3 stepped profiles: outer walnut moulding, inner bevel cove, antique bronze/gilt slip).
// - Overhead antique-brass picture light casting a warm spotlight pool against a dim charcoal gallery wall.

export const GALLERY_ORIGIN = Object.freeze({ x: 0, y: 1200, z: 0 });
export const GALLERY_PAINT = Object.freeze({ width: 1.12, height: 0.63, canvasZ: 0.032 }); // 44" x 25" museum canvas
export const GALLERY_FOV = 42;

export const GALLERY_COLORS = Object.freeze({
  wall: '#221f1c',
  frameOuter: '#221710',
  frameBevel: '#332218',
  bronzeSlip: '#9e7b3d',
  brassLight: '#8a6b35',
  spotLight: '#ffe0b2',
});

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const easeInOutCubic = (v) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);
const easeInCubic = (v) => v * v * v;

// Distance where the 1.12 x 0.63 canvas fills 100% vertically at GALLERY_FOV (~0.707 m).
export const GALLERY_FILL_DIST = (GALLERY_PAINT.height * 0.5) / Math.tan(THREE.MathUtils.degToRad(GALLERY_FOV * 0.5));
// Ready viewing distance (~1.075 m): painting occupies ~71.8% projected height (~65.8% nominal ratio, strictly within 65-75%),
// showing dark wall, all 4 moulded wooden frame edges, bronze slip, slight 3/4 angle, and overhead picture light cleanly inside frame.
export const GALLERY_READY_DIST = GALLERY_FILL_DIST * 1.52;

// Exact hand-off framing for Task 23 Blender walk-in video & Task 24 live 3D gallery.
export const GALLERY_READY_POSE = Object.freeze({
  pos: Object.freeze([GALLERY_ORIGIN.x - 0.12, GALLERY_ORIGIN.y + 0.01, GALLERY_ORIGIN.z + GALLERY_READY_DIST]),
  target: Object.freeze([GALLERY_ORIGIN.x, GALLERY_ORIGIN.y + 0.025, GALLERY_ORIGIN.z + GALLERY_PAINT.canvasZ]),
  fov: GALLERY_FOV,
  paintingFillRatio: +(GALLERY_FILL_DIST / GALLERY_READY_DIST).toFixed(3), // ~0.658 (65.8% nominal, ~71.8% projected)
});

// Convert normalized painting UV coordinates (u in [0..1] left->right, v in [0..1] top->bottom)
// into exact 3D world coordinates on the front surface of the stretched canvas.
export function galleryTouchWorld(u = RETICLE_ANCHOR.u, v = RETICLE_ANCHOR.v, zOffset = 0.008) {
  const cu = clamp01(u);
  const cv = clamp01(v);
  return {
    x: GALLERY_ORIGIN.x + (cu - 0.5) * GALLERY_PAINT.width,
    y: GALLERY_ORIGIN.y + (0.5 - cv) * GALLERY_PAINT.height,
    z: GALLERY_ORIGIN.z + GALLERY_PAINT.canvasZ + zOffset,
  };
}

// Convert a 3D world hit point on the painting plane back into normalized (u, v) in [0..1].
export function worldToPaintingUV(worldPos) {
  const u = clamp01((worldPos.x - GALLERY_ORIGIN.x) / GALLERY_PAINT.width + 0.5);
  const v = clamp01(0.5 - (worldPos.y - GALLERY_ORIGIN.y) / GALLERY_PAINT.height);
  return { u, v };
}

// Opening gallery walk-in push: physical 7-step human walk down the gallery hall (~3.35 m back)
// with realistic vertical footfall bob, lateral stride weight shift, and gentle pitch nod,
// decelerating smoothly onto GALLERY_READY_POSE (~70.4% view, slight 3/4 angle, NEVER full screen before touch).
export function galleryOpeningPose(progress = 1) {
  const p = clamp01(progress);
  const k = easeInOutCubic(p);
  const startZ = GALLERY_FILL_DIST * 4.75; // ~3.36 m back down the museum hall
  const startX = GALLERY_ORIGIN.x - 0.18;
  const startY = GALLERY_ORIGIN.y - 0.035;
  // 6-7 calm human footsteps that fade smoothly to 0 in the final 16% as the viewer comes to a halt before the canvas
  const strideEnv = Math.sin(Math.pow(p, 0.85) * Math.PI) * (1 - smoothStep01((p - 0.84) / 0.16));
  const stepPhase = p * Math.PI * 6.5;
  const stepBobY = Math.abs(Math.sin(stepPhase)) * 0.015 * strideEnv - 0.005 * strideEnv;
  const stepSwayX = Math.cos(stepPhase) * 0.012 * strideEnv;
  const stepPitchY = Math.sin(stepPhase * 2.0) * 0.007 * strideEnv;
  return {
    pos: [
      startX + (GALLERY_READY_POSE.pos[0] - startX) * k + stepSwayX,
      startY + (GALLERY_READY_POSE.pos[1] - startY) * k + stepBobY,
      startZ + (GALLERY_READY_POSE.pos[2] - startZ) * k,
    ],
    target: [
      GALLERY_READY_POSE.target[0] + stepSwayX * 0.35,
      GALLERY_READY_POSE.target[1] + stepPitchY,
      GALLERY_READY_POSE.target[2],
    ],
    fov: GALLERY_FOV,
  };
}

function smoothStep01(v) {
  const c = clamp01(v);
  return c * c * (3 - 2 * c);
}

// Subtle physical lean-in as the viewer reaches out to touch the canvas (1.00 m -> 0.80 m, keeping frame visible).
export function galleryTouchLeanPose(u = RETICLE_ANCHOR.u, v = RETICLE_ANCHOR.v, reachProgress = 1) {
  const k = easeInOutCubic(clamp01(reachProgress));
  const tw = galleryTouchWorld(u, v, 0);
  const leanZ = GALLERY_FILL_DIST * 1.14; // ~0.806 m — comfortable real arm's-length touch with frame edges still in view
  const dx = (tw.x - GALLERY_ORIGIN.x) * 0.22;
  const dy = (tw.y - GALLERY_ORIGIN.y) * 0.16;
  return {
    pos: [
      GALLERY_READY_POSE.pos[0] + (GALLERY_ORIGIN.x - 0.08 + dx - GALLERY_READY_POSE.pos[0]) * k,
      GALLERY_READY_POSE.pos[1] + (GALLERY_ORIGIN.y + dy - GALLERY_READY_POSE.pos[1]) * k,
      GALLERY_READY_POSE.pos[2] + (leanZ - GALLERY_READY_POSE.pos[2]) * k,
    ],
    target: [
      GALLERY_READY_POSE.target[0] + (dx * 0.55) * k,
      GALLERY_READY_POSE.target[1] + (dy * 0.55 - 0.01) * k,
      GALLERY_ORIGIN.z + GALLERY_PAINT.canvasZ,
    ],
    fov: GALLERY_FOV,
  };
}

// Pull-through camera motion during Task 24(3): spirals and accelerates forward from the touch-lean pose
// straight toward and THROUGH the swirling vortex of living oil-paint on the painting into the 3D sprint world.
export function galleryPullThroughPose(u = RETICLE_ANCHOR.u, v = RETICLE_ANCHOR.v, progress = 0) {
  const start = galleryTouchLeanPose(u, v, 1);
  const p = clamp01(progress);
  const k = easeInCubic(p);
  const tw = galleryTouchWorld(u, v, 0);
  const endZ = GALLERY_ORIGIN.z + GALLERY_PAINT.canvasZ + 0.03;
  // Subtle vortex pull-in spiral as the painting pulls the viewer through the living canvas
  const vortexEnv = Math.sin(p * Math.PI);
  const swirlX = Math.sin(p * Math.PI * 2.5) * 0.018 * vortexEnv;
  const swirlY = Math.cos(p * Math.PI * 2.5) * 0.012 * vortexEnv;
  return {
    pos: [
      start.pos[0] + (tw.x - start.pos[0]) * k * 0.92 + swirlX,
      start.pos[1] + (tw.y - start.pos[1]) * k * 0.92 + swirlY,
      start.pos[2] + (endZ - start.pos[2]) * k,
    ],
    target: [
      start.target[0] + (tw.x - start.target[0]) * k - swirlX * 0.4,
      start.target[1] + (tw.y - start.target[1]) * k - swirlY * 0.4,
      GALLERY_ORIGIN.z + GALLERY_PAINT.canvasZ - 0.42 * k,
    ],
    fov: GALLERY_FOV + 6 * k,
  };
}

// Ending gallery bookend pose: starts at the exact lean-in touch distance (as if the viewer never moved),
// then recoils sharply back onto GALLERY_READY_POSE (~70% framed view) as the right hand snatches back in shock.
export function galleryEndingPose(u = RETICLE_ANCHOR.u, v = RETICLE_ANCHOR.v, lift = 0) {
  const close = galleryTouchLeanPose(u, v, 1);
  const p = clamp01(lift);
  const k = 1 - Math.pow(1 - p, 2.6);
  const flinch = Math.sin(p * Math.PI) * 0.018;
  return {
    pos: [
      close.pos[0] + (GALLERY_READY_POSE.pos[0] - close.pos[0]) * k,
      close.pos[1] + (GALLERY_READY_POSE.pos[1] - close.pos[1]) * k + flinch * 0.4,
      close.pos[2] + (GALLERY_READY_POSE.pos[2] - close.pos[2]) * k + flinch,
    ],
    target: [
      close.target[0] + (GALLERY_READY_POSE.target[0] - close.target[0]) * k,
      close.target[1] + (GALLERY_READY_POSE.target[1] - close.target[1]) * k,
      GALLERY_ORIGIN.z + GALLERY_PAINT.canvasZ,
    ],
    fov: GALLERY_FOV,
  };
}

// Fast procedural 128x128 canvas weave + impasto brush-ridge normal map (zero network/image decode, < 1 ms).
function buildCanvasNormalTexture(size = 128) {
  const data = new Uint8Array(size * size * 4);
  const heightAt = (x, y) => {
    const u = (x / size) * Math.PI * 2;
    const v = (y / size) * Math.PI * 2;
    const weave = Math.sin(u * 26) * 0.28 + Math.sin(v * 26) * 0.28 + Math.sin((u + v) * 26) * 0.12;
    const stroke1 = Math.sin(u * 3 + v * 5 + Math.sin(u * 2) * 1.2) * 0.45;
    const stroke2 = Math.cos(u * 7 - v * 4 + Math.cos(v * 3) * 0.9) * 0.30;
    return weave + stroke1 + stroke2;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hL = heightAt((x - 1 + size) % size, y);
      const hR = heightAt((x + 1) % size, y);
      const hD = heightAt(x, (y - 1 + size) % size);
      const hU = heightAt(x, (y + 1) % size);
      const dx = (hR - hL) * 0.42;
      const dy = (hU - hD) * 0.42;
      const dz = 1.0;
      const inv = 1 / Math.hypot(dx, dy, dz);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(((-dx * inv) * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round(((-dy * inv) * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round(((dz * inv) * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(14.0, 8.0);
  tex.needsUpdate = true;
  return tex;
}

// Single shared D3D-safe 3D particle system for BOTH:
//  - opening 3D swirling oil-paint vortex eruption bursting OUT of the canvas (+Z toward viewer) around the fingertips, AND
//  - ending settling shimmer motes drifting gently back into the canvas around the fingertips.
function buildGalleryParticles(count = 420) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4); // [angle, radius, speed/phase, colorPick]
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (i * 1.6180339);
    const r = 0.012 + Math.pow(((i * 0.37) % 1), 0.65) * 0.28;
    const ph = (i * 0.73) % 1;
    const col = (i * 0.6180339) % 1;
    seed.set([a, r, ph, col], i * 4);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uOrigin: { value: new THREE.Vector3(0, 0, GALLERY_PAINT.canvasZ + 0.012) },
      uTime: { value: 0 },
      uBurst: { value: 0 },
      uShimmer: { value: 0 },
      uRes: { value: 720 },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uOrigin;
      uniform float uTime, uBurst, uShimmer, uRes;
      attribute vec4 aSeed;
      varying float vAlpha;
      varying float vTint;
      void main() {
        float act = max(uBurst, uShimmer);
        // Opening 3D swirling vortex eruption: spirals and accelerates OUT of canvas (+Z) enveloping the viewer
        float burstAge = clamp((uBurst - aSeed.z * 0.22) / 0.78, 0.0, 1.0);
        float vortexSpin = burstAge * burstAge * 4.2 * (aSeed.w > 0.5 ? 1.0 : -0.8);
        float ang = aSeed.x + uTime * (0.55 + aSeed.z * 0.65) + vortexSpin;
        float burstRad = aSeed.y * (0.18 + burstAge * 3.4);
        float burstZ = burstAge * (0.28 + aSeed.z * 1.15);
        vec3 burstPos = vec3(cos(ang) * burstRad, sin(ang) * burstRad * 0.82, burstZ);
        // Ending settling shimmer: gently orbits and settles back onto canvas
        float settle = mix(0.28, 1.0, uShimmer);
        float shimRad = aSeed.y * settle * (0.85 + 0.15 * sin(uTime * 2.2 + aSeed.z * 6.2831));
        vec3 shimPos = vec3(cos(ang) * shimRad, sin(ang) * shimRad * 0.85, (1.0 - settle) * 0.01 + aSeed.z * 0.03 * uShimmer);

        float isBurst = step(uShimmer, uBurst);
        vec3 p = uOrigin + mix(shimPos, burstPos, isBurst);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;

        float twinkle = 0.55 + 0.45 * sin(uTime * 5.2 + aSeed.z * 19.0);
        float burstFade = smoothstep(0.0, 0.10, burstAge) * (1.0 - smoothstep(0.75, 1.0, burstAge));
        float szBase = mix(0.010, 0.028, isBurst);
        gl_PointSize = clamp((szBase * projectionMatrix[1][1] * uRes) / max(0.10, -mv.z), 1.5, 36.0) * act;
        vAlpha = mix(uShimmer * twinkle * 0.85, burstFade * 0.98, isBurst);
        vTint = aSeed.w;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      varying float vTint;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float mask = smoothstep(0.5, 0.06, d);
        vec3 c1 = mix(vec3(0.98, 0.84, 0.50), vec3(0.36, 0.84, 0.62), smoothstep(0.0, 0.5, vTint));
        vec3 col = mix(c1, vec3(0.34, 0.66, 0.98), smoothstep(0.5, 1.0, vTint));
        gl_FragColor = vec4(col * mask, vAlpha * mask);
      }
    `,
  });

  const pts = new THREE.Points(geo, mat);
  pts.name = 'gallery-particles';
  pts.frustumCulled = false;
  pts.raycast = () => {};
  return { pts, geo, mat };
}

export function buildGallery(paintingUrl = OPENING_PAINTING_URL) {
  const root = new THREE.Group();
  root.name = 'gallery-room';
  root.position.set(GALLERY_ORIGIN.x, GALLERY_ORIGIN.y, GALLERY_ORIGIN.z);
  root.visible = false;

  const geometries = [];
  const materials = [];
  const textures = [];

  const pw = GALLERY_PAINT.width;
  const ph = GALLERY_PAINT.height;
  const cz = GALLERY_PAINT.canvasZ;

  // 1. Dim charcoal gallery wall plane (receives warm picture-light pool + natural radial falloff).
  const wallGeo = new THREE.PlaneGeometry(8, 5.5);
  const wallMat = new THREE.MeshLambertMaterial({ color: GALLERY_COLORS.wall });
  const wall = new THREE.Mesh(wallGeo, wallMat);
  wall.name = 'gallery-wall';
  wall.position.set(0, 0, -0.01);
  root.add(wall);
  geometries.push(wallGeo);
  materials.push(wallMat);

  // Subtle drop shadow behind the frame against the gallery wall.
  const shadowGeo = new THREE.PlaneGeometry(pw + 0.17, ph + 0.17);
  const shadowMat = new THREE.MeshBasicMaterial({ color: '#070605', transparent: true, opacity: 0.62, depthWrite: false });
  const shadow = new THREE.Mesh(shadowGeo, shadowMat);
  shadow.position.set(0.012, -0.016, -0.004);
  root.add(shadow);
  geometries.push(shadowGeo);
  materials.push(shadowMat);

  // 2. Stretched canvas body recessed 15 mm behind front paint surface so ripple troughs never clip through it.
  const stretchDepth = cz - 0.015;
  const stretchGeo = new THREE.BoxGeometry(pw + 0.008, ph + 0.008, stretchDepth);
  const stretchMat = new THREE.MeshLambertMaterial({ color: '#d8cfc0' });
  const stretcher = new THREE.Mesh(stretchGeo, stretchMat);
  stretcher.name = 'gallery-stretcher';
  stretcher.position.set(0, 0, stretchDepth * 0.5);
  root.add(stretcher);
  geometries.push(stretchGeo);
  materials.push(stretchMat);

  // 3. Moulded dark-wood museum frame: 3 stepped concentric profiles (outer walnut moulding, bevel cove, antique bronze slip).
  const outerMat = new THREE.MeshLambertMaterial({ color: GALLERY_COLORS.frameOuter });
  const bevelMat = new THREE.MeshLambertMaterial({ color: GALLERY_COLORS.frameBevel });
  const slipMat = new THREE.MeshStandardMaterial({ color: GALLERY_COLORS.bronzeSlip, roughness: 0.34, metalness: 0.65 });
  materials.push(outerMat, bevelMat, slipMat);

  const addFrameRing = (innerW, innerH, railW, depth, zCenter, matRef, tag) => {
    const hGeo = new THREE.BoxGeometry(innerW + railW * 2, railW, depth);
    const vGeo = new THREE.BoxGeometry(railW, innerH, depth);
    geometries.push(hGeo, vGeo);
    const top = new THREE.Mesh(hGeo, matRef);
    top.position.set(0, innerH * 0.5 + railW * 0.5, zCenter);
    const bot = new THREE.Mesh(hGeo, matRef);
    bot.position.set(0, -(innerH * 0.5 + railW * 0.5), zCenter);
    const lft = new THREE.Mesh(vGeo, matRef);
    lft.position.set(-(innerW * 0.5 + railW * 0.5), 0, zCenter);
    const rgt = new THREE.Mesh(vGeo, matRef);
    rgt.position.set(innerW * 0.5 + railW * 0.5, 0, zCenter);
    top.name = `${tag}-top`; bot.name = `${tag}-bot`; lft.name = `${tag}-left`; rgt.name = `${tag}-right`;
    root.add(top, bot, lft, rgt);
  };

  // Inner antique bronze/gilt slip hugging the canvas perimeter
  addFrameRing(pw, ph, 0.011, 0.042, 0.021, slipMat, 'frame-slip');
  // Middle bevelled walnut cove
  addFrameRing(pw + 0.022, ph + 0.022, 0.022, 0.052, 0.026, bevelMat, 'frame-bevel');
  // Outer proud dark-walnut moulded lip
  addFrameRing(pw + 0.066, ph + 0.066, 0.036, 0.064, 0.032, outerMat, 'frame-outer');

  // 4. Overhead antique-brass picture light fixture mounted cleanly above the frame.
  const lightGroup = new THREE.Group();
  lightGroup.name = 'gallery-picture-light';
  const brassMat = new THREE.MeshStandardMaterial({ color: GALLERY_COLORS.brassLight, roughness: 0.36, metalness: 0.72 });
  const hoodMat = new THREE.MeshLambertMaterial({ color: '#2b2015' });
  const bulbMat = new THREE.MeshBasicMaterial({ color: '#ffe3a8' });
  materials.push(brassMat, hoodMat, bulbMat);

  const plateGeo = new THREE.BoxGeometry(0.18, 0.036, 0.016);
  const armGeo = new THREE.CylinderGeometry(0.005, 0.005, 0.14, 8);
  armGeo.rotateX(Math.PI / 2);
  const shadeGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.36, 10, 1, false, 0, Math.PI);
  shadeGeo.rotateZ(Math.PI / 2);
  const bulbGeo = new THREE.BoxGeometry(0.32, 0.009, 0.012);
  geometries.push(plateGeo, armGeo, shadeGeo, bulbGeo);

  const plate = new THREE.Mesh(plateGeo, brassMat);
  plate.position.set(0, ph * 0.5 + 0.082, 0.0);
  const armL = new THREE.Mesh(armGeo, brassMat);
  armL.position.set(-0.06, ph * 0.5 + 0.084, 0.07);
  const armR = new THREE.Mesh(armGeo, brassMat);
  armR.position.set(0.06, ph * 0.5 + 0.084, 0.07);
  const shade = new THREE.Mesh(shadeGeo, hoodMat);
  shade.position.set(0, ph * 0.5 + 0.082, 0.14);
  shade.rotation.x = 0.42;
  const bulb = new THREE.Mesh(bulbGeo, bulbMat);
  bulb.position.set(0, ph * 0.5 + 0.074, 0.136);
  lightGroup.add(plate, armL, armR, shade, bulb);
  root.add(lightGroup);

  // 5. Front painted canvas surface: weave + impasto normal map, subtle varnish sheen, and liquid ripple/bleed shader!
  const normalTex = buildCanvasNormalTexture(128);
  textures.push(normalTex);

  const rippleUniforms = {
    uRippleUv: { value: new THREE.Vector2(RETICLE_ANCHOR.u, 1 - RETICLE_ANCHOR.v) },
    uRippleAge: { value: 0 },
    uRippleAmt: { value: 0 },
    uDissolve: { value: 0 },
    uMelt: { value: null },
    uMeltOn: { value: 0 },
  };

  let meltVideo = null;
  let meltPrimed = false;
  let meltTexRef = null;
  const paintGeo = new THREE.PlaneGeometry(pw, ph, 28, 16);
  const paintMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.40,
    metalness: 0.04,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(0.28, 0.28),
  });
  paintMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, rippleUniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uRippleUv;\nuniform float uRippleAge, uRippleAmt;\nvarying vec2 vPaintUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvPaintUv = uv;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec2 rpDelta = uv - uRippleUv;
        rpDelta.x *= 1.7778;
        float rpDist = length(rpDelta);
        float rpWave = sin(rpDist * 38.0 - uRippleAge * 14.0) * exp(-rpDist * 5.2);
        transformed.z += (rpWave * 0.55 + abs(rpWave) * 0.45) * 0.009 * uRippleAmt;
      `);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uRippleUv;\nuniform float uRippleAge, uRippleAmt, uDissolve, uMeltOn;\nuniform sampler2D uMelt;\nvarying vec2 vPaintUv;')
      .replace('#include <map_fragment>', `
        vec2 rDelta = vPaintUv - uRippleUv;
        vec2 rScaled = vec2(rDelta.x * 1.7778, rDelta.y);
        float rDist = length(rScaled);
        float rFront = max(0.02, uRippleAge * 0.55);
        float rRing = sin(rDist * 42.0 - uRippleAge * 15.0) * exp(-rDist * 5.8) * uRippleAmt;
        vec2 rDir = rDist > 0.001 ? rDelta / rDist : vec2(0.0);
        vec2 bleedUv = clamp(vMapUv + rDir * rRing * 0.028, 0.002, 0.998);
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, bleedUv);
          if (uMeltOn > 0.5) { // video textures stay sRGB-encoded in three r170: decode by hand to match the painting
            vec3 mv = texture2D(uMelt, bleedUv).rgb;
            sampledDiffuseColor = vec4(mix(pow(mv * 0.9478672986 + 0.0521327014, vec3(2.4)), mv * 0.0773993808, vec3(lessThanEqual(mv, vec3(0.04045)))), 1.0);
          }
          diffuseColor *= sampledDiffuseColor;
        #endif
        float bleedPool = smoothstep(rFront + 0.14, max(0.0, rFront - 0.18), rDist) * uRippleAmt;
        vec3 wetTint = mix(vec3(0.24, 0.58, 0.44), vec3(0.95, 0.78, 0.42), clamp(rRing * 4.0 + 0.5, 0.0, 1.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb * 0.82, wetTint, 0.28), bleedPool * 0.42 * (1.0 - uMeltOn));
        // Keep the actual painting pigments rich during pull-through (never wash the canvas out into flat beige fog!)
        float bloomEdge = smoothstep(uDissolve * 1.15, max(0.001, uDissolve * 1.15 - 0.28), rDist) * uDissolve;
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.18, 1.08, 0.92), bloomEdge * 0.45 * (1.0 - uMeltOn));
      `);
  };
  paintMat.customProgramCacheKey = () => 'sf-gallery-canvas-ripple-melt-v2';

  const paintMesh = new THREE.Mesh(paintGeo, paintMat);
  paintMesh.name = 'gallery-painting';
  paintMesh.position.set(0, 0, cz + 0.001);
  root.add(paintMesh);
  geometries.push(paintGeo);
  materials.push(paintMat);

  if (typeof document !== 'undefined') {
    const loader = new THREE.TextureLoader();
    const tex = loader.load(paintingUrl, (loaded) => {
      loaded.colorSpace = THREE.SRGBColorSpace;
      loaded.anisotropy = 4;
      loaded.needsUpdate = true;
      paintMat.needsUpdate = true;
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    paintMat.map = tex;
    textures.push(tex);
    // owner 2026-12-22: on the touch the painting's own paint melts and runs off the canvas (baked thin-film sim, 3.2 s;
    // frame 0 is the painting itself, the last frame is black).
    meltVideo = document.createElement('video');
    Object.assign(meltVideo, { src: 'textures/opening-melt.mp4', muted: true, playsInline: true, preload: 'auto' });
    meltVideo.load();
    const meltTex = new THREE.VideoTexture(meltVideo);
    meltTex.colorSpace = THREE.SRGBColorSpace;
    rippleUniforms.uMelt.value = meltTex;
    meltTexRef = meltTex;
    textures.push(meltTex);
  }

  // 6. Warm gallery picture spotlight (right at the overhead fixture) + soft dim fill.
  const spotTarget = new THREE.Object3D();
  spotTarget.position.set(0, -0.04, cz);
  root.add(spotTarget);

  const spot = new THREE.SpotLight(GALLERY_COLORS.spotLight, 0, 6.5, Math.PI * 0.36, 0.72, 1.4);
  spot.position.set(0, ph * 0.5 + 0.28, 0.75);
  spot.target = spotTarget;
  spot.castShadow = false;
  root.add(spot);

  const fill = new THREE.AmbientLight('#3d352e', 0);
  root.add(fill);

  // 7. 3D eruption burst + ending settling shimmer particles.
  const particles = buildGalleryParticles(420);
  root.add(particles.pts);
  geometries.push(particles.geo);
  materials.push(particles.mat);

  root.traverse((o) => {
    if (o.isMesh && o !== paintMesh) {
      o.userData.noTouch = true;
      o.raycast = () => {};
    }
  });

  // t = seconds into the melt, or < 0 for the plain painting
  const setMelt = (t) => {
    const v = meltVideo;
    if (!v || !(t >= 0)) {
      rippleUniforms.uMeltOn.value = 0;
      // prime the decoder once (play one frame, the next call pauses it back at 0) so the touch never hitches
      if (v && !meltPrimed && v.readyState >= 2) { meltPrimed = true; v.play().catch(() => {}); return; }
      if (v && !v.paused) { v.pause(); v.currentTime = 0; }
      return;
    }
    if (v.paused && !v.ended) { v.currentTime = Math.min(t, 3.1); v.play().catch(() => {}); }
    // let it play freely: re-seeking a playing video stutters it
    rippleUniforms.uMeltOn.value = v.readyState >= 2 ? 1 : 0;
  };
  const setActive = (
    active,
    {
      shimmerAmt = 0,
      burstAmt = 0,
      rippleAge = 0,
      rippleAmt = 0,
      dissolveAmt = 0,
      touchU = RETICLE_ANCHOR.u,
      touchV = RETICLE_ANCHOR.v,
      time = 0,
      resY = 720,
    } = {},
  ) => {
    root.visible = Boolean(active);
    spot.intensity = active ? 3.8 : 0;
    fill.intensity = active ? 0.52 : 0;
    rippleUniforms.uRippleUv.value.set(clamp01(touchU), 1 - clamp01(touchV));
    rippleUniforms.uRippleAge.value = Math.max(0, rippleAge);
    rippleUniforms.uRippleAmt.value = clamp01(rippleAmt);
    rippleUniforms.uDissolve.value = clamp01(dissolveAmt);

    const anyPts = active && (shimmerAmt > 0.005 || burstAmt > 0.005);
    particles.pts.visible = Boolean(anyPts);
    if (anyPts) {
      particles.mat.uniforms.uOrigin.value.set(
        (clamp01(touchU) - 0.5) * pw,
        (0.5 - clamp01(touchV)) * ph,
        cz + 0.012,
      );
      particles.mat.uniforms.uTime.value = time;
      particles.mat.uniforms.uBurst.value = clamp01(burstAmt);
      particles.mat.uniforms.uShimmer.value = clamp01(shimmerAmt);
      particles.mat.uniforms.uRes.value = resY;
    }
  };

  const dispose = () => {
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    textures.forEach((t) => t.dispose());
  };

  return {
    object: root,
    paintMesh,
    setActive,
    setMelt,
    getMeltTexture: () => meltTexRef,
    dispose,
  };
}
