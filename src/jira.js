import api, { route } from '@forge/api';

// Jira data layer: everything the film knows about a sprint comes through here.
// `as` is 'user' (the viewer's own permissions) or 'app'.

const client = (as, requestJira) => (requestJira ? { requestJira } : (as === 'user' ? api.asUser() : api.asApp()));

async function getJson(as, path, requestJira) {
  const r = await client(as, requestJira).requestJira(path, { headers: { Accept: 'application/json' } });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    const err = new Error(`Jira ${r.status}: ${body.slice(0, 160)}`);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

// Follow Jira's paging (startAt/maxResults with isLast or total) up to a hard cap.
async function paged(as, makePath, pick, cap = 1000, requestJira) {
  const out = [];
  for (let startAt = 0; out.length < cap; ) {
    const body = await getJson(as, makePath(startAt), requestJira);
    const items = pick(body) || [];
    out.push(...items);
    const done = body.isLast === true || items.length === 0 || (body.total !== undefined && out.length >= body.total);
    if (done) break;
    startAt += items.length;
  }
  return out;
}

const isFatalJiraError = (err) => err?.status === 401 || err?.status === 403 || err?.status === 429;

async function boardHasSprints(as, boardId, requestJira) {
  try {
    const body = await getJson(as, route`/rest/agile/1.0/board/${boardId}/sprint?state=active,closed&maxResults=1`, requestJira);
    return Array.isArray(body?.values) && body.values.some((s) => Boolean(s?.startDate));
  } catch (e) {
    if (isFatalJiraError(e)) throw e;
    if (e?.status === 400 || e?.status === 404) return false;
    throw e;
  }
}

export async function listBoards(as, projectKey, { requestJira } = {}) {
  const fetchByType = (type) => paged(as,
    (s) => (projectKey
      ? route`/rest/agile/1.0/board?type=${type}&projectKeyOrId=${projectKey}&startAt=${s}&maxResults=50`
      : route`/rest/agile/1.0/board?type=${type}&startAt=${s}&maxResults=50`),
    (b) => b.values, 200, requestJira);

  // Company-managed Scrum reports type=scrum; team-managed projects always report type=simple
  // (JSWCLOUD-20591 / JRACLOUD-85696), so query both and drop sprintless Kanban simple boards.
  const scrumBoards = await fetchByType('scrum');
  const simpleBoards = await fetchByType('simple');

  const seen = new Set();
  const kept = [];
  for (const b of scrumBoards) {
    if (b?.id == null || seen.has(b.id)) continue;
    seen.add(b.id);
    kept.push(b);
  }
  const simpleCandidates = [];
  for (const b of simpleBoards) {
    if (b?.id == null || seen.has(b.id)) continue;
    seen.add(b.id);
    simpleCandidates.push(b);
  }
  for (const b of simpleCandidates.slice(0, 25)) {
    if (await boardHasSprints(as, b.id, requestJira)) {
      kept.push(b);
    }
  }
  return kept.map((b) => ({ id: b.id, name: b.name, project: b.location?.projectKey || null }));
}

const normSprint = (s) => ({
  id: s.id,
  name: s.name,
  state: s.state,
  goal: s.goal || '',
  start: s.startDate,
  end: s.completeDate || s.endDate || null,
});

export async function listSprints(as, boardId, { requestJira } = {}) {
  // Always fetch active sprints first (never buried behind hundreds of closed sprints on large boards like PLAT).
  const active = await paged(as,
    (s) => route`/rest/agile/1.0/board/${boardId}/sprint?state=active&startAt=${s}&maxResults=50`,
    (b) => b.values, 200, requestJira).catch((e) => {
      if (isFatalJiraError(e) || e?.status === 400 || e?.status === 404) throw e;
      return [];
    });

  // Fetch the newest ~100 closed sprints. Jira Agile returns oldest-first, so when `total` is known
  // jump straight to the tail; otherwise scan up to 5000 while keeping only the newest 100.
  const KEEP_CLOSED = 100;
  let closed = [];
  const first = await getJson(as, route`/rest/agile/1.0/board/${boardId}/sprint?state=closed&startAt=0&maxResults=50`, requestJira);
  const firstVals = Array.isArray(first?.values) ? first.values : [];
  if (first.isLast === true || firstVals.length === 0) {
    closed = firstVals;
  } else if (Number.isInteger(first.total) && first.total > 150) {
    const startTail = Math.max(0, first.total - 150);
    closed = await paged(as,
      (s) => route`/rest/agile/1.0/board/${boardId}/sprint?state=closed&startAt=${startTail + s}&maxResults=50`,
      (b) => b.values, 250, requestJira);
  } else {
    closed = [...firstVals];
    for (let startAt = firstVals.length; startAt < 5000; ) {
      const body = await getJson(as, route`/rest/agile/1.0/board/${boardId}/sprint?state=closed&startAt=${startAt}&maxResults=50`, requestJira);
      const items = Array.isArray(body?.values) ? body.values : [];
      closed.push(...items);
      if (body.isLast === true || items.length === 0 || (body.total !== undefined && startAt + items.length >= body.total)) break;
      startAt += items.length;
    }
  }

  const seen = new Set();
  const merged = [];
  for (const s of [...active, ...closed]) {
    if (!s || !s.startDate || seen.has(s.id)) continue;
    seen.add(s.id);
    merged.push(normSprint(s));
  }
  const byStartDesc = (a, b) => Date.parse(b.start) - Date.parse(a.start);
  const activeSorted = merged.filter((s) => s.state === 'active').sort(byStartDesc);
  const closedSorted = merged.filter((s) => s.state !== 'active').sort(byStartDesc).slice(0, KEEP_CLOSED);
  return [...activeSorted, ...closedSorted];
}

// The "Flagged" impediment field is a custom field whose id differs per site.
const flaggedFieldCache = new Map();

export function clearFlaggedFieldCache() {
  flaggedFieldCache.clear();
}

async function flaggedField(as, requestJira, siteKey) {
  const cacheKey = siteKey || (!requestJira ? 'default' : null);
  if (cacheKey && flaggedFieldCache.has(cacheKey)) return flaggedFieldCache.get(cacheKey);
  try {
    const fields = await getJson(as, route`/rest/api/3/field`, requestJira);
    const f = fields.find((x) => x.name === 'Flagged' && x.custom);
    const id = f ? f.id : null;
    if (cacheKey) flaggedFieldCache.set(cacheKey, id);
    return id;
  } catch {
    return null;
  }
}

const DONE = 'done';

// One sprint, normalised into what the film needs: issues with resolution times, plus blocker
// intervals read from each issue's history (Flagged on/off) where the site uses flags.
function originOf(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    const o = new URL(url).origin;
    if (/^https:\/\/api\.atlassian\.com$/i.test(o)) return null; // Forge gateway URL, not browser site URL
    return o;
  } catch { return null; }
}

