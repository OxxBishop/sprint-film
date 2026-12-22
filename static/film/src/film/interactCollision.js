import * as THREE from 'three';

/**
 * Shared pure collision primitives for every interactable object in the film:
 * - Lush pods/buds (ellipsoid matching real fruit_bloom_v4.glb bounds)
 * - Hanging balcony lantern (live swinging capsule)
 * - Balcony left/right posts & brackets (Box3)
 * - Storm mirage touch target (unprojected from touch_uv onto reachable balcony plane)
 * - Tortoise head/neck vs balcony rider clearance box
 * - Clickable crates/panes (Box3)
 */

const _tmpV0 = new THREE.Vector3();
const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpRayO = new THREE.Vector3();
const _tmpRayD = new THREE.Vector3();
const _tmpBalcInv = new THREE.Matrix4();
const _tmpPts = [];

export const BALCONY_RIDER_CLEAR_BOX = new THREE.Box3(
  new THREE.Vector3(-1.65, -1.35, -1.45),
  new THREE.Vector3(1.48, 0.90, 1.45),
);

/**
 * Build an ellipsoid collider for a Lush pod/bud in world space.
 * Real fruit_bloom_v4.glb bounds: x/z in [-0.549, +0.542], y in [-1.60, +0.22] relative to stem cap.
 * The pod belly hangs downward from `pod.pos`.
 */
export function getPodEllipsoid(pod, out = null) {
  const res = out || { center: new THREE.Vector3(), rx: 0.055, ry: 0.08, rz: 0.055 };
  if (!pod?.pos) {
    res.center.set(0, 0, 0);
    res.rx = res.ry = res.rz = 0.055;
    return res;
  }
  const scale = Number(pod.scale) || 0.1;
  const openAmt = Math.min(1, Math.max(0, Number(pod.openAmt) || 0));
  const openBoost = 1 + 0.15 * openAmt;
  const rx = Math.max(0.052, (Number(pod.diameterM) || scale * 1.09) * 0.5) * openBoost;
  const ry = Math.max(0.075, (Number(pod.lengthM) || scale * 1.60) * 0.5);
  const rz = rx;
  res.rx = rx;
  res.ry = ry;
  res.rz = rz;
  const px = Number(pod.pos.x ?? pod.pos[0]) || 0;
  const py = Number(pod.pos.y ?? pod.pos[1]) || 0;
  const pz = Number(pod.pos.z ?? pod.pos[2]) || 0;
  res.center.set(px, py - ry * 0.92, pz);
  if (pod.yieldOffset) {
    res.center.x += Number(pod.yieldOffset.x ?? pod.yieldOffset[0]) || 0;
    res.center.y += Number(pod.yieldOffset.y ?? pod.yieldOffset[1]) || 0;
    res.center.z += Number(pod.yieldOffset.z ?? pod.yieldOffset[2]) || 0;
  }
  return res;
}

/**
 * Evaluate point penetration against an axis-aligned ellipsoid expanded by `margin`.
 * Returns `{ pen, normal }` where `pen > 0` means the point is inside the ellipsoid
 * and `normal` is the unit outward normal to push the point clear.
 */
export function evalEllipsoidPenetration(pt, ell, margin = 0, outNormal = null) {
  const rx = Math.max(1e-4, ell.rx + margin);
  const ry = Math.max(1e-4, ell.ry + margin);
  const rz = Math.max(1e-4, ell.rz + margin);
  const dx = pt.x - ell.center.x;
  const dy = pt.y - ell.center.y;
  const dz = pt.z - ell.center.z;
  const nx = dx / rx;
  const ny = dy / ry;
  const nz = dz / rz;
  const q = nx * nx + ny * ny + nz * nz;
  if (q >= 1) return { pen: 0, normal: null };

  const sqrtQ = Math.sqrt(q);
  const norm = outNormal || new THREE.Vector3();
  if (sqrtQ < 1e-6) {
    norm.set(0, 1, 0);
    return { pen: Math.min(rx, ry, rz), normal: norm };
  }
  // Exact radial point on the ellipsoid boundary along center -> pt ray
  const bx = ell.center.x + dx / sqrtQ;
  const by = ell.center.y + dy / sqrtQ;
  const bz = ell.center.z + dz / sqrtQ;
  const pen = Math.hypot(bx - pt.x, by - pt.y, bz - pt.z);

  // Outward surface gradient normal
  norm.set(dx / (rx * rx), dy / (ry * ry), dz / (rz * rz));
  if (norm.lengthSq() < 1e-12) norm.set(dx, dy, dz);
  if (norm.lengthSq() < 1e-12) norm.set(0, 1, 0);
  else norm.normalize();
  return { pen, normal: norm };
}

