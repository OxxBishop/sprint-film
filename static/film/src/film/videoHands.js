import * as THREE from 'three';
import { LOOK } from './style';

// Pre-rendered <video>-texture hands layer (#7133510950):
// - Plays offline Cycles-rendered alpha WebM (VP9 + alpha) clips composited over the ride frame.
// - Safari fallback note: Safari does not support VP9 alpha in WebM reliably; when deployed with
//   Safari support, supply a companion HEVC-with-alpha (.mov / .mp4, codec hvc1) source alongside
//   each .webm clip (see VIDEO_HANDS_MANIFEST[*][*].hevc).
// - Triggered by existing hands events (reach_touch, brush_hold, recoil, calibrate, idle_rest).
// - Falls back cleanly to the existing live 3D hands whenever codec support or clip files are absent.

export const VIDEO_HANDS_WORLD_NAMES = Object.freeze({
  [LOOK.DAY]: 'day',
  [LOOK.NIGHT]: 'night',
  [LOOK.STORM]: 'storm',
  [LOOK.DAWN]: 'finale',
  [LOOK.LUSH]: 'lush',
  [LOOK.PENCIL]: 'pencil',
  [LOOK.LOONEY]: 'looney',
});

export const VIDEO_HANDS_GESTURES = Object.freeze([
  'idle_rest',
  'reach_touch',
  'brush_hold',
  'recoil',
  'calibrate',
]);

export function clipUrlsFor(lookId, gesture, basePath = 'video/hands') {
  const world = VIDEO_HANDS_WORLD_NAMES[lookId] || 'lush';
  const g = VIDEO_HANDS_GESTURES.includes(gesture) ? gesture : 'idle_rest';
  return {
    webm: `${basePath}/${world}-${g}.webm`,
    // Safari HEVC-with-alpha fallback (requires companion .mov encoded via ffmpeg/AVFoundation hevc_videotoolbox -alpha_quality 0.75)
    hevc: `${basePath}/${world}-${g}.mov`,
  };
}

export function detectAlphaVideoCodec(videoEl = null, ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const v = videoEl || (typeof document !== 'undefined' ? document.createElement('video') : null);
  if (!v || typeof v.canPlayType !== 'function') return null;

  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
  if (isSafari) {
    // Safari requires HEVC-with-alpha in QuickTime/MP4 container (hvc1)
    if (v.canPlayType('video/mp4; codecs="hvc1"') || v.canPlayType('video/quicktime')) {
      return 'hevc';
    }
    return null;
  }

  if (v.canPlayType('video/webm; codecs="vp9"') || v.canPlayType('video/webm; codecs="vp09.00.10.08"')) {
    return 'webm';
  }
  if (v.canPlayType('video/mp4; codecs="hvc1"')) {
    return 'hevc';
  }
  return null;
}

// Manifest of available pre-rendered alpha clips under static/film/public/video/hands/.
// Empty by default so zero 404 requests are issued until real Cycles-rendered clips are delivered (#7146108464).
// Shape when populated: { lush: { idle_rest: ['webm', 'hevc'], reach_touch: ['webm'] }, ... }
export const VIDEO_HANDS_MANIFEST = Object.freeze({});

export function hasManifestClip(manifest, lookId, gesture, codec) {
  if (!manifest || !codec) return false;
  const world = VIDEO_HANDS_WORLD_NAMES[lookId] || 'lush';
  const g = VIDEO_HANDS_GESTURES.includes(gesture) ? gesture : 'idle_rest';
  const entry = manifest[world]?.[g];
  if (!entry) return false;
  if (entry === true) return true;
  if (Array.isArray(entry)) return entry.includes(codec);
  if (typeof entry === 'object') return Boolean(entry[codec]);
  return false;
}

