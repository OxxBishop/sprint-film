export const WORLD_CARD_STYLES = Object.freeze(['spirit', 'tag', 'inscription']);
export const MAX_CARD_ISSUES = 3;

const DAY_MS = 864e5;

/**
 * Format compact, world-native status text strictly from Jira issue fields (no debug fields).
 */
export function formatCardStatus(issue, why) {
  if (issue?.blocked?.length) {
    let totalMs = 0;
    for (const span of issue.blocked) {
      const a = Date.parse(span?.[0]);
      const b = Date.parse(span?.[1]);
      if (Number.isFinite(a) && Number.isFinite(b) && b > a) totalMs += b - a;
    }
    const days = Math.max(1, Math.round(totalMs / DAY_MS));
    return totalMs > 0 ? `Blocked ${days}d` : 'Blocked';
  }
  if (typeof why === 'string' && why.trim()) {
    const clean = why.trim();
    return clean.charAt(0).toUpperCase() + clean.slice(1);
  }
  const st = String(issue?.status || '').toLowerCase();
  if (st === 'done') return 'Shipped';
  if (st === 'indeterminate') return 'In progress';
  return st ? st.charAt(0).toUpperCase() + st.slice(1) : 'Open';
}

/**
 * Extract strictly `{ key, title, status }` entries for up to `maxItems` (3) issues + `overflowCount` ("+N more").
 */
export function buildCardIssues(touched, maxItems = MAX_CARD_ISSUES) {
  if (!touched || touched.empty) return { items: [], overflowCount: 0, total: 0 };
  const raw = [];
  if (touched.issue) raw.push({ issue: touched.issue, why: touched.why });
  if (Array.isArray(touched.extraIssues)) {
    for (const ex of touched.extraIssues) {
      if (ex?.issue) raw.push({ issue: ex.issue, why: ex.why });
    }
  }
  const visible = raw.slice(0, Math.max(1, maxItems)).map(({ issue, why }) => ({
    key: String(issue.key || 'ISSUE'),
    title: String(issue.summary || issue.title || issue.key || ''),
    status: formatCardStatus(issue, why),
    issue,
  }));
  return {
    items: visible,
    overflowCount: Math.max(0, raw.length - visible.length),
    total: raw.length,
  };
}

/**
 * Compute clamped screen placement (keeping >= 48 px margin at 1080p, scaled proportionally)
 * and SVG attachment curve from the clicked pod anchor `(ax, ay)` to the card edge.
 */
export function computeWorldCardPlacement(ax, ay, viewW = 1920, viewH = 1080, cardStyle = 'spirit') {
  const w = Math.max(320, viewW || 1920);
  const h = Math.max(240, viewH || 1080);
  const margin = Math.max(24, Math.round(48 * (h / 1080)));
  const cardW = cardStyle === 'inscription' ? 390 : cardStyle === 'tag' ? 320 : 340;
  const cardH = cardStyle === 'inscription' ? 140 : 136;

  // Prefer placing on the roomier/darker side of frame relative to pod X
  const goLeft = ax > w * 0.56;
  const offsetX = cardStyle === 'inscription' ? 88 : 74;
  const offsetY = cardStyle === 'tag' ? 54 : (ay > h * 0.65 ? -92 : 24);

  const rawX = goLeft ? (ax - offsetX - cardW) : (ax + offsetX);
  const rawY = ay + offsetY;
  const cardX = Math.min(Math.max(margin, rawX), Math.max(margin, w - cardW - margin));
  const cardY = Math.min(Math.max(margin, rawY), Math.max(margin, h - cardH - margin));

  const attachX = cardStyle === 'tag'
    ? cardX + 18
    : (goLeft ? cardX + cardW - 6 : cardX + 6);
  const attachY = cardStyle === 'tag'
    ? cardY + 13
    : (cardStyle === 'inscription' ? cardY + 34 : cardY + 42);

  // Curved path from pod anchor (ax, ay) to card attachment point
  const midX = (ax + attachX) * 0.5;
  const ctrlX = cardStyle === 'tag' ? (ax + (attachX - ax) * 0.25) : midX;
  const ctrlY = cardStyle === 'tag'
    ? (ay + (attachY - ay) * 0.62)
    : (ay + (attachY - ay) * 0.22 - (goLeft ? 14 : 18));

  const pathD = cardStyle === 'inscription'
    ? `M ${ax.toFixed(1)} ${ay.toFixed(1)} L ${attachX.toFixed(1)} ${attachY.toFixed(1)}`
    : `M ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${attachX.toFixed(1)} ${attachY.toFixed(1)}`;

  return { goLeft, cardX, cardY, attachX, attachY, pathD, margin };
}
