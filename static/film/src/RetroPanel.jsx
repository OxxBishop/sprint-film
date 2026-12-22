import React, { useEffect, useMemo, useState } from 'react';
import { LOOK } from './film/style';
import { styleForLook } from './Annotations';
import { describeCreateResult, mergePinnedRetroItems, proposeRetroItems, retroIssuePayload, retroMarkdownWithItems, tickedItems } from './film/retroActions';

// End-of-film action panel ("the retro that acts", owner pick #7761764562). Holds on the last frame after the Finale,
// before the gallery bookend. Annotation language, not a dashboard: the Finale world's type, haloed text straight on
// the frame, hairlines, one accent (its key colour), no boxes or cards. Touch: 44 px targets, items wrap.
// `api` = { createRetroActions, retroSpaces, publishRetroPage } -> Promise, or null outside Forge / on the sample
// sprint (buttons then dry-run and send nothing).

const W = styleForLook(LOOK.DAWN);
const KEY = W.keyColor;
const HALO = `0 0 2px ${W.halo}, 0 1px 8px ${W.halo}, 0 0 18px ${W.lineHalo}`;
const hair = 'rgba(255, 250, 240, 0.30)';
const dim = 'rgba(255, 250, 240, 0.62)';
const TOUCH = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
const MIN_HIT = TOUCH ? 44 : 28;

const textBtn = (disabled, strong = true) => ({
  background: 'none', border: 'none', borderBottom: `1px solid ${disabled ? hair : (strong ? KEY : hair)}`,
  padding: '4px 0', minHeight: MIN_HIT, color: disabled ? dim : W.text, font: `600 12px ${W.font}`,
  letterSpacing: '0.06em', textTransform: 'lowercase', textShadow: HALO, cursor: disabled ? 'default' : 'pointer',
});

