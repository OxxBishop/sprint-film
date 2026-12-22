// Pure helpers for owner-approved #7929360644 story overlays (no plate changes, overlay/UI only):
// (A) Storm Mirage = "What went wrong" card (triggered at mirage touch_t 17.5 -> film 77.5 s)
// (B) Finale Lights = "Shipped work" counter + issue keys (10.4-12.0 leave lantern, 18.05 arrival, ~21 left behind)

const DAY_MS = 864e5;
const HOUR_MS = 36e5;

export const STORM_MIRAGE_TOUCH_T = 17.5;
export const STORM_MIRAGE_HIDE_T = 19.5;
export const FINALE_LEAVE_START_T = 10.4;
export const FINALE_LEAVE_END_T = 12.0;
export const FINALE_ARRIVE_T = 18.05;
export const FINALE_ARRIVE_END_T = 20.6;
export const FINALE_LEFT_BEHIND_T = 21.0;
export const FINALE_FADE_T = 26.3;

const parseMs = (iso) => {
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : null;
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const easeOutCubic = (v) => 1 - Math.pow(1 - clamp01(v), 3);

function formatBlockWhy(issue, startMs, endMs) {
  const spans = Array.isArray(issue?.blocked) ? issue.blocked : [];
  let totalMs = 0;
  let firstMs = null;
  for (let i = 0; i < spans.length; i++) {
    const a = parseMs(spans[i]?.[0]);
    const b = parseMs(spans[i]?.[1]) ?? endMs;
    if (a != null && b > a) {
      totalMs += b - a;
      if (firstMs == null || a < firstMs) firstMs = a;
    }
  }
  if (totalMs > 0) {
    const days = totalMs / DAY_MS;
    if (days >= 0.95) {
      const d = Math.max(1, Math.round(days));
      return `blocked ${d} ${d === 1 ? 'day' : 'days'}`;
    }
    const hrs = Math.max(1, Math.round(totalMs / HOUR_MS));
    return `blocked ${hrs}h`;
  }
  if (issue?.flagged) {
    const refMs = firstMs ?? parseMs(issue?.created);
    if (startMs != null && refMs != null && refMs >= startMs) {
      const dayNum = Math.max(1, Math.round((refMs - startMs) / DAY_MS) + 1);
      return `flagged day ${dayNum}`;
    }
    return 'flagged';
  }
  if (String(issue?.type || '').toLowerCase() === 'bug') return 'bug';
  return 'blocked';
}

/**
 * Extract blocked, flagged, or bug issues for the Storm Mirage "What went wrong" card.
 * Preserves real Jira fields only (never fabricates assignees or dates).
 */
export function getStormBlockedItems(sprint) {
  const issues = Array.isArray(sprint?.issues) ? sprint.issues : [];
  const startMs = parseMs(sprint?.start);
  const endMs = parseMs(sprint?.end) ?? ((startMs ?? 0) + 14 * DAY_MS);

  const items = [];
  for (let i = 0; i < issues.length; i++) {
    const issue = issues[i];
    if (!issue) continue;
    const isBlocked = Array.isArray(issue.blocked) && issue.blocked.length > 0;
    const isFlagged = Boolean(issue.flagged);
    const isBug = String(issue.type || '').toLowerCase() === 'bug';
    if (!isBlocked && !isFlagged && !isBug) continue;
    items.push({
      issue,
      key: issue.key || `ISSUE-${i + 1}`,
      summary: issue.summary || '',
      assignee: issue.assignee || 'Unassigned',
      why: formatBlockWhy(issue, startMs, endMs),
      priority: isBlocked ? 0 : isFlagged ? 1 : 2,
    });
  }
  items.sort((a, b) => a.priority - b.priority);
  return { items, count: items.length };
}

/**
 * Extract shipped vs left-behind numbers and up to `maxKeys` shipped issue keys for Finale lights.
 */
export function getFinaleShippedSummary(sprint, maxKeys = 6) {
  const issues = Array.isArray(sprint?.issues) ? sprint.issues : [];
  const shipped = issues.filter((i) => i && i.status === 'done');
  const leftBehindCount = Math.max(0, issues.length - shipped.length);
  return {
    shippedCount: shipped.length,
    leftBehindCount,
    total: issues.length,
    shippedKeys: shipped.slice(0, maxKeys).map((i) => i.key).filter(Boolean),
  };
}

/**
 * Evaluate Storm Mirage card visibility from Storm-local plate time.
 */
export function computeStormMirageCardState({
  stormLocalT,
  touchT = STORM_MIRAGE_TOUCH_T,
  hideT = STORM_MIRAGE_HIDE_T,
  itemCount = 0,
} = {}) {
  const inWindow = Number.isFinite(stormLocalT) && stormLocalT >= touchT && stormLocalT <= hideT;
  return {
    visible: inWindow,
    shouldAutoPause: inWindow && itemCount > 0,
    isEmpty: itemCount === 0,
  };
}

/**
 * Evaluate Finale lights counter, door arrival keys, and left-behind caption from Finale-local time.
 */
export function computeFinaleOverlayState({
  finaleLocalT,
  shippedCount = 0,
  leftBehindCount = 0,
} = {}) {
  if (!Number.isFinite(finaleLocalT)) {
    return { tickActive: false, tickCount: 0, tickOpacity: 0, arrivalActive: false, arrivalOpacity: 0, leftBehindActive: false, leftBehindOpacity: 0 };
  }
  const t = finaleLocalT;
  // Counter ticks 0 -> shippedCount as lights leave lantern (10.4 -> 12.0), fades cleanly by 13.0
  const tickActive = t >= FINALE_LEAVE_START_T && t <= 13.0;
  const tickU = easeOutCubic((t - FINALE_LEAVE_START_T) / Math.max(0.1, FINALE_LEAVE_END_T - FINALE_LEAVE_START_T));
  const tickCount = Math.round(shippedCount * tickU);
  const tickOpacity = !tickActive ? 0 : Math.min(clamp01((t - FINALE_LEAVE_START_T) / 0.25), clamp01((13.0 - t) / 0.5));

  // Arrival near cathedral door (18.0 -> 20.6, door flash at 18.05, "Wow." VO at 18.1)
  const arrivalActive = t >= FINALE_ARRIVE_T - 0.05 && t <= FINALE_ARRIVE_END_T;
  const arrivalOpacity = !arrivalActive ? 0 : Math.min(clamp01((t - (FINALE_ARRIVE_T - 0.05)) / 0.35), clamp01((FINALE_ARRIVE_END_T - t) / 0.55));

  // Left-behind quiet line after glide back (~21.0 -> 26.2)
  const leftBehindActive = leftBehindCount > 0 && t >= FINALE_LEFT_BEHIND_T && t < FINALE_FADE_T;
  const leftBehindOpacity = !leftBehindActive ? 0 : Math.min(clamp01((t - FINALE_LEFT_BEHIND_T) / 0.45), clamp01((FINALE_FADE_T - t) / 0.6));

  return {
    tickActive,
    tickCount,
    tickOpacity: +tickOpacity.toFixed(3),
    arrivalActive,
    arrivalOpacity: +arrivalOpacity.toFixed(3),
    leftBehindActive,
    leftBehindOpacity: +leftBehindOpacity.toFixed(3),
  };
}
