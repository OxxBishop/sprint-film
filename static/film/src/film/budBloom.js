import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { makeGLTFLoader } from './gltf';
import { LOOK, STYLE } from './style';
import { BUD_BLOOM_OFF, PLATE_MODE } from './flags';
import { applyCameraTrackPose, parseCameraTrack, sampleCameraTrack } from './cameraTrack';

/**
 * Lush Bioluminescent Bud Bloom System v4 (docs/atelier/BUD-BLOOM-V4-HANDOFF.md,
 * #7670903195, #7670939573, #7675880716, #7676373297).
 *
 * - Uses owner-approved `models/lush/fruit_bloom_v4.glb` (SkinnedMesh `bloom_petals` + `bloom_trumpet`,
 *   armature `bloom_rig`, 28 morph targets, 3.0 s clip `bloom`, cloned via `SkeletonUtils.clone`).
 * - Six live 3D in-reach pods (`models/lush/in_reach_pods.json`, `INREACH_00..05`) hang from the baked
 *   gnarled bough stem tips in the Lush video plate:
 *     - `size_class: "grab"` (10.5–11.5 cm grapefruit diameter): smoothly swings into chest-height reach
 *       (18–22 cm above balcony rail, 38–42 cm beyond rail) so the hand cups from below; touch triggers
 *       the full 3.0 s `bloom` clip (hold 2.5 s, reverse close) + 40 lilac v4 motes from the mouth rim.
 *     - `size_class: "caress"` (1.04–1.12 m large pods): NO bloom and NO motes; touch ramps `bud_petal`
 *       emissive intensity on the pod's tint over 0.6 s, holds 1.8 s, then eases back over 0.8 s.
 * - Background closed buds share one lightweight InstancedMesh (depth-only in PLATE_MODE).
 * - All v4 lilac motes share ONE pooled GPU THREE.Points draw call (`depthTest: true`, additive).
 * - Behind `?bloom=off` (`BUD_BLOOM_OFF`, enabled by default).
 */

export const BUD_BLOOM_URL = 'models/lush/fruit_bloom_v4.glb';
export const BUD_MOUTH_URL = 'models/lush/bloom_v4_mouth.json';
export const BUD_IN_REACH_URL = 'models/lush/in_reach_pods.json';
// Live vines are drawn on up past the top of the frame, so no flower ever hangs from a point in mid-air (owner 2026-12-20).
// Only the drawing goes up: the swing and the reel-in still pivot on anchorPos.
export const VINE_SKY = 400;
const _vineTop = new THREE.Vector3();
const vineTop = (b) => _vineTop.set(b.anchorPos.x, b.anchorPos.y + VINE_SKY, b.anchorPos.z);
export const BUD_WILD_URL = 'models/lush/wild_pods.json'; // extra flowers beside the walk: they open only when touched
export const WILD_SCALE = 0.8;
export const WILD_OPEN_SPEED = 2.4;
export const BUD_LOD_URL = 'models/lush/fruit_bud_lod.glb';
export const BUD_COLORS_URL = 'models/lush/fruit_colors.json';
export const BUD_REACH_URL = 'models/lush/pod_reach.json';

export const MAX_ACTIVE_BUDS = 6;
export const MAX_ISSUE_PODS_PER_WORLD = 10;
export const SPORES_PER_BURST = 40; // v4 handoff: 40 lilac motes per bloom
export const BUD_BLOOM_CLIP_DUR = 3.0;
export const BUD_BURST_TIME = 1.9; // flare > 0.25 around t ~ 1.71–1.9 s in bloom_v4_mouth.json
export const BUD_MOTE_FLARE_THRESH = 0.25;
export const BUD_MOTE_EMIT_SPAN = 3.2; // 40 motes born evenly over 3.2 s
export const BUD_OPEN_HOLD_SEC = 8.0;
export const BUD_PLATE_OPEN_HOLD_SEC = 2.5;
export const BUD_CLOSE_DIST = 115.0;
export const BUD_CLIP_MAX_RAD = 1.85;
export const MIN_PICK_DIST = 0.35; // allow picking live 3D in-reach pods at 0.6–3.4 m hand distance

// Caress-only emission glow timings (#7670903195, #7718220423):
// Start 0.6 s ramp at touchTime - 1.0 s so full glow holds from touchTime - 0.4 s through contact.
export const CARESS_GLOW_LEAD_SEC = 1.0;
export const CARESS_GLOW_RAMP_SEC = 0.6;
export const CARESS_GLOW_HOLD_SEC = 1.8;
export const CARESS_GLOW_DECAY_SEC = 0.8;
export const CARESS_GLOW_PEAK_BOOST = 2.35;

// World-anchored hanging vine & post-touch vine reel-in pull-away constants (#7718220423, #7727947362, #7728183819)
export const PENDULUM_GRAVITY = 9.81;
export const PENDULUM_DAMPING_ZETA = 0.28;
export const PENDULUM_APPROACH_SEC = 1.4;
export const POD_ENTRY_LEAD_SEC = 6.5; // a pod comes into view this long before its touch
export const POD_ENTRY_DROP_SEC = 1.8; // ...lowering on its vine from the canopy over this long
export const POD_ENTRY_DROP_M = 14;
export const PENDULUM_BRUSH_IMPULSE = 0.14;
// Smooth C1 ramp from 0 m/s at touchTime -> ~3.78 m/s sideways toward trees + up -> smooth settle off-path (no return).
export const VINE_PULL_RAMP_SEC = 0.115;
export const VINE_PULL_DECEL_START_SEC = 0.55;
export const VINE_PULL_DECEL_END_SEC = 0.90;
export const VINE_PULL_HIDE_AFTER_SEC = 3.5;
export const VINE_PULL_MAX_SPEED = 4.0;
export const SWING_PUSH_M = 0.9; // swing-ahead: pushed this far away from the hand...
export const SWING_PUSH_SEC = 1.1;
export const SWING_SIDE_M = 1.5; // ...drifting out to its own side...
export const SWING_SIDE_SEC = 2.2;
export const SWING_RISE_M = 1.7; // ...and rising, out of frame by ~2 s
export const SWING_RISE_SEC = 2.4;
export const SWING_END_SEC = 2.6;
const _swPose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 44, frame: 0 };
const _swRel = new THREE.Vector3();

// Balcony front handrail reference in Three.js camera-local space (matches balcony.js: x=+1.08 fwd -> z=-1.08, y=-0.32)
export const BALCONY_RAIL_CAM_Z = -1.08;
export const BALCONY_RAIL_CAM_Y = -0.32;
export const POD_RAIL_HALF_WIDTH = 1.45; // balcony rail half-length (m), camera-lateral
export const POD_CONTACT_MAX_NUDGE = 0.04; // m
export const POD_HAND_RADIUS = 0.012; // finger/palm half-thickness around the bone (m): only real penetration is resolved, the approved touch staging is ~2 mm clear

export const BUD_PALETTE = Object.freeze([
  '#24d8b8', // teal
  '#38e8ff', // cyan
  '#b86bff', // violet
  '#ffb844', // amber
]);

// Compact default mouth curve from bloom_v4_mouth.json ([t, mouth_z, mouth_r, flare]); replaced at runtime if JSON loads.
export const DEFAULT_BLOOM_V4_MOUTH = Object.freeze([
  [0.0, -0.4, 0.16, 0.0],
  [0.5, -0.4034, 0.16, 0.0],
  [1.0, -0.7241, 0.16, 0.0],
  [1.5, -1.2743, 0.16, 0.0],
  [1.625, -1.4081, 0.1798, 0.0658],
  [1.7083, -1.5111, 0.2394, 0.2648],
  [1.8333, -1.642, 0.3124, 0.508],
  [2.0, -1.7582, 0.3826, 0.7419],
  [2.25, -1.8047, 0.4413, 0.9375],
  [2.5, -1.8156, 0.4611, 1.0],
  [3.0, -1.815, 0.46, 1.0],
]);

export const DEFAULT_LUSH_BUD_PLACEMENTS = Object.freeze([
  { pos: [-725, 31, -26], scale: 7.5, color: BUD_PALETTE[0] },
  { pos: [-700, 34, 28],  scale: 8.8, color: BUD_PALETTE[1] },
  { pos: [-675, 29, -30], scale: 7.2, color: BUD_PALETTE[2] },
  { pos: [-648, 33, 25],  scale: 9.5, color: BUD_PALETTE[3] },
  { pos: [-622, 30, -24], scale: 8.2, color: BUD_PALETTE[0] },
  { pos: [-594, 35, 32],  scale: 10.2, color: BUD_PALETTE[1] },
  { pos: [-566, 28, -28], scale: 7.8, color: BUD_PALETTE[2] },
  { pos: [-538, 32, 26],  scale: 9.0, color: BUD_PALETTE[3] },
  { pos: [-510, 30, -26], scale: 8.4, color: BUD_PALETTE[0] },
  { pos: [-482, 34, 30],  scale: 9.8, color: BUD_PALETTE[1] },
  { pos: [-454, 29, -29], scale: 7.6, color: BUD_PALETTE[2] },
  { pos: [-426, 33, 24],  scale: 8.6, color: BUD_PALETTE[3] },
]);

const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
const smoothstep = (e0, e1, x) => {
  const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Linearly sample `[t, mouth_z, mouth_r, flare]` from `bloom_v4_mouth.json` rows. */
export function sampleBloomMouth(rows, t) {
  const arr = Array.isArray(rows) && rows.length ? rows : DEFAULT_BLOOM_V4_MOUTH;
  if (t <= arr[0][0]) return { mouthY: arr[0][1], mouthR: arr[0][2], flare: arr[0][3] };
  const last = arr[arr.length - 1];
  if (t >= last[0]) return { mouthY: last[1], mouthR: last[2], flare: last[3] };
  let lo = 0;
  let hi = arr.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const a = arr[lo];
  const b = arr[hi];
  const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
  return {
    mouthY: a[1] + (b[1] - a[1]) * f,
    mouthR: a[2] + (b[2] - a[2]) * f,
    flare: clamp01(a[3] + (b[3] - a[3]) * f),
  };
}

/** Convert Blender Z-up `[x, y, z]` to Three.js Y-up `[x, z, -y]`. */
export function blenderToThreePos(b) {
  if (!Array.isArray(b) || b.length < 3) return [0, 0, 0];
  return [Number(b[0]) || 0, Number(b[2]) || 0, -(Number(b[1]) || 0)];
}

/**
 * Derive grab pre-bloom lead time (seconds before `touchTime`) directly from the v4 flare curve
 * (`bloom_v4_mouth.json`), so all 6 petals are visibly wide open at `touchTime` (~1.0–1.3 s before)
 * while the trumpet flare and lilac motes continue playing as the pod swings away (#7718220423).
 */
export function computeGrabBloomLeadSec(rows = DEFAULT_BLOOM_V4_MOUTH) {
  const arr = Array.isArray(rows) && rows.length ? rows : DEFAULT_BLOOM_V4_MOUTH;
  let flareStartT = 1.625;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i][3] > 0.01) {
      flareStartT = arr[i][0];
      break;
    }
  }
  return Math.min(1.35, Math.max(1.0, +(flareStartT - 0.325).toFixed(3)));
}

/** Convert a downward unit direction vector to spherical tangent-plane pendulum angles `[ax, az]`. */
export function pendulumDirToAngles(u) {
  const downDot = Math.max(-1, Math.min(1, -u.y));
  const theta = Math.acos(downDot);
  const sinT = Math.sin(theta);
  if (sinT < 1e-6) return [0, 0];
  return [(u.x / sinT) * theta, (u.z / sinT) * theta];
}

/** Convert spherical tangent-plane pendulum angles `(ax, az)` to an exact unit direction vector. */
export function pendulumAnglesToDir(ax, az, out = new THREE.Vector3()) {
  const theta = Math.hypot(ax, az);
  if (theta < 1e-6) return out.set(0, -1, 0);
  const s = Math.sin(theta) / theta;
  return out.set(ax * s, -Math.cos(theta), az * s);
}

/**
 * Exact closed-form displacement integral (seconds-equivalent) for the C1 vine reel-in speed profile:
 *   0 <= tau < rampSec:       v(tau) = vPeak * sin(pi/2 * tau / rampSec)
 *   rampSec <= tau <= decel0: v(tau) = vPeak
 *   decel0 < tau < decel1:    v(tau) = vPeak * cos(pi/2 * (tau - decel0) / (decel1 - decel0))
 *   tau >= decel1:            v(tau) = 0 (settled off-path among trees, zero return swing).
 * Guarantees v(0)=0, peak speed <= 3.80 m/s (< 4 m/s), and max dv <= 1.60 m/s/frame (< 2 m/s/frame).
 */
export function sampleVinePullDisplacement(
  tau,
  rampSec = VINE_PULL_RAMP_SEC,
  decelStartSec = VINE_PULL_DECEL_START_SEC,
  decelEndSec = VINE_PULL_DECEL_END_SEC,
) {
  if (!Number.isFinite(tau) || tau <= 0) return 0;
  const k = 2 / Math.PI;
  if (tau < rampSec) {
    return rampSec * k * (1 - Math.cos(0.5 * Math.PI * (tau / rampSec)));
  }
  const sRamp = rampSec * k;
  if (tau <= decelStartSec) {
    return sRamp + (tau - rampSec);
  }
  const sCruise = sRamp + (decelStartSec - rampSec);
  const dDur = Math.max(1e-4, decelEndSec - decelStartSec);
  const dt = Math.min(dDur, tau - decelStartSec);
  return sCruise + dDur * k * Math.sin(0.5 * Math.PI * (dt / dDur));
}

/**
 * Build the deterministic post-touch vine reel-in pull-away config (#7727947362, #7728183819).
 * Pulls each pod smoothly sideways toward the trees on its own side (`sideSign`) and upward from `touchTime`,
 * shortening the vine (`stretchPct <= 0`) with peak world speed <= 3.80 m/s and no return into the rider's path.
 */
export function buildVinePullAwayConfig({
  track,
  touchWorldPos,
  touchTime,
  sideSign = 1,
  sizeClass = 'grab',
  rampSec = VINE_PULL_RAMP_SEC,
  decelStartSec = VINE_PULL_DECEL_START_SEC,
  decelEndSec = VINE_PULL_DECEL_END_SEC,
}) {
  if (!track?.frames?.length || !touchWorldPos || !Number.isFinite(touchTime)) return null;
  const pose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 44, frame: 0 };
  sampleCameraTrack(track, touchTime, pose);
  const ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(pose.quat);
  const bFwd = new THREE.Vector3(ahead.x, 0, ahead.z);
  if (bFwd.lengthSq() < 1e-6) bFwd.set(1, 0, 0);
  else bFwd.normalize();
  const bUp = new THREE.Vector3(0, 1, 0);
  const bRight = new THREE.Vector3().crossVectors(bFwd, bUp).normalize();

  // Grab: brisk lift clears front rail top (+2..10 cm) while pulling outward toward trees (||v|| = 3.80 m/s).
  // Caress (#7731288199): short ~0.15 s forward-out-and-up lead (lifting ahead of the retracting hand)
  // smoothly blending into the sideways reel toward the trees (||v|| <= 3.80 m/s, C1 smooth, stretchPct <= 0).
  const isGrab = sizeClass === 'grab';
  const sideDir = sideSign >= 0 ? 1 : -1;
  const maxSpd = VINE_PULL_MAX_SPEED - 0.15;
  const clampVel = (v) => {
    const m = v.length();
    if (m > maxSpd) v.multiplyScalar(maxSpd / m);
    return v;
  };
  const vFwd = isGrab ? 1.60 : 0.30;
  const vOut = isGrab ? 1.65 : 3.45;
  const vUp = isGrab ? 3.05 : 1.75;
  const pullVel = clampVel(new THREE.Vector3()
    .addScaledVector(bFwd, vFwd)
    .addScaledVector(bRight, sideDir * vOut)
    .addScaledVector(bUp, vUp));

  const leadVel = isGrab ? null : clampVel(new THREE.Vector3()
    .addScaledVector(bFwd, 0.30)
    .addScaledVector(bRight, sideDir * 2.95)
    .addScaledVector(bUp, 2.45));

  // Owner 2026-12-22 ("don't like that the flower pods disappear upon contact"): the old reel left frame in ~0.3 s.
  // Swing-ahead: the touch sends the pod forward on its long vine at the rider's pace, then it drifts out to its
  // side and up, leaving frame over ~2 s. Kept in the camera frame of each moment (track sampled at touchTime + tau).
  const camInv = new THREE.Matrix4().compose(pose.pos, pose.quat, new THREE.Vector3(1, 1, 1)).invert();
  const swingAhead = { track, relCam: touchWorldPos.clone().applyMatrix4(camInv), sideDir, touchTime };
  return {
    touchWorldPos: touchWorldPos.clone(),
    swingAhead,
    pullVel,
    leadVel,
    leadStartSec: 0.04,
    leadEndSec: 0.19, // ~0.15 s out-and-up lead before sideways reel (#7731288199)
    rampSec: isGrab ? rampSec : Math.min(rampSec, 0.108),
    decelStartSec,
    decelEndSec,
  };
}

