// Pure sprint metrics for visibly driving the film from Jira data (#7230782283).
// Reads ONLY real Jira fields: sprint.start, sprint.end, sprint.name, sprint.goal,
// issues[].status, created, resolved, blocked[], type.

const DAY_MS = 864e5;
const HOUR_MS = 36e5;

function parseMs(iso) {
  const v = Date.parse(iso);
  return Number.isFinite(v) ? v : null;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Pure, deterministic sprint-to-film metrics.
 * Works for any sprint (0 to 100+ issues) without side effects or visual grading.
 */
export function computeSprintMetrics(sprint) {
  const issues = Array.isArray(sprint?.issues) ? sprint.issues : [];
  const total = issues.length;
  const startMs = parseMs(sprint?.start) ?? 0;
  const endMs = parseMs(sprint?.end) ?? (startMs + 14 * DAY_MS);
  const spanMs = Math.max(DAY_MS, endMs - startMs);

  const done = issues.filter((i) => i?.status === 'done' && parseMs(i.resolved) != null);
  const doneCount = done.length;
  const openCount = Math.max(0, total - doneCount);
  const doneRatio = total > 0 ? +(doneCount / total).toFixed(4) : 0;

  // Lush: issues shipped before the final 25% crunch window (matches touch.js issuePools)
  const late = new Set(done.filter((i) => (parseMs(i.resolved) - startMs) / spanMs >= 0.75));
  const lushIssues = done.filter((i) => !late.has(i));
  const lushCount = lushIssues.length;

  // Storm: issues flagged as blocked in Jira changelog (blocked[]) + unfinished drag
  const blockedIssues = issues.filter((i) => Array.isArray(i?.blocked) && i.blocked.length > 0);
  const blockerCount = blockedIssues.length;
  let blockedHours = 0;
  for (let i = 0; i < blockedIssues.length; i++) {
    const spans = blockedIssues[i].blocked;
    for (let j = 0; j < spans.length; j++) {
      const a = parseMs(spans[j]?.[0]);
      const b = parseMs(spans[j]?.[1]) ?? endMs;
      if (a != null && b > a) blockedHours += (b - a) / HOUR_MS;
    }
  }
  blockedHours = +blockedHours.toFixed(1);
  const unfinishedCount = issues.filter((i) => i?.status !== 'done').length;
  const bugCount = issues.filter((i) => String(i?.type || '').toLowerCase() === 'bug').length;

  // At-a-glance lightning rate multiplier:
  // - 0 blockers (clean/empty sprint): 0.0 (calm sky, zero theatrical lightning)
  // - 1 blocker: 1.0 (default 6-14 s interval)
  // - 2+ blockers / long blocked hours: scales up to 2.6x (~2.3-5.4 s interval)
  let lightningRate = 0;
  if (blockerCount > 0) {
    lightningRate = +clamp(0.75 + blockerCount * 0.42 + Math.min(0.6, blockedHours / 180), 0.85, 2.6).toFixed(2);
  } else if (unfinishedCount >= 4) {
    lightningRate = 0.55;
  }

  // Foreground rain + wetness intensity lever driven by real Jira blockers (#7320495798):
  // - Empty sprint: 0.20 (calm mist)
  // - Clean 0-blocker sprint: 0.35 (light passing drizzle)
  // - Blocked sprint: scales 0.85..1.45 with blocker count & blocked hours
  let rainIntensity = total === 0 ? 0.2 : 0.35;
  if (blockerCount > 0) {
    rainIntensity = +clamp(0.75 + blockerCount * 0.18 + Math.min(0.3, blockedHours / 240), 0.85, 1.45).toFixed(2);
  } else if (unfinishedCount >= 4) {
    rainIntensity = 0.6;
  }

  // Looney: mid-sprint scope creep (created > sprint.start + 1 day)
  const addedIssues = issues.filter((i) => {
    const c = parseMs(i?.created);
    return c != null && c > startMs + DAY_MS;
  });
  const addedCount = addedIssues.length;
  const addedRatio = total > 0 ? +(addedCount / total).toFixed(4) : 0;

  const summaryLine = total > 0 ? `${doneCount} of ${total} shipped` : 'No issues in sprint';

  return {
    total,
    doneCount,
    openCount,
    doneRatio,
    summaryLine,
    lush: {
      count: lushCount,
      podCount: Math.min(10, lushCount),
      ratio: total > 0 ? +(lushCount / total).toFixed(4) : 0,
    },
    storm: {
      blockerCount,
      blockedHours,
      unfinishedCount,
      bugCount,
      lightningRate,
      rainIntensity,
    },
    looney: {
      addedCount,
      ratio: addedRatio,
    },
    finale: {
      doneRatio,
      doneCount,
      total,
      carriedOver: openCount,
      summaryLine,
    },
  };
}
