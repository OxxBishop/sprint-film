import * as THREE from 'three';
import { makeGLTFLoader } from './gltf';
import { LOOK, STYLE, STYLE_GLSL, stylize } from './style';
import { LUSH_CHUNKS_OFF, LUSH_GRADE_OLD, LUSH_MIST_ALL } from './flags';
import { glowPoints } from './glow';

// Items 7 & 14 (#7130895024, #7142945034, #7146108464): Lush Gate 2 web plumbing for models/lush/lush.glb:
// - Lazy-loads models/lush/lush.glb only when the camera/giant nears the Lush corridor.
// - Loads external WebP textures from scene.extras.textures relative to the GLB URL (flipY = false;
//   sRGB for albedos, NoColorSpace linear for lightmapRGBA); only marks needsUpdate after image loads.
// - Binds by material name (MAT_LUSH_ARCH, MAT_LUSH_FLORA, MAT_LEAF_*, mat_lantern_glow/dead, mat_fx_*).
// - Clips diorama geometry strictly to lushRange [xa, xb] via Three.js clippingPlanes + soft FX edge fade,
//   and ties visibility to actual style-wipe progress at the camera (zero Pencil/Storm border bleed).
// - Widened tortoise-footprint corridor (origin/lush-g2 @ 551f160, ±48 u ground / ±62 u camera air)
//   aligns natively at zOffset = 0 (temporary -52 interim hack removed).

export const LUSH_DIORAMA_URL = 'models/lush/lush.glb';
export const LUSH_LOAD_LEAD = 260;
const BLENDER_LUSH_ENTRY_X = -756;

// Exact Blender R3.2 AnyShot camera stations from tools/blender/lush_diorama.py (#7148016429),
// converted from Blender (X, Y, Z) to Three.js glTF (X, Z, -Y) for ?cam=r32entry|r32hero|r32deep side-by-side review.
function r32PathCenterY(x) {
  return 11.5 * Math.sin(x * 0.0115 + 0.55) + 6.0 * Math.cos(x * 0.024 - 0.45);
}

function makeR32Station(tx, dz, ldx, ldz, fov) {
  const yc = r32PathCenterY(tx);
  const yl = r32PathCenterY(tx + ldx);
  return Object.freeze({
    pos: Object.freeze([tx, dz, +(-(yc - 1.2)).toFixed(3)]),
    target: Object.freeze([tx + ldx, ldz, +(-(yl - 1.8)).toFixed(3)]),
    fov,
  });
}

export const R32_DEBUG_CAMERAS = Object.freeze({
  r32entry: makeR32Station(-724.0, 27.5, 130.0, 44.0, 42.0),
  r32hero: makeR32Station(-662.0, 28.0, 134.0, 45.5, 44.0),
  r32deep: makeR32Station(-594.0, 28.5, 132.0, 46.5, 40.0),
});

export function getR32DebugCamera(name) {
  if (!name) return null;
  return R32_DEBUG_CAMERAS[String(name).toLowerCase()] || null;
}

export function logDioramaMeshDiagnostics(root, camera) {
  if (!root || !camera) return [];
  root.updateMatrixWorld(true);
  const camP = camera.position;
  const rows = [];
  const wb = new THREE.Box3();
  root.traverse((o) => {
    if (!o.isMesh) return;
    wb.setFromObject(o);
    const minD = wb.isEmpty() ? -1 : wb.distanceToPoint(camP);
    const maxD = wb.isEmpty() ? -1 : Math.max(camP.distanceTo(wb.min), camP.distanceTo(wb.max));
    const row = {
      name: o.name,
      visible: o.visible,
      frustumCulled: o.frustumCulled,
      dist: [+minD.toFixed(1), +maxD.toFixed(1)],
      min: wb.min.toArray().map((n) => +n.toFixed(1)),
      max: wb.max.toArray().map((n) => +n.toFixed(1)),
    };
    rows.push(row);
  });
  console.info(`[lush-diorama:diag] camera.far=${camera.far} cam=${JSON.stringify(camP.toArray().map((n) => +n.toFixed(1)))} meshes=${rows.length}`, JSON.stringify(rows));
  return rows;
}

