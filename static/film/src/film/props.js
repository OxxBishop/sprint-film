import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeGLTFLoader } from './gltf';
import { LOOK, stylize } from './style';
import { borders, X0, X1 } from './timeline';
import { buildLushMeadow } from './arrival';

// Each world is a place with its own landscape, set along its stretch of the path. Every prop is a
// normal styled object (with aoMap preserved), instanced and distance-culled:
//   plan (pencil+watercolour): tiled Blender aqueduct run alongside path + rolling sap-green hills
//   flow (lush): high arching valley forest (|z| >= 195), leafy left bough tips & culled meadow
//   blocker (anime): Blender faceted crystal clusters (left lane + midground crystal fields)
//   scope creep (graphic desert canyon): Blender saguaros (left lane + scattered) & layered mesas/buttes (x1.5-3)
//   crunch (Van Gogh): Blender flame cypresses (left lane + x2-4 groves) & rolling starry hills (cleared before dawn/arrival)
// Composed in 3 layers from the cantilever shell-rim seat ([-8, 34, -52], yaw 1 deg left of +X):
//   - FOREGROUND touchable left lane (z = -64..-78, sparse 1-3 in view or tiled open-arch aqueduct)
//   - MIDGROUND world character at 150-400+ units
//   - BACKGROUND open sky, horizon, landmarks, and cathedral ahead (>= 45% sky/deep distance)

let seed = 97;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const mat = (color, opts) => stylize(new THREE.MeshStandardMaterial({ color, roughness: 1, flatShading: true }), null, opts);

export const CULL_DIST = 560;
export const GROUND_CULL_DIST = 340;
export const HERO_LOD_DIST = 215;
const CHUNK_WIDTH = 110;

// Data-driven per-world left-lane GLB prop registry (Task 18-19: Blender-built props in models/props/).
// Scales match the 105u behemoth & y=34 cantilever balcony: crystals x2.5, cypresses x3, saguaros ~38-42m tall.
export const LANE_PROPS = {
  [LOOK.PENCIL]: [
    { url: 'models/props/aqueduct_bay_tiered.glb', scale: 1.0, tiled: true, tileStep: 24, yOffset: -0.5, z: -68 },
  ],
  [LOOK.DAWN]: [
    { url: 'models/props/aeolian_wind_harp.glb', targetHeight: 42.0, yOffset: -0.5, scaleJitter: 0.12, tilt: 0.04 },
    { url: 'models/props/solar_astrolabe_ring.glb', targetHeight: 28.0, yOffset: -0.5, scaleJitter: 0.12, tilt: 0.05 },
  ],
  [LOOK.LUSH]: [
    { url: 'models/flora/chime_tendril.glb', targetHeight: 36.0, yOffset: -0.5, scaleJitter: 0.14, tilt: 0.08, foliage: true },
    { url: 'models/flora/fan_gill_blossom.glb', targetHeight: 22.0, yOffset: -0.5, scaleJitter: 0.14, tilt: 0.06, foliage: true },
    { url: 'models/flora/hanging_lantern_cluster.glb', targetHeight: 38.0, yOffset: -0.5, scaleJitter: 0.14, tilt: 0.06, foliage: true },
    { url: 'models/flora/tendril_pod_cluster.glb', targetHeight: 22.0, yOffset: -0.5, scaleJitter: 0.16, tilt: 0.08, foliage: true },
  ],
  [LOOK.STORM]: [
    { url: 'models/props/fulgurite_lightning_spire.glb', targetHeight: 44.0, yOffset: -0.5, scaleJitter: 0.14, tilt: 0.06 },
    { url: 'models/props/basalt_storm_bell.glb', targetHeight: 28.0, yOffset: -0.5, scaleJitter: 0.12, tilt: 0.05 },
  ],
  [LOOK.LOONEY]: [
    { url: 'models/props/noble_spiral_cactus.glb', targetHeight: 36.0, yOffset: -0.5, scaleJitter: 0.14, tilt: 0.08 },
    { url: 'models/props/noble_lantern_post.glb', targetHeight: 26.0, yOffset: -0.5, scaleJitter: 0.12, tilt: 0.08 },
  ],
  [LOOK.NIGHT]: [
    { url: 'models/props/horological_ruin_arch.glb', targetHeight: 44.0, yOffset: -0.5, scaleJitter: 0.12, tilt: 0.05 },
    { url: 'models/props/sunken_bell_cage.glb', targetHeight: 25.0, yOffset: -0.5, scaleJitter: 0.12, tilt: 0.06 },
    { url: 'models/props/cypress_tall.glb', scale: 2.1, scaleJitter: 0.12, yOffset: -0.3, foliage: true },
    { url: 'models/props/cypress_lean.glb', scale: 2.2, scaleJitter: 0.12, yOffset: -0.3, foliage: true },
  ],
};

// Midground & horizon instanced Blender/Tripo prop sets per world (150-400u layered skylines).
export const MIDGROUND_PROPS = {
  [LOOK.PENCIL]: [
    { url: 'models/props/davinci_helix_tower.glb', targetHeight: 42.0 },
  ],
  [LOOK.DAWN]: [
    { url: 'models/props/aeolian_wind_harp.glb', targetHeight: 52.0 },
    { url: 'models/props/solar_astrolabe_ring.glb', targetHeight: 34.0 },
  ],
  [LOOK.STORM]: [
    { url: 'models/props/fulgurite_lightning_spire.glb', targetHeight: 56.0 },
    { url: 'models/props/basalt_storm_bell.glb', targetHeight: 34.0 },
    { url: 'models/props/crystal_crown.glb', scaleMin: 2.6, scaleMax: 4.1 },
    { url: 'models/props/crystal_fan.glb', scaleMin: 2.7, scaleMax: 4.2 },
  ],
  [LOOK.LOONEY]: {
    mesas: [
      { url: 'models/props/noble_cantilever_arch.glb', targetHeight: 62.0 },
      { url: 'models/props/mesa_wide.glb', scaleMin: 2.0, scaleMax: 3.1 },
      { url: 'models/props/mesa_step.glb', scaleMin: 2.0, scaleMax: 3.0 },
      { url: 'models/props/butte_tall.glb', scaleMin: 2.0, scaleMax: 3.0 },
    ],
    saguaros: [
      { url: 'models/props/noble_spiral_cactus.glb', targetHeight: 38.0 },
      { url: 'models/props/saguaro_a.glb', scaleMin: 2.9, scaleMax: 4.1 },
      { url: 'models/props/saguaro_b.glb', scaleMin: 3.5, scaleMax: 4.8 },
    ],
  },
  [LOOK.NIGHT]: [
    { url: 'models/props/horological_ruin_arch.glb', targetHeight: 54.0 },
    { url: 'models/props/sunken_bell_cage.glb', targetHeight: 30.0 },
    { url: 'models/props/cypress_tall.glb', scaleMin: 2.8, scaleMax: 4.0, foliage: true },
    { url: 'models/props/cypress_wide.glb', scaleMin: 2.8, scaleMax: 3.9, foliage: true },
    { url: 'models/props/cypress_lean.glb', scaleMin: 2.8, scaleMax: 4.0, foliage: true },
  ],
};

