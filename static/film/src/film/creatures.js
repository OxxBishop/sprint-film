import * as THREE from 'three';
import { STYLE, stylize } from './style';
import { makeGLTFLoader } from './gltf';

/**
 * Item 13 Part 2 (#7135949863): Model-agnostic instanced VAT creature renderer.
 * - One InstancedMesh draw call per species.
 * - Samples float16 RGBA16F VAT position & normal textures in the vertex shader using uv2.x (vertex index)
 *   and per-instance aPhaseSpeed (vec2(phaseOffset, speedMult)).
 * - Composes cleanly with stylize() so world grade, fog, backlit sun, and border wipes apply automatically.
 * - Supports per-species alienTint uniform: { hueShift (rad), satScale, emissiveColor [r,g,b], emissiveMask (0..1) }.
 * - Falls back cleanly to a lightweight procedural placeholder mesh (vertex-animated wing/body sway)
 *   when a species has no VAT asset yet or while/if loading fails.
 */

export const CREATURE_BUDGET = Object.freeze({
  MAX_EXTRA_TRIS_PER_WORLD: 25000,
  MAX_DRAWS_PER_WORLD: 8,
});

/** Build a lightweight procedural placeholder bird/glider geometry (12 tris, with uv2) until real GLBs land. */
export function buildPlaceholderCreatureGeometry(kind = 'glider') {
  const geo = new THREE.BufferGeometry();
  let verts;
  if (kind === 'walker') {
    // Stylized 10-tri alien quadruped/strider silhouette (body + crest + legs)
    verts = new Float32Array([
      // Body wedge (top/sides)
       0.9, 0.55,  0.0,  -0.7, 0.50, -0.35, -0.7, 0.50,  0.35,
       0.9, 0.55,  0.0,  -0.7, 0.50,  0.35,  0.0, 0.95,  0.0,
       0.9, 0.55,  0.0,   0.0, 0.95,  0.0,  -0.7, 0.50, -0.35,
      -0.7, 0.50, -0.35,  0.0, 0.95,  0.0,  -0.7, 0.50,  0.35,
      // Front legs
       0.45, 0.50, -0.22,  0.55, 0.0, -0.26,  0.25, 0.50, -0.22,
       0.45, 0.50,  0.22,  0.25, 0.50, 0.22,  0.55, 0.0,  0.26,
      // Rear legs
      -0.35, 0.50, -0.24, -0.45, 0.0, -0.28, -0.55, 0.50, -0.24,
      -0.35, 0.50,  0.24, -0.55, 0.50, 0.24, -0.45, 0.0,  0.28,
      // Tail crest
      -0.65, 0.52,  0.0,  -1.25, 0.72, -0.10, -1.25, 0.72, 0.10,
      // Head crest
       0.80, 0.58,  0.0,   1.25, 0.85,  0.0,   0.55, 0.80, 0.0,
    ]);
  } else {
    // Stylized 8-tri winged glider/bird (cambered inner + outer wing panels + fuselage + tail)
    verts = new Float32Array([
      // Left inner wing
       0.85, 0.06,  0.0,  -0.45, 0.02,  0.0,   0.10, 0.12, -0.75,
      // Left outer wing
       0.10, 0.12, -0.75, -0.45, 0.02,  0.0,  -0.25, 0.04, -1.55,
      // Right inner wing
       0.85, 0.06,  0.0,   0.10, 0.12,  0.75, -0.45, 0.02,  0.0,
      // Right outer wing
       0.10, 0.12,  0.75, -0.25, 0.04,  1.55, -0.45, 0.02,  0.0,
      // Fuselage dorsal ridge
       1.05, 0.02,  0.0,  -0.55, 0.00, -0.14,  0.05, 0.22,  0.0,
       1.05, 0.02,  0.0,   0.05, 0.22,  0.0,  -0.55, 0.00,  0.14,
      // Forked tail
      -0.45, 0.02,  0.0,  -1.15, 0.06, -0.38, -0.85, 0.02,  0.0,
      -0.45, 0.02,  0.0,  -0.85, 0.02,  0.0,  -1.15, 0.06,  0.38,
    ]);
  }

  const vCount = verts.length / 3;
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  const uvs = new Float32Array(vCount * 2);
  const uv2s = new Float32Array(vCount * 2);
  for (let i = 0; i < vCount; i++) {
    uvs[i * 2] = 0.5;
    uvs[i * 2 + 1] = 0.5;
    uv2s[i * 2] = (i + 0.5) / vCount;
    uv2s[i * 2 + 1] = i;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('uv2', new THREE.BufferAttribute(uv2s, 2));
  return geo;
}

/** Build THREE.DataTexture pair (posTex, normTex) from a VAT .bin ArrayBuffer + .vat.json metadata. */
export function createVatTextures(vatBinBuffer, meta) {
  const { vertexCount, frameCount, posOffsetBytes = 0, posLengthBytes, normOffsetBytes, normLengthBytes } = meta;
  const posHalf = new Uint16Array(vatBinBuffer, posOffsetBytes, (posLengthBytes || vertexCount * frameCount * 8) / 2);
  const normHalf = new Uint16Array(vatBinBuffer, normOffsetBytes ?? posHalf.byteLength, (normLengthBytes || vertexCount * frameCount * 8) / 2);

  const makeTex = (data) => {
    const tex = new THREE.DataTexture(data, vertexCount, frameCount, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    posTex: makeTex(posHalf),
    normTex: makeTex(normHalf),
    meta,
    dispose() {
      this.posTex.dispose();
      this.normTex.dispose();
    },
  };
}

/** Load a baked VAT asset triple (<base>.base.glb, <base>.vat.bin, <base>.vat.json) via fetch + GLTFLoader. */
export async function loadVatAsset(modelBasePath) {
  const [metaRes, binRes] = await Promise.all([
    fetch(`${modelBasePath}.vat.json`),
    fetch(`${modelBasePath}.vat.bin`),
  ]);
  if (!metaRes.ok || !binRes.ok) {
    throw new Error(`VAT asset unavailable at ${modelBasePath} (${metaRes.status}/${binRes.status})`);
  }
  const [meta, vatBin] = await Promise.all([metaRes.json(), binRes.arrayBuffer()]);
  const loader = makeGLTFLoader();
  const gltf = await loader.loadAsync(`${modelBasePath}.base.glb`);
  let geometry = null;
  let map = null;
  gltf.scene.traverse((o) => {
    if (!geometry && o.isMesh && o.geometry) {
      geometry = o.geometry.clone();
      map = o.material?.map || null;
    }
  });
  if (!geometry) throw new Error(`No mesh found in ${modelBasePath}.base.glb`);
  const vat = createVatTextures(vatBin, meta);
  return { geometry, map, vat, meta };
}

/**
 * Create a stylized creature material that supports:
 * - GPU VAT playback (when vatTextures provided) OR procedural vertex flap/bob fallback
 * - Per-instance aPhaseSpeed (vec2(phaseOffset, speedMult))
 * - Per-species alienTint uniform (hueShift, satScale, emissiveColor, emissiveMask)
 * - Full stylize() world grade, fog, backlit sun, and border transitions
 */
export function createCreatureMaterial({
  color = '#6b8c7a',
  map = null,
  worldId = -1,
  vat = null,
  vatB = null,
  proceduralKind = 'glider',
  alienTint = null,
  doubleSide = true,
} = {}) {
  const baseMat = new THREE.MeshLambertMaterial({
    color,
    map,
    side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
  });

  const tint = {
    hueShift: Number(alienTint?.hueShift ?? 0),
    satScale: Number(alienTint?.satScale ?? 1.0),
    emissiveColor: new THREE.Color(...(alienTint?.emissiveColor ?? [0.2, 0.9, 0.75])),
    emissiveMask: Number(alienTint?.emissiveMask ?? 0.0),
  };

  const hasVat = Boolean(vat?.posTex && vat?.normTex && vat?.meta);
  const hasVatB = hasVat && Boolean(vatB?.posTex && vatB?.normTex && vatB?.meta);
  const creatureUniforms = {
    uVatPos: { value: hasVat ? vat.posTex : null },
    uVatNorm: { value: hasVat ? vat.normTex : null },
    uVatDuration: { value: hasVat ? Math.max(vat.meta.duration || 1.0, 0.05) : 1.0 },
    uVatFrames: { value: hasVat ? Math.max(vat.meta.frameCount || 1, 1) : 1.0 },
    uVatPosB: { value: hasVatB ? vatB.posTex : null },
    uVatNormB: { value: hasVatB ? vatB.normTex : null },
    uVatDurationB: { value: hasVatB ? Math.max(vatB.meta.duration || 1.0, 0.05) : 1.0 },
    uVatFramesB: { value: hasVatB ? Math.max(vatB.meta.frameCount || 1, 1) : 1.0 },
    uAlienTint: { value: new THREE.Vector4(tint.hueShift, tint.satScale, tint.emissiveMask, 0) },
    uAlienEmissive: { value: tint.emissiveColor },
  };

  const styled = stylize(baseMat, null, { worldId });
  const prevCompile = styled.onBeforeCompile;
  const prevKey = styled.customProgramCacheKey;

  styled.onBeforeCompile = (sh, renderer) => {
    prevCompile?.(sh, renderer);
    Object.assign(sh.uniforms, STYLE, creatureUniforms);

    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec2 aPhaseSpeed;
        ${hasVat ? `
        #ifndef USE_UV2
        attribute vec2 uv2;
        #endif
        uniform sampler2D uVatPos;
        uniform sampler2D uVatNorm;
        uniform float uVatDuration;
        uniform float uVatFrames;
        ${hasVatB ? `
        attribute float aClipBlend;
        uniform sampler2D uVatPosB;
        uniform sampler2D uVatNormB;
        uniform float uVatDurationB;
        uniform float uVatFramesB;
        ` : ''}
        ` : ''}`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        ${hasVat ? `
        {
          float sfVatT = fract((uTime * max(aPhaseSpeed.y, 0.05)) / max(uVatDuration, 0.05) + aPhaseSpeed.x);
          float sfVatV = (sfVatT * max(uVatFrames - 1.0, 0.0) + 0.5) / max(uVatFrames, 1.0);
          vec3 sfVatN = texture2D(uVatNorm, vec2(uv2.x, sfVatV)).xyz;
          ${hasVatB ? `
          float sfVatTB = fract((uTime * max(aPhaseSpeed.y, 0.05)) / max(uVatDurationB, 0.05) + aPhaseSpeed.x);
          float sfVatVB = (sfVatTB * max(uVatFramesB - 1.0, 0.0) + 0.5) / max(uVatFramesB, 1.0);
          vec3 sfVatNB = texture2D(uVatNormB, vec2(uv2.x, sfVatVB)).xyz;
          sfVatN = mix(sfVatN, sfVatNB, clamp(aClipBlend, 0.0, 1.0));
          ` : ''}
          if (dot(sfVatN, sfVatN) > 1e-4) objectNormal = normalize(sfVatN);
        }
        ` : ''}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        ${hasVat ? `
        {
          float sfVatT = fract((uTime * max(aPhaseSpeed.y, 0.05)) / max(uVatDuration, 0.05) + aPhaseSpeed.x);
          float sfVatV = (sfVatT * max(uVatFrames - 1.0, 0.0) + 0.5) / max(uVatFrames, 1.0);
          vec3 sfVatP = texture2D(uVatPos, vec2(uv2.x, sfVatV)).xyz;
          ${hasVatB ? `
          float sfVatTB = fract((uTime * max(aPhaseSpeed.y, 0.05)) / max(uVatDurationB, 0.05) + aPhaseSpeed.x);
          float sfVatVB = (sfVatTB * max(uVatFramesB - 1.0, 0.0) + 0.5) / max(uVatFramesB, 1.0);
          vec3 sfVatPB = texture2D(uVatPosB, vec2(uv2.x, sfVatVB)).xyz;
          sfVatP = mix(sfVatP, sfVatPB, clamp(aClipBlend, 0.0, 1.0));
          ` : ''}
          transformed = sfVatP;
        }
        ` : (proceduralKind === 'walker' ? `
        {
          float sfStep = sin(uTime * 6.5 * max(aPhaseSpeed.y, 0.1) + aPhaseSpeed.x * 6.28318);
          float sfLegMask = 1.0 - smoothstep(0.05, 0.45, transformed.y);
          transformed.x += sfStep * sfLegMask * sign(transformed.z + 0.001) * 0.22;
          transformed.y += abs(sfStep) * 0.06 * (1.0 - sfLegMask);
        }
        ` : `
        {
          float sfWing = abs(transformed.z);
          float sfFlap = sin(uTime * 7.8 * max(aPhaseSpeed.y, 0.1) + aPhaseSpeed.x * 6.28318) * sfWing * 0.58;
          transformed.y += sfFlap;
        }
        `)}`,
      );

    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec4 uAlienTint;
        uniform vec3 uAlienEmissive;
        vec3 sfHueShift(vec3 col, float angle, float satScale) {
          float c = cos(angle), s = sin(angle);
          vec3 k = vec3(0.57735);
          vec3 rot = col * c + cross(k, col) * s + k * dot(k, col) * (1.0 - c);
          float l = dot(rot, vec3(0.299, 0.587, 0.114));
          return max(mix(vec3(l), rot, satScale), 0.0);
        }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        if (abs(uAlienTint.x) > 0.001 || abs(uAlienTint.y - 1.0) > 0.001) {
          diffuseColor.rgb = toLin(sfHueShift(toDisp(diffuseColor.rgb), uAlienTint.x, uAlienTint.y));
        }
        if (uAlienTint.z > 0.001) {
          totalEmissiveRadiance += uAlienEmissive * uAlienTint.z;
        }`,
      );
  };

  styled.customProgramCacheKey = () =>
    `${prevKey ? prevKey() : 'sf-style'}-${hasVat ? (hasVatB ? 'vat2' : 'vat') : `proc-${proceduralKind}`}-alien`;
  styled.userData.creatureUniforms = creatureUniforms;
  styled.userData.hasVat = hasVat;
  styled.userData.hasVatB = hasVatB;
  return styled;
}

export function countGeometryTris(geometry) {
  if (!geometry) return 0;
  if (geometry.index) return Math.floor(geometry.index.count / 3);
  const pos = geometry.attributes?.position;
  return pos ? Math.floor(pos.count / 3) : 0;
}

/**
 * Create a single-draw-call instanced creature species mesh.
 * Attaches per-instance `aPhaseSpeed` InstancedBufferAttribute (phase in [0,1), speed multiplier).
 */
export function createCreatureSpecies({
  id = 'species',
  name = null,
  count = 16,
  scale = 1.0,
  world = -1,
  layer = 'mid',
  color = '#6b8c7a',
  alienTint = null,
  proceduralKind = 'glider',
  geometry = null,
  map = null,
  vat = null,
  seed = 101,
} = {}) {
  const safeCount = Math.max(1, Math.floor(count));
  const geo = (geometry ? geometry.clone() : buildPlaceholderCreatureGeometry(proceduralKind));
  const phaseSpeed = new Float32Array(safeCount * 2);
  let s = seed | 0 || 101;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < safeCount; i++) {
    phaseSpeed[i * 2] = rnd();
    phaseSpeed[i * 2 + 1] = 0.85 + rnd() * 0.30;
  }
  const clipBlends = new Float32Array(safeCount);
  geo.setAttribute('aPhaseSpeed', new THREE.InstancedBufferAttribute(phaseSpeed, 2));
  geo.setAttribute('aClipBlend', new THREE.InstancedBufferAttribute(clipBlends, 1));

  const mat = createCreatureMaterial({
    color,
    map,
    worldId: world,
    vat,
    proceduralKind,
    alienTint,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, safeCount);
  mesh.name = name || `creature-${id}`;
  mesh.frustumCulled = false;
  mesh.userData.speciesId = id;
  mesh.userData.worldId = world;
  mesh.userData.layer = layer;
  mesh.userData.baseScale = scale;
  mesh.userData.triCountPerInstance = countGeometryTris(geo);
  mesh.userData.totalTris = mesh.userData.triCountPerInstance * safeCount;

  const idMat = new THREE.Matrix4();
  for (let i = 0; i < safeCount; i++) mesh.setMatrixAt(i, idMat);
  mesh.instanceMatrix.needsUpdate = true;

  let activeVat = vat;
  let activeVatB = null;

  return {
    id,
    world,
    layer,
    count: safeCount,
    scale,
    mesh,
    material: mat,
    triCountPerInstance: mesh.userData.triCountPerInstance,
    totalTris: mesh.userData.totalTris,
    draws: 1,
    setAlienTint({ hueShift, satScale, emissiveColor, emissiveMask } = {}) {
      const u = this.material.userData.creatureUniforms;
      if (!u) return;
      if (Number.isFinite(hueShift)) u.uAlienTint.value.x = hueShift;
      if (Number.isFinite(satScale)) u.uAlienTint.value.y = satScale;
      if (Number.isFinite(emissiveMask)) u.uAlienTint.value.z = emissiveMask;
      if (emissiveColor) u.uAlienEmissive.value.set(...emissiveColor);
    },
    swapVatAsset({ geometry: newGeo, map: newMap, vat: newVat, vatB: newVatB = null }) {
      const nextGeo = newGeo.clone();
      nextGeo.setAttribute('aPhaseSpeed', new THREE.InstancedBufferAttribute(phaseSpeed, 2));
      nextGeo.setAttribute('aClipBlend', new THREE.InstancedBufferAttribute(clipBlends, 1));
      const nextMat = createCreatureMaterial({
        color,
        map: newMap,
        worldId: world,
        vat: newVat,
        vatB: newVatB,
        proceduralKind,
        alienTint,
      });
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.geometry = nextGeo;
      mesh.material = nextMat;
      mesh.userData.triCountPerInstance = countGeometryTris(nextGeo);
      mesh.userData.totalTris = mesh.userData.triCountPerInstance * safeCount;
      activeVat = newVat;
      activeVatB = newVatB;
      this.material = nextMat;
      this.triCountPerInstance = mesh.userData.triCountPerInstance;
      this.totalTris = mesh.userData.totalTris;
    },
    dispose() {
      mesh.geometry.dispose();
      mesh.material.dispose();
      activeVat?.dispose?.();
      activeVatB?.dispose?.();
    },
  };
}

/**
 * Item 13 Part 4 (#7135949863): Budget guard per world.
 * Enforces <= 25,000 extra tris and <= 8 draws per world; logs a warning if exceeded.
 */
export function evaluateCreatureBudget(speciesList, {
  maxTris = CREATURE_BUDGET.MAX_EXTRA_TRIS_PER_WORLD,
  maxDraws = CREATURE_BUDGET.MAX_DRAWS_PER_WORLD,
  warn = console.warn,
} = {}) {
  const byWorld = new Map();
  for (const sp of speciesList) {
    const w = Number.isInteger(sp.world) ? sp.world : -1;
    if (!byWorld.has(w)) byWorld.set(w, { world: w, tris: 0, draws: 0, species: [] });
    const entry = byWorld.get(w);
    entry.tris += sp.totalTris ?? 0;
    entry.draws += sp.draws ?? 1;
    entry.species.push(sp.id);
  }

  // Global species (world === -1) contribute to every specific world's active budget
  const globalEntry = byWorld.get(-1) || { tris: 0, draws: 0, species: [] };
  const warnings = [];
  const report = {};

  const worldKeys = [...byWorld.keys()].filter((k) => k >= 0);
  if (worldKeys.length === 0 && globalEntry.draws > 0) worldKeys.push(-1);

  for (const w of worldKeys) {
    const e = byWorld.get(w);
    const tris = w >= 0 ? e.tris + globalEntry.tris : e.tris;
    const draws = w >= 0 ? e.draws + globalEntry.draws : e.draws;
    const withinBudget = tris <= maxTris && draws <= maxDraws;
    report[w] = { tris, draws, withinBudget, species: [...e.species, ...(w >= 0 ? globalEntry.species : [])] };
    if (tris > maxTris) {
      const msg = `[creatures] World ${w} exceeds tri budget: ${tris} > ${maxTris} extra tris`;
      warnings.push(msg);
      warn?.(msg);
    }
    if (draws > maxDraws) {
      const msg = `[creatures] World ${w} exceeds draw budget: ${draws} > ${maxDraws} draws`;
      warnings.push(msg);
      warn?.(msg);
    }
  }

  return {
    withinBudget: warnings.length === 0,
    warnings,
    byWorld: report,
  };
}
