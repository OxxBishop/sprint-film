// Finale sound cues, from the plate's own track (finale_cut.track.json cues): the tortoise's sips are heard, a few
// drips fall off the beak as it lifts between them, and the music hushes while the head lowers to the first sip so
// that sip lands in near-silence. Pure (film-local time in, events / gain out), so it scrubs exactly.

export const FINALE_SOUND = Object.freeze({
  drips: [0.9, 1.5, 2.2], // s after each sip; dropped if they'd fall after the next sip or the rise
  hushDepth: 0.7, // the swell falls to 30 % for the first sip
  hushIn: 1.0, // s to fall, ending at the head-lower cue
  hushOut: 1.6, // s to recover after the first sip
});

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const smooth = (v) => { const x = Math.min(1, Math.max(0, v)); return x * x * (3 - 2 * x); };

/** Cue times from a Finale track, or null when the track has no sips (legacy live Finale: no cue sounds). */
export function finaleCues(track) {
  const c = track?.cues;
  const sips = Array.isArray(c?.drink_t) ? c.drink_t.map(num).filter((v) => v !== null).sort((a, b) => a - b) : [];
  if (!sips.length) return null;
  const rise = num(c.rise_t) ?? num(c.fade_t) ?? num(c.end_t);
  // The head starts lowering 1.8 s before the first sip (atelier's note: lowers 13.6-15.4).
  const lower = Math.max(0, sips[0] - 1.8);
  const events = [];
  sips.forEach((s, i) => {
    events.push({ t: s, kind: 'sip', id: `sip${i}` });
    const until = Math.min(sips[i + 1] ?? Infinity, rise ?? Infinity);
    FINALE_SOUND.drips.forEach((d, j) => { if (s + d < until - 0.2) events.push({ t: s + d, kind: 'drip', id: `drip${i}.${j}`, k: j }); });
  });
  // Owner 2026-12-22 (sample 1b): splashes on the outside-shot landings, the lantern lights' shimmer to the cathedral, its bell.
  const landings = Array.isArray(c.landing_t) ? c.landing_t.map(num).filter((v) => v !== null) : [];
  return { sips, lower, rise, events: events.sort((a, b) => a.t - b.t), landings, lights: num(c.lights_leave_lantern_t), arrive: num(c.arrive_t) };
}

const _footfalls = new WeakMap();
/**
 * Owner 2026-12-22 ("the thuds should be in accordance with the tortoise's footsteps"): a plate's footfalls are the
 * dips of its baked walk bob (camera height minus its 2 s running mean, lowest point within +-1.25 s, deeper than
 * 3 cm): the moment the tortoise's weight lands. Lush dips every ~3.2 s. Plate-local seconds, cached per track.
 */
export function plateFootfalls(track) {
  const fr = track?.frames;
  if (!Array.isArray(fr) || fr.length < 10) return [];
  if (_footfalls.has(track)) return _footfalls.get(track);
  const z = fr.map((f) => (Array.isArray(f.pos) ? Number(f.pos[2]) : Number(f.pos?.z)) || 0);
  const fps = Number(track.fps) || 24, W = Math.round(fps), R = Math.round(fps * 1.25), n = z.length;
  const pre = [0]; for (const v of z) pre.push(pre[pre.length - 1] + v);
  const d = z.map((v, i) => { const a = Math.max(0, i - W), b = Math.min(n, i + W); return v - (pre[b] - pre[a]) / (b - a); });
  const out = [];
  for (let i = 1; i < n - 1; i++) {
    if (d[i] > -0.03) continue;
    let low = true;
    for (let j = Math.max(0, i - R); j <= Math.min(n - 1, i + R) && low; j++) if (d[j] < d[i] || (d[j] === d[i] && j < i)) low = false;
    if (low) out.push(Number.isFinite(fr[i].t) ? fr[i].t : i / fps);
  }
  _footfalls.set(track, out);
  return out;
}

/** Events crossed going forward from prevT to t (film-local seconds). A jump back or a long skip fires nothing. */
export function finaleEventsBetween(cues, prevT, t) {
  if (!cues) return [];
  return cues.events.filter((e) => cueCrossed(e.t, prevT, t));
}

/** A plate cue at `at` (plate-local s) fires when normal forward playback crosses it; seeks (> 0.5 s) fire nothing. */
export function cueCrossed(at, prevT, t) {
  return Number.isFinite(at) && prevT !== null && t > prevT && t - prevT <= 0.5 && at > prevT && at <= t;
}

/** Swell multiplier (1 = untouched): eases down into the head-lower, holds to the first sip, recovers after it. */
export function finaleHush(cues, t) {
  if (!cues || !Number.isFinite(t)) return 1;
  const s = cues.sips[0];
  const down = smooth((t - (cues.lower - FINALE_SOUND.hushIn)) / FINALE_SOUND.hushIn);
  const up = smooth((t - s) / FINALE_SOUND.hushOut);
  return 1 - FINALE_SOUND.hushDepth * down * (1 - up);
}
