import api, { route } from '@forge/api';

// Retro writes from the end-of-film panel: Jira action items and a Confluence retro page. Every call runs as the
// viewer (asUser), so nobody can create or publish anywhere they couldn't by hand.

const MAX_ITEMS = 10;
const SUMMARY_MAX = 250;

async function call(request, path, { method = 'GET', body } = {}) {
  const r = await request(path, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    const err = new Error(`${r.status}: ${text.slice(0, 200)}`);
    err.status = r.status;
    err.body = text;
    throw err;
  }
  return r.status === 204 ? null : r.json();
}

const userJira = () => (path, opts) => api.asUser().requestJira(path, opts);
const userConfluence = () => (path, opts) => api.asUser().requestConfluence(path, opts);

const URL_RE = /(https?:\/\/[^\s)]+)/g;

/** Plain text (with bare URLs) as an Atlassian Document Format doc: one paragraph per line, URLs linked. */
export function textToAdf(text) {
  const paragraphs = String(text || '').split('\n').map((line) => {
    const content = [];
    let last = 0;
    for (const m of line.matchAll(URL_RE)) {
      if (m.index > last) content.push({ type: 'text', text: line.slice(last, m.index) });
      content.push({ type: 'text', text: m[0], marks: [{ type: 'link', attrs: { href: m[0] } }] });
      last = m.index + m[0].length;
    }
    if (last < line.length) content.push({ type: 'text', text: line.slice(last) });
    return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
  });
  return { type: 'doc', version: 1, content: paragraphs };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Inline markdown (**bold**, [text](url)) to Confluence storage XHTML, everything else escaped. */
function inline(s) {
  let out = '';
  let last = 0;
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  for (const m of String(s).matchAll(re)) {
    out += esc(s.slice(last, m.index));
    out += m[1] != null ? `<strong>${esc(m[1])}</strong>` : `<a href="${esc(m[3])}">${esc(m[2])}</a>`;
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
}

/**
 * The retro markdown (story.js / retroActions.js: #-### headings, paragraphs, "- " bullets, "- [ ]" action items,
 * **bold**, [links](url)) as Confluence storage format. Action items become real Confluence tasks.
 */
export function markdownToStorage(markdown) {
  const out = [];
  let list = null; // 'ul' | 'task'
  let taskId = 0;
  const close = () => {
    if (list === 'ul') out.push('</ul>');
    if (list === 'task') out.push('</ac:task-list>');
    list = null;
  };
  for (const raw of String(markdown || '').split('\n')) {
    const line = raw.trimEnd();
    const task = line.match(/^\s*-\s+\[( |x)\]\s+(.*)$/i);
    const bullet = !task && line.match(/^\s*-\s+(.*)$/);
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (task) {
      if (list !== 'task') { close(); out.push('<ac:task-list>'); list = 'task'; }
      taskId += 1;
      out.push(`<ac:task><ac:task-id>${taskId}</ac:task-id><ac:task-status>${task[1].toLowerCase() === 'x' ? 'complete' : 'incomplete'}</ac:task-status><ac:task-body>${inline(task[2])}</ac:task-body></ac:task>`);
    } else if (bullet) {
      if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(bullet[1])}</li>`);
    } else {
      close();
      if (heading) out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
      else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
  }
  close();
  return out.join('');
}

const posInt = (v) => (Number.isInteger(+v) && +v > 0 ? +v : null);

/**
 * Create the ticked retro items as Jira tasks in the board's project, then move them into the board's next (future)
 * sprint if it has one; otherwise they stay in the backlog. Returns { created: [{ key }], target, sprintName }.
 */
export async function createRetroActions({ boardId, sprintId, items } = {}, { requestJira = userJira() } = {}) {
  const list = (Array.isArray(items) ? items : [])
    .map((it) => ({ summary: String(it?.summary || '').trim().slice(0, SUMMARY_MAX), description: String(it?.description || '') }))
    .filter((it) => it.summary)
    .slice(0, MAX_ITEMS);
  if (!list.length) throw Object.assign(new Error('No action items to create.'), { status: 400 });

  let board = posInt(boardId);
  if (!board && posInt(sprintId)) board = posInt((await call(requestJira, route`/rest/agile/1.0/sprint/${posInt(sprintId)}`))?.originBoardId);
  if (!board) throw Object.assign(new Error('Could not tell which board this sprint belongs to.'), { status: 400 });

  const location = (await call(requestJira, route`/rest/agile/1.0/board/${board}`))?.location || {};
  const projectKey = location.projectKey || null;
  const projectId = location.projectId || null;
  if (!projectKey && !projectId) throw Object.assign(new Error('This board is not tied to a single project.'), { status: 400 });

  const types = await call(requestJira, route`/rest/api/3/issue/createmeta/${String(projectKey || projectId)}/issuetypes`);
  const usable = (types?.issueTypes || types?.values || []).filter((t) => !t.subtask);
  const type = usable.find((t) => /^task$/i.test(t.name)) || usable.find((t) => !/^epic$/i.test(t.name)) || usable[0];
  if (!type) throw Object.assign(new Error('No issue type in this project can be created.'), { status: 403 });

  const created = [];
  for (const it of list) {
    const body = {
      fields: {
        project: projectKey ? { key: projectKey } : { id: String(projectId) },
        issuetype: { id: String(type.id) },
        summary: it.summary,
        description: textToAdf(it.description),
      },
    };
    const r = await call(requestJira, route`/rest/api/3/issue`, { method: 'POST', body });
    created.push({ key: r.key, id: r.id });
  }

  let target = 'backlog';
  let sprintName = null;
  try {
    const future = await call(requestJira, route`/rest/agile/1.0/board/${board}/sprint?state=future&maxResults=10`);
    const next = (future?.values || [])[0];
    if (next) {
      await call(requestJira, route`/rest/agile/1.0/sprint/${next.id}/issue`, { method: 'POST', body: { issues: created.map((c) => c.key) } });
      target = 'sprint';
      sprintName = next.name;
    }
  } catch { /* no permission to plan sprints: the issues stay in the backlog */ }
  return { created, target, sprintName, projectKey };
}

/** Confluence spaces the viewer can see; the default is the one whose key or name matches the Jira project. */
export async function retroSpaces({ projectKey } = {}, { requestConfluence = userConfluence() } = {}) {
  const r = await call(requestConfluence, route`/wiki/api/v2/spaces?limit=100&status=current`);
  const spaces = (r?.results || []).map((s) => ({ id: String(s.id), key: s.key, name: s.name, type: s.type }))
    .filter((s) => s.type !== 'personal' || (r?.results || []).length === 1)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const pk = String(projectKey || '').toLowerCase();
  const match = pk ? spaces.find((s) => String(s.key).toLowerCase() === pk || String(s.name).toLowerCase().includes(pk)) : null;
  return { spaces, defaultId: (match || spaces[0])?.id || null };
}

/** Publish the retro as a Confluence page in the chosen space. A title clash gets the date appended. */
export async function publishRetroPage({ spaceId, title, markdown, siteUrl = null } = {}, { requestConfluence = userConfluence(), now = new Date() } = {}) {
  const space = String(spaceId || '').trim();
  if (!/^\d+$/.test(space)) throw Object.assign(new Error('Pick a Confluence space first.'), { status: 400 });
  const baseTitle = String(title || 'Sprint Retrospective').trim().slice(0, 200);
  const storage = markdownToStorage(markdown);
  const post = (t) => call(requestConfluence, route`/wiki/api/v2/pages`, {
    method: 'POST',
    body: { spaceId: space, status: 'current', title: t, body: { representation: 'storage', value: storage } },
  });
  let page;
  try {
    page = await post(baseTitle);
  } catch (e) {
    if (e.status !== 400 || !/title/i.test(e.body || '')) throw e;
    page = await post(`${baseTitle} (${now.toISOString().slice(0, 16).replace('T', ' ')})`);
  }
  const links = page?._links || {};
  const base = links.base || (siteUrl ? `${String(siteUrl).replace(/\/$/, '')}/wiki` : '');
  const webui = links.webui || '';
  const url = webui
    ? (/^https?:\/\//i.test(webui) ? webui : (base ? `${base}${webui.startsWith('/') ? '' : '/'}${webui}` : webui))
    : null;
  return { id: page?.id, url };
}
