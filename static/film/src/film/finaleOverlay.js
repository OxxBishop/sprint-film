// Per-frame 2D overlay transform driver for the reworked full-frame Finale cut (finale_cut.overlay.json).
// Because videoPlate.js renders an NDC fullscreen quad inside the same Three.js <Canvas>, applying a CSS
// transform to <Canvas> would double-transform the video plate. Instead we drive Three.js
// camera.setViewOffset(1920, 1080, x, y, w, h), which applies the exact pixel-for-pixel formula
// screen = (p - anchor) * zoom + (960, 540) ONLY to live 3D layers (balcony, hands, giant).

const DEFAULT_W = 1920;
const DEFAULT_H = 1080;

// Owner-approved base calibration matching the Finale mock (#7928724220): zooms the live
// rider view out 1.7x so lantern glass lands on the mote origin, post + rail top stay in frame,
// and both hands rest visibly on the rail. Override with ?fcal=s,bx,by for tuning.
export const FINALE_CAL = Object.freeze({ s: 1.7, bx: -565, by: -144 });
// Lift giant in Finale POV so the tortoise head sits centre-left above the rail at t=8..22 s.
export const FINALE_HEAD_LIFT_M = 8.5;

// Storm rider view calibration (#7942571744): maps Storm's 44 deg level camera to match Lush's
// 65 deg / -5 deg rider framing (rail + both hands + tortoise head + lantern) without shifting the NDC video plate.
export const STORM_RIDER_CAL = Object.freeze({ s: 1.58, bx: -557, by: -155 });

export function applyStormRiderViewOffset(camera, active, fullW = DEFAULT_W, fullH = DEFAULT_H, cal = STORM_RIDER_CAL) {
  if (!camera) return null;
  if (!active) {
    camera.clearViewOffset?.();
    return null;
  }
  const s = Math.max(0.05, Number(cal?.s) || STORM_RIDER_CAL.s);
  const w = fullW * s;
  const h = fullH * s;
  const x = Number.isFinite(Number(cal?.bx)) ? Number(cal.bx) : (fullW - w) * 0.5;
  const y = Number.isFinite(Number(cal?.by)) ? Number(cal.by) : -155;
  camera.setViewOffset(fullW, fullH, x, y, w, h);
  return { fullW, fullH, x, y, w, h };
}

export function resolveFinaleCal(search) {
  const raw = search ?? (typeof location !== 'undefined' ? location.search : '');
  if (typeof raw === 'string' && raw) {
    const val = new URLSearchParams(raw).get('fcal');
    if (val) {
      const parts = val.split(',').map(Number);
      if (parts.length === 3 && parts.every(Number.isFinite) && parts[0] > 0.05) {
        return { s: parts[0], bx: parts[1], by: parts[2] };
      }
    }
  }
  return FINALE_CAL;
}

const lerp = (a, b, k) => a + (b - a) * k;

/**
 * Sample finale_cut.overlay.json at Finale-local time `localT` (seconds).
 * Returns null before the first frame (t < 8.0 s third-person splash shot, where live layers hide).
 */
export function sampleFinaleOverlay(frames, localT) {
  if (!Array.isArray(frames) || !frames.length || !Number.isFinite(localT)) return null;
  const first = frames[0];
  if (localT < first.t) return null;
  const last = frames[frames.length - 1];
  if (localT >= last.t) {
    return {
      t: localT,
      zoom: Number(last.zoom) || 1,
      anchor: [Number(last.anchor?.[0]) || DEFAULT_W * 0.5, Number(last.anchor?.[1]) || DEFAULT_H * 0.5],
      lamp: Number.isFinite(Number(last.lamp)) ? Number(last.lamp) : 0.9,
      head_drop_px: Number(last.head_drop_px) || 0,
      lift: Number(last.lift) || 0,
    };
  }
  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= localT) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  const span = Math.max(1e-6, b.t - a.t);
  const k = Math.max(0, Math.min(1, (localT - a.t) / span));
  return {
    t: localT,
    zoom: lerp(Number(a.zoom) || 1, Number(b.zoom) || 1, k),
    anchor: [
      lerp(Number(a.anchor?.[0]) || DEFAULT_W * 0.5, Number(b.anchor?.[0]) || DEFAULT_W * 0.5, k),
      lerp(Number(a.anchor?.[1]) || DEFAULT_H * 0.5, Number(b.anchor?.[1]) || DEFAULT_H * 0.5, k),
    ],
    lamp: lerp(Number.isFinite(Number(a.lamp)) ? Number(a.lamp) : 0.9, Number.isFinite(Number(b.lamp)) ? Number(b.lamp) : 0.9, k),
    head_drop_px: lerp(Number(a.head_drop_px) || 0, Number(b.head_drop_px) || 0, k),
    lift: lerp(Number(a.lift) || 0, Number(b.lift) || 0, k),
  };
}

/**
 * Convert an overlay sample into a Three.js PerspectiveCamera.setViewOffset sub-window matching
 * the calibrated Finale framing (FINALE_CAL: { s, bx, by }, #7928724220).
 */
export function computeFinaleViewOffset(sample, fullW = DEFAULT_W, fullH = DEFAULT_H, cal = resolveFinaleCal()) {
  if (!sample || !Array.isArray(sample.anchor)) return null;
  const zoom = Math.max(0.01, Number(sample.zoom) || 1);
  const ax = Number(sample.anchor[0]);
  const ay = Number(sample.anchor[1]);
  if (!Number.isFinite(ax) || !Number.isFinite(ay)) return null;
  const s = Math.max(0.05, Number(cal?.s) || FINALE_CAL.s);
  const bx = Number.isFinite(Number(cal?.bx)) ? Number(cal.bx) : FINALE_CAL.bx;
  const by = Number.isFinite(Number(cal?.by)) ? Number(cal.by) : FINALE_CAL.by;
  const w = (fullW * s) / zoom;
  const h = (fullH * s) / zoom;
  return {
    fullW,
    fullH,
    x: bx + s * (ax - (fullW * 0.5) / zoom),
    y: by + s * (ay - (fullH * 0.5) / zoom),
    w,
    h,
  };
}

/**
 * Apply (or clear when `sample` is null) the Finale overlay view offset on a Three.js PerspectiveCamera.
 */
export function applyFinaleViewOffset(camera, sample, fullW = DEFAULT_W, fullH = DEFAULT_H, cal = resolveFinaleCal()) {
  if (!camera) return null;
  const v = computeFinaleViewOffset(sample, fullW, fullH, cal);
  if (v) {
    camera.setViewOffset(v.fullW, v.fullH, v.x, v.y, v.w, v.h);
  } else {
    camera.clearViewOffset?.();
  }
  return v;
}

/**
 * Convert head_drop_px (1080 px mock reference) into a world-space downward delta at `distance`
 * and `fovDeg`, scaled by `calScale` (FINALE_CAL.s) because the live rider view is zoomed out.
 */
export function headDropWorldOffset(headDropPx, distance, fovDeg, fullH = DEFAULT_H, calScale = resolveFinaleCal().s) {
  const px = Number(headDropPx) || 0;
  const s = Math.max(0.05, Number(calScale) || 1);
  if (!px || !(distance > 0) || !(fovDeg > 0) || !(fullH > 0)) return 0;
  return -((px * s) / fullH) * 2 * distance * Math.tan((fovDeg * Math.PI) / 360);
}
