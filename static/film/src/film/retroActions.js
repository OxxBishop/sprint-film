// "The retro that acts" (owner pick, #7761764562): the end-of-film action panel's data.
// Proposals are story.js's fact-based retro action items (blocked longest, scope added mid-sprint, late crunch,
// carried over); the viewer edits/unticks them, then sends the ticked ones to Jira or into the Confluence page.
// Pure functions only: the panel (RetroPanel.jsx) and the tests share them.

export const RETRO_MAX_ITEMS = 5;
export const RETRO_LABEL = 'sprint-film-retro';
const SUMMARY_MAX = 240; // Jira summary limit is 255

/** Story retro -> editable panel items (at most RETRO_MAX_ITEMS, all ticked). Never invents items. */
export function proposeRetroItems(retro) {
  const src = Array.isArray(retro?.actionItems) ? retro.actionItems : [];
  return src.slice(0, RETRO_MAX_ITEMS).map((a, i) => ({
    id: `a${i}`,
    text: String(a?.text || '').trim(),
    ticked: true,
    at: Number.isFinite(a?.at) ? a.at : null,
    link: typeof a?.link === 'string' ? a.link : null,
  })).filter((it) => it.text);
}

/** Merge viewer-pinned issues (e.g. from Lush "+ Pin to Retro") into RetroPanel items without duplicates. */
export function mergePinnedRetroItems(baseItems, pinnedIssues) {
  const out = Array.isArray(baseItems) ? baseItems.slice() : [];
  const pins = Array.isArray(pinnedIssues) ? pinnedIssues : [];
  const seenKeys = new Set(
    out.map((it) => String(it?.pinnedKey || '').toUpperCase()).filter(Boolean)
  );
  for (const pin of pins) {
    const issue = pin?.issue || pin;
    const key = String(issue?.key || '').trim();
    if (!key) continue;
    const upper = key.toUpperCase();
    if (seenKeys.has(upper)) continue;
    const alreadyInText = out.some((it) => String(it?.text || '').toUpperCase().includes(upper));
    if (alreadyInText) continue;
    seenKeys.add(upper);
    const summary = String(issue?.summary || '').trim().replace(/\s+/g, ' ');
    const why = String(pin?.why || '').trim();
    const text = summary ? `${key}: ${summary}${why ? ` (${why})` : ''}` : `${key}${why ? ` (${why})` : ''}`;
    out.push({
      id: `pin-${upper}`,
      pinnedKey: upper,
      text,
      ticked: true,
      at: Number.isFinite(pin?.at) ? pin.at : null,
      link: typeof pin?.link === 'string' ? pin.link : null,
    });
  }
  return out;
}

export const tickedItems = (items) => (items || []).filter((it) => it?.ticked && String(it.text || '').trim());

/** Ticked items -> `createRetroActions` payload items. */
export function retroIssuePayload(items, { sprintName = '' } = {}) {
  return tickedItems(items).map((it) => {
    const text = String(it.text).trim().replace(/\s+/g, ' ');
    const summary = text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}…` : text;
    const watch = it.link ? `Watch the moment in Sprint Film${it.at != null ? ` (${it.at}s)` : ''}: ${it.link}` : '';
    const from = `From the Sprint Film retro${sprintName ? ` of ${sprintName}` : ''}.`;
    const description = `${text}\n\n${from}${watch ? `\n${watch}` : ''}`;
    return { summary, description, at: it.at, link: it.link };
  });
}

const itemLine = (it) => {
  const text = String(it.text).trim().replace(/\s+/g, ' ');
  return it.link ? `- [ ] ${text} — [Revisit ${it.at}s](${it.link})` : `- [ ] ${text}`;
};

/**
 * retro.markdown with its "### Action Items" section replaced by the panel's ticked items, so the Confluence page
 * carries what the team actually agreed to. Appends the section if the markdown has none.
 */
export function retroMarkdownWithItems(markdown, items) {
  const md = String(markdown || '');
  const lines = tickedItems(items).map(itemLine);
  const body = lines.length ? lines : ['- (no action items agreed)'];
  const all = md.split('\n');
  const start = all.findIndex((l) => /^###\s+Action Items\s*$/.test(l));
  if (start < 0) return [md.trimEnd(), '', '### Action Items', ...body].join('\n').replace(/^\n+/, '');
  let end = all.findIndex((l, i) => i > start && /^#{1,3}\s/.test(l));
  if (end < 0) end = all.length;
  return [...all.slice(0, start + 1), ...body, '', ...all.slice(end)].join('\n');
}

/** One-line result text for the panel (also used for the dry run outside Forge). */
export function describeCreateResult(r, n) {
  if (!r) return '';
  if (r.dryRun) return `dry run: ${n} item${n === 1 ? '' : 's'} would go to the next sprint. Nothing was sent`;
  const keys = (r.created || []).map((c) => c.key).filter(Boolean);
  const where = r.target === 'sprint' ? (r.sprintName || 'the next sprint') : 'the backlog (no future sprint on this board)';
  return `created ${keys.length ? keys.join(', ') : `${n} issue${n === 1 ? '' : 's'}`} in ${where}`;
}
