import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { COLLIDE_OFF } from './flags';

/**
 * Item 1 (#7163058828): World collision system powered by three-mesh-bvh (0 extra draw calls).
 * - Prefers explicit `COL_*` meshes exported in diorama GLBs (auto-hides them from rendering).
 * - Falls back to simplified solid render meshes (skipping FX_*, LEAF_*, *_HULL, mist/shafts/noTouch).
 * - Sphere-vs-BVH slide response for Explore mode, camera, and balcony anchor.
 * - Ground raycast + horizontal repulsion for creatures.
 * - Behind `?collide=off` (enabled by default).
 */

const _box = new THREE.Box3();
const _closest = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _instMat = new THREE.Matrix4();
const _worldMat = new THREE.Matrix4();
const _ray = new THREE.Ray();

const SKIP_NAME_RE = /^(FX_|LEAF_|MIST|SHAFT|CLOUD|SKY|WATER|OCEAN)|(_HULL|_OUTLINE|hull|outline)$/i;

function isColliderCandidate(mesh, onlyCol) {
  if (!mesh?.isMesh || !mesh.geometry?.attributes?.position) return false;
  const name = mesh.name || '';
  const isCol = /^COL_/i.test(name);
  if (onlyCol) return isCol;
  if (isCol) return false;
  if (SKIP_NAME_RE.test(name)) return false;
  if (mesh.userData?.noTouch || mesh.userData?.hull || mesh.userData?.isFx) return false;
  if (mesh.material?.transparent && !mesh.material?.alphaTest) return false;
  return true;
}

function appendMeshTriangles(mesh, outPositions, triStride = 1) {
  const geo = mesh.geometry;
  const pos = geo.attributes.position;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  if (triCount <= 0) return;

  const isInst = Boolean(mesh.isInstancedMesh);
  const instCount = isInst ? Math.min(mesh.count || 0, 256) : 1;

  for (let inst = 0; inst < instCount; inst++) {
    if (isInst) {
      mesh.getMatrixAt(inst, _instMat);
      _worldMat.multiplyMatrices(mesh.matrixWorld, _instMat);
    } else {
      _worldMat.copy(mesh.matrixWorld);
    }
    for (let t = 0; t < triCount; t += triStride) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      _vA.fromBufferAttribute(pos, i0).applyMatrix4(_worldMat);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(_worldMat);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(_worldMat);
      outPositions.push(_vA.x, _vA.y, _vA.z, _vB.x, _vB.y, _vB.z, _vC.x, _vC.y, _vC.z);
    }
  }
}

/**
 * Build a merged CPU-only MeshBVH collider from one or more Object3D roots.
 * Prefers `COL_*` meshes when present (and hides them from rendering); otherwise falls back
 * to decimated solid render meshes capped around `maxTris`.
 */
