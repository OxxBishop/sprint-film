import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LOOK } from './film/style';
import { legendOpacity } from './film/legend';
import { CARD_STYLE, DEBUG_UI } from './film/flags';
import WorldIssueCard from './WorldIssueCard';

const DAY_MS = 864e5;
export const ANNOTATION_LIFETIME = 6000; // ms before fade completes
const RING_DURATION = 600; // ms concentric grab pulse
const BRACKET_DURATION = 2200; // ms corner-bracket screen bbox flash

// Per-world calibration styling: ONE bright signature accent colour per world for interaction marks
// and the issue key line; everything else is crisp white type with a 1 px dark outline/halo (no box).
export const WORLD_STYLE = {
  [LOOK.PENCIL]: {
    accent: '#2f2923',
    keyColor: '#26211c',
    text: '#2d2822',
    sub: '#4a4238',
    halo: 'rgba(248, 244, 234, 0.92)',
    lineHalo: 'rgba(248, 244, 234, 0.72)',
    stroke: 1.5,
    font: "'Bradley Hand', 'Segoe Print', 'Apple Chancery', Georgia, serif",
    italic: true,
    sketch: true,
    wobble: false,
    glow: false,
    label: 'planned item:',
  },
  [LOOK.LUSH]: {
    accent: '#38f06c',
    keyColor: '#38f06c',
    text: '#ffffff',
    sub: 'rgba(255, 255, 255, 0.90)',
    halo: 'rgba(6, 12, 8, 0.90)',
    lineHalo: 'rgba(6, 12, 8, 0.65)',
    stroke: 1.5,
    font: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    italic: false,
    sketch: false,
    wobble: false,
    glow: false,
    label: 'shipped item:',
  },
  [LOOK.STORM]: {
    accent: '#5ce8ff',
    keyColor: '#5ce8ff',
    text: '#ffffff',
    sub: 'rgba(242, 252, 255, 0.92)',
    halo: 'rgba(4, 10, 22, 0.92)',
    lineHalo: 'rgba(4, 10, 22, 0.65)',
    stroke: 1.5,
    font: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    italic: false,
    sketch: false,
    wobble: false,
    glow: true,
    label: 'issue status:',
  },
  [LOOK.LOONEY]: {
    accent: '#111111',
    keyColor: '#ff7a18',
    text: '#ffffff',
    sub: 'rgba(255, 255, 255, 0.94)',
    halo: 'rgba(10, 10, 10, 0.96)',
    lineHalo: 'rgba(255, 246, 220, 0.55)',
    stroke: 2.2,
    font: "'Trebuchet MS', system-ui, sans-serif",
    italic: false,
    sketch: false,
    wobble: true,
    glow: false,
    label: 'scope added:',
  },
  [LOOK.NIGHT]: {
    accent: '#ffd43b',
    keyColor: '#ffd43b',
    text: '#ffffff',
    sub: 'rgba(255, 254, 244, 0.92)',
    halo: 'rgba(6, 10, 24, 0.92)',
    lineHalo: 'rgba(6, 10, 24, 0.68)',
    stroke: 1.5,
    font: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    italic: false,
    sketch: false,
    wobble: false,
    glow: false,
    label: 'late crunch:',
  },
  [LOOK.DAWN]: {
    accent: '#fff2d9',
    keyColor: '#ffe3a8',
    text: '#ffffff',
    sub: 'rgba(255, 250, 240, 0.92)',
    halo: 'rgba(18, 12, 10, 0.88)',
    lineHalo: 'rgba(18, 12, 10, 0.60)',
    stroke: 1.5,
    font: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
    italic: false,
    sketch: false,
    wobble: false,
    glow: false,
    label: 'sprint shipped:',
  },
};

export function styleForLook(look) {
  return WORLD_STYLE[look] || WORLD_STYLE[LOOK.DAWN];
}

export function hexPoints(cx, cy, r, rotRad = 0) {
  let out = '';
  for (let i = 0; i < 6; i++) {
    const a = rotRad + (i * Math.PI) / 3;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    out += (i ? ' ' : '') + `${px.toFixed(1)},${py.toFixed(1)}`;
  }
  return out;
}

// Compute compact calibration-film copy: lowercase label line + concise value line + action.
// Supports honest empty-world captions when a phase had zero matching issues.
export function formatAnnotationCopy(issue, why, look, emptyInfo = null) {
  const st = styleForLook(look);
  if (emptyInfo) {
    return {
      empty: true,
      label: emptyInfo.label || st.label,
      key: emptyInfo.headline || 'calm passage',
      statusTag: emptyInfo.detail || 'no issues in this phase',
      value: `${emptyInfo.headline || 'calm passage'}`,
      summary: emptyInfo.detail || '',
    };
  }
  const key = issue?.key || 'ISSUE';
  let statusTag = why || (issue?.status === 'done' ? 'shipped' : 'in progress');

  if (issue?.blocked?.length) {
    let totalMs = 0;
    for (const span of issue.blocked) {
      const a = Date.parse(span?.[0]);
      const b = Date.parse(span?.[1]);
      if (Number.isFinite(a) && Number.isFinite(b) && b > a) totalMs += b - a;
    }
    const days = Math.max(1, Math.round(totalMs / DAY_MS));
    statusTag = totalMs > 0 ? `blocked +${days}d` : (why || 'blocked');
  } else if (typeof why === 'string') {
    statusTag = why
      .replace(/^shipped late, on day /i, 'late d')
      .replace(/^shipped on day /i, 'shipped d')
      .replace(/^added on day /i, 'added d')
      .replace(/^planned at the start$/i, 'planned d0')
      .replace(/^still not done$/i, 'in progress');
  }

  const label = issue?.blocked?.length ? 'issue status:' : st.label;
  const value = `${key}  ${statusTag}`;
  const summary = issue?.summary ? String(issue.summary).slice(0, 42) : '';
  return { label, key, statusTag, value, summary };
}

// Choose leader elbow and caption placement so the caption stays cleanly inside the viewport.
export function computeLeaderLayout(hx, hy, width, height) {
  const goLeft = hx > width * 0.62;
  const goDown = hy < height * 0.24;
  const dx = goLeft ? -1 : 1;
  const dy = goDown ? 1 : -1;
  const startX = hx + dx * 13;
  const startY = hy + dy * 7;
  const elbowX = hx + dx * 40;
  const elbowY = hy + dy * 30;
  const endX = elbowX + dx * 36;
  const endY = elbowY;
  const captionX = goLeft ? Math.max(12, endX - 236) : Math.min(Math.max(12, width - 248), endX + 8);
  const captionY = Math.min(Math.max(14, endY - 18), Math.max(14, height - 68));
  return { goLeft, startX, startY, elbowX, elbowY, endX, endY, captionX, captionY };
}

// Deterministic frame counter like /461332[55] from film clock t and elapsed ms.
export function formatFrameCode(filmTime = 0, frameCount = 0) {
  const base = 461000 + Math.floor(Math.max(0, filmTime) * 60) + (frameCount % 60);
  const sub = String(Math.floor(Math.abs(frameCount)) % 100).padStart(2, '0');
  return `/${base}[${sub}]`;
}

// ---------------------------------------------------------------------------------------------------------------
// Annotations v2 (owner 2026-12-16): closer to the reference clip. Tiny thin white type with no boxes or outline
// halos, a white hex reticle, a thin curved leader to a two-line caption, one gradient bar and a small elbow mark in
// the world's single accent colour, corner readouts carrying real sprint numbers, scattered x marks, and a faint
// key tag on every Jira-linked object in view.
// ---------------------------------------------------------------------------------------------------------------
export const ANN_FONT = "'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif";
export const ANN_SHADOW = '0 0 2px rgba(0, 0, 0, 0.55), 0 0 1px rgba(0, 0, 0, 0.35)';

