// Finale drinking cutscene (owner replaced the kneel; atelier b4c722c): the tortoise stops at the water edge,
// idle crossfades into giant.glb's 12 s `drink` clip, ripples at the mouth contacts, drips off the beak in the drip
// windows, then back to idle. Beats come from models/giant.drink_beats.json. Pure, so it scrubs exactly.

export const DRINK = Object.freeze({
  lead: 0.0, // s after ARRIVE the clip starts (the walk has eased to a stop by then)
  fade: 0.6, // s crossfade idle <-> drink at both ends
  sink: 0.7, // world units the root settles while drinking so the mouth meets the calm water (feet sink into sand)
  dripEvery: 0.38, // s between drips in a drip window
});

export const DRINK_BEATS_URL = 'models/giant.drink_beats.json';

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => v * v * (3 - 2 * v);

/**
 * Drink state at film time `t`. `beats` = drink_beats.json (null -> defaults matching b4c722c).
 * Returns { w, clipT, active, contactIdx, dripping } where w is the clip weight (0..1, eased at both ends).
 */
export function drinkState(t, arrive, beats = null) {
  const dur = Number(beats?.duration) || 12;
  const local = t - arrive - DRINK.lead;
  if (!Number.isFinite(local) || local <= 0) return { w: 0, clipT: 0, active: false, contactIdx: -1, dripping: false };
  const clipT = Math.min(local, dur);
  const w = smooth(clamp01(local / DRINK.fade)) * (1 - smooth(clamp01((local - dur) / DRINK.fade)));
  const contacts = Array.isArray(beats?.contacts) ? beats.contacts : [2.4, 7.6];
  const drips = Array.isArray(beats?.drips) ? beats.drips : [[4.6, 6.7], [9.6, 10.6]];
  let contactIdx = -1;
  for (let i = 0; i < contacts.length; i++) if (clipT >= contacts[i]) contactIdx = i;
  const dripping = local <= dur && drips.some(([a, b]) => clipT >= a && clipT <= b);
  return { w, clipT, active: w > 0, contactIdx, dripping };
}

/** Events between two film times (for one-shot ripples / drips); scrubbing backwards fires nothing. */
export function drinkEvents(prevT, t, arrive, beats = null) {
  const out = { contacts: [], drips: 0 };
  if (!(t > prevT) || t - prevT > 0.5) return out; // paused, rewound, or a seek: no burst of stale events
  const a = drinkState(prevT, arrive, beats), b = drinkState(t, arrive, beats);
  for (let i = a.contactIdx + 1; i <= b.contactIdx; i++) out.contacts.push(i);
  if (b.dripping) {
    const k0 = Math.floor(a.clipT / DRINK.dripEvery), k1 = Math.floor(b.clipT / DRINK.dripEvery);
    out.drips = Math.max(0, k1 - k0);
  }
  return out;
}
