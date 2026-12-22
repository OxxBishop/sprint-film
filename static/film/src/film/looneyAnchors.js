/**
 * Jira anchors on the painted Looney ride (owner 2026-12-16: retire the yellow chips, use the annotation tags).
 * `looney_ride.anchors.json` holds landmarks tracked through the ride video (tools/atelier/track_anchors.py):
 * per anchor, one [u, v] (0..1, v down) per video frame, or null while that landmark is off its shot.
 * Scope-added issues are dealt round-robin onto the four landmarks of whichever shot is on screen.
 */
export const LOONEY_ANCHORS_URL = 'video/looney_ride.anchors.json';
export const LOONEY_ANCHORS_PER_SHOT = 4;

export function loadLooneyAnchors(url = LOONEY_ANCHORS_URL) {
  if (typeof fetch === 'undefined') return Promise.resolve(null);
  return fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
}

/** Video-texture UV (v down) -> CSS px, inverting the ride quad's `(vUv - 0.5) * scale + 0.5 + offset`. */
export function looneyUvToScreen(u, v, uv, w, h) {
  if (!uv) return null;
  const sx = uv.uvScaleX || 1, sy = uv.uvScaleY || 1;
  const qx = (u - 0.5 - (uv.uvOffsetX || 0)) / sx + 0.5;
  const qy = ((1 - v) - 0.5 - (uv.uvOffsetY || 0)) / sy + 0.5;
  return { x: qx * w, y: (1 - qy) * h };
}

/**
 * Screen-space issue anchors for the current ride frame.
 * entries: sprintPartition[LOOK.LOONEY] ([{ issue, why }]).
 * Returns [{ id, x, y, issues, issueKeys }] for on-screen landmarks that carry at least one issue.
 */
export function computeLooneyAnchorSpots(data, entries, { videoTime = 0, uv = null, width = 0, height = 0, margin = 12 } = {}) {
  if (!data || !Array.isArray(data.anchors) || !entries || entries.length === 0 || !uv || !(width > 0)) return [];
  const fps = data.fps || 24;
  const f = Math.max(0, Math.min((data.frames || 1) - 1, Math.round(videoTime * fps)));
  const live = [];
  for (const a of data.anchors) {
    const p = a.p?.[f];
    if (p) live.push({ a, p });
  }
  const out = [];
  const n = Math.min(LOONEY_ANCHORS_PER_SHOT, live.length);
  for (let j = 0; j < n; j++) {
    const issues = entries.filter((_, i) => i % n === j);
    if (!issues.length) continue;
    const s = looneyUvToScreen(live[j].p[0], live[j].p[1], uv, width, height);
    if (!s || s.x < margin || s.x > width - margin || s.y < margin || s.y > height - margin) continue;
    out.push({ id: live[j].a.id, x: s.x, y: s.y, issues, issueKeys: issues.map((e) => e.issue?.key).filter(Boolean) });
  }
  return out;
}

export function pickLooneyAnchor(spots, px, py, radiusPx = 46) {
  let best = null, bd = radiusPx * radiusPx;
  for (const s of spots || []) {
    const d = (s.x - px) ** 2 + (s.y - py) ** 2;
    if (d <= bd) { bd = d; best = s; }
  }
  return best;
}