export function createVideoHandsLayer({
  enabled = true,
  basePath = 'video/hands',
  manifest = VIDEO_HANDS_MANIFEST,
  createVideoElement = null,
  codecOverride = null,
} = {}) {
  const group = new THREE.Group();
  group.name = 'video-hands-layer';
  group.visible = false;

  const hasAnyClip = Boolean(manifest && Object.keys(manifest).length > 0);
  const activeEnabled = Boolean(enabled && hasAnyClip);

  const makeVideo = createVideoElement || (() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('video');
    el.muted = true;
    el.playsInline = true;
    // Omit crossOrigin for same-origin bundled clips (Forge Custom UI static CDN); only set it if loading cross-origin.
    if (/^https?:\/\//i.test(basePath)) el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    return el;
  });

  const videoEl = activeEnabled ? makeVideo() : null;
  const codec = activeEnabled ? (codecOverride ?? detectAlphaVideoCodec(videoEl)) : null;

  let texture = null;
  if (videoEl && codec) {
    texture = new THREE.VideoTexture(videoEl);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
  }

  // Fullscreen screen-space quad rendered on top of the 3D scene with alpha blending (no depth clipping)
  const geo = new THREE.PlaneGeometry(2, 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: texture },
      uOpacity: { value: 1.0 },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        vec4 c = texture2D(uMap, vUv);
        if (c.a <= 0.004) discard;
        gl_FragColor = vec4(c.rgb, c.a * uOpacity);
      }
    `,
  });

  const quad = new THREE.Mesh(geo, mat);
  quad.name = 'video-hands-quad';
  quad.frustumCulled = false;
  quad.renderOrder = 999;
  group.add(quad);

  let currentKey = '';
  let currentGesture = 'idle_rest';
  let currentLook = LOOK.LUSH;
  let clipReady = false;
  const failedClips = new Set();

  if (videoEl) {
    videoEl.addEventListener?.('loadeddata', () => { clipReady = true; });
    videoEl.addEventListener?.('playing', () => { clipReady = true; });
    videoEl.addEventListener?.('error', () => {
      if (currentKey) failedClips.add(currentKey);
      clipReady = false;
      group.visible = false;
    });
    videoEl.addEventListener?.('ended', () => {
      if (currentGesture !== 'idle_rest') {
        triggerGesture('idle_rest', currentLook);
      }
    });
  }

  function triggerGesture(gesture = 'idle_rest', lookId = currentLook) {
    currentGesture = VIDEO_HANDS_GESTURES.includes(gesture) ? gesture : 'idle_rest';
    currentLook = lookId;
    if (!videoEl || !codec || !hasManifestClip(manifest, currentLook, currentGesture, codec)) {
      clipReady = false;
      group.visible = false;
      return false;
    }
    const urls = clipUrlsFor(currentLook, currentGesture, basePath);
    const src = codec === 'hevc' ? urls.hevc : urls.webm;
    const key = `${currentLook}:${currentGesture}:${codec}`;
    if (failedClips.has(key)) {
      clipReady = false;
      group.visible = false;
      return false;
    }
    if (currentKey === key) return clipReady;
    currentKey = key;
    clipReady = false;
    videoEl.loop = currentGesture === 'idle_rest' || currentGesture === 'brush_hold';
    videoEl.src = src;
    try {
      const p = videoEl.play?.();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          failedClips.add(key);
          clipReady = false;
          group.visible = false;
        });
      }
    } catch {
      failedClips.add(key);
      clipReady = false;
      group.visible = false;
    }
    return true;
  }

  return {
    object: group,
    codec,
    get gesture() { return currentGesture; },
    get lookId() { return currentLook; },
    isActive() {
      return Boolean(enabled && videoEl && codec && clipReady && group.visible);
    },
    triggerGesture,
    // Mirror hands.js event hooks so Stage.jsx can drive both layers from the same events
    onReach(lookId = currentLook) { return triggerGesture('reach_touch', lookId); },
    onBrush(active, lookId = currentLook) { return triggerGesture(active ? 'brush_hold' : 'idle_rest', lookId); },
    onRecoil(lookId = currentLook) { return triggerGesture('recoil', lookId); },
    onCalibrate(lookId = currentLook) { return triggerGesture('calibrate', lookId); },
    update({ rw = 0, lookId = currentLook } = {}) {
      if (lookId !== currentLook && rw > 0.25) {
        triggerGesture(currentGesture, lookId);
      }
      const show = Boolean(enabled && videoEl && codec && clipReady && rw > 0.25);
      group.visible = show;
      mat.uniforms.uOpacity.value = Math.min(1, Math.max(0, (rw - 0.25) / 0.25));
      return show;
    },
    dispose() {
      if (videoEl) {
        try { videoEl.pause?.(); } catch {}
        videoEl.src = '';
      }
      texture?.dispose();
      geo.dispose();
      mat.dispose();
    },
  };
}
