import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import Stage from './film/Stage';
import Post from './film/Post';
import { WakePass } from './film/wakePass';
import { createClock } from './film/clock';
import { buildTimeline, DURATION } from './film/timeline';
import { detectQuality } from './film/gpu';
import { getDemoSprint } from './film/demoSprint';
import { SPRINT_PRESET } from './film/flags';
import { assessSprint } from './film/onboarding';
import { LOOK } from './film/style';
import { LEGACY_WORLDS, PLATE_MODE } from './film/flags';
import { createVoice } from './film/voice';
import { partitionSprintIssues, issuePools } from './film/touch';
import { getLushAssignees, countLushBugs, matchesLushFilter } from './film/lushLens';
import { createOpening, OPENING_SEEN_KEY, RETICLE_ANCHOR, shouldBypassOpening } from './film/opening';
import { walkCardLabel } from './film/walkCard';
import { createEnding } from './film/ending';
import RetroPanel from './RetroPanel';
import LushDrawer from './LushDrawer';
import { sprintStory } from '../../../src/story.js';
import { parseDeepLink } from './film/deeplink';
import { resolveCanvasDpr } from './film/renderScale';
import { platformChecks } from './checks';
import IssueCard from './IssueCard';
import Annotations from './Annotations';
import OpeningOverlay from './OpeningOverlay';
import {
  getStormBlockedItems,
  getFinaleShippedSummary,
  computeStormMirageCardState,
  computeFinaleOverlayState,
} from './film/storyOverlays';

// TECH TEST SHELL. The controls below are bare on purpose: they exist to drive and measure the
// film system. The real film chrome gets designed separately.

const inForge = typeof window !== 'undefined' && !!window.__bridge;
const bridge = () => import('@forge/bridge');

