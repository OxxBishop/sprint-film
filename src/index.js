import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { addIssueComment, getSprint, listBoards, listSprints, recentActivity, setIssueFlagged } from './jira.js';
import { sprintStory } from './story.js';
import { createRetroActions, publishRetroPage, retroSpaces } from './retro.js';

// Reads always run with the viewer's own Jira permissions, so a film never shows an issue the viewer
// couldn't open. (No fallback to the app identity: that would leak issues past permissions.)
const asViewer = (fn) => fn('user');
const APP_ID = 'cdf181f5-f04b-46a8-97eb-d1791d774e3b';
const DEV_ENV_ID = 'd364e505-3e9f-4113-9c3e-eae27e354c72';
const PROD_ENV_ID = '0e9b6584-397b-447b-8d83-2ff5698e05e8';
const originOf = (u) => {
  try {
    if (!u) return null;
    const o = new URL(u).origin;
    if (/^https:\/\/api\.atlassian\.com$/i.test(o)) return null;
    return o;
  } catch { return null; }
};
const projectFromIssues = (s) => {
  const k = s?.issues?.[0]?.key;
  const m = typeof k === 'string' && k.match(/^([A-Z][A-Z0-9_]+)-\d+$/i);
  return m ? m[1].toUpperCase() : null;
};

const ERROR_BY_STATUS = {
  401: {
    code: 'UNAUTHORIZED',
    message: 'Your Jira session has expired or needs authorization. Reload the page or reconnect Jira access.',
  },
  403: {
    code: 'FORBIDDEN',
    message: 'You do not have permission to view this Jira board or sprint.',
  },
  404: {
    code: 'NOT_FOUND',
    message: 'The requested Jira board or sprint could not be found.',
  },
  429: {
    code: 'RATE_LIMITED',
    message: 'Jira is rate-limiting requests right now. Please wait a moment and try again.',
  },
};

const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
]);

/** Map Jira HTTP and network errors into `{ ok: false, error: { code, message } }` for the UI. */
export function fail(e) {
  const status = e?.status ?? e?.statusCode ?? e?.response?.status ?? null;
  if (status && ERROR_BY_STATUS[status]) {
    return { ok: false, error: { ...ERROR_BY_STATUS[status] } };
  }
  const errCode = e?.code || e?.cause?.code;
  const msg = String(e?.message || e || '');
  const isNetwork = NETWORK_CODES.has(errCode)
    || e?.name === 'FetchError'
    || e?.name === 'AbortError'
    || e?.name === 'TimeoutError'
    || (e instanceof TypeError && /fetch|network/i.test(msg))
    || /\b(fetch failed|network error|socket hang up|timed out|ECONN|ENOTFOUND|ETIMEDOUT)\b/i.test(msg);
  if (isNetwork) {
    return {
      ok: false,
      error: {
        code: 'NETWORK_ERROR',
        message: 'Could not reach Jira due to a network error. Check your connection and try again.',
      },
    };
  }
  if (status) {
    return {
      ok: false,
      error: {
        code: `HTTP_${status}`,
        message: (msg || `Jira returned status ${status}.`).slice(0, 300),
      },
    };
  }
  return {
    ok: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: (msg || 'Unexpected error reading sprint data.').slice(0, 300),
    },
  };
}

const ResolverClass = Resolver.default || Resolver;

/** Build the Forge resolver handler and Rovo action with injectable Jira/KVS dependencies for tests. */
// Retro writes fail with their own wording: a 403 here means "you can't create/publish there", not "can't view".
const WRITE_ERRORS = {
  jira: { 401: 'Your Jira session needs re-authorizing. Reload the page and try again.', 403: 'You do not have permission to create issues in this project (or plan its sprints).' },
  confluence: { 401: 'Your Confluence session needs re-authorizing. Reload the page and try again.', 403: 'You do not have permission to add pages in this Confluence space.', 404: 'Confluence is not available on this site.' },
};
export function writeFail(e, product) {
  const status = e?.status ?? null;
  const msg = WRITE_ERRORS[product]?.[status];
  if (msg) return { ok: false, error: { code: `HTTP_${status}`, message: msg } };
  if (status === 400) return { ok: false, error: { code: 'BAD_REQUEST', message: String(e?.message || e).slice(0, 300) } };
  return fail(e);
}