const siteUrlCache = new Map();
async function getSiteUrl(as, requestJira, siteKey) {
  const cacheKey = siteKey || (!requestJira ? 'default' : null);
  if (cacheKey && siteUrlCache.has(cacheKey)) return siteUrlCache.get(cacheKey);
  try {
    const info = await getJson(as, route`/rest/api/3/serverInfo`, requestJira);
    const base = originOf(info?.baseUrl);
    if (base && cacheKey) siteUrlCache.set(cacheKey, base);
    return base;
  } catch {
    return null;
  }
}

export async function getSprint(as, sprintId, { requestJira, siteKey } = {}) {
  const sprint = await getJson(as, route`/rest/agile/1.0/sprint/${sprintId}`, requestJira);
  const flagId = await flaggedField(as, requestJira, siteKey);
  const fields = ['summary', 'status', 'resolutiondate', 'created', 'issuetype', 'priority', 'assignee', flagId].filter(Boolean).join(',');
  const raw = await paged(as,
    (s) => route`/rest/agile/1.0/sprint/${sprintId}/issue?fields=${fields}&expand=changelog&startAt=${s}&maxResults=100`,
    (b) => b.issues, 1000, requestJira);

  const start = sprint.startDate, end = sprint.completeDate || sprint.endDate || new Date().toISOString();
  const siteUrl = originOf(sprint?.self) || originOf(raw[0]?.self) || await getSiteUrl(as, requestJira, siteKey);
  const originBoardId = Number.isInteger(+sprint?.originBoardId) && +sprint.originBoardId > 0 ? +sprint.originBoardId : null;
  const issues = raw.map((i) => normaliseIssue(i, flagId, start, end));
  return {
    source: 'sprint', id: sprint.id, name: sprint.name, state: sprint.state, goal: sprint.goal || '',
    start, end, truncated: raw.length >= 1000, ...(siteUrl ? { siteUrl } : {}), ...(originBoardId ? { originBoardId } : {}), issues,
  };
}