// One accent per world (owner pick): the colour each world already uses for its key line.
export function accentForLook(look) {
  const st = styleForLook(look);
  return st.keyColor || st.accent;
}

// Type scale: the reference reads at ~15 px on 1080p; never below 11 px.
export function annScale(h) {
  return Math.max(0.86, Math.min(1.12, (h || 720) / 1080));
}

// Curved leader + caption + bar + elbow-mark layout for a target at (hx, hy) on a w x h view.
export function computeCurvedLeader(hx, hy, w, h) {
  const k = annScale(h);
  const goLeft = hx > w * 0.5;
  const dx = goLeft ? -1 : 1;
  const below = hy < h * 0.58;
  const dy = below ? 1 : -1;
  const L = Math.max(170, Math.min(370, w * 0.2));
  const sx = hx + dx * 15 * k;
  const sy = hy + dy * 6 * k;
  let ex = hx + dx * L;
  let ey = hy + dy * L * 0.27;
  const capW = 250 * k;
  ex = goLeft ? Math.max(ex, capW + 14) : Math.min(ex, w - capW - 14);
  ey = Math.min(Math.max(ey, 56 * k), h - 96 * k);
  const vx = ex - sx;
  const vy = ey - sy;
  const c1x = sx + vx * 0.34;
  const c1y = sy + vy * 0.38;
  const c2x = sx + vx * 0.69;
  const c2y = sy + vy * 0.78;
  const path = `M${sx.toFixed(1)} ${sy.toFixed(1)} C${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
  // Gradient bar: rides just off the leader on the side away from the caption, thin at the caption end.
  const at = (u, off) => ({ x: ex - vx * u, y: ey - vy * u - dy * off * k });
  const a0 = at(0.07, 38);
  const a1 = at(0.66, 12);
  const t0 = 4 * k;
  const t1 = 7 * k;
  const bar = `${a0.x.toFixed(1)},${(a0.y - t0).toFixed(1)} ${a1.x.toFixed(1)},${(a1.y - t1).toFixed(1)} ${a1.x.toFixed(1)},${(a1.y + t1).toFixed(1)} ${a0.x.toFixed(1)},${(a0.y + t0).toFixed(1)}`;
  const mark = `M${(ex - dx * 35 * k).toFixed(1)} ${(ey - dy * 22 * k).toFixed(1)} v${(-dy * 10 * k).toFixed(1)} h${(-dx * 70 * k).toFixed(1)}`;
  const capX = ex - dx * 5 * k;
  const capY = below ? ey + 7 * k : ey - 50 * k;
  return { goLeft, below, sx, sy, ex, ey, path, bar, barFrom: a0, barTo: a1, mark, capX, capY };
}

// Corner readouts from real sprint numbers (no invented data).
export function formatHudReadouts({ done = 0, open = 0, total = 0, sprintName = '', filmTime = 0, issueKey = '', wp = null } = {}) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const slug = String(sprintName || 'sprint').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sprint';
  const frame = String(Math.max(0, Math.floor(filmTime * 24)) % 10000).padStart(4, '0');
  const m = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(String(issueKey || ''));
  const issue = m ? `/${m[1].toLowerCase()}/[${m[2]}]` : '';
  const c = (v) => String(Math.round(Math.abs(Number(v) || 0)) % 1000).padStart(2, '0');
  const xyz = wp ? `x: [${c(wp[0])}] y: [${c(wp[1])}] z: [${c(wp[2])}]` : '';
  return { doneLine: `done +/-: ${done}`, openLine: `open +/-: ${open}`, flowLine: `flow +/- ${pct}`, sprintLine: `/${slug}/[${frame}]`, issueLine: issue, xyzLine: xyz };
}

// Scattered x marks across the frame (fractions of w, h), as in the reference.
const SCATTER_MARKS = [[0.26, 0.16], [0.615, 0.28], [0.36, 0.70], [0.812, 0.74], [0.885, 0.482]];
const RULER_Y = [0.11, 0.213, 0.315, 0.417, 0.519];
const MAX_TAGS = 8;

// Sparse deterministic "x" micro-crosshair offsets around a target point.
const CROSSHAIR_OFFSETS = [
  [-46, -28],
  [54, -34],
  [-38, 36],
  [44, 30],
  [78, -8],
];

// Right-edge calibration tick-ruler ticks (normalized Y in [0.18, 0.82]).
const RULER_TICKS = Array.from({ length: 25 }, (_, i) => ({
  u: 0.18 + (i / 24) * 0.64,
  major: i % 6 === 0,
}));

function formatCycleDays(issue) {
  const c = Date.parse(issue?.created);
  const r = Date.parse(issue?.resolved);
  if (!Number.isFinite(c) || !Number.isFinite(r) || r < c) return null;
  const days = (r - c) / DAY_MS;
  return days < 1 ? `${Math.max(1, Math.round(days * 24))}h` : `${days.toFixed(1)}d`;
}

export default function Annotations({ bridge, touched, onOpen, onDone, showHands = true, subtitle = null, opening = null, phaseLegend = null, onLegendDone = null, legendTop = 40, cardBottom = 84, cardStyle = CARD_STYLE, hud = null, subtitleTop = false, pinnedIssues = [], onTogglePin = null, issueActionApi = null }) {
  const [hoverOn, setHoverOn] = useState(false);
  const [size, setSize] = useState({ w: 1280, h: 720 });
  const [worldAnchor, setWorldAnchor] = useState(null);
  const lastWorldAnchorMsRef = useRef(0);
  const [actionMode, setActionMode] = useState(null); // null | 'comment' | 'flag'
  const [commentDraft, setCommentDraft] = useState('');
  const [flaggedOverride, setFlaggedOverride] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionNote, setActionNote] = useState(null);
  const activeIssueKey = touched?.issue?.key || '';
  useEffect(() => {
    setActionMode(null);
    setCommentDraft('');
    setFlaggedOverride(null);
    setActionBusy(false);
    setActionNote(null);
  }, [activeIssueKey]);
  const useWorldCard = Boolean(cardStyle && touched && !touched.empty);
  const isLushRich = Boolean(!useWorldCard && touched && !touched.empty && touched.issue && touched.look === LOOK.LUSH);
  const isLushRichRef = useRef(false);
  isLushRichRef.current = isLushRich;
  const isPinned = useMemo(() => {
    const k = String(touched?.issue?.key || '').toUpperCase();
    if (!k) return false;
    return pinnedIssues.some((p) => String((p?.issue || p)?.key || '').toUpperCase() === k);
  }, [pinnedIssues, touched]);
  const holdRef = useRef(false);
  const frameRef = useRef(0);
  const offscreenAtRef = useRef(0);

  // Imperative DOM/SVG refs for zero-React-re-render 60 fps 3D tracking.
  const rootRef = useRef(null);
  const activeGroupRef = useRef(null);
  const hexRef = useRef(null);
  const pipRef = useRef(null);
  const ringRefs = [useRef(null), useRef(null), useRef(null)];
  const bracketGroupRef = useRef(null);
  const bracketPathRef = useRef(null);
  const arrowPathRef = useRef(null);
  const leaderHaloRef = useRef(null);
  const leaderRef = useRef(null);
  const captionRef = useRef(null);
  const crossRefs = [useRef(null), useRef(null), useRef(null), useRef(null), useRef(null)];
  const arcRefs = [useRef(null), useRef(null), useRef(null)];
  const nodeRefs = [useRef(null), useRef(null), useRef(null)];
  const nodeLabelRefs = [useRef(null), useRef(null), useRef(null)];
  const tipOuterRefs = [
    useRef(null), useRef(null), useRef(null), useRef(null), useRef(null),
    useRef(null), useRef(null), useRef(null), useRef(null), useRef(null),
  ];
  const tipInnerRefs = [
    useRef(null), useRef(null), useRef(null), useRef(null), useRef(null),
    useRef(null), useRef(null), useRef(null), useRef(null), useRef(null),
  ];
  const hoverGroupRef = useRef(null);
  const hoverRingRef = useRef(null);
  const hoverTickRef = useRef(null);
  const hoverPipRef = useRef(null);
  const podGlowRef = useRef(null);
  const holdPulseRefs = [
    useRef(null), useRef(null), useRef(null), useRef(null),
    useRef(null), useRef(null), useRef(null), useRef(null),
    useRef(null), useRef(null), useRef(null), useRef(null),
  ];
  const brushRingRefs = [
    useRef(null), useRef(null), useRef(null), useRef(null),
    useRef(null), useRef(null), useRef(null), useRef(null),
  ];
  const rulerCaretRef = useRef(null);
  const counterRef = useRef(null);
  const legendRef = useRef(null);
  const hoverPreviewRef = useRef(null);
  const hoverKeyRef = useRef(null);
  const hoverStatusRef = useRef(null);
  const hoverSummaryRef = useRef(null);
  // v2 refs
  const barRef = useRef(null);
  const barGradRef = useRef(null);
  const markRef = useRef(null);
  const hudRef = useRef(null);
  const hudXyzRef = useRef(null);
  const hudSprintRef = useRef(null);
  const hudDotsRef = useRef(null);
  const tagRefs = useRef([]);
  const tagSlotKeys = useRef(new Array(MAX_TAGS).fill(null));

  const calActive = Boolean(opening?.showCalibration);
  const style = useMemo(() => styleForLook(touched?.look ?? (calActive ? LOOK.LUSH : undefined)), [touched?.look, calActive]);
  const subStyle = useMemo(() => styleForLook(subtitle?.look), [subtitle?.look]);
  const legendStyle = useMemo(() => styleForLook(phaseLegend?.look), [phaseLegend?.look]);
  const copy = useMemo(
    () => (touched ? formatAnnotationCopy(touched.issue, touched.why, touched.look, touched.empty ? touched.emptyInfo : null) : null),
    [touched],
  );

  // Track container dimensions for right-edge tick-ruler and layout clamping.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setSize({ w: r.width, h: r.height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    offscreenAtRef.current = 0;
    holdRef.current = false;
  }, [touched?.at]);

  // Smooth fade-in and fade-out for the minimal phase legend (first entry per world).
  useEffect(() => {
    if (!phaseLegend) return undefined;
    let raf = 0;
    const step = () => {
      const now = Date.now();
      const op = legendOpacity(phaseLegend, now);
      if (legendRef.current) legendRef.current.style.opacity = op.toFixed(3);
      if (now - phaseLegend.at >= phaseLegend.durationMs) {
        onLegendDone?.();
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [phaseLegend, onLegendDone]);

  // Register per-frame imperative updater on the shared Stage bridge.
  useEffect(() => {
    if (!bridge) return undefined;
    bridge.current = {
      onFrame(snap) {
        const now = snap.now;
        const w = snap.width || size.w || 1280;
        const h = snap.height || size.h || 720;
        frameRef.current++;

        // 1. Hover feedback:
        //    - Reachable Lush pod (`hv.isBud`): soft diegetic feathered glow in the pod's glow colour (NO hard ring / UI outline, #7230172950).
        //    - Other Jira-linked landmarks: whisper-thin warm ivory hairline ring (1 px, 35% opacity).
        const hv = snap.hover;
        if (hv && hv.visible && hv.isBud) {
          if (hoverGroupRef.current) hoverGroupRef.current.style.opacity = '0';
          if (podGlowRef.current) {
            const breathe = 0.42 + 0.14 * Math.sin(now * 0.0042);
            const r = Math.max(18, Math.min(54, hv.r || 28));
            podGlowRef.current.setAttribute('cx', hv.x.toFixed(1));
            podGlowRef.current.setAttribute('cy', hv.y.toFixed(1));
            podGlowRef.current.setAttribute('r', r.toFixed(1));
            podGlowRef.current.setAttribute('fill', hv.glow || '#d07ce6');
            podGlowRef.current.style.opacity = breathe.toFixed(3);
          }
        } else {
          if (podGlowRef.current) podGlowRef.current.style.opacity = '0';
          if (hv && hv.visible && hv.isJira !== false) {
            if (!hoverOn) setHoverOn(true);
            if (hoverGroupRef.current) {
              hoverGroupRef.current.style.opacity = '0.35';
              hoverGroupRef.current.setAttribute('stroke', 'rgba(248, 244, 234, 0.95)');
              hoverGroupRef.current.setAttribute('fill', 'none');
            }
            const r = 18;
            if (hoverRingRef.current) {
              hoverRingRef.current.setAttribute('cx', hv.x.toFixed(1));
              hoverRingRef.current.setAttribute('cy', hv.y.toFixed(1));
              hoverRingRef.current.setAttribute('r', String(r));
            }
            if (hoverTickRef.current) {
              const ang = -0.61 + Math.sin(now * 0.0012) * 0.08;
              const x0 = hv.x + Math.cos(ang) * r;
              const y0 = hv.y + Math.sin(ang) * r;
              const x1 = hv.x + Math.cos(ang) * (r + 7);
              const y1 = hv.y + Math.sin(ang) * (r + 7);
              hoverTickRef.current.setAttribute('x1', x0.toFixed(1));
              hoverTickRef.current.setAttribute('y1', y0.toFixed(1));
              hoverTickRef.current.setAttribute('x2', x1.toFixed(1));
              hoverTickRef.current.setAttribute('y2', y1.toFixed(1));
            }
            if (hoverPipRef.current) {
              hoverPipRef.current.setAttribute('cx', hv.x.toFixed(1));
              hoverPipRef.current.setAttribute('cy', hv.y.toFixed(1));
            }
          } else if (hoverGroupRef.current) {
            hoverGroupRef.current.style.opacity = '0';
          }
        }

        // 1c. Lightweight hover preview for Lush pods, Cartoon Canyon crates, and Drowned Cathedral panes:
        //     shows key, summary, and status (+ overflow count) directly on hover with zero React re-renders.
        if (hoverPreviewRef.current) {
          const pv = hv && hv.visible && hv.preview && !touched ? hv.preview : null;
          if (pv) {
            const pvStyle = styleForLook(hv.look);
            const goLeft = hv.x > w * 0.62;
            const px = Math.min(Math.max(16, goLeft ? hv.x - 248 : hv.x + 26), Math.max(16, w - 252));
            const py = Math.min(Math.max(16, hv.y - 26), Math.max(16, h - 72));
            hoverPreviewRef.current.style.opacity = '0.96';
            hoverPreviewRef.current.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
            hoverPreviewRef.current.style.textAlign = goLeft ? 'right' : 'left';
            if (hoverKeyRef.current) {
              hoverKeyRef.current.textContent = String(pv.key).toLowerCase();
              hoverKeyRef.current.style.borderBottom = `1px solid ${accentForLook(hv.look)}`;
            }
            if (hoverStatusRef.current) {
              const more = pv.overflowCount > 0 ? `  +${pv.overflowCount} more` : '';
              hoverStatusRef.current.textContent = `  ${pv.status}${more}`;
            }
            if (hoverSummaryRef.current) {
              hoverSummaryRef.current.textContent = pv.summary || '';
            }
          } else {
            hoverPreviewRef.current.style.opacity = '0';
          }
        }

        // 1a. Gentle diegetic hold pulses on in-view issue pods during plate holds (feathered glow, no hard rings, #7230172950).
        const hPulses = snap.holdPodPulses;
        for (let i = 0; i < 12; i++) {
          const el = holdPulseRefs[i].current;
          if (!el) continue;
          const hp = hPulses && hPulses[i];
          if (hp) {
            const wave = 0.5 + 0.5 * Math.sin(now * 0.003 + i * 1.15);
            const rr = (hp.r || 24) * (0.92 + 0.16 * wave);
            el.setAttribute('cx', hp.x.toFixed(1));
            el.setAttribute('cy', hp.y.toFixed(1));
            el.setAttribute('r', rr.toFixed(1));
            el.setAttribute('fill', hp.glow || '#d07ce6');
            el.style.opacity = (0.14 + 0.28 * wave).toFixed(3);
          } else {
            el.style.opacity = '0';
          }
        }

        // 1b. Hold-to-trail brush ripples (0.42 s expanding chime rings along brushed foliage path).
        const bRipples = snap.brushRipples;
        for (let i = 0; i < 8; i++) {
          const el = brushRingRefs[i].current;
          if (!el) continue;
          const rp = bRipples && bRipples[i];
          if (rp && rp.visible) {
            const age = (now - rp.at) / 420;
            if (age >= 0 && age < 1) {
              const easeOut = 1 - Math.pow(1 - age, 2.2);
              const rr = 8 + easeOut * 28;
              el.setAttribute('cx', rp.x.toFixed(1));
              el.setAttribute('cy', rp.y.toFixed(1));
              el.setAttribute('r', rr.toFixed(1));
              el.setAttribute('stroke', i % 2 === 0 ? 'rgba(110, 245, 220, 0.85)' : 'rgba(255, 212, 128, 0.85)');
              el.style.opacity = ((1 - age) * 0.72).toFixed(3);
            } else {
              el.style.opacity = '0';
            }
          } else {
            el.style.opacity = '0';
          }
        }

        // 2. Fingertip contact rings while grasping or during hands calibration beat (up to 10 tips: L + R).
        const tips = snap.fingertips;
        for (let i = 0; i < 10; i++) {
          const outer = tipOuterRefs[i].current;
          const inner = tipInnerRefs[i].current;
          const pt = tips && tips[i];
          if (outer && inner) {
            if (pt) {
              outer.setAttribute('cx', pt.x.toFixed(1));
              outer.setAttribute('cy', pt.y.toFixed(1));
              outer.style.opacity = '0.88';
              inner.setAttribute('cx', pt.x.toFixed(1));
              inner.setAttribute('cy', pt.y.toFixed(1));
              inner.style.opacity = '0.95';
            } else {
              outer.style.opacity = '0';
              inner.style.opacity = '0';
            }
          }
        }

        // 2b. Ambient key tags on every Jira-linked object in view (stable slot per key, faint; dimmer while a callout is up).
        {
          const tags = snap.tags || [];
          const k = annScale(h);
          const skipKey = touched?.issue?.key || null;
          const hoverKey = hv && hv.visible && hv.preview && !touched ? hv.preview.key : null;
          const slots = tagSlotKeys.current;
          // Declutter: nearest objects first; drop a tag whose label box would overlap one already kept
          // (labels sit right of the anchor, ~72x16 px at scale 1), so clustered panes never stack text.
          const cand = [];
          for (let i = 0; i < tags.length; i++) {
            const tg = tags[i];
            if (!tg || tg.key === skipKey || tg.key === hoverKey || tg.x < 8 || tg.x > w - 8 || tg.y < 8 || tg.y > h - 40) continue;
            cand.push(tg);
          }
          cand.sort((p, q) => (p.dist || 0) - (q.dist || 0));
          const boxW = 78 * Math.max(0.9, k), boxH = 18 * Math.max(0.9, k);
          const want = [];
          for (const tg of cand) {
            if (want.length >= MAX_TAGS) break;
            if (want.some((o) => Math.abs(o.x - tg.x) < boxW && Math.abs(o.y - tg.y) < boxH)) continue;
            want.push(tg);
          }
          const used = new Array(MAX_TAGS).fill(false);
          const place = new Array(MAX_TAGS).fill(null);
          for (const tg of want) { const si = slots.indexOf(tg.key); if (si >= 0 && !used[si]) { used[si] = true; place[si] = tg; tg._p = true; } }
          for (const tg of want) { if (tg._p) continue; const si = used.indexOf(false); if (si >= 0) { used[si] = true; place[si] = tg; slots[si] = tg.key; } }
          for (let i = 0; i < MAX_TAGS; i++) {
            const g = tagRefs.current[i];
            if (!g) continue;
            const tg = place[i];
            if (!tg) { g.style.opacity = '0'; continue; }
            const near = Math.max(0.62, Math.min(1, 160 / Math.max(40, tg.dist || 80)));
            const mark = g.firstChild;
            const txt = g.lastChild;
            if (tg.filterActive) {
              if (tg.matched) {
                g.style.opacity = (touched ? 0.65 : 0.98).toFixed(3);
                if (mark) mark.setAttribute('stroke', '#38f06c');
                if (txt) txt.setAttribute('fill', '#38f06c');
              } else {
                g.style.opacity = '0.16';
                if (mark) mark.setAttribute('stroke', 'rgba(255,255,255,0.72)');
                if (txt) txt.setAttribute('fill', 'rgba(255,255,255,0.72)');
              }
            } else {
              g.style.opacity = ((touched ? 0.5 : 0.86) * near).toFixed(3);
              if (mark) mark.setAttribute('stroke', '#ffffff');
              if (txt) txt.setAttribute('fill', '#ffffff');
            }
            g.setAttribute('transform', `translate(${tg.x.toFixed(1)} ${tg.y.toFixed(1)}) scale(${Math.max(0.9, k).toFixed(3)})`);
            if (txt && txt.textContent !== `${String(tg.key).toLowerCase()}${tg.more > 0 ? ` +${tg.more}` : ''}`) {
              txt.textContent = `${String(tg.key).toLowerCase()}${tg.more > 0 ? ` +${tg.more}` : ''}`;
            }
          }
        }

        // Calibration beat: live frame counter + ruler caret while opening hands calibration is active.
        if (calActive && !touched) {
          if (rulerCaretRef.current) {
            const cy = h * (0.5 + 0.22 * Math.sin(now * 0.0022));
            rulerCaretRef.current.setAttribute('d', `M${(w - 22).toFixed(1)},${cy.toFixed(1)} l4,-2.5 v5 z`);
          }
          if (counterRef.current) {
            counterRef.current.textContent = formatFrameCode(snap.filmTime, frameRef.current);
            counterRef.current.style.opacity = '0.82';
          }
        }

        // 3. Active 3D-anchored (or 2D screen-anchored, e.g. Looney overlay chip) micro-annotation.
        const act = touched?.screenAnchored
          ? { at: touched.at, x: touched.x, y: touched.y, visible: true, look: touched.look, bbox: null, related: [] }
          : snap.active;
        if (!act || !touched) return;

        const age = now - act.at;
        const inView = act.visible && act.x >= -48 && act.x <= w + 48 && act.y >= -48 && act.y <= h + 96;
        if (!inView) {
          if (!offscreenAtRef.current) offscreenAtRef.current = now;
        } else {
          offscreenAtRef.current = 0;
        }

        const offAge = offscreenAtRef.current ? now - offscreenAtRef.current : 0;
        if (!isLushRichRef.current && ((!holdRef.current && age >= ANNOTATION_LIFETIME) || offAge >= 260)) {
          onDone?.();
          return;
        }

        const fadeIn = 1; // show caption & reticle immediately on click frame (zero fade-in lag)
        const timeFade = holdRef.current ? 1 : Math.min(1, Math.max(0, (ANNOTATION_LIFETIME - age) / 750));
        const viewFade = offAge > 0 ? Math.max(0, 1 - offAge / 240) : 1;
        const alpha = fadeIn * timeFade * viewFade;

        if (activeGroupRef.current) activeGroupRef.current.style.opacity = alpha.toFixed(3);

        // Hexagon reticle (white, thin): scales in 1.6 -> 1.0 over 200 ms, then holds still like the reference.
        const k = annScale(h);
        const scaleIn = 1 + 0.6 * Math.pow(1 - Math.min(1, age / 200), 3);
        const hexR = 15 * k * scaleIn;
        if (hexRef.current) hexRef.current.setAttribute('points', hexPoints(act.x, act.y, hexR, Math.PI / 6));
        if (pipRef.current) {
          pipRef.current.setAttribute('cx', act.x.toFixed(1));
          pipRef.current.setAttribute('cy', act.y.toFixed(1));
        }

        // One soft grab ring on the click itself (feedback), white hairline.
        for (let i = 0; i < 3; i++) {
          const ring = ringRefs[i].current;
          if (!ring) continue;
          const tRing = i === 0 ? age / 520 : 2;
          if (tRing > 0 && tRing < 1) {
            const easeOut = 1 - Math.pow(1 - tRing, 2.4);
            ring.setAttribute('cx', act.x.toFixed(1));
            ring.setAttribute('cy', act.y.toFixed(1));
            ring.setAttribute('r', ((12 + easeOut * 34) * k).toFixed(1));
            ring.style.opacity = ((1 - tRing) * 0.6).toFixed(3);
          } else {
            ring.style.opacity = '0';
          }
        }

        // Small x marks near the target.
        for (let i = 0; i < CROSSHAIR_OFFSETS.length; i++) {
          const el = crossRefs[i].current;
          if (!el) continue;
          const [ox, oy] = CROSSHAIR_OFFSETS[i];
          const px = act.x + ox * k;
          const py = act.y + oy * k;
          el.setAttribute('d', `M${(px - 3).toFixed(1)},${(py - 3).toFixed(1)} l6,6 m-6,0 l6,-6`);
        }

        // Keep world-matched card anchored cleanly to the moving pod (~20 Hz state sync to avoid unnecessary React renders)
        if (useWorldCard && act.visible && now - lastWorldAnchorMsRef.current >= 50) {
          lastWorldAnchorMsRef.current = now;
          setWorldAnchor({ x: act.x, y: act.y });
        }

        // Thin curved leader -> two-line caption, gradient bar and elbow mark in the world accent.
        const lay = computeCurvedLeader(act.x, act.y, w, h);
        if (leaderRef.current) leaderRef.current.setAttribute('d', lay.path);
        if (barRef.current) barRef.current.setAttribute('points', lay.bar);
        if (barGradRef.current) {
          barGradRef.current.setAttribute('x1', lay.barFrom.x.toFixed(1));
          barGradRef.current.setAttribute('y1', lay.barFrom.y.toFixed(1));
          barGradRef.current.setAttribute('x2', lay.barTo.x.toFixed(1));
          barGradRef.current.setAttribute('y2', lay.barTo.y.toFixed(1));
        }
        if (markRef.current) markRef.current.setAttribute('d', lay.mark);
        if (captionRef.current) {
          captionRef.current.style.transform = `translate3d(${lay.capX.toFixed(1)}px, ${lay.capY.toFixed(1)}px, 0)${lay.goLeft ? ' translateX(-100%)' : ''}`;
          captionRef.current.style.opacity = alpha.toFixed(3);
          captionRef.current.style.textAlign = lay.goLeft ? 'right' : 'left';
        }

        // Corner readouts: live frame, the touched point, the sprint's day dots.
        if (hudRef.current) hudRef.current.style.opacity = alpha.toFixed(3);
        if (hudSprintRef.current || hudXyzRef.current) {
          const ro = formatHudReadouts({ ...(hud || {}), filmTime: snap.filmTime, issueKey: touched?.issue?.key, wp: act.wp });
          if (hudSprintRef.current) hudSprintRef.current.textContent = ro.sprintLine;
          if (hudXyzRef.current) hudXyzRef.current.textContent = ro.xyzLine;
        }
        if (hudDotsRef.current && hud?.days > 0) {
          const day = Math.min(hud.days - 1, Math.floor((snap.filmTime / Math.max(1, snap.duration || 1)) * hud.days));
          const kids = hudDotsRef.current.children;
          for (let i = 0; i < kids.length; i++) kids[i].setAttribute('r', i === day ? (2.6 * k).toFixed(2) : (1.6 * k).toFixed(2));
        }
      },
    };
    return () => {
      bridge.current = null;
    };
  }, [bridge, touched, calActive, hoverOn, useWorldCard, onDone, size.w, size.h, hud]);

  useEffect(() => {
    setWorldAnchor(touched ? { x: touched.x, y: touched.y } : null);
  }, [touched?.at]);

  const filterAttr = style.glow ? 'url(#sf-ann-glow)' : style.wobble ? 'url(#sf-ann-wobble)' : undefined;
  const sketchDash = style.sketch ? '7 1.2 14 1' : undefined;
  const initLay = touched ? computeCurvedLeader(touched.x ?? size.w * 0.5, touched.y ?? size.h * 0.5, size.w, size.h) : null;
  const textOutline = {
    WebkitTextStroke: `2.2px ${style.halo}`,
    paintOrder: 'stroke fill',
  };

  return (
    <div
      ref={rootRef}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden', zIndex: 7 }}
    >
      <svg
        width="100%"
        height="100%"
        style={{ position: 'absolute', inset: 0, display: 'block', pointerEvents: 'none' }}
      >
        <defs>
          <filter id="sf-ann-glow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="2.1" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="sf-ann-wobble" x="-20%" y="-20%" width="140%" height="140%">
            <feTurbulence type="fractalNoise" baseFrequency="0.06" numOctaves="2" seed="3" result="n" />
            <feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" xChannelSelector="R" yChannelSelector="G" />
          </filter>
          <filter id="sf-ann-soft" x="-10%" y="-10%" width="120%" height="120%">
            <feDropShadow dx="0" dy="0" stdDeviation="1" floodColor="#000000" floodOpacity="0.55" />
          </filter>
          <filter id="sf-pod-glow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="14" />
          </filter>
        </defs>

        {/* Diegetic feathered pod hover glow & hold pulses (NO hard rings or UI outlines, #7230172950) */}
        <circle
          ref={podGlowRef}
          cx="0"
          cy="0"
          r="28"
          fill="#d07ce6"
          stroke="none"
          filter="url(#sf-pod-glow)"
          style={{ opacity: 0, mixBlendMode: 'screen', transition: 'opacity 180ms ease' }}
        />
        {holdPulseRefs.map((ref, i) => (
          <circle
            key={`hp-${i}`}
            ref={ref}
            cx="0"
            cy="0"
            r="24"
            fill="#d07ce6"
            stroke="none"
            filter="url(#sf-pod-glow)"
            style={{ opacity: 0, mixBlendMode: 'screen' }}
          />
        ))}

        {/* Option 1A hover reticle: whisper-thin warm ivory hairline ring (1 px, 35% opacity) on Jira landmarks */}
        <g ref={hoverGroupRef} style={{ opacity: 0, transition: 'opacity 220ms ease' }} strokeWidth={1}>
          <circle ref={hoverRingRef} cx="0" cy="0" r="18" fill="none" />
          <line ref={hoverTickRef} x1="0" y1="0" x2="0" y2="0" />
          <circle ref={hoverPipRef} cx="0" cy="0" r="1.2" fill="rgba(248, 244, 234, 0.95)" stroke="none" />
        </g>

        {/* Hold-to-trail foliage brush chime ripples */}
        <g fill="none" strokeWidth={1.2}>
          {brushRingRefs.map((r, i) => (
            <circle key={i} ref={r} cx="0" cy="0" r="10" style={{ opacity: 0 }} />
          ))}
        </g>

        {/* Clean cinema: fingertip tracking debug rings & calibration HUD text removed so hands stay organic & unobstructed */}

        {/* Ambient key tags on every Jira-linked object in view (v2) */}
        <g style={{ pointerEvents: 'none' }} filter="url(#sf-ann-soft)">
          {Array.from({ length: MAX_TAGS }, (_, i) => (
            <g key={`tag-${i}`} ref={(el) => { tagRefs.current[i] = el; }} style={{ opacity: 0, transition: 'opacity 260ms ease' }}>
              <path d="M-3,-3 l6,6 m-6,0 l6,-6" stroke="#ffffff" strokeWidth={1.1} fill="none" />
              <text x="19" y="-9" fill="#ffffff" fontSize="13" fontFamily={ANN_FONT} style={{ letterSpacing: '0.02em' }} />
            </g>
          ))}
        </g>

        {/* Active 3D-anchored micro-annotation, reference language (suppressed when ?card=... renders WorldIssueCard) */}
        {touched && !touched.soft && !useWorldCard && (() => {
          const k = annScale(size.h);
          const acc = accentForLook(touched.look);
          const lay0 = computeCurvedLeader(touched.x ?? size.w * 0.5, touched.y ?? size.h * 0.5, size.w, size.h);
          const ro = formatHudReadouts({ ...(hud || {}), filmTime: 0, issueKey: touched?.issue?.key, wp: null });
          const fs = 15 * k;
          const bY = size.h - 96 * k; // above the control bar
          const days = Math.max(0, Math.min(14, hud?.days || 0));
          const rulerX = Math.max(size.w * 0.119, size.w * 0.023 + 120 * k);
          return (
            <g ref={activeGroupRef} style={{ opacity: 1 }}>
              <defs>
                <linearGradient id="sf-ann-bar" ref={barGradRef} gradientUnits="userSpaceOnUse" x1={lay0.barFrom.x} y1={lay0.barFrom.y} x2={lay0.barTo.x} y2={lay0.barTo.y}>
                  <stop offset="0" stopColor="#ffffff" />
                  <stop offset="1" stopColor={acc} />
                </linearGradient>
              </defs>
              {ringRefs.map((r, i) => (
                <circle key={i} ref={r} cx="0" cy="0" r="10" fill="none" stroke="#ffffff" strokeWidth={1} style={{ opacity: 0 }} />
              ))}
              <g filter="url(#sf-ann-soft)">
                <g stroke="#ffffff" strokeWidth={1.2} fill="none" opacity={0.75}>
                  {crossRefs.map((r, i) => (
                    <path key={i} ref={r} d="" />
                  ))}
                </g>
                <polygon ref={hexRef} points={hexPoints(touched.x ?? 0, touched.y ?? 0, 15 * k, Math.PI / 6)} fill="none" stroke="#ffffff" strokeWidth={1.4} />
                <circle ref={pipRef} cx={touched.x ?? 0} cy={touched.y ?? 0} r="1.4" fill="#ffffff" />
                <path ref={leaderRef} d={lay0.path} fill="none" stroke="#ffffff" strokeOpacity={0.92} strokeWidth={1.3} strokeLinecap="round" />
                <polygon ref={barRef} points={lay0.bar} fill="url(#sf-ann-bar)" />
                <path ref={markRef} d={lay0.mark} fill="none" stroke={acc} strokeWidth={1.6} />
              </g>
              {/* Corner readouts (real sprint numbers) */}
              <g ref={hudRef} fill="#ffffff" fontFamily={ANN_FONT} fontSize={fs} filter="url(#sf-ann-soft)" style={{ letterSpacing: '0.02em' }}>
                <text x={size.w * 0.023} y={size.h * 0.289} fillOpacity={0.86}>{ro.doneLine}</text>
                <text x={size.w * 0.975} y={size.h * 0.25} textAnchor="end" fillOpacity={0.86}>{ro.openLine}</text>
                <text x={size.w * 0.018} y={bY} fillOpacity={0.86}>{ro.flowLine}</text>
                <text ref={hudSprintRef} x={size.w * 0.156} y={bY} fillOpacity={0.86}>{ro.sprintLine}</text>
                <text x={size.w * 0.578} y={bY} fillOpacity={0.86}>{ro.issueLine}</text>
                <text ref={hudXyzRef} x={size.w * 0.982} y={bY} textAnchor="end" fillOpacity={0.86}>{ro.xyzLine}</text>
                <g ref={hudDotsRef} fillOpacity={0.7}>
                  {Array.from({ length: days }, (_, i) => (
                    <circle key={i} cx={size.w * 0.5 + (i - (days - 1) / 2) * 20 * k} cy={bY - 5 * k} r={1.6 * k} />
                  ))}
                </g>
                <g stroke="#ffffff" strokeOpacity={0.7} strokeWidth={1.2}>
                  {RULER_Y.map((u, i) => (
                    <line key={i} x1={rulerX} y1={size.h * u} x2={rulerX + 9 * k} y2={size.h * u} />
                  ))}
                </g>
                <text x={rulerX + 15 * k} y={size.h * 0.319} fontSize={fs * 0.93} fillOpacity={0.8}>+1</text>
                <g stroke="#ffffff" strokeOpacity={0.75} strokeWidth={1.2} fill="none">
                  {SCATTER_MARKS.map(([u, v], i) => (
                    <path key={i} d={`M${(size.w * u).toFixed(1)},${(size.h * v).toFixed(1)} l${8 * k},${8 * k} m0,${-8 * k} l${-8 * k},${8 * k}`} />
                  ))}
                </g>
              </g>
            </g>
          );
        })()}

      </svg>

      {/* Imperative hover preview (key, status, summary) for pods, Cartoon Canyon crates, and Drowned Cathedral panes */}
      <div
        ref={hoverPreviewRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          opacity: 0,
          pointerEvents: 'none',
          maxWidth: 236,
          lineHeight: 1.3,
          letterSpacing: '0.02em',
          fontFamily: ANN_FONT,
          color: '#ffffff',
          textShadow: ANN_SHADOW,
          transition: 'opacity 140ms ease',
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 400, whiteSpace: 'nowrap' }}>
          <span ref={hoverKeyRef} />
          <span ref={hoverStatusRef} />
        </div>
        <div
          ref={hoverSummaryRef}
          style={{ fontSize: 11.5, marginTop: 2, opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        />
      </div>

      {/* World-matched issue card directions (?card=spirit|tag|inscription, #7230940250) */}
      {useWorldCard && (
        <WorldIssueCard
          key={`${cardStyle}-${touched.at}`}
          cardStyle={cardStyle}
          touched={touched}
          anchor={worldAnchor}
          width={size.w}
          height={size.h}
          onOpen={onOpen}
          onHoldChange={(h) => { holdRef.current = Boolean(h); }}
        />
      )}

      {/* Rich pause-on-click Lush card (Option A + Option C confirmed Comment/Flag actions) */}
      {isLushRich && (() => {
        const iss = touched.issue;
        const cycle = formatCycleDays(iss);
        const accent = accentForLook(LOOK.LUSH);
        const isFlagged = flaggedOverride !== null
          ? flaggedOverride
          : Boolean(Array.isArray(iss.blocked) && iss.blocked.length > 0);
        const canAct = Boolean(issueActionApi);
        const isLiveWrite = Boolean(issueActionApi?.isLive);
        const meta = [
          iss.type || null,
          iss.priority ? `${iss.priority} priority` : null,
          iss.assignee || 'Unassigned',
          isFlagged ? 'Flagged' : null,
        ].filter(Boolean).join(' · ');
        const btnBase = {
          background: 'rgba(255, 255, 255, 0.08)',
          color: '#f4f8ef',
          border: '1px solid rgba(255, 255, 255, 0.22)',
          borderRadius: 5,
          padding: '5px 10px',
          font: `600 11px/1.2 ${ANN_FONT}`,
          letterSpacing: '0.03em',
          cursor: 'pointer',
        };
        const submitComment = async () => {
          const text = commentDraft.trim();
          if (!text || !issueActionApi?.addComment || actionBusy) return;
          setActionBusy(true);
          setActionNote(null);
          try {
            const res = await issueActionApi.addComment(iss.key, text);
            setActionMode(null);
            setCommentDraft('');
            setActionNote({
              ok: true,
              text: res?.dryRun ? 'Preview only (sample sprint, no Jira write).' : `Posted comment to ${iss.key} in Jira.`,
            });
          } catch (e) {
            setActionNote({ ok: false, text: e?.message || 'Could not post comment.' });
          } finally {
            setActionBusy(false);
          }
        };
        const submitFlag = async () => {
          const nextFlag = !isFlagged;
          if (!issueActionApi?.setFlagged || actionBusy) return;
          setActionBusy(true);
          setActionNote(null);
          try {
            const res = await issueActionApi.setFlagged(iss.key, nextFlag);
            setFlaggedOverride(nextFlag);
            setActionMode(null);
            setActionNote({
              ok: true,
              text: res?.dryRun
                ? `Preview only: would ${nextFlag ? 'flag' : 'unflag'} ${iss.key} (sample sprint, no Jira write).`
                : `${nextFlag ? 'Flagged' : 'Unflagged'} ${iss.key} in Jira.`,
            });
          } catch (e) {
            setActionNote({ ok: false, text: e?.message || 'Could not update Flagged status.' });
          } finally {
            setActionBusy(false);
          }
        };
        return (
          <div data-issue-card=""
            role="dialog"
            aria-label={`Issue ${iss.key}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: '50%',
              bottom: cardBottom,
              maxHeight: `calc(100% - ${cardBottom + 18}px)`,
              overflowY: 'auto',
              transform: 'translateX(-50%)',
              width: 'min(440px, calc(100% - 28px))',
              padding: '13px 15px',
              background: 'rgba(10, 18, 12, 0.88)',
              backdropFilter: 'blur(10px)',
              border: `1px solid ${accent}66`,
              borderRadius: 9,
              boxShadow: '0 10px 32px rgba(0, 0, 0, 0.5)',
              color: '#f4f8ef',
              fontFamily: ANN_FONT,
              pointerEvents: 'auto',
              zIndex: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 }}>
              <span style={{ color: accent, fontWeight: 700, fontSize: 13, letterSpacing: '0.04em' }}>{iss.key}</span>
              <span style={{ fontSize: 11, color: 'rgba(232, 244, 224, 0.78)' }}>{touched.why || copy.statusTag}</span>
              {cycle && <span style={{ marginLeft: 'auto', fontSize: 11, color: 'rgba(232, 244, 224, 0.72)' }}>cycle {cycle}</span>}
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.38, fontWeight: 500, marginBottom: 6 }}>
              {iss.summary || '(no summary)'}
            </div>
            <div style={{ fontSize: 11, color: 'rgba(220, 236, 212, 0.75)', marginBottom: 10 }}>
              {meta}
            </div>
            {actionMode === 'comment' && (
              <div style={{ marginBottom: 10, padding: 8, borderRadius: 6, background: 'rgba(0, 0, 0, 0.32)', border: '1px solid rgba(255, 255, 255, 0.14)' }}>
                <textarea
                  rows={2}
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  placeholder={isLiveWrite ? `Comment on ${iss.key} in Jira...` : `Sample preview comment on ${iss.key}...`}
                  disabled={actionBusy}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: 'rgba(14, 20, 16, 0.9)',
                    color: '#f4f8ef',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    borderRadius: 5,
                    padding: '6px 8px',
                    font: `12px/1.35 ${ANN_FONT}`,
                    resize: 'vertical',
                    marginBottom: 6,
                  }}
                />
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button
                    type="button"
                    disabled={actionBusy || !commentDraft.trim()}
                    onClick={submitComment}
                    style={{
                      ...btnBase,
                      borderColor: accent,
                      color: commentDraft.trim() && !actionBusy ? accent : 'rgba(244,248,239,0.45)',
                      cursor: commentDraft.trim() && !actionBusy ? 'pointer' : 'default',
                    }}
                  >
                    {actionBusy ? 'Sending...' : (isLiveWrite ? 'Confirm & post' : 'Confirm preview')}
                  </button>
                  <button type="button" disabled={actionBusy} onClick={() => setActionMode(null)} style={btnBase}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {actionMode === 'flag' && (
              <div style={{ marginBottom: 10, padding: 8, borderRadius: 6, background: 'rgba(0, 0, 0, 0.32)', border: '1px solid rgba(255, 184, 112, 0.35)' }}>
                <div style={{ fontSize: 11.5, marginBottom: 6, color: '#f6dfb2' }}>
                  {isFlagged ? `Clear Flagged on ${iss.key}` : `Flag ${iss.key} as Impediment`}{isLiveWrite ? ' in Jira?' : ' (sample preview)?'}
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={submitFlag}
                    style={{ ...btnBase, borderColor: '#ffb870', color: '#ffb870' }}
                  >
                    {actionBusy ? 'Updating...' : (isFlagged ? 'Confirm unflag' : 'Confirm flag')}
                  </button>
                  <button type="button" disabled={actionBusy} onClick={() => setActionMode(null)} style={btnBase}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {actionNote && (
              <div role="status" style={{ fontSize: 11, marginBottom: 8, color: actionNote.ok ? accent : '#ff8c8c' }}>
                {actionNote.text}
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {onTogglePin && (
                <button
                  type="button"
                  onClick={() => onTogglePin(iss, touched.why)}
                  style={{
                    ...btnBase,
                    borderColor: isPinned ? accent : 'rgba(255, 255, 255, 0.25)',
                    background: isPinned ? `${accent}26` : btnBase.background,
                    color: isPinned ? accent : btnBase.color,
                  }}
                >
                  {isPinned ? 'Pinned to Retro' : '+ Pin to Retro'}
                </button>
              )}
              {canAct && (
                <button
                  type="button"
                  onClick={() => { setActionNote(null); setActionMode(actionMode === 'comment' ? null : 'comment'); }}
                  style={{
                    ...btnBase,
                    borderColor: actionMode === 'comment' ? accent : 'rgba(255, 255, 255, 0.22)',
                  }}
                >
                  Comment
                </button>
              )}
              {canAct && (
                <button
                  type="button"
                  onClick={() => { setActionNote(null); setActionMode(actionMode === 'flag' ? null : 'flag'); }}
                  style={{
                    ...btnBase,
                    borderColor: actionMode === 'flag' ? '#ffb870' : 'rgba(255, 255, 255, 0.22)',
                    color: isFlagged ? '#ffb870' : btnBase.color,
                  }}
                >
                  {isFlagged ? 'Unflag' : 'Flag'}
                </button>
              )}
              {(!touched.isSample || DEBUG_UI) && (
                <button
                  type="button"
                  onClick={() => onOpen?.(iss)}
                  style={btnBase}
                >
                  {touched.isSample ? 'Sample issue' : 'Open in Jira ↗'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onDone?.()}
                style={{ ...btnBase, marginLeft: 'auto', borderColor: `${accent}88` }}
              >
                {touched.soft ? 'Close' : 'Resume'}
              </button>
            </div>
          </div>
        );
      })()}

      {/* Tiny clickable calibration caption block (default when ?card is unset) */}
      {touched && copy && !useWorldCard && !isLushRich && (
        <button
          ref={captionRef}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (!touched.empty && touched.issue) onOpen?.(touched.issue);
          }}
          onPointerEnter={() => { holdRef.current = true; }}
          onPointerLeave={() => { holdRef.current = false; }}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            transform: `translate3d(${(initLay?.capX ?? touched.x ?? 0).toFixed(1)}px, ${(initLay?.capY ?? touched.y ?? 0).toFixed(1)}px, 0)${initLay?.goLeft ? ' translateX(-100%)' : ''}`,
            opacity: 1,
            textAlign: initLay?.goLeft ? 'right' : 'left',
            background: 'none',
            border: 'none',
            padding: '2px 0',
            margin: 0,
            boxShadow: 'none',
            outline: 'none',
            cursor: touched.empty ? 'default' : 'pointer',
            pointerEvents: 'auto',
            maxWidth: 300,
            fontFamily: ANN_FONT,
            fontStyle: 'normal',
            fontWeight: 400,
            color: '#ffffff',
            lineHeight: 1.33,
            letterSpacing: '0.02em',
            textShadow: ANN_SHADOW,
            fontSize: 15 * annScale(size.h),
          }}
        >
          <div style={{ opacity: 0.92, textTransform: 'lowercase' }}>
            {copy.label}
          </div>
          <div style={{ opacity: 0.92, whiteSpace: 'nowrap' }}>
            {String(copy.key).toLowerCase()}
            {!copy.empty && `  ${copy.statusTag}`}
          </div>
          {!copy.empty && touched.issue?.summary && (
            <div style={{ fontSize: '0.8em', opacity: 0.72, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {touched.issue.summary}
            </div>
          )}
          {!copy.empty && Array.isArray(touched.extraIssues) && touched.extraIssues.length > 0 && (
            <div style={{ marginTop: 3, fontSize: '0.8em', opacity: 0.72 }}>
              {touched.extraIssues.map((ex, idx) => (
                <div key={ex?.issue?.key || idx} style={{ marginTop: idx > 0 ? 1 : 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {String(ex?.issue?.key || '').toLowerCase()}
                  {ex?.issue?.status ? `  ${String(ex.issue.status).toLowerCase()}` : ''}
                </div>
              ))}
            </div>
          )}
          {copy.empty ? (
            <div style={{ opacity: 0.8, marginTop: 1 }}>
              {copy.statusTag}
            </div>
          ) : (!touched.isSample || DEBUG_UI) ? (
            <div style={{ fontSize: '0.8em', marginTop: 3, opacity: 0.85 }}>
              <span style={{ borderBottom: `1px solid ${accentForLook(touched.look)}` }}>{touched.isSample ? 'sample issue (demo sprint)' : 'open in jira ↗'}</span>{DEBUG_UI && showHands ? '  LH± RH±' : ''}
            </div>
          ) : null}
        </button>
      )}

      {/* Tiny frame counter bottom-right, shown while default annotation or hands calibration is live */}
      {calActive && !touched && (
        <div
          ref={counterRef}
          style={{
            position: 'absolute',
            right: 16,
            bottom: 10,
            fontSize: 10,
            fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
            color: style.sub,
            letterSpacing: '0.06em',
            pointerEvents: 'none',
            opacity: 0,
            ...textOutline,
          }}
        />
      )}

      {/* Must-Have 2: Minimal phase legend on first entry to each world (annotation style, fades out) */}
      {phaseLegend && !calActive && (
        <div
          ref={legendRef}
          style={{
            position: 'absolute',
            left: 20,
            top: legendTop,
            opacity: 0,
            pointerEvents: 'none',
            fontFamily: legendStyle.font,
            fontStyle: legendStyle.italic ? 'italic' : 'normal',
            lineHeight: 1.38,
            letterSpacing: '0.035em',
            WebkitTextStroke: `2.2px ${legendStyle.halo}`,
            paintOrder: 'stroke fill',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span
              style={{
                display: 'inline-block',
                width: 14,
                height: 1.5,
                background: legendStyle.accent,
                boxShadow: `0 0 0 1px ${legendStyle.lineHalo}`,
              }}
            />
            <span style={{ fontSize: 13.5, fontWeight: 600, color: legendStyle.keyColor, textTransform: 'lowercase' }}>
              {phaseLegend.phase}
            </span>
            {phaseLegend.tag && (
              <span style={{ fontSize: 11, color: legendStyle.sub, textTransform: 'lowercase' }}>
                · {phaseLegend.tag}
              </span>
            )}
          </div>
          {phaseLegend.rule && (
            <div style={{ fontSize: 11.5, color: legendStyle.text, marginLeft: 21, marginTop: 2 }}>
              {phaseLegend.rule}
            </div>
          )}
        </div>
      )}

      {/* Inner-voice subtitle in calibration annotation style (always shown so muted viewing works) */}
      {subtitle?.text && (
        <div
          key={`${subtitle.id}-${subtitle.at}`}
          role="status"
          aria-live="polite"
          style={{
            position: 'absolute',
            left: '50%',
            // The retro panel owns the bottom of the frame (its buttons collided with the line on phones, atelier
            // #7775785436), so the subtitle moves to the top while it is open.
            ...(subtitleTop ? { top: 'max(10%, env(safe-area-inset-top))' } : { bottom: 22 }),
            transform: 'translateX(-50%)',
            maxWidth: '72%',
            textAlign: 'center',
            pointerEvents: 'none',
            fontFamily: subStyle.font,
            fontStyle: 'italic',
            fontSize: 16,
            fontWeight: 500,
            lineHeight: 1.35,
            letterSpacing: '0.025em',
            color: subStyle.text,
            WebkitTextStroke: `2.4px ${subStyle.halo}`,
            paintOrder: 'stroke fill',
          }}
        >
          {subtitle.text}
        </div>
      )}
    </div>
  );
}
