// Debug switches for A/B performance tests: ?off=post,rays,dof,bloom,edges,grass,fish,dust,outlines,props,ocean,ride
// ?tonemap=old restores the legacy per-material Narkowicz ACES clamp in style.js (skipping post-Bloom AgX).
// ?lightmap=off disables baked UV1 lightmaps in stylize() for A/B comparison against procedural Lush shading.
// ?pace=on opts into adaptive 30 fps frame pacing on tier <= 1 GPUs (OFF by default per #7146108464).
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const off = new Set((params.get('off') || '').split(',').filter(Boolean));
export const on = (name) => !off.has(name);
export const offList = [...off];
export const OLD_TONEMAP = params.get('tonemap') === 'old';
export const LIGHTMAP_OFF = params.get('lightmap') === 'off';
export const PACE_ON = params.get('pace') === 'on';
export const PACE_OFF = !PACE_ON;
export const LIGHTNING_OFF = params.get('lightning') === 'off';
export const RAIN_OFF = params.get('rain') === 'off';
export const LUSH_GRADE_OLD = params.get('lushgrade') === 'old';
export const WATER_OLD = params.get('water') === 'old';
export const TOON_OFF = params.get('toon') === 'off';
export const COLLIDE_OFF = params.get('collide') === 'off';
export const INTERACT_OFF = params.get('interact') === 'off';
export const AMBIENT_OFF = params.get('ambient') === 'off';
export const HANDS_3D_OFF = params.get('hands3d') === 'off';
export const BUD_BLOOM_OFF = params.get('bloom') === 'off';
export const LUSH_CHUNKS_OFF = params.get('lushchunks') === 'off';
export const LUSH_MIST_ALL = params.get('lushmist') === 'all';
export const DPR_OVERRIDE = Number(params.get('dpr')) || 0;
// Plates are the shipped film (Lush, Storm, Finale as pre-rendered video); ?plate=off is the live-rendered A/B.
export const PLATE_MODE = params.get('plate') !== 'off';
export const PLATE_SRC = (() => {
  const v = params.get('plate');
  return v && v !== 'on' && v !== 'off' ? v : '';
})();
export const PLATE_TRACK_URL = params.get('track') || '';
export const LOONEY_RIDE_OFF = params.get('looneyride') === 'off';
export const LEGACY_WORLDS = params.get('worlds') === '6';
export const LEGACY_FINALE = params.get('finale') === 'legacy';
// ?finale=drink previews the drinking cutscene (drink.js, b4c722c clip) and its water-edge stop (X1 66). The Finale
// framing is still the owner's pick, so the default stays the kneel at X1 44 until they choose.
export const DRINK_FINALE = params.get('finale') === 'drink';
export const DEBUG_UI = params.get('debug') === '1';
export const SPRINT_PRESET = (params.get('sprint') || '').toLowerCase();
export const CARD_STYLE = (() => {
  const v = (params.get('card') || '').toLowerCase();
  return (v === 'spirit' || v === 'tag' || v === 'inscription') ? v : '';
})();
export const DEBUG_CAM = (params.get('cam') || '').toLowerCase();
// ?hands=live: the owner-approved live-reach hands (liveReach.js) on the procedural rig, for review until atelier's
// photoreal hand GLB lands and it becomes the default (#7789496498).
export const HANDS_LIVE = params.get('hands') === 'live';
// ?fog=end|flash|off: where the live Lush -> Storm fog wall engulfs the rider.
// end (default, owner #7930175045) = engulfs the rider before the cut into Storm/mirage;
// flash = on the plate's cues.flash_t; off = disable live fog wall.
export const FOG_MODE = (() => {
  const v = (params.get('fog') || '').toLowerCase();
  return v === 'off' || v === 'flash' ? v : 'end';
})();
// ?walk=heavy: flagged trial adding footstep-synced rider body roll/dip/neck sway on the plated Lush walk (#7877585250).
export const WALK_HEAVY = params.get('walk') === 'heavy';