export function worldRanges(tl) {
  const bs = borders(tl);
  const ranges = {};
  const ids = [tl.looks[0].id, ...bs.map((b) => b.id)];
  ids.forEach((id, i) => { ranges[id] = [i === 0 ? X0 - 220 : bs[i - 1].x, i < bs.length ? bs[i].x : X0 + 2000]; });
  return ranges;
}

// Midground/background spot: clear of the giant path, cantilever balcony (z = -52), and foreground left lane.
function spot([xa, xb], { near = 0.20, farMin = 195, farMax = 780, size = 0 } = {}) {
  const x = xa + rand() * (xb - xa);
  const z = rand() < near ? 220 + size + rand() * 380 : -(farMin + size + Math.pow(rand(), 0.85) * (farMax - farMin));
  return [x, z];
}

// Stratified midground skyline spots extending ahead along +X into the 150-400u forward camera frustum,
// keeping the giant path (|z|<45) and shore (x > xCap) strictly clear.
// Cluster placement (PLAN-v2 Track 2 Quick Win 4): groups of 3-9 props around stratified hero anchors
// with intentional negative space between clusters, replacing uniform rand() scatter in non-Lush worlds.
export function clusteredHorizonSpots([xa, xb], clusterCount, {
  minSize = 3,
  maxSize = 6,
  radiusX = 24,
  radiusZ = 22,
  zMin = 125,
  zMax = 350,
  rightZMin = 195,
  rightZMax = 420,
  xLead = 250,
  xCap = 90,
  allowRight = 0.36,
} = {}) {
  const xStart = xa + 25;
  const xEnd = Math.max(xStart + 40, Math.min(xCap, xb + xLead));
  const out = [];
  const lo = Math.max(3, minSize);
  const hi = Math.min(9, Math.max(lo, maxSize));
  for (let c = 0; c < clusterCount; c++) {
    // Stratified cluster centers leave wide negative-space gaps between groups
    const u = (c + 0.25 + rand() * 0.5) / Math.max(1, clusterCount);
    const cx = xStart + u * (xEnd - xStart);
    const isRight = rand() < allowRight;
    const cz = isRight
      ? rightZMin + rand() * Math.max(20, rightZMax - rightZMin)
      : -(zMin + Math.pow(rand(), 0.85) * Math.max(20, zMax - zMin));
    const count = lo + Math.floor(rand() * (hi - lo + 1));
    // Hero piece at anchor center, supports clustered tightly around it
    out.push([Math.min(xCap, cx), cz]);
    for (let k = 1; k < count; k++) {
      const ang = ((k - 1) / Math.max(1, count - 1)) * Math.PI * 2 + rand() * 0.8;
      const dist = 0.35 + rand() * 0.65;
      const px = Math.min(xCap, Math.max(xa, cx + Math.cos(ang) * radiusX * dist));
      const rawZ = cz + Math.sin(ang) * radiusZ * dist;
      const pz = isRight ? Math.max(rightZMin * 0.85, rawZ) : Math.min(-zMin * 0.92, rawZ);
      out.push([px, pz]);
    }
  }
  return out;
}

// Sparse stratified X positions spaced along the left lane so 2-3 offerings stay in view.
function stratifiedXs([xa, xb], spacing = 58, jitter = 6) {
  const span = Math.max(spacing, xb - xa);
  const count = Math.max(2, Math.round(span / spacing));
  const step = span / count;
  const safeJit = step > 52 ? Math.min(jitter, (step - 46) * 0.4) : 0;
  const xs = [];
  for (let i = 0; i < count; i++) {
    const x = xa + (i + 0.5) * step + (rand() - 0.5) * 2 * safeJit;
    xs.push(x);
  }
  return xs;
}

// Touchable lane just beyond arm's reach on the LEFT of the cantilever balcony (seat z = -52, y = 34).
const nearLeftZ = (min = 64, max = 78) => -(min + rand() * (max - min));

function makeLaneSpots(range, spacing = 58, zMin = 64, zMax = 78) {
  if (range[1] <= range[0] + 10) return [];
  const pad = Math.min(14, (range[1] - range[0]) * 0.12);
  return stratifiedXs([range[0] + pad, range[1] - pad], spacing, 6).map((x) => [x, nearLeftZ(zMin, zMax)]);
}

// Bucket placements into spatial X-chunks (~110u wide) for cheap distance culling.
function bucketByX(placements, [xa, xb], width = CHUNK_WIDTH) {
  const span = Math.max(width, xb - xa);
  const n = Math.max(1, Math.ceil(span / width));
  const step = span / n;
  const buckets = Array.from({ length: n }, (_, i) => ({
    cx: xa + (i + 0.5) * step,
    items: [],
  }));
  for (let i = 0; i < placements.length; i++) {
    const idx = Math.min(n - 1, Math.max(0, Math.floor((placements[i][0] - xa) / step)));
    buckets[idx].items.push(placements[i]);
  }
  return buckets.filter((b) => b.items.length > 0);
}

// Dequantize & bake a GLTF mesh to Float32 position/normal while preserving UVs for albedo + aoMap.
function bakeMeshGeo(m) {
  const geo = m.geometry.clone();
  for (const name of ['position', 'normal']) {
    const a = geo.getAttribute(name);
    if (!a) continue;
    const f = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) {
      f[i * 3] = a.getX(i);
      f[i * 3 + 1] = a.getY(i);
      f[i * 3 + 2] = a.getZ(i);
    }
    geo.setAttribute(name, new THREE.BufferAttribute(f, 3));
  }
  geo.applyMatrix4(m.matrixWorld);
  geo.computeBoundingBox();
  return geo;
}

