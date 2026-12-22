import * as THREE from 'three';
import { LOOK, STYLE } from './style';

/**
 * 1950s Theatrical Cartoon Gouache WebGL Toon Path (#7159889889, #7162090602).
 * Behind `?toon=off` (enabled by default).
 *
 * Components:
 * 1. Flat 3-band toon ramp material from baked lightmap (warm light, base mid, cool violet shadow — never grey/black, no fog).
 * 2. Single-draw inverted-hull outline ShaderMaterial (BackSide, depthWrite: true, dark indigo #1A1030, smoothed normal push + screen-width clamp).
 * 3. Unlit banded cobalt-indigo sky dome + 8 alpha-tested cream swirl cloud cards (depthWrite: false, 2 draws total).
 *
 * Base mesh budget: <= 70,000 tris (hull doubles geometry to <= 140,000 tris).
 * Post Sobel is intentionally NOT built per #7159889889.
 */

export const LOONEY_PALETTE = Object.freeze({
  skyZenith: '#1B2A8C',
  skyMid: '#2E49B8',
  skyHorizon: '#6FA8E8',
  cloudSwirl: '#F6E7BE',
  sandLight: '#F2A23A',
  sandMid: '#D9731F',
  sandShadow: '#8A3F2A',
  scrubLight: '#14535A',
  scrubShadow: '#0C3B45',
  mesaNear: '#A58BD0',
  mesaFar: '#4E3880',
  lanternCore: '#FFE9A0',
  lanternGlow: '#FFB347',
  ink: '#1A1030',
});

export const LOONEY_BUDGET = Object.freeze({
  MAX_BASE_TRIS: 70000,
  MAX_TOTAL_TRIS_WITH_HULL: 140000,
  SWIRL_CARD_COUNT: 8,
});

/**
 * 1) Flat 3-band toon ramp material from baked UV1 lightmap (or N·L fallback when lightMap is null).
 * Depth comes from painted value layers, NOT fog (fog: false).
 */