export default function App() {
  const [checks, setChecks] = useState({});
  const report = useCallback((check, ok, detail) => {
    const entry = { check, ok, detail: String(detail).slice(0, 300) };
    setChecks((r) => ({ ...r, [check]: entry }));
    if (inForge) bridge().then(({ invoke }) => invoke('report', { ...entry, ua: navigator.userAgent })).catch(() => {});
  }, []);

  const [sprint, setSprint] = useState(null);
  const [jiraSprint, setJiraSprint] = useState(null);
  const [usingSample, setUsingSample] = useState(false);
  const [sampleReason, setSampleReason] = useState('');
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [quality, setQuality] = useState(null);
  // Picker state: boards of the current project (project page) or of the whole site (Apps page).
  const [boards, setBoards] = useState([]);
  const [siteCtx, setSiteCtx] = useState({ siteUrl: null, projectKey: null, appId: null, environmentId: null }); // Forge view context, for absolute film links
  const [boardId, setBoardId] = useState(null);
  const [sprints, setSprints] = useState([]);
  const [sprintId, setSprintId] = useState(null);
  const [status, setStatus] = useState('loading');
  const call = async (name, payload) => {
    const { invoke } = await bridge();
    const r = await invoke(name, payload);
    if (!r?.ok) throw new Error(r?.error?.message || r?.error || `${name} failed`);
    return r;
  };

  const fallbackSprint = useMemo(() => getDemoSprint(SPRINT_PRESET), []);

  const activateSample = useCallback((reason) => {
    setSprint(fallbackSprint);
    setUsingSample(true);
    setSampleReason(reason || 'Showing the built-in sample sprint so you can experience the whole film.');
    setBannerDismissed(false);
    setStatus('ready');
  }, [fallbackSprint]);

  const applyJiraSprint = useCallback((s, fallbackNote = '') => {
    const info = assessSprint(s);
    if (info.autoSample) {
      setJiraSprint(null);
      activateSample(fallbackNote || info.reason);
      report('sprint', true, `sample fallback (${fallbackSprint.name}): ${info.reason}`);
      return;
    }
    setJiraSprint(s);
    setSprint(s);
    setUsingSample(false);
    setSampleReason(info.sparse ? info.reason : '');
    setBannerDismissed(false);
    setStatus('ready');
    report('sprint', true, `${s.name} (${s.state || s.source || 'jira'}), ${s.issues.length} issues${info.sparse ? ' (sparse — sample offered)' : ''}${s.cached ? ', cached' : ''}${s.truncated ? ', truncated at 1000' : ''}`);
  }, [activateSample, report]);

  const deepLinkRef = useRef(parseDeepLink({ search: location.search, hash: location.hash }));
  const [renderScaleOverride, setRenderScaleOverride] = useState(() => deepLinkRef.current?.scale ?? null);
  const [autoDpr, setAutoDpr] = useState(null);
  const enteredDeepLinkRef = useRef(false);
  const [hasDeepLinkAt, setHasDeepLinkAt] = useState(() => deepLinkRef.current?.at !== null);

  useEffect(() => {
    platformChecks(report);
    detectQuality().then((q) => { setQuality(q); report('gpu', q.tier >= 0, `tier ${q.tier} (${q.label}) on ${q.gpu}`); });
    if (!inForge || SPRINT_PRESET) { setSprint(fallbackSprint); setUsingSample(true); setStatus('ready'); report('sprint', true, `demo fixture (${fallbackSprint.name})`); return; }
    let unlistenHistory = null;
    (async () => {
      const { view } = await bridge();
      const ctx = await view.getContext().catch(() => null);
      const hist = await view.createHistory().catch(() => null);
      const dl = parseDeepLink({ search: location.search, hash: location.hash, forgeContext: ctx, historyLocation: hist?.location });
      deepLinkRef.current = dl;
      if (dl.scale !== null) {
        setRenderScaleOverride(dl.scale);
        report('scale', true, `url ?scale=${dl.scale}`);
      }
      if (dl.at !== null) setHasDeepLinkAt(true);
      if (dl.at !== null && dl.freeze && openingRef.current && !openingRef.current.getState().isLive) {
        setOpeningSnap(openingRef.current.skip());
        clock.seek(Math.min(clock.duration, Math.max(0, dl.at)));
        clock.pause();
      }
      if (dl.sprintId) {
        setSprintId(dl.sprintId);
      }
      const maybeUnlisten = hist?.listen?.((loc) => {
        const next = parseDeepLink({ historyLocation: loc });
        if (next.scale !== null) setRenderScaleOverride(next.scale);
        if (next.at !== null) {
          deepLinkRef.current = next;
          dismissTouchedOnly();
          if (openingRef.current && !openingRef.current.getState().isLive) setOpeningSnap(openingRef.current.skip());
          setMode('film');
          clock.seek(Math.min(clock.duration, Math.max(0, next.at)));
          if (next.freeze) clock.pause(); else clock.play();
        }
      });
      if (typeof maybeUnlisten === 'function') unlistenHistory = maybeUnlisten;
      const projectKey = ctx?.extension?.project?.key || null;
      const environmentId = ctx?.environmentId || null;
      const appId = environmentId ? 'cdf181f5-f04b-46a8-97eb-d1791d774e3b' : null;
      setSiteCtx({ siteUrl: ctx?.siteUrl || null, projectKey, appId, environmentId });
      const { boards: list, defaultBoardId } = await call('boards', { projectKey });
      setBoards(list);
      if (dl.sprintId) return;
      if (list.length) {
        const pickBoard = defaultBoardId && list.some((b) => b.id === defaultBoardId) ? defaultBoardId : list[0].id;
        setBoardId(pickBoard);
        return;
      }
      // No scrum boards: try recent activity, and auto-offer sample sprint if site history is empty.
      const r = await call('sprint', { projectKey });
      applyJiraSprint(r.sprint, r.note || 'No scrum boards or recent issues found on this site yet — showing the built-in sample sprint.');
    })().catch((e) => {
      activateSample(`Could not load Jira sprint data (${e.message}) — showing the built-in sample sprint.`);
      report('sprint', false, `${e.message} (fell back to sample sprint)`);
    });
    return () => { if (typeof unlistenHistory === 'function') unlistenHistory(); };
  }, []);

  useEffect(() => {
    if (!boardId) return;
    call('sprints', { boardId }).then(({ sprints: list }) => {
      const wantId = deepLinkRef.current?.sprintId;
      if (wantId && !list.some((s) => s.id === wantId)) {
        const extra = jiraSprint?.id === wantId
          ? [{ id: jiraSprint.id, name: jiraSprint.name, state: jiraSprint.state }]
          : [];
        setSprints([...extra, ...list]);
        return;
      }
      setSprints(list);
      const pick = (wantId && list.find((s) => s.id === wantId)) || list.find((s) => s.state === 'active') || list.find((s) => s.state === 'closed') || list[0];
      if (pick) setSprintId(pick.id);
      else {
        setJiraSprint(null);
        activateSample('This board has no started sprints yet — showing the built-in sample sprint.');
        report('sprint', true, 'sample fallback: board has no started sprints');
      }
    }).catch((e) => {
      activateSample(`Could not load sprints for this board (${e.message}) — showing the built-in sample sprint.`);
      report('sprint', false, e.message);
    });
  }, [boardId]);

  useEffect(() => {
    if (!sprintId) return;
    setStatus('loading');
    call('sprint', { sprintId }).then(({ sprint: s }) => {
      applyJiraSprint(s);
      const origin = Number(s?.originBoardId);
      if (Number.isInteger(origin) && origin > 0) {
        setBoardId((prev) => (prev === origin ? prev : origin));
      } else {
        setBoardId((prev) => prev || (boards[0]?.id ?? null));
      }
    }).catch((e) => {
      activateSample(`Could not load sprint (${e.message}) — showing the built-in sample sprint.`);
      report('sprint', false, e.message);
    });
  }, [sprintId]);

  const tl = useMemo(() => sprint && buildTimeline(sprint), [sprint]);
  const clock = useMemo(() => {
    const c = createClock(DURATION);
    const dl = parseDeepLink({ search: location.search, hash: location.hash });
    if (dl.at !== null && dl.at > 0) c.seek(dl.at);
    return c;
  }, []);
  const [mode, setMode] = useState('film');
  const [ui, setUi] = useState({ t: 0, playing: true });
  const [hover, setHover] = useState(null);
  const [touched, setTouched] = useState(null);
  const [pinnedIssues, setPinnedIssues] = useState([]);
  const [lushFilter, setLushFilter] = useState({ kind: 'all', assignee: null });
  const [lushDrawerOpen, setLushDrawerOpen] = useState(false);
  const lushApiRef = useRef(null);
  const pausedByTouchRef = useRef(false);
  const [viewportW, setViewportW] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1280));
  useEffect(() => {
    const onResize = () => setViewportW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const isPhone = viewportW < 640;
  const [muted, setMuted] = useState(true);
  const [interactHint, setInteractHint] = useState('');
  const [plateHold, setPlateHold] = useState(null);
  const [looneyRideActive, setLooneyRideActive] = useState(false);
  const plateApiRef = useRef(null);
  const [subtitle, setSubtitle] = useState(null);
  const [phaseLegend, setPhaseLegend] = useState(null);
  const clearPhaseLegend = useCallback(() => setPhaseLegend(null), []);
  const soundDuckRef = useRef(null);
  const soundApiRef = useRef(null);
  const galleryApiRef = useRef(null);
  const [reticlePos, setReticlePos] = useState(null);
  const voice = useMemo(() => createVoice({
    muted: true,
    onSubtitle: setSubtitle,
    onDuckChange: (d) => soundDuckRef.current?.(d),
  }), []);
  useEffect(() => { voice.setMuted(muted); }, [voice, muted]);
  useEffect(() => () => voice.dispose(), [voice]);
  const annotationBridge = useRef(null);
  // Annotation corner readouts: real sprint numbers only (annotations v2).
  const annHud = useMemo(() => {
    if (!tl?.sprint) return null;
    const a = Date.parse(tl.sprint.start), b = Date.parse(tl.sprint.end);
    const days = Number.isFinite(a) && Number.isFinite(b) && b > a ? Math.max(1, Math.round((b - a) / 864e5)) : 10;
    const done = tl.done?.length ?? 0, open = tl.open?.length ?? 0;
    return { sprintName: tl.sprint.name || 'sprint', done, open, total: done + open, days };
  }, [tl]);
  const { useCard, showHands, bypassOpening, showDebug } = useMemo(() => {
    const q = new URLSearchParams(location.search);
    const dl = parseDeepLink({ search: location.search, hash: location.hash });
    return {
      useCard: q.get('card') === '1',
      showHands: q.get('hands') !== '0', // Task 20: hands ON by default
      bypassOpening: q.get('skipOpening') === '1' || dl.freeze,
      showDebug: q.get('debug') === '1',
    };
  }, []);
  const [chromeVisible, setChromeVisible] = useState(true);
  const chromeTimerRef = useRef(null);
  const wakeChrome = useCallback(() => {
    setChromeVisible(true);
    if (chromeTimerRef.current) clearTimeout(chromeTimerRef.current);
    chromeTimerRef.current = setTimeout(() => setChromeVisible(false), 3000);
  }, []);
  useEffect(() => () => { if (chromeTimerRef.current) clearTimeout(chromeTimerRef.current); }, []);
  const openingRef = useRef(null);
  const [openingSnap, setOpeningSnap] = useState(null);
  const endingRef = useRef(null);
  const [endingSnap, setEndingSnap] = useState(null);
  const lastTouchOriginRef = useRef({ u: RETICLE_ANCHOR.u, v: RETICLE_ANCHOR.v });
  if (!openingRef.current) {
    let seenBefore = false;
    try { seenBefore = Boolean(window.localStorage?.getItem(OPENING_SEEN_KEY)); } catch { /* ignore */ }
    openingRef.current = createOpening({
      bypass: bypassOpening,
      seenBefore,
      walkVideo: true,
      waitEnter: true,
      flood: PLATE_MODE,
      onPhase: (snap) => setOpeningSnap(snap),
      onVoice: (id) => voice.play(id, { look: LEGACY_WORLDS ? LOOK.PENCIL : LOOK.LUSH, interrupt: id === 'intro-touch' }), // the touch cuts off the musing before it
      onEruptAudio: () => {
        soundApiRef.current?.unlock();
        soundApiRef.current?.playEruption(LEGACY_WORLDS ? LOOK.PENCIL : LOOK.LUSH);
      },
      onComplete: () => {
        try { window.localStorage?.setItem(OPENING_SEEN_KEY, '1'); } catch { /* ignore */ }
        clock.seek(0);
        clock.play();
      },
    });
  }
  if (!endingRef.current) {
    endingRef.current = createEnding({
      retro: true, // end-of-film action panel before the gallery bookend (#7761764562)
      onPhase: (snap) => setEndingSnap(snap),
      onVoice: (id) => voice.play(id, { look: LOOK.DAWN, interrupt: true }),
      onSilence: (active) => soundApiRef.current?.setSilence?.(active),
    });
  }
  const currentOpening = openingSnap || openingRef.current.getState();
  const currentEnding = endingSnap || endingRef.current.getState();
  const dismissTouchedOnly = useCallback(() => {
    pausedByTouchRef.current = false;
    setTouched(null);
  }, []);
  const clearTouched = useCallback(() => {
    setTouched(null);
    if (plateHold) {
      plateApiRef.current?.resumeHold?.();
    }
    if (pausedByTouchRef.current) {
      pausedByTouchRef.current = false;
      clock.play();
    }
  }, [clock, plateHold]);
  const handleTouch = useCallback((payload) => {
    setTouched(payload);
    if (payload && !payload.empty && payload.issue && payload.look === LOOK.LUSH && !useCard && !payload.soft && (payload.forcePause || clock.playing)) {
      pausedByTouchRef.current = true;
      clock.pause();
    }
  }, [clock, useCard]);
  // A flower beside the path shows its issue without stopping the ride: the card leaves by itself unless it is being used.
  useEffect(() => {
    if (!touched?.soft) return undefined;
    const id = setInterval(() => {
      const card = document.querySelector('[data-issue-card]');
      if (performance.now() - touched.at > 5200 && !card?.matches(':hover, :focus-within')) dismissTouchedOnly();
    }, 300);
    return () => clearInterval(id);
  }, [touched, dismissTouchedOnly]);
  useEffect(() => {
    setLushFilter({ kind: 'all', assignee: null });
    setLushDrawerOpen(false);
  }, [sprint]);
  const lushEntries = useMemo(() => {
    if (!tl?.sprint) return [];
    const pools = issuePools(tl.sprint);
    return pools.entriesForPods ? pools.entriesForPods(LOOK.LUSH) : (partitionSprintIssues(tl.sprint)[LOOK.LUSH] || []);
  }, [tl]);
  const lushAssignees = useMemo(() => getLushAssignees(lushEntries), [lushEntries]);
  const lushBugCount = useMemo(() => countLushBugs(lushEntries), [lushEntries]);
  const lushMatchCount = useMemo(() => lushEntries.filter((e) => matchesLushFilter(e?.issue, lushFilter)).length, [lushEntries, lushFilter]);
  const handleNextLushIssue = useCallback(() => {
    wakeChrome();
    if (mode === 'explore') setMode('film');
    lushApiRef.current?.stepNextIssue?.(lushFilter, touched?.issue?.key || null);
  }, [wakeChrome, mode, lushFilter, touched?.issue?.key]);
  const handleSelectLushIssue = useCallback((key) => {
    wakeChrome();
    if (mode === 'explore') setMode('film');
    lushApiRef.current?.focusIssueByKey?.(key);
  }, [wakeChrome, mode]);
  const issueActionApi = useMemo(() => (inForge && !usingSample ? {
    isLive: true,
    addComment: (issueKey, text) => call('addIssueComment', { issueKey, text }),
    setFlagged: (issueKey, flagged) => call('setIssueFlagged', { issueKey, flagged }),
  } : {
    isLive: false,
    addComment: async (issueKey, text) => ({ ok: true, dryRun: true, issueKey, text }),
    setFlagged: async (issueKey, flagged) => ({ ok: true, dryRun: true, issueKey, flagged }),
  }), [usingSample]); // eslint-disable-line react-hooks/exhaustive-deps
  const togglePinIssue = useCallback((issue, why) => {
    const key = String(issue?.key || '').trim().toUpperCase();
    if (!key) return;
    setPinnedIssues((prev) => {
      const exists = prev.some((p) => String(p.issue?.key || '').trim().toUpperCase() === key);
      if (exists) return prev.filter((p) => String(p.issue?.key || '').trim().toUpperCase() !== key);
      return [...prev, { issue, why: why || '', at: Math.round(clock.t) }];
    });
  }, [clock]);
  const looneyEntries = useMemo(() => (tl?.sprint ? partitionSprintIssues(tl.sprint)[LOOK.LOONEY] || [] : []), [tl]);
  const handleLooneyChipSelect = useCallback((payload) => {
    if (!payload) return;
    soundApiRef.current?.playTouch?.(LOOK.LOONEY);
    setTouched(payload);
    voice.playTouch({ issue: payload.issue, why: payload.why, look: LOOK.LOONEY, empty: false });
    report('touch', true, `looney-chip -> ${payload.issue.key}`);
  }, [voice, report]);
  useEffect(() => {
    if (!looneyRideActive) {
      setHover((h) => (h && looneyEntries.some((e) => e.issue.key === h.key) ? null : h));
    }
  }, [looneyRideActive, looneyEntries]);
  // Render loop off until every shader is compiled. Held in state: a hard-coded prop would be re-applied on
  // every re-render (the HUD re-renders 10x a second) and switch rendering straight back off.
  const [frameloop, setFrameloop] = useState('never');
  useEffect(() => {
    if (!tl) return;
    const dl = deepLinkRef.current || parseDeepLink({ search: location.search, hash: location.hash });
    const at = dl.at !== null ? Math.min(tl.duration, Math.max(0, dl.at)) : 0;
    clock.duration = tl.duration; clock.seek(at); setMode('film');
    if (dl.at !== null && dl.freeze && openingRef.current && !openingRef.current.getState().isLive) {
      setOpeningSnap(openingRef.current.skip());
    }
    if (dl.freeze || !openingRef.current.getState().isLive) clock.pause(); else clock.play();
    const jumpTo = (sec) => {
      const target = Math.min(tl.duration, Math.max(0, Number(sec) || 0));
      dismissTouchedOnly();
      if (openingRef.current && !openingRef.current.getState().isLive) setOpeningSnap(openingRef.current.skip());
      if (endingRef.current?.getState().active) setEndingSnap(endingRef.current.reset());
      setMode('film');
      clock.seek(target);
      clock.play();
    };
    window.__sf = { duration: tl.duration, beats: tl.beats, looks: tl.looks, jumpTo }; // read by tools/shots & deep links
  }, [tl]);

  // Honour live ?at=N / #at=N timestamp deep-link navigation (e.g. clicking a Rovo link while open).
  useEffect(() => {
    const onNav = () => {
      const dl = parseDeepLink({ search: location.search, hash: location.hash });
      if (dl.scale !== null) setRenderScaleOverride(dl.scale);
      if (dl.at !== null) {
        deepLinkRef.current = dl;
        dismissTouchedOnly();
        if (openingRef.current && !openingRef.current.getState().isLive) setOpeningSnap(openingRef.current.skip());
        setMode('film');
        clock.seek(Math.min(clock.duration, Math.max(0, dl.at)));
        if (dl.freeze) clock.pause(); else clock.play();
      }
    };
    window.addEventListener('hashchange', onNav);
    window.addEventListener('popstate', onNav);
    return () => {
      window.removeEventListener('hashchange', onNav);
      window.removeEventListener('popstate', onNav);
    };
  }, [clock]);
  const walkLabel = useMemo(() => (tl?.sprint ? walkCardLabel(tl.sprint, annHud?.done ?? 0, annHud?.total ?? 0) : null), [tl, annHud]);
  const handleWalkEnded = useCallback((played) => {
    const snap = openingRef.current.walkEnded(played);
    if (!snap.showLoading) setFrameloop('always');
    setOpeningSnap(snap);
  }, []);
  // The click that opens the gallery door also lets the browser play sound, so the walk's footsteps are heard.
  // On ?at=N deep links (suppressWalk), this single click is the browser autoplay gesture: skip straight to N with sound + video.
  const handleEnter = useCallback(() => {
    window.__sfAudio?.resume?.();
    soundApiRef.current?.unlock();
    voice.setMuted(false);
    setMuted(false);
    const dl = deepLinkRef.current;
    if (dl && dl.at !== null) {
      enteredDeepLinkRef.current = true;
      const skipped = openingRef.current.skip();
      if (skipped.isLive) {
        setFrameloop('always');
        setOpeningSnap(skipped);
        const target = Math.min(clock.duration, Math.max(0, dl.at));
        clock.seek(target);
        if (dl.freeze) clock.pause(); else clock.play();
      }
      return;
    }
    setOpeningSnap(openingRef.current.enter());
  }, [voice, clock]);
  // Any way out of loading (walk ended, skip, keyboard) starts drawing: skipping the walk-in left the canvas frozen.
  useEffect(() => { if (openingSnap && !openingSnap.showLoading) setFrameloop('always'); }, [openingSnap?.showLoading]);
  const [finaleShot, setFinaleShot] = useState(null);
  const handleFinaleShot = useCallback((url) => setFinaleShot((old) => { if (old) URL.revokeObjectURL(old); return url; }), []);
  const handleStageReady = useCallback(() => {
    const snap = openingRef.current.markReady();
    const dl = deepLinkRef.current;
    if (dl && dl.at !== null && (dl.freeze || enteredDeepLinkRef.current)) {
      const skipped = openingRef.current.skip();
      setFrameloop('always');
      setOpeningSnap(skipped);
      const target = Math.min(clock.duration, Math.max(0, dl.at));
      clock.seek(target);
      if (dl.freeze) clock.pause(); else clock.play();
      return;
    }
    setFrameloop(snap.showLoading ? 'never' : 'always'); // nothing to draw behind the gallery door or the walk-in video
    setOpeningSnap(snap);
  }, [clock]);
  const handleOpeningTouchClick = useCallback((clientX, clientY, rect) => {
    window.__sfAudio?.resume?.();
    soundApiRef.current?.unlock();
    // Unmute voice synchronously BEFORE triggerTouch() so "Wait—it's moving." (intro-touch.mp3) always plays!
    voice.setMuted(false);
    setMuted(false);
    const uv = galleryApiRef.current?.pickUV?.(clientX, clientY, rect) || { u: RETICLE_ANCHOR.u, v: RETICLE_ANCHOR.v };
    lastTouchOriginRef.current = uv;
    setOpeningSnap(openingRef.current.triggerTouch(uv.u, uv.v));
  }, [voice]);
  const handleOpeningSkip = useCallback(() => {
    window.__sfAudio?.resume?.();
    soundApiRef.current?.unlock();
    setOpeningSnap(openingRef.current.skip());
  }, []);
  const handleEndingReplay = useCallback(() => {
    window.__sfAudio?.resume?.();
    setTouched(null);
    setEndingSnap(endingRef.current.reset());
    setMode('film');
    clock.pause();
    clock.seek(0);
    setOpeningSnap(openingRef.current.replay());
  }, [clock]);
  // "The retro that acts": story.js's fact-based action items, from the same sprint the film plays.
  // Absolute film links (site + project page), so the "Revisit" links work inside the Jira issues and the Confluence page.
  const effectiveBoardId = sprint?.originBoardId || boardId;
  const retroProjectKey = siteCtx.projectKey || boards.find((b) => b.id === effectiveBoardId)?.project || (sprint?.issues?.[0]?.key?.match(/^([A-Z][A-Z0-9_]+)-\d+$/i)?.[1]?.toUpperCase() || null);
  const retroStory = useMemo(() => {
    try { return tl?.sprint ? sprintStory(tl.sprint, { siteUrl: siteCtx.siteUrl, projectKey: retroProjectKey, appId: siteCtx.appId, environmentId: siteCtx.environmentId, plateMode: PLATE_MODE }).retro : null; } catch { return null; }
  }, [tl, siteCtx.siteUrl, siteCtx.appId, siteCtx.environmentId, retroProjectKey]);
  // Real Jira/Confluence writes only inside Forge on a real sprint; otherwise the panel dry-runs.
  const retroApi = useMemo(() => (inForge && !usingSample ? {
    createRetroActions: (p) => call('createRetroActions', p),
    retroSpaces: (p) => call('retroSpaces', p),
    publishRetroPage: (p) => call('publishRetroPage', { siteUrl: siteCtx.siteUrl, ...p }),
  } : null), [usingSample, siteCtx.siteUrl]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleOpenExternalUrl = useCallback((url) => {
    if (!url) return;
    if (inForge) bridge().then(({ router }) => router.open(url));
    else window.open(url, '_blank', 'noopener,noreferrer');
  }, []);
  const handleRetroContinue = useCallback(() => setEndingSnap(endingRef.current.continueFromRetro()), []);
  // QA shortcut (?retroPanel=1): open the end-of-film action panel once the film is ready, without playing it through.
  // Waits for the stage to be ready, so "preparing the worlds…" never draws through the panel (atelier #7775556698).
  useEffect(() => {
    if (!tl || !checks.compile || typeof window === 'undefined' || !new URLSearchParams(window.location.search).has('retroPanel')) return undefined;
    const id = setTimeout(() => { clock.pause(); setEndingSnap(endingRef.current.start(lastTouchOriginRef.current)); }, 1500);
    return () => clearTimeout(id);
  }, [tl, clock, checks.compile]);
  const handleEndingExplore = useCallback(() => {
    setEndingSnap(endingRef.current.reset());
    clock.pause();
    setMode('explore');
  }, [clock]);
  const wrap = useRef(null);

  // The clock lives outside React; the HUD samples it at 10 Hz.
  // When the film finishes at the cathedral, trigger the Task 20b gallery bookend ending (1.5s blackout -> gallery return).
  useEffect(() => {
    const id = setInterval(() => setUi({ t: clock.t, playing: clock.playing }), 100);
    const off = clock.on((e) => {
      if (e === 'end') {
        setTouched(null);
        setEndingSnap(endingRef.current.start(lastTouchOriginRef.current));
      }
    });
    return () => { clearInterval(id); off(); };
  }, [clock]);

  const toggle = () => {
    window.__sfAudio?.resume();
    if (openingRef.current?.getState().canSkip) { handleOpeningSkip(); return; }
    if (endingRef.current?.getState().isRetro) return; // the action panel waits for its own "continue"
    if (endingRef.current?.getState().active) { handleEndingReplay(); return; }
    if (plateHold && mode === 'film') { // a Jira pause: play = Resume (owner 2026-12-22: keys for play/pause)
      plateApiRef.current?.resumeHold();
      clearTouched();
      if (!clock.playing) clock.play();
      return;
    }
    if (!clock.playing && stormMirageRef.current.pausedOnce && !stormCardDismissed && beat?.id === LOOK.STORM) {
      stormMirageRef.current.dismissed = true;
      setStormCardDismissed(true);
    }
    if (mode === 'explore') { setMode('film'); clock.play(); } else if (clock.playing) clock.pause(); else clock.play();
  };
  const pick = (issue) => {
    if (!issue) return;
    if (sprint?.source === 'demo') {
      report('click', true, `sample issue ${issue.key} (not in Jira)`);
      return;
    }
    report('click', true, `open -> ${issue.key}`);
    if (inForge) bridge().then(({ router }) => router.open(`/browse/${issue.key}`));
  };
  const fullscreen = () => wrap.current?.requestFullscreen?.().catch((e) => report('fullscreen', false, e.message));

  useEffect(() => {
    const key = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
      if (e.code === 'Space' || (e.key || '').toLowerCase() === 'k') {
        e.preventDefault();
        if (openingRef.current?.getState().canSkip) {
          handleOpeningSkip();
        } else {
          toggle();
        }
        return;
      }
      const k = (e.key || '').toLowerCase();
      if (k === 'f') {
        fullscreen();
        return;
      }
      if (k === 'm') {
        window.__sfAudio?.resume();
        setMuted((m) => !m);
        return;
      }
      if (k === 'n' && openingRef.current?.getState().isLive && !endingRef.current?.getState().active) {
        const curBeat = tl ? [...tl.beats].reverse().find((b) => b.t <= clock.t) : null;
        if (curBeat?.id === LOOK.LUSH) {
          e.preventDefault();
          handleNextLushIssue();
          return;
        }
      }
      if (/^[1-9]$/.test(e.key) && Number(e.key) <= (tl?.beats?.length || 0)) {
        const idx = Math.min(tl.beats.length - 1, Math.max(0, Number(e.key) - 1));
        const targetBeat = tl.beats[idx];
        if (targetBeat) {
          if (openingRef.current && !openingRef.current.getState().isLive) handleOpeningSkip();
          if (endingRef.current?.getState().active) setEndingSnap(endingRef.current.reset());
          if (mode === 'explore') setMode('film');
          dismissTouchedOnly();
          clock.seek(Math.min(clock.duration, targetBeat.t + 0.05));
          wakeChrome();
        }
      }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  });

  const beat = tl ? [...tl.beats].reverse().find((b) => b.t <= ui.t) : null;
  const stormMirageRef = useRef({ pausedOnce: false, dismissed: false });
  const [stormCardDismissed, setStormCardDismissed] = useState(false);
  const stormBlocked = useMemo(() => getStormBlockedItems(tl?.sprint), [tl]);
  const finaleShipped = useMemo(() => getFinaleShippedSummary(tl?.sprint, 6), [tl]);
  const stormWinT0 = useMemo(() => {
    const w = tl?.looks?.find((l) => l.id === LOOK.STORM);
    return Number.isFinite(w?.t) ? w.t : 60.0;
  }, [tl]);
  const finaleWinT0 = useMemo(() => {
    const w = tl?.looks?.find((l) => l.id === LOOK.DAWN);
    return Number.isFinite(w?.t) ? w.t : 87.5;
  }, [tl]);
  const stormLocalT = beat?.id === LOOK.STORM ? Math.max(0, ui.t - stormWinT0) : -1;
  const finaleLocalT = beat?.id === LOOK.DAWN ? Math.max(0, ui.t - finaleWinT0) : -1;
  const stormCardState = useMemo(() => computeStormMirageCardState({
    stormLocalT,
    itemCount: stormBlocked.count,
  }), [stormLocalT, stormBlocked.count]);
  const finaleOverlay = useMemo(() => computeFinaleOverlayState({
    finaleLocalT,
    shippedCount: finaleShipped.shippedCount,
    leftBehindCount: finaleShipped.leftBehindCount,
  }), [finaleLocalT, finaleShipped.shippedCount, finaleShipped.leftBehindCount]);

  // Auto-pause once when the Storm mirage card opens with real blocked/flagged issues (#7929360644).
  // Empty sprint ("Nothing blocked this sprint") never pauses.
  useEffect(() => {
    const st = stormMirageRef.current;
    if (!stormCardState.visible) {
      if (st.pausedOnce || st.dismissed) {
        st.pausedOnce = false;
        st.dismissed = false;
        setStormCardDismissed(false);
      }
      return;
    }
    if (stormCardState.shouldAutoPause && !st.pausedOnce && !st.dismissed && clock.playing && currentOpening.isLive && !currentEnding.active) {
      st.pausedOnce = true;
      pausedByTouchRef.current = true;
      clock.pause();
    }
  }, [stormCardState.visible, stormCardState.shouldAutoPause, clock, currentOpening.isLive, currentEnding.active]);

  const dismissStormCard = useCallback(() => {
    stormMirageRef.current.dismissed = true;
    setStormCardDismissed(true);
    if (pausedByTouchRef.current) {
      pausedByTouchRef.current = false;
      clock.play();
    }
  }, [clock]);

  // Dismiss any open card whenever the active world changes (including seeks or natural cuts, #7877489982).
  useEffect(() => {
    if (touched && beat && beat.id !== touched.look) {
      dismissTouchedOnly();
    }
    if (lushDrawerOpen && beat && beat.id !== LOOK.LUSH) {
      setLushDrawerOpen(false);
    }
  }, [touched, beat?.id, dismissTouchedOnly, lushDrawerOpen]);
  const lushPace = useMemo(() => {
    if (!tl?.sprint || !beat || beat.id !== LOOK.LUSH) return null;
    const lushIdx = tl.looks?.findIndex((l) => l.id === LOOK.LUSH) ?? -1;
    const lushStart = lushIdx >= 0 ? tl.looks[lushIdx].t : 0;
    const lushEnd = (lushIdx >= 0 && tl.looks[lushIdx + 1]) ? tl.looks[lushIdx + 1].t : 48;
    const dur = Math.max(1, lushEnd - lushStart);
    const p = Math.min(1, Math.max(0, (ui.t - lushStart) / dur));
    const days = annHud?.days || 10;
    const curDay = Math.max(1, Math.min(days, Math.round(1 + p * (days - 1))));
    const goal = String(tl.sprint.goal || '').trim();
    return {
      curDay,
      days,
      done: annHud?.done ?? 0,
      total: annHud?.total ?? 0,
      pct: Math.round(p * 100),
      goal: goal.length > 64 ? `${goal.slice(0, 61)}...` : goal,
    };
  }, [tl, beat, ui.t, annHud]);
  const totalDur = tl?.duration || DURATION;
  const paintPullAmt = tl && currentOpening.isLive && !currentEnding.active
    ? Math.min(1, Math.max(0, (ui.t - (totalDur - 1.25)) / 1.25))
    : 0;
  const controlsOpacity = !currentOpening.isLive || currentEnding.active
    ? 0
    : (chromeVisible || !ui.playing || mode === 'explore' ? 1 : 0);
  const ctrlBtn = {
    background: 'rgba(245, 240, 230, 0.10)',
    color: '#f3efe6',
    border: '1px solid rgba(255, 255, 255, 0.18)',
    borderRadius: 4,
    padding: '4px 10px',
    font: '11px/1.3 ui-monospace, monospace',
    letterSpacing: '0.04em',
    cursor: 'pointer',
  };
  const ctrlSelect = {
    ...ctrlBtn,
    background: 'rgba(18, 17, 16, 0.88)',
    padding: '4px 8px',
    maxWidth: 180,
  };

  const canvasDpr = useMemo(
    () => resolveCanvasDpr({ explicitScale: renderScaleOverride, autoDpr, quality }),
    [renderScaleOverride, autoDpr, quality],
  );

  return (
    <div
      onMouseMove={wakeChrome}
      onPointerDown={wakeChrome}
      style={{
        position: showDebug ? 'relative' : 'fixed',
        inset: showDebug ? undefined : 0,
        background: '#0d0c0b',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: showDebug ? 'auto' : 'hidden',
        font: '12px/1.4 ui-monospace, monospace',
        color: '#f3efe6',
      }}
    >
      <div
        ref={wrap}
        style={{
          position: 'relative',
          width: showDebug ? '100%' : 'min(100%, calc(100vh * 16 / 9))',
          height: showDebug ? undefined : 'min(100%, calc(100vw * 9 / 16))',
          maxWidth: '100%',
          maxHeight: showDebug ? undefined : '100vh',
          aspectRatio: '16 / 9',
          background: '#0d0c0b',
          overflow: 'hidden',
        }}
      >
        {tl && quality && (
          <Canvas flat frameloop={currentEnding.isRetro ? 'never' : frameloop} dpr={canvasDpr} camera={{ fov: 38, position: [-320, 24, -340], near: 1, far: 4000 }}
            gl={{ antialias: PLATE_MODE, powerPreference: 'high-performance' }}>
            <Stage key={tl.sprint.id ?? tl.sprint.name} onFinaleShot={handleFinaleShot} onReady={handleStageReady} tl={tl} clock={clock} mode={mode} quality={quality} renderScaleLocked={renderScaleOverride !== null} onAutoDpr={setAutoDpr} onHover={setHover} onPick={pick} onTouch={handleTouch} report={report} muted={muted} onMuteChange={setMuted} annotationBridge={useCard ? null : annotationBridge} touchedAt={touched?.at ?? null} voice={voice} soundDuckRef={soundDuckRef} soundApiRef={soundApiRef} galleryApiRef={galleryApiRef} onReticlePos={setReticlePos} openingRef={openingRef} onOpeningSnap={setOpeningSnap} endingRef={endingRef} onEndingSnap={setEndingSnap} onPhaseLegend={setPhaseLegend} onHintChange={setInteractHint} onPlateHoldChange={setPlateHold} plateApiRef={plateApiRef} onLooneyRideChange={setLooneyRideActive} lushFilter={lushFilter} lushApiRef={lushApiRef} />
            <Post tl={tl} clock={clock} quality={quality} />
            {/* mounted from the loading screen on, so its shader compiles there and never hitches the melt or the eyes opening */}
            {PLATE_MODE && ['loading', 'push_in', 'ready', 'touch_reach', 'touch_ripple', 'hands'].includes(currentOpening?.phase) && <WakePass />}
          </Canvas>
        )}
        {/* Ending transition uses cohesive GPU BrushSmearEffect in Stage.jsx into the 1.5s silent blackout (CSS spin removed) */}
        <OpeningOverlay opening={currentOpening} ending={currentEnding} reticlePos={reticlePos} onTouchClick={handleOpeningTouchClick} onSkip={handleOpeningSkip} onReplay={handleEndingReplay} onExplore={handleEndingExplore} onWalkEnded={handleWalkEnded} onEnter={handleEnter} walkLabel={walkLabel} muted={muted} suppressWalk={hasDeepLinkAt} />
        {currentEnding.isRetro && (
          <img alt="" aria-hidden="true" src={finaleShot || 'textures/finale-end.jpg'} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none' }} />
        )}
        {currentEnding.isRetro && (
          <RetroPanel retro={retroStory} sprintName={tl?.sprint?.name || ''} boardId={effectiveBoardId} sprintId={tl?.sprint?.id ?? sprintId} projectKey={retroProjectKey} api={retroApi} pinnedIssues={pinnedIssues} onOpenUrl={handleOpenExternalUrl} onContinue={handleRetroContinue} />
        )}
        {/* Looney scope-added issues: annotation tags tracked on the ride (looneyAnchors.js) replaced the yellow chips (owner 2026-12-16). */}
        {useCard
          ? <IssueCard key={touched?.at ?? 'empty'} touched={touched} onOpen={pick} onDone={clearTouched} />
          : <Annotations bridge={annotationBridge} touched={touched} onOpen={pick} onDone={clearTouched} showHands={showHands} subtitle={subtitle} subtitleTop={currentEnding.isRetro} opening={currentOpening} phaseLegend={phaseLegend} onLegendDone={clearPhaseLegend} legendTop={lushPace ? (isPhone ? 122 : 72) : 40} cardBottom={inForge ? 136 : 84} hud={annHud} pinnedIssues={pinnedIssues} onTogglePin={togglePinIssue} issueActionApi={issueActionApi} />}
        {!checks.compile && currentOpening.isLive && !currentEnding.active && (
          <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#e9e2d0', letterSpacing: '0.08em', pointerEvents: 'none' }}>
            preparing the worlds…
          </div>
        )}
        {currentOpening.isLive && !currentEnding.active && beat?.id === LOOK.STORM && stormCardState.visible && !stormCardDismissed && (
          <div
            data-storm-mirage-card="true"
            style={{
              position: 'absolute',
              right: isPhone ? 12 : 24,
              top: isPhone ? 52 : 56,
              width: isPhone ? 'calc(100% - 24px)' : 312,
              maxHeight: '52%',
              overflowY: 'auto',
              zIndex: 14,
              padding: '12px 14px',
              borderRadius: 12,
              background: 'rgba(13, 18, 28, 0.86)',
              border: '1px solid rgba(155, 195, 235, 0.28)',
              boxShadow: '0 10px 30px rgba(0, 0, 0, 0.45)',
              backdropFilter: 'blur(10px)',
              color: '#eef3f9',
              font: '12px/1.4 ui-monospace, monospace',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: stormBlocked.count ? 8 : 2 }}>
              <span style={{ fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#9fc5eb' }}>
                What went wrong
              </span>
              {stormBlocked.count > 0 && (
                <button
                  type="button"
                  onClick={dismissStormCard}
                  style={{
                    background: 'rgba(155, 195, 235, 0.14)',
                    color: '#e6f0fb',
                    border: '1px solid rgba(155, 195, 235, 0.34)',
                    borderRadius: 6,
                    padding: '2px 8px',
                    font: '10px/1.3 ui-monospace, monospace',
                    cursor: 'pointer',
                  }}
                >
                  Resume
                </button>
              )}
            </div>
            {stormBlocked.count === 0 ? (
              <div style={{ fontSize: 12, color: 'rgba(230, 240, 251, 0.78)' }}>
                No flagged blockers this sprint. Storm reflects the longest quiet stretch.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {stormBlocked.items.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => pick(item.issue)}
                    style={{
                      textAlign: 'left',
                      background: 'rgba(255, 255, 255, 0.04)',
                      border: '1px solid rgba(155, 195, 235, 0.18)',
                      borderRadius: 8,
                      padding: '7px 9px',
                      color: '#eef3f9',
                      font: 'inherit',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 2 }}>
                      <span style={{ fontWeight: 700, color: '#a8d1ff' }}>{item.key}</span>
                      <span style={{ fontSize: 10, color: '#ffbd88', whiteSpace: 'nowrap' }}>{item.why}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'rgba(238, 243, 249, 0.92)', marginBottom: 2 }}>
                      {item.summary}
                    </div>
                    <div style={{ fontSize: 10, color: 'rgba(238, 243, 249, 0.58)' }}>
                      {item.assignee}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {currentOpening.isLive && !currentEnding.active && finaleOverlay.tickActive && (
          <div
            data-finale-tick="true"
            style={{
              position: 'absolute',
              right: 28,
              top: 22,
              zIndex: 10,
              pointerEvents: 'none',
              opacity: finaleOverlay.tickOpacity,
              transition: 'opacity 140ms linear',
              color: '#ffefc8',
              textShadow: '0 2px 12px rgba(0, 0, 0, 0.85)',
              font: '500 14px/1.2 "Cormorant SC", Georgia, serif',
              letterSpacing: '0.12em',
            }}
          >
            {finaleOverlay.tickCount} shipped
          </div>
        )}
        {currentOpening.isLive && !currentEnding.active && finaleOverlay.arrivalActive && (
          <div
            data-finale-arrival="true"
            style={{
              position: 'absolute',
              right: isPhone ? 14 : 32,
              top: isPhone ? 44 : 76,
              zIndex: 10,
              pointerEvents: 'none',
              opacity: finaleOverlay.arrivalOpacity,
              transition: 'opacity 200ms ease',
              textAlign: 'right',
              color: '#fff3d4',
              textShadow: '0 2px 14px rgba(0, 0, 0, 0.9)',
            }}
          >
            <div style={{ font: '600 16px/1.2 "Cormorant SC", Georgia, serif', letterSpacing: '0.14em', marginBottom: 6 }}>
              {finaleShipped.shippedCount} shipped
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, font: '11px/1.35 ui-monospace, monospace', color: 'rgba(255, 241, 204, 0.82)', letterSpacing: '0.06em' }}>
              {finaleShipped.shippedKeys.map((k) => (
                <div key={k}>{k}</div>
              ))}
            </div>
          </div>
        )}
        {currentOpening.isLive && !currentEnding.active && finaleOverlay.leftBehindActive && (
          <div
            data-finale-left-behind="true"
            style={{
              position: 'absolute',
              right: 28,
              top: 22,
              zIndex: 10,
              pointerEvents: 'none',
              opacity: finaleOverlay.leftBehindOpacity,
              transition: 'opacity 200ms ease',
              color: 'rgba(214, 224, 238, 0.84)',
              textShadow: '0 2px 12px rgba(0, 0, 0, 0.9)',
              font: '500 13px/1.2 "Cormorant SC", Georgia, serif',
              letterSpacing: '0.12em',
            }}
          >
            {finaleShipped.leftBehindCount} left behind
          </div>
        )}
        {currentOpening.isLive && !currentEnding.active && (
          <div style={{ position: 'absolute', left: 14, ...(isPhone ? { right: 14 } : {}), top: 12, color: 'rgba(246, 241, 232, 0.84)', textShadow: '0 1px 6px rgba(0,0,0,0.75)', letterSpacing: '0.05em', fontSize: 11, pointerEvents: 'none', opacity: controlsOpacity > 0 || lushPace ? 0.95 : 0.48, transition: 'opacity 400ms ease' }}>
            <div>{usingSample && inForge ? 'SAMPLE SPRINT · ' : ''}{beat?.name}{sprint?.truncated ? ' · showing first 1000 issues' : ''}{hover ? ` · ${hover.key} ${hover.summary}` : ''}</div>
            {lushPace && (
              <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3, maxWidth: 360 }}>
                <div style={{ fontSize: 10, color: 'rgba(232, 244, 224, 0.82)', letterSpacing: '0.04em' }}>
                  Day {lushPace.curDay}/{lushPace.days} · {lushPace.done}/{lushPace.total} shipped{pinnedIssues.length ? ` · ${pinnedIssues.length} pinned` : ''}{lushPace.goal ? ` · ${lushPace.goal}` : ''}
                </div>
                <div style={{ height: 2, width: 180, background: 'rgba(255,255,255,0.18)', borderRadius: 2, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${lushPace.pct}%`, background: '#38f06c', transition: 'width 120ms linear' }} />
                </div>
              </div>
            )}
          </div>
        )}
        {currentOpening.isLive && !currentEnding.active && beat?.id === LOOK.LUSH && lushEntries.length > 0 && (
          <div
            style={{
              position: 'absolute',
              ...(isPhone
                ? {
                    left: 10,
                    right: 10,
                    top: (inForge && !bannerDismissed && (sampleReason || usingSample)) ? 126 : 68,
                    flexWrap: 'wrap',
                    gap: 4,
                    padding: '4px 6px',
                    borderRadius: 10,
                    font: '10px/1.2 ui-monospace, monospace',
                  }
                : {
                    right: 14,
                    top: (inForge && !bannerDismissed && (sampleReason || usingSample)) ? 68 : 12,
                    gap: 6,
                    padding: '5px 8px',
                    borderRadius: 999,
                    font: '11px/1.2 ui-monospace, monospace',
                  }),
              zIndex: 9,
              display: 'flex',
              alignItems: 'center',
              background: 'rgba(10, 16, 12, 0.78)',
              border: '1px solid rgba(255, 255, 255, 0.16)',
              backdropFilter: 'blur(8px)',
              letterSpacing: '0.03em',
            }}
          >
            <button
              type="button"
              onClick={() => setLushFilter({ kind: 'all', assignee: null })}
              style={{
                background: lushFilter.kind === 'all' ? 'rgba(56, 240, 108, 0.22)' : 'transparent',
                color: lushFilter.kind === 'all' ? '#38f06c' : 'rgba(243,239,230,0.82)',
                border: lushFilter.kind === 'all' ? '1px solid rgba(56, 240, 108, 0.55)' : '1px solid transparent',
                borderRadius: 999,
                padding: '3px 8px',
                font: 'inherit',
                cursor: 'pointer',
              }}
            >
              All ({lushEntries.length})
            </button>
            <button
              type="button"
              disabled={lushBugCount === 0}
              onClick={() => setLushFilter({ kind: 'bugs', assignee: null })}
              style={{
                background: lushFilter.kind === 'bugs' ? 'rgba(56, 240, 108, 0.22)' : 'transparent',
                color: lushBugCount === 0 ? 'rgba(243,239,230,0.34)' : (lushFilter.kind === 'bugs' ? '#38f06c' : 'rgba(243,239,230,0.82)'),
                border: lushFilter.kind === 'bugs' ? '1px solid rgba(56, 240, 108, 0.55)' : '1px solid transparent',
                borderRadius: 999,
                padding: '3px 8px',
                font: 'inherit',
                cursor: lushBugCount === 0 ? 'default' : 'pointer',
              }}
            >
              Bugs ({lushBugCount})
            </button>
            <select
              aria-label="Filter by assignee"
              disabled={lushAssignees.length === 0}
              value={lushFilter.kind === 'assignee' ? (lushFilter.assignee || '') : ''}
              onChange={(e) => {
                const v = e.target.value;
                setLushFilter(v ? { kind: 'assignee', assignee: v } : { kind: 'all', assignee: null });
              }}
              style={{
                background: lushFilter.kind === 'assignee' ? 'rgba(56, 240, 108, 0.16)' : 'rgba(18, 22, 18, 0.9)',
                color: lushAssignees.length === 0 ? 'rgba(243,239,230,0.34)' : (lushFilter.kind === 'assignee' ? '#38f06c' : '#f3efe6'),
                border: lushFilter.kind === 'assignee' ? '1px solid rgba(56, 240, 108, 0.55)' : '1px solid rgba(255,255,255,0.18)',
                borderRadius: 999,
                padding: '2px 8px',
                font: 'inherit',
                maxWidth: isPhone ? 120 : 140,
                cursor: lushAssignees.length === 0 ? 'default' : 'pointer',
              }}
            >
              <option value="">{lushAssignees.length ? 'Assignee' : 'Assignee (0)'}</option>
              {lushAssignees.map((a) => (
                <option key={a.name} value={a.name}>{a.name} ({a.count})</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setLushDrawerOpen((o) => !o)}
              title="Toggle Lush issues list"
              style={{
                background: lushDrawerOpen ? 'rgba(56, 240, 108, 0.22)' : 'transparent',
                color: lushDrawerOpen ? '#38f06c' : 'rgba(243,239,230,0.82)',
                border: lushDrawerOpen ? '1px solid rgba(56, 240, 108, 0.55)' : '1px solid rgba(255,255,255,0.18)',
                borderRadius: 999,
                padding: '3px 8px',
                font: 'inherit',
                cursor: 'pointer',
              }}
            >
              Issues
            </button>
            <button
              type="button"
              disabled={lushMatchCount === 0}
              onClick={handleNextLushIssue}
              title="Jump to next matching issue (N)"
              style={{
                background: lushMatchCount > 0 ? 'rgba(226, 168, 87, 0.18)' : 'transparent',
                color: lushMatchCount > 0 ? '#f6dfb2' : 'rgba(243,239,230,0.34)',
                border: '1px solid rgba(226, 168, 87, 0.45)',
                borderRadius: 999,
                padding: '3px 10px',
                font: 'inherit',
                cursor: lushMatchCount > 0 ? 'pointer' : 'default',
              }}
            >
              Next issue -&gt;
            </button>
          </div>
        )}
        {currentOpening.isLive && !currentEnding.active && beat?.id === LOOK.LUSH && (
          <LushDrawer
            open={lushDrawerOpen}
            onClose={() => setLushDrawerOpen(false)}
            entries={lushEntries}
            filter={lushFilter}
            onClearFilter={() => setLushFilter({ kind: 'all', assignee: null })}
            activeKey={touched?.issue?.key || null}
            pinnedKeys={pinnedIssues.map((p) => p?.issue?.key).filter(Boolean)}
            onSelectIssue={handleSelectLushIssue}
            isPhone={isPhone}
            topOffset={isPhone
              ? ((inForge && !bannerDismissed && (sampleReason || usingSample)) ? 196 : 138)
              : ((inForge && !bannerDismissed && (sampleReason || usingSample)) ? 112 : 56)}
          />
        )}
        {inForge && !bannerDismissed && (sampleReason || usingSample) && (
          <div
            role="status"
            style={{
              position: 'absolute',
              right: 14,
              top: 12,
              maxWidth: 420,
              padding: '8px 10px',
              background: 'rgba(14, 13, 12, 0.82)',
              backdropFilter: 'blur(8px)',
              color: '#f3efe6',
              border: '1px solid rgba(255, 255, 255, 0.16)',
              borderRadius: 6,
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              flexWrap: 'wrap',
              zIndex: 8,
            }}
          >
            <span style={{ flex: '1 1 220px' }}>{sampleReason || 'Viewing built-in sample sprint (DEMO Sprint 14).'}</span>
            {usingSample ? (
              jiraSprint && (
                <button style={ctrlBtn} onClick={() => { setSprint(jiraSprint); setUsingSample(false); setTouched(null); }}>
                  back to {jiraSprint.name}
                </button>
              )
            ) : (
              <button style={ctrlBtn} onClick={() => { activateSample('Previewing built-in sample sprint (DEMO Sprint 14) with the whole film.'); setTouched(null); }}>
                try sample sprint
              </button>
            )}
            <button style={{ ...ctrlBtn, padding: '2px 7px' }} onClick={() => setBannerDismissed(true)} aria-label="dismiss">×</button>
          </div>
        )}

        {plateHold && !touched?.issue && currentOpening.isLive && !currentEnding.active && (
          <div style={{ position: 'absolute', left: '50%', bottom: inForge ? 136 : 86, transform: 'translateX(-50%)', zIndex: 10 }}>
            <button
              type="button"
              onClick={() => { plateApiRef.current?.resumeHold(); clearTouched(); }}
              style={{
                background: 'rgba(14, 18, 16, 0.84)',
                color: '#f3efe6',
                border: '1px solid rgba(226, 168, 87, 0.55)',
                borderRadius: 999,
                padding: '7px 16px',
                font: '12px/1.2 ui-monospace, monospace',
                letterSpacing: '0.06em',
                cursor: 'pointer',
                backdropFilter: 'blur(8px)',
                boxShadow: '0 4px 18px rgba(0,0,0,0.45)',
              }}
            >
              {plateHold.label ? `${plateHold.label} · ` : ''}Continue →
            </button>
          </div>
        )}
        {/* Auto-hiding minimal theatre control bar (fades away after 3s idle for pure cinema) */}
        <div
          onMouseEnter={wakeChrome}
          style={{
            position: 'absolute',
            left: isPhone ? 8 : 16,
            right: isPhone ? 8 : 16,
            bottom: isPhone ? 10 : 14,
            zIndex: 9,
            padding: isPhone ? '6px 8px' : '8px 12px',
            borderRadius: 8,
            background: 'rgba(14, 13, 12, 0.72)',
            backdropFilter: 'blur(8px)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            opacity: controlsOpacity,
            pointerEvents: controlsOpacity > 0.05 ? 'auto' : 'none',
            transition: 'opacity 380ms ease',
          }}
        >
          {isPhone ? (
            <>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
                <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex', alignItems: 'center' }}>
                  <input
                    type="range"
                    min={0}
                    max={totalDur}
                    step={0.01}
                    value={ui.t}
                    style={{ width: '100%', accentColor: '#e2a857', cursor: 'pointer' }}
                    onChange={(e) => {
                      const nextT = +e.target.value;
                      dismissTouchedOnly();
                      if (openingRef.current?.getState().canSkip) handleOpeningSkip();
                      if (endingRef.current?.getState().active) setEndingSnap(endingRef.current.reset());
                      if (mode === 'explore') setMode('film');
                      plateApiRef.current?.resetHolds();
                      clock.seek(nextT);
                    }}
                  />
                  {tl?.beats.map((b) => (
                    <span key={b.t} title={b.name} style={{ position: 'absolute', left: `${(b.t / totalDur) * 100}%`, top: -4, width: 2, height: 6, background: '#e2a857', pointerEvents: 'none' }} />
                  ))}
                </div>
                <span style={{ minWidth: 40, textAlign: 'right', fontSize: 10, color: 'rgba(243,239,230,0.78)' }}>{ui.t.toFixed(1)}s</span>
              </div>
              <div style={{ display: 'flex', gap: 5, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <button style={{ ...ctrlBtn, padding: '4px 7px', fontSize: 10 }} onClick={toggle}>{mode === 'explore' ? 'resume' : ui.playing ? 'pause' : 'play'}</button>
                <button style={{ ...ctrlBtn, padding: '4px 7px', fontSize: 10 }} onClick={() => { window.__sfAudio?.resume(); setMuted((m) => !m); }}>{muted ? 'unmute' : 'mute'}</button>
                <button style={{ ...ctrlBtn, padding: '4px 7px', fontSize: 10 }} onClick={fullscreen}>fullscreen</button>
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button style={ctrlBtn} onClick={toggle}>{mode === 'explore' ? 'resume' : ui.playing ? 'pause' : 'play'}</button>
              <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
                <input
                  type="range"
                  min={0}
                  max={totalDur}
                  step={0.01}
                  value={ui.t}
                  style={{ width: '100%', accentColor: '#e2a857', cursor: 'pointer' }}
                  onChange={(e) => {
                    const nextT = +e.target.value;
                    dismissTouchedOnly();
                    if (openingRef.current?.getState().canSkip) handleOpeningSkip();
                    if (endingRef.current?.getState().active) setEndingSnap(endingRef.current.reset());
                    if (mode === 'explore') setMode('film');
                    plateApiRef.current?.resetHolds();
                    clock.seek(nextT);
                  }}
                />
                {tl?.beats.map((b) => (
                  <span key={b.t} title={b.name} style={{ position: 'absolute', left: `${(b.t / totalDur) * 100}%`, top: -4, width: 2, height: 6, background: '#e2a857', pointerEvents: 'none' }} />
                ))}
              </div>
              <span style={{ minWidth: 44, textAlign: 'right', color: 'rgba(243,239,230,0.78)' }}>{ui.t.toFixed(1)}s</span>
              <button style={ctrlBtn} onClick={() => { window.__sfAudio?.resume(); setMuted((m) => !m); }}>{muted ? 'unmute' : 'mute'}</button>
              <button style={ctrlBtn} onClick={fullscreen}>fullscreen</button>
            </div>
          )}
          <div style={{ textAlign: 'center', fontSize: 11, letterSpacing: '0.04em', color: 'rgba(248, 244, 234, 0.72)', pointerEvents: 'none', userSelect: 'none' }}>
            {mode === 'explore'
              ? 'Explore mode: drag to orbit · scroll to zoom · press E to return'
              : (interactHint || `space: play/pause · move: look · click: inspect · hold: brush · scroll: lean · 1–${tl?.beats?.length || 3}: worlds · f: fullscreen`)}
          </div>
          {inForge && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <select style={ctrlSelect} value={boardId ?? ''} onChange={(e) => { if (deepLinkRef.current) deepLinkRef.current.sprintId = null; setBoardId(+e.target.value); }} disabled={!boards.length}>
                {boards.map((b) => <option key={b.id} value={b.id}>{b.name}{b.project ? ` (${b.project})` : ''}</option>)}
              </select>
              <select style={ctrlSelect} value={sprintId ?? ''} onChange={(e) => { if (deepLinkRef.current) deepLinkRef.current.sprintId = null; setSprintId(+e.target.value); }} disabled={!sprints.length}>
                {sprints.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.state}</option>)}
              </select>
              <button
                style={ctrlBtn}
                onClick={() => {
                  setTouched(null);
                  if (usingSample && jiraSprint) {
                    setSprint(jiraSprint);
                    setUsingSample(false);
                  } else {
                    activateSample('Viewing built-in sample sprint (DEMO Sprint 14).');
                  }
                }}
              >
                {usingSample && jiraSprint ? `back to ${jiraSprint.name}` : 'sample sprint'}
              </button>
              {status !== 'ready' && <span style={{ color: 'rgba(243,239,230,0.65)' }}>{status}</span>}
            </div>
          )}
        </div>
      </div>

      {showDebug && (
        <div style={{ width: '100%', padding: 14, color: '#d8d2c6' }}>
          <div>{tl && `${tl.sprint.name}: ${tl.done.length} done, ${tl.open.length} open, storm ${tl.stormOn ? 'yes' : 'no'}`}</div>
          <table><tbody>
            {Object.values(checks).map((c) => (
              <tr key={c.check}><td style={{ paddingRight: 14 }}>{c.check}</td>
                <td style={{ color: c.ok ? '#3cc48c' : '#ff6b6b' }}>{c.ok ? 'PASS' : 'FAIL'}: {c.detail}</td></tr>
            ))}
          </tbody></table>
        </div>
      )}
    </div>
  );
}