// Style a GLTF material while explicitly preserving baked aoMap (channel 0) & emissiveMap glow.
function stylizePropMaterial(srcMat, { bend = false, foliage = false, worldId = -1 } = {}) {
  const cloned = srcMat.clone();
  if (srcMat.aoMap) {
    cloned.aoMap = srcMat.aoMap;
    cloned.aoMapIntensity = srcMat.aoMapIntensity ?? 1.0;
  }
  if (srcMat.emissiveMap) {
    cloned.emissiveMap = srcMat.emissiveMap;
    cloned.emissive = srcMat.emissive ? srcMat.emissive.clone() : new THREE.Color(0xffffff);
    cloned.emissiveIntensity = Math.max(1.35, srcMat.emissiveIntensity || 1.0);
  }
  const styled = stylize(cloned, null, { bend, foliage, worldId });
  if (srcMat.aoMap && styled.aoMap) {
    styled.aoMap.channel = srcMat.aoMap.channel ?? 0;
  }
  if (srcMat.emissiveMap && styled.emissiveMap) {
    styled.emissiveMap.channel = srcMat.emissiveMap.channel ?? 0;
  }
  return styled;
}

// Extract all mesh primitives from a loaded GLB/GLTF with aoMap-enabled stylized materials.
function prepareGltfAsset(gltf, { centerOrigin = false, bend = false, foliage = false, worldId = -1 } = {}) {
  gltf.scene.updateMatrixWorld(true);
  const parts = [];
  const totalBB = new THREE.Box3();
  gltf.scene.traverse((m) => {
    if (!m.isMesh || !m.geometry) return;
    const geo = bakeMeshGeo(m);
    totalBB.union(geo.boundingBox);
    parts.push({ geo, mat: m.material });
  });
  const h = Math.max(0.05, totalBB.max.y - totalBB.min.y);
  const cx = (totalBB.min.x + totalBB.max.x) * 0.5;
  const cz = (totalBB.min.z + totalBB.max.z) * 0.5;
  const styledParts = parts.map(({ geo, mat: srcMat }) => {
    if (centerOrigin) geo.translate(-cx, -totalBB.min.y, -cz);
    const isFlower = /flower/i.test(srcMat?.name || '');
    return {
      geo,
      mat: stylizePropMaterial(srcMat, { bend, foliage: foliage && !isFlower, worldId }),
    };
  });
  return { h, bb: totalBB, styledParts };
}

// Shared per-build GLB cache so variants used in both lane and midground load once and share geometry/materials.
function createAssetCache() {
  const raw = new Map();
  const loader = makeGLTFLoader();
  const loadGltf = (url) => {
    if (!raw.has(url)) {
      raw.set(url, new Promise((res) => loader.load(url, res, undefined, () => res(null))));
    }
    return raw.get(url);
  };
  return { loadGltf };
}

// Generic data-driven instancer for LANE_PROPS[lookId] (supports both sparse lane offerings and exact-tiled aqueduct runs).
async function buildLaneFromSpecs(cache, entries, laneRange, { spacing = 58, zMin = 64, zMax = 78, anchors = null, meta = null, cullChunks = null, maxDist = CULL_DIST, worldId = -1 } = {}) {
  if (!entries?.length || laneRange[1] <= laneRange[0] + 10) return null;
  const loaded = (await Promise.all(entries.map(async (spec) => ({ spec, gltf: await cache.loadGltf(spec.url) })))).filter((e) => e.gltf);
  if (!loaded.length) return null;

  const group = new THREE.Group();
  const o = new THREE.Object3D();

  // Tiled run mode (Pencil aqueduct: exact tileStep=24 along +X, zero overlap, top at balcony touch height y~34).
  if (loaded[0].spec.tiled) {
    const { spec, gltf } = loaded[0];
    const asset = prepareGltfAsset(gltf, { centerOrigin: false, bend: Boolean(spec.bend), foliage: Boolean(spec.foliage), worldId });
    const sc = spec.scale ?? 1.0;
    const step = (spec.tileStep || 24) * sc;
    const yBase = spec.yOffset ?? -0.5;
    const z = spec.z ?? -68;
    const topY = yBase + asset.h * sc;
    const [xa, xb] = laneRange;
    const runStart = xa + 12;
    const bayCount = Math.max(3, Math.floor((xb - runStart - 12) / step));
    const placements = [];
    for (let k = 0; k < bayCount; k++) {
      const x = runStart + k * step;
      placements.push([x, z, sc, yBase, 0]);
      if (k % 2 === 0) {
        if (anchors) anchors.push([x + step * 0.5, topY - 1, z]);
        if (meta) meta.push({ x: x + step * 0.5, y: topY - 1, z, r: step * 0.45, h: topY });
      }
    }
    const matrices = placements.map(([x, pz, s, yb, rotY]) => {
      o.position.set(x, yb, pz);
      o.rotation.set(0, rotY, 0);
      o.scale.setScalar(s);
      o.updateMatrix();
      return o.matrix.clone();
    });
    asset.styledParts.forEach(({ geo, mat: styled }) => {
      const inst = new THREE.InstancedMesh(geo, styled, matrices.length);
      inst.userData.isJiraLandmark = true;
      matrices.forEach((m, i) => inst.setMatrixAt(i, m));
      group.add(inst);
      if (cullChunks) cullChunks.push({ obj: inst, cx: (laneRange[0] + laneRange[1]) * 0.5, maxDist });
    });
    return group;
  }

  // Sparse lane offerings mode (Lush boughs, Blocker crystals, Looney saguaros, Van Gogh cypresses).
  const laneSpots = makeLaneSpots(laneRange, spacing, zMin, zMax);
  if (!laneSpots.length) return null;

  const variants = loaded.map(({ spec, gltf }) => {
    const useTargetHeight = spec.targetHeight != null;
    const asset = prepareGltfAsset(gltf, { centerOrigin: useTargetHeight, bend: Boolean(spec.bend), foliage: Boolean(spec.foliage), worldId });
    return { spec, asset, placements: [] };
  });

  laneSpots.forEach(([x, z], idx) => {
    const v = variants[idx % variants.length];
    const s = v.spec;
    const scJit = s.scaleJitter ?? 0.14;
    const jitterMul = 1 + (rand() - 0.5) * 2 * scJit;
    const sc = s.targetHeight != null ? (s.targetHeight * jitterMul) / v.asset.h : (s.scale ?? 1.0) * jitterMul;
    const worldH = v.asset.h * sc;
    const yBase = (s.yOffset ?? -0.5) + (s.yJitter ? rand() * s.yJitter : 0);
    v.placements.push([x, z, sc, yBase]);
    const midY = yBase + worldH * 0.72;
    if (anchors) anchors.push([x, midY, z]);
    if (meta) meta.push({ x, y: midY, z, r: Math.max(4, worldH * 0.25), h: worldH });
  });

  const midX = (laneRange[0] + laneRange[1]) * 0.5;
  for (const v of variants) {
    if (!v.placements.length || !v.asset.styledParts.length) continue;
    const tilt = v.spec.tilt ?? 0.05;
    const matrices = v.placements.map(([x, z, sc, yBase]) => {
      o.position.set(x, yBase, z);
      o.rotation.set((rand() - 0.5) * tilt, rand() * Math.PI * 2, (rand() - 0.5) * tilt);
      o.scale.setScalar(sc);
      o.updateMatrix();
      return o.matrix.clone();
    });
    v.asset.styledParts.forEach(({ geo, mat: styled }) => {
      const inst = new THREE.InstancedMesh(geo, styled, matrices.length);
      inst.userData.isJiraLandmark = true;
      matrices.forEach((m, i) => inst.setMatrixAt(i, m));
      group.add(inst);
      if (cullChunks) cullChunks.push({ obj: inst, cx: midX, maxDist });
    });
  }
  return group;
}