/**
 * Evaluate point penetration against a capsule segment `(cap.a, cap.b)` with `cap.radius`.
 */
export function evalCapsulePenetration(pt, cap, margin = 0, outNormal = null) {
  if (!cap?.a || !cap?.b) return { pen: 0, normal: null };
  const ab = _tmpV0.subVectors(cap.b, cap.a);
  const abLenSq = ab.lengthSq();
  let t = 0;
  if (abLenSq > 1e-10) {
    t = Math.min(1, Math.max(0, _tmpV1.subVectors(pt, cap.a).dot(ab) / abLenSq));
  }
  const closest = _tmpV2.copy(cap.a).addScaledVector(ab, t);
  const dx = pt.x - closest.x;
  const dy = pt.y - closest.y;
  const dz = pt.z - closest.z;
  const d = Math.hypot(dx, dy, dz);
  const r = (Number(cap.radius) || 0.08) + margin;
  if (d >= r) return { pen: 0, normal: null };
  const norm = outNormal || new THREE.Vector3();
  if (d < 1e-6) {
    // Push horizontally away from axis if centered exactly on it
    norm.set(-1, 0, 0);
  } else {
    norm.set(dx / d, dy / d, dz / d);
  }
  return { pen: r - d, normal: norm };
}

/**
 * Evaluate point penetration against an axis-aligned Box3 expanded by `margin`.
 * Computes minimum penetration face and outward axis normal.
 */
export function evalBoxPenetration(pt, box, margin = 0, outNormal = null) {
  if (!box || box.isEmpty?.()) return { pen: 0, normal: null };
  const minX = box.min.x - margin;
  const minY = box.min.y - margin;
  const minZ = box.min.z - margin;
  const maxX = box.max.x + margin;
  const maxY = box.max.y + margin;
  const maxZ = box.max.z + margin;
  if (pt.x <= minX || pt.x >= maxX || pt.y <= minY || pt.y >= maxY || pt.z <= minZ || pt.z >= maxZ) {
    return { pen: 0, normal: null };
  }
  const dMinX = pt.x - minX;
  const dMaxX = maxX - pt.x;
  const dMinY = pt.y - minY;
  const dMaxY = maxY - pt.y;
  const dMinZ = pt.z - minZ;
  const dMaxZ = maxZ - pt.z;
  let pen = dMinX;
  let nx = -1, ny = 0, nz = 0;
  if (dMaxX < pen) { pen = dMaxX; nx = 1; ny = 0; nz = 0; }
  if (dMinY < pen) { pen = dMinY; nx = 0; ny = -1; nz = 0; }
  if (dMaxY < pen) { pen = dMaxY; nx = 0; ny = 1; nz = 0; }
  if (dMinZ < pen) { pen = dMinZ; nx = 0; ny = 0; nz = -1; }
  if (dMaxZ < pen) { pen = dMaxZ; nx = 0; ny = 0; nz = 1; }
  const norm = outNormal || new THREE.Vector3();
  norm.set(nx, ny, nz);
  return { pen, normal: norm };
}

/**
 * Compute Storm mirage touch target in balcony-local space (+X forward, +Y up, +Z right).
 * Prefers explicit `targetBalc`, then unprojects `touchUv` ([u, v], top-left origin) onto
 * reachable plane `x = rX + 0.14`, clamped to ergonomic arm reach.
 */
export function computeMirageTargetBalc({
  touchUv = null,
  targetBalc = null,
  camera = null,
  invBalc = null,
  rX = 1.23,
  rTop = -0.80,
  sideSign = 1,
} = {}) {
  const clampReach = (v) => v.set(
    THREE.MathUtils.clamp(v.x, rX + 0.04, rX + 0.22),
    THREE.MathUtils.clamp(v.y, rTop + 0.22, rTop + 0.68),
    THREE.MathUtils.clamp(v.z, -0.42, 0.42),
  );
  if (Array.isArray(targetBalc) && targetBalc.length >= 3) {
    return clampReach(new THREE.Vector3(Number(targetBalc[0]) || 0, Number(targetBalc[1]) || 0, Number(targetBalc[2]) || 0));
  }
  if (Array.isArray(touchUv) && touchUv.length >= 2 && camera && invBalc) {
    const u = Number(touchUv[0]);
    const v = Number(touchUv[1]);
    if (Number.isFinite(u) && Number.isFinite(v)) {
      camera.updateMatrixWorld();
      const ndcX = u * 2 - 1;
      const ndcY = 1 - v * 2;
      _tmpRayO.setFromMatrixPosition(camera.matrixWorld);
      _tmpRayD.set(ndcX, ndcY, 0.5).unproject(camera).sub(_tmpRayO).normalize();
      // Transform ray into balcony-local space
      _tmpRayO.applyMatrix4(invBalc);
      _tmpRayD.transformDirection(invBalc).normalize();
      const planeX = rX + 0.14;
      if (Math.abs(_tmpRayD.x) > 1e-4) {
        const s = (planeX - _tmpRayO.x) / _tmpRayD.x;
        if (s > 0.05 && s < 50) {
          return clampReach(_tmpRayO.clone().addScaledVector(_tmpRayD, s));
        }
      }
    }
  }
  return new THREE.Vector3(rX + 0.10, rTop + 0.54, sideSign * 0.14);
}

