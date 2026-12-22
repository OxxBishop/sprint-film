// Walk v3 wall card (atelier d2f5b1b): walkin.mp4 renders the card BLANK; walkin.card_corners.json gives its
// per-frame screen quad (normalized to the 1920x1080 video, corners TL, TR, BR, BL). The live sprint label is a
// flat DOM box mapped onto that quad with a CSS matrix3d homography, driven on the compositor via WAAPI keyframes.

export const WALK_CARD_URL = 'video/walkin.card_corners.json';
// Card is 28 x 22 cm (card_m); lay the label out at 20 px/cm and let the homography scale it.
export const WALK_CARD_PX = Object.freeze({ w: 560, h: 440 });
// Re-sync threshold just under half a 24 fps frame (20.83 ms), ignoring minor 3:2 pulldown jitter on 60 Hz panels.
export const WALK_CARD_SYNC_DRIFT_MS = 20;

const IDENTITY_MATRIX3D = 'matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)';

export function walkCardQuad(data, mediaTime) {
  const corners = data?.corners;
  if (!corners?.length) return null;
  const f = Math.round((Number(mediaTime) || 0) * (data.fps || 24));
  return corners[Math.min(corners.length - 1, Math.max(0, f))];
}

// Where an object-fit: cover video of vidW x vidH lands inside a boxW x boxH element.
export function coverRect(boxW, boxH, vidW = 1920, vidH = 1080) {
  const s = Math.max(boxW / vidW, boxH / vidH);
  const w = vidW * s, h = vidH * s;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

// CSS matrix3d (transform-origin 0 0) mapping a w x h box onto screen points [TL, TR, BR, BL].
// Unit-square-to-quad projective map (Heckbert 1989); null when the quad is degenerate or folds behind the eye.
export function quadToMatrix3d(w, h, pts) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = pts;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1; // zero for a collapsed quad, affine or not
  if (Math.abs(den) < 1e-12) return null;
  let g = 0, k = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    g = (dx3 * dy2 - dx2 * dy3) / den;
    k = (dx1 * dy3 - dx3 * dy1) / den;
  }
  // The projective denominator must stay positive at every corner, or the box would flip through infinity.
  if (Math.min(1, 1 + g, 1 + g + k, 1 + k) <= 1e-6) return null;
  const a = x1 - x0 + g * x1, b = x3 - x0 + k * x3, c = x0;
  const d = y1 - y0 + g * y1, e = y3 - y0 + k * y3, f = y0;
  return [a / w, d / w, 0, g / w, b / h, e / h, 0, k / h, 0, 0, 1, 0, c, f, 0, 1];
}

function quadToBoxMatrix(q, r, boxW, boxH) {
  if (!q) return null;
  const pts = q.map(([u, v]) => [r.x + u * r.w, r.y + v * r.h]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  if (Math.max(...xs) < 0 || Math.min(...xs) > boxW || Math.max(...ys) < 0 || Math.min(...ys) > boxH) return null;
  return quadToMatrix3d(WALK_CARD_PX.w, WALK_CARD_PX.h, pts);
}

// Screen-space matrix3d for the card at mediaTime inside a boxW x boxH cover-fit video, or null when off screen.
export function walkCardTransform(data, mediaTime, boxW, boxH) {
  const q = walkCardQuad(data, mediaTime);
  if (!q || !(boxW > 0) || !(boxH > 0)) return null;
  return quadToBoxMatrix(q, coverRect(boxW, boxH), boxW, boxH);
}

// Target WAAPI currentTime (ms) for a given mediaTime, biased slightly inside the frame interval so floating-point
// rounding never lands just before a steps(1, end) keyframe boundary and displays the previous frame.
export function walkCardSyncTimeMs(mediaTime, durationMs, fps = 24) {
  const dur = Math.max(0, Number(durationMs) || 0);
  const f = Number(fps) > 0 ? Number(fps) : 24;
  const biasMs = Math.min(2, 500 / f);
  const tMs = Math.max(0, Number(mediaTime) || 0) * 1000 + biasMs;
  return Math.min(dur, Math.max(0, tMs));
}

// Builds compositor-only (transform + opacity) steps(1, end) WAAPI keyframes covering every video frame.
export function buildWalkCardKeyframes(data, boxW, boxH) {
  const corners = data?.corners;
  if (!corners?.length || !(boxW > 0) || !(boxH > 0)) return null;
  const fps = Number(data.fps) > 0 ? Number(data.fps) : 24;
  const n = corners.length;
  const durationMs = (n / fps) * 1000;
  const r = coverRect(boxW, boxH);
  const keyframes = [];
  let lastTransform = IDENTITY_MATRIX3D;
  for (let i = 0; i < n; i++) {
    const m = quadToBoxMatrix(corners[i], r, boxW, boxH);
    if (m) {
      lastTransform = `matrix3d(${m.join(',')})`;
      keyframes.push({ offset: i / n, transform: lastTransform, opacity: 1, easing: 'steps(1, end)' });
    } else {
      keyframes.push({ offset: i / n, transform: lastTransform, opacity: 0, easing: 'steps(1, end)' });
    }
  }
  const lastKf = keyframes[keyframes.length - 1];
  keyframes.push({ offset: 1, transform: lastKf.transform, opacity: lastKf.opacity });
  return { keyframes, durationMs, fps, frames: n };
}

// Label text from real sprint data only (no invented numbers): name, date range, goal, issue counts.
export function walkCardLabel(sprint, done = 0, total = 0) {
  if (!sprint) return null;
  const a = Date.parse(sprint.start), b = Date.parse(sprint.end);
  const fmt = (ms, withYear) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  const dates = Number.isFinite(a) && Number.isFinite(b) ? `${fmt(a, false)} – ${fmt(b, true)}` : '';
  const days = Number.isFinite(a) && Number.isFinite(b) && b > a ? Math.max(1, Math.round((b - a) / 864e5)) : null;
  const counts = total > 0 ? `${done} of ${total} issues shipped${days ? ` · ${days} days` : ''}` : '';
  return { title: sprint.name || 'Sprint', dates, goal: sprint.goal || '', counts };
}
