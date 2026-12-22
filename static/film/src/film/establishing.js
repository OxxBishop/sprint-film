import * as THREE from 'three';

/**
 * Automatic clearance pick for Colossal 6c world-entry establishing shots (#7137638690).
 * Tests a prioritized list of candidate camera positions (side, height, distance) by raycasting
 * from each candidate to a 10-point grid across the tortoise body against world occluders
 * (props + terrain). Picks the first candidate with >= 90% clear line of sight, or falls back
 * to skipping the shot if all candidates are occluded.
 */

export const ESTABLISHING_FOV = 28;
export const DEFAULT_MIN_CLEAR_RATIO = 0.9;

// 10 target sample offsets around the tortoise body center [gx + 10, 34, 0]
const BODY_OFFSETS = [
  [0, 0, 0],
  [22, -4, 0],
  [-22, -2, 0],
  [0, 12, 0],
  [0, -12, 0],
  [12, 6, -14],
  [12, 6, 14],
  [-12, 6, -14],
  [-12, 6, 14],
  [28, 10, 0],
];

// All low-altitude (y < 110) candidates stay strictly inside the clear tortoise corridor (|Z| <= 55, #7147408521)
// so world-entry swoops never graze gorge banks; final fallback routes above the 115 u canopy ceiling.
export function defaultEstablishingCandidates(gx) {
  return [
    { name: 'corridor-south',       pos: [gx + 86,   4.8, -50], target: [gx + 10, 34, 0], fov: ESTABLISHING_FOV },
    { name: 'corridor-north',       pos: [gx + 86,   4.8,  50], target: [gx + 10, 34, 0], fov: ESTABLISHING_FOV },
    { name: 'corridor-mid-south',   pos: [gx + 94,   5.4, -36], target: [gx + 8,  33, 0], fov: ESTABLISHING_FOV },
    { name: 'corridor-mid-north',   pos: [gx + 94,   5.4,  36], target: [gx + 8,  33, 0], fov: ESTABLISHING_FOV },
    { name: 'corridor-tight-south', pos: [gx + 104,  6.2, -22], target: [gx + 6,  32, 0], fov: ESTABLISHING_FOV },
    { name: 'corridor-tight-north', pos: [gx + 104,  6.2,  22], target: [gx + 6,  32, 0], fov: ESTABLISHING_FOV },
    { name: 'high-canopy-south',    pos: [gx + 76, 122.0, -48], target: [gx + 10, 34, 0], fov: ESTABLISHING_FOV },
  ];
}

const _ray = new THREE.Raycaster();
const _orig = new THREE.Vector3();
const _tgt = new THREE.Vector3();
const _dir = new THREE.Vector3();

export function measureLineOfSight(camPos, targetCenter, occluders) {
  if (!occluders || occluders.length === 0) return 1.0;
  _orig.set(camPos[0], camPos[1], camPos[2]);
  let clear = 0;
  for (let i = 0; i < BODY_OFFSETS.length; i++) {
    const o = BODY_OFFSETS[i];
    _tgt.set(targetCenter[0] + o[0], targetCenter[1] + o[1], targetCenter[2] + o[2]);
    _dir.subVectors(_tgt, _orig);
    const dist = _dir.length();
    if (dist < 1e-3) {
      clear++;
      continue;
    }
    _dir.divideScalar(dist);
    _ray.set(_orig, _dir);
    _ray.near = 0.5;
    _ray.far = Math.max(0.5, dist - 2.0);
    const hits = _ray.intersectObjects(occluders, true);
    let blocked = false;
    for (let h = 0; h < hits.length; h++) {
      if (hits[h].object?.visible !== false) {
        blocked = true;
        break;
      }
    }
    if (!blocked) clear++;
  }
  return clear / BODY_OFFSETS.length;
}

export function pickClearEstablishingPose({
  gx = 0,
  occluders = [],
  candidates = null,
  minClearRatio = DEFAULT_MIN_CLEAR_RATIO,
} = {}) {
  const list = candidates || defaultEstablishingCandidates(gx);
  const validOccluders = (occluders || []).filter(Boolean);
  for (const o of validOccluders) o.updateMatrixWorld?.(true);

  let bestClear = -1;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const ratio = measureLineOfSight(c.pos, c.target, validOccluders);
    if (ratio > bestClear) bestClear = ratio;
    if (ratio >= minClearRatio) {
      return {
        skipped: false,
        candidateIndex: i,
        candidateName: c.name || `cand_${i}`,
        clearRatio: ratio,
        pos: c.pos,
        target: c.target,
        fov: c.fov ?? ESTABLISHING_FOV,
      };
    }
  }

  return {
    skipped: true,
    candidateIndex: -1,
    candidateName: null,
    clearRatio: Math.max(0, bestClear),
    pos: null,
    target: null,
    fov: ESTABLISHING_FOV,
  };
}
