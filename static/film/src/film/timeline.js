import { LOOK } from './style';
import { DRINK_FINALE, LEGACY_WORLDS, PLATE_MODE } from './flags';
import { emptyWorldCaption } from './onboarding';

// Plate lengths live in src/plateDurations.js so the Rovo story (story.js) uses the very same numbers.
import { FINALE_LOOK_T, FINALE_PLATE_DURATION, FINALE_WOW_VO_T, LUSH_PLATE_DURATION, MIRAGE_VO_T, STORM_PLATE_DURATION } from '../../../../src/plateDurations.js';
export { FINALE_LOOK_T, FINALE_PLATE_DURATION, FINALE_WOW_VO_T, LUSH_PLATE_DURATION, MIRAGE_VO_T, STORM_PLATE_DURATION };

// Sprint data -> a film. Everything the film shows is a pure function of film time t, so the
// master clock can play, pause and scrub freely and every viewer sees the same film.

// Film timing follows the sprint (set by buildTimeline). These are live ES-module bindings, so every
// importer sees the current film's values.
export const OPEN = 15; // directed opening shot (fixed)
export const ARRIVAL = 25; // the ending after the giant reaches the cathedral (fixed)
export let ARRIVE = 75; // the giant reaches the cathedral: the end of the sprint
export let DURATION = ARRIVE + ARRIVAL;
// Where the giant stops: its nose (~+58 ahead) at the shoreline (SHORE_X = 104). Under ?finale=drink it stops at the
// water edge instead: the mouth at the drink contacts is ~+45.7 ahead of the root, so 66 puts it ~2 u past the
// waterline (shoreX(0) ~ 109.5) with the front toes still on the sand.
export const X1 = DRINK_FINALE ? 66 : 44;
export let X0 = X1 - 7.5 * ARRIVE; // scaled 2.5x with the 105-unit behemoth so walk cadence stays majestic
let XT = null; // giant position sampled every 0.1 s (a speed profile that slows at each border)
export const WIPE = 4.6; // the transformation wave sweeps out from the giant across the world over 4.6 seconds

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => v * v * (3 - 2 * v);

// Giant position: steady walk that slows to a stop at the cathedral.
export function giantX(t) {
  if (!XT) { const p = clamp01(t / ARRIVE); return X0 + (X1 - X0) * (p + (Math.sin((p * Math.PI) / 2) - p) * p); }
  const f = Math.min(XT.length - 1, Math.max(0, t * 10)), i = Math.floor(f), k = f - i;
  return XT[i] + ((XT[Math.min(i + 1, XT.length - 1)] - XT[i]) * k);
}

// The walk as a speed profile: steady, slowing to about half pace for a few seconds around every border
// (so a crossing has room to be seen), easing to a stop at the shore. Integrated to positions.
function buildWalk(borderTimes) {
  const n = Math.ceil(DURATION * 10) + 1, v = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / 10;
    let s = 1;
    for (const tb of borderTimes) s = Math.min(s, 0.45 + 0.55 * smooth(clamp01(Math.abs(t - tb) / 4)));
    s *= 1 - smooth(clamp01((t - ARRIVE * 0.88) / (ARRIVE * 0.12)));   // slow to a stop at the shore
    v[i] = t > ARRIVE ? 0 : s;
  }
  const xs = new Float32Array(n);
  for (let i = 1; i < n; i++) xs[i] = xs[i - 1] + v[i - 1];
  const total = xs[n - 1] || 1;
  for (let i = 0; i < n; i++) xs[i] = X0 + (X1 - X0) * (xs[i] / total);
  return xs;
}

// Default offset (seconds into Storm) when the veiled giant's eyes first read in the Storm plate (#7231154931).
// Lush -> Storm fog wall voice line offset inside Lush (#7728147172 — owner-approved 2026-12-15).
export const LUSH_FOGWALL_VOICE_OFFSET_S = 25.4;

// Storm giant reveal beat offset inside Storm (#7231154931).
// Automatically overridden by `stormTrack.cues.giant_reveal_t` once atelier's Storm plate track lands.
export const STORM_GIANT_REVEAL_OFFSET_S = 4.5;