function normaliseIssue(i, flagId, sprintStart, sprintEnd) {
  const f = i.fields || {};
  const histories = i.changelog?.histories || [];
  // Blocker intervals: Flagged set -> cleared. An open flag runs to the end of the sprint.
  const blocked = [];
  let open = null;
  for (const h of [...histories].sort((a, b) => Date.parse(a.created) - Date.parse(b.created))) {
    for (const item of h.items || []) {
      if (item.field !== 'Flagged') continue;
      if (item.toString && !open) open = h.created;
      else if (!item.toString && open) { blocked.push([open, h.created]); open = null; }
    }
  }
  if (open) blocked.push([open, sprintEnd]);
  const sMs = Date.parse(sprintStart), eMs = Date.parse(sprintEnd);
  const inWindow = blocked
    .filter(([a, b]) => {
      const aMs = Date.parse(a), bMs = Date.parse(b);
      if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return true;
      if (Number.isFinite(eMs) && aMs >= eMs) return false;
      if (Number.isFinite(sMs) && bMs <= sMs) return false;
      return true;
    })
    .map(([a, b]) => {
      const aMs = Date.parse(a), bMs = Date.parse(b);
      return [
        Number.isFinite(sMs) && Number.isFinite(aMs) && aMs < sMs ? sprintStart : a,
        Number.isFinite(eMs) && Number.isFinite(bMs) && bMs > eMs ? sprintEnd : b,
      ];
    });
  if (!blocked.length && flagId && Array.isArray(f[flagId]) && f[flagId].length) inWindow.push([sprintStart, sprintEnd]);

  // When it was finished: the last move into a Done-category status, else the resolution date.
  const status = f.status?.statusCategory?.key;
  return {
    key: i.key,
    summary: f.summary || '',
    type: f.issuetype?.name || '',
    priority: f.priority?.name || '',
    assignee: f.assignee?.displayName || null,
    status,
    statusName: f.status?.name || null,
    created: f.created,
    resolved: status === DONE ? (f.resolutiondate || lastDone(histories) || null) : null,
    blocked: inWindow,
  };
}

function lastDone(histories) {
  let t = null;
  for (const h of [...histories].sort((a, b) => Date.parse(a.created) - Date.parse(b.created))) {
    for (const item of h.items || []) {
      if (item.field === 'status' && /done|closed|resolved/i.test(item.toString || '')) t = h.created;
    }
  }
  return t;
}

// Fallback when a site has no scrum sprints: the last 14 days of activity as a pseudo-sprint.
export async function recentActivity(as, { requestJira } = {}) {
  const jql = 'updated >= -14d order by updated DESC';
  const body = await getJson(as, route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=summary,status,resolutiondate,created,issuetype,priority,assignee`, requestJira);
  const now = Date.now(), start = new Date(now - 14 * 864e5).toISOString(), end = new Date(now).toISOString();
  const siteUrl = originOf(body?.issues?.[0]?.self) || await getSiteUrl(as, requestJira);
  return { source: 'recent', id: null, name: 'Last 14 days', state: 'closed', goal: '', start, end, ...(siteUrl ? { siteUrl } : {}), issues: (body.issues || []).map((i) => normaliseIssue(i, null, start, end)) };
}

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

/** Post a plain-text comment (as ADF) to a single Jira issue. Always runs with viewer permissions. */
export async function addIssueComment(as, issueKey, text, { requestJira } = {}) {
  const key = String(issueKey || '').trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) throw badRequest('A valid Jira issue key is required.');
  const clean = String(text || '').trim().slice(0, 2000);
  if (!clean) throw badRequest('Comment text cannot be empty.');
  const payload = {
    body: {
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: clean }] }],
    },
  };
  const r = await client(as, requestJira).requestJira(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    const err = new Error(`Jira ${r.status}: ${body.slice(0, 160)}`);
    err.status = r.status;
    throw err;
  }
  const data = r.status === 204 ? null : await r.json().catch(() => null);
  return { id: data?.id || null, issueKey: key, created: data?.created || null };
}

/** Toggle the site's custom Flagged field on a single Jira issue. Always runs with viewer permissions. */
export async function setIssueFlagged(as, issueKey, flagged, { requestJira, siteKey } = {}) {
  const key = String(issueKey || '').trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) throw badRequest('A valid Jira issue key is required.');
  if (typeof flagged !== 'boolean') throw badRequest('A boolean flagged value is required.');
  const flagId = await flaggedField(as, requestJira, siteKey);
  if (!flagId) throw badRequest('This Jira site does not have a Flagged custom field configured.');
  const r = await client(as, requestJira).requestJira(route`/rest/api/3/issue/${key}`, {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { [flagId]: flagged ? [{ value: 'Impediment' }] : [] } }),
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    const err = new Error(`Jira ${r.status}: ${body.slice(0, 160)}`);
    err.status = r.status;
    throw err;
  }
  return { issueKey: key, flagged, fieldId: flagId };
}
