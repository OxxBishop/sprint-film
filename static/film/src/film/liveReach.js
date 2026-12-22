// Live reach (owner-approved hands rebuild, atelier #7789496498): each hand reaches for its side's in-reach pod
// from the pod's LIVE position every frame. No baked reach clips and no reach times, so contact lands at any ride
// speed. Pure camera-local maths (+x right, +y up, -z forward, metres) with no THREE dependency, so tests can drive
// it frame by frame. Constants are the ones posted to atelier (#7789542092) for finger posing.

export const LIVE_HANDS = Object.freeze({
  railTopY: -0.32,
  railFrontZ: -1.08,
  rest: { R: [0.30, -0.30, -1.00], L: [-0.30, -0.30, -1.00] }, // wrist, palm on the rail top
  shoulder: { R: [0.50, -0.62, -0.36], L: [-0.52, -0.62, -0.36] }, // offscreen; the forearm stretches to it
  maxReach: 1.30, // shoulder -> fingertip
  handLen: 0.18, // wrist -> fingertip
  approach: 2.2, // m beyond full reach where the reach starts (~0.45 s of reach at the owner's 3 m/s pod pace)
  openGap: 0.35, // fingertip-to-pod-surface gap where the fingers start to open (s = 0)
  touchGap: 0.01, // contact
  caressGap: 0.02, // caress holds while within this
  behindZ: -0.55, // a pod nearer than this (passing beside/behind the rider) is let go
  railClear: 0.02, // the wrist never dips below rail top + this while over the rail band
  halfLife: 0.12, // s, how fast a jump in the goal (pod picked up / dropped) is absorbed; smooth motion has no lag
  fingerHalfLife: 0.06, // s, finger weights ease between channels (no snap on let-go)
  openAt: 0.6, // aperture peaks this far into the finger blend
});

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const lerp3 = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => { const x = clamp01(v); return x * x * (3 - 2 * x); };

/** Pick this side's pod to reach for: the nearest (by surface gap from the shoulder) that is still ahead. */
export function pickPod(side, pods, C = LIVE_HANDS) {
  const sh = C.shoulder[side];
  let best = null;
  let bestGap = Infinity;
  for (const p of pods || []) {
    if (!p || p.side !== side || !Array.isArray(p.pos) || p.pos[2] > C.behindZ) continue;
    // A viewer's tap (forceW) wins over passing pods for its short life.
    const gap = len(sub(p.pos, sh)) - (p.radius || 0) - (Number.isFinite(p.forceW) ? 1e3 : 0);
    if (gap < bestGap) { bestGap = gap; best = p; }
  }
  return best;
}

/**
 * Where the hand wants to be for `pod` (camera-local): fingertip on the pod's surface point facing the shoulder,
 * clamped to full arm reach, and how strongly it reaches (w 0..1, by how far the pod is beyond full reach).
 */
export function reachGoal(side, pod, C = LIVE_HANDS) {
  const sh = C.shoulder[side];
  const toPod = sub(pod.pos, sh);
  const dist = len(toPod) || 1e-6;
  const dir = scale(toPod, 1 / dist);
  const surface = dist - (pod.radius || 0);
  const tip = add(sh, scale(dir, Math.min(surface, C.maxReach)));
  const wrist = sub(tip, scale(dir, C.handLen));
  // A pod passing inside comfortable reach (minReach, when set: the rig's hand plus some forearm) is let go over 15 cm,
  // instead of folding the wrist back to the shoulder.
  const near = Number.isFinite(C.minReach) ? smooth((surface - C.minReach) / 0.15) : 1;
  const w = Math.max(Math.min(1 - smooth((surface - C.maxReach) / C.approach), near), Number.isFinite(pod.forceW) ? pod.forceW : 0);
  return { wrist, tip, dir, w };
}

/** Finger channel weights (sum 1) from the blend s and the contact phase. Channels match atelier's clips. */
export function fingerWeights(s, phase, C = LIVE_HANDS) {
  const out = { rest: 0, open: 0, touch: 0, caress: 0, lift: 0 };
  if (phase === 'touch' || phase === 'caress') { out[phase] = 1; return out; }
  if (phase === 'lift') { out.lift = clamp01(s); out.rest = 1 - out.lift; return out; }
  if (s <= C.openAt) { const k = s / C.openAt; out.open = k; out.rest = 1 - k; return out; }
  const k = (s - C.openAt) / (1 - C.openAt);
  out.touch = k;
  out.open = 1 - k;
  return out;
}