// Generic instanced midground/background builder for Blender prop sets (1 InstancedMesh per variant, culled beyond CULL_DIST).
async function buildMidgroundFromSpecs(cache, specs, placements, range, { cullChunks = null, maxDist = CULL_DIST, tilt = 0.04, worldId = -1, nearZ = null } = {}) {
  if (!specs?.length || !placements.length) return null;
  const loaded = (await Promise.all(specs.map(async (spec) => ({ spec, gltf: await cache.loadGltf(spec.url) })))).filter((e) => e.gltf);
  if (!loaded.length) return null;

  const group = new THREE.Group();
  const variants = loaded.map(({ spec, gltf }) => ({
    spec,
    asset: prepareGltfAsset(gltf, { centerOrigin: spec.targetHeight != null, bend: Boolean(spec.bend), foliage: Boolean(spec.foliage), worldId }),
    items: [],
  }));

  placements.forEach(([x, z, scaleOverride = null], idx) => {
    const v = variants[idx % variants.length];
    const defaultSc = v.spec.targetHeight != null
      ? (v.spec.targetHeight * (0.86 + rand() * 0.28)) / v.asset.h
      : (v.spec.scaleMin + rand() * (v.spec.scaleMax - v.spec.scaleMin));
    const sc = scaleOverride ?? defaultSc;
    // Keep the whole footprint (any Y rotation) behind nearZ, so big scaled props never reach the path or camera.
    let zz = z;
    if (nearZ != null) {
      const bb = v.asset.bb;
      const rad = Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x), Math.abs(bb.min.z), Math.abs(bb.max.z)) * sc;
      zz = z < 0 ? Math.min(z, -(nearZ + rad)) : Math.max(z, nearZ + rad);
    }
    v.items.push([x, zz, sc]);
  });

  const o = new THREE.Object3D();
  const midX = (range[0] + range[1]) * 0.5;
  for (const v of variants) {
    if (!v.items.length || !v.asset.styledParts.length) continue;
    const matrices = v.items.map(([x, z, sc]) => {
      o.position.set(x, -0.8, z);
      o.rotation.set((rand() - 0.5) * tilt, rand() * Math.PI * 2, (rand() - 0.5) * tilt);
      o.scale.setScalar(sc);
      o.updateMatrix();
      return o.matrix.clone();
    });
    v.asset.styledParts.forEach(({ geo, mat: styled }) => {
      const inst = new THREE.InstancedMesh(geo, styled, matrices.length);
      matrices.forEach((m, i) => inst.setMatrixAt(i, m));
      group.add(inst);
      if (cullChunks) cullChunks.push({ obj: inst, cx: midX, maxDist });
    });
  }
  return group;
}

// Rolling distant watercolour / starry-night horizon hills (terrain domes, not foreground props).
function hills(range, count, color, height = [36, 92], allowRight = true, worldId = -1) {
  const geos = [];
  for (let i = 0; i < count; i++) {
    const r = 90 + rand() * 140, h = height[0] + rand() * (height[1] - height[0]);
    const [x, z] = spot(range, { near: allowRight ? 0.22 : 0, farMin: 225, farMax: 840, size: r * 1.1 });
    const g = new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    g.scale(r, h, r * (0.6 + rand() * 0.5)); g.translate(x, -2, z);
    geos.push(g);
  }
  return new THREE.Mesh(mergeGeometries(geos), mat(color, { worldId }));
}

