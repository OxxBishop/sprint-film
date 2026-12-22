// Must-Have 3: Parse Sprint Film timestamp deep links (?at=N, ?sprintId=ID, ?scale=S) from
// browser search, hash (#at=N or #?at=N), or Atlassian Forge view.getContext() URLs.
import { parseRenderScale } from './renderScale.js';

function readParamsFromString(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const qIdx = raw.indexOf('?');
  if (qIdx >= 0) {
    const tail = raw.slice(qIdx + 1).split('#')[0];
    return new URLSearchParams(tail);
  }
  const clean = raw.replace(/^#/, '');
  if (clean.includes('=')) return new URLSearchParams(clean);
  return null;
}

function parseNonNegNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function parsePosInt(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function parseDeepLink({ search = '', hash = '', forgeContext = null, historyLocation = null } = {}) {
  const sources = [
    readParamsFromString(search),
    readParamsFromString(hash),
    readParamsFromString(historyLocation?.search),
    readParamsFromString(historyLocation?.hash),
    readParamsFromString(forgeContext?.extension?.location),
    readParamsFromString(forgeContext?.location),
    forgeContext?.extension?.queryParams
      ? new URLSearchParams(Object.entries(forgeContext.extension.queryParams).map(([k, v]) => [k, String(v)]))
      : null,
  ].filter(Boolean);

  let at = null;
  let sprintId = null;
  let freeze = false;
  let scale = null;

  for (const params of sources) {
    if (at === null) at = parseNonNegNumber(params.get('at'));
    if (sprintId === null) sprintId = parsePosInt(params.get('sprintId'));
    if (!freeze && params.get('freeze')) freeze = true;
    if (scale === null) scale = parseRenderScale(params.get('scale'));
  }

  return { at, sprintId, freeze, scale };
}

export function formatDeepLinkQuery({ at, sprintId = null } = {}) {
  const params = new URLSearchParams();
  if (Number.isInteger(sprintId) && sprintId > 0) params.set('sprintId', String(sprintId));
  if (typeof at === 'number' && Number.isFinite(at) && at >= 0) params.set('at', String(Math.round(at)));
  const s = params.toString();
  return s ? `?${s}` : '';
}