/**
 * Evaluate a world-anchored hanging vine pod (#7718220423, #7727947362, #7728183819).
 * Pre-touch (`localT <= touchTime`): fixed-length damped pendulum arriving smoothly at `aTouch` with zero velocity.
 * Post-touch (`localT > touchTime`): vine reels pod sideways toward its own side of the trees & upward (`stretchPct <= 0`).
 */
export function samplePendulumPodPosition(localT, {
  anchorPos,
  restLenM,
  touchTime,
  aRest = [0, 0],
  aTouch = [0, 0],
  vTouch = [0, 0],
  pullAway = null,
  approachSec = PENDULUM_APPROACH_SEC,
  gravity = PENDULUM_GRAVITY,
  zeta = PENDULUM_DAMPING_ZETA,
}, out = new THREE.Vector3()) {
  const L = Math.max(0.25, Number(restLenM) || 5.0);
  const tau = Number.isFinite(localT) && Number.isFinite(touchTime) ? (localT - touchTime) : -approachSec - 1;
  if (tau >= 0 && pullAway?.swingAhead) {
    const sw = pullAway.swingAhead;
    const ts = Math.min(tau, SWING_END_SEC); // then it hangs where the swing left it (out of frame) and the rider moves on
    sampleCameraTrack(sw.track, sw.touchTime + ts, _swPose);
    const k = (x) => { const u = Math.max(0, Math.min(1, x)); return u * u * (3 - 2 * u); };
    const push = k(ts / SWING_PUSH_SEC); // eased push away from the hand (starts gently, so the fingers stay on it)
    const rise = Math.min(1, ts / SWING_RISE_SEC);
    _swRel.copy(sw.relCam);
    _swRel.z -= SWING_PUSH_M * push;
    _swRel.x += sw.sideDir * SWING_SIDE_M * k(ts / SWING_SIDE_SEC);
    _swRel.y += SWING_RISE_M * rise * rise;
    return out.copy(_swRel).applyQuaternion(_swPose.quat).add(_swPose.pos);
  }
  if (tau >= 0 && pullAway?.touchWorldPos && pullAway?.pullVel) {
    if (pullAway.leadVel) {
      // Smooth C1 midpoint integration of speed(t) * ((1 - w(t)) * leadVel + w(t) * pullVel)
      // giving caress pods a ~0.15 s out-and-up lead before the sideways reel (#7731288199).
      const N = 16;
      const tEnd = Math.min(tau, pullAway.decelEndSec);
      const h = tEnd / N;
      let leadWeight = 0;
      let reelWeight = 0;
      const rSec = pullAway.rampSec;
      const d0 = pullAway.decelStartSec;
      const d1 = pullAway.decelEndSec;
      const l0 = pullAway.leadStartSec ?? 0.05;
      const l1 = pullAway.leadEndSec ?? 0.25;
      for (let i = 0; i < N; i++) {
        const tm = (i + 0.5) * h;
        let spd = 1;
        if (tm < rSec) spd = Math.sin(0.5 * Math.PI * (tm / rSec));
        else if (tm > d0) spd = Math.cos(0.5 * Math.PI * Math.min(1, (tm - d0) / Math.max(1e-4, d1 - d0)));
        const u = Math.max(0, Math.min(1, (tm - l0) / Math.max(1e-4, l1 - l0)));
        const w = u * u * (3 - 2 * u);
        leadWeight += spd * (1 - w) * h;
        reelWeight += spd * w * h;
      }
      out.copy(pullAway.touchWorldPos)
        .addScaledVector(pullAway.leadVel, leadWeight)
        .addScaledVector(pullAway.pullVel, reelWeight);
    } else {
      const disp = sampleVinePullDisplacement(
        tau,
        pullAway.rampSec,
        pullAway.decelStartSec,
        pullAway.decelEndSec,
      );
      out.copy(pullAway.touchWorldPos).addScaledVector(pullAway.pullVel, disp);
    }
    // Hard no-stretch invariant: vine may shorten (reel in) but never exceed restLenM (stretchPct <= 0).
    const dx = out.x - anchorPos.x;
    const dy = out.y - anchorPos.y;
    const dz = out.z - anchorPos.z;
    const spanSq = dx * dx + dy * dy + dz * dz;
    if (spanSq > L * L) {
      const inv = L / Math.sqrt(spanSq);
      out.set(anchorPos.x + dx * inv, anchorPos.y + dy * inv, anchorPos.z + dz * inv);
    }
    return out;
  }
  let ax = aRest[0];
  let az = aRest[1];
  if (tau >= 0) {
    const omega0 = Math.sqrt(gravity / L);
    const omegaD = omega0 * Math.sqrt(Math.max(0.05, 1 - zeta * zeta));
    const decay = Math.exp(-zeta * omega0 * tau);
    const c = Math.cos(omegaD * tau);
    const s = Math.sin(omegaD * tau);
    const d0x = aTouch[0] - aRest[0];
    const d0z = aTouch[1] - aRest[1];
    ax = aRest[0] + decay * (d0x * c + ((vTouch[0] + zeta * omega0 * d0x) / omegaD) * s);
    az = aRest[1] + decay * (d0z * c + ((vTouch[1] + zeta * omega0 * d0z) / omegaD) * s);
  } else if (tau > -approachSec) {
    const u = (tau + approachSec) / approachSec;
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h01 = -2 * u3 + 3 * u2;
    ax = h00 * aRest[0] + h01 * aTouch[0];
    az = h00 * aRest[1] + h01 * aTouch[1];
  }
  const dir = pendulumAnglesToDir(ax, az, out);
  return out.set(
    anchorPos.x + dir.x * L,
    anchorPos.y + dir.y * L,
    anchorPos.z + dir.z * L,
  );
}

/**
 * Clamp a vine centerline point in camera-local space so the live vine NEVER cuts through
 * the balcony handrail (`railFrontZ = -1.08`, `railTopY = -0.32`, half-width `±1.72`) or deck.
 */
export function clampVinePointClearOfRail(camLocalPt, railTopY = BALCONY_RAIL_CAM_Y, railFrontZ = BALCONY_RAIL_CAM_Z) {
  const railHalfW = 1.85;
  const clearY = railTopY + 0.12;
  const clearZ = railFrontZ - 0.10;
  // Bound Z to the balcony deck volume (`z < 0.35`) so pods/vines behind the camera are never pulled forward onto the rail!
  if (Math.abs(camLocalPt.x) < railHalfW && camLocalPt.z > clearZ && camLocalPt.z < 0.35) {
    if (camLocalPt.y < clearY) camLocalPt.y = clearY;
    // Also push slightly beyond front rail if dipping near the handrail plane
    if (camLocalPt.z > railFrontZ - 0.04 && camLocalPt.y < clearY + 0.06) {
      camLocalPt.z = clearZ;
    }
  }
  return camLocalPt;
}

/**
 * Dynamic tapered live woody vine mesh (TubeGeometry-compatible ring extrusion updated in-place
 * with zero per-frame allocation) connecting a pod's baked plate stem tip to its live pod stem cap.
 */
