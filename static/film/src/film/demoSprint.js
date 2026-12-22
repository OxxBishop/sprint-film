// Fixture for local runs and screenshot checks outside Jira. Built so that every beat fires:
// early shipping, a flow run, a flagged blocker (storm), scope creep (issues added mid-sprint), a crunch.
const day = 86400000, start = Date.UTC(2026, 10, 2, 9);
const at = (d) => new Date(start + d * day).toISOString();
// Fictional assignees for the built-in sample sprints ONLY (owner approved #7877683128).
// Real Jira sprints never fill in missing assignees; unassigned issues stay null / "Unassigned".
const FICTIONAL_ASSIGNEES = ['Kira Vance', 'Milo Chen', 'Sora Patel', 'Toby Okafor', 'Nadia Brooks'];
const mk = (n, o) => ({ key: `DEMO-${n}`, summary: o.summary, type: o.type || 'Task', assignee: o.assignee || null, status: o.done == null ? 'indeterminate' : 'done',
  created: at(o.created ?? 0), resolved: o.done == null ? null : at(o.done), blocked: o.blocked || [] });
let n = 100;
const issues = [
  ...[0.8, 1.4].map((d, i) => mk(n++, { summary: `Kickoff task ${i + 1}`, done: d, assignee: ['Kira Vance', 'Milo Chen'][i] })),
  ...[4.0, 4.3, 4.6, 4.9, 5.2, 5.5].map((d, i) => mk(n++, { summary: `Flow task ${i + 1}`, done: d, assignee: ['Kira Vance', 'Sora Patel', 'Toby Okafor', 'Kira Vance', 'Milo Chen', 'Sora Patel'][i] })),
  mk(n++, { summary: 'Payment provider outage', type: 'Bug', done: 9.2, blocked: [[at(6.0), at(9.0)]], assignee: 'Nadia Brooks' }),
  ...[9.6, 9.8, 10.1, 10.3].map((d, i) => mk(n++, { summary: `Late-added request ${i + 1}`, type: 'Story', created: d, done: i < 2 ? d + 2.5 : null, assignee: ['Milo Chen', 'Sora Patel', 'Kira Vance', 'Toby Okafor'][i] })),
  ...[11.6, 12.2, 12.7, 13.1, 13.5, 13.8].map((d, i) => mk(n++, { summary: `Crunch task ${i + 1}`, done: d, assignee: ['Nadia Brooks', 'Kira Vance', 'Milo Chen', 'Sora Patel', 'Toby Okafor', 'Kira Vance'][i] })),
  mk(n++, { summary: 'Unfinished refactor', type: 'Story', assignee: 'Sora Patel' }),
];
export const demoSprint = { source: 'demo', id: 'demo', name: 'DEMO Sprint 14', state: 'closed', goal: 'Ship the new checkout', start: at(0), end: at(14), issues };

// Contrasting demo sprints for hackathon showcase (?sprint=clean|rough, #7230782283):
// 1. Clean sprint: 13 of 15 shipped, 0 blockers, minimal scope creep (1 added item).
const cleanIssues = [
  ...[0.7, 1.3, 2.1, 2.8, 3.5, 4.2, 5.0, 5.8, 6.6, 7.5, 8.4].map((d, i) => mk(200 + i, { summary: `Steady flow item ${i + 1}`, done: d, assignee: FICTIONAL_ASSIGNEES[i % FICTIONAL_ASSIGNEES.length] })),
  mk(211, { summary: 'Small polish request', type: 'Story', created: 4.5, done: 7.2, assignee: FICTIONAL_ASSIGNEES[1] }),
  mk(212, { summary: 'Final release checklist', done: 11.4, assignee: FICTIONAL_ASSIGNEES[2] }),
  mk(213, { summary: 'Post-launch telemetry docs', type: 'Task', assignee: FICTIONAL_ASSIGNEES[3] }),
  mk(214, { summary: 'Follow-up cleanup', type: 'Task', assignee: FICTIONAL_ASSIGNEES[4] }),
];
export const demoSprintClean = {
  source: 'demo',
  id: 'demo-clean',
  name: 'CLEAN Sprint 21',
  state: 'closed',
  goal: 'Zero-blocker steady release',
  start: at(0),
  end: at(14),
  issues: cleanIssues,
};

// 2. Rough sprint: 5 of 18 shipped, 4 multi-day blockers, 7 mid-sprint scope additions.
const roughIssues = [
  mk(300, { summary: 'Initial scaffold', done: 1.8, assignee: FICTIONAL_ASSIGNEES[0] }),
  mk(301, { summary: 'Auth token refresh', done: 4.1, assignee: FICTIONAL_ASSIGNEES[1] }),
  mk(302, { summary: 'DB migration deadlock', type: 'Bug', done: 9.8, blocked: [[at(2.0), at(6.5)]], assignee: FICTIONAL_ASSIGNEES[4] }),
  mk(303, { summary: 'Payment webhook outage', type: 'Bug', blocked: [[at(3.0), at(8.0)], [at(9.0), at(12.5)]], assignee: FICTIONAL_ASSIGNEES[2] }),
  mk(304, { summary: 'Third-party rate limit', type: 'Bug', blocked: [[at(5.0), at(10.5)]], assignee: FICTIONAL_ASSIGNEES[3] }),
  mk(305, { summary: 'CI runner quota stall', type: 'Bug', blocked: [[at(7.0), at(11.0)]], assignee: FICTIONAL_ASSIGNEES[0] }),
  ...[3.2, 4.4, 5.6, 6.8, 8.1, 9.5, 10.7].map((d, i) => mk(306 + i, {
    summary: `Unplanned stakeholder ask ${i + 1}`,
    type: 'Story',
    created: d,
    done: i === 0 ? 11.9 : null,
    assignee: FICTIONAL_ASSIGNEES[(i + 1) % FICTIONAL_ASSIGNEES.length],
  })),
  mk(313, { summary: 'Checkout retry logic', done: 12.6, assignee: FICTIONAL_ASSIGNEES[3] }),
  ...[314, 315, 316, 317].map((id, i) => mk(id, { summary: `Carried-over feature ${i + 1}`, type: 'Story', assignee: FICTIONAL_ASSIGNEES[i % FICTIONAL_ASSIGNEES.length] })),
];
export const demoSprintRough = {
  source: 'demo',
  id: 'demo-rough',
  name: 'ROUGH Sprint 19',
  state: 'closed',
  goal: 'Survive checkout cutover under fire',
  start: at(0),
  end: at(14),
  issues: roughIssues,
};

export function getDemoSprint(preset = '') {
  const key = String(preset || '').toLowerCase();
  if (key === 'clean') return demoSprintClean;
  if (key === 'rough') return demoSprintRough;
  return demoSprint;
}