export function buildTimeline(sprint, { legacyWorlds = LEGACY_WORLDS, plateMode = PLATE_MODE, stormGiantRevealOffset = STORM_GIANT_REVEAL_OFFSET_S } = {}) {
  const start = Date.parse(sprint.start), end = Date.parse(sprint.end);
  const span = Math.max(1, end - start);
  const frac = (iso) => clamp01((Date.parse(iso) - start) / span);

  const done = sprint.issues
    .filter((i) => i.status === 'done' && i.resolved)
    .map((i) => ({ ...i, f: frac(i.resolved) }))
    .sort((a, b) => a.f - b.f);
  const open = sprint.issues.filter((i) => i.status !== 'done');

  // Three worlds by default: Lush -> Storm -> Finale. Looney was cut (owner, #7785514984: short on time and compute).
  // Cut worlds (Pencil, Looney, Van Gogh Night) remain gated behind ?worlds=6 / { legacyWorlds: true }.
  const flagged = sprint.issues.filter((i) => i.blocked && i.blocked.length);
  const blockedFrac = flagged.length ? Math.min(1, flagged.reduce((s2, i) => s2 + i.blocked.reduce((a2, [a, b]) => a2 + (Date.parse(b) - Date.parse(a)), 0), 0) / span) : 0;
  const added = sprint.issues.filter((i) => i.created && Date.parse(i.created) > start + 864e5);
  const late = done.filter((d) => d.f >= 0.75).length;
  let runBest = 0;
  for (const d of done) runBest = Math.max(runBest, done.filter((e) => e.f >= d.f && e.f <= d.f + 0.15).length);
  const marks = [0, ...done.map((d) => d.f), 1];
  let deadest = 0;
  for (let k = 1; k < marks.length; k++) deadest = Math.max(deadest, marks[k] - marks[k - 1]);

  // Empty-world detection: worlds are NEVER merged; an empty phase gets a short, calm passage & honest caption.
  const emptyFlags = {
    [LOOK.PENCIL]: sprint.issues.length === 0,
    [LOOK.LUSH]: done.length === 0,
    [LOOK.STORM]: flagged.length === 0 && (done.length === 0 || deadest <= 0.22),
    [LOOK.LOONEY]: added.length === 0,
    [LOOK.NIGHT]: late === 0,
    [LOOK.DAWN]: done.length === 0,
  };
  const emptyWorlds = Object.fromEntries(
    Object.entries(emptyFlags).map(([id, isEmpty]) => [+id, { empty: isEmpty, ...emptyWorldCaption(+id) }]),
  );

  const worldDefs = [
    {
      id: LOOK.PENCIL,
      legacyOnly: true,
      weight: 1 + (done.length ? done[0].f * 2 : 1),
      name: emptyFlags[LOOK.PENCIL] ? 'The plan — quiet start (no issues yet)' : 'The plan',
    },
    {
      id: LOOK.LUSH,
      legacyOnly: false,
      weight: 1 + (done.length ? (runBest / done.length) * 2 : 0),
      name: emptyFlags[LOOK.LUSH] ? 'Flow — calm passage (nothing shipped yet)' : `Flow: ${runBest} shipped in a run`,
    },
    {
      id: LOOK.STORM,
      legacyOnly: false,
      weight: 1 + Math.max(blockedFrac, deadest) * 3,
      name: flagged.length
        ? `Blocked: ${flagged.length} flagged`
        : emptyFlags[LOOK.STORM]
          ? 'Blocker: no flagged issues this sprint'
          : 'Blocked: quiet stretch (nothing shipping)',
    },
    {
      id: LOOK.LOONEY,
      legacyOnly: true,
      weight: 1 + Math.min(1, added.length / Math.max(1, sprint.issues.length)) * 3,
      name: emptyFlags[LOOK.LOONEY] ? 'Scope creep — steady scope (0 added mid-sprint)' : `Scope creep: ${added.length} added mid-sprint`,
    },
    {
      id: LOOK.NIGHT,
      legacyOnly: true,
      weight: 1 + (done.length ? (late / done.length) * 2 : 0),
      name: emptyFlags[LOOK.NIGHT] ? 'Crunch — calm finish (no late rush)' : `Crunch: ${late} in the final quarter`,
    },
  ].filter((w) => legacyWorlds || !w.legacyOnly);

  const mean = worldDefs.reduce((a2, b2) => a2 + b2.weight, 0) / worldDefs.length;
  // Active worlds target ~30 s walk pacing (#7196987927; 22-38 s clamp); empty worlds stay short calm passages (11 s).
  // In PLATE_MODE, lock plated world durations to their exact track lengths so wipes never hold on a frozen tail (#7217712455, #7659928987).
  const durs = worldDefs.map((w) => {
    if (plateMode && w.id === LOOK.LUSH) return LUSH_PLATE_DURATION;
    if (plateMode && w.id === LOOK.STORM) return STORM_PLATE_DURATION;
    return emptyFlags[w.id] ? 11 : Math.min(38, Math.max(22, 30 * w.weight / mean));
  });
  const looks = [], beats = [];
  let tAt = 0;
  worldDefs.forEach((w, k) => {
    const empty = emptyFlags[w.id];
    looks.push({ t: tAt, id: w.id, empty });
    beats.push({ t: tAt, id: w.id, name: w.name, empty });
    tAt += durs[k];
  });
  ARRIVE = tAt;
  // Plated, the Finale opens as Storm's plate ends and lasts exactly the cut, so the ending starts at its end_t; live,
  // it opens at ARRIVE - 1 for the 25 s arrival.
  const finaleT = plateMode ? ARRIVE : ARRIVE - 1;
  DURATION = plateMode ? ARRIVE + FINALE_PLATE_DURATION : ARRIVE + ARRIVAL;
  X0 = X1 - 7.5 * ARRIVE;
  // Storm -> Finale is a hard cut for now (owner, #7785514984: transition still to be decided).
  looks.push({ t: finaleT, id: LOOK.DAWN, empty: emptyFlags[LOOK.DAWN], cut: true });
  beats.push({
    t: finaleT,
    id: LOOK.DAWN,
    name: emptyFlags[LOOK.DAWN] ? `Finale — in progress (0 shipped, ${open.length} open)` : `Finale: ${done.length} shipped, ${open.length} left behind`,
    empty: emptyFlags[LOOK.DAWN],
  });
  XT = buildWalk(looks.slice(1).map((l) => l.t));
  const stormOn = !emptyFlags[LOOK.STORM], flowOn = !emptyFlags[LOOK.LUSH], creepOn = !emptyFlags[LOOK.LOONEY];
  const storm = { blockedFrac, deadest };

  // Candle ending removed (#7195795713, #7196436965); finale arrival beat left empty until owner picks replacement.
  const candles = [];
  // Trail width along the path still follows how much work landed in each stretch.
  const BINS = 128;
  const trail = new Float32Array(BINS);
  for (const d of done) {
    const x = giantX(d.f * ARRIVE);
    const b2 = Math.round(((x - X0) / (X1 - X0)) * (BINS - 1));
    for (let k = -4; k <= 4; k++) if (b2 + k >= 0 && b2 + k < BINS) trail[b2 + k] += 1 - Math.abs(k) / 5;
  }
  const peak = Math.max(1, ...trail);
  for (let k = 0; k < BINS; k++) trail[k] = 0.15 + 0.85 * Math.min(1, trail[k] / peak);

  // Scheduled in-world voice cues (story beats fire in every sprint; sprint data drives weather intensity, #7231154931, #7231213271, #7728147172).
  const voiceCues = [];
  const lushLook = looks.find((l) => l.id === LOOK.LUSH);
  if (lushLook) {
    const lushIdx = looks.indexOf(lushLook);
    const lushEndT = lushIdx + 1 < looks.length ? looks[lushIdx + 1].t : DURATION;
    const lushDur = Math.max(1.0, lushEndT - lushLook.t);
    // Same distance before the end of Lush as on the 27.83 s plate (25.4 s), on any plate length.
    const fogOffset = Math.max(0.5, Math.round((lushDur - (668 / 24 - LUSH_FOGWALL_VOICE_OFFSET_S)) * 1e6) / 1e6);
    voiceCues.push({
      id: 'lush-fogwall',
      look: LOOK.LUSH,
      worldT0: lushLook.t,
      offsetInWorld: +fogOffset.toFixed(3),
      t: +(lushLook.t + fogOffset).toFixed(3),
      audioSlot: 'voice/lush-fogwall.mp3',
      text: "Whoa—what's coming at us?",
      durationMs: 2200,
      syncKey: 'fogwall_voice_t',
    });
  }
  const stormLook = looks.find((l) => l.id === LOOK.STORM);
  if (stormLook) {
    const offsetInWorld = Math.max(0.5, Number(stormGiantRevealOffset) || STORM_GIANT_REVEAL_OFFSET_S);
    voiceCues.push({
      id: 'storm-giant-reveal',
      look: LOOK.STORM,
      worldT0: stormLook.t,
      offsetInWorld,
      t: +(stormLook.t + offsetInWorld).toFixed(3),
      audioSlot: 'voice/storm-giant-reveal.mp3',
      text: 'What… what is that!',
      durationMs: 2100,
      syncKey: 'giant_reveal_t',
    });
    if (plateMode) {
      voiceCues.push({
        id: 'mirage-whats-that',
        look: LOOK.STORM,
        worldT0: stormLook.t,
        offsetInWorld: MIRAGE_VO_T,
        t: +(stormLook.t + MIRAGE_VO_T).toFixed(3),
        audioSlot: 'voice/mirage-whats-that.mp3',
        text: "What's that?",
        durationMs: 1600,
        syncKey: 'mirage_vo_t',
      });
    }
  }

  // Plated Finale: owner line "Wow." plays at wow_vo_t (24.6 s) on the arrival close-up, replacing the old entry line.
  const dawnLook = looks.find((l) => l.id === LOOK.DAWN);
  if (plateMode && dawnLook) {
    voiceCues.push({
      id: 'finale-wow',
      look: LOOK.DAWN,
      worldT0: dawnLook.t,
      offsetInWorld: FINALE_WOW_VO_T,
      t: +(dawnLook.t + FINALE_WOW_VO_T).toFixed(3),
      audioSlot: 'voice/finale-wow.mp3',
      text: 'Wow.',
      durationMs: 1400,
      syncKey: 'wow_vo_t',
      replacesWorldLine: true,
    });
  }
  return { sprint, done, open, candles, trail, looks, beats, emptyWorlds, stormOn, flowOn, creepOn, storm, voiceCues, duration: DURATION };
}

