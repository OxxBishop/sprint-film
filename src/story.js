import { FINALE_PLATE_DURATION, LUSH_PLATE_DURATION, STORM_PLATE_DURATION } from './plateDurations.js';
// The sprint as a story: the same reading the film makes (its six worlds),
// as plain data + exact film timestamps (?at=N) for Rovo "ask the journey".
// Kept in step with static/film/src/film/timeline.js.

const DAY = 864e5;
const ARRIVAL = 25;
const clamp01 = (v) => Math.min(1, Math.max(0, v));

function buildLink(at, { siteUrl = null, projectKey = null, sprintId = null, appId = null, environmentId = null } = {}) {
  const sec = Math.max(0, Math.round(at));
  const params = new URLSearchParams();
  if (Number.isInteger(sprintId) && sprintId > 0) params.set('sprintId', String(sprintId));
  params.set('at', String(sec));
  const query = `?${params.toString()}`;
  if (siteUrl && projectKey) {
    const base = String(siteUrl).replace(/\/$/, '');
    if (appId && environmentId) {
      return { at: sec, query, link: `${base}/jira/software/projects/${encodeURIComponent(projectKey)}/apps/${encodeURIComponent(appId)}/${encodeURIComponent(environmentId)}${query}` };
    }
    return { at: sec, query, link: `${base}/jira/software/projects/${encodeURIComponent(projectKey)}/apps/sprint-film-project${query}` };
  }
  return { at: sec, query, link: query };
}

function matchJourneyQuestion(question, chapters, issueMoments, highlights) {
  if (!question || typeof question !== 'string') return null;
  const q = question.trim();
  if (!q) return null;

  // 1. Direct Jira issue key mention (e.g. "where is SF-4?" or "show PLAT-12")
  const keyMatch = q.match(/\b([A-Z][A-Z0-9]+-\d+)\b/i);
  if (keyMatch) {
    const needle = keyMatch[1].toUpperCase();
    const hit = issueMoments.find((m) => m.key.toUpperCase() === needle);
    if (hit) {
      return {
        matchedBy: 'issue',
        matchedIssue: hit.key,
        matchedPhase: hit.phase,
        at: hit.at,
        query: hit.query,
        link: hit.link,
        summary: `${hit.key} (${hit.summary || 'issue'}) appears in the ${hit.phase} world at ${hit.at}s (${hit.query}).`,
      };
    }
  }

  const low = q.toLowerCase();
  const findChap = (key) => chapters.find((c) => c.key === key);

  // 1b. Retrospective / Confluence retro notes request
  if (/\b(retro\w*|retrospective|what went well|slowed|action item\w*|takeaway\w*|debrief|review notes|confluence)\b/.test(low)) {
    const primary = ['blocker', 'scopeCreep', 'crunch', 'flow', 'ship']
      .map((k) => findChap(k))
      .find((c) => c && !c.empty) || highlights.plan || highlights.flow;
    return primary
      ? {
          matchedBy: 'retro',
          matchedIssue: null,
          matchedPhase: primary.phase || 'flow',
          at: primary.at,
          query: primary.query,
          link: primary.link,
          summary: `Retrospective notes prepared with clickable ?at=N film links (key highlight: ${primary.phase} at ${primary.at}s, ${primary.query}).`,
        }
      : null;
  }

  let target = null;
  if (/\b(block\w*|storm\w*|flag\w*|stuck|stall\w*|freez\w*|ice|icy)\b/.test(low)) target = findChap('blocker');
  else if (/\b(scope|creep|added|mid[- ]?sprint|desert|cact\w*|looney|surprise\w*)\b/.test(low)) target = findChap('scopeCreep') || findChap('ship');
  else if (/\b(crunch\w*|late|night|final|rush\w*|van gogh|starry|last quarter)\b/.test(low)) target = findChap('crunch') || findChap('ship');
  else if (/\b(flow|streak|run|lush|forest|meadow|fastest|best)\b/.test(low)) target = findChap('flow');
  else if (/\b(plan\w*|kickoff|start\w*|begin\w*|opening|pencil|first)\b/.test(low)) target = findChap('plan') || findChap('flow');
  else if (/\b(ship\w*|dawn|cathedral|end\w*|finale|kneel\w*|aftermath|left behind|open)\b/.test(low)) target = findChap('ship');

  if (target) {
    return {
      matchedBy: 'phase',
      matchedIssue: null,
      matchedPhase: target.phase,
      at: target.at,
      query: target.query,
      link: target.link,
      summary: `${target.phase}: ${target.summary} Jump to ${target.at}s (${target.query}).`,
    };
  }

  // Fallback to the most eventful non-empty moment (blocker -> scope creep -> crunch -> flow -> ship).
  const eventful = ['blocker', 'scopeCreep', 'crunch', 'flow', 'ship']
    .map((k) => findChap(k))
    .find((c) => c && !c.empty) || highlights.plan || highlights.flow;
  return eventful
    ? {
        matchedBy: 'highlight',
        matchedIssue: null,
        matchedPhase: eventful.phase || 'the plan',
        at: eventful.at,
        query: eventful.query,
        link: eventful.link,
        summary: `${eventful.phase || 'Sprint highlight'}: jump to ${eventful.at}s (${eventful.query}).`,
      }
    : null;
}