export function createLiveVineMesh({
  name = 'live-vine',
  segments = 12,
  radialSegments = 6,
  rTop = 0.055,
  rTip = 0.014,
  material = null,
} = {}) {
  const ringCount = segments + 1;
  const vertCount = ringCount * (radialSegments + 1);
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  for (let i = 0; i <= segments; i++) {
    const v = i / segments;
    for (let j = 0; j <= radialSegments; j++) {
      const idx = i * (radialSegments + 1) + j;
      uvs[idx * 2] = j / radialSegments;
      uvs[idx * 2 + 1] = v;
    }
  }
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * (radialSegments + 1) + j;
      const b = (i + 1) * (radialSegments + 1) + j;
      const c = (i + 1) * (radialSegments + 1) + (j + 1);
      const d = i * (radialSegments + 1) + (j + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);

  const ownsMat = !material;
  const mat = material || new THREE.MeshLambertMaterial({
    color: '#1f311c',
    emissive: '#081107',
    emissiveIntensity: 0.45,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  mesh.userData.noTouch = true;
  mesh.userData.isLiveVine = true;
  mesh.raycast = () => {};

  const pts = Array.from({ length: ringCount }, () => new THREE.Vector3());
  const _p0 = new THREE.Vector3();
  const _p1 = new THREE.Vector3();
  const _p2 = new THREE.Vector3();
  const _p3 = new THREE.Vector3();
  const _tang = new THREE.Vector3();
  const _nrm = new THREE.Vector3();
  const _binrm = new THREE.Vector3();
  const _refUp = new THREE.Vector3(0, 1, 0);
  const _refAlt = new THREE.Vector3(1, 0, 0);
  const _invCam = new THREE.Matrix4();
  const _camPt = new THREE.Vector3();

  const updateCurve = (anchorW, podCapW, { camera = null, railTopY = BALCONY_RAIL_CAM_Y, railFrontZ = BALCONY_RAIL_CAM_Z, tautness = 0, handPoints = null } = {}) => {
    const span = anchorW.distanceTo(podCapW);
    if (span < 1e-4) {
      mesh.visible = false;
      return 0;
    }
    mesh.visible = true;
    // Gentle organic bow along the hanging vine (keeps total arc length within < 1% of restLenM)
    const slack = clamp01(1 - tautness);
    const bow = Math.min(0.14, span * 0.024) * (0.35 + 0.65 * slack);

    _p0.copy(anchorW);
    _p3.copy(podCapW);
    _p1.lerpVectors(_p0, _p3, 0.33);
    _p2.lerpVectors(_p0, _p3, 0.68);
    _tang.subVectors(_p3, _p0).normalize();
    const bowRef = Math.abs(_tang.dot(_refUp)) > 0.92 ? _refAlt : _refUp;
    _nrm.crossVectors(_tang, bowRef).normalize();
    _p1.addScaledVector(_nrm, bow * 0.85);
    _p2.addScaledVector(_nrm, bow * 0.55);

    const hasCam = Boolean(camera);
    if (hasCam) _invCam.copy(camera.matrixWorld).invert();

    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      const om = 1 - u;
      const w0 = om * om * om;
      const w1 = 3 * om * om * u;
      const w2 = 3 * om * u * u;
      const w3 = u * u * u;
      const pt = pts[i];
      pt.set(
        _p0.x * w0 + _p1.x * w1 + _p2.x * w2 + _p3.x * w3,
        _p0.y * w0 + _p1.y * w1 + _p2.y * w2 + _p3.y * w3,
        _p0.z * w0 + _p1.z * w1 + _p2.z * w2 + _p3.z * w3,
      );
      if (hasCam && i > 0 && i < segments) {
        _camPt.copy(pt).applyMatrix4(_invCam);
        clampVinePointClearOfRail(_camPt, railTopY, railFrontZ);
        pt.copy(_camPt).applyMatrix4(camera.matrixWorld);
      }
      // ...and around the hands (#7773884754): interior points leave every hand/finger contact point.
      if (handPoints && i > 0 && i < segments) {
        const minD = rTip + (rTop - rTip) * Math.pow(1 - i / segments, 1.25) + POD_HAND_RADIUS;
        for (let h = 0; h < handPoints.length; h++) {
          _camPt.subVectors(pt, handPoints[h]);
          const d = _camPt.length();
          if (d >= minD) continue;
          if (d < 1e-5) _camPt.set(0, 1, 0); else _camPt.divideScalar(d);
          pt.copy(handPoints[h]).addScaledVector(_camPt, minD);
        }
      }
    }

    for (let i = 0; i <= segments; i++) {
      const u = i / segments;
      let rad = rTip + (rTop - rTip) * Math.pow(1 - u, 1.25);
      // never thinner than ~1.6 px on a 1080p screen, or a distant flower seems to float
      if (hasCam) rad = Math.max(rad, pts[i].distanceTo(camera.position) * 0.0011);
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(segments, i + 1)];
      _tang.subVectors(next, prev);
      if (_tang.lengthSq() < 1e-10) _tang.set(0, -1, 0);
      else _tang.normalize();

      const ref = Math.abs(_tang.dot(_refUp)) > 0.92 ? _refAlt : _refUp;
      _nrm.crossVectors(_tang, ref).normalize();
      _binrm.crossVectors(_tang, _nrm).normalize();

      const c = pts[i];
      for (let j = 0; j <= radialSegments; j++) {
        const ang = (j / radialSegments) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const nx = _nrm.x * ca + _binrm.x * sa;
        const ny = _nrm.y * ca + _binrm.y * sa;
        const nz = _nrm.z * ca + _binrm.z * sa;
        const k = (i * (radialSegments + 1) + j) * 3;
        positions[k] = c.x + nx * rad;
        positions[k + 1] = c.y + ny * rad;
        positions[k + 2] = c.z + nz * rad;
        normals[k] = nx;
        normals[k + 1] = ny;
        normals[k + 2] = nz;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
    return span;
  };

  return {
    mesh,
    pts,
    updateCurve,
    dispose() {
      geo.dispose();
      if (ownsMat) mat.dispose();
    },
  };
}

function hashColor(x, y, z) {
  const h = Math.abs(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453);
  return BUD_PALETTE[Math.floor((h - Math.floor(h)) * BUD_PALETTE.length) % BUD_PALETTE.length];
}

/** Extract `FRUIT_*` empty placements from a loaded Gate 2 Lush GLB root. */
export function extractBudPlacementsFromScene(root) {
  if (!root) return [];
  root.updateMatrixWorld(true);
  const out = [];
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  root.traverse((o) => {
    if (!/^FRUIT_/i.test(o.name || '')) return;
    o.getWorldPosition(p);
    o.getWorldQuaternion(q);
    o.getWorldScale(s);
    const sc = Number(o.userData?.scale) || Math.max(6.5, Math.min(11.0, (s.x + s.y + s.z) / 3 || 8.0));
    const c = o.userData?.color || hashColor(p.x, p.y, p.z);
    const open = Number.isFinite(Number(o.userData?.open)) ? Number(o.userData.open) : 0;
    out.push({ name: o.name || '', pos: [p.x, p.y, p.z], quat: [q.x, q.y, q.z, q.w], scale: sc, color: c, open });
  });
  return out;
}

function buildFallbackClosedBudGeometry() {
  const geo = new THREE.ConeGeometry(0.55, 1.6, 6, 2);
  geo.rotateX(Math.PI);
  geo.translate(0, -0.8, 0);
  return geo;
}

/** Merge static petal geometry of a loaded GLB scene into one position+normal+uv BufferGeometry for closed instancing. */
function buildMergedClosedGeometry(sceneRoot) {
  sceneRoot.updateMatrixWorld(true);
  const parts = [];
  let petalMap = null;
  let petalEmissiveMap = null;
  sceneRoot.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    // Closed bud excludes hidden core and inner v4 trumpet
    if (/core|trumpet/i.test(o.name || '') || /bud_core|bloom_trumpet/i.test(o.material?.name || '')) return;
    if (!petalMap && o.material?.map) petalMap = o.material.map;
    if (!petalEmissiveMap && o.material?.emissiveMap) petalEmissiveMap = o.material.emissiveMap;
    const g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    const nonIdx = g.index ? g.toNonIndexed() : g;
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    if (!nonIdx.attributes.uv) {
      const pAttr = nonIdx.attributes.position;
      const uvs = new Float32Array(pAttr.count * 2);
      for (let i = 0; i < pAttr.count; i++) {
        const px = pAttr.getX(i), py = pAttr.getY(i), pz = pAttr.getZ(i);
        uvs[i * 2] = Math.atan2(pz, px) / (Math.PI * 2) + 0.5;
        uvs[i * 2 + 1] = Math.min(1, Math.max(0, -py / 1.6));
      }
      nonIdx.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    }
    for (const k of Object.keys(nonIdx.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') nonIdx.deleteAttribute(k);
    }
    parts.push(nonIdx);
  });
  if (!parts.length) return { geometry: buildFallbackClosedBudGeometry(), map: null, emissiveMap: null };
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return {
    geometry: merged || buildFallbackClosedBudGeometry(),
    map: petalMap,
    emissiveMap: petalEmissiveMap,
  };
}

/**
 * 1-draw GPU pooled v4 lilac mote pool (docs/atelier/BUD-BLOOM-V4-HANDOFF.md).
 * - 40 motes per bloom × MAX_ACTIVE_BUDS = 240 points in ONE shared THREE.Points draw.
 * - Born evenly over 3.2 s along the flared trumpet mouth rim once flare > 0.25.
 * - Physics: v = (cosθ·U(0.23,0.53), -U(0.04,0.15), sinθ·U(0.23,0.53)) with drag (1-e^-1.2a)/1.2,
 *   upward lift 0.19·a²/(1+0.5a), smooth per-mote wander (amp 0.13), scaled by pod scale.
 * - Colour: lilac #dcb2f7 with 15% near-white; twinkle 0.25–0.6 Hz; life 4.5–7 s; 0.9 s fade-in.
 * - Depth test ON so motes behind the bud are cleanly occluded by it.
 */
export function buildSporeBurstPool({ maxBursts = MAX_ACTIVE_BUDS, perBurst = SPORES_PER_BURST } = {}) {
  const total = maxBursts * perBurst;
  const pos = new Float32Array(total * 3);
  const origin = new Float32Array(total * 3);
  const vel = new Float32Array(total * 3);
  const startTime = new Float32Array(total).fill(-999);
  const seed = new Float32Array(total * 4); // [life(4.5..7.0), size(0.026..0.045), twinkleHz(0.25..0.6), wanderPhase]
  const podScale = new Float32Array(total).fill(1.0);
  const color = new Float32Array(total * 3);

  let s = 918273;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);

  for (let i = 0; i < total; i++) {
    seed[i * 4] = 4.5 + rnd() * 2.5; // life 4.5..7.0 s
    seed[i * 4 + 1] = 0.026 + rnd() * 0.019; // size 0.026..0.045 (bud-local)
    seed[i * 4 + 2] = 0.25 + rnd() * 0.35; // twinkle 0.25..0.6 Hz
    seed[i * 4 + 3] = rnd() * Math.PI * 2; // phase / wander seed
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aOrigin', new THREE.BufferAttribute(origin, 3));
  geo.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
  geo.setAttribute('aStartTime', new THREE.BufferAttribute(startTime, 1));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  geo.setAttribute('aScale', new THREE.BufferAttribute(podScale, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uRes: STYLE.uRes,
      uAmbient: STYLE.uAmbient,
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime, uAmbient;
      uniform vec2 uRes;
      attribute vec3 aOrigin;
      attribute vec3 aVel;
      attribute float aStartTime;
      attribute vec4 aSeed;
      attribute float aScale;
      attribute vec3 aColor;
      varying vec3 vColor;
      varying float vFade;
      varying float vTwinkle;
      void main() {
        float age = uTime - aStartTime;
        float life = aSeed.x;
        if (age < 0.0 || age > life || aStartTime < -100.0) {
          vFade = 0.0;
          vTwinkle = 0.0;
          vColor = aColor;
          gl_PointSize = 0.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        float sc = max(0.05, aScale);
        float drag = (1.0 - exp(-1.2 * age)) / 1.2;
        float lift = (0.19 * age * age) / (1.0 + 0.5 * age);
        float ph = aSeed.w;
        vec3 wander = vec3(
          sin(age * 0.95 + ph) * 0.65 + cos(age * 1.65 + ph * 1.7) * 0.35,
          sin(age * 0.72 + ph * 2.1) * 0.5,
          cos(age * 0.88 + ph * 1.3) * 0.65 + sin(age * 1.52 + ph * 0.7) * 0.35
        ) * (0.13 * sc * smoothstep(0.0, 1.2, age));

        vec3 wp = aOrigin + aVel * (drag * sc) + vec3(0.0, lift * sc, 0.0) + wander;
        vec4 mv = modelViewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;

        float fadeIn = smoothstep(0.0, 0.9, age);
        float fadeOut = 1.0 - smoothstep(life - 1.4, life, age);
        vFade = fadeIn * fadeOut;
        vTwinkle = 0.55 + 0.45 * sin(uTime * 6.2831853 * aSeed.z + ph);
        vColor = aColor;

        float worldDiam = aSeed.y * sc * 3.4;
        float px = (worldDiam * projectionMatrix[1][1] * uRes.y * 0.5) / max(0.25, -mv.z);
        gl_PointSize = clamp(px, 2.0, 26.0) * step(0.005, vFade);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vFade;
      varying float vTwinkle;
      void main() {
        vec2 q = (gl_PointCoord - 0.5) * 2.0;
        float d2 = dot(q, q);
        if (d2 > 1.0 || vFade <= 0.004) discard;
        // Exact v4 handoff sprite formula: (exp(-2.2 d^2)*(col*1.3+0.7) + exp(-0.22 d^2)*col*0.45)*fade*twinkle
        vec3 rgb = (exp(-2.2 * d2) * (vColor * 1.3 + 0.7) + exp(-0.22 * d2) * vColor * 0.45) * vFade * vTwinkle;
        float edge = smoothstep(1.0, 0.45, d2);
        gl_FragColor = vec4(rgb * edge, clamp(vFade * vTwinkle * edge, 0.0, 1.0));
      }
    `,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'lush-bud-spores';
  points.renderOrder = 6;
  points.frustumCulled = false;
  points.userData.noTouch = true;
  points.raycast = () => {};

  let cursorSlot = 0;
  let burstCount = 0;
  const lilac = new THREE.Color('#dcb2f7');
  const nearWhite = new THREE.Color('#f7ecff');
  const tmpCol = new THREE.Color();

  return {
    object: points,
    draws: 1,
    totalPoints: total,
    get burstCount() { return burstCount; },
    emit(worldPos, budColorHex, nowTime, { scale = 1.0, mouthR = 0.38, emitSpan = BUD_MOTE_EMIT_SPAN } = {}) {
      const slot = cursorSlot;
      cursorSlot = (cursorSlot + 1) % maxBursts;
      burstCount++;

      const sc = Math.max(0.05, Number(scale) || 1.0);
      const mr = Math.max(0.05, Number(mouthR) || 0.38);
      const startIdx = slot * perBurst;
      for (let i = 0; i < perBurst; i++) {
        const idx = startIdx + i;
        const theta = rnd() * Math.PI * 2;
        const radialSpd = 0.23 + rnd() * 0.30; // U(0.23, 0.53)
        const downSpd = -(0.04 + rnd() * 0.11); // -U(0.04, 0.15)
        origin[idx * 3] = worldPos.x + Math.cos(theta) * mr * sc;
        origin[idx * 3 + 1] = worldPos.y;
        origin[idx * 3 + 2] = worldPos.z + Math.sin(theta) * mr * sc;
        vel[idx * 3] = Math.cos(theta) * radialSpd;
        vel[idx * 3 + 1] = downSpd;
        vel[idx * 3 + 2] = Math.sin(theta) * radialSpd;
        // Stagger births evenly over emitSpan (3.2 s)
        startTime[idx] = nowTime + (i / Math.max(1, perBurst)) * emitSpan;
        podScale[idx] = sc;
        const isWhite = rnd() < 0.15;
        tmpCol.copy(isWhite ? nearWhite : lilac);
        color[idx * 3] = tmpCol.r;
        color[idx * 3 + 1] = tmpCol.g;
        color[idx * 3 + 2] = tmpCol.b;
      }
      geo.attributes.aOrigin.needsUpdate = true;
      geo.attributes.aVel.needsUpdate = true;
      geo.attributes.aStartTime.needsUpdate = true;
      geo.attributes.aScale.needsUpdate = true;
      geo.attributes.aColor.needsUpdate = true;
      return slot;
    },
    update(nowTime) {
      mat.uniforms.uTime.value = nowTime;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

/**
 * Clone a loaded `fruit_bloom_v4.glb` (or legacy fallback) scene using `SkeletonUtils.clone` so SkinnedMesh
 * bones and morph targets animate independently per active pod.
 * Per BUD-BLOOM-V4-HANDOFF.md: tint ONLY `bud_petal` with pod skin+glow; leave `bloom_trumpet` authored lilac.
 */
export function cloneBudTemplate(templateScene, clip, budColors) {
  const root = SkeletonUtils.clone(templateScene);
  const skinCol = new THREE.Color(budColors?.skin || budColors?.color || BUD_PALETTE[0]);
  const glowCol = new THREE.Color(budColors?.glow || budColors?.color || BUD_PALETTE[0]);
  const coreCol = new THREE.Color(budColors?.core || budColors?.glow || budColors?.color || BUD_PALETTE[0]);
  let coreNode = null;
  const petalMaterials = [];
  const trumpetMaterials = [];
  const coreMaterials = [];

  root.traverse((o) => {
    if (!coreNode && /^core$/i.test(o.name || '')) coreNode = o;
    if (!o.isMesh) return;
    o.userData.isBudBloom = true;
    o.renderOrder = 5;
    o.frustumCulled = false;
    if (o.material) {
      const m = o.material.clone();
      const mName = m.name || '';
      const oName = o.name || '';
      // Keep every bloom mesh strictly in the opaque hardware depth-tested queue so balcony.glb
      // always occludes petals & trumpet cleanly and HD 520 never pays a 4x MSAA transmission pass (#7718778630).
      m.transparent = false;
      m.depthTest = true;
      m.depthWrite = true;
      if ('transmission' in m) m.transmission = 0;
      if (/bloom_trumpet/i.test(mName) || /trumpet/i.test(oName)) {
        // Leave bloom_trumpet as authored (lilac atlas), modulate emissive via flare curve
        m.userData.baseEmissive = Number.isFinite(m.emissiveIntensity) ? m.emissiveIntensity : 3.0;
        if (Number.isFinite(m.emissiveIntensity)) m.emissiveIntensity = 3.0 * 0.4;
        trumpetMaterials.push(m);
      } else if (/bud_core/i.test(mName) || /^core$/i.test(oName)) {
        m.emissive?.copy(coreCol);
        if (m.color) m.color.copy(coreCol);
        if (Number.isFinite(m.emissiveIntensity)) m.emissiveIntensity = Math.max(m.emissiveIntensity, 2.4);
        coreMaterials.push(m);
      } else {
        // Tint ONLY bud_petal with the pod's exact Cycles skin + glow colours
        if (m.color) m.color.copy(skinCol);
        m.emissive?.copy(glowCol);
        const baseEm = Number.isFinite(m.emissiveIntensity) ? Math.max(m.emissiveIntensity, 0.85) : 0.85;
        m.emissiveIntensity = baseEm;
        m.userData.baseEmissive = baseEm;
        petalMaterials.push(m);
      }
      o.material = m;
    }
  });

  const coreBaseY = coreNode ? coreNode.position.y : -0.45;
  if (coreNode) {
    coreNode.position.y = coreBaseY - 0.42;
    coreNode.scale.setScalar(0.28);
  }
  const mixer = new THREE.AnimationMixer(root);
  const action = clip ? mixer.clipAction(clip) : null;
  if (action) {
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
  }
  return {
    root,
    mixer,
    action,
    coreNode,
    coreBaseY,
    petalMaterials,
    trumpetMaterials,
    coreMaterials,
    isV4: trumpetMaterials.length > 0,
  };
}

function buildFallbackActiveBud(budColors) {
  const root = new THREE.Group();
  const skinCol = new THREE.Color(budColors?.skin || budColors?.color || BUD_PALETTE[0]);
  const glowCol = new THREE.Color(budColors?.glow || budColors?.color || BUD_PALETTE[0]);
  const coreCol = new THREE.Color(budColors?.core || budColors?.glow || budColors?.color || BUD_PALETTE[0]);
  const petalMat = new THREE.MeshLambertMaterial({ color: skinCol, emissive: glowCol, emissiveIntensity: 0.85, side: THREE.DoubleSide });
  petalMat.userData.baseEmissive = 0.85;
  const coreMat = new THREE.MeshBasicMaterial({ color: coreCol });
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.28, 8, 6), coreMat);
  core.position.set(0, -0.75, 0);
  core.userData.isBudBloom = true;
  root.add(core);
  const petals = [];
  const pGeo = new THREE.ConeGeometry(0.28, 1.4, 4);
  pGeo.rotateX(Math.PI);
  pGeo.translate(0, -0.7, 0);
  for (let i = 0; i < 6; i++) {
    const pivot = new THREE.Group();
    pivot.rotation.y = (i / 6) * Math.PI * 2;
    const pm = new THREE.Mesh(pGeo, petalMat);
    pm.userData.isBudBloom = true;
    pivot.add(pm);
    root.add(pivot);
    petals.push(pivot);
  }
  return {
    root,
    mixer: null,
    action: null,
    petals,
    core,
    petalMaterials: [petalMat],
    trumpetMaterials: [],
    coreMaterials: [],
    isFallback: true,
    isV4: false,
  };
}

/**
 * Determine whether the Lush bud/pod/vine system should be active and visible on the current frame.
 * When Lush is driven by a video plate (`lushPlated === true`), live pods & vines MUST hide the
 * instant the Lush plate goes inactive or `plateLook !== lushLook` (#7717643645).
 */
export function resolveLushBudActive({
  inGallery = false,
  lushPlated = false,
  plateActive = false,
  plateLook = null,
  lushLook = 0,
  dioramaActive = false,
  lookFrom = null,
  lookTo = null,
  lookWipe = 1,
} = {}) {
  if (inGallery) return false;
  const lushPlateActive = Boolean(plateActive && plateLook === lushLook);
  if (lushPlated) return lushPlateActive;
  return Boolean(
    lushPlateActive
    || dioramaActive
    || lookTo === lushLook
    || (lookFrom === lushLook && lookWipe < 0.99),
  );
}

/**
 * High-level Lush Bioluminescent Bud Bloom System (v4 + live 6-pod grab/caress support).
 */
export function createBudBloomSystem({
  enabled = !BUD_BLOOM_OFF,
  plateMode = PLATE_MODE,
  placements = DEFAULT_LUSH_BUD_PLACEMENTS,
  url = BUD_BLOOM_URL,
  mouthUrl = BUD_MOUTH_URL,
  inReachUrl = BUD_IN_REACH_URL,
  wildUrl = BUD_WILD_URL,
  lodUrl = BUD_LOD_URL,
  colorsUrl = BUD_COLORS_URL,
  reachUrl = BUD_REACH_URL,
  autoload = true,
  loader = null,
} = {}) {
  const group = new THREE.Group();
  group.name = 'lush-bud-bloom-system';
  group.visible = !plateMode && Boolean(enabled);

  const liveInReachGroup = new THREE.Group();
  liveInReachGroup.name = 'lush-inreach-live-pods';
  liveInReachGroup.visible = group.visible;
  group.add(liveInReachGroup);

  const spores = buildSporeBurstPool({ maxBursts: MAX_ACTIVE_BUDS, perBurst: SPORES_PER_BURST });
  group.add(spores.object);

  const closedMat = new THREE.MeshLambertMaterial({
    color: '#ffffff',
    emissive: '#ffffff',
    emissiveIntensity: 0.48,
    colorWrite: !plateMode,
    depthWrite: true,
  });
  closedMat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      #ifdef USE_INSTANCING_COLOR
        totalEmissiveRadiance *= vColor;
      #endif`,
    );
  };
  closedMat.customProgramCacheKey = () => 'lush-bud-closed-inst-emissive';

  let fruitColorMap = null;
  let mouthRows = DEFAULT_BLOOM_V4_MOUTH;
  let grabBloomLeadSec = computeGrabBloomLeadSec(mouthRows);
  let plateTrack = null;
  let lastRailTopY = BALCONY_RAIL_CAM_Y;
  let lastRailFrontZ = BALCONY_RAIL_CAM_Z;
  let inReachRecords = [];

  const makeBudEntry = (p, idx) => {
    const name = p.name || `FRUIT_${String(idx).padStart(3, '0')}`;
    const fc = fruitColorMap?.[name] || fruitColorMap?.[`FRUIT_${String(idx).padStart(3, '0')}`] || null;
    const fallbackCol = p.color || hashColor(p.pos[0], p.pos[1], p.pos[2]);
    const anchorArr = Array.isArray(p.anchorPos) ? p.anchorPos : p.pos;
    const anchorVec = new THREE.Vector3(...anchorArr);
    const stemTipVec = new THREE.Vector3(...p.pos);
    const initLen = Math.max(0.5, anchorVec.distanceTo(stemTipVec) || 5.2);
    return {
      index: idx,
      name,
      pos: stemTipVec.clone(),
      anchorPos: anchorVec,
      stemTipPos: stemTipVec,
      restPos: stemTipVec.clone(),
      restLenM: initLen,
      yieldOffset: new THREE.Vector3(),
      yieldTarget: new THREE.Vector3(),
      yieldTiltQ: new THREE.Quaternion(),
      pendulum: null,
      autoTriggered: false,
      quat: p.quat ? new THREE.Quaternion(...p.quat) : null,
      scale: p.scale ?? 8.0,
      color: fc?.glow || p.glow || fallbackCol,
      skin: fc?.skin || p.skin || null,
      glow: fc?.glow || p.glow || fallbackCol,
      core: fc?.core || p.core || fc?.glow || p.glow || fallbackCol,
      baseOpen: Number.isFinite(Number(fc?.open))
        ? Number(fc.open)
        : (Number.isFinite(Number(p.open)) ? Number(p.open) : 0),
      sizeClass: p.sizeClass || p.size_class || null, // 'grab' | 'caress' | null
      isInReach: Boolean(p.isInReach),
      wild: Boolean(p.wild),
      wildT: p.wildT ?? null,
      harvested: false,
      inReachId: p.inReachId || null,
      touchTime: Number.isFinite(Number(p.touchTime)) ? Number(p.touchTime) : null,
      side: p.side || null,
      diameterM: Number.isFinite(Number(p.diameterM)) ? Number(p.diameterM) : null,
      lengthM: Number.isFinite(Number(p.lengthM)) ? Number(p.lengthM) : null,
      liveSwingTarget: p.liveSwingTarget || null,
      liveRig: null, // persistent live 3D fruit_bloom_v4 rig for the 6 in-reach pods in plateMode
      liveVine: null, // live tapered woody vine connecting overhead branch collar (anchorPos) -> live pod cap (pos)
      issues: [],
      activeSlot: null,
    };
  };

  let budList = placements.map(makeBudEntry);

  let closedGeo = buildFallbackClosedBudGeometry();
  let closedMesh = new THREE.InstancedMesh(closedGeo, closedMat, Math.max(1, budList.length));
  closedMesh.name = 'lush-buds-closed';
  closedMesh.frustumCulled = false;
  closedMesh.userData.isBudBloom = true;
  group.add(closedMesh);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();

  const syncClosedInstances = () => {
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      dummy.position.copy(b.pos);
      if (b.quat) dummy.quaternion.copy(b.quat);
      else dummy.rotation.set(0, (i * 1.13) % (Math.PI * 2), 0);
      // Hide from closed instanced mesh whenever a live 3D rig or active blooming clone is representing this pod
      dummy.scale.setScalar((b.activeSlot || b.liveRig) ? 0 : b.scale);
      dummy.updateMatrix();
      closedMesh.setMatrixAt(i, dummy.matrix);
      tmpColor.set(b.color);
      closedMesh.setColorAt(i, tmpColor);
    }
    closedMesh.instanceMatrix.needsUpdate = true;
    if (closedMesh.instanceColor) closedMesh.instanceColor.needsUpdate = true;
    closedMesh.boundingBox = null;
    closedMesh.boundingSphere = null;
    closedMesh.computeBoundingBox?.();
    closedMesh.computeBoundingSphere?.();
  };
  syncClosedInstances();

  let glbTemplate = null;
  let glbClip = null;
  let openScaleRatio = 1.0;
  let disposed = false;
  const activeSlots = [];

  const disposeRig = (rig) => {
    if (!rig) return;
    rig.mixer?.stopAllAction?.();
    rig.root.traverse((o) => {
      if (o.isMesh) {
        if (rig.isFallback) o.geometry?.dispose?.();
        if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose?.());
        else o.material?.dispose?.();
      }
    });
  };

  const rebuildClosedMesh = () => {
    group.remove(closedMesh);
    closedMesh.dispose();
    closedMesh = new THREE.InstancedMesh(closedGeo, closedMat, Math.max(1, budList.length));
    closedMesh.name = 'lush-buds-closed';
    closedMesh.frustumCulled = false;
    closedMesh.userData.isBudBloom = true;
    group.add(closedMesh);
    syncClosedInstances();
  };

  // Shared dark mossy woody vine material matching the Lush plate's overhanging boughs & stems.
  const liveVineMat = new THREE.MeshLambertMaterial({
    color: '#1e301b',
    emissive: '#081207',
    emissiveIntensity: 0.42,
    transparent: false,
    depthTest: true,
    depthWrite: true,
    side: THREE.DoubleSide,
  });

  const clearLiveInReachRigs = () => {
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (b.liveRig) {
        liveInReachGroup.remove(b.liveRig.root);
        disposeRig(b.liveRig);
        b.liveRig = null;
      }
      if (b.liveVine) {
        liveInReachGroup.remove(b.liveVine.mesh);
        b.liveVine.dispose();
        b.liveVine = null;
      }
      b.autoTriggered = false;
    }
  };

  const _pendCamMat = new THREE.Matrix4();
  const _pendScaleOne = new THREE.Vector3(1, 1, 1);
  const _pendPose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 44, frame: 0 };
  const _pendPosePrev = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 44, frame: 0 };
  const _pendPoseNext = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 44, frame: 0 };
  const _pendTgt = new THREE.Vector3();
  const _pendDir = new THREE.Vector3();
  const _pendFwd = new THREE.Vector3();

  /**
   * Compute fixed-length damped spherical pendulum parameters for each in-reach pod from
   * `anchorPos` (overhead `branch_collar`) and `lush.track.json` at `touchTime` (#7718220423).
   */
  const recomputePendulumTargets = (railTopY = lastRailTopY, railFrontZ = lastRailFrontZ) => {
    lastRailTopY = railTopY;
    lastRailFrontZ = railFrontZ;
    const hasTrack = Boolean(plateTrack?.frames?.length > 1);
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.isInReach) continue;
      _pendDir.subVectors(b.stemTipPos, b.anchorPos);
      const stemLen = _pendDir.length();
      if (stemLen > 1e-4) _pendDir.divideScalar(stemLen);
      else _pendDir.set(0, -1, 0);
      const aRest = pendulumDirToAngles(_pendDir);

      if (hasTrack && Number.isFinite(b.touchTime) && b.liveSwingTarget) {
        const isGrab = b.sizeClass === 'grab';
        sampleCameraTrack(plateTrack, b.touchTime, _pendPose);
        _pendCamMat.compose(_pendPose.pos, _pendPose.quat, _pendScaleOne);
        const sideSign = b.side === 'R' ? 1 : -1;
        const tgtX = Number.isFinite(Number(b.liveSwingTarget.lateral_m))
          ? Number(b.liveSwingTarget.lateral_m)
          : (sideSign * (isGrab ? 0.34 : 0.65));
        const above = Number.isFinite(Number(b.liveSwingTarget.above_rail_m))
          ? Number(b.liveSwingTarget.above_rail_m)
          : (isGrab ? 0.20 : 0.34);
        const beyond = Number.isFinite(Number(b.liveSwingTarget.beyond_rail_m))
          ? Number(b.liveSwingTarget.beyond_rail_m)
          : (isGrab ? 0.40 : 0.72);
        const eqOffset = (b.liveSwingTarget.anchor_point === 'equator' && Number.isFinite(b.lengthM))
          ? (b.lengthM * 0.5)
          : (isGrab ? 0.08 : 0.54);
        _pendTgt.set(tgtX, railTopY + above + eqOffset, railFrontZ - beyond).applyMatrix4(_pendCamMat);

        _pendDir.subVectors(_pendTgt, b.anchorPos);
        const restLenM = Math.max(0.5, _pendDir.length());
        _pendDir.divideScalar(restLenM);
        const aTouch = pendulumDirToAngles(_pendDir);

        sampleCameraTrack(plateTrack, Math.max(0, b.touchTime - 0.05), _pendPosePrev);
        sampleCameraTrack(plateTrack, b.touchTime + 0.05, _pendPoseNext);
        _pendFwd.subVectors(_pendPoseNext.pos, _pendPosePrev.pos);
        if (_pendFwd.lengthSq() > 1e-6) _pendFwd.normalize();
        else _pendFwd.set(1, 0, 0);

        const pullAway = buildVinePullAwayConfig({
          track: plateTrack,
          touchWorldPos: _pendTgt,
          touchTime: b.touchTime,
          sideSign,
          sizeClass: b.sizeClass,
        });

        b.restLenM = restLenM;
        b.pendulum = {
          anchorPos: b.anchorPos,
          restLenM,
          touchTime: b.touchTime,
          aRest,
          aTouch,
          vTouch: [_pendFwd.x * PENDULUM_BRUSH_IMPULSE, _pendFwd.z * PENDULUM_BRUSH_IMPULSE],
          pullAway,
        };
      } else {
        const restLenM = Math.max(0.5, stemLen || 5.2);
        b.restLenM = restLenM;
        b.pendulum = {
          anchorPos: b.anchorPos,
          restLenM,
          touchTime: b.touchTime,
          aRest,
          aTouch: aRest,
          vTouch: [0, 0],
        };
      }
      samplePendulumPodPosition(-100, b.pendulum, b.restPos);
    }
  };

  /** Instantiate persistent live 3D `fruit_bloom_v4.glb` rigs + slender live vines for the 6 in-reach pods. */
  const buildLiveInReachRigs = () => {
    clearLiveInReachRigs();
    if (!enabled) return 0;
    recomputePendulumTargets();
    let built = 0;
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.isInReach) continue;
      const isGrab = b.sizeClass === 'grab';
      const budColors = { skin: b.skin, glow: b.glow, core: b.core, color: b.color };
      const rig = glbTemplate
        ? cloneBudTemplate(glbTemplate, glbClip, budColors)
        : buildFallbackActiveBud(budColors);
      rig.root.name = `live-${b.inReachId || b.name}`;
      b.pos.copy(b.restPos);
      rig.root.position.copy(b.pos);
      if (b.quat) rig.root.quaternion.copy(b.quat);
      else rig.root.rotation.set(0, (b.index * 1.13) % (Math.PI * 2), 0);
      rig.root.scale.setScalar(b.scale);
      rig.root.traverse((o) => {
        o.userData.budIndex = b.index;
        o.userData.isBudBloom = true;
        o.userData.isInReachPod = true;
        o.userData.sizeClass = b.sizeClass;
      });
      if (rig.action) {
        rig.action.reset();
        rig.action.time = 0;
        rig.action.paused = true;
        rig.action.play();
        rig.mixer.update(0);
      }
      const vine = createLiveVineMesh({
        name: `live-vine-${b.inReachId || b.name}`,
        segments: 12,
        radialSegments: 6,
        rTop: isGrab ? 0.024 : 0.036,
        rTip: isGrab ? 0.010 : 0.016,
        material: liveVineMat,
      });
      vine.updateCurve(vineTop(b), b.pos, { tautness: 0 });
      b.liveRig = rig;
      b.liveVine = vine;
      liveInReachGroup.add(rig.root);
      liveInReachGroup.add(vine.mesh);
      built++;
    }
    syncClosedInstances();
    return built;
  };

  const recomputeOpenScaleRatio = () => {
    if (!glbTemplate || !closedGeo) {
      openScaleRatio = 1.0;
      return;
    }
    // fruit_bloom_v4.glb closed bud is authored at 1.6 u (matching fruit_bud_lod.glb); keep 1:1 when close.
    closedGeo.computeBoundingBox();
    const closedH = closedGeo.boundingBox ? (closedGeo.boundingBox.max.y - closedGeo.boundingBox.min.y) : 1.6;
    const openBox = new THREE.Box3().setFromObject(glbTemplate);
    const openH = openBox.isEmpty() ? 1.6 : (openBox.max.y - openBox.min.y);
    const raw = (closedH > 1e-4 && openH > 1e-4) ? (closedH / openH) : 1.0;
    openScaleRatio = Math.min(12.0, Math.max(0.5, raw));
  };

  const applyMouthData = (data) => {
    const rows = Array.isArray(data) ? data : data?.mouth_local_zup;
    if (Array.isArray(rows) && rows.length >= 2) {
      mouthRows = rows;
      grabBloomLeadSec = computeGrabBloomLeadSec(mouthRows);
      return rows.length;
    }
    return 0;
  };

  const setPlateTrack = (rawOrParsed) => {
    if (!rawOrParsed?.frames?.length) return false;
    plateTrack = rawOrParsed.frames[0]?.pos?.isVector3 ? rawOrParsed : parseCameraTrack(rawOrParsed);
    recomputePendulumTargets();
    return true;
  };

  const applyFruitColors = (colorMap) => {
    if (!colorMap || typeof colorMap !== 'object') return 0;
    fruitColorMap = colorMap;
    let matched = 0;
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      const entry = colorMap[b.name] || colorMap[`FRUIT_${String(b.index).padStart(3, '0')}`];
      if (!entry) continue;
      matched++;
      if (entry.skin) b.skin = entry.skin;
      if (entry.glow) {
        b.glow = entry.glow;
        b.color = entry.glow;
      }
      if (entry.core) b.core = entry.core;
      if (Number.isFinite(Number(entry.open))) b.baseOpen = Number(entry.open);
    }
    if (inReachRecords.length > 0) buildLiveInReachRigs();
    else syncClosedInstances();
    return matched;
  };

  /**
   * Register the 6 live 3D in-reach pods from `in_reach_pods.json` (#7670939573, #7675880716, #7676373297).
   * Matches existing FRUIT_* entries by name or appends new entries so they always exist even when the GLB
   * doesn't include them (e.g., stripped or live-only plate setup).
   */
  const applyInReachPods = (records) => {
    if (!Array.isArray(records) || records.length === 0) return 0;
    inReachRecords = records.slice();
    const byName = new Map();
    for (let i = 0; i < budList.length; i++) {
      byName.set(budList[i].name, i);
    }
    let applied = 0;
    for (let k = 0; k < records.length; k++) {
      const rec = records[k];
      if (!rec) continue;
      const pos3 = Array.isArray(rec.pos_three)
        ? rec.pos_three
        : blenderToThreePos(rec.pos_blender);
      const collar3 = Array.isArray(rec.branch_collar_three)
        ? rec.branch_collar_three
        : (Array.isArray(rec.branch_collar_blender) ? blenderToThreePos(rec.branch_collar_blender) : pos3);
      const key = rec.fruit_key || rec.id || `INREACH_${String(k).padStart(2, '0')}`;
      const sizeClass = rec.size_class || rec.sizeClass || 'grab';
      const sc = Number(rec.bloom_v4_scale) || Number(rec.scale) || (sizeClass === 'grab' ? 0.102 : 0.675);
      const fc = rec.colors || fruitColorMap?.[key] || null;

      let idx = byName.get(key);
      if (idx == null) {
        idx = budList.length;
        const entry = makeBudEntry({
          name: key,
          pos: pos3,
          anchorPos: collar3,
          scale: sc,
          skin: fc?.skin || null,
          glow: fc?.glow || BUD_PALETTE[k % BUD_PALETTE.length],
          core: fc?.core || fc?.glow || BUD_PALETTE[k % BUD_PALETTE.length],
          open: 0,
          sizeClass,
          isInReach: true,
          inReachId: rec.id || `INREACH_${String(k).padStart(2, '0')}`,
          touchTime: rec.t,
          side: rec.side,
          diameterM: rec.diameter_m,
          lengthM: rec.length_m,
          liveSwingTarget: rec.live_swing_target || null,
        }, idx);
        budList.push(entry);
        byName.set(key, idx);
      } else {
        const b = budList[idx];
        b.pos.set(pos3[0], pos3[1], pos3[2]);
        b.stemTipPos.set(pos3[0], pos3[1], pos3[2]);
        b.anchorPos.set(collar3[0], collar3[1], collar3[2]);
        b.restPos.set(pos3[0], pos3[1], pos3[2]);
        b.autoTriggered = false;
        b.scale = sc;
        b.sizeClass = sizeClass;
        b.isInReach = true;
        b.inReachId = rec.id || `INREACH_${String(k).padStart(2, '0')}`;
        b.touchTime = Number.isFinite(Number(rec.t)) ? Number(rec.t) : b.touchTime;
        b.side = rec.side || b.side;
        b.diameterM = Number.isFinite(Number(rec.diameter_m)) ? Number(rec.diameter_m) : b.diameterM;
        b.lengthM = Number.isFinite(Number(rec.length_m)) ? Number(rec.length_m) : b.lengthM;
        b.liveSwingTarget = rec.live_swing_target || null;
        if (fc?.skin) b.skin = fc.skin;
        if (fc?.glow) { b.glow = fc.glow; b.color = fc.glow; }
        if (fc?.core) b.core = fc.core;
      }
      applied++;
    }
    rebuildClosedMesh();
    buildLiveInReachRigs();
    return applied;
  };

  const WILD_COLORS = [['#2a5a3a', '#7dffc0', '#eafff2'], ['#5a2a52', '#ff8ad8', '#ffe6f7'], ['#5e3d17', '#ffc25a', '#fff2cf'], ['#1f3d5e', '#6fd0ff', '#e2f6ff'], ['#43295e', '#c08cff', '#f1e6ff']];
  let wildRecords = null;
  const applyWildPods = (records) => {
    if (!Array.isArray(records) || budList.some((b) => b.wild)) return 0;
    wildRecords = records;
    records.forEach((r, k) => {
      const [skin, glow, core] = WILD_COLORS[k % WILD_COLORS.length];
      budList.push(makeBudEntry({ name: r.id, pos: r.pos, anchorPos: [r.pos[0] + 1.5, r.pos[1] + r.top, r.pos[2] + 1], scale: WILD_SCALE * (0.9 + 0.1 * (k % 3)), skin, glow, core, sizeClass: 'grab', isInReach: true, wild: true, wildT: r.t, inReachId: r.id }, budList.length));
    });
    rebuildClosedMesh();
    buildLiveInReachRigs();
    return records.length;
  };

  const setPlacements = (nextPlacements) => {
    if (!Array.isArray(nextPlacements) || nextPlacements.length === 0) return;
    while (activeSlots.length > 0) releaseSlot(activeSlots[0]);
    clearLiveInReachRigs();
    budList = nextPlacements.map(makeBudEntry);
    rebuildClosedMesh();
    if (inReachRecords.length > 0) applyInReachPods(inReachRecords);
    if (wildRecords) applyWildPods(wildRecords);
  };

  let hasLodGeo = false;

  const applyLoadedLodGltf = (lodGltf) => {
    if (disposed || !lodGltf?.scene) return;
    const { geometry: lodGeo } = buildMergedClosedGeometry(lodGltf.scene);
    closedMesh.geometry.dispose();
    closedGeo = lodGeo;
    closedMesh.geometry = closedGeo;
    closedMesh.boundingBox = null;
    closedMesh.boundingSphere = null;
    closedMesh.computeBoundingBox?.();
    closedMesh.computeBoundingSphere?.();
    hasLodGeo = true;
    recomputeOpenScaleRatio();
  };

  const applyLoadedGltf = (gltf) => {
    if (disposed || !gltf?.scene) return;
    glbTemplate = gltf.scene;
    glbClip = (gltf.animations || []).find((a) => a.name === 'bloom') || gltf.animations?.[0] || null;
    const { geometry: nextGeo, map: petalMap, emissiveMap: petalEmissiveMap } = buildMergedClosedGeometry(glbTemplate);
    if (!hasLodGeo) {
      closedMesh.geometry.dispose();
      closedGeo = nextGeo;
      closedMesh.geometry = closedGeo;
    } else {
      nextGeo.dispose();
    }
    recomputeOpenScaleRatio();
    if (petalMap) closedMat.map = petalMap;
    if (petalEmissiveMap) {
      closedMat.emissiveMap = petalEmissiveMap;
      closedMat.emissive.set('#ffffff');
      closedMat.emissiveIntensity = 0.55;
    }
    closedMat.needsUpdate = true;
    if (inReachRecords.length > 0) buildLiveInReachRigs();
  };

  let resolveGlbReady;
  const readyPromise = new Promise((res) => { resolveGlbReady = res; });
  let podReachMap = null;
  let podIssueSlots = null;

  const applyPodReach = (reachData) => {
    const pods = reachData?.pods || reachData;
    if (!pods || typeof pods !== 'object') return 0;
    podReachMap = pods;
    podIssueSlots = reachData?.issue_slots && typeof reachData.issue_slots === 'object' ? reachData.issue_slots : null;
    return Object.keys(pods).length;
  };

  if (enabled && autoload) {
    const gltfLoader = loader || makeGLTFLoader();
    if (lodUrl) {
      gltfLoader.loadAsync(lodUrl).then(applyLoadedLodGltf).catch(() => {});
    }
    const fetchJson = (u, cb) => (u && typeof fetch === 'function')
      ? fetch(u)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => { if (!disposed && data) cb(data); })
        .catch(() => {})
      : Promise.resolve();

    const loadColors = fetchJson(colorsUrl, applyFruitColors);
    const loadReach = fetchJson(reachUrl, applyPodReach);
    const loadMouth = fetchJson(mouthUrl, applyMouthData);
    const loadInReach = fetchJson(inReachUrl, applyInReachPods).then(() => fetchJson(wildUrl, applyWildPods));
    const loadBloom = url
      ? gltfLoader.loadAsync(url).then(applyLoadedGltf).catch(() => {})
      : Promise.resolve();
    Promise.all([loadBloom, loadColors, loadReach, loadMouth, loadInReach]).then(() => resolveGlbReady(), () => resolveGlbReady());
  } else {
    resolveGlbReady();
  }

  const releaseSlot = (slot) => {
    const idx = activeSlots.indexOf(slot);
    if (idx >= 0) activeSlots.splice(idx, 1);
    slot.bud.activeSlot = null;
    if (slot.ownsRig) {
      group.remove(slot.rig.root);
      disposeRig(slot.rig);
    } else {
      // Persistent live in-reach rig: reset cleanly to closed pose & base emissive
      if (slot.rig.action) {
        slot.rig.action.time = 0;
        slot.rig.action.paused = true;
        slot.rig.mixer.update(0);
      }
      for (const m of (slot.rig.petalMaterials || [])) {
        if (Number.isFinite(m.emissiveIntensity)) m.emissiveIntensity = m.userData?.baseEmissive ?? 0.85;
      }
      for (const m of (slot.rig.trumpetMaterials || [])) {
        if (Number.isFinite(m.emissiveIntensity)) m.emissiveIntensity = 3.0 * 0.4;
      }
    }
    syncClosedInstances();
  };

  const triggerAt = (budIndex, nowTime = 0) => {
    if (!enabled) return false;
    const bud = budList[budIndex];
    if (!bud || bud.activeSlot) return false;
    if (activeSlots.length >= MAX_ACTIVE_BUDS) return false;

    const isCaressOnly = bud.sizeClass === 'caress';
    const ownsRig = !bud.liveRig;
    const budColors = { skin: bud.skin, glow: bud.glow, core: bud.core, color: bud.color };
    const rig = bud.liveRig || (glbTemplate
      ? cloneBudTemplate(glbTemplate, glbClip, budColors)
      : buildFallbackActiveBud(budColors));

    const clipDur = glbClip?.duration || (rig.isV4 ? BUD_BLOOM_CLIP_DUR : 1.0);
    const startTime = 0;
    const targetTime = clipDur;
    const burstTime = rig.isV4 ? BUD_BURST_TIME : Math.min(0.4, clipDur * 0.4);

    if (ownsRig) {
      rig.root.position.copy(bud.pos);
      if (bud.quat) rig.root.quaternion.copy(bud.quat);
      else rig.root.rotation.set(0, (bud.index * 1.13) % (Math.PI * 2), 0);
      rig.root.scale.setScalar(bud.isInReach ? bud.scale : (bud.scale * openScaleRatio));
      rig.root.traverse((o) => { o.userData.budIndex = bud.index; });
      group.add(rig.root);
    }

    if (rig.action) {
      rig.action.reset();
      rig.action.time = startTime;
      rig.action.timeScale = 1.0;
      rig.action.paused = isCaressOnly;
      rig.action.play();
      rig.mixer.update(0);
    } else if (rig.isFallback) {
      for (const p of rig.petals) p.children[0].rotation.x = 0;
    }

    const slot = {
      bud,
      rig,
      ownsRig,
      mode: isCaressOnly ? 'caress_glow' : 'bloom',
      state: isCaressOnly ? 'glow_ramp' : 'opening',
      elapsed: startTime,
      startTime,
      targetTime,
      burstTime,
      holdElapsed: 0,
      burstFired: false,
      duration: clipDur,
      scaleForMotes: bud.isInReach ? bud.scale : (bud.scale * openScaleRatio),
    };
    bud.activeSlot = slot;
    activeSlots.push(slot);
    syncClosedInstances();
    return true;
  };

  const triggerByHit = (hit, nowTime = 0) => {
    if (!enabled || !hit?.object) return false;
    if (hit.object === closedMesh && Number.isInteger(hit.instanceId)) {
      return triggerAt(hit.instanceId, nowTime);
    }
    if (Number.isInteger(hit.object.userData?.budIndex)) {
      return triggerAt(hit.object.userData.budIndex, nowTime);
    }
    return false;
  };

  const _mouthPos = new THREE.Vector3();
  const _tmpCamLocal = new THREE.Vector3();
  const _teleNdc = new THREE.Vector3();
  const _teleEq = new THREE.Vector3();
  let prevLushLocalT = null;

  const applyV4MaterialEmissive = (rig, clipT, flare) => {
    // BUD-BLOOM-V4-HANDOFF.md:
    // Petal emissiveIntensity = base * (1 + 0.55*smooth(0,0.5,t) * (1 - 0.5*flare))
    // Trumpet emissiveIntensity = 3 * (0.4 + 0.6*flare)
    const petalFactor = 1.0 + 0.55 * smoothstep(0.0, 0.5, clipT) * (1.0 - 0.5 * flare);
    for (const pm of (rig.petalMaterials || [])) {
      const base = pm.userData?.baseEmissive ?? 0.85;
      if (Number.isFinite(pm.emissiveIntensity)) pm.emissiveIntensity = base * petalFactor;
    }
    const trumpetEm = 3.0 * (0.4 + 0.6 * flare);
    for (const tm of (rig.trumpetMaterials || [])) {
      if (Number.isFinite(tm.emissiveIntensity)) tm.emissiveIntensity = trumpetEm;
    }
  };

  /** Synchronize a slot directly to an elapsed beat time (handles both smooth auto-trigger & direct seeks). */
  const syncSlotPoseAtElapsed = (slot, elapsedSec, nowTime) => {
    const elapsed = Math.max(0, elapsedSec);
    if (slot.mode === 'caress_glow') {
      let glowAlpha = 0;
      if (elapsed < CARESS_GLOW_RAMP_SEC) {
        slot.state = 'glow_ramp';
        slot.elapsed = elapsed;
        slot.holdElapsed = 0;
        const p = clamp01(elapsed / CARESS_GLOW_RAMP_SEC);
        glowAlpha = p * p * (3 - 2 * p);
      } else if (elapsed < CARESS_GLOW_RAMP_SEC + CARESS_GLOW_HOLD_SEC) {
        slot.state = 'glow_hold';
        slot.elapsed = CARESS_GLOW_RAMP_SEC;
        slot.holdElapsed = elapsed - CARESS_GLOW_RAMP_SEC;
        glowAlpha = 1;
      } else if (elapsed < CARESS_GLOW_RAMP_SEC + CARESS_GLOW_HOLD_SEC + CARESS_GLOW_DECAY_SEC) {
        slot.state = 'glow_decay';
        slot.elapsed = CARESS_GLOW_RAMP_SEC;
        slot.holdElapsed = elapsed - CARESS_GLOW_RAMP_SEC - CARESS_GLOW_HOLD_SEC;
        const p = clamp01(slot.holdElapsed / CARESS_GLOW_DECAY_SEC);
        glowAlpha = 1 - (p * p * (3 - 2 * p));
      } else {
        releaseSlot(slot);
        return;
      }
      for (const pm of (slot.rig.petalMaterials || [])) {
        const base = pm.userData?.baseEmissive ?? 0.85;
        if (Number.isFinite(pm.emissiveIntensity)) pm.emissiveIntensity = base + CARESS_GLOW_PEAK_BOOST * glowAlpha;
      }
      slot._syncedThisFrame = true;
      return;
    }

    const clipDur = slot.targetTime;
    const holdTarget = plateMode ? BUD_PLATE_OPEN_HOLD_SEC : BUD_OPEN_HOLD_SEC;
    if (elapsed < clipDur) {
      slot.state = 'opening';
      slot.elapsed = elapsed;
      slot.holdElapsed = 0;
    } else if (elapsed < clipDur + holdTarget) {
      slot.state = 'open';
      slot.elapsed = clipDur;
      slot.holdElapsed = elapsed - clipDur;
    } else if (elapsed < clipDur * 2 + holdTarget) {
      slot.state = 'closing';
      slot.elapsed = Math.max(0, clipDur - (elapsed - clipDur - holdTarget));
      slot.holdElapsed = holdTarget;
    } else {
      releaseSlot(slot);
      return;
    }

    if (slot.rig.action) {
      slot.rig.action.paused = slot.state === 'open';
      slot.rig.action.time = slot.elapsed;
      slot.rig.mixer.update(0);
    }
    const mouth = sampleBloomMouth(mouthRows, slot.elapsed);
    if (slot.rig.isV4) {
      applyV4MaterialEmissive(slot.rig, slot.elapsed, mouth.flare);
    }
    const shouldFireMotes = slot.rig.isV4
      ? (mouth.flare > BUD_MOTE_FLARE_THRESH)
      : (slot.elapsed >= slot.burstTime);
    if (!slot.burstFired && shouldFireMotes) {
      slot.burstFired = true;
      const sc = slot.scaleForMotes;
      _mouthPos.set(slot.bud.pos.x, slot.bud.pos.y + mouth.mouthY * sc, slot.bud.pos.z);
      spores.emit(_mouthPos, slot.bud.glow || slot.bud.color, nowTime, {
        scale: sc,
        mouthR: mouth.mouthR,
        emitSpan: BUD_MOTE_EMIT_SPAN,
      });
    }
    slot._syncedThisFrame = true;
  };

  /**
   * Update the 6 live 3D in-reach pods (#7718220423 — Option 1: "opens as you reach, touch in passing"):
   * - Every pod stays world-anchored on its fixed-length hanging vine (`anchorPos` = overhead branch collar,
   *   `stretchPct === 0`). No camera-space hold.
   * - Each pod swings as a damped spherical pendulum passing through its exact reach point at `touchTime`,
   *   then swings away behind the rider and damps out naturally under gravity.
   * - Pre-bloom (grab: `touchTime - grabBloomLeadSec`, derived from v4 flare curve) and pre-glow
   *   (caress: `touchTime - 1.0 s`) auto-trigger from `lushLocalT` without waiting for a hand collision.
   */
  const updateLiveInReachPositions = (
    camera,
    lushLocalT,
    nowTime = 0,
    railTopY = BALCONY_RAIL_CAM_Y,
    railFrontZ = BALCONY_RAIL_CAM_Z,
    handPoints = null,
  ) => {
    const hasT = Number.isFinite(lushLocalT);
    const hasCam = Boolean(camera && hasT);
    if (hasCam) camera.updateMatrixWorld();
    if (railTopY !== lastRailTopY || railFrontZ !== lastRailFrontZ) {
      recomputePendulumTargets(railTopY, railFrontZ);
    }
    const isSeek = !hasT || prevLushLocalT === null || lushLocalT < prevLushLocalT - 0.05 || Math.abs(lushLocalT - prevLushLocalT) > 0.65;
    if (hasT) prevLushLocalT = lushLocalT;

    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.isInReach) continue;
      const isGrab = b.sizeClass === 'grab';

      if (hasT && b.pendulum) {
        samplePendulumPodPosition(lushLocalT, b.pendulum, b.pos);
      } else {
        b.pos.copy(b.restPos);
      }
      // Contact nudge, never on the pod being touched: its reach/caress is authored to its exact pendulum position.
      const touchTau = (hasT && Number.isFinite(b.touchTime)) ? lushLocalT - b.touchTime : -Infinity;
      // Faded over 0.4 s at the window edges so the pod never jumps.
      const outside = Math.max(-PENDULUM_APPROACH_SEC - touchTau, touchTau - VINE_PULL_HIDE_AFTER_SEC);
      const nudge = POD_CONTACT_MAX_NUDGE * clamp01(outside / 0.4);
      if (hasCam && nudge > 0) resolvePodContacts(b, camera, railTopY, railFrontZ, handPoints, nudge);

      // Owner 2026-12-22 ("too closely packed"): every pod used to hang from the start of Lush, so all their sky-long
      // vines stood in a row ahead. Each pod now comes down out of the canopy on its vine POD_ENTRY_LEAD_SEC before its
      // moment (still far ahead, nothing pops), so only the next one or two hang in view.
      const entryT = b.wild ? b.wildT : b.touchTime;
      b.entryHidden = false;
      if (hasT && Number.isFinite(entryT)) {
        const k = clamp01((lushLocalT - (entryT - POD_ENTRY_LEAD_SEC)) / POD_ENTRY_DROP_SEC);
        b.entryHidden = k <= 0;
        if (k < 1) b.pos.y += (1 - k * k * (3 - 2 * k)) * POD_ENTRY_DROP_M;
      }

      const tau = (hasT && Number.isFinite(b.touchTime)) ? (lushLocalT - b.touchTime) : -Infinity;
      const hiddenAfterPull = tau >= VINE_PULL_HIDE_AFTER_SEC - 1e-6;

      if (b.wild) { // hangs in the breeze and breathes light until somebody touches it
        b.pos.x += 0.10 * Math.sin(nowTime * 0.9 + i); b.pos.z += 0.08 * Math.sin(nowTime * 1.15 + i * 1.7);
        if (b.liveRig && !b.activeSlot) for (const m of b.liveRig.petalMaterials || []) m.emissiveIntensity = (m.userData.baseEmissive ?? 0.85) * (b.harvested ? 0.45 : 1.25 + 0.55 * Math.sin(nowTime * 2.4 + i));
      }
      if (b.liveRig) {
        b.liveRig.root.position.copy(b.pos).add(b.yieldOffset);
        if (b.quat) b.liveRig.root.quaternion.copy(b.quat);
        else b.liveRig.root.rotation.set(0, (b.index * 1.13) % (Math.PI * 2), 0);
        if (b.yieldOffset.lengthSq() > 1e-8) {
          b.liveRig.root.quaternion.premultiply(b.yieldTiltQ);
        }
        b.liveRig.root.visible = !hiddenAfterPull && !b.entryHidden && (!b.wild || !hasT || lushLocalT <= b.wildT + 9);
        if (b.wild && b.liveVine) b.liveVine.mesh.visible = b.liveRig.root.visible;
      }
      if (b.liveVine) {
        if (hiddenAfterPull || b.entryHidden || (b.wild && !b.liveRig?.root.visible)) {
          b.liveVine.mesh.visible = false;
        } else {
          const pulling = tau >= 0;
          const nearTouch = pulling
            ? 0.92
            : (hasT && Number.isFinite(b.touchTime))
              ? (1 - clamp01(Math.abs(tau) / PENDULUM_APPROACH_SEC))
              : 0;
          b.liveVine.updateCurve(vineTop(b), b.pos, {
            camera: hasCam ? camera : null,
            railTopY,
            railFrontZ,
            tautness: nearTouch,
            handPoints,
          });
        }
      }

      // Auto-trigger & frame-lock pre-bloom (grab) and pre-glow (caress) to lushLocalT (mediaTime)
      // on EVERY frame so bloom/glow never drift from the camera on slow GPUs or rate changes (#7718220423, #7718778630).
      if (hasT && Number.isFinite(b.touchTime)) {
        const leadSec = isGrab ? grabBloomLeadSec : CARESS_GLOW_LEAD_SEC;
        const fireT = b.touchTime - leadSec;
        const totalDur = isGrab
          ? (BUD_BLOOM_CLIP_DUR * 2 + (plateMode ? BUD_PLATE_OPEN_HOLD_SEC : BUD_OPEN_HOLD_SEC))
          : (CARESS_GLOW_RAMP_SEC + CARESS_GLOW_HOLD_SEC + CARESS_GLOW_DECAY_SEC);
        if (lushLocalT < fireT) {
          b.autoTriggered = false;
          if (b.activeSlot?.autoTriggered) releaseSlot(b.activeSlot);
        } else if (lushLocalT < fireT + totalDur) {
          if (isSeek && b.activeSlot && !b.activeSlot.autoTriggered) releaseSlot(b.activeSlot);
          b.autoTriggered = true;
          if (!b.activeSlot && triggerAt(b.index, nowTime) && b.activeSlot) {
            b.activeSlot.autoTriggered = true;
          }
          if (b.activeSlot?.autoTriggered) {
            syncSlotPoseAtElapsed(b.activeSlot, lushLocalT - fireT, nowTime);
          }
        } else {
          b.autoTriggered = true;
          if (b.activeSlot?.autoTriggered) releaseSlot(b.activeSlot);
        }
      }
    }
  };

  const triggerInReach = (idOrIdx, nowTime = 0) => {
    if (!enabled) return false;
    if (typeof idOrIdx === 'string') {
      const found = budList.find((b) => b.isInReach && (b.inReachId === idOrIdx || b.name === idOrIdx));
      return found ? triggerAt(found.index, nowTime) : false;
    }
    const list = budList.filter((b) => b.isInReach);
    const b = list[idOrIdx];
    return b ? triggerAt(b.index, nowTime) : false;
  };

  const _yieldFinalPos = new THREE.Vector3();
  const _yieldDown = new THREE.Vector3(0, -1, 0);
  const _yieldAxis = new THREE.Vector3();
  const _yieldBaseQ = new THREE.Quaternion();
  /**
   * Apply two-way physical yield offsets emitted by hands.js during pod contact/caress.
   * Never mutates `b.pos` so authored pendulum staging & pod-contacts.test.mjs remain exact.
   */
  const applyPodYields = (yieldsMap, dt = 0.016, { camera = null, railTopY = lastRailTopY, railFrontZ = lastRailFrontZ, handPoints = null } = {}) => {
    const snap = !(dt > 1e-5);
    const k = snap ? 1 : (1 - Math.exp(-Math.min(dt, 0.1) * 18));
    const hasCam = Boolean(camera);
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.isInReach || !b.liveRig?.root?.visible) continue;
      const key = b.inReachId || b.name;
      const rec = yieldsMap ? (yieldsMap[key] || yieldsMap[b.name] || (b.inReachId ? yieldsMap[b.inReachId] : null)) : null;
      const isBig = b.sizeClass === 'caress' || (b.diameterM || 0) > 0.35;
      const maxYield = isBig ? 0.12 : 0.07;
      if (rec?.worldOffset) {
        b.yieldTarget.set(
          Number(rec.worldOffset.x ?? rec.worldOffset[0]) || 0,
          Number(rec.worldOffset.y ?? rec.worldOffset[1]) || 0,
          Number(rec.worldOffset.z ?? rec.worldOffset[2]) || 0,
        );
        const cap = Math.min(maxYield, Number(rec.maxYieldM) || maxYield);
        if (b.yieldTarget.length() > cap) b.yieldTarget.setLength(cap);
      } else {
        b.yieldTarget.set(0, 0, 0);
      }
      b.yieldOffset.lerp(b.yieldTarget, k);
      if (b.yieldOffset.lengthSq() < 1e-8 && b.yieldTarget.lengthSq() < 1e-8) {
        b.yieldOffset.set(0, 0, 0);
        continue;
      }
      // Enforce fixed-length vine no-stretch invariant
      _yieldFinalPos.copy(b.pos).add(b.yieldOffset);
      const L = Math.max(0.25, Number(b.restLenM) || 5.0);
      const span = _yieldFinalPos.distanceTo(b.anchorPos);
      if (span > L) {
        _yieldFinalPos.sub(b.anchorPos).multiplyScalar(L / span).add(b.anchorPos);
        b.yieldOffset.copy(_yieldFinalPos).sub(b.pos);
      }
      // Subtle physical swing tilt (<= 9 deg) driven by yield displacement
      const yLen = b.yieldOffset.length();
      _yieldAxis.crossVectors(_yieldDown, b.yieldOffset);
      if (_yieldAxis.lengthSq() > 1e-10) {
        _yieldAxis.normalize();
        const tiltRad = Math.min(9 * (Math.PI / 180), yLen * 1.45);
        b.yieldTiltQ.setFromAxisAngle(_yieldAxis, tiltRad);
      } else {
        b.yieldTiltQ.identity();
      }
      b.liveRig.root.position.copy(_yieldFinalPos);
      if (b.quat) _yieldBaseQ.copy(b.quat);
      else _yieldBaseQ.setFromEuler(new THREE.Euler(0, (b.index * 1.13) % (Math.PI * 2), 0));
      b.liveRig.root.quaternion.copy(_yieldBaseQ).premultiply(b.yieldTiltQ);
      b.liveRig.root.updateMatrixWorld(true);
      if (b.liveVine?.mesh?.visible) {
        b.liveVine.updateCurve(vineTop(b), _yieldFinalPos, {
          camera: hasCam ? camera : null,
          railTopY,
          railFrontZ,
          tautness: 0.9,
          handPoints,
        });
      }
    }
  };

  const getLiveInReachTelemetry = (camera = null) => {
    if (camera) camera.updateMatrixWorld();
    const liveVisible = Boolean(group.visible && liveInReachGroup.visible);
    return budList.filter((b) => b.isInReach).map((b) => {
      const halfL = Number.isFinite(b.lengthM) ? b.lengthM * 0.5 : (b.sizeClass === 'grab' ? 0.08 : 0.54);
      _teleEq.set(b.pos.x + b.yieldOffset.x, b.pos.y + b.yieldOffset.y - halfL, b.pos.z + b.yieldOffset.z);
      let uv = null;
      let depthM = null;
      if (camera) {
        _tmpCamLocal.copy(_teleEq).applyMatrix4(_teleInvCam.copy(camera.matrixWorld).invert());
        depthM = +(-_tmpCamLocal.z).toFixed(3);
        _teleNdc.copy(_teleEq).project(camera);
        uv = [+(0.5 * (_teleNdc.x + 1)).toFixed(4), +(0.5 * (1 - _teleNdc.y)).toFixed(4)];
      }
      const vineSpanM = b.anchorPos.distanceTo(b.pos);
      const restLenM = (Number.isFinite(b.restLenM) && b.restLenM > 1e-4) ? b.restLenM : vineSpanM;
      const stretchPct = restLenM > 1e-4 ? ((vineSpanM - restLenM) / restLenM) * 100 : 0;
      return {
        id: b.inReachId,
        sizeClass: b.sizeClass,
        side: b.side,
        touchTime: b.touchTime,
        pos: [+b.pos.x.toFixed(3), +b.pos.y.toFixed(3), +b.pos.z.toFixed(3)],
        colliderCenter: [+_teleEq.x.toFixed(3), +_teleEq.y.toFixed(3), +_teleEq.z.toFixed(3)],
        yieldMm: +(b.yieldOffset.length() * 1000).toFixed(2),
        anchorPos: [+b.anchorPos.x.toFixed(3), +b.anchorPos.y.toFixed(3), +b.anchorPos.z.toFixed(3)],
        vineSpanM: +vineSpanM.toFixed(3),
        restLenM: +restLenM.toFixed(3),
        stretchPct: +stretchPct.toFixed(2),
        podVisible: Boolean(liveVisible && b.liveRig?.root?.visible),
        vineVisible: Boolean(liveVisible && b.liveVine?.mesh?.visible),
        uv,
        depthM,
        activeMode: b.activeSlot?.mode || null,
        activeState: b.activeSlot?.state || null,
        bloomTime: b.activeSlot?.mode === 'bloom' ? +b.activeSlot.elapsed.toFixed(3) : null,
        sampleTime: Number.isFinite(prevLushLocalT) ? +prevLushLocalT.toFixed(3) : null,
      };
    });
  };
  const _teleInvCam = new THREE.Matrix4();

  // Pods bump the balcony and the hands instead of passing through them (#7773884754): after the pendulum sample,
  // push the pod sphere out of the rail/balcony block (camera space: below the rail top, nearer than its front
  // face) along the shallower axis, then out of every hand/finger point. Deterministic, so scrubbing stays exact.
  const _pc = new THREE.Vector3();
  const _pd = new THREE.Vector3();
  // The nudge is capped at POD_CONTACT_MAX_NUDGE: contact moves a pod a few cm, never off its authored distance
  // (uncapped it shoved the 16.4/21.2 pods off the reach and swung caress pods into the lens, atelier #7775696273).
  const _pAuth = new THREE.Vector3();
  const resolvePodContacts = (b, camera, railTopY, railFrontZ, handPoints, maxNudge) => {
    _pAuth.copy(b.pos);
    pushPodOut(b, camera, railTopY, railFrontZ, handPoints);
    _pd.subVectors(b.pos, _pAuth);
    const n = _pd.length();
    if (n > maxNudge) b.pos.copy(_pAuth).addScaledVector(_pd, maxNudge / n);
  };
  const pushPodOut = (b, camera, railTopY, railFrontZ, handPoints) => {
    const r = Math.max(0.03, (Number(b.diameterM) || 0.1) * 0.5);
    _pc.copy(b.pos).applyMatrix4(camera.matrixWorldInverse);
    if (Math.abs(_pc.x) < POD_RAIL_HALF_WIDTH + r && _pc.z > railFrontZ - r && _pc.z < 0.4 && _pc.y < railTopY + r) {
      const up = railTopY + r - _pc.y;
      const out = _pc.z - (railFrontZ - r);
      if (up <= out) _pc.y += up; else _pc.z -= out;
      b.pos.copy(_pc).applyMatrix4(camera.matrixWorld);
    }
    if (!handPoints) return;
    const minD = r + POD_HAND_RADIUS;
    for (let i = 0; i < handPoints.length; i++) {
      _pd.subVectors(b.pos, handPoints[i]);
      const d = _pd.length();
      if (d >= minD) continue;
      if (d < 1e-5) _pd.set(0, 1, 0); else _pd.divideScalar(d);
      b.pos.copy(handPoints[i]).addScaledVector(_pd, minD);
    }
  };

  const update = ({
    dt = 0.016,
    t = 0,
    gx = null,
    cameraPos = null,
    camera = null,
    lushLocalT = null,
    balconyRailY = BALCONY_RAIL_CAM_Y,
    balconyRailZ = BALCONY_RAIL_CAM_Z,
    creaturePositions = null,
    handPoints = null,
    active = true,
  } = {}) => {
    if (!enabled) {
      group.visible = false;
      liveInReachGroup.visible = false;
      return;
    }
    const isActive = Boolean(active);
    group.visible = isActive;
    liveInReachGroup.visible = isActive;
    const step = Math.min(Math.max(dt, 0.001), 0.1);
    spores.update(t);

    if (!isActive) {
      prevLushLocalT = null;
      while (activeSlots.length > 0) releaseSlot(activeSlots[0]);
      for (let i = 0; i < budList.length; i++) {
        const b = budList[i];
        if (!b.isInReach) continue;
        b.autoTriggered = false;
        if (b.liveRig) b.liveRig.root.visible = false;
        if (b.liveVine?.mesh) b.liveVine.mesh.visible = false;
      }
      return;
    }

    updateLiveInReachPositions(camera, lushLocalT, t, balconyRailY, balconyRailZ, handPoints);

    // Proximity contact triggers (disabled in PLATE_MODE so buds respond ONLY when touched)
    if (!plateMode) {
      for (let i = 0; i < budList.length; i++) {
        const b = budList[i];
        if (b.activeSlot) continue;
        if (activeSlots.length >= MAX_ACTIVE_BUDS) break;
        const budRad = b.scale * 1.4;
        let hit = false;
        if (Number.isFinite(gx)) {
          const dx = b.pos.x - gx;
          const dy = b.pos.y - 28.0;
          const dz = b.pos.z;
          if (dx * dx + dy * dy + dz * dz < (48.0 + budRad) * (48.0 + budRad)) hit = true;
        }
        if (!hit && cameraPos) {
          const d2 = b.pos.distanceToSquared(cameraPos);
          const r = 22.0 + budRad;
          if (d2 < r * r) hit = true;
        }
        if (!hit && Array.isArray(creaturePositions)) {
          const r = 14.0 + budRad;
          const r2 = r * r;
          for (let c = 0; c < creaturePositions.length; c++) {
            const cp = creaturePositions[c];
            const dx = b.pos.x - cp[0], dy = b.pos.y - cp[1], dz = b.pos.z - cp[2];
            if (dx * dx + dy * dy + dz * dz < r2) { hit = true; break; }
          }
        }
        if (hit) triggerAt(i, t);
      }
    }

    // Advance active blooming & caress-glow slots
    for (let i = activeSlots.length - 1; i >= 0; i--) {
      const slot = activeSlots[i];
      if (slot._syncedThisFrame) {
        slot._syncedThisFrame = false;
        continue;
      }
      if (slot.mode === 'caress_glow') {
        // Caress pods (#7670903195): glow only (0.6 s ramp, hold, ease back; NO bloom clip, NO motes)
        slot.elapsed += step;
        let glowAlpha = 0;
        if (slot.state === 'glow_ramp') {
          const p = clamp01(slot.elapsed / CARESS_GLOW_RAMP_SEC);
          glowAlpha = p * p * (3 - 2 * p);
          if (slot.elapsed >= CARESS_GLOW_RAMP_SEC) {
            slot.state = 'glow_hold';
            slot.holdElapsed = 0;
          }
        } else if (slot.state === 'glow_hold') {
          glowAlpha = 1;
          slot.holdElapsed += step;
          if (slot.holdElapsed >= CARESS_GLOW_HOLD_SEC) {
            slot.state = 'glow_decay';
            slot.holdElapsed = 0;
          }
        } else if (slot.state === 'glow_decay') {
          slot.holdElapsed += step;
          const p = clamp01(slot.holdElapsed / CARESS_GLOW_DECAY_SEC);
          glowAlpha = 1 - (p * p * (3 - 2 * p));
          if (slot.holdElapsed >= CARESS_GLOW_DECAY_SEC) {
            releaseSlot(slot);
            continue;
          }
        }
        for (const pm of (slot.rig.petalMaterials || [])) {
          const base = pm.userData?.baseEmissive ?? 0.85;
          if (Number.isFinite(pm.emissiveIntensity)) pm.emissiveIntensity = base + CARESS_GLOW_PEAK_BOOST * glowAlpha;
        }
        continue;
      }

      // Full bloom v4 path (0 -> 3.0 s, hold open 2.5 s in plate / 8 s non-plate, reverse 3.0 -> 0 s)
      const span = Math.max(1e-4, slot.targetTime - slot.startTime);
      if (slot.state === 'opening') {
        slot.elapsed = Math.min(slot.targetTime, slot.elapsed + step * (slot.bud.wild ? WILD_OPEN_SPEED : 1));
        if (slot.rig.action) {
          slot.rig.action.paused = false;
          slot.rig.action.time = slot.elapsed;
          slot.rig.mixer.update(0);
        }
        const p = clamp01((slot.elapsed - slot.startTime) / span);
        const mouth = sampleBloomMouth(mouthRows, slot.elapsed);
        if (slot.rig.isV4) {
          applyV4MaterialEmissive(slot.rig, slot.elapsed, mouth.flare);
        } else {
          if (slot.rig.coreNode) {
            const reveal = p * p * (3 - 2 * p);
            slot.rig.coreNode.position.y = slot.rig.coreBaseY - 0.42 * (1 - reveal);
            slot.rig.coreNode.scale.setScalar(0.28 + reveal * 0.87 + 0.24 * Math.sin(p * Math.PI));
          }
          if (slot.rig.coreMaterials?.length) {
            const glowBoost = 2.4 + 1.4 * Math.sin(p * Math.PI * 0.5);
            for (const cm of slot.rig.coreMaterials) {
              if (Number.isFinite(cm.emissiveIntensity)) cm.emissiveIntensity = glowBoost;
            }
          }
          if (slot.rig.isFallback) {
            const ease = 1 - Math.pow(1 - p, 2.2);
            const ang = ease * BUD_CLIP_MAX_RAD;
            for (const pt of slot.rig.petals) pt.children[0].rotation.x = ang;
            slot.rig.core.scale.setScalar(0.28 + 0.87 * ease + 0.24 * Math.sin(p * Math.PI));
          }
        }

        const shouldFireMotes = slot.rig.isV4
          ? (mouth.flare > BUD_MOTE_FLARE_THRESH)
          : (slot.elapsed >= slot.burstTime);
        if (!slot.burstFired && shouldFireMotes) {
          slot.burstFired = true;
          const sc = slot.scaleForMotes;
          _mouthPos.set(slot.bud.pos.x, slot.bud.pos.y + mouth.mouthY * sc, slot.bud.pos.z);
          spores.emit(_mouthPos, slot.bud.glow || slot.bud.color, t, {
            scale: sc,
            mouthR: mouth.mouthR,
            emitSpan: BUD_MOTE_EMIT_SPAN,
          });
        }
        if (slot.elapsed >= slot.targetTime - 1e-4) {
          if (slot.rig.action) {
            slot.rig.action.time = slot.targetTime;
            slot.rig.action.paused = true;
            slot.rig.mixer.update(0);
          }
          slot.state = 'open';
          slot.holdElapsed = 0;
        }
      } else if (slot.state === 'open') {
        slot.holdElapsed += step;
        const holdTarget = slot.bud.wild ? 4 : plateMode ? BUD_PLATE_OPEN_HOLD_SEC : BUD_OPEN_HOLD_SEC;
        const movedPast = !plateMode && cameraPos && slot.bud.pos.distanceTo(cameraPos) > BUD_CLOSE_DIST;
        if (slot.holdElapsed >= holdTarget || movedPast) {
          slot.state = 'closing';
          slot.elapsed = slot.targetTime;
        }
      } else if (slot.state === 'closing') {
        slot.elapsed = Math.max(slot.startTime, slot.elapsed - step);
        if (slot.rig.action) {
          slot.rig.action.paused = false;
          slot.rig.action.time = slot.elapsed;
          slot.rig.mixer.update(0);
        }
        const p = clamp01((slot.elapsed - slot.startTime) / span);
        if (slot.rig.isV4) {
          const mouth = sampleBloomMouth(mouthRows, slot.elapsed);
          applyV4MaterialEmissive(slot.rig, slot.elapsed, mouth.flare);
        } else {
          if (slot.rig.coreNode) {
            const reveal = p * p * (3 - 2 * p);
            slot.rig.coreNode.position.y = slot.rig.coreBaseY - 0.42 * (1 - reveal);
            slot.rig.coreNode.scale.setScalar(0.28 + reveal * 0.87);
          }
          if (slot.rig.coreMaterials?.length) {
            const glowBoost = 2.4 + 1.4 * p;
            for (const cm of slot.rig.coreMaterials) {
              if (Number.isFinite(cm.emissiveIntensity)) cm.emissiveIntensity = glowBoost;
            }
          }
          if (slot.rig.isFallback) {
            const ang = p * BUD_CLIP_MAX_RAD;
            for (const pt of slot.rig.petals) pt.children[0].rotation.x = ang;
            slot.rig.core.scale.setScalar(0.28 + 0.87 * p);
          }
        }
        if (slot.elapsed <= slot.startTime + 0.001) {
          releaseSlot(slot);
        }
      }
    }
  };

  const _visRay = new THREE.Raycaster();
  const _visDir = new THREE.Vector3();

  const isOccludedByCols = (camPos, budPos, dist, budScale, occluders) => {
    if (!occluders || occluders.length === 0) return false;
    _visDir.subVectors(budPos, camPos).normalize();
    _visRay.set(camPos, _visDir);
    _visRay.near = 0.2;
    _visRay.far = Math.max(0.4, dist - Math.max(0.6, budScale * 1.2));
    const hits = [];
    for (let i = 0; i < occluders.length; i++) {
      const m = occluders[i];
      if (!m?.isMesh) continue;
      THREE.Mesh.prototype.raycast.call(m, _visRay, hits);
      if (hits.length > 0) return true;
    }
    return false;
  };

  const triggerNearestInView = (camera, nowTime = 0, { maxNdcX = 0.5, maxNdcY = 0.65, maxDist = 360, occluders = null } = {}) => {
    if (!enabled || !camera || budList.length === 0) return { ok: false, index: -1 };
    camera.updateMatrixWorld();
    const ndc = new THREE.Vector3();
    const pickBest = (nxLim, nyLim, dLim, checkVis) => {
      let bestIdx = -1;
      let bestDist = Infinity;
      let bestNdc = null;
      for (let i = 0; i < budList.length; i++) {
        const b = budList[i];
        if (b.activeSlot) continue;
        ndc.copy(b.pos).project(camera);
        if (ndc.z < -1 || ndc.z > 1) continue;
        if (Math.abs(ndc.x) > nxLim || Math.abs(ndc.y) > nyLim) continue;
        const d = b.pos.distanceTo(camera.position);
        if (d <= MIN_PICK_DIST || d > dLim || d >= bestDist) continue;
        if (checkVis && !b.isInReach && isOccludedByCols(camera.position, b.pos, d, b.scale, occluders)) continue;
        bestDist = d;
        bestIdx = i;
        bestNdc = { x: ndc.x * 0.5 + 0.5, y: -ndc.y * 0.5 + 0.5 };
      }
      return bestIdx >= 0 ? { index: bestIdx, dist: bestDist, uv: bestNdc } : null;
    };
    const chosen =
      pickBest(maxNdcX, maxNdcY, maxDist, true) ||
      pickBest(0.65, 0.75, 480, true) ||
      pickBest(0.85, 0.85, Infinity, true) ||
      pickBest(0.85, 0.85, Infinity, false);
    if (!chosen) return { ok: false, index: -1 };
    const ok = triggerAt(chosen.index, nowTime);
    const chosenBud = budList[chosen.index];
    return {
      ok,
      index: chosen.index,
      sizeClass: chosenBud.sizeClass,
      inReachId: chosenBud.inReachId,
      dist: +chosen.dist.toFixed(2),
      pos: chosenBud.pos.toArray(),
      uv: chosen.uv,
    };
  };

  const _pickNdc = new THREE.Vector3();
  const _stemNdc = new THREE.Vector3();
  const _bodyPos = new THREE.Vector3();

  const pickNearestInScreenSpace = (
    ptrX,
    ptrY,
    viewW,
    viewH,
    camera,
    { radiusPx1080 = 60, occluders = null, maxDist = 600 } = {},
  ) => {
    if (!enabled || !camera || budList.length === 0 || viewW <= 0 || viewH <= 0) return null;
    camera.updateMatrixWorld();
    const radiusPx = radiusPx1080 * (viewH / 1080);
    let best = null;
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.isInReach && podReachMap?.[b.name]?.plate_hidden) continue;
      if (b.wild && (b.harvested || !b.liveRig?.root.visible)) continue;
      const radiusSq = radiusPx * radiusPx * (b.wild ? 5 : 1); // the flowers beside the path are easy to catch
      _bodyPos.set(b.pos.x, b.pos.y - b.scale * 0.8, b.pos.z);
      _pickNdc.copy(_bodyPos).project(camera);
      if (_pickNdc.z < -1 || _pickNdc.z > 1) continue;
      const bx = (_pickNdc.x * 0.5 + 0.5) * viewW;
      const by = (-_pickNdc.y * 0.5 + 0.5) * viewH;
      const bdx = bx - ptrX;
      const bdy = by - ptrY;
      let d2 = bdx * bdx + bdy * bdy;
      _stemNdc.copy(b.pos).project(camera);
      if (_stemNdc.z >= -1 && _stemNdc.z <= 1) {
        const sx = (_stemNdc.x * 0.5 + 0.5) * viewW;
        const sy = (-_stemNdc.y * 0.5 + 0.5) * viewH;
        const sd2 = (sx - ptrX) * (sx - ptrX) + (sy - ptrY) * (sy - ptrY);
        if (sd2 < d2) d2 = sd2;
      }
      if (d2 > radiusSq) continue;
      const dist = _bodyPos.distanceTo(camera.position);
      if (dist <= MIN_PICK_DIST || dist > maxDist) continue;
      const hasIssue = Boolean(b.issues?.length);
      const priority = (hasIssue ? 4 : 0) + (b.isInReach ? 2 : 0);
      if (best) {
        if (best.priority > priority) continue;
        if (best.priority === priority && d2 >= best.screenDistSq) continue;
      }
      if (!b.isInReach && isOccludedByCols(camera.position, _bodyPos, dist, b.scale, occluders)) continue;
      const screenRad = Math.min(54, Math.max(18, (b.scale * viewH * 0.72) / Math.max(4, dist)));
      best = {
        index: i,
        bud: b,
        worldPos: _bodyPos.clone(),
        x: bx,
        y: by,
        r: screenRad,
        dist,
        screenDistSq: d2,
        screenDist: Math.sqrt(d2),
        glow: b.glow || b.color || '#d07ce6',
        issues: b.issues || [],
        hasIssue,
        isInReach: b.isInReach,
        inReachId: b.inReachId,
        sizeClass: b.sizeClass,
        priority,
      };
    }
    return best;
  };

  const pickIssueTag = (
    ptrX,
    ptrY,
    viewW,
    viewH,
    camera,
    { occluders = null, maxDist = 600 } = {},
  ) => {
    if (!enabled || !camera || budList.length === 0 || viewW <= 0 || viewH <= 0) return null;
    camera.updateMatrixWorld();
    const k = Math.max(0.86, Math.min(1.12, viewH / 1080));
    const padL = 16 * k;
    const padR = 118 * k;
    const padT = 26 * k;
    const padB = 14 * k;
    let best = null;
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.issues || b.issues.length === 0) continue;
      if (!b.isInReach && podReachMap?.[b.name]?.plate_hidden) continue;
      _bodyPos.set(b.pos.x, b.pos.y - b.scale * 0.8, b.pos.z);
      _pickNdc.copy(_bodyPos).project(camera);
      if (_pickNdc.z < -1 || _pickNdc.z > 1) continue;
      if (Math.abs(_pickNdc.x) > 0.92 || Math.abs(_pickNdc.y) > 0.92) continue;
      const sx = (_pickNdc.x * 0.5 + 0.5) * viewW;
      const sy = (-_pickNdc.y * 0.5 + 0.5) * viewH;
      if (ptrX < sx - padL || ptrX > sx + padR || ptrY < sy - padT || ptrY > sy + padB) continue;
      const dist = _bodyPos.distanceTo(camera.position);
      if (dist <= MIN_PICK_DIST || dist > maxDist) continue;
      if (!b.isInReach && isOccludedByCols(camera.position, _bodyPos, dist, b.scale, occluders)) continue;
      if (best && best.dist <= dist) continue;
      best = {
        index: i,
        bud: b,
        worldPos: _bodyPos.clone(),
        x: sx,
        y: sy,
        r: Math.min(48, Math.max(16, (b.scale * viewH * 0.65) / Math.max(4, dist))),
        dist,
        glow: b.glow || b.color || '#d07ce6',
        issues: b.issues,
        hasIssue: true,
        isInReach: b.isInReach,
        inReachId: b.inReachId,
        sizeClass: b.sizeClass,
      };
    }
    return best;
  };

  let lastIssuePodMap = [];

  const assignHeroInReachIssues = (heroEntries) => {
    const inReachBuds = budList
      .filter((b) => b.isInReach && !b.wild)
      .sort((a, b) => ((Number(a.touchTime) || 0) - (Number(b.touchTime) || 0)) || String(a.inReachId || '').localeCompare(String(b.inReachId || '')));
    for (let i = 0; i < inReachBuds.length; i++) {
      inReachBuds[i].issues = [];
      inReachBuds[i].heroStopT = null;
    }
    const list = Array.isArray(heroEntries) ? heroEntries.filter((e) => e?.issue) : [];
    const count = Math.min(inReachBuds.length, list.length);
    const pods = [];
    for (let k = 0; k < count; k++) {
      const b = inReachBuds[k];
      b.issues = [list[k]];
      b.heroStopT = Math.max(0.5, (Number(b.touchTime) || (5 + k * 5)) - 0.85);
      pods.push({
        index: b.index,
        name: b.name,
        inReachId: b.inReachId,
        t: +b.heroStopT.toFixed(2),
        issueKeys: [list[k].issue.key],
      });
    }
    return { assigned: count, pods };
  };

  /** Flowers beside the path take the next issues in order; returns the ones left over. */
  const assignWildIssues = (entries) => {
    const wild = budList.filter((b) => b.wild), list = (entries || []).filter((e) => e?.issue);
    const gap = Math.max(1, Math.floor(wild.length / Math.max(1, list.length)));
    wild.forEach((b) => { b.issues = []; });
    let k = 0;
    for (let i = 0; i < wild.length && k < list.length; i += gap) { wild[i].issues = [list[k++]]; wild[i].heroStopT = Math.max(0.5, wild[i].wildT - 2.2); }
    return list.slice(k);
  };

  const assignReachableIssuePods = (
    track,
    occluders,
    lushIssues,
    { sampleHz = 2, minVisibleSec = 3.0, fallbackVisibleSec = 2.0, nearDist = 330, maxDist = 260, aspect = 16 / 9, maxIssuePods = MAX_ISSUE_PODS_PER_WORLD, reachData = null, preserveInReach = false } = {},
  ) => {
    for (let i = 0; i < budList.length; i++) {
      if (preserveInReach && budList[i].isInReach) continue;
      budList[i].issues = [];
    }
    lastIssuePodMap = [];
    const list = Array.isArray(lushIssues) ? lushIssues.filter((e) => e?.issue) : [];
    const activeReach = reachData?.pods || reachData || podReachMap;
    const activeSlotsMap = reachData?.issue_slots || podIssueSlots;
    if (list.length === 0 || budList.length === 0) {
      return { assigned: 0, usedPods: 0, overflowPacked: 0, reachableCount: 0, source: activeReach ? 'pod_reach' : 'runtime', mapping: [] };
    }

    const slotCount = Math.min(Math.max(1, maxIssuePods), list.length);
    const slotNames = activeSlotsMap?.[String(slotCount)];
    if (Array.isArray(slotNames) && slotNames.length > 0 && activeReach) {
      const byName = new Map();
      for (let i = 0; i < budList.length; i++) {
        byName.set(budList[i].name || `FRUIT_${String(i).padStart(3, '0')}`, i);
      }
      const chosen = [];
      for (let k = 0; k < slotNames.length; k++) {
        const name = slotNames[k];
        const idx = byName.get(name);
        if (idx == null) continue;
        const r = activeReach[name] || {};
        if (r.plate_hidden) continue;
        chosen.push({
          index: idx,
          name,
          visibleSec: +Number(r.visible_s || 0).toFixed(2),
          longestRunSec: +Number(r.longest_run_s ?? r.visible_s ?? 0).toFixed(2),
          minDist: +Number(r.best_dist ?? 0).toFixed(1),
          midTime: +Number(r.run_mid_t ?? r.best_t ?? 0).toFixed(2),
          rank: Number.isFinite(Number(r.rank)) ? Number(r.rank) : k + 1,
        });
      }
      if (chosen.length > 0) {
        let overflowPacked = 0;
        for (let k = 0; k < list.length; k++) {
          const target = chosen[k % chosen.length];
          if (k >= chosen.length) overflowPacked++;
          budList[target.index].issues.push(list[k]);
        }
        lastIssuePodMap = chosen.map((c) => ({
          index: c.index,
          name: c.name,
          midTime: c.midTime,
          visibleSec: c.visibleSec,
          longestRunSec: c.longestRunSec,
          minDist: c.minDist,
          rank: c.rank,
          glow: budList[c.index].glow || budList[c.index].color,
          issueKeys: budList[c.index].issues.map((e) => e.issue.key),
        }));
        return {
          assigned: list.length,
          usedPods: chosen.length,
          overflowPacked,
          reachableCount: Object.values(activeReach).filter((r) => Number(r?.longest_run_s ?? r?.visible_s ?? 0) >= fallbackVisibleSec).length,
          source: 'pod_reach_slots',
          mapping: lastIssuePodMap,
        };
      }
    }

    const nearPrimary = [];
    const farPrimary = [];
    const secondary = [];
    const anyVis = [];
    let source = 'runtime';

    if (activeReach && typeof activeReach === 'object') {
      source = 'pod_reach';
      for (let i = 0; i < budList.length; i++) {
        const name = budList[i].name || `FRUIT_${String(i).padStart(3, '0')}`;
        const r = activeReach[name];
        if (!r || !(r.visible_s > 0) || r.plate_hidden) continue;
        const runS = Number(r.longest_run_s ?? r.visible_s ?? 0);
        const dist = Number(r.best_dist ?? Infinity);
        const entry = {
          index: i,
          name,
          visibleSec: +Number(r.visible_s || 0).toFixed(2),
          longestRunSec: +runS.toFixed(2),
          minDist: +dist.toFixed(1),
          firstT: Number(r.run_start_t ?? r.first_t ?? 0),
          lastT: Number(r.run_end_t ?? r.last_t ?? r.best_t ?? 27.83),
          midTime: +Number(r.run_mid_t ?? r.best_t ?? ((Number(r.first_t || 0) + Number(r.last_t || 0)) * 0.5)).toFixed(2),
          bestPx: Array.isArray(r.best_px) ? r.best_px : null,
          rank: Number.isFinite(Number(r.rank)) ? Number(r.rank) : 9999,
        };
        anyVis.push(entry);
        if (runS >= minVisibleSec) {
          if (dist <= nearDist) nearPrimary.push(entry);
          else farPrimary.push(entry);
        } else if (runS >= fallbackVisibleSec) {
          secondary.push(entry);
        }
      }
    } else if (track?.frames?.length) {
      const dur = track.duration || (track.frames.length / (track.fps || 24));
      const dt = 1 / Math.max(0.5, sampleHz);
      const steps = Math.max(1, Math.floor(dur / dt) + 1);
      const visSec = new Float32Array(budList.length);
      const minDistArr = new Float32Array(budList.length).fill(Infinity);
      const timeSum = new Float32Array(budList.length);
      const timeCnt = new Uint16Array(budList.length);

      const probeCam = new THREE.PerspectiveCamera(44, aspect, track.near || 0.2, Math.max(4000, track.far || 2000));
      const pose = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 44, frame: 0 };
      const ndc = new THREE.Vector3();

      for (let s = 0; s < steps; s++) {
        const tSec = Math.min(dur, s * dt);
        sampleCameraTrack(track, tSec, pose);
        applyCameraTrackPose(probeCam, pose, { near: track.near || 0.2, far: Math.max(4000, track.far || 2000) });
        probeCam.updateMatrixWorld();
        for (let i = 0; i < budList.length; i++) {
          const b = budList[i];
          ndc.copy(b.pos).project(probeCam);
          if (ndc.z < -1 || ndc.z > 1) continue;
          if (Math.abs(ndc.x) > 0.80 || Math.abs(ndc.y) > 0.78) continue;
          const d = b.pos.distanceTo(probeCam.position);
          if (d <= MIN_PICK_DIST || d > maxDist) continue;
          if (!b.isInReach && isOccludedByCols(probeCam.position, b.pos, d, b.scale, occluders)) continue;
          visSec[i] += dt;
          if (d < minDistArr[i]) minDistArr[i] = d;
          timeSum[i] += tSec;
          timeCnt[i]++;
        }
      }

      for (let i = 0; i < budList.length; i++) {
        if (timeCnt[i] === 0) continue;
        const entry = {
          index: i,
          name: budList[i].name,
          visibleSec: +visSec[i].toFixed(2),
          longestRunSec: +visSec[i].toFixed(2),
          minDist: +minDistArr[i].toFixed(1),
          midTime: +(timeSum[i] / timeCnt[i]).toFixed(2),
          rank: i,
        };
        anyVis.push(entry);
        if (visSec[i] >= minVisibleSec) nearPrimary.push(entry);
        else if (visSec[i] >= fallbackVisibleSec) secondary.push(entry);
      }
    }

    const allPrimary = [...nearPrimary, ...farPrimary];
    let pool = allPrimary.length > 0 ? allPrimary : secondary.slice();
    if (pool.length < list.length && allPrimary.length > 0 && secondary.length > 0) {
      pool = [...allPrimary, ...secondary];
    }
    if (pool.length === 0 && anyVis.length > 0) {
      anyVis.sort((a, b) => (a.minDist - b.minDist) || (b.longestRunSec - a.longestRunSec) || (a.index - b.index));
      pool = anyVis.slice(0, Math.min(anyVis.length, list.length));
    }
    if (pool.length === 0) {
      return { assigned: 0, usedPods: 0, overflowPacked: 0, reachableCount: 0, source, mapping: [] };
    }

    const minSepPx = 150;
    const walkEnd = Math.max(
      track?.duration || 0,
      ...pool.map((p) => Number.isFinite(p.lastT) ? p.lastT : p.midTime),
      1.0,
    );
    const numSlots = Math.min(Math.max(1, maxIssuePods), list.length, pool.length);
    const chosen = [];
    const usedIds = new Set();

    const tooCloseOnScreen = (cand, slotT) => {
      if (!cand.bestPx) return false;
      for (let j = 0; j < chosen.length; j++) {
        const prev = chosen[j];
        if (!prev.bestPx) continue;
        const timeNear = Math.abs(cand.midTime - prev.midTime) < 6.0 ||
          (Number.isFinite(cand.firstT) && Number.isFinite(prev.firstT) && cand.firstT <= prev.lastT && prev.firstT <= cand.lastT && Math.abs(slotT - prev.slotT) < 5.0);
        if (!timeNear) continue;
        const dx = cand.bestPx[0] - prev.bestPx[0];
        const dy = cand.bestPx[1] - prev.bestPx[1];
        if (dx * dx + dy * dy < minSepPx * minSepPx) return true;
      }
      return false;
    };

    for (let k = 0; k < numSlots; k++) {
      const slotT = ((k + 0.5) * walkEnd) / numSlots;
      let bestCand = null;
      let bestScore = Infinity;
      for (let pass = 0; pass < 2 && !bestCand; pass++) {
        const enforceSep = pass === 0;
        for (let i = 0; i < pool.length; i++) {
          const c = pool[i];
          if (usedIds.has(c.index)) continue;
          if (enforceSep && tooCloseOnScreen(c, slotT)) continue;
          const timeErr = Math.abs(c.midTime - slotT);
          const inWindow = Number.isFinite(c.firstT) && Number.isFinite(c.lastT) && slotT >= c.firstT && slotT <= c.lastT;
          const edgePenalty = c.bestPx && (c.bestPx[0] < 110 || c.bestPx[0] > 1810 || c.bestPx[1] < 90 || c.bestPx[1] > 990) ? 4.0 : 0;
          const distPenalty = (c.minDist > nearDist ? 3.5 : 0) + c.minDist * 0.012;
          const score = timeErr * (inWindow ? 0.65 : 1.35) + distPenalty + edgePenalty;
          if (score < bestScore || (Math.abs(score - bestScore) < 1e-6 && c.index < (bestCand?.index ?? Infinity))) {
            bestScore = score;
            bestCand = c;
          }
        }
      }
      if (bestCand) {
        usedIds.add(bestCand.index);
        chosen.push({ ...bestCand, slotT: +slotT.toFixed(2) });
      }
    }
    chosen.sort((a, b) => (a.slotT - b.slotT) || (a.midTime - b.midTime) || (a.index - b.index));

    let overflowPacked = 0;
    for (let k = 0; k < list.length; k++) {
      const target = chosen[k % chosen.length];
      if (k >= chosen.length) overflowPacked++;
      budList[target.index].issues.push(list[k]);
    }

    lastIssuePodMap = chosen.map((c) => ({
      index: c.index,
      name: c.name,
      midTime: c.midTime,
      visibleSec: c.visibleSec,
      longestRunSec: c.longestRunSec,
      minDist: c.minDist,
      rank: c.rank,
      glow: budList[c.index].glow || budList[c.index].color,
      issueKeys: budList[c.index].issues.map((e) => e.issue.key),
    }));

    return {
      assigned: list.length,
      usedPods: chosen.length,
      overflowPacked,
      reachableCount: nearPrimary.length + farPrimary.length + secondary.length,
      source,
      mapping: lastIssuePodMap,
    };
  };

  const getVisibleIssuePods = (camera, viewW, viewH, { occluders = null, maxDist = 600 } = {}) => {
    if (!enabled || !camera || viewW <= 0 || viewH <= 0) return [];
    camera.updateMatrixWorld();
    const out = [];
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.issues || b.issues.length === 0) continue;
      if (!b.isInReach && podReachMap?.[b.name]?.plate_hidden) continue;
      if (b.isInReach && (b.entryHidden || (b.liveRig && !b.liveRig.root.visible))) continue; // no tag for a pod not yet lowered into view
      _bodyPos.set(b.pos.x, b.pos.y - b.scale * 0.8, b.pos.z);
      _pickNdc.copy(_bodyPos).project(camera);
      if (_pickNdc.z < -1 || _pickNdc.z > 1) continue;
      if (Math.abs(_pickNdc.x) > 0.88 || Math.abs(_pickNdc.y) > 0.88) continue;
      const dist = _bodyPos.distanceTo(camera.position);
      if (dist <= MIN_PICK_DIST || dist > maxDist) continue;
      if (!b.isInReach && isOccludedByCols(camera.position, _bodyPos, dist, b.scale, occluders)) continue;
      const sx = (_pickNdc.x * 0.5 + 0.5) * viewW;
      const sy = (-_pickNdc.y * 0.5 + 0.5) * viewH;
      const r = Math.min(48, Math.max(16, (b.scale * viewH * 0.65) / Math.max(4, dist)));
      out.push({
        index: i,
        name: b.name,
        x: sx,
        y: sy,
        r,
        dist: +dist.toFixed(1),
        glow: b.glow || b.color || '#d07ce6',
        sizeClass: b.sizeClass,
        isInReach: Boolean(b.isInReach),
        issues: b.issues.slice(),
        issueKeys: b.issues.map((e) => e.issue.key),
        wp: [_bodyPos.x, _bodyPos.y, _bodyPos.z],
      });
    }
    return out;
  };

  const getLushIssueStops = () => {
    const midByName = new Map();
    for (let i = 0; i < lastIssuePodMap.length; i++) {
      const m = lastIssuePodMap[i];
      if (m?.name != null && Number.isFinite(Number(m.midTime))) {
        midByName.set(m.name, Number(m.midTime));
      }
    }
    const stops = [];
    for (let i = 0; i < budList.length; i++) {
      const b = budList[i];
      if (!b.issues || b.issues.length === 0) continue;
      if (!b.isInReach && podReachMap?.[b.name]?.plate_hidden) continue;
      const t = b.isInReach
        ? (Number.isFinite(Number(b.heroStopT)) ? Number(b.heroStopT) : Math.max(0.5, (Number(b.touchTime) || 5) - 0.85))
        : (midByName.has(b.name)
          ? midByName.get(b.name)
          : Number(podReachMap?.[b.name]?.run_mid_t ?? podReachMap?.[b.name]?.best_t ?? 12));
      stops.push({
        podIndex: i,
        name: b.name,
        inReachId: b.inReachId || null,
        isInReach: Boolean(b.isInReach),
        t,
        glow: b.glow || b.color || '#d07ce6',
        issues: b.issues.slice(),
        key: b.issues[0].issue.key,
        issue: b.issues[0].issue,
        why: b.issues[0].why,
        extraIssues: b.issues.slice(1),
      });
    }
    stops.sort((a, b) => (a.t - b.t) || (a.podIndex - b.podIndex));
    return stops;
  };

  const getPodFocusData = (podIndex) => {
    const b = budList[podIndex];
    if (!b) return null;
    return {
      index: podIndex,
      bud: b,
      worldPos: new THREE.Vector3(b.pos.x, b.pos.y - b.scale * 0.8, b.pos.z),
      glow: b.glow || b.color || '#d07ce6',
      name: b.name,
      issues: b.issues ? b.issues.slice() : [],
    };
  };

  let prewarmRig = null;

  const attachPrewarmClone = (targetScene) => {
    if (!enabled || !targetScene || disposed) return null;
    if (!prewarmRig) {
      const sample = budList[0] || { skin: '#341042', glow: '#d07ce6', core: '#e0b8ff' };
      prewarmRig = glbTemplate
        ? cloneBudTemplate(glbTemplate, glbClip, sample)
        : buildFallbackActiveBud(sample);
      prewarmRig.root.name = 'lush-bud-prewarm-clone';
      prewarmRig.root.traverse((o) => {
        o.frustumCulled = false;
        o.userData.noTouch = true;
        o.raycast = () => {};
      });
      group.add(prewarmRig.root);
    }
    prewarmRig.root.visible = true;
    return () => {
      if (prewarmRig) prewarmRig.root.visible = false;
    };
  };

  const prewarm = (gl, camera, targetScene = null) => {
    if (!enabled || !gl || !camera || disposed) return false;
    const host = targetScene || new THREE.Scene();
    const detach = attachPrewarmClone(host);
    try {
      gl.compile(host, camera);
    } catch (e) { /* best-effort */ }
    detach?.();
    return true;
  };

  return {
    object: group,
    liveInReachGroup,
    spores,
    enabled: Boolean(enabled),
    readyPromise,
    attachPrewarmClone,
    prewarm,
    get activeCount() { return activeSlots.length; },
    get budCount() { return budList.length; },
    get inReachCount() { return budList.filter((b) => b.isInReach && !b.wild).length; },
    assignWildIssues,
    applyWildPods,
    resetWild() { for (const b of budList) b.harvested = false; },
    getBud: (idx) => budList[idx] || null,
    getInReachPods: () => budList.filter((b) => b.isInReach && !b.wild),
    getActiveStates: () => activeSlots.map((s) => ({
      index: s.bud.index,
      mode: s.mode,
      sizeClass: s.bud.sizeClass,
      state: s.state,
      burstFired: s.burstFired,
      elapsed: s.elapsed,
      startTime: s.startTime,
      targetTime: s.targetTime,
    })),
    applyFruitColors,
    applyMouthData,
    applyInReachPods,
    applyPodReach,
    applyLoadedGltf,
    applyLoadedLodGltf,
    applyPodYields,
    setPlateTrack,
    getGrabBloomLeadSec: () => grabBloomLeadSec,
    setPlacements,
    triggerAt,
    triggerInReach,
    triggerByHit,
    triggerNearestInView,
    getLiveInReachTelemetry,
    pickNearestInScreenSpace,
    pickIssueTag,
    assignHeroInReachIssues,
    assignReachableIssuePods,
    getVisibleIssuePods,
    getLushIssueStops,
    getPodFocusData,
    getIssuePodMap: () => lastIssuePodMap.slice(),
    update,
    dispose() {
      disposed = true;
      while (activeSlots.length > 0) releaseSlot(activeSlots[0]);
      clearLiveInReachRigs();
      liveVineMat.dispose();
      if (prewarmRig) {
        group.remove(prewarmRig.root);
        disposeRig(prewarmRig);
        prewarmRig = null;
      }
      closedGeo.dispose();
      closedMat.dispose();
      closedMesh.dispose();
      spores.dispose();
    },
  };
}
