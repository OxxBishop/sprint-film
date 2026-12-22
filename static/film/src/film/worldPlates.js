import * as THREE from 'three';
import { LOOK } from './style';
import { buildSyntheticCameraTrack } from './cameraTrack';
import { createVideoPlateLayer } from './videoPlate';
import { FINALE_PLATE_DURATION, LUSH_PLATE_DURATION, STORM_PLATE_DURATION } from './timeline';

/**
 * Data-driven multi-world video-plate registry (#7230681516).
 * Adding Storm, Looney, or Finale plates requires ONLY one config entry here + its
 * plate/track/reach files — zero new Stage.jsx code.
 */
export const DEFAULT_HIDE_LIVE_LAYERS = Object.freeze([
  'sky',
  'ground',
  'fish',
  'dust',
  'front',
  'footPuffs',
  'giant',
  'balcony',
  'scaleCues',
  'stormLightning',
  'looneySky',
  'worldAir',
  'props',
  'cathedral',
  'ocean',
  'awakening',
  'grass',
]);

// Rider view (owner, #7772034908): in plated worlds the live balcony AND the live tortoise (giant.glb) stay, the
// tortoise seated under the plate camera (Stage places it), so its head/shell sit in the right periphery as in the old film.
export const RIDER_LIVE_LAYERS = Object.freeze(['balcony', 'giant']);
export const RIDER_HIDE_LIVE_LAYERS = Object.freeze(
  DEFAULT_HIDE_LIVE_LAYERS.filter((layer) => !RIDER_LIVE_LAYERS.includes(layer)),
);
export const STORM_HIDE_LIVE_LAYERS = RIDER_HIDE_LIVE_LAYERS;
// Finale cut: a static third-person shot of the cathedral, so nothing live stays, the rider's hands included. (Stage
// also drops the live cathedral's issue panes in plate mode: their tags would land off the rendered cathedral.)
export const FINALE_HIDE_LIVE_LAYERS = Object.freeze([...DEFAULT_HIDE_LIVE_LAYERS, 'hands']);

export const WORLD_PLATE_CONFIGS = Object.freeze({
  [LOOK.LUSH]: Object.freeze({
    look: LOOK.LUSH,
    id: 'lush',
    webm: null,
    mp4: 'plates/lush.mp4',
    trackUrl: 'plates/lush.track.json',
    reachUrl: 'models/lush/pod_reach.json',
    colorsUrl: 'models/lush/fruit_colors.json',
    defaultDuration: LUSH_PLATE_DURATION,
    // Keep live balcony visible so rider hands rest on the rail and cup/caress the 6 live 3D in-reach pods (#7676373297)
    hideLiveLayers: RIDER_HIDE_LIVE_LAYERS,
  }),
  [LOOK.STORM]: Object.freeze({
    look: LOOK.STORM,
    id: 'storm',
    webm: null,
    mp4: 'plates/mirage_storm.mp4',
    trackUrl: 'plates/mirage_storm.track.json',
    defaultDuration: STORM_PLATE_DURATION,
    hideLiveLayers: STORM_HIDE_LIVE_LAYERS,
  }),
  [LOOK.DAWN]: Object.freeze({
    look: LOOK.DAWN,
    id: 'finale',
    webm: null,
    mp4: 'plates/finale_cut.mp4',
    trackUrl: 'plates/finale_cut.track.json',
    defaultDuration: FINALE_PLATE_DURATION,
    hideLiveLayers: FINALE_HIDE_LIVE_LAYERS,
  }),
});

/**
 * Resolve per-world plate configs, applying optional `?plate=<url>&track=<url>` overrides to Lush.
 */
export function resolveWorldPlateConfigs(baseConfigs = WORLD_PLATE_CONFIGS, { plateSrc = '', trackUrl = '' } = {}) {
  const out = {};
  for (const [k, cfg] of Object.entries(baseConfigs || {})) {
    if (!cfg) continue;
    const look = Number.isFinite(cfg.look) ? cfg.look : Number(k);
    const entry = { ...cfg, look, hideLiveLayers: [...(cfg.hideLiveLayers || DEFAULT_HIDE_LIVE_LAYERS)] };
    if (look === LOOK.LUSH) {
      if (plateSrc) {
        const isWebm = /\.webm(\?|$)/i.test(plateSrc);
        entry.webm = isWebm ? plateSrc : null;
        entry.mp4 = isWebm ? null : plateSrc;
      }
      if (trackUrl) entry.trackUrl = trackUrl;
    }
    out[look] = entry;
  }
  return out;
}

/**
 * Find the timeline window `[t0, t1]` for a given `look` inside `tl.looks`.
 */
export function getWorldTimeWindow(tl, look, fallbackDuration = 30.0) {
  const looks = tl?.looks;
  if (Array.isArray(looks) && looks.length > 0) {
    const idx = looks.findIndex((l) => l.id === look);
    if (idx >= 0) {
      const t0 = Number(looks[idx].t) || 0;
      const t1 = idx + 1 < looks.length ? Number(looks[idx + 1].t) : Number(tl.duration || t0 + fallbackDuration);
      return { t0, t1, duration: Math.max(0.1, t1 - t0) };
    }
  }
  return { t0: 0, t1: fallbackDuration, duration: fallbackDuration };
}

/**
 * Data-driven multi-world plate manager (#7230681516).
 * Manages one `createVideoPlateLayer` per configured world, switches active plate cleanly as
 * `look` transitions, pauses inactive plates, and returns the exact `hideLiveLayers` set.
 */