function formatLinkMd(chap, label) {
  const text = label || `${chap.phase} (${chap.at}s)`;
  return `[${text}](${chap.link})`;
}

/**
 * Must-Have 4: Build fact-only retrospective notes with exact ?at=N film timestamp deep links
 * (ready to paste into Confluence or a Jira retro page without needing any extra Forge scopes).
 */
export function buildRetroNotes({
  sprint,
  days,
  done,
  doneDated,
  open,
  flagged,
  added,
  late,
  runBest,
  storm,
  crunch,
  firstShipped,
  chapters,
  highlights,
}) {
  const chapByKey = Object.fromEntries(chapters.map((c) => [c.key, c]));
  // Looney (scope creep) is cut from the default film: added issues appear on the Finale cathedral (shipped / open).
  const creepChap = chapByKey.scopeCreep || chapByKey.ship;
  const total = sprint.issues.length;
  const completion = total ? Math.round((done.length / total) * 100) : 0;
  const title = `Sprint Retrospective — ${sprint.name || 'Sprint'}`;

  const whatWentWell = [];
  if (done.length > 0) {
    whatWentWell.push({
      text: `Shipped ${done.length} of ${total} issues (${completion}% completion) over ${days} day${days === 1 ? '' : 's'}.`,
      issues: done.slice(0, 6).map((i) => i.key),
      phase: chapByKey.ship.phase,
      at: chapByKey.ship.at,
      query: chapByKey.ship.query,
      link: chapByKey.ship.link,
    });
  }
  if (runBest >= 2) {
    whatWentWell.push({
      text: `Strongest delivery streak in Flow: ${runBest} issues shipped close together.`,
      issues: chapByKey.flow.issues.slice(0, 5),
      phase: chapByKey.flow.phase,
      at: chapByKey.flow.at,
      query: chapByKey.flow.query,
      link: chapByKey.flow.link,
    });
  }
  const startChap = chapByKey.plan || chapByKey.flow;
  const crunchChap = chapByKey.crunch || chapByKey.ship;
  if (firstShipped) {
    whatWentWell.push({
      text: `First delivery landed on day ${firstShipped.day} (${firstShipped.key}${firstShipped.summary ? `: ${firstShipped.summary}` : ''}).`,
      issues: [firstShipped.key],
      phase: startChap.phase,
      at: startChap.at,
      query: startChap.query,
      link: startChap.link,
    });
  }
  if (!storm && total > 0) {
    whatWentWell.push({
      text: 'Steady passage through the blocker world with no prolonged stalls or flagged holds.',
      issues: [],
      phase: chapByKey.blocker.phase,
      at: chapByKey.blocker.at,
      query: chapByKey.blocker.query,
      link: chapByKey.blocker.link,
    });
  }
  if (added.length === 0 && total > 0) {
    whatWentWell.push({
      text: 'Sprint scope stayed clean: zero issues added after kickoff.',
      issues: [],
      phase: creepChap.phase,
      at: creepChap.at,
      query: creepChap.query,
      link: creepChap.link,
    });
  }
  if (whatWentWell.length === 0) {
    whatWentWell.push({
      text: total === 0
        ? 'No issues were recorded in this sprint yet.'
        : `Sprint started with ${total} tracked issue${total === 1 ? '' : 's'} ready for review.`,
      issues: sprint.issues.slice(0, 5).map((i) => i.key),
      phase: startChap.phase,
      at: startChap.at,
      query: startChap.query,
      link: startChap.link,
    });
  }

  const whatSlowedUsDown = [];
  if (storm?.kind === 'blockers') {
    whatSlowedUsDown.push({
      text: `Blocked work held the sprint from day ${storm.fromDay} to day ${storm.toDay} (${storm.issues.join(', ')}).`,
      issues: storm.issues.slice(0, 8),
      phase: chapByKey.blocker.phase,
      at: chapByKey.blocker.at,
      query: chapByKey.blocker.query,
      link: chapByKey.blocker.link,
    });
  } else if (storm?.kind === 'dead stretch') {
    whatSlowedUsDown.push({
      text: `Longest delivery gap: nothing shipped from day ${storm.fromDay} to day ${storm.toDay}.`,
      issues: open.slice(0, 5).map((i) => i.key),
      phase: chapByKey.blocker.phase,
      at: chapByKey.blocker.at,
      query: chapByKey.blocker.query,
      link: chapByKey.blocker.link,
    });
  }
  if (added.length > 0) {
    const addedKeys = added.slice(0, 6).map((i) => i.key);
    whatSlowedUsDown.push({
      text: `Mid-sprint scope creep: ${added.length} issue${added.length === 1 ? '' : 's'} added after kickoff (${addedKeys.join(', ')}).`,
      issues: addedKeys,
      phase: creepChap.phase,
      at: creepChap.at,
      query: creepChap.query,
      link: creepChap.link,
    });
  }
  if (crunch) {
    const lateKeys = late.slice(0, 6).map((i) => i.key);
    whatSlowedUsDown.push({
      text: `Late-sprint crunch: ${late.length} of ${doneDated.length} dated deliveries closed in the final quarter (${lateKeys.join(', ')}).`,
      issues: lateKeys,
      phase: crunchChap.phase,
      at: crunchChap.at,
      query: crunchChap.query,
      link: crunchChap.link,
    });
  }
  if (open.length > 0) {
    const openKeys = open.slice(0, 6).map((i) => i.key);
    whatSlowedUsDown.push({
      text: `${open.length} issue${open.length === 1 ? '' : 's'} remained open at sprint end (${openKeys.join(', ')}).`,
      issues: openKeys,
      phase: chapByKey.ship.phase,
      at: chapByKey.ship.at,
      query: chapByKey.ship.query,
      link: chapByKey.ship.link,
    });
  }
  if (whatSlowedUsDown.length === 0) {
    whatSlowedUsDown.push({
      text: total === 0
        ? 'No sprint activity recorded to diagnose friction.'
        : 'No major blockers, mid-sprint additions, or late-quarter crunch recorded.',
      issues: [],
      phase: chapByKey.blocker.phase,
      at: chapByKey.blocker.at,
      query: chapByKey.blocker.query,
      link: chapByKey.blocker.link,
    });
  }

  const actionItems = [];
  if (storm?.kind === 'blockers') {
    actionItems.push({
      text: `Set a same-day swarm/escalation trigger when an issue is flagged (review ${storm.issues.slice(0, 3).join(', ')}).`,
      at: chapByKey.blocker.at,
      query: chapByKey.blocker.query,
      link: chapByKey.blocker.link,
    });
  } else if (storm?.kind === 'dead stretch') {
    actionItems.push({
      text: `Slice stories smaller so work lands before a ${Math.round((storm.toDay - storm.fromDay) * 10) / 10}-day gap builds up.`,
      at: chapByKey.blocker.at,
      query: chapByKey.blocker.query,
      link: chapByKey.blocker.link,
    });
  }
  if (added.length > 0) {
    actionItems.push({
      text: `Require a trade-out before adding mid-sprint work (${added.length} added after day 1).`,
      at: creepChap.at,
      query: creepChap.query,
      link: creepChap.link,
    });
  }
  if (crunch) {
    actionItems.push({
      text: `Add a mid-sprint review checkpoint before the final 25% so reviews do not pile up at the end (${late.length} late closures).`,
      at: crunchChap.at,
      query: crunchChap.query,
      link: crunchChap.link,
    });
  }
  if (open.length > 0) {
    actionItems.push({
      text: `Triage and right-size the ${open.length} carried-over item${open.length === 1 ? '' : 's'} (${open.slice(0, 4).map((i) => i.key).join(', ')}) before next kickoff.`,
      at: chapByKey.ship.at,
      query: chapByKey.ship.query,
      link: chapByKey.ship.link,
    });
  }
  if (actionItems.length === 0) {
    actionItems.push({
      text: 'Preserve the current slice size and kickoff discipline in the next sprint.',
      at: highlights.flow.at,
      query: highlights.flow.query,
      link: highlights.flow.link,
    });
  }

  const chapterLinks = chapters.map((c) => ({
    key: c.key,
    phase: c.phase,
    world: c.world,
    at: c.at,
    query: c.query,
    link: c.link,
  }));

  const mdLines = [
    `## ${title}`,
    '',
    `**Metrics:** ${done.length}/${total} shipped (${completion}%) · ${open.length} open · ${flagged.length} blocked · ${added.length} added mid-sprint · ${late.length} in final quarter`,
    ...(sprint.goal ? [`**Sprint Goal:** ${sprint.goal}`] : []),
    '',
    '### What Went Well',
    ...whatWentWell.map((item) => `- ${item.text} — ${formatLinkMd(item, `Watch at ${item.at}s`)}`),
    '',
    '### What Slowed Us Down',
    ...whatSlowedUsDown.map((item) => `- ${item.text} — ${formatLinkMd(item, `Watch at ${item.at}s`)}`),
    '',
    '### Action Items',
    ...actionItems.map((item) => `- [ ] ${item.text} — ${formatLinkMd(item, `Revisit ${item.at}s`)}`),
    '',
    '### Watch the Journey (Timestamp Links)',
    ...chapterLinks.map((c) => `- **${c.phase}** (${c.world}): ${formatLinkMd(c, `Jump to ${c.at}s`)}`),
  ];

  return {
    title,
    metrics: {
      shipped: done.length,
      leftBehind: open.length,
      total,
      completion,
      days,
      bestRun: runBest,
      blockedCount: flagged.length,
      addedMidSprint: added.length,
      lateShipped: late.length,
    },
    whatWentWell,
    whatSlowedUsDown,
    actionItems,
    chapterLinks,
    markdown: mdLines.join('\n'),
  };
}