// The lush world's otherworldly alien flora valley (per assets/flora-concepts/FLORA-SPEC.md):
//   - 2 colossal Tripo hero growths strictly at |z| >= 195 (ZERO trunks between balcony seat and vista)
//     with automatic hero -> _far LOD swap beyond 265u and full culling beyond 560u
//   - 3 mid-size glowing procedural alien grove species (|z| = 120..480, X-chunked 560u culling)
//   - 3 distance-culled (<= 340u) bioluminescent alien ground cover species replacing Quaternius earth plants
async function forest(cache, range, anchors = null, cullChunks = null, lodUpdaters = null) {
  const heroUrls = [
    'models/flora/spiral_arch_stalk.glb',
    'models/flora/gill_canopy_spire.glb',
    'models/flora/spiral_arch_stalk_far.glb',
    'models/flora/gill_canopy_spire_far.glb',
  ];
  const midUrls = [
    'models/flora/lantern_pod_grove.glb',
    'models/flora/bulbous_rib_stalk.glb',
    'models/flora/hanging_lantern_cluster.glb',
  ];
  const groundUrls = [
    'models/flora/glow_bulb_cluster.glb',
    'models/flora/coil_gill_rosette.glb',
    'models/flora/tendril_pod_cluster.glb',
    'models/flora/fan_gill_blossom.glb',
    'models/veg/Fern_1.gltf',
    'models/veg/Bush_Common.gltf',
  ];
  const [gl, mid, gnd] = await Promise.all([
    Promise.all(heroUrls.map((u) => cache.loadGltf(u))),
    Promise.all(midUrls.map((u) => cache.loadGltf(u))),
    Promise.all(groundUrls.map((u) => cache.loadGltf(u))),
  ]);
  const group = new THREE.Group();
  const extractGeo = (gltf) => {
    const src = gltf?.scene?.getObjectByProperty('isMesh', true);
    if (!src) return null; // a missing or mesh-less GLB must not take the whole Lush world down
    src.updateWorldMatrix(true, false);
    const geo = bakeMeshGeo(src);
    return { geo, src, bb: geo.boundingBox };
  };

  const [xa, xb] = range;
  const fXb = xb + 240;
  const lushRange = [xa, fXb];

  // Spatial X-chunked mid-groves (bucketed over full [xa, fXb] span; culled behind camera and beyond 380u).
  const plantChunkedTrees = (gltf, placements, maxDist = 380) => {
    if (!gltf || !placements.length) return;
    const ex = extractGeo(gltf);
    if (!ex) return;
    const { geo, src, bb } = ex;
    const h = bb.max.y - bb.min.y;
    geo.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
    const sharedMat = stylizePropMaterial(src.material, { bend: true, foliage: true, worldId: LOOK.LUSH });
    const o = new THREE.Object3D();
    for (const bucket of bucketByX(placements, lushRange, 90)) {
      const inst = new THREE.InstancedMesh(geo, sharedMat, bucket.items.length);
      bucket.items.forEach(([x, z, height], i) => {
        o.position.set(x, 0, z); o.rotation.set(0, rand() * 6.28, 0); o.scale.setScalar(height / h); o.updateMatrix();
        inst.setMatrixAt(i, o.matrix);
      });
      group.add(inst);
      if (cullChunks) cullChunks.push({ obj: inst, cx: bucket.cx, maxDist, minBehind: 110 });
    }
  };

  // Multi-primitive aware, X-chunked instancer for ground cover (bucketed over full [xa, fXb] span, directional cull).
  const plantVegChunked = (gltf, placements, { touchable = false, tilt = 0.12, maxDist = 210, minBehind = 90 } = {}) => {
    if (!gltf || !placements.length) return;
    const asset = prepareGltfAsset(gltf, { centerOrigin: true, bend: true, foliage: true, worldId: LOOK.LUSH });
    if (!asset.styledParts.length) return;
    const o = new THREE.Object3D();
    for (const bucket of bucketByX(placements, lushRange, 90)) {
      const matrices = bucket.items.map(([x, z, height, yBase = -0.15]) => {
        o.position.set(x, yBase, z);
        o.rotation.set((rand() - 0.5) * tilt, rand() * Math.PI * 2, (rand() - 0.5) * tilt);
        o.scale.setScalar(height / asset.h);
        o.updateMatrix();
        return o.matrix.clone();
      });
      asset.styledParts.forEach(({ geo, mat: styled }) => {
        const inst = new THREE.InstancedMesh(geo, styled, matrices.length);
        inst.userData.isFoliage = true;
        matrices.forEach((m, i) => inst.setMatrixAt(i, m));
        if (!touchable) { inst.userData.noTouch = true; inst.raycast = () => {}; }
        group.add(inst);
        if (cullChunks) cullChunks.push({ obj: inst, cx: bucket.cx, maxDist, minBehind });
      });
    }
  };

  // Hero valley trees with automatic LOD swap to tree-*-far.glb beyond HERO_LOD_DIST (265u 3D) and cull beyond CULL_DIST (560u).
  const plantHeroWithLOD = (heroGltf, farGltf, spots, yStretch = 1) => {
    if (!heroGltf || !farGltf || !spots.length) return;
    const heroData = extractGeo(heroGltf);
    const farData = extractGeo(farGltf);
    if (!heroData || !farData) return;
    const hh = heroData.bb.max.y - heroData.bb.min.y;
    const fh = farData.bb.max.y - farData.bb.min.y;

    const pos = heroData.geo.attributes.position;
    let tx = 0, tz = 0, tn = 0, cx = 0, cz = 0, cn = 0;
    for (let i = 0; i < pos.count; i++) {
      const u = (pos.getY(i) - heroData.bb.min.y) / hh;
      if (u < 0.22) { tx += pos.getX(i); tz += pos.getZ(i); tn++; }
      if (u > 0.65) { cx += pos.getX(i); cz += pos.getZ(i); cn++; }
    }
    tx = tn ? tx / tn : (heroData.bb.min.x + heroData.bb.max.x) / 2;
    tz = tn ? tz / tn : (heroData.bb.min.z + heroData.bb.max.z) / 2;
    cx = cn ? cx / cn : tx;
    cz = cn ? cz / cn : tz - 0.2;
    heroData.geo.translate(-tx, -heroData.bb.min.y, -tz);
    farData.geo.translate(-(farData.bb.min.x + farData.bb.max.x) / 2, -farData.bb.min.y, -(farData.bb.min.z + farData.bb.max.z) / 2);

    const lx = cx - tx, lz = cz - tz;
    const archAng = Math.hypot(lx, lz) > 0.02 ? Math.atan2(lx, lz) : Math.PI;
    const heroInst = new THREE.InstancedMesh(heroData.geo, stylizePropMaterial(heroData.src.material, { bend: true, foliage: true, worldId: LOOK.LUSH }), spots.length);
    const farInst = new THREE.InstancedMesh(farData.geo, stylizePropMaterial(farData.src.material, { bend: true, foliage: true, worldId: LOOK.LUSH }), spots.length);
    const o = new THREE.Object3D();
    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    const records = spots.map(([x, z, height], i) => {
      const side = z >= 0 ? 1 : -1;
      const targetAng = side > 0 ? Math.PI : 0;
      const yaw = targetAng - archAng + (rand() - 0.5) * 0.22;
      const scHero = height / hh;
      const scFar = (height * yStretch) / fh;
      if (anchors) anchors.push([x, height * 0.45, z]);

      o.position.set(x, -1.0, z);
      o.rotation.set(0, yaw, 0);
      o.scale.set(scHero, scHero * yStretch, scHero);
      o.updateMatrix();
      const heroMat = o.matrix.clone();

      o.scale.setScalar(scFar);
      o.updateMatrix();
      const farMat = o.matrix.clone();

      heroInst.setMatrixAt(i, heroMat);
      farInst.setMatrixAt(i, farMat);
      return { x, z, heroMat, farMat, mode: 1 };
    });
    heroInst.instanceMatrix.needsUpdate = true;
    farInst.instanceMatrix.needsUpdate = true;
    heroInst.computeBoundingSphere();
    farInst.computeBoundingSphere();
    for (let i = 0; i < records.length; i++) farInst.setMatrixAt(i, zeroMat);
    farInst.instanceMatrix.needsUpdate = true;
    farInst.visible = false;
    heroInst.userData.keepSphere = true;
    farInst.userData.keepSphere = true;
    group.add(heroInst, farInst);

    if (lodUpdaters) {
      let lastGx = Infinity;
      lodUpdaters.push((gx) => {
        if (Math.abs(gx - lastGx) < 12) return;
        lastGx = gx;
        let dirtyH = false, dirtyF = false;
        let heroCount = 0, farCount = 0;
        const camX = gx - 8, camZ = -52;
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          const ahead = rec.x - gx;
          const dist3d = Math.hypot(rec.x - camX, rec.z - camZ);
          const inRange = ahead >= -120 && ahead <= CULL_DIST && dist3d <= CULL_DIST + 80;
          const nextMode = !inRange ? 0 : (rec.z < 0 && dist3d <= HERO_LOD_DIST) ? 1 : 2;
          if (nextMode === 1) heroCount++;
          else if (nextMode === 2) farCount++;
          if (nextMode !== rec.mode) {
            rec.mode = nextMode;
            heroInst.setMatrixAt(i, nextMode === 1 ? rec.heroMat : zeroMat);
            farInst.setMatrixAt(i, nextMode === 2 ? rec.farMat : zeroMat);
            dirtyH = true;
            dirtyF = true;
          }
        }
        heroInst.visible = heroCount > 0;
        farInst.visible = farCount > 0;
        if (dirtyH) heroInst.instanceMatrix.needsUpdate = true;
        if (dirtyF) farInst.instanceMatrix.needsUpdate = true;
      });
    }
  };

  // 1. Colossal Hero Alien Tunnel Growths: extend 240u ahead of xb (into the forward camera frustum;
  // lushGroup is window-culled once the giant exits Lush) and frame BOTH valley flanks strictly outside
  // the tortoise's [-45, +45] body & balcony corridor (left z=-88..-138, right z=+62..+118).
  const span = Math.max(180, fXb - xa);
  const heroCount = Math.max(14, Math.round(span / 34));
  const step = span / heroCount;
  const spots1 = [], spots2 = [];
  for (let i = 0; i < heroCount; i++) {
    const x = xa + (i + 0.5) * step + (rand() - 0.5) * 10;
    const side = i % 2 === 0 ? -1 : 1;
    const z = side < 0 ? -(88 + rand() * 52) : (62 + rand() * 56);
    if (i % 2 === 0) spots1.push([x, z, 185 + rand() * 38]); // spiral_arch_stalk
    else spots2.push([x, z, 170 + rand() * 34]);             // gill_canopy_spire
  }
  plantHeroWithLOD(gl[0], gl[2], spots1, 1.0);
  plantHeroWithLOD(gl[1], gl[3], spots2, 1.0);

  // 2. Mid-size Alien Groves on BOTH valley sides across [xa, xb + 240], strictly outside the tortoise path
  // (left z=-72..-220, right z=+54..+185).
  const mid1 = [], mid2 = [], mid3 = [];
  const groveCount = Math.max(38, Math.round(span / 12.5));
  for (let i = 0; i < groveCount; i++) {
    const x = xa + ((i + rand() * 0.85) / groveCount) * span;
    const side = rand() < 0.54 ? -1 : 1;
    const z = side < 0 ? -(72 + rand() * 150) : (54 + rand() * 135);
    const pick = i % 3;
    if (pick === 0) mid1.push([x, z, 63 + rand() * 46]);      // lantern_pod_grove
    else if (pick === 1) mid2.push([x, z, 54 + rand() * 40]); // bulbous_rib_stalk
    else mid3.push([x, z, 68 + rand() * 40]);                 // hanging_lantern_cluster
  }
  plantChunkedTrees(mid[0], mid1);
  plantChunkedTrees(mid[1], mid2);
  plantChunkedTrees(mid[2], mid3);

  // 3. Dense Bioluminescent Alien Ground Cover + Lush Ferns & Bushes carpeting the valley flanks
  // across [xa, xb + 240] while keeping the tortoise & balcony corridor (z in [-60, +46]) 100% clear.
  // High-poly background clusters cull past 185-220u (where far meadow impostors + moss hills carry the carpet)
  // and disable CPU raycast so hover/brush only walks lightweight ferns/bushes and lane landmarks.
  const groundSpot = (minZ, maxZ) => {
    const x = xa + rand() * (fXb - xa);
    const side = rand() < 0.62 ? -1 : 1;
    const safeMinLeft = Math.max(62, minZ);
    const safeMinRight = Math.max(48, minZ);
    const z = side < 0
      ? -(safeMinLeft + Math.pow(rand(), 1.05) * Math.max(20, maxZ - safeMinLeft))
      : (safeMinRight + Math.pow(rand(), 1.05) * Math.max(20, maxZ * 0.78));
    return [x, z];
  };
  const scatter = (n, minZ, maxZ, hMin, hMax) =>
    Array.from({ length: n }, () => [...groundSpot(minZ, maxZ), hMin + rand() * (hMax - hMin)]);

  plantVegChunked(gnd[0], scatter(95, 62, 230, 6.2, 12.8), { touchable: false, maxDist: 185 }); // glow_bulb_cluster
  plantVegChunked(gnd[1], scatter(85, 62, 220, 5.2, 11.4), { touchable: false, maxDist: 185 }); // coil_gill_rosette
  plantVegChunked(gnd[2], scatter(48, 64, 210, 10.4, 18.0), { touchable: false, maxDist: 220 }); // tendril_pod_cluster
  plantVegChunked(gnd[3], scatter(30, 66, 195, 14.8, 24.0), { touchable: false, tilt: 0.08, maxDist: 220 }); // fan_gill_blossom
  plantVegChunked(gnd[4], scatter(140, 62, 210, 5.2, 10.2), { touchable: true, tilt: 0.14, maxDist: 210 });  // Fern_1 lush ground carpet
  plantVegChunked(gnd[5], scatter(95, 62, 220, 6.8, 13.0), { touchable: true, tilt: 0.10, maxDist: 230 });   // Bush_Common lush shrubs
  return group;
}