export function createWorldPlateManager({
  configs = WORLD_PLATE_CONFIGS,
  enabled = false,
  muted = true,
  loop = false,
  videoFactory = null,
  onHoldChange = null,
  layerFactory = createVideoPlateLayer,
} = {}) {
  const group = new THREE.Group();
  group.name = 'world-plate-manager';

  const entries = new Map();
  if (enabled && configs) {
    for (const [k, cfg] of Object.entries(configs)) {
      if (!cfg) continue;
      const look = Number.isFinite(cfg.look) ? cfg.look : Number(k);
      const layer = layerFactory({
        webm: cfg.webm || null,
        mp4: cfg.mp4 || null,
        track: cfg.track || buildSyntheticCameraTrack({ world: cfg.id || String(look), fps: 24, duration: cfg.defaultDuration || 30.0 }),
        muted,
        loop,
        videoFactory,
        onHoldChange: (h) => onHoldChange?.(h ? { ...h, look } : null),
      });
      layer.object.visible = false;
      group.add(layer.object);
      entries.set(look, {
        look,
        config: cfg,
        layer,
        hideSet: new Set(cfg.hideLiveLayers || DEFAULT_HIDE_LIVE_LAYERS),
      });
    }
  }

  let activeLook = null;

  return {
    object: group,
    enabled: Boolean(enabled),
    get configs() {
      return [...entries.values()].map((e) => e.config);
    },
    hasWorld(look) {
      return entries.has(look);
    },
    getConfig(look) {
      return entries.get(look)?.config || null;
    },
    getLayer(look) {
      return entries.get(look)?.layer || null;
    },
    getActiveLook() {
      return activeLook;
    },
    setTrack(look, track) {
      entries.get(look)?.layer?.setTrack(track);
    },
    getTrack(look) {
      return entries.get(look)?.layer?.getTrack?.() || null;
    },
    getActiveHold() {
      if (activeLook != null) {
        const h = entries.get(activeLook)?.layer?.getActiveHold?.();
        if (h) return { ...h, look: activeLook };
      }
      for (const e of entries.values()) {
        const h = e.layer.getActiveHold?.();
        if (h) return { ...h, look: e.look };
      }
      return null;
    },
    resumeHold() {
      const target = activeLook != null ? entries.get(activeLook) : null;
      if (target) {
        const res = target.layer.resumeHold();
        if (res.resumed) return { ...res, look: target.look };
      }
      for (const e of entries.values()) {
        const res = e.layer.resumeHold();
        if (res.resumed) return { ...res, look: e.look };
      }
      return { resumed: false, resumeTime: null, look: null };
    },
    resetHolds() {
      for (const e of entries.values()) e.layer.resetHolds();
    },
    pauseAll() {
      for (const e of entries.values()) e.layer.pause();
    },
    /**
     * Evaluate active world plate for film time `t` and current `look`.
     * During a paint wipe out of a plated world into an unplated world (`fromLook !== look && wipe < 0.85`),
     * holds the outgoing plate cleanly behind the paint smear so raw live 3D geometry never pops in mid-wipe (#7661540336).
     * Returns `{ active, look, config, layer, hideSet, localT, t0, plateStep, wipingOut }`.
     */
    update(camera, { look, fromLook = null, wipe = 1, t = 0, tl = null, dt = 0, playing = true, rate = 1.0, inGallery = false, mode = 'film', ready = true } = {}) {
      let entry = (enabled && mode === 'film' && !inGallery) ? entries.get(look) : null;
      let wipingOut = false;
      if (!entry && enabled && mode === 'film' && !inGallery && fromLook != null && fromLook !== look && wipe < 0.85) {
        const outEntry = entries.get(fromLook);
        if (outEntry) {
          entry = outEntry;
          wipingOut = true;
        }
      }
      let isActive = false;
      let localT = 0;
      let t0 = 0;
      let plateStep = null;

      if (entry) {
        const win = getWorldTimeWindow(tl, entry.look, entry.config.defaultDuration || 30.0);
        t0 = win.t0;
        const plateDur = entry.layer.getDuration?.() || entry.config.defaultDuration || win.duration;
        if (wipingOut) {
          localT = Math.max(0, plateDur - 0.06);
          isActive = true;
        } else {
          localT = Math.max(0, t - t0);
          // A window cut to the plate holds its last frame until the next world takes over: one live 3D frame in between
          // builds every old world shader at the cut (1-11 s freeze).
          const fits = win.duration <= plateDur + 0.1;
          isActive = fits || localT < plateDur - 0.02;
          if (fits) localT = Math.min(localT, Math.max(0, plateDur - 0.021));
        }
      }

      activeLook = isActive ? entry.look : null;

      for (const e of entries.values()) {
        const isThis = isActive && e.look === entry.look;
        e.layer.object.visible = isThis;
        if (!isThis) e.layer.pause();
      }

      if (isActive && entry && ready) {
        plateStep = entry.layer.update(camera, { t: localT, dt, playing: wipingOut ? false : playing, rate });
      }

      const mediaTime = Number.isFinite(plateStep?.mediaTime) ? plateStep.mediaTime : localT;

      return {
        active: isActive,
        look: activeLook,
        config: isActive ? entry.config : null,
        layer: isActive ? entry.layer : null,
        hideSet: isActive ? entry.hideSet : null,
        localT,
        mediaTime,
        t0,
        plateStep,
        wipingOut,
      };
    },
    dispose() {
      for (const e of entries.values()) e.layer.dispose();
      entries.clear();
      activeLook = null;
    },
  };
}