/**
 * Separate the giant tortoise's head & neck vertices from the balcony rider clearance volume
 * so the head/neck never clips into the deck, rail, or posts during turns/kneels/drinks.
 */
export function enforceGiantClearOfBalcony(giant, balcony, { margin = 0.15, box = BALCONY_RIDER_CLEAR_BOX } = {}) {
  if (!giant?.object?.visible || !balcony?.object?.visible || typeof giant.getHeadNeckWorldPoints !== 'function') {
    return { penVerts: 0, minClearM: null, pushedM: 0 };
  }
  balcony.object.updateMatrixWorld(true);
  giant.object.updateMatrixWorld(true);
  const pts = giant.getHeadNeckWorldPoints(_tmpPts);
  if (!pts || !pts.length) {
    return { penVerts: 0, minClearM: null, pushedM: 0 };
  }
  _tmpBalcInv.copy(balcony.object.matrixWorld).invert();
  let penVerts = 0;
  let maxPen = 0;
  let minClearM = Infinity;
  const pushBalc = new THREE.Vector3(0, 0, 0);
  const tmpN = new THREE.Vector3();

  for (let i = 0; i < pts.length; i++) {
    const lp = _tmpV0.copy(pts[i]).applyMatrix4(_tmpBalcInv);
    const res = evalBoxPenetration(lp, box, margin, tmpN);
    if (res.pen > 0) {
      penVerts++;
      if (res.pen > maxPen) {
        maxPen = res.pen;
        pushBalc.copy(tmpN).multiplyScalar(res.pen + 0.02);
      }
      if (-res.pen < minClearM) minClearM = -res.pen;
    } else {
      const dx = Math.max(box.min.x - margin - lp.x, 0, lp.x - (box.max.x + margin));
      const dy = Math.max(box.min.y - margin - lp.y, 0, lp.y - (box.max.y + margin));
      const dz = Math.max(box.min.z - margin - lp.z, 0, lp.z - (box.max.z + margin));
      const d = Math.hypot(dx, dy, dz);
      if (d < minClearM) minClearM = d;
    }
  }

  let pushedM = 0;
  if (penVerts > 0 && pushBalc.lengthSq() > 1e-8) {
    const pushW = pushBalc.clone().transformDirection(balcony.object.matrixWorld).normalize().multiplyScalar(pushBalc.length());
    giant.object.position.add(pushW);
    giant.object.updateMatrixWorld(true);
    pushedM = +pushW.length().toFixed(4);
    // Re-measure post-push so telemetry reports residual penetration
    const postPts = giant.getHeadNeckWorldPoints(_tmpPts);
    let postPen = 0;
    let postMinClear = Infinity;
    for (let i = 0; i < postPts.length; i++) {
      const lp = _tmpV0.copy(postPts[i]).applyMatrix4(_tmpBalcInv);
      const res = evalBoxPenetration(lp, box, margin, tmpN);
      if (res.pen > 0) {
        postPen++;
        if (-res.pen < postMinClear) postMinClear = -res.pen;
      } else {
        const dx = Math.max(box.min.x - margin - lp.x, 0, lp.x - (box.max.x + margin));
        const dy = Math.max(box.min.y - margin - lp.y, 0, lp.y - (box.max.y + margin));
        const dz = Math.max(box.min.z - margin - lp.z, 0, lp.z - (box.max.z + margin));
        const d = Math.hypot(dx, dy, dz);
        if (d < postMinClear) postMinClear = d;
      }
    }
    return {
      penVerts: postPen,
      minClearM: Number.isFinite(postMinClear) ? +postMinClear.toFixed(4) : null,
      pushedM,
    };
  }
  return {
    penVerts,
    minClearM: Number.isFinite(minClearM) ? +minClearM.toFixed(4) : null,
    pushedM,
  };
}
