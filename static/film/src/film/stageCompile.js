// Pure helpers to split Stage shader compilation and warm-up across yielded ticks
// and skip hidden legacy world subtrees when every timeline world is plated.

export const TEXTURE_KEYS = Object.freeze([
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'lightMap',
  'bumpMap',
]);

export function isAllWorldsPlated({ plateMode, debugCam, looks, plateConfigs }) {
  return Boolean(
    plateMode &&
      !debugCam &&
      Array.isArray(looks) &&
      looks.length > 0 &&
      plateConfigs &&
      looks.every((l) => Boolean(plateConfigs[l?.id])),
  );
}

function uniqueNonNull(list, skipSet = null) {
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || seen.has(item)) continue;
    if (skipSet && skipSet.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function selectWarmRoots({ allPlated, gallery, hands, filmRoots = [], sceneChildren = [] }) {
  const galleryRoots = uniqueNonNull([gallery, hands]);
  const gallerySkip = gallery ? new Set([gallery]) : null;
  if (allPlated) {
    return {
      galleryRoots,
      filmRoots: uniqueNonNull(filmRoots, gallerySkip),
    };
  }
  const nonLightChildren = [];
  for (let i = 0; i < sceneChildren.length; i++) {
    const child = sceneChildren[i];
    if (!child || child.isLight) continue;
    nonLightChildren.push(child);
  }
  return {
    galleryRoots,
    filmRoots: uniqueNonNull(nonLightChildren, gallerySkip),
  };
}

function isRenderable(obj) {
  return Boolean(obj && (obj.isMesh || obj.isPoints || obj.isLine || obj.isSprite) && obj.material);
}

function materialVariantKey(mat, obj) {
  const attrs = obj.geometry?.attributes;
  const morphPos = obj.geometry?.morphAttributes?.position;
  return [
    mat.id,
    obj.isSkinnedMesh ? 1 : 0,
    obj.isInstancedMesh ? 1 : 0,
    obj.isPoints ? 1 : 0,
    obj.isLine ? 1 : 0,
    obj.isSprite ? 1 : 0,
    obj.receiveShadow ? 1 : 0,
    attrs?.color ? 1 : 0,
    attrs?.tangent ? 1 : 0,
    attrs?.uv1 ? 1 : 0,
    morphPos?.length ? 1 : 0,
  ].join('|');
}

function traverseFiltered(root, exclude, visit) {
  if (!root || exclude?.(root)) return;
  visit(root);
  const children = root.children;
  if (!children?.length) return;
  for (let i = 0; i < children.length; i++) {
    traverseFiltered(children[i], exclude, visit);
  }
}

export function collectCompileTargets(roots, { exclude = null } = {}) {
  const seenKeys = new Set();
  const targets = [];
  const list = Array.isArray(roots) ? roots : [];
  for (let i = 0; i < list.length; i++) {
    traverseFiltered(list[i], exclude, (obj) => {
      if (!isRenderable(obj)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      let hasNew = false;
      const keys = [];
      for (let j = 0; j < mats.length; j++) {
        const m = mats[j];
        if (!m) continue;
        const key = materialVariantKey(m, obj);
        keys.push(key);
        if (!seenKeys.has(key)) hasNew = true;
      }
      if (!hasNew) return;
      for (let j = 0; j < keys.length; j++) seenKeys.add(keys[j]);
      targets.push(obj);
    });
  }
  return targets;
}

export function collectRootTextures(roots, { exclude = null } = {}) {
  const seen = new Set();
  const textures = [];
  const pushTex = (tex) => {
    if (tex?.isTexture && !seen.has(tex)) {
      seen.add(tex);
      textures.push(tex);
    }
  };
  const list = Array.isArray(roots) ? roots : [];
  for (let i = 0; i < list.length; i++) {
    traverseFiltered(list[i], exclude, (obj) => {
      const mat = obj.material;
      if (!mat) return;
      const mats = Array.isArray(mat) ? mat : [mat];
      for (let j = 0; j < mats.length; j++) {
        const m = mats[j];
        if (!m) continue;
        for (let k = 0; k < TEXTURE_KEYS.length; k++) pushTex(m[TEXTURE_KEYS[k]]);
        if (m.uniforms) {
          const vals = Object.values(m.uniforms);
          for (let k = 0; k < vals.length; k++) pushTex(vals[k]?.value);
        }
      }
    });
  }
  return textures;
}

export function defaultYield() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function compileTargetsChunked(
  targets,
  compileOne,
  { isAlive = () => true, yieldFn = defaultYield, now = () => performance.now(), onSlice = null } = {},
) {
  const list = Array.isArray(targets) ? targets : [];
  const jobs = [];
  let maxSliceMs = 0;
  for (let i = 0; i < list.length; i++) {
    if (!isAlive()) return { cancelled: true, count: jobs.length, maxSliceMs };
    const t0 = now();
    jobs.push(Promise.resolve(compileOne(list[i])));
    const slice = now() - t0;
    if (slice > maxSliceMs) maxSliceMs = slice;
    onSlice?.(slice);
    await yieldFn();
  }
  await Promise.all(jobs);
  return { cancelled: !isAlive(), count: jobs.length, maxSliceMs };
}

export async function runBatched(
  items,
  batchSize,
  fn,
  { isAlive = () => true, yieldFn = defaultYield, now = () => performance.now(), onSlice = null } = {},
) {
  const list = Array.isArray(items) ? items : [];
  const step = Math.max(1, Number(batchSize) || 1);
  let count = 0;
  let maxSliceMs = 0;
  for (let i = 0; i < list.length; i += step) {
    if (!isAlive()) return { cancelled: true, count, maxSliceMs };
    const end = Math.min(list.length, i + step);
    const t0 = now();
    for (let j = i; j < end; j++) {
      fn(list[j], j);
      count++;
    }
    const slice = now() - t0;
    if (slice > maxSliceMs) maxSliceMs = slice;
    onSlice?.(slice);
    await yieldFn();
  }
  return { cancelled: !isAlive(), count, maxSliceMs };
}
