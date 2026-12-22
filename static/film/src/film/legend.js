import { LOOK } from './style';

// Must-Have 2: Minimal phase legend — teaches one rule on first entry to each world
// ("touch the world to inspect its issues" + the world's phase name) in annotation style,
// then fades out cleanly so the frame stays uncluttered.

export const LEGEND_RULE = 'touch the world to inspect its issues';
export const LEGEND_DURATION_MS = 4600;
const FADE_IN_MS = 260;
const FADE_OUT_MS = 1100;

export const PHASE_LEGEND = Object.freeze({
  [LOOK.PENCIL]: { phase: 'the plan', tag: 'kickoff scope' },
  [LOOK.LUSH]: { phase: 'flow', tag: 'shipped in stride' },
  [LOOK.STORM]: { phase: 'blocker', tag: 'flagged & stalled' },
  [LOOK.LOONEY]: { phase: 'scope creep', tag: 'added mid-sprint' },
  [LOOK.NIGHT]: { phase: 'crunch', tag: 'final-quarter finish' },
  [LOOK.DAWN]: { phase: 'ship', tag: 'sprint aftermath' },
});

export function phaseMeta(look) {
  return PHASE_LEGEND[look] || { phase: 'sprint', tag: '' };
}

export function legendOpacity(entry, now) {
  if (!entry) return 0;
  const age = now - entry.at;
  const dur = entry.durationMs || LEGEND_DURATION_MS;
  if (age < 0 || age >= dur) return 0;
  if (age < FADE_IN_MS) return age / FADE_IN_MS;
  const rem = dur - age;
  if (rem < FADE_OUT_MS) return rem / FADE_OUT_MS;
  return 1;
}

export function createLegendTracker() {
  const seen = new Set();

  // touchable=false (a world with nothing to touch, e.g. the plated Finale without hands) drops the touch rule.
  function enter(look, { empty = false, emptyInfo = null, now = Date.now(), touchable = true } = {}) {
    if (seen.has(look)) return null;
    seen.add(look);
    const meta = phaseMeta(look);
    return {
      look,
      phase: meta.phase,
      tag: empty && emptyInfo?.headline ? emptyInfo.headline : meta.tag,
      rule: touchable ? LEGEND_RULE : null,
      empty: Boolean(empty),
      at: now,
      durationMs: LEGEND_DURATION_MS,
    };
  }

  function hasSeen(look) {
    return seen.has(look);
  }

  function reset() {
    seen.clear();
  }

  return { enter, hasSeen, reset };
}
