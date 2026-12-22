/**
 * Pure helpers for Lush Option B:
 * - Deterministic top-N hero issue ranking (priority + type + distinct assignees).
 * - Filter lens matching (All / Bugs / Assignee).
 * - Next issue stepping across sorted Lush pod stops.
 */

const PRIORITY_WEIGHT = Object.freeze({
  highest: 4,
  blocker: 4,
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  lowest: 0,
});

const BUG_RE = /bug|defect|incident/i;

function priorityScore(issue) {
  const raw = String(issue?.priority || '').trim().toLowerCase();
  if (!raw) return 1.5;
  if (Object.prototype.hasOwnProperty.call(PRIORITY_WEIGHT, raw)) {
    return PRIORITY_WEIGHT[raw];
  }
  return 1.5;
}

function typeBonus(issue) {
  const raw = String(issue?.type || '').trim().toLowerCase();
  if (!raw) return 0;
  if (BUG_RE.test(raw)) return 1.5;
  if (raw === 'story') return 0.5;
  return 0;
}

function scoreEntry(entry) {
  return priorityScore(entry?.issue) + typeBonus(entry?.issue);
}

function resolvedMs(issue) {
  const ms = Date.parse(issue?.resolved);
  return Number.isFinite(ms) ? ms : Infinity;
}

function assigneeNorm(issue) {
  return String(issue?.assignee || '').trim().toLowerCase();
}

function keyStr(entry) {
  return String(entry?.issue?.key || '');
}

/**
 * Rank Lush entries deterministically and select up to `maxCount` hero issues:
 * Pass 1 picks the highest-scoring issue per distinct non-empty assignee.
 * Pass 2 fills any remaining hero slots from the sorted list.
 * Remaining unpicked entries are returned in `rest` with zero duplicates.
 */
export function rankHeroLushIssues(entries, maxCount = 6) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.issue) : [];
  const limit = Math.max(0, Math.floor(Number(maxCount) || 0));
  if (list.length === 0 || limit === 0) {
    return { hero: [], rest: list.slice() };
  }

  const sorted = list.slice().sort((a, b) => {
    const scoreDiff = scoreEntry(b) - scoreEntry(a);
    if (scoreDiff !== 0) return scoreDiff;
    const ra = resolvedMs(a.issue);
    const rb = resolvedMs(b.issue);
    if (ra !== rb) return ra - rb;
    return keyStr(a).localeCompare(keyStr(b));
  });

  const hero = [];
  const picked = new Set();
  const seenAssignees = new Set();

  // Pass 1: distinct non-empty assignees first.
  for (let i = 0; i < sorted.length && hero.length < limit; i++) {
    const entry = sorted[i];
    const who = assigneeNorm(entry.issue);
    if (!who || seenAssignees.has(who)) continue;
    const k = keyStr(entry);
    if (k && picked.has(k)) continue;
    seenAssignees.add(who);
    if (k) picked.add(k);
    hero.push(entry);
  }

  // Pass 2: fill remaining hero slots by ranked score.
  for (let i = 0; i < sorted.length && hero.length < limit; i++) {
    const entry = sorted[i];
    if (hero.includes(entry)) continue;
    const k = keyStr(entry);
    if (k && picked.has(k)) continue;
    if (k) picked.add(k);
    hero.push(entry);
  }

  const heroSet = new Set(hero);
  const rest = sorted.filter((e) => !heroSet.has(e));
  return { hero, rest };
}

/** Test whether an issue matches the active Lush filter lens. */
export function matchesLushFilter(issue, filter) {
  if (!filter || !filter.kind || filter.kind === 'all') return true;
  if (filter.kind === 'bugs') {
    return BUG_RE.test(String(issue?.type || ''));
  }
  if (filter.kind === 'assignee') {
    const want = String(filter.assignee || '').trim().toLowerCase();
    if (!want) return true;
    return assigneeNorm(issue) === want;
  }
  return true;
}

/** List non-empty assignees present in `entries` with counts (sorted desc by count, then asc by name). */
export function getLushAssignees(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const counts = new Map();
  for (let i = 0; i < list.length; i++) {
    const issue = list[i]?.issue || list[i];
    const raw = String(issue?.assignee || '').trim();
    if (!raw) continue;
    const norm = raw.toLowerCase();
    const cur = counts.get(norm);
    if (cur) cur.count += 1;
    else counts.set(norm, { name: raw, count: 1 });
  }
  return Array.from(counts.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.name.localeCompare(b.name);
  });
}

/** Count bug/defect/incident entries in `entries`. */
export function countLushBugs(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    const issue = list[i]?.issue || list[i];
    if (matchesLushFilter(issue, { kind: 'bugs' })) n += 1;
  }
  return n;
}

/**
 * Find the next matching Lush pod stop.
 * If an extra overflow issue on a pod matches while its primary does not, promote that matching issue.
 * If `currentKey` matches an item in `matching`, cycles to `(curIdx + 1) % matching.length`.
 * Otherwise picks the first matching stop after `currentLocalT + 0.35`, wrapping to `matching[0]`.
 */
export function findNextLushStop(stops, currentLocalT = 0, currentKey = null, filter = null) {
  const list = Array.isArray(stops) ? stops : [];
  const matching = [];

  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s || !s.issue) continue;
    if (matchesLushFilter(s.issue, filter)) {
      matching.push(s);
      continue;
    }
    const extras = Array.isArray(s.extraIssues) ? s.extraIssues : [];
    const hitIdx = extras.findIndex((e) => e?.issue && matchesLushFilter(e.issue, filter));
    if (hitIdx >= 0) {
      const promoted = extras[hitIdx];
      const nextExtras = [
        { issue: s.issue, why: s.why },
        ...extras.slice(0, hitIdx),
        ...extras.slice(hitIdx + 1),
      ];
      matching.push({
        ...s,
        key: promoted.issue.key,
        issue: promoted.issue,
        why: promoted.why,
        extraIssues: nextExtras,
      });
    }
  }

  if (matching.length === 0) return null;

  if (currentKey) {
    const curIdx = matching.findIndex((s) => s.key === currentKey);
    if (curIdx >= 0) {
      return matching[(curIdx + 1) % matching.length];
    }
  }

  const nowT = Number.isFinite(Number(currentLocalT)) ? Number(currentLocalT) : 0;
  for (let i = 0; i < matching.length; i++) {
    if (Number(matching[i].t) > nowT + 0.35) return matching[i];
  }
  return matching[0];
}
