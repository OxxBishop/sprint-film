import { LOOK } from './style';

/**
 * Pure helpers for the Looney Canyon 2D clickable issue chips overlay (#7623890350, Option A).
 * Keeps scope-added Jira issues (`sprintPartition[LOOK.LOONEY]`) clickable during the painted
 * Looney ride while 3D touch raycasts stay disabled and hands rest calmly on the rail.
 */

export const LOONEY_CHIP_MAX_VISIBLE = 5;
export const LOONEY_CHIP_MAX_TITLE_CHARS = 26;
export const LOONEY_CHIP_TILTS = Object.freeze([-1.5, 1.1, -0.9, 1.3, -1.2]);

export function formatLooneyChipTitle(summary, maxChars = LOONEY_CHIP_MAX_TITLE_CHARS) {
  const clean = String(summary || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Scope added';
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function formatLooneyDayBadge(why) {
  const m = String(why || '').match(/day\s+(\d+(?:\.\d+)?)/i);
  return m ? `+d${m[1]}` : '+scope';
}

/**
 * Prepare visible chip descriptors + overflow entries from `sprintPartition[LOOK.LOONEY]`.
 * Caps visible chips at `maxVisible` (default 5); if more exist, displays `maxVisible - 1`
 * individual chips plus 1 overflow group chip so 100% of scope-added issues stay reachable
 * without cluttering the painted frame.
 */
export function prepareLooneyChipEntries(entries, { maxVisible = LOONEY_CHIP_MAX_VISIBLE } = {}) {
  const valid = (Array.isArray(entries) ? entries : []).filter((e) => e && e.issue && e.issue.key);
  if (valid.length === 0) return { chips: [], overflow: [], total: 0 };

  const cap = Math.max(2, Number(maxVisible) || LOONEY_CHIP_MAX_VISIBLE);
  const needsOverflow = valid.length > cap;
  const directCount = needsOverflow ? cap - 1 : valid.length;

  const chips = valid.slice(0, directCount).map((entry, idx) => ({
    id: entry.issue.key,
    key: entry.issue.key,
    title: formatLooneyChipTitle(entry.issue.summary),
    fullSummary: entry.issue.summary || '',
    badge: formatLooneyDayBadge(entry.why),
    tiltDeg: LOONEY_CHIP_TILTS[idx % LOONEY_CHIP_TILTS.length],
    entry,
    isOverflow: false,
  }));

  const overflow = needsOverflow ? valid.slice(directCount) : [];
  if (overflow.length > 0) {
    chips.push({
      id: '__looney_overflow__',
      key: `+${overflow.length} more`,
      title: 'more scope added',
      fullSummary: overflow.map((e) => `${e.issue.key} ${e.issue.summary || ''}`).join(' · '),
      badge: `${valid.length} total`,
      tiltDeg: LOONEY_CHIP_TILTS[directCount % LOONEY_CHIP_TILTS.length],
      entry: overflow[0],
      overflowEntries: overflow,
      isOverflow: true,
    });
  }

  return { chips, overflow, total: valid.length };
}

/**
 * Build the `onTouch` payload for a clicked Looney 2D overlay chip.
 * Marked `screenAnchored: true` so Annotations / WorldIssueCard / IssueCard anchor cleanly
 * to the chip's 2D screen position with zero 3D raycast or hand reach.
 */
export function buildLooneyChipTouchPayload({
  entry,
  allEntries = [],
  extraEntries = [],
  x = 180,
  y = 420,
  at = Date.now(),
  isSample = false,
} = {}) {
  if (!entry || !entry.issue) return null;
  const key = entry.issue.key;
  const related = (Array.isArray(allEntries) ? allEntries : [])
    .filter((e) => e && e.issue && e.issue.key !== key)
    .slice(0, 3)
    .map((e) => ({ issue: e.issue, why: e.why }));

  return {
    issue: entry.issue,
    why: entry.why || 'added mid-sprint',
    extraIssues: (Array.isArray(extraEntries) ? extraEntries : []).filter((e) => e && e.issue && e.issue.key !== key),
    look: LOOK.LOONEY,
    x,
    y,
    at,
    related,
    isSample: Boolean(isSample),
    screenAnchored: true,
    source: 'looney-chip',
  };
}