function Tick({ on, onChange }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      aria-label={on ? 'included: tap to leave out' : 'left out: tap to include'}
      onClick={() => onChange(!on)}
      style={{ flex: `0 0 ${MIN_HIT}px`, height: MIN_HIT, display: 'grid', placeItems: 'center', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
    >
      <span style={{ width: 13, height: 13, border: `1px solid ${on ? KEY : hair}`, background: on ? KEY : 'transparent', boxShadow: `0 0 6px ${W.halo}` }} />
    </button>
  );
}

const rowsFor = (text, narrow) => Math.max(1, Math.ceil(String(text).length / (narrow ? 34 : 62)));

export default function RetroPanel({ retro, sprintName = '', boardId = null, sprintId = null, projectKey = null, api = null, pinnedIssues = [], onOpenUrl = null, onContinue }) {
  const [items, setItems] = useState(() => mergePinnedRetroItems(proposeRetroItems(retro), pinnedIssues));
  useEffect(() => { setItems(mergePinnedRetroItems(proposeRetroItems(retro), pinnedIssues)); }, [retro, pinnedIssues]);
  const [jira, setJira] = useState({ busy: false, msg: '', err: '' });
  const [conf, setConf] = useState({ busy: false, msg: '', err: '', url: '' });
  const [spaces, setSpaces] = useState([]);
  const [spaceId, setSpaceId] = useState('');
  const ticked = useMemo(() => tickedItems(items), [items]);
  const live = Boolean(api);

  useEffect(() => {
    if (!api?.retroSpaces) return undefined;
    let off = false;
    api.retroSpaces({ projectKey }).then((r) => {
      if (off) return;
      const list = Array.isArray(r?.spaces) ? r.spaces : [];
      setSpaces(list);
      setSpaceId(String(r?.defaultId ?? list[0]?.id ?? ''));
    }).catch((e) => { if (!off) setConf((c) => ({ ...c, err: `spaces: ${e?.message || e}` })); });
    return () => { off = true; };
  }, [api, projectKey]);

  const edit = (id, patch) => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  const createInJira = async () => {
    if (!ticked.length || jira.busy) return;
    if (!live) { setJira({ busy: false, err: '', msg: describeCreateResult({ dryRun: true }, ticked.length) }); return; }
    setJira({ busy: true, msg: '', err: '' });
    try {
      const r = await api.createRetroActions({ boardId, sprintId, items: retroIssuePayload(items, { sprintName }) });
      setJira({ busy: false, err: '', msg: describeCreateResult(r, ticked.length) });
    } catch (e) { setJira({ busy: false, msg: '', err: String(e?.message || e) }); }
  };

  const publish = async () => {
    if (conf.busy) return;
    const markdown = retroMarkdownWithItems(retro?.markdown, items);
    if (!live) { setConf({ busy: false, err: '', url: '', msg: `dry run: retro page ready (${markdown.split('\n').length} lines). Nothing was sent` }); return; }
    if (!spaceId) { setConf((c) => ({ ...c, err: spaces.length ? 'pick a space first' : 'no Confluence spaces available on this site' })); return; }
    setConf({ busy: true, msg: '', err: '', url: '' });
    try {
      const r = await api.publishRetroPage({ spaceId, title: retro?.title || `Sprint Retrospective — ${sprintName}`, markdown });
      setConf({ busy: false, err: '', url: r?.url || '', msg: 'published to Confluence' });
    } catch (e) { setConf({ busy: false, msg: '', url: '', err: String(e?.message || e) }); }
  };

  const stop = (e) => e.stopPropagation();
  const narrow = typeof window !== 'undefined' && window.innerWidth < 560;
  // The halo alone loses the text over bright Lush trunks, the balcony and the hands (atelier #7775556698): a feathered
  // darkening behind the panel area only, ~55% black at its heart, no box edge, so it still reads as text on the frame.
  const scrim = narrow
    ? 'linear-gradient(to top, rgba(0,0,0,0.58) 0%, rgba(0,0,0,0.5) 42%, rgba(0,0,0,0.22) 70%, rgba(0,0,0,0) 92%)'
    : 'radial-gradient(ellipse 62% 66% at 24% 82%, rgba(0,0,0,0.56) 0%, rgba(0,0,0,0.46) 40%, rgba(0,0,0,0.18) 68%, rgba(0,0,0,0) 86%)';
  return (
    <>
    <div aria-hidden="true" style={{ position: 'absolute', inset: 0, background: scrim, pointerEvents: 'none' }} />
    <div
      role="dialog"
      aria-label="Next time: retro actions"
      onPointerDown={stop}
      onClick={stop}
      onKeyDown={stop}
      style={{
        position: 'absolute', left: narrow ? 14 : '6%', right: narrow ? 14 : 'auto', bottom: narrow ? 'max(18px, env(safe-area-inset-bottom))' : '9%',
        width: narrow ? 'auto' : 'min(580px, 86vw)', color: W.text, font: `12px/1.5 ${W.font}`, textShadow: HALO, pointerEvents: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, borderBottom: `1px solid ${KEY}`, paddingBottom: 5, marginBottom: 4 }}>
        <span style={{ color: KEY, fontWeight: 700, letterSpacing: '0.04em' }}>next time:</span>
        <span style={{ color: W.sub }}>{sprintName || 'this sprint'}</span>
        <span style={{ marginLeft: 'auto', color: dim, fontSize: 10 }}>{ticked.length}/{items.length} kept</span>
      </div>
      {items.length === 0 && <div style={{ color: W.sub, padding: '8px 0' }}>Nothing to fix: the sprint left no action items.</div>}
      {items.map((it) => (
        <div key={it.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 4, borderBottom: `1px solid ${hair}` }}>
          <Tick on={it.ticked} onChange={(v) => edit(it.id, { ticked: v })} />
          <textarea
            value={it.text}
            rows={rowsFor(it.text, narrow)}
            onChange={(e) => edit(it.id, { text: e.target.value })}
            aria-label="action item, editable"
            spellCheck={false}
            style={{
              flex: 1, resize: 'none', background: 'none', border: 'none', outline: 'none', padding: `${(MIN_HIT - 18) / 2}px 0`,
              color: it.ticked ? W.text : dim, textDecoration: it.ticked ? 'none' : 'line-through', textDecorationColor: hair,
              font: `12px/1.5 ${W.font}`, textShadow: HALO, caretColor: KEY, overflow: 'hidden',
            }}
          />
        </div>
      ))}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: narrow ? '4px 16px' : 20, alignItems: 'center', marginTop: 8 }}>
        <button type="button" onClick={createInJira} disabled={!ticked.length || jira.busy} style={textBtn(!ticked.length || jira.busy)}>
          {jira.busy ? 'creating…' : `create in jira (${ticked.length})`}
        </button>
        {live && spaces.length > 0 && (
          <select value={spaceId} onChange={(e) => setSpaceId(e.target.value)} aria-label="Confluence space" style={{ background: 'transparent', color: W.text, border: 'none', borderBottom: `1px solid ${hair}`, minHeight: MIN_HIT, font: `11px ${W.font}`, textShadow: HALO }}>
            {spaces.map((sp) => <option key={sp.id} value={String(sp.id)} style={{ color: '#111' }}>{sp.name}{sp.key ? ` (${sp.key})` : ''}</option>)}
          </select>
        )}
        <button type="button" onClick={publish} disabled={conf.busy} style={textBtn(conf.busy)}>
          {conf.busy ? 'publishing…' : 'publish to confluence'}
        </button>
        <button type="button" onClick={() => onContinue?.()} style={{ ...textBtn(false, false), marginLeft: 'auto' }}>
          continue →
        </button>
      </div>
      <div aria-live="polite" style={{ marginTop: 4, minHeight: 18, fontSize: 11, color: W.sub }}>
        {jira.msg && <div>{jira.msg}</div>}
        {jira.err && <div style={{ color: '#ffb4a6' }}>jira: {jira.err}</div>}
        {conf.msg && <div>{conf.msg}{conf.url && <> · <a href={conf.url} target="_blank" rel="noreferrer" onClick={(e) => { if (onOpenUrl) { e.preventDefault(); onOpenUrl(conf.url); } }} style={{ color: KEY }}>open page</a></>}</div>}
        {conf.err && <div style={{ color: '#ffb4a6' }}>confluence: {conf.err}</div>}
      </div>
    </div>
    </>
  );
}