function resolveRelativeUrl(baseUrl, relPath) {
  if (!relPath) return null;
  if (/^(https?:)?\/\/|^data:|^blob:/.test(relPath)) return relPath;
  const idx = baseUrl.lastIndexOf('/');
  const dir = idx >= 0 ? baseUrl.slice(0, idx + 1) : '';
  return `${dir}${relPath.replace(/^\.?\//, '')}`;
}

function loadExternalTexture(texLoader, url, { srgb = true } = {}) {
  if (!url) return null;
  const applySettings = (t) => {
    if (!t) return;
    t.flipY = false;
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  };
  const tex = texLoader.load(url, (loaded) => {
    applySettings(loaded);
    if (loaded?.image) loaded.needsUpdate = true;
  });
  if (!tex) return null;
  applySettings(tex);
  // Only mark needsUpdate synchronously if image data is already present (e.g. DataTexture in tests);
  // async WebP loads trigger needsUpdate inside onLoad above to avoid WebGLRenderer empty-image warnings.
  if (tex.image) tex.needsUpdate = true;
  return tex;
}

function loadExternalTextures(rootExtras, baseUrl, textureLoader) {
  const manifest = rootExtras?.textures;
  if (!manifest || typeof manifest !== 'object') {
    return { archAlbedo: null, floraAlbedo: null, lightmapRGBA: null, leafAlbedoRGBA: null, owned: [] };
  }
  const loader = textureLoader || new THREE.TextureLoader();
  const owned = [];
  const load = (rel, srgb) => {
    const full = resolveRelativeUrl(baseUrl, rel);
    const t = loadExternalTexture(loader, full, { srgb });
    if (t) owned.push(t);
    return t;
  };
  return {
    archAlbedo: load(manifest.archAlbedo, true),
    floraAlbedo: load(manifest.floraAlbedo, true),
    lightmapRGBA: load(manifest.lightmapRGBA, false),
    leafAlbedoRGBA: load(manifest.leafAlbedoRGBA, true),
    owned,
  };
}

function pickFxColor(mat, userData, isMist) {
  const em = mat?.emissive;
  if (em && (em.r > 0.001 || em.g > 0.001 || em.b > 0.001)) return em.clone();
  const c = userData?.color;
  if (Array.isArray(c) && c.length >= 3) return new THREE.Color(Number(c[0]) || 0, Number(c[1]) || 0, Number(c[2]) || 0);
  const mc = mat?.color;
  if (mc && (mc.r > 0.001 || mc.g > 0.001 || mc.b > 0.001)) return mc.clone();
  return new THREE.Color(isMist ? '#b9d3c6' : '#f2d58a');
}