export function buildWorldCollider(roots, { maxTris = 24000 } = {}) {
  const rootList = (Array.isArray(roots) ? roots : [roots]).filter(Boolean);
  const colMeshes = [];
  const fallbackMeshes = [];

  for (const r of rootList) {
    r.updateMatrixWorld(true);
    r.traverse((o) => {
      if (isColliderCandidate(o, true)) {
        o.visible = false; // COL_* meshes are collision-only, never rendered
        colMeshes.push(o);
      } else if (isColliderCandidate(o, false)) {
        fallbackMeshes.push(o);
      }
    });
  }

  const usedColMeshes = colMeshes.length > 0;
  const chosen = usedColMeshes ? colMeshes : fallbackMeshes;

  let rawTris = 0;
  for (const m of chosen) {
    const g = m.geometry;
    const tc = g.index ? Math.floor(g.index.count / 3) : Math.floor(g.attributes.position.count / 3);
    rawTris += tc * (m.isInstancedMesh ? Math.min(m.count || 0, 256) : 1);
  }
  const triStride = rawTris > maxTris ? Math.max(1, Math.ceil(rawTris / maxTris)) : 1;

  const verts = [];
  for (const m of chosen) {
    appendMeshTriangles(m, verts, triStride);
  }

  const triCount = Math.floor(verts.length / 9);
  if (triCount === 0) {
    return {
      bvh: null,
      geometry: null,
      triCount: 0,
      usedColMeshes,
      resolveSphereSlide: () => ({ hit: false, iterations: 0, pushDist: 0 }),
      raycastGround: (_x, _z, { fallbackY = 0 } = {}) => fallbackY,
      computeRepulsion: (_pos, _r, out) => (out ? out.set(0, 0, 0) : new THREE.Vector3()),
      dispose() {},
    };
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geometry.computeBoundingBox();
  const bvh = new MeshBVH(geometry, { maxLeafTris: 12 });

  const resolveSphereSlide = (pos, radius = 1.6, { maxIterations = 4, minGroundY = null } = {}) => {
    let anyHit = false;
    let totalPush = 0;
    let iterations = 0;
    const rSq = radius * radius;

    for (let iter = 0; iter < maxIterations; iter++) {
      let iterHit = false;
      _box.min.set(pos.x - radius, pos.y - radius, pos.z - radius);
      _box.max.set(pos.x + radius, pos.y + radius, pos.z + radius);

      bvh.shapecast({
        intersectsBounds: (box) => box.intersectsBox(_box),
        intersectsTriangle: (tri) => {
          tri.closestPointToPoint(pos, _closest);
          _delta.subVectors(pos, _closest);
          const d2 = _delta.lengthSq();
          if (d2 < rSq) {
            const dist = Math.sqrt(d2);
            const push = radius - dist;
            if (dist > 1e-5) {
              _delta.multiplyScalar(push / dist);
            } else {
              // Sphere center lies directly on triangle: push along triangle normal
              tri.getNormal(_delta).multiplyScalar(radius);
            }
            pos.add(_delta);
            totalPush += push;
            iterHit = true;
            anyHit = true;
            _box.min.set(pos.x - radius, pos.y - radius, pos.z - radius);
            _box.max.set(pos.x + radius, pos.y + radius, pos.z + radius);
          }
          return false;
        },
      });

      iterations = iter + 1;
      if (!iterHit) break;
    }

    if (minGroundY != null && pos.y < minGroundY) {
      pos.y = minGroundY;
      anyHit = true;
    }

    return { hit: anyHit, iterations, pushDist: totalPush };
  };

  const raycastGround = (x, z, { fromY = 45, maxDist = 90, fallbackY = 0 } = {}) => {
    _ray.origin.set(x, fromY, z);
    _ray.direction.set(0, -1, 0);
    const hit = bvh.raycastFirst(_ray, THREE.DoubleSide, 0, maxDist);
    return hit ? hit.point.y : fallbackY;
  };

  const computeRepulsion = (pos, radius = 3.2, out = new THREE.Vector3()) => {
    out.set(0, 0, 0);
    const rSq = radius * radius;
    _box.min.set(pos.x - radius, pos.y - radius, pos.z - radius);
    _box.max.set(pos.x + radius, pos.y + radius, pos.z + radius);

    bvh.shapecast({
      intersectsBounds: (box) => box.intersectsBox(_box),
      intersectsTriangle: (tri) => {
        tri.closestPointToPoint(pos, _closest);
        _delta.subVectors(pos, _closest);
        const d2 = _delta.lengthSq();
        if (d2 > 1e-5 && d2 < rSq) {
          const dist = Math.sqrt(d2);
          const weight = (radius - dist) / radius;
          out.addScaledVector(_delta, weight / dist);
        }
        return false;
      },
    });
    return out;
  };

  return {
    bvh,
    geometry,
    triCount,
    usedColMeshes,
    resolveSphereSlide,
    raycastGround,
    computeRepulsion,
    dispose() {
      geometry.dispose();
    },
  };
}

/**
 * High-level collision manager aggregating per-source BVH colliders (diorama, props, cathedral).
 * Clean no-op when `enabled` is false (`?collide=off`).
 */
export function createCollisionManager({ enabled = !COLLIDE_OFF } = {}) {
  const sources = new Map();
  const _tmpRep = new THREE.Vector3();

  return {
    enabled: Boolean(enabled),
    setSource(key, root, opts) {
      if (!this.enabled || !root) return null;
      const prev = sources.get(key);
      prev?.dispose?.();
      const col = buildWorldCollider(root, opts);
      if (col.triCount > 0) sources.set(key, col);
      else sources.delete(key);
      return col;
    },
    removeSource(key) {
      const prev = sources.get(key);
      if (prev) {
        prev.dispose();
        sources.delete(key);
      }
    },
    getStats() {
      let totalTris = 0;
      let colSources = 0;
      for (const c of sources.values()) {
        totalTris += c.triCount;
        if (c.usedColMeshes) colSources++;
      }
      return { enabled: this.enabled, sourceCount: sources.size, totalTris, colSources };
    },
    resolveCamera(pos, radius = 1.6, opts = {}) {
      if (!this.enabled) return { hit: false, iterations: 0, pushDist: 0 };
      let hit = false;
      let pushDist = 0;
      let iterations = 0;
      for (const c of sources.values()) {
        const r = c.resolveSphereSlide(pos, radius, opts);
        if (r.hit) hit = true;
        pushDist += r.pushDist;
        iterations = Math.max(iterations, r.iterations);
      }
      if (opts.minGroundY != null && pos.y < opts.minGroundY) {
        pos.y = opts.minGroundY;
        hit = true;
      }
      return { hit, iterations, pushDist };
    },
    raycastGround(x, z, opts = {}) {
      const fallbackY = opts.fallbackY ?? 0;
      if (!this.enabled || sources.size === 0) return fallbackY;
      let bestY = -Infinity;
      for (const c of sources.values()) {
        const y = c.raycastGround(x, z, { ...opts, fallbackY: -Infinity });
        if (y > bestY) bestY = y;
      }
      return Number.isFinite(bestY) ? bestY : fallbackY;
    },
    computeRepulsion(pos, radius = 3.2, out = new THREE.Vector3()) {
      out.set(0, 0, 0);
      if (!this.enabled || sources.size === 0) return out;
      for (const c of sources.values()) {
        c.computeRepulsion(pos, radius, _tmpRep);
        out.add(_tmpRep);
      }
      return out;
    },
    dispose() {
      for (const c of sources.values()) c.dispose();
      sources.clear();
    },
  };
}