export function sprintStory(sprint, opts = {}) {
  const start = Date.parse(sprint.start), end = Date.parse(sprint.end), span = Math.max(1, end - start);
  const frac = (iso) => clamp01((Date.parse(iso) - start) / span);
  const done = sprint.issues.filter((i) => i.status === 'done');
  const doneDated = done
    .filter((i) => i.resolved && Number.isFinite(Date.parse(i.resolved)))
    .sort((a, b) => Date.parse(a.resolved) - Date.parse(b.resolved));
  const open = sprint.issues.filter((i) => i.status !== 'done');
  const day = (f) => Math.round((f * span) / DAY * 10) / 10;

  // Storm: real blockers (flagged issues) if the team used flags, else the longest stretch with nothing shipped.
  const flagged = sprint.issues.filter((i) => i.blocked?.length);
  const blockedFrac = flagged.length
    ? Math.min(1, flagged.reduce((s2, i) => s2 + i.blocked.reduce((a2, [a, b]) => a2 + Math.max(0, Date.parse(b) - Date.parse(a)), 0), 0) / span)
    : 0;
  let storm = null;
  let deadest = 0;
  {
    const marks = [0, ...doneDated.map((d) => frac(d.resolved)), 1];
    let gap = [0, 0];
    for (let k = 1; k < marks.length; k++) {
      if (marks[k] - marks[k - 1] > gap[1] - gap[0]) gap = [marks[k - 1], marks[k]];
    }
    deadest = gap[1] - gap[0];
    if (flagged.length) {
      const spans = flagged.flatMap((i) => i.blocked.map(([a, b]) => [frac(a), frac(b), i.key]));
      const [a, b] = [Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))];
      storm = { kind: 'blockers', fromDay: day(a), toDay: day(b), issues: [...new Set(spans.map((s) => s[2]))] };
    } else if (deadest > 0.22) {
      storm = { kind: 'dead stretch', fromDay: day(gap[0]), toDay: day(gap[1]), issues: [] };
    }
  }

  const late = doneDated.filter((d) => frac(d.resolved) >= 0.75);
  const added = sprint.issues.filter((i) => i.created && Date.parse(i.created) > start + DAY);
  const planned = sprint.issues.filter((i) => !i.created || Date.parse(i.created) <= start + DAY);
  const flowIssues = doneDated.filter((d) => frac(d.resolved) < 0.75);
  let runBest = 0;
  for (const d of doneDated) { const f = frac(d.resolved); runBest = Math.max(runBest, doneDated.filter((e) => frac(e.resolved) >= f && frac(e.resolved) <= f + 0.15).length); }
  const crunch = doneDated.length >= 3 && late.length / doneDated.length >= 0.35;

  // Exact world timing matching static/film/src/film/timeline.js so ?at=N deep links land on the exact world.
  // Default: 3 worlds (Lush -> Storm -> Finale; Looney cut, #7785514984). Legacy 6 worlds behind opts.legacyWorlds.
  const legacyWorlds = Boolean(opts?.legacyWorlds);
  // The shipped film is plated (Lush, Storm, Finale are videos of fixed length); plateMode: false mirrors ?plate=off.
  const plateMode = opts?.plateMode !== false;
  const PLATED = { flow: LUSH_PLATE_DURATION, blocker: STORM_PLATE_DURATION };
  const walkDefs = [
    {
      key: 'plan',
      legacyOnly: true,
      phase: 'the plan',
      world: 'pencil & watercolour',
      empty: sprint.issues.length === 0,
      weight: 1 + (doneDated.length ? frac(doneDated[0].resolved) * 2 : 1),
      summary: `The plan, in pencil and watercolour: the stone tortoise sets out${doneDated[0] ? `; the first item shipped on day ${day(frac(doneDated[0].resolved))}` : (done.length ? '' : '; nothing shipped yet')}.`,
      issues: planned.slice(0, 8).map((i) => i.key),
    },
    {
      key: 'flow',
      legacyOnly: false,
      phase: 'flow',
      world: 'lush forest',
      empty: doneDated.length === 0,
      weight: 1 + (doneDated.length ? (runBest / doneDated.length) * 2 : 0),
      summary: `Flow, a lush green world: the best run was ${runBest} shipped close together.`,
      issues: flowIssues.slice(0, 8).map((i) => i.key),
    },
    {
      key: 'blocker',
      legacyOnly: false,
      phase: 'blocker',
      world: 'icy ink storm',
      empty: flagged.length === 0 && (doneDated.length === 0 || deadest <= 0.22),
      weight: 1 + Math.max(blockedFrac, deadest) * 3,
      summary: storm ? (storm.kind === 'blockers' ? `The blocker, an icy blue and violet storm: flagged work on ${storm.issues.join(', ')} from day ${storm.fromDay} to ${storm.toDay}.` : `The blocker, an icy blue and violet storm: nothing shipped from day ${storm.fromDay} to ${storm.toDay}.`) : 'The blocker world passes quickly: nothing held the team up for long.',
      issues: (flagged.length ? flagged : open).slice(0, 8).map((i) => i.key),
    },
    {
      key: 'scopeCreep',
      legacyOnly: true,
      phase: 'scope creep',
      world: 'graphic desert canyon',
      empty: added.length === 0,
      weight: 1 + Math.min(1, added.length / Math.max(1, sprint.issues.length)) * 3,
      summary: `Scope creep, in graphic desert canyon style: ${added.length} issue${added.length === 1 ? '' : 's'} added after the sprint began.`,
      issues: added.slice(0, 8).map((i) => i.key),
    },
    {
      key: 'crunch',
      legacyOnly: true,
      phase: 'crunch',
      world: 'van gogh night',
      empty: late.length === 0,
      weight: 1 + (doneDated.length ? (late.length / doneDated.length) * 2 : 0),
      summary: `Crunch, a Van Gogh night: ${late.length} item${late.length === 1 ? '' : 's'} shipped in the final quarter.`,
      issues: late.slice(0, 8).map((i) => i.key),
    },
  ].filter((w) => legacyWorlds || !w.legacyOnly);

  const mean = walkDefs.reduce((a2, b2) => a2 + b2.weight, 0) / walkDefs.length;
  // Mirrors buildTimeline(): plated worlds last exactly their plate, others ~30 s (22-38), empty ones 11 s.
  const durs = walkDefs.map((w) => (plateMode && PLATED[w.key] ? PLATED[w.key] : w.empty ? 11 : Math.min(38, Math.max(22, (30 * w.weight) / mean))));
  let acc = 0;
  const starts = durs.map((d) => { const s0 = acc; acc += d; return s0; });
  const arriveAt = acc;
  const totalDuration = arriveAt + (plateMode ? FINALE_PLATE_DURATION : ARRIVAL);
  // Plated, the Finale opens exactly as Storm's plate ends (hard cut); live, a second before for the 25 s arrival.
  const finaleAt = plateMode ? arriveAt : Math.max(0, arriveAt - 1);

  const linkOpts = {
    siteUrl: opts?.siteUrl || null,
    projectKey: opts?.projectKey || null,
    sprintId: Number.isInteger(sprint?.id) ? sprint.id : null,
    appId: opts?.appId || null,
    environmentId: opts?.environmentId || null,
  };

  const shipSummary = `Finale, an anime dawn: the tortoise stops to drink before the drowned cathedral at dawn; ${done.length} shipped, ${open.length} left behind.`;
  const film = [...walkDefs.map((w) => w.summary), shipSummary];

  const chapterDefs = [
    ...walkDefs.map((w, idx) => ({
      key: w.key,
      phase: w.phase,
      world: w.world,
      startAt: starts[idx],
      endAt: idx + 1 < starts.length ? starts[idx + 1] : arriveAt,
      jumpAt: idx === 0 ? 0 : starts[idx] + 2,
      empty: w.empty,
      summary: w.summary,
      issues: w.issues,
    })),
    {
      key: 'ship',
      phase: 'ship',
      world: 'anime dawn cathedral',
      startAt: finaleAt,
      endAt: totalDuration,
      jumpAt: finaleAt,
      empty: doneDated.length === 0,
      summary: shipSummary,
      issues: [...done.slice(0, 5), ...open.slice(0, 5)].map((i) => i.key),
    },
  ];

  const chapters = chapterDefs.map((c) => {
    const dl = buildLink(c.jumpAt, linkOpts);
    return {
      key: c.key,
      phase: c.phase,
      world: c.world,
      startAt: Math.round(c.startAt),
      endAt: Math.round(c.endAt),
      at: dl.at,
      query: dl.query,
      link: dl.link,
      empty: c.empty,
      summary: c.summary,
      issues: c.issues,
    };
  });

  const highlights = Object.fromEntries(chapters.map((c) => [c.key, { phase: c.phase, at: c.at, query: c.query, link: c.link }]));
  const finaleLink = buildLink(arriveAt + 3, linkOpts);
  highlights.finale = { phase: 'cathedral arrival', at: finaleLink.at, query: finaleLink.query, link: finaleLink.link };

  // Map individual issues to the film chapter & timestamp where they belong.
  const chapByKey = Object.fromEntries(chapters.map((c) => [c.key, c]));
  // Looney (scope creep) is cut from the default film: added issues appear on the Finale cathedral (shipped / open).
  const creepChap = chapByKey.scopeCreep || chapByKey.ship;
  const issueMoments = sprint.issues.slice(0, 40).map((issue) => {
    let chap = chapByKey.plan || chapByKey.flow;
    if (issue.blocked?.length) chap = chapByKey.blocker;
    else if (issue.created && Date.parse(issue.created) > start + DAY) chap = creepChap;
    else if (issue.status === 'done' && issue.resolved && frac(issue.resolved) >= 0.75 && chapByKey.crunch) chap = chapByKey.crunch;
    else if (issue.status === 'done') chap = chapByKey.flow;
    else chap = chapByKey.ship;
    return {
      key: issue.key,
      summary: issue.summary || '',
      status: issue.status,
      phase: chap.phase,
      at: chap.at,
      query: chap.query,
      link: chap.link,
    };
  });

  const answer = matchJourneyQuestion(opts?.question, chapters, issueMoments, highlights);
  const days = Math.round(span / DAY);
  const firstShipped = doneDated[0] ? { key: doneDated[0].key, summary: doneDated[0].summary, day: day(frac(doneDated[0].resolved)) } : null;
  const retro = buildRetroNotes({
    sprint,
    days,
    done,
    doneDated,
    open,
    flagged,
    added,
    late,
    runBest,
    storm,
    crunch,
    firstShipped,
    chapters,
    highlights,
  });

  return {
    sprint: { name: sprint.name, state: sprint.state, goal: sprint.goal, start: sprint.start, end: sprint.end, days },
    shipped: done.length,
    leftBehind: open.length,
    completion: sprint.issues.length ? Math.round((done.length / sprint.issues.length) * 100) : 0,
    storm,
    crunch: crunch ? { shippedInLastQuarter: late.length } : null,
    scopeCreep: { addedMidSprint: added.length },
    bestRun: runBest,
    firstShipped,
    lastShipped: doneDated.length ? { key: doneDated.at(-1).key, summary: doneDated.at(-1).summary, day: day(frac(doneDated.at(-1).resolved)) } : null,
    stillOpen: open.slice(0, 10).map((i) => ({ key: i.key, summary: i.summary, blocked: !!i.blocked?.length })),
    // The six worlds the film always walks through, in order (kept in step with timeline.js).
    film,
    // Must-Have 3: Ask the journey — chapter timestamps, per-issue film moments, and ?at=N deep links.
    journey: {
      duration: Math.round(totalDuration),
      arriveAt: Math.round(arriveAt),
      chapters,
      highlights,
      issueMoments,
      answer,
    },
    // Must-Have 4: Retrospective notes + Confluence-ready Markdown with ?at=N film timestamp deep links.
    retro,
  };
}