function makeFxMaterial(mat, kind, userData = null, clipRange = null) {
  const isMist = kind === 'mist';
  const map = mat?.map || null;
  const col = pickFxColor(mat, userData, isMist);
  const hasGrad = isMist && Array.isArray(userData?.color_left) && Array.isArray(userData?.color_right);
  const colLeft = hasGrad
    ? new THREE.Color(Number(userData.color_left[0]) || 0.08, Number(userData.color_left[1]) || 0.30, Number(userData.color_left[2]) || 0.42)
    : col.clone();
  const colRight = hasGrad
    ? new THREE.Color(Number(userData.color_right[0]) || 0.68, Number(userData.color_right[1]) || 0.56, Number(userData.color_right[2]) || 0.28)
    : col.clone();
  const rawOpacity = Number.isFinite(Number(userData?.opacity))
    ? Number(userData.opacity)
    : (Number.isFinite(mat?.opacity) && mat.opacity < 0.99 ? mat.opacity : (isMist ? 0.24 : 0.36));
  // Use Blender's teal-to-gold NormalBlending mist veils (at 0.78x opacity) so far trunks & sky dissolve into warm depth (#7149180656)
  const useNormalMist = isMist && !LUSH_GRADE_OLD;
  const opacity = useNormalMist ? rawOpacity * 0.78 : rawOpacity;
  const clipX = clipRange ? new THREE.Vector2(clipRange[0], clipRange[1]) : new THREE.Vector2(-1e6, 1e6);
  return new THREE.ShaderMaterial({
    uniforms: {
      ...STYLE,
      uMap: { value: map },
      uHasMap: { value: map ? 1.0 : 0.0 },
      uColor: { value: col },
      uColorLeft: { value: colLeft },
      uColorRight: { value: colRight },
      uUseGrad: { value: hasGrad ? 1.0 : 0.0 },
      uOpacity: { value: opacity },
      uDrift: { value: new THREE.Vector2(isMist ? 0.018 : 0.008, isMist ? 0.005 : -0.014) },
      uClipX: { value: clipX },
    },
    transparent: true,
    depthWrite: false,
    blending: useNormalMist ? THREE.NormalBlending : THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vSfW;
      void main() {
        vUv = uv;
        vSfW = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      uniform sampler2D uMap;
      uniform float uHasMap, uOpacity, uUseGrad;
      uniform vec3 uColor, uColorLeft, uColorRight;
      uniform vec2 uDrift, uClipX;
      varying vec2 vUv;
      varying vec3 vSfW;
      void main() {
        if (vSfW.x < uClipX.x || vSfW.x > uClipX.y) discard;
        sfWorld = vSfW;
        float rim;
        float m = styleMask(rim);
        float lushW = (uFrom == 4 ? 1.0 - m : 0.0) + (uTo == 4 ? m : 0.0);
        if (lushW <= 0.001) discard;
        float borderFade = smoothstep(uClipX.x, uClipX.x + 18.0, vSfW.x) * smoothstep(uClipX.y, uClipX.y - 18.0, vSfW.x);
        vec2 uvDrift = vUv + uDrift * uTime;
        vec4 tex = uHasMap > 0.5 ? texture2D(uMap, uvDrift) : vec4(1.0);
        float edgeX = smoothstep(0.0, ${isMist ? '0.36' : '0.22'}, vUv.x) * smoothstep(1.0, ${isMist ? '0.64' : '0.78'}, vUv.x);
        float edgeY = smoothstep(0.0, ${isMist ? '0.32' : '0.18'}, vUv.y) * smoothstep(1.0, ${isMist ? '0.68' : '0.82'}, vUv.y);
        float soft = (0.78 + 0.22 * sfNoise(uvDrift * 4.0 + uTime * 0.05)) * edgeX * edgeY;
        float camNearFade = smoothstep(10.0, 45.0, distance(cameraPosition, vSfW));
        float a = tex.a * uOpacity * soft * lushW * borderFade * camNearFade;
        if (a <= 0.002) discard;
        vec3 baseCol = uUseGrad > 0.5 ? mix(uColorLeft, uColorRight, vUv.x) : uColor;
        gl_FragColor = vec4(toLin(baseCol * tex.rgb), a);
      }
    `,
  });
}

function resolveLightmapScale(obj, mat, rootExtras) {
  const candidates = [
    obj?.userData?.lightmapScale,
    mat?.userData?.lightmapScale,
    rootExtras?.lightmapScale,
  ];
  for (const v of candidates) {
    if (Number.isFinite(Number(v)) && Number(v) > 0) return Number(v);
  }
  return 4.0;
}

function resolveLightmapTexture(obj, mat, sceneExtras, extLightmap) {
  const tex = extLightmap || mat?.lightMap || obj?.userData?.lightmap || sceneExtras?.lightmapTexture || null;
  if (tex) {
    tex.channel = 1;
    tex.colorSpace = THREE.NoColorSpace;
  }
  return tex;
}

function parseLanternColor(userData) {
  const c = userData?.color ?? userData?.lanternColor;
  if (Array.isArray(c) && c.length >= 3) {
    const r = Number(c[0]) || 0;
    const g = Number(c[1]) || 0;
    const b = Number(c[2]) || 0;
    const gain = Math.max(r, g, b) <= 1.5 ? 3.8 : 1.0;
    return [r * gain || 3.6, g * gain || 1.1, b * gain || 0.35];
  }
  if (typeof c === 'string') {
    const tmp = new THREE.Color(c);
    return [tmp.r * 3.8, tmp.g * 3.8, tmp.b * 3.8];
  }
  return [3.6, 1.1, 0.35];
}

// Tie Lush diorama visibility to the actual style-wipe wavefront at the camera (#7146108464):
// - Never visible before the Pencil->Lush wipe reaches the camera.
// - Immediately hidden once the Lush->Storm wipe passes the camera.
export function isLushWipeVisibleAtCamera(look, camPos = null, uFront = null, uRadius = null) {
  if (!look) return false;
  const fromLush = look.from === LOOK.LUSH;
  const toLush = look.to === LOOK.LUSH;
  if (fromLush && toLush) return true;
  if (!fromLush && !toLush) return false;

  if (camPos && uFront && Number.isFinite(uRadius)) {
    const camDist = Math.hypot((camPos.x || 0) - (uFront.x || 0), (camPos.z || 0) - (uFront.z || 0));
    if (toLush) return uRadius >= camDist;
    return uRadius < camDist;
  }
  return toLush ? (look.wipe ?? 0) >= 0.5 : (look.wipe ?? 0) < 0.5;
}

// Move the single Lush wavefront clipping plane cleanly with the style-wipe front (#7147408521):
// - Pure Lush: unclipped (constant = +1e6) so the entire [-840..-160] gorge vista stays visible.
// - Entry (Pencil->Lush): clips ahead of (uFront.x + uRadius) so Pencil never shows Lush ahead of the wave.
// - Exit (Lush->Storm): clips ahead of (uFront.x - uRadius) so the Storm side never shows Lush.
export function updateWavefrontClip(wipePlane, fxMaterials, look, uFront = null, uRadius = null) {
  if (!wipePlane) return;
  const fx = uFront?.x ?? 0;
  const r = Number.isFinite(uRadius) ? uRadius : 1e6;
  let maxX = 1e6;
  if (look && look.from !== look.to) {
    if (look.to === LOOK.LUSH) {
      maxX = fx + r;
    } else if (look.from === LOOK.LUSH) {
      maxX = fx - r;
    }
  }
  wipePlane.normal.set(-1, 0, 0);
  wipePlane.constant = maxX;
  if (fxMaterials) {
    for (let i = 0; i < fxMaterials.length; i++) {
      fxMaterials[i].uniforms.uClipX.value.set(-1e6, maxX);
    }
  }
}

/**
 * Split a world-spanning Lush mesh into ~140 u X-chunks with accurate bounding spheres
 * and frustumCulled = true so off-screen forest geometry is culled on HD 520 (#7195093472).
 */
export function splitMeshIntoXChunks(mesh, { chunkSize = 140, minSpan = 180 } = {}) {
  const geo = mesh?.geometry;
  const pos = geo?.attributes?.position;
  if (!pos || pos.count < 9) return null;

  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const scaleX = Math.abs(mesh.scale?.x || 1);
  if (!bb || (bb.max.x - bb.min.x) * scaleX < minSpan) return null;

  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  if (triCount <= 0) return null;

  const localChunk = chunkSize / Math.max(scaleX, 1e-4);
  const buckets = new Map();
  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
    const b = Math.floor(cx / localChunk);
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b).push(i0, i1, i2);
  }
  if (buckets.size <= 1) return null;

  const attrNames = Object.keys(geo.attributes);
  const chunks = [];
  for (const [bKey, vertIndices] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const cg = new THREE.BufferGeometry();
    // Remap used vertices compactly per chunk so VRAM stays ~1x
    const remap = new Map();
    const used = [];
    const newIndices = new Uint32Array(vertIndices.length);
    for (let k = 0; k < vertIndices.length; k++) {
      const orig = vertIndices[k];
      let mapped = remap.get(orig);
      if (mapped === undefined) {
        mapped = used.length;
        remap.set(orig, mapped);
        used.push(orig);
      }
      newIndices[k] = mapped;
    }
    for (const aName of attrNames) {
      const src = geo.attributes[aName];
      const itemSize = src.itemSize;
      const arr = new Float32Array(used.length * itemSize);
      // Use getX/Y/Z/W so KHR_mesh_quantization normalized integer & interleaved attributes dequantize cleanly
      for (let u = 0; u < used.length; u++) {
        const oi = used[u];
        const base = u * itemSize;
        arr[base] = src.getX(oi);
        if (itemSize > 1) arr[base + 1] = src.getY(oi);
        if (itemSize > 2) arr[base + 2] = src.getZ(oi);
        if (itemSize > 3) arr[base + 3] = src.getW(oi);
      }
      cg.setAttribute(aName, new THREE.BufferAttribute(arr, itemSize, false));
    }
    cg.setIndex(new THREE.BufferAttribute(newIndices, 1));
    cg.computeBoundingBox();
    cg.computeBoundingSphere();

    const cm = new THREE.Mesh(cg, mesh.material);
    cm.name = `${mesh.name}_chunk_${bKey}`;
    cm.position.copy(mesh.position);
    cm.quaternion.copy(mesh.quaternion);
    cm.scale.copy(mesh.scale);
    cm.renderOrder = mesh.renderOrder;
    cm.frustumCulled = true;
    cm.userData = { ...mesh.userData, isXChunk: true, sourceMeshName: mesh.name };
    chunks.push(cm);
  }
  return chunks;
}

export function prepareLushDiorama(gltf, opts = {}) {
  const scene = gltf?.scene || gltf;
  const root = new THREE.Group();
  root.name = 'lush-diorama-glb';
  scene.updateMatrixWorld(true);

  const rootExtras = {
    ...(gltf?.asset?.extras || {}),
    ...(gltf?.parser?.json?.asset?.extras || {}),
    ...(gltf?.parser?.json?.extras || {}),
    ...(gltf?.userData || {}),
    ...(scene?.userData || {}),
    ...(opts?.extras || {}),
  };

  const baseUrl = opts?.baseUrl || LUSH_DIORAMA_URL;
  const extTex = opts?.skipVisualTextures
    ? { archAlbedo: null, floraAlbedo: null, lightmapRGBA: null, leafAlbedoRGBA: null, owned: [] }
    : loadExternalTextures(rootExtras, baseUrl, opts?.textureLoader);
  const lushRange = opts?.lushRange || null;
  // Dynamic wavefront clipping plane (#7147408521): unclipped (+1e6) during pure Lush so the full
  // [-840..-160] vista renders intact, and tracks the style-wipe front during Pencil->Lush & Lush->Storm.
  const wipePlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e6);
  const clipPlanes = [wipePlane];
  const fxMaterials = [];

  const lanternBuckets = new Map();
  const stats = {
    meshes: 0,
    lightmapped: 0,
    archMeshes: 0,
    floraMeshes: 0,
    leaves: 0,
    fxShafts: 0,
    fxMist: 0,
    fxMistActive: 0,
    xChunksCreated: 0,
    lanterns: 0,
    lanternsSkipped: 0,
    lanternGlowMeshes: 0,
    lanternDeadMeshes: 0,
    clippedMaterials: 0,
  };
  const tmpPos = new THREE.Vector3();

  scene.traverse((o) => {
    const name = o.name || '';
    if (/^LANTERN_/i.test(name) && !o.isMesh) {
      if (o.userData?.lit === false || o.userData?.intensity === 0) {
        stats.lanternsSkipped += 1;
        return;
      }
      o.getWorldPosition(tmpPos);
      const col = parseLanternColor(o.userData);
      const key = col.map((n) => n.toFixed(2)).join(',');
      if (!lanternBuckets.has(key)) lanternBuckets.set(key, { color: col, positions: [] });
      lanternBuckets.get(key).positions.push([tmpPos.x, tmpPos.y, tmpPos.z]);
      stats.lanterns += 1;
      return;
    }

    if (!o.isMesh) return;
    if (/^COL_/i.test(name)) {
      // Collision-only geometry from Gate 2 bake: always hidden from rendering (#7194171429)
      o.visible = false;
      o.userData.noTouch = true;
      o.raycast = () => {};
      return;
    }
    stats.meshes += 1;

    const firstMat = Array.isArray(o.material) ? o.material[0] : o.material;
    const firstMatName = firstMat?.name || '';

    if (/^FX_SHAFT_/i.test(name) || /^mat_fx_shaft/i.test(firstMatName)) {
      o.material = makeFxMaterial(firstMat, 'shaft', o.userData, null);
      fxMaterials.push(o.material);
      o.userData.noTouch = true;
      o.raycast = () => {};
      stats.fxShafts += 1;
      return;
    }

    if (/^FX_MIST_/i.test(name) || /^mat_fx_mist/i.test(firstMatName)) {
      o.material = makeFxMaterial(firstMat, 'mist', o.userData, null);
      fxMaterials.push(o.material);
      o.userData.noTouch = true;
      o.raycast = () => {};
      stats.fxMist += 1;
      // Cap active full-screen mist veils to 2 (unless ?lushmist=all) to slash HD 520 overdraw (#7195093472)
      if (!LUSH_MIST_ALL && stats.fxMist > 2) {
        o.visible = false;
      } else {
        stats.fxMistActive += 1;
      }
      return;
    }

    const hasUv1 = Boolean(o.geometry?.attributes?.uv1);
    const hasVertexColor = Boolean(o.geometry?.attributes?.color);
    const isLeafNode = /^LEAF_/i.test(name);

    const patchMat = (m) => {
      const mName = m?.name || '';
      const cloned = m.clone();
      const isArch = mName === 'MAT_LUSH_ARCH';
      const isFlora = mName === 'MAT_LUSH_FLORA';
      const isLeaf = isLeafNode || /^MAT_LEAF_/i.test(mName);
      const isLanternGlow = mName === 'mat_lantern_glow';
      const isLanternDead = mName === 'mat_lantern_dead';

      if (isArch && extTex.archAlbedo) {
        cloned.map = extTex.archAlbedo;
        cloned.color?.setRGB(1, 1, 1);
        stats.archMeshes += 1;
      } else if (isFlora && extTex.floraAlbedo) {
        cloned.map = extTex.floraAlbedo;
        cloned.color?.setRGB(1, 1, 1);
        stats.floraMeshes += 1;
      } else if (isLeaf) {
        if (extTex.leafAlbedoRGBA) {
          cloned.map = extTex.leafAlbedoRGBA;
          cloned.color?.setRGB(1, 1, 1);
        }
        cloned.alphaTest = 0.5;
        cloned.side = THREE.DoubleSide;
        cloned.transparent = false;
        cloned.alphaToCoverage = false;
        cloned.depthWrite = true;
        if (hasVertexColor) cloned.vertexColors = true;
      } else if (isLanternGlow) {
        stats.lanternGlowMeshes += 1;
        // Keep warm amber-red emissive lantern glass excluded from Lush green-gold grade boost (#7149180656)
        const glowMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(2.4, 0.68, 0.14),
          side: THREE.DoubleSide,
          clippingPlanes: clipPlanes || [],
        });
        glowMat.name = 'mat_lantern_glow';
        glowMat.userData.isEmissiveLantern = true;
        if (clipPlanes) stats.clippedMaterials += 1;
        return glowMat;
      } else if (isLanternDead) {
        cloned.emissive?.setRGB(0, 0, 0);
        cloned.emissiveIntensity = 0;
        stats.lanternDeadMeshes += 1;
      }

      const lm = hasUv1 ? resolveLightmapTexture(o, cloned, rootExtras, extTex.lightmapRGBA) : null;
      const lmScale = resolveLightmapScale(o, cloned, rootExtras);
      if (lm) cloned.lightMap = null;
      if (lm) stats.lightmapped += 1;
      const stylized = stylize(cloned, null, {
        foliage: isLeaf,
        diorama: true,
        lightmap: lm,
        lightmapScale: lmScale,
      });
      if (clipPlanes) {
        stylized.clippingPlanes = clipPlanes;
        stats.clippedMaterials += 1;
      }
      return stylized;
    };

    const isLeafMesh = isLeafNode || /^MAT_LEAF_/i.test(firstMatName);
    if (isLeafMesh) stats.leaves += 1;
    o.material = Array.isArray(o.material) ? o.material.map(patchMat) : patchMat(o.material);
    // Opaque trunks/terrain render first (renderOrder 0), alpha-tested leaves after (renderOrder 1) for early-Z (#7195093472)
    o.renderOrder = isLeafMesh ? 1 : 0;
    o.frustumCulled = false;
  });

  // Split world-spanning ENV_* and LEAF_* meshes into ~140 u X-chunks with frustumCulled = true (#7195093472)
  if (!LUSH_CHUNKS_OFF && opts?.splitXChunks !== false) {
    const toSplit = [];
    scene.traverse((o) => {
      if (o.isMesh && o.visible && /^(ENV_|LEAF_)/i.test(o.name || '')) toSplit.push(o);
    });
    for (const m of toSplit) {
      const chunks = splitMeshIntoXChunks(m, { chunkSize: opts?.chunkSize ?? 140 });
      if (chunks && chunks.length > 1 && m.parent) {
        for (const ch of chunks) m.parent.add(ch);
        m.visible = false;
        m.userData.replacedByChunks = true;
        stats.xChunksCreated += chunks.length;
      }
    }
  }

  root.add(scene);

  for (const { color, positions } of lanternBuckets.values()) {
    const pts = glowPoints(positions, { color, size: 7.5, gain: 1.35, base: 0.35, pulse: 0.25 });
    pts.name = 'lush-diorama-lanterns';
    root.add(pts);
  }

  // World placement: widened corridor (origin/lush-g2 @ 551f160) aligns natively at z = 0;
  // shift X only if a custom sprint places Lush outside the gorge span.
  const bbox = new THREE.Box3().setFromObject(scene);
  let xOffset = 0;
  if (lushRange && !bbox.isEmpty()) {
    const [xa, xb] = lushRange;
    if (xa < bbox.min.x + 20 || xb > bbox.max.x - 40) {
      xOffset = xa - BLENDER_LUSH_ENTRY_X;
      root.position.x = xOffset;
    }
  }
  const zOffset = Number.isFinite(opts?.zOffset) ? opts.zOffset : 0;
  root.position.z = zOffset;

  const bounds = {
    min: bbox.isEmpty() ? [0, 0, 0] : bbox.min.toArray().map((n) => +n.toFixed(2)),
    max: bbox.isEmpty() ? [0, 0, 0] : bbox.max.toArray().map((n) => +n.toFixed(2)),
    lushRange: lushRange ? lushRange.map((n) => +n.toFixed(2)) : null,
    xOffset: +xOffset.toFixed(2),
    zOffset: +zOffset.toFixed(2),
  };
  if (opts?.logBounds !== false && !bbox.isEmpty()) {
    console.info(
      `[lush-diorama] bbox=[${bounds.min.join(',')}]..[${bounds.max.join(',')}] vs lushRange=${JSON.stringify(bounds.lushRange)} xOffset=${bounds.xOffset} zOffset=${bounds.zOffset}`,
    );
  }

  const dispose = () => {
    for (const t of extTex.owned) t.dispose?.();
    extTex.owned.length = 0;
  };

  return { object: root, stats, bounds, wipePlane, fxMaterials, clipPlanes, dispose };
}

export function setProceduralLushVisible(propsObject, visible) {
  if (!propsObject) return;
  propsObject.userData.lushDioramaActive = !visible;
  propsObject.traverse((o) => {
    if (o.name === 'lush-world-window' || o.userData?.isProceduralLush) {
      o.visible = visible;
    }
  });
}

export function createLushDioramaLoader({
  url = LUSH_DIORAMA_URL,
  lushRange = null,
  propsObject = null,
  loader = null,
  textureLoader = null,
  zOffset = 0,
  forceActive = false,
  onLoaded = null,
  onError = null,
} = {}) {
  const container = new THREE.Group();
  container.name = 'lush-diorama-container';
  container.visible = false;

  let state = 'idle'; // idle | loading | ready | failed
  let prepared = null;
  let disposed = false;

  const isNearLush = (gx) => {
    if (forceActive) return true;
    if (!lushRange) return false;
    const [xa, xb] = lushRange;
    return gx >= xa - LUSH_LOAD_LEAD && gx <= xb + LUSH_LOAD_LEAD;
  };

  const triggerLoad = () => {
    if (state !== 'idle' || disposed) return;
    state = 'loading';
    const gltfLoader = loader || makeGLTFLoader();
    gltfLoader.load(
      url,
      (gltf) => {
        if (disposed) return;
        prepared = prepareLushDiorama(gltf, {
          baseUrl: url,
          lushRange: forceActive ? null : lushRange,
          textureLoader,
          zOffset,
          splitXChunks: !forceActive,
          skipVisualTextures: Boolean(forceActive),
        });
        if (forceActive) {
          // In PLATE_MODE keep all visual Lush meshes hidden permanently; only COL_* depth occluders render (#7219023835)
          prepared.object.traverse((o) => {
            if ((o.isMesh || o.isPoints) && !/^COL_/i.test(o.name || '')) o.visible = false;
          });
        }
        container.add(prepared.object);
        state = 'ready';
        setProceduralLushVisible(propsObject, false);
        onLoaded?.(prepared);
      },
      undefined,
      (err) => {
        if (disposed) return;
        state = 'failed';
        onError?.(err);
      },
    );
  };

  return {
    object: container,
    get state() { return state; },
    get stats() { return prepared?.stats || null; },
    get bounds() { return prepared?.bounds || null; },
    get isActive() { return state === 'ready' && container.visible; },
    isNearLush,
    update(gx, look = null, camPos = null, uFront = null, uRadius = null) {
      const near = isNearLush(gx);
      if (near && state === 'idle') triggerLoad();
      const visibleByWipe = forceActive
        ? true
        : (look ? isLushWipeVisibleAtCamera(look, camPos, uFront, uRadius) : near);
      container.visible = state === 'ready' && visibleByWipe;
      if (prepared?.wipePlane && !forceActive) {
        updateWavefrontClip(prepared.wipePlane, prepared.fxMaterials, look, uFront, uRadius);
      }
      if (state === 'ready' && propsObject) {
        propsObject.userData.lushDioramaActive = true;
      }
    },
    dispose() {
      disposed = true;
      prepared?.dispose?.();
      if (propsObject) setProceduralLushVisible(propsObject, true);
      container.clear();
    },
  };
}