export function createLooneyToonMaterial({
  map = null,
  lightMap = null,
  baseColor = LOONEY_PALETTE.sandMid,
  shadowColor = LOONEY_PALETTE.mesaFar,
  lightColor = LOONEY_PALETTE.lanternCore,
  bandEdge0 = 0.34,
  bandEdge1 = 0.68,
  bandSmooth = 0.02,
  side = THREE.FrontSide,
} = {}) {
  const uniforms = {
    uMap: { value: map },
    uHasMap: { value: map ? 1.0 : 0.0 },
    uLightMap: { value: lightMap },
    uHasLightMap: { value: lightMap ? 1.0 : 0.0 },
    uBaseColor: { value: new THREE.Color(baseColor) },
    uShadowColor: { value: new THREE.Color(shadowColor) },
    uLightColor: { value: new THREE.Color(lightColor) },
    uBandParams: { value: new THREE.Vector3(bandEdge0, bandEdge1, Math.max(0.002, bandSmooth)) },
    uSunDir: { value: new THREE.Vector3(0.76, 0.22, -0.61).normalize() },
    uTime: STYLE.uTime,
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    side,
    fog: false,
    toneMapped: false,
    vertexShader: /* glsl */ `
      #ifdef USE_UV1
      attribute vec2 uv1;
      #endif
      varying vec2 vUv;
      varying vec2 vUv1;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        #ifdef USE_UV1
          vUv1 = uv1;
        #else
          vUv1 = uv;
        #endif
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform sampler2D uLightMap;
      uniform float uHasLightMap;
      uniform vec3 uBaseColor;
      uniform vec3 uShadowColor;
      uniform vec3 uLightColor;
      uniform vec3 uBandParams;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec2 vUv1;
      varying vec3 vWorldNormal;

      void main() {
        vec3 albedo = uBaseColor;
        if (uHasMap > 0.5) {
          albedo *= texture2D(uMap, vUv).rgb;
        }
        float l = 0.5;
        if (uHasLightMap > 0.5) {
          vec3 lm = texture2D(uLightMap, vUv1).rgb;
          l = dot(lm, vec3(0.299, 0.587, 0.114));
        } else {
          l = clamp(dot(normalize(vWorldNormal), uSunDir) * 0.5 + 0.5, 0.0, 1.0);
        }
        // Crisp 3-band toon ramp with 0.02 antialiased smoothstep edges (never muddy/grey)
        float w = uBandParams.z;
        float b1 = smoothstep(uBandParams.x - w, uBandParams.x + w, l);
        float b2 = smoothstep(uBandParams.y - w, uBandParams.y + w, l);

        // Band 0 = cool violet-shifted shadow, Band 1 = painted mid, Band 2 = warm sunlit highlight
        vec3 shCol = mix(albedo * 0.55, albedo * uShadowColor * 1.45, 0.65);
        vec3 hiCol = mix(albedo * 1.15, albedo * uLightColor * 1.18, 0.45);
        vec3 col = mix(shCol, albedo, b1);
        col = mix(col, hiCol, b2);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  mat.userData.isLooneyToon = true;
  return mat;
}

/**
 * 2) Inverted-hull outline material (1 extra draw for a merged hull mesh).
 * Uses smoothed normal attribute (`aSmoothNormal` if exported by Blender, else `normal`),
 * dark indigo ink (#1A1030), BackSide, depthWrite: true, and screen-width clamping so lines
 * stay uniform and never crack or pop with distance.
 */
export function createLooneyHullMaterial({
  inkColor = LOONEY_PALETTE.ink,
  thickness = 0.18,
  minWorldWidth = 0.06,
  maxWorldWidth = 0.72,
  screenScale = 0.0022,
  useSmoothNormalAttr = false,
} = {}) {
  const uniforms = {
    uInkColor: { value: new THREE.Color(inkColor) },
    uThickness: { value: thickness },
    uClamp: { value: new THREE.Vector3(minWorldWidth, maxWorldWidth, screenScale) },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: true,
    depthTest: true,
    fog: false,
    toneMapped: false,
    vertexShader: /* glsl */ `
      ${useSmoothNormalAttr ? 'attribute vec3 aSmoothNormal;' : ''}
      uniform float uThickness;
      uniform vec3 uClamp;
      void main() {
        vec3 n = normalize(${useSmoothNormalAttr ? 'aSmoothNormal' : 'normal'});
        vec4 clipBase = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        // Scale outline width with clip.w for consistent screen-space weight, clamped in world units
        float distWidth = clamp(clipBase.w * uClamp.z, uClamp.x, uClamp.y);
        float push = uThickness * (distWidth / max(uClamp.x, 0.01)) * 0.35;
        push = clamp(push, uClamp.x, uClamp.y);
        vec3 expanded = position + n * push;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(expanded, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uInkColor;
      void main() {
        gl_FragColor = vec4(uInkColor, 1.0);
      }
    `,
  });

  mat.userData.isLooneyHull = true;
  return mat;
}

/** Generate a procedural alpha-tested cream swirl cloud card texture (256x128 RGBA DataTexture). */
function createSwirlCloudTexture() {
  const w = 256;
  const h = 128;
  const data = new Uint8Array(w * h * 4);
  const cream = new THREE.Color(LOONEY_PALETTE.cloudSwirl);
  const rC = Math.round(cream.r * 255);
  const gC = Math.round(cream.g * 255);
  const bC = Math.round(cream.b * 255);

  for (let y = 0; y < h; y++) {
    const v = (y / (h - 1)) * 2 - 1; // -1..1
    for (let x = 0; x < w; x++) {
      const u = (x / (w - 1)) * 2 - 1; // -1..1
      // Stylized Noble/Jones graphic spiral ribbon: main sweeping S-ribbon + curled tail lobe
      const ribbonY = Math.sin(u * 2.4) * 0.32 + u * 0.12;
      const distRibbon = Math.abs(v - ribbonY);
      const taper = Math.max(0, 1.0 - Math.abs(u) * 0.92);
      const mainRibbon = distRibbon < (0.14 + 0.16 * taper) && Math.abs(u) < 0.94;

      // Graphic curl at left/right tips
      const dx1 = u + 0.56, dy1 = v - 0.18;
      const r1 = Math.hypot(dx1, dy1);
      const ang1 = Math.atan2(dy1, dx1);
      const curl1 = r1 < 0.36 && Math.abs(r1 - (0.18 + 0.04 * Math.sin(ang1 * 2.0))) < 0.095;

      const dx2 = u - 0.48, dy2 = v + 0.16;
      const r2 = Math.hypot(dx2, dy2);
      const curl2 = r2 < 0.28 && r2 > 0.10;

      const inside = mainRibbon || curl1 || curl2;
      const idx = (y * w + x) * 4;
      data[idx] = rC;
      data[idx + 1] = gC;
      data[idx + 2] = bC;
      data[idx + 3] = inside ? 255 : 0;
    }
  }

  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 3) Build the Looney banded cobalt-indigo sky dome + 8 alpha-tested cream swirl cloud cards.
 * Unlit, fog: false, depthWrite: false, renderOrder first (<= 2 draw calls total).
 */
export function buildLooneySky({ swirlCount = LOONEY_BUDGET.SWIRL_CARD_COUNT } = {}) {
  const group = new THREE.Group();
  group.name = 'looney-toon-sky';
  group.userData.worldId = LOOK.LOONEY;
  group.userData.noTouch = true;

  // 1) Banded 3-stop gradient dome (#1B2A8C -> #2E49B8 -> #6FA8E8)
  const domeGeo = new THREE.SphereGeometry(2200, 24, 14);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    uniforms: {
      uZenith: { value: new THREE.Color(LOONEY_PALETTE.skyZenith) },
      uMid: { value: new THREE.Color(LOONEY_PALETTE.skyMid) },
      uHorizon: { value: new THREE.Color(LOONEY_PALETTE.skyHorizon) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith;
      uniform vec3 uMid;
      uniform vec3 uHorizon;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y, 0.0, 1.0);
        // Graphic desert canyon banded sky steps with crisp antialiased edges
        float b1 = smoothstep(0.14, 0.17, h);
        float b2 = smoothstep(0.42, 0.46, h);
        vec3 col = mix(uHorizon, uMid, b1);
        col = mix(col, uZenith, b2);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.name = 'looney-sky-dome';
  dome.renderOrder = -10;
  dome.frustumCulled = false;
  dome.userData.noTouch = true;
  group.add(dome);

  // 2) 6-10 cream swirl cloud cards (#F6E7BE), single InstancedMesh draw, alpha-tested (no blend sorting)
  const count = Math.max(6, Math.min(10, Math.floor(swirlCount)));
  const swirlTex = createSwirlCloudTexture();
  const cardGeo = new THREE.PlaneGeometry(1, 0.5);
  const cardMat = new THREE.MeshBasicMaterial({
    map: swirlTex,
    color: '#ffffff',
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  // GPU-side swirl-card drift (0 extra draws, gated by STYLE.uAmbient / ?ambient=off)
  cardMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = STYLE.uTime;
    sh.uniforms.uAmbient = STYLE.uAmbient;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime, uAmbient;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float swPh = float(gl_InstanceID) * 1.73;
          float swT = uTime * uAmbient;
          transformed.x += sin(swT * 0.14 + swPh) * 0.12;
          transformed.y += cos(swT * 0.19 + swPh * 1.3) * 0.05;
        }`);
  };
  cardMat.customProgramCacheKey = () => 'looney-swirl-drift';

  const swirls = new THREE.InstancedMesh(cardGeo, cardMat, count);
  swirls.name = 'looney-sky-swirls';
  swirls.renderOrder = -9;
  swirls.frustumCulled = false;
  swirls.userData.noTouch = true;

  const dummy = new THREE.Object3D();
  const radius = 1650;
  for (let i = 0; i < count; i++) {
    const u = (i + 0.5) / count;
    // Concentrate swirls across the forward/side Looney sky arc
    const az = -Math.PI * 0.65 + u * Math.PI * 1.3;
    const elev = 0.16 + ((i * 37) % 100) / 100 * 0.28;
    const x = Math.cos(az) * Math.cos(elev) * radius;
    const y = Math.sin(elev) * radius + 120;
    const z = Math.sin(az) * Math.cos(elev) * radius;
    dummy.position.set(x, y, z);
    dummy.lookAt(0, y * 0.6, 0);
    dummy.rotation.z += ((i % 2 === 0 ? 1 : -1) * 0.08);
    const s = 380 + (i % 3) * 140;
    dummy.scale.set(s, s, 1);
    dummy.updateMatrix();
    swirls.setMatrixAt(i, dummy.matrix);
  }
  swirls.instanceMatrix.needsUpdate = true;
  group.add(swirls);

  group.visible = false;

  return {
    object: group,
    dome,
    swirls,
    draws: 2,
    setVisible(visible, centerX = 0) {
      group.visible = Boolean(visible);
      if (visible) group.position.set(centerX, 0, 0);
    },
    dispose() {
      domeGeo.dispose();
      domeMat.dispose();
      cardGeo.dispose();
      cardMat.dispose();
      swirlTex.dispose();
    },
  };
}

/**
 * Upgrade a loaded Looney diorama GLB root to the toon + merged inverted-hull shader path.
 * - Meshes named `*_HULL` / `ENV_HULL` get `createLooneyHullMaterial` (1 draw, BackSide, #1A1030).
 * - Other opaque meshes get `createLooneyToonMaterial` (3-band ramp from baked lightMap, fog: false).
 * - Returns triangle budget diagnostics (`baseTris`, `hullTris`, `withinBudget`).
 */
export function applyLooneyToonMaterials(root, { enabled = true } = {}) {
  let baseTris = 0;
  let hullTris = 0;
  let toonMeshes = 0;
  let hullMeshes = 0;

  if (!root || !enabled) {
    return { baseTris, hullTris, toonMeshes, hullMeshes, withinBudget: true };
  }

  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    const tris = g.index ? Math.floor(g.index.count / 3) : Math.floor((g.attributes?.position?.count || 0) / 3);
    const isHull = /hull|outline/i.test(o.name || '');

    if (isHull) {
      hullTris += tris;
      hullMeshes++;
      const hasSmooth = Boolean(g.attributes?.aSmoothNormal);
      o.material = createLooneyHullMaterial({ useSmoothNormalAttr: hasSmooth });
    } else {
      baseTris += tris;
      toonMeshes++;
      const prev = o.material;
      o.material = createLooneyToonMaterial({
        map: prev?.map || null,
        lightMap: prev?.lightMap || null,
        baseColor: prev?.color || LOONEY_PALETTE.sandMid,
      });
    }
  });

  return {
    baseTris,
    hullTris,
    toonMeshes,
    hullMeshes,
    withinBudget: baseTris <= LOONEY_BUDGET.MAX_BASE_TRIS,
  };
}