// Style at time t: which two looks are on screen and how far the wipe has travelled.
export function sampleLook(tl, t) {
  let k = 0;
  while (k + 1 < tl.looks.length && tl.looks[k + 1].t <= t) k++;
  const cur = tl.looks[k], prev = tl.looks[Math.max(0, k - 1)];
  const w = (t - cur.t) / WIPE;
  return w < 1 && k > 0 && !cur.cut ? { from: prev.id, to: cur.id, wipe: smooth(clamp01(w)), t0: cur.t } : { from: cur.id, to: cur.id, wipe: 1, t0: cur.t };
}

// Colossal 6c (#7130803703): At each world entry, one low ground-level establishing shot on a long lens
// (28 deg FOV, strictly within 25-30 deg) looking up at the 105 u tortoise passing, with smooth ease in/out.
// Final camera position is selected via automatic raycast clearance pick in establishing.js.
export function sampleEstablishingShot(tl, t, gx = giantX(t)) {
  if (!tl?.looks?.length) return { weight: 0, entryKey: null, pos: [0, 0, 0], target: [0, 0, 0], fov: 28 };
  let weight = 0;
  let entryKey = null;
  for (const l of tl.looks.slice(1)) {
    if (l.t > ARRIVE - 4) continue;
    const localT = t - (l.t + 0.6);
    const dur = 4.2;
    if (localT <= 0 || localT >= dur) continue;
    const fadeIn = smooth(clamp01(localT / 0.75));
    const fadeOut = 1 - smooth(clamp01((localT - (dur - 0.85)) / 0.85));
    const w = fadeIn * fadeOut;
    if (w > weight) {
      weight = w;
      entryKey = `${l.id}@${l.t.toFixed(2)}`;
    }
  }
  return {
    weight,
    entryKey,
    pos: [gx + 86, 4.8, -50],
    target: [gx + 10, 34, 0],
    fov: 28,
  };
}

