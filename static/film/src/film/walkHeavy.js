/**
 * Pure helper for the flagged `?walk=heavy` rider body motion trial (#7877585250).
 * Drives a slow roll toward the planted foot, a crisp weight dip + short settle on each
 * footfall (synced to `dist / stride` from `lush.track.json`), and a slightly phase-lagged
 * head/neck sway so the giant reads as stepping without moving the real plate camera.
 */

export const HEAVY_WALK_DEFAULTS = Object.freeze({
  rollDeg: 1.2,
  dipScreenFrac: 0.015,
  neckYawDeg: 2.2,
  neckPitchDeg: 1.1,
  neckPhaseLag: 0.55,
});

const DEG2RAD = Math.PI / 180;

export function buildTrackArcLength(track) {
  const frames = track?.frames;
  if (!Array.isArray(frames) || frames.length < 2) return null;
  const dist = new Float64Array(frames.length);
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1]?.pos;
    const b = frames[i]?.pos;
    let d = 0;
    if (a && b) {
      if (typeof a.distanceTo === 'function') {
        d = a.distanceTo(b);
      } else {
        const ax = Number.isFinite(a.x) ? a.x : Number(a[0]);
        const ay = Number.isFinite(a.y) ? a.y : Number(a[1]);
        const az = Number.isFinite(a.z) ? a.z : Number(a[2]);
        const bx = Number.isFinite(b.x) ? b.x : Number(b[0]);
        const by = Number.isFinite(b.y) ? b.y : Number(b[1]);
        const bz = Number.isFinite(b.z) ? b.z : Number(b[2]);
        d = Math.hypot(bx - ax, by - ay, bz - az);
      }
      if (!Number.isFinite(d) || d < 0) d = 0;
    }
    dist[i] = dist[i - 1] + d;
  }
  return dist;
}

export function sampleHeavyWalk(
  dist,
  stride,
  {
    playing = true,
    fovDeg = 44,
    refDistM = 1.08,
    rollDeg = HEAVY_WALK_DEFAULTS.rollDeg,
    dipScreenFrac = HEAVY_WALK_DEFAULTS.dipScreenFrac,
    neckYawDeg = HEAVY_WALK_DEFAULTS.neckYawDeg,
    neckPitchDeg = HEAVY_WALK_DEFAULTS.neckPitchDeg,
    neckPhaseLag = HEAVY_WALK_DEFAULTS.neckPhaseLag,
  } = {},
) {
  if (!playing || !Number.isFinite(dist) || !Number.isFinite(stride) || stride <= 0) {
    return {
      active: false,
      rollRad: 0,
      dipM: 0,
      neckYawRad: 0,
      neckPitchRad: 0,
      stepPhase: 0,
    };
  }

  // Footfalls occur at integer multiples of `stride`; sin(stepPhase) alternates left/right roll.
  const stepPhase = (dist / stride) * Math.PI;
  const rollRad = Math.sin(stepPhase) * (rollDeg * DEG2RAD);

  // Normalized fraction within the current step [0, 1); 0 = footfall impact.
  const u = (((dist % stride) + stride) % stride) / stride;
  let dipPulse = 0;
  if (u < 0.18) {
    dipPulse = Math.sin((u / 0.18) * (Math.PI * 0.5));
  } else if (u < 0.58) {
    dipPulse = Math.cos(((u - 0.18) / 0.40) * (Math.PI * 0.5));
  }

  const safeFov = Number.isFinite(fovDeg) && fovDeg > 1 ? fovDeg : 44;
  const safeRef = Number.isFinite(refDistM) && refDistM > 0.05 ? refDistM : 1.08;
  const viewHAtRef = 2 * safeRef * Math.tan((safeFov * DEG2RAD) * 0.5);
  const dipM = dipPulse * dipScreenFrac * viewHAtRef;

  const neckPhase = stepPhase - neckPhaseLag;
  const neckYawRad = Math.sin(neckPhase) * (neckYawDeg * DEG2RAD);
  const neckPitchRad = Math.sin(2 * neckPhase) * (neckPitchDeg * DEG2RAD);

  return {
    active: true,
    rollRad,
    dipM,
    neckYawRad,
    neckPitchRad,
    stepPhase,
  };
}
