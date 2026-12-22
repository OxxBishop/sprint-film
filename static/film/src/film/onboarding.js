import { LOOK } from './style';

const DAY = 864e5;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// Evaluate whether a sprint has enough Jira history to light up the six-world film,
// or if we should automatically offer (or auto-load) the built-in sample sprint for judge onboarding.
export function assessSprint(sprint) {
  const issues = Array.isArray(sprint?.issues) ? sprint.issues : [];
  const issueCount = issues.length;
  if (!sprint || issueCount === 0) {
    return {
      empty: true,
      sparse: true,
      autoSample: true,
      issueCount: 0,
      doneCount: 0,
      activePhases: 0,
      reason: 'No sprint issues found on this Jira board yet — showing the built-in sample sprint.',
    };
  }

  const start = Date.parse(sprint.start);
  const end = Date.parse(sprint.end);
  const validSpan = Number.isFinite(start) && Number.isFinite(end) && end > start;
  const span = validSpan ? end - start : 14 * DAY;
  const frac = (iso) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) && Number.isFinite(start) ? clamp01((t - start) / span) : 0;
  };

  const done = issues.filter((i) => i.status === 'done');
  const doneDated = done
    .filter((i) => i.resolved && Number.isFinite(Date.parse(i.resolved)))
    .map((i) => ({ ...i, f: frac(i.resolved) }))
    .sort((a, b) => a.f - b.f);

  const flagged = issues.filter((i) => i.blocked && i.blocked.length);
  const marks = [0, ...doneDated.map((d) => d.f), 1];
  let deadest = 0;
  for (let k = 1; k < marks.length; k++) deadest = Math.max(deadest, marks[k] - marks[k - 1]);

  let runBest = 0;
  for (const d of doneDated) {
    runBest = Math.max(runBest, doneDated.filter((e) => e.f >= d.f && e.f <= d.f + 0.15).length);
  }
  const added = issues.filter((i) => i.created && Number.isFinite(start) && Date.parse(i.created) > start + DAY);
  const late = doneDated.filter((d) => d.f >= 0.75);

  const signals = {
    flow: runBest >= 2 || done.length >= 2,
    blocker: flagged.length > 0 || (doneDated.length > 0 && deadest > 0.22),
    scopeCreep: added.length > 0,
    crunch: late.length > 0,
  };
  const activePhases = Object.values(signals).filter(Boolean).length;
  const sparse = issueCount < 5 || done.length < 2 || activePhases < 2;

  let reason = '';
  if (sparse) {
    reason = `Light sprint history (${issueCount} issue${issueCount === 1 ? '' : 's'}, ${done.length} shipped) — try the built-in sample sprint to see the whole film in full motion.`;
  }

  return {
    empty: false,
    sparse,
    autoSample: false,
    issueCount,
    doneCount: done.length,
    activePhases,
    signals,
    reason,
  };
}

// Per-world honest empty-world captions & calm metadata (used by timeline.js, Stage.jsx, Annotations.jsx).
// Worlds are NEVER merged: an empty phase becomes a short, calm passage with an honest caption.
export function emptyWorldCaption(look) {
  switch (look) {
    case LOOK.PENCIL:
      return { label: 'the plan:', headline: 'quiet start', detail: 'no planned issues logged at kickoff' };
    case LOOK.LUSH:
      return { label: 'flow:', headline: 'calm passage', detail: 'nothing shipped yet in this sprint' };
    case LOOK.STORM:
      return { label: 'blocker:', headline: 'no flagged issues', detail: 'no flagged blockers or stalls this sprint' };
    case LOOK.LOONEY:
      return { label: 'scope creep:', headline: 'steady scope', detail: '0 issues added mid-sprint' };
    case LOOK.NIGHT:
      return { label: 'crunch:', headline: 'calm finish', detail: 'no late final-quarter rush' };
    case LOOK.DAWN:
      return { label: 'ship:', headline: 'still in flight', detail: 'no issues completed yet' };
    default:
      return { label: 'sprint phase:', headline: 'calm passage', detail: 'no matching issues in this phase' };
  }
}