// The worlds as places: look k begins at the border where the giant stands at its beat time.
export function borders(tl) {
  return tl.looks.slice(1).map((l) => ({ x: giantX(l.t), id: l.id }));
}

// How much of a look is on screen right now (0..1), counting both sides of a wipe.
export function lookWeight(look, id) {
  return (look.from === id ? 1 - look.wipe : 0) + (look.to === id ? look.wipe : 0);
}

// Camera shots scaled for the 105-unit behemoth and 260-unit cathedral.
const shots = () => [ // a function: reads the current film's OPEN/ARRIVE/DURATION
  { a: 0, b: OPEN, pose: (gx, u) => ({ pos: [gx - 320 + 200 * smooth(u), 24 + 42 * smooth(u), -340 + 210 * smooth(u)], target: [gx + 12 + 12 * u, 36 - 4 * u, 0], fov: 40 + 6 * u }) },
  { a: OPEN, b: ARRIVE - 4, pose: (gx) => ({ pos: [gx - 110, 68, -145], target: [gx + 24, 34, 0], fov: 45 }) },
  // Ending wide shot stays on the SAME left/south flank (z = -245..-195) as the z = -52 balcony so the camera
  // pulls back smoothly over open air — NEVER flying straight across z = 0 inches over the shell rooftops!
  { a: ARRIVE - 4, b: DURATION, pose: (gx, u) => ({ pos: [-68 + 76 * smooth(u), 86 - 24 * smooth(u), -248 + 52 * smooth(u)], target: [168 - 10 * smooth(u), 44 - 6 * smooth(u), -10 + 4 * smooth(u)], fov: 44 }) },
];