export async function buildProps(tl) {
  const r = worldRanges(tl);
  const group = new THREE.Group();
  const anchors = [];
  const nearWorldProps = [];
  const worldWindows = [];
  const cullChunks = [];
  const lodUpdaters = [];
  const fgMeta = {};
  const cache = createAssetCache();
  const addNear = (obj, startX, endX = Infinity) => {
    if (!obj) return null;
    group.add(obj);
    nearWorldProps.push({ obj, startX, endX });
    return obj;
  };
  const addWindow = (obj, minGx, maxGx) => {
    if (!obj) return null;
    group.add(obj);
    worldWindows.push({ obj, minGx, maxGx });
    return obj;
  };

  // 1. PENCIL: tiled Blender aqueduct on left + clustered Da Vinci helical towers & hills framing BOTH sides.
  if (r[LOOK.PENCIL]) {
    fgMeta[LOOK.PENCIL] = [];
    const [pXa, pXb] = r[LOOK.PENCIL];
    addWindow(hills([pXa, pXb], 14, '#3f732d', [36, 92], true, LOOK.PENCIL), -Infinity, pXb + 180);
    const penSpots = clusteredHorizonSpots([pXa, pXb], 5, { minSize: 3, maxSize: 5, radiusX: 22, radiusZ: 20, zMin: 112, zMax: 280, xLead: 150, xCap: 85, allowRight: 0.42 });
    const penMid = await buildMidgroundFromSpecs(cache, MIDGROUND_PROPS[LOOK.PENCIL], penSpots, [pXa, pXb], { tilt: 0.03, worldId: LOOK.PENCIL });
    addWindow(penMid, -Infinity, pXb + 180);
    addNear(
      await buildLaneFromSpecs(cache, LANE_PROPS[LOOK.PENCIL], [pXa, pXb], { anchors, meta: fgMeta[LOOK.PENCIL], worldId: LOOK.PENCIL }),
      pXa,
      pXb + 180,
    );
  }

  // 1b. DAWN (ARRIVAL SHORE): clustered Aeolian wind harps & solar astrolabe rings along the sunrise coast before SHORE_X=104.
  if (r[LOOK.DAWN]) {
    fgMeta[LOOK.DAWN] = [];
    const [dXa, dXb] = r[LOOK.DAWN];
    const shoreCap = 88;
    const laneStart = Math.min(shoreCap - 32, Math.max(46, dXa + 2));
    const laneEnd = Math.min(shoreCap, Math.max(laneStart + 36, dXb));
    const dawnSpots = clusteredHorizonSpots([laneStart, laneEnd], 3, { minSize: 3, maxSize: 5, radiusX: 16, radiusZ: 18, zMin: 115, zMax: 260, xLead: 0, xCap: shoreCap, allowRight: 0.35 });
    const dawnMid = await buildMidgroundFromSpecs(cache, MIDGROUND_PROPS[LOOK.DAWN], dawnSpots, [laneStart, laneEnd], { tilt: 0.03, worldId: LOOK.DAWN });
    addWindow(dawnMid, dXa - 90, Infinity);
    addNear(
      await buildLaneFromSpecs(cache, LANE_PROPS[LOOK.DAWN], [laneStart, laneEnd], { spacing: 36, zMin: 82, zMax: 98, anchors, meta: fgMeta[LOOK.DAWN], worldId: LOOK.DAWN }),
      dXa - 90,
      Infinity,
    );
  }

  // 2. BLOCKER (STORM): clustered fulgurite spires & basalt bells framing BOTH flanks cleanly outside z=-52 corridor.
  if (r[LOOK.STORM]) {
    fgMeta[LOOK.STORM] = [];
    const [sXa, sXb] = r[LOOK.STORM];
    const nearStart = Math.min(sXb, sXa + 10);
    const fieldSpots = clusteredHorizonSpots([sXa, sXb], 7, { minSize: 4, maxSize: 7, radiusX: 26, radiusZ: 24, zMin: 135, zMax: 360, xLead: 220, xCap: 88, allowRight: 0.38 });
    const fieldRange = [sXa, Math.min(88, sXb + 220)];
    const fieldGroup = await buildMidgroundFromSpecs(cache, MIDGROUND_PROPS[LOOK.STORM], fieldSpots, fieldRange, { tilt: 0.08, worldId: LOOK.STORM });
    addWindow(fieldGroup, sXa - 90, sXb + 120);
    addNear(
      await buildLaneFromSpecs(cache, LANE_PROPS[LOOK.STORM], [nearStart, sXb], { spacing: 56, zMin: 90, zMax: 108, anchors, meta: fgMeta[LOOK.STORM], worldId: LOOK.STORM }),
      sXa - 90,
      sXb + 120,
    );
  }

  // 3. LOONEY (SCOPE CREEP — Graphic Desert Canyon): clustered mesa groups & cactus groves.
  if (r[LOOK.LOONEY]) {
    fgMeta[LOOK.LOONEY] = [];
    const [lXa, lXb] = r[LOOK.LOONEY];
    const mesaRange = [lXa, Math.min(88, lXb + 230)];
    const mesaSpots = clusteredHorizonSpots([lXa, lXb], 7, { minSize: 3, maxSize: 6, radiusX: 28, radiusZ: 26, zMin: 125, zMax: 330, xLead: 230, xCap: 88, allowRight: 0.38 });
    const mesaGroup = await buildMidgroundFromSpecs(cache, MIDGROUND_PROPS[LOOK.LOONEY].mesas, mesaSpots, mesaRange, { tilt: 0.04, worldId: LOOK.LOONEY, nearZ: 60 });
    mesaGroup.userData.isLooneyProp = true;
    addWindow(mesaGroup, lXa - 80, lXb + 120);

    const archSpots = [];
    const archSpan = Math.max(120, Math.min(85, lXb + 190) - (lXa + 18));
    const archCount = 10;
    for (let i = 0; i < archCount; i++) {
      const ax = lXa + 18 + ((i + 0.35) / archCount) * archSpan;
      const az = i % 2 === 0 ? -(92 + (i % 3) * 18) : (64 + (i % 3) * 22);
      archSpots.push([ax, az]);
    }
    const archGroup = await buildMidgroundFromSpecs(
      cache,
      [{ url: 'models/props/noble_cantilever_arch.glb', targetHeight: 74.0 }],
      archSpots,
      mesaRange,
      { tilt: 0.10, worldId: LOOK.LOONEY },
    );
    archGroup.userData.isLooneyProp = true;
    addWindow(archGroup, lXa - 80, lXb + 120);

    const scatterSaguaros = clusteredHorizonSpots([lXa, lXb], 7, { minSize: 4, maxSize: 8, radiusX: 18, radiusZ: 16, zMin: 92, zMax: 220, rightZMin: 72, rightZMax: 210, xLead: 170, xCap: 85, allowRight: 0.35 });
    const scSagGroup = await buildMidgroundFromSpecs(cache, MIDGROUND_PROPS[LOOK.LOONEY].saguaros, scatterSaguaros, [lXa, Math.min(85, lXb + 170)], { tilt: 0.08, worldId: LOOK.LOONEY });
    scSagGroup.userData.isLooneyProp = true;
    addWindow(scSagGroup, lXa - 80, lXb + 120);

    const looneyLane = await buildLaneFromSpecs(cache, LANE_PROPS[LOOK.LOONEY], [lXa, lXb + 95], { spacing: 44, zMin: 84, zMax: 100, anchors, meta: fgMeta[LOOK.LOONEY], worldId: LOOK.LOONEY });
    looneyLane.userData.isLooneyProp = true;
    addNear(looneyLane, lXa - 80, lXb + 120);
  }

  // 4. VAN GOGH (NIGHT): clustered flame cypress groves + Piranesi arches framing BOTH flanks cleanly outside path.
  if (r[LOOK.NIGHT]) {
    fgMeta[LOOK.NIGHT] = [];
    const [nXa, nXb] = r[LOOK.NIGHT];
    const groveEnd = 90;
    const nearEnd = Math.min(nXb - 24, X1 - 28);
    const groveSpots = clusteredHorizonSpots([nXa - 10, groveEnd], 9, { minSize: 4, maxSize: 7, radiusX: 22, radiusZ: 20, zMin: 110, zMax: 310, rightZMin: 115, rightZMax: 300, xLead: 0, xCap: groveEnd, allowRight: 0.36 });
    const groveGroup = await buildMidgroundFromSpecs(cache, MIDGROUND_PROPS[LOOK.NIGHT], groveSpots, [nXa - 10, groveEnd], { tilt: 0.06, worldId: LOOK.NIGHT });
    addWindow(groveGroup, nXa - 90, X1 + 40);
    addWindow(hills([nXa - 10, groveEnd], 14, '#355f3f', [36, 90], true, LOOK.NIGHT), nXa - 90, X1 + 40);
    if (nearEnd > nXa + 15) {
      addNear(
        await buildLaneFromSpecs(cache, LANE_PROPS[LOOK.NIGHT], [nXa, nearEnd], { spacing: 48, zMin: 88, zMax: 104, anchors, meta: fgMeta[LOOK.NIGHT], worldId: LOOK.NIGHT }),
        nXa - 90,
        X1 + 40,
      );
    }
  }

  // 5. LUSH (FLOW): high arching valley hero trees + rolling emerald moss hills + dense waving meadow (wave-synced emergence!).
  if (r[LOOK.LUSH]) {
    fgMeta[LOOK.LUSH] = [];
    const [xa, xb] = r[LOOK.LUSH];
    const fXb = xb + 240;
    const lushGroup = new THREE.Group();
    lushGroup.name = 'lush-world-window';
    lushGroup.add(hills([xa, fXb], 16, '#1f5c38', [22, 58], true, LOOK.LUSH));
    lushGroup.add(await forest(cache, r[LOOK.LUSH], anchors, cullChunks, lodUpdaters));
    const lushLane = await buildLaneFromSpecs(cache, LANE_PROPS[LOOK.LUSH], [xa, xb + 95], { spacing: 46, zMin: 86, zMax: 104, anchors, meta: fgMeta[LOOK.LUSH], cullChunks, maxDist: GROUND_CULL_DIST, worldId: LOOK.LUSH });
    lushLane.userData.isProceduralLush = true;
    addNear(lushLane, xa - 80, xb + 120);
    const meadow = buildLushMeadow(4800, [xa, fXb], (rnd, cxa, cxb) => {
      const x = cxa + rnd() * (cxb - cxa);
      const side = rnd() < 0.64 ? -1 : 1;
      const z = side < 0
        ? -(42 + Math.pow(rnd(), 0.78) * 195)
        : (42 + Math.pow(rnd(), 0.78) * 165);
      return [x, z, 4.8 + rnd() * 6.4];
    }, 90);
    lushGroup.add(meadow.group);
    lodUpdaters.push((gx) => {
      for (let i = 0; i < meadow.lodChunks.length; i++) {
        const ch = meadow.lodChunks[i];
        const ahead = ch.cx - gx;
        const isNear = ahead >= -95 && ahead <= 135;
        const isFar = ahead > 135 && ahead <= 330;
        ch.near.visible = isNear;
        ch.far.visible = isFar;
      }
    });
    addWindow(lushGroup, xa - 80, xb + 120);
  }

  group.userData.anchors = anchors;
  group.userData.nearWorldProps = nearWorldProps;
  group.userData.cullChunks = cullChunks;
  group.userData.fgMeta = fgMeta;

  // Per-frame visibility & LOD: isolate each world's lane & midground skyline cleanly, cull Lush chunks, and swap hero->far LOD.
  group.userData.updateVisibility = (gx) => {
    const lushReplaced = Boolean(group.userData.lushDioramaActive);
    const looneyReplaced = Boolean(group.userData.looneyRideActive);
    for (let i = 0; i < nearWorldProps.length; i++) {
      const n = nearWorldProps[i];
      if (lushReplaced && n.obj.userData?.isProceduralLush) { n.obj.visible = false; continue; }
      if (looneyReplaced && n.obj.userData?.isLooneyProp) { n.obj.visible = false; continue; }
      n.obj.visible = gx >= n.startX && gx <= n.endX;
    }
    for (let i = 0; i < worldWindows.length; i++) {
      const w = worldWindows[i];
      if (lushReplaced && w.obj.name === 'lush-world-window') { w.obj.visible = false; continue; }
      if (looneyReplaced && w.obj.userData?.isLooneyProp) { w.obj.visible = false; continue; }
      w.obj.visible = gx >= w.minGx && gx <= w.maxGx;
    }
    for (let i = 0; i < cullChunks.length; i++) {
      const c = cullChunks[i];
      const ahead = c.cx - gx;
      const behindLimit = c.minBehind != null ? c.minBehind : c.maxDist;
      c.obj.visible = ahead >= -behindLimit && ahead <= c.maxDist;
    }
    for (let i = 0; i < lodUpdaters.length; i++) {
      lodUpdaters[i](gx);
    }
  };
  // Let the renderer skip whatever is off-screen (worlds behind the camera cost nothing).
  group.traverse((o) => {
    if (o.isInstancedMesh) { if (!o.userData.keepSphere) o.computeBoundingSphere(); }
    else if (o.isMesh) o.geometry.computeBoundingSphere();
    o.frustumCulled = true;
  });
  return { object: group, ranges: r };
}