/** One hand's live reach state machine. step() once per frame with the side's pods (camera-local). */
export function createLiveReachHand(side, C = LIVE_HANDS) {
  const st = {
    side,
    wrist: [...C.rest[side]],
    vel: [0, 0, 0],
    offset: [0, 0, 0], // wrist - goal: the part still being absorbed after a jump
    prevGoal: null,
    fingers: { rest: 1, open: 0, touch: 0, caress: 0, lift: 0 },
    tip: [...C.rest[side]],
    dir: [0, 0, -1],
    w: 0,
    s: 0,
    gap: Infinity,
    phase: 'rest', // rest | reach | touch | caress | lift
    podId: null,
    contacted: false,
  };

  function step(dt, pods, { restOffset = [0, 0, 0] } = {}) {
    // restOffset (breathing, brace) moves smoothly, so it rides the goal like a moving pod does.
    const h = Math.min(Math.max(dt || 0, 0), 0.1);
    const pod = pickPod(side, pods, C);
    const switched = (pod?.id ?? null) !== st.podId;
    if (switched) { st.podId = pod?.id ?? null; st.contacted = false; }
    const rest = add(C.rest[side], restOffset);
    let goal = rest;
    let dir = [0, 0, -1];
    let w = 0;
    if (pod) {
      const g = reachGoal(side, pod, C);
      w = g.w;
      dir = g.dir;
      goal = lerp3(rest, g.wrist, w);
    }
    // Never through the rail: over the rail band (its depth, front to back) the wrist stays above its top. Inside the
    // balcony, nearer than the rail's back edge, a hand following a pod past the rider may go lower.
    const overRail = (p) => p[2] > C.railFrontZ - 0.12 && p[2] < (Number.isFinite(C.railBackZ) ? C.railBackZ + 0.12 : Infinity);
    if (overRail(goal) && goal[1] < C.railTopY + C.railClear) goal = [goal[0], C.railTopY + C.railClear, goal[2]];

    // The wrist rides the goal exactly while it moves smoothly (contact on a moving pod needs zero lag); only a jump
    // (pod picked up or dropped, rest offset change) becomes an offset, absorbed by a critically damped spring.
    if (st.prevGoal && switched) st.offset = add(st.offset, sub(st.prevGoal, goal));
    st.prevGoal = goal;
    const omega = (Math.LN2 / C.halfLife) * 1.678;
    const e = Math.exp(-omega * h);
    for (let i = 0; i < 3; i++) {
      const tmp = (st.vel[i] + omega * st.offset[i]) * h;
      st.vel[i] = (st.vel[i] - omega * tmp) * e;
      st.offset[i] = (st.offset[i] + tmp) * e;
      st.wrist[i] = goal[i] + st.offset[i];
    }
    st.w = w;
    st.dir = lerp3([0, 0, -1], dir, w);
    const dl = len(st.dir) || 1;
    st.dir = scale(st.dir, 1 / dl);
    st.tip = add(st.wrist, scale(st.dir, C.handLen));

    const prevGap = st.gap;
    st.gap = pod ? len(sub(pod.pos, st.tip)) - (pod.radius || 0) : Infinity;
    // Never through the pod: a fingertip that would end up inside it (a pod sweeping over a hand that is letting go)
    // slides out along the pod's surface normal, wrist with it, so the hand glides over the pod.
    const allow = pod?.sizeClass === 'caress' ? C.caressGap : C.touchGap;
    if (pod && st.gap < -allow) {
      const out = sub(st.tip, pod.pos);
      const ol = len(out);
      const push = scale(ol > 1e-6 ? scale(out, 1 / ol) : scale(st.dir, -1), -allow - st.gap);
      st.wrist = add(st.wrist, push);
      st.tip = add(st.tip, push);
      // The rail is solid and the pod is not: the rail still wins.
      const lift = overRail(st.wrist) ? C.railTopY + C.railClear - st.wrist[1] : 0;
      if (lift > 0) { st.wrist[1] += lift; st.tip[1] += lift; }
      st.gap = len(sub(pod.pos, st.tip)) - (pod.radius || 0);
    }
    st.s = Number.isFinite(st.gap) ? clamp01(1 - st.gap / C.openGap) * w : 0;
    if (pod && st.gap <= C.touchGap) st.contacted = true;
    const caress = pod?.sizeClass === 'caress';
    if (!pod || w <= 0.001) st.phase = 'rest';
    else if (st.contacted && st.gap <= (caress ? C.caressGap : C.touchGap)) st.phase = caress ? 'caress' : 'touch';
    else if (st.contacted && st.gap > prevGap - 1e-6) st.phase = 'lift';
    else st.phase = 'reach';
    const target = fingerWeights(st.s, st.phase, C);
    const k = 1 - Math.exp((-Math.LN2 * h) / C.fingerHalfLife);
    for (const key of Object.keys(st.fingers)) st.fingers[key] += (target[key] - st.fingers[key]) * k;
    return st;
  }

  return { step, state: st };
}