const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

// Storm and crunch get their own framing on top of the base shot list.
export function sampleCamera(tl, t) {
  const SHOTS = shots();
  const gx = giantX(t);
  const shotAt = (s) => s.pose(gx, clamp01((t - s.a) / (s.b - s.a)));
  let i = SHOTS.findIndex((s) => t < s.b);
  if (i < 0) i = SHOTS.length - 1;
  let pose = shotAt(SHOTS[i]);
  const blend = i > 0 ? clamp01((t - SHOTS[i].a) / 1.5) : 1;
  if (blend < 1) {
    const p = shotAt(SHOTS[i - 1]), k = smooth(blend);
    pose = { pos: lerp(p.pos, pose.pos, k), target: lerp(p.target, pose.target, k), fov: p.fov + (pose.fov - p.fov) * k };
  }
  const look = sampleLook(tl, t), k = smooth(look.wipe);
  const weight = (id) => (look.from === id ? 1 - k : 0) + (look.to === id ? k : 0);
  const pushes = [
    // Blocker: low and looking up, the reference's framing.
    [weight(2), { pos: [gx - 46, 4, 35], target: [gx + 8, 23, 0] }],
    [weight(1) * (1 - smooth(clamp01((t - (ARRIVE - 5.5)) / 1.5))), { pos: [gx - 80, 56, 96], target: [gx + 16, 8, 0] }],
  ];
  // Crossings: before the giant reaches each border the camera drops in low and close behind it,
  // looking ahead through the seam into the next world; it follows through, then rises out.
  for (const l of tl.looks.slice(1)) {
    if (l.t > ARRIVE - 3) continue;                                   // the arrival has its own shot
    const wc = smooth(clamp01((t - (l.t - 5)) / 3)) * (1 - smooth(clamp01((t - (l.t + 5)) / 2.5)));
    if (wc > 0) pushes.push([wc, { pos: [gx - 26, 13, 50], target: [gx + 70, 14, -8] }]);
  }
  for (const [w, p] of pushes) if (w > 0) pose = { ...pose, pos: lerp(pose.pos, p.pos, w), target: lerp(pose.target, p.target, w) };
  // Handheld drift: slow, layered sines; deterministic so scrubbing stays exact.
  const still = 1 - 0.85 * weight(2); // the blocker holds a locked camera
  const d = (a, b, c) => (Math.sin(t * a + c) * 0.6 + Math.sin(t * b + c * 2.1) * 0.4) * still;
  pose.pos = [pose.pos[0] + d(0.31, 0.83, 0.0) * 0.9, pose.pos[1] + d(0.27, 0.71, 1.3) * 0.5, pose.pos[2] + d(0.23, 0.67, 2.7) * 0.7];
  pose.target = [pose.target[0] + d(0.19, 0.57, 3.1) * 0.35, pose.target[1] + d(0.21, 0.61, 4.2) * 0.25, pose.target[2]];
  return pose;
}