export function createHandlers({
  jira = { getSprint, listBoards, listSprints, recentActivity, addIssueComment, setIssueFlagged },
  storage = kvs,
  retro = { createRetroActions, retroSpaces, publishRetroPage },
} = {}) {
  const resolver = new ResolverClass();

  // Finished sprints never change, so their films are cached per viewer (data is read with the viewer's
  // permissions, so one person's cache must never serve another). Active sprints refresh every 10 min.
  async function bustSprintCache(accountId) {
    try {
      await storage.set(`sprint:bust:${accountId || 'app'}`, Date.now(), { ttl: { unit: 'HOURS', value: 1 } });
    } catch { /* best-effort */ }
  }

  async function cachedSprint(accountId, sprintId, siteKey) {
    const key = `sprint:v5:${sprintId}:${accountId || 'app'}`;
    try {
      const [hit, bustAt] = await Promise.all([
        storage.get(key),
        storage.get(`sprint:bust:${accountId || 'app'}`).catch(() => 0),
      ]);
      const fresh = hit && Date.now() - hit.at < 5 * 60e3 && hit.at >= (Number(bustAt) || 0);
      if (fresh) return { ...hit.sprint, cached: true };
    } catch { /* cache is best-effort */ }
    const sprint = await asViewer((as) => jira.getSprint(as, sprintId, { siteKey }));
    try {
      const value = { at: Date.now(), sprint };
      if (JSON.stringify(value).length < 200_000) { // KVS limit is 240 KiB per value
        await storage.set(key, value, { ttl: { unit: 'HOURS', value: 1 } });
      }
    } catch { /* too big or storage unavailable: serve uncached */ }
    return sprint;
  }

  // Pick the best board+sprint across candidate boards:
  // 1) board with the most recently started active sprint
  // 2) else board with the most recent closed sprint
  // 3) else any remaining sprint on the first non-empty board
  // Skip sprintless/Kanban boards (HTTP 400, or 404 during auto-discovery); never swallow 401/403/429.
  async function pickBestBoard(boards, { fallbackProjectKey = null, throwAuth = true, singleBoard = false } = {}) {
    let best = null;
    const rankOf = (s) => (s.state === 'active' ? 2 : s.state === 'closed' ? 1 : 0);
    const tsOf = (s) => {
      const ms = Date.parse(s.state === 'active' ? s.start : (s.end || s.start));
      return Number.isFinite(ms) ? ms : 0;
    };
    for (const b of boards.slice(0, 20)) {
      let sprints;
      try {
        sprints = await asViewer((as) => jira.listSprints(as, b.id));
      } catch (e) {
        if (throwAuth && (e?.status === 401 || e?.status === 403 || e?.status === 429)) throw e;
        if (e?.status === 400) continue;
        if (e?.status === 404 && !singleBoard) continue;
        if (!throwAuth) continue;
        throw e;
      }
      const pick = sprints.find((s) => s.state === 'active') || sprints.find((s) => s.state === 'closed') || sprints[0];
      if (!pick) continue;
      const cand = {
        sprintId: pick.id,
        boardId: b.id,
        projectKey: b.project || fallbackProjectKey || null,
        rank: rankOf(pick),
        ts: tsOf(pick),
      };
      if (
        !best
        || cand.rank > best.rank
        || (cand.rank === best.rank && cand.ts > best.ts)
        || (cand.rank === best.rank && cand.ts === best.ts && cand.sprintId > best.sprintId)
      ) {
        best = cand;
      }
    }
    return best ? { sprintId: best.sprintId, boardId: best.boardId, projectKey: best.projectKey } : null;
  }

  // Newest active (else closed) sprint across boards (or the given boardId).
  async function newestSprintId(projectKey, boardId) {
    const boards = boardId ? [{ id: boardId }] : await asViewer((as) => jira.listBoards(as, projectKey));
    return pickBestBoard(boards, { fallbackProjectKey: projectKey, throwAuth: true, singleBoard: Boolean(boardId) });
  }

  // Boards to choose from: those of the current project when opened from a project page.
  // In both project context and global page, prefer the board with the most recent active sprint,
  // else most recent closed sprint, else the first board (never defaulting to a sprintless board).
  resolver.define('boards', async ({ payload, context }) => {
    try {
      const projectKey = payload?.projectKey || context?.extension?.project?.key || null;
      const boards = await asViewer((as) => jira.listBoards(as, projectKey));
      let defaultBoardId = null;
      if (boards.length > 1) {
        const best = await pickBestBoard(boards, { fallbackProjectKey: projectKey, throwAuth: false });
        defaultBoardId = best?.boardId ?? boards[0]?.id ?? null;
      }
      return { ok: true, projectKey, boards, ...(defaultBoardId != null ? { defaultBoardId } : {}) };
    } catch (e) { return fail(e); }
  });

  resolver.define('sprints', async ({ payload }) => {
    const raw = payload?.boardId;
    const boardId = (typeof raw === 'number' || typeof raw === 'string') && raw !== '' && Number.isInteger(+raw) && +raw > 0 ? +raw : null;
    if (!boardId) {
      return { ok: false, error: { code: 'BAD_REQUEST', message: 'A valid numeric boardId is required.' } };
    }
    try { return { ok: true, sprints: await asViewer((as) => jira.listSprints(as, boardId)) }; } catch (e) { return fail(e); }
  });

  // The film's data. With a sprintId: that sprint. Without: the newest sprint on the given (or first)
  // board, else recent activity, so the page always has something to show.
  resolver.define('sprint', async ({ payload, context }) => {
    try {
      const accountId = context?.accountId;
      const siteKey = context?.cloudId;
      if (payload?.sprintId) return { ok: true, sprint: await cachedSprint(accountId, payload.sprintId, siteKey) };
      const projectKey = payload?.projectKey || context?.extension?.project?.key || null;
      const found = await newestSprintId(projectKey, payload?.boardId);
      if (found) return { ok: true, sprint: await cachedSprint(accountId, found.sprintId, siteKey), boardId: found.boardId };
      return { ok: true, sprint: await asViewer((as) => jira.recentActivity(as)), note: 'no scrum sprints found' };
    } catch (e) { return fail(e); }
  });

  // End-of-film retro panel: the ticked action items into Jira, the retro page into Confluence (as the viewer).
  resolver.define('createRetroActions', async ({ payload }) => {
    try { return { ok: true, ...(await retro.createRetroActions(payload || {})) }; } catch (e) { return writeFail(e, 'jira'); }
  });
  resolver.define('retroSpaces', async ({ payload, context }) => {
    try {
      const projectKey = payload?.projectKey || context?.extension?.project?.key || null;
      return { ok: true, ...(await retro.retroSpaces({ projectKey })) };
    } catch (e) { return writeFail(e, 'confluence'); }
  });
  resolver.define('publishRetroPage', async ({ payload, context }) => {
    try { return { ok: true, ...(await retro.publishRetroPage({ ...(payload || {}), siteUrl: payload?.siteUrl || context?.siteUrl || null })) }; } catch (e) { return writeFail(e, 'confluence'); }
  });

  // Direct Lush issue card actions (Option C Phase 2): always run as the viewer behind an explicit UI confirm click.
  resolver.define('addIssueComment', async ({ payload, context }) => {
    try {
      const res = await asViewer((as) => jira.addIssueComment(as, payload?.issueKey, payload?.text));
      await bustSprintCache(context?.accountId);
      return { ok: true, ...res };
    } catch (e) { return writeFail(e, 'jira'); }
  });
  resolver.define('setIssueFlagged', async ({ payload, context }) => {
    try {
      const res = await asViewer((as) => jira.setIssueFlagged(as, payload?.issueKey, payload?.flagged, { siteKey: context?.cloudId }));
      await bustSprintCache(context?.accountId);
      return { ok: true, ...res };
    } catch (e) { return writeFail(e, 'jira'); }
  });

  // Frontend posts each check's result here so it shows up in `forge logs`.
  resolver.define('report', ({ payload }) => {
    console.log('[spike-result]', JSON.stringify(payload));
    return true;
  });

  // Rovo action: the sprint as a story + exact film timestamp deep links (?at=N), for the Sprint Film Narrator agent.
  // Inputs may be guessed by the model, so everything is validated and falls back to the current project's newest sprint.
  async function getSprintStory(payload, context) {
    try {
      const raw = payload?.sprintId;
      let sprintId = Number.isInteger(+raw) && +raw > 0 ? +raw : null;
      const projectKey = payload?.projectKey || payload?.context?.jira?.projectKey || payload?.context?.projectKey || context?.extension?.project?.key || null;
      const found = !sprintId ? await newestSprintId(projectKey) : null;
      sprintId = sprintId || found?.sprintId || null;
      const envType = String(context?.environmentType || payload?.context?.environmentType || process.env.FORGE_ENVIRONMENT_TYPE || '').toUpperCase();
      const envKey = String(context?.environmentKey || payload?.context?.environmentKey || process.env.FORGE_ENVIRONMENT_KEY || '').toLowerCase();
      const environmentId = context?.environmentId
        || payload?.context?.environmentId
        || process.env.FORGE_ENVIRONMENT_ID
        || (envType === 'DEVELOPMENT' || envKey === 'development' ? DEV_ENV_ID : PROD_ENV_ID);
      console.log('[rovo-env]', JSON.stringify({
        ctxEnvId: context?.environmentId || null,
        ctxEnvType: context?.environmentType || null,
        ctxEnvKey: context?.environmentKey || null,
        resolved: environmentId,
      }));
      const appId = APP_ID;
      const question = typeof payload?.question === 'string' ? payload.question : null;
      if (!sprintId) {
        // Fresh or Kanban-only site fallback: summarize last 14 days of Jira activity (mirrors UI resolver).
        const recent = await asViewer((as) => jira.recentActivity(as));
        if (recent?.issues?.length) {
          const resolvedProjectKey = projectKey || projectFromIssues(recent) || null;
          const siteUrl = context?.siteUrl || payload?.context?.siteUrl || originOf(payload?.context?.confluence?.url) || recent?.siteUrl || null;
          return {
            ...sprintStory(recent, { projectKey: resolvedProjectKey, siteUrl, question, appId, environmentId }),
            note: 'No scrum sprints found; summarizing the last 14 days of Jira activity.',
          };
        }
        return { error: 'No scrum sprint or recent Jira issues found. Ask the user which board or sprint they mean.' };
      }
      const sprint = await cachedSprint(context?.accountId, sprintId, context?.cloudId);
      const resolvedProjectKey = projectKey || found?.projectKey || projectFromIssues(sprint) || null;
      const siteUrl = context?.siteUrl || payload?.context?.siteUrl || originOf(payload?.context?.confluence?.url) || sprint?.siteUrl || null;
      return sprintStory(sprint, { projectKey: resolvedProjectKey, siteUrl, question, appId, environmentId });
    } catch (e) {
      return { error: `Could not read the sprint: ${String(e.message || e).slice(0, 200)}` };
    }
  }

  return { handler: resolver.getDefinitions(), getSprintStory };
}

const defaultHandlers = createHandlers();
export const handler = defaultHandlers.handler;
export const getSprintStory = defaultHandlers.getSprintStory;
