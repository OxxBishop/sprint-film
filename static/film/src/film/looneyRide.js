import * as THREE from 'three';
import { LOOK } from './style';
import { WIPE } from './timeline';
import { getWorldTimeWindow } from './worldPlates';
import { pickSupportedPlateSource } from './videoPlate';

/**
 * Painted Looney Ride Video Integration (#7621698708).
 *
 * Plays atelier's pre-rendered 16:9 24 fps forward-travel painted ride video as a single
 * fullscreen NDC quad (`renderOrder = 400`, behind live 3D hands at `500` & videoHands at `999`,
 * in front of all world 3D meshes) with:
 * - Cover-fit centre crop on any viewport aspect (including portrait phones).
 * - Oversized pan (max +/-3% X, +/-2% Y) and gentle lean zoom (max +4%) driven by pointer/wheel.
 * - Wet-paint wipe coordination: holds frame 0 during Storm->Looney wipe-in, starts playback
 *   once wipe-in completes, syncs pause/scrub to film clock, and holds last frame during
 *   Looney->Finale wipe-out.
 * - Preload during Storm + automatic poster fallback if autoplay is blocked or decode stalls.
 * - Single THREE.VideoTexture, 1 draw call, zero extra render passes.
 */

export const LOONEY_RIDE_ASSETS = Object.freeze({
  mp4: 'video/looney_ride_1080.mp4',
  webm: 'video/looney_ride_1080.webm',
  poster: 'video/looney_ride_poster.jpg',
});

export const LOONEY_RIDE_VIDEO_ASPECT = 16 / 9;
export const LOONEY_RIDE_DEFAULT_DURATION = 528 / 24; // 22.0 s (528 frames @ 24 fps, matches window between wipes)
export const LOONEY_RIDE_OVERSCAN = 1.065; // > 1/(1 - 2*0.03) so +/-3% X & +/-2% Y pan never exposes edges
export const LOONEY_RIDE_RIGHT_ANCHOR_X = 0.84; // keeps right edge of trail, lantern post, and tortoise head (0.676..0.80) in frame on narrow screens
export const LOONEY_RIDE_CX_EASE_TAU = 0.10; // ~0.30 s (3*tau = 95%) smooth ease on resize/rotation
export const LOONEY_RIDE_MAX_PAN_X = 0.03;
export const LOONEY_RIDE_MAX_PAN_Y = 0.02;
export const LOONEY_RIDE_MAX_ZOOM = 0.04; // max +4% gentle zoom (1.00 .. 1.04)
export const LOONEY_RIDE_RENDER_ORDER = 400; // in front of world 3D (<=0), behind live hands (500 / 999)
export const LOONEY_HANDS_RENDER_ORDER = 500;
export const LOONEY_STALL_FALLBACK_SEC = 1.25;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp01 = (v) => clamp(v, 0, 1);
const smoothstep = (e0, e1, x) => {
  const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * Compute cover-fit crop UV scale & offset for a 16:9 video plane on any aspect ratio,
 * sliding the crop right on narrow/portrait screens so the right edge of the trail, lantern post,
 * and tortoise head (x = 0.676..0.80) stay framed (`cx = clamp(max(0.5, 0.84 - w/2), w/2, 1 - w/2)`),
 * with subtle oversized look-around pan (+/-3% X, +/-2% Y) and gentle lean zoom (max +4%).
 */
export function computeLooneyCoverUv({
  viewAspect = 16 / 9,
  videoAspect = LOONEY_RIDE_VIDEO_ASPECT,
  panX = 0,
  panY = 0,
  zoom = 1,
  overscan = LOONEY_RIDE_OVERSCAN,
  cxOverride = null,
} = {}) {
  const va = Number.isFinite(viewAspect) && viewAspect > 0.05 ? viewAspect : LOONEY_RIDE_VIDEO_ASPECT;
  const srcA = Number.isFinite(videoAspect) && videoAspect > 0.05 ? videoAspect : LOONEY_RIDE_VIDEO_ASPECT;

  // Cover-fit: fill viewport completely without letterboxing or stretching.
  const baseScaleX = va < srcA ? va / srcA : 1.0;
  const baseScaleY = va > srcA ? srcA / va : 1.0;

  const clampedPanX = clamp(Number(panX) || 0, -LOONEY_RIDE_MAX_PAN_X, LOONEY_RIDE_MAX_PAN_X);
  const clampedPanY = clamp(Number(panY) || 0, -LOONEY_RIDE_MAX_PAN_Y, LOONEY_RIDE_MAX_PAN_Y);
  const clampedZoom = clamp(Number(zoom) || 1, 1.0, 1.0 + LOONEY_RIDE_MAX_ZOOM);
  const effOverscan = Math.max(1.0, Number(overscan) || LOONEY_RIDE_OVERSCAN);

  const uvScaleX = baseScaleX / (effOverscan * clampedZoom);
  const uvScaleY = baseScaleY / (effOverscan * clampedZoom);

  // Portrait right-shift crop (#7624260713):
  // w = visible width fraction = uvScaleX; 16:9 and wider remain centred at cx = 0.5.
  const halfW = uvScaleX * 0.5;
  const targetCx = va < srcA
    ? clamp(Math.max(0.5, LOONEY_RIDE_RIGHT_ANCHOR_X - halfW), halfW, 1.0 - halfW)
    : 0.5;
  const cx = Number.isFinite(cxOverride) ? clamp(cxOverride, halfW, 1.0 - halfW) : targetCx;

  // Apply pointer pan on top of cx and clamp UV offset strictly inside [0, 1] so edges never smear.
  const maxOffX = Math.max(0, 0.5 - halfW);
  const maxOffY = Math.max(0, 0.5 - 0.5 * uvScaleY);
  const uvOffsetX = clamp((cx - 0.5) + clampedPanX * baseScaleX, -maxOffX, maxOffX);
  const uvOffsetY = clamp(clampedPanY * baseScaleY, -maxOffY, maxOffY);

  const centerU = 0.5 + uvOffsetX;
  const windowLeft = centerU - halfW;
  const windowRight = centerU + halfW;

  return {
    baseScaleX,
    baseScaleY,
    survivingWidthFrac: baseScaleX,
    survivingHeightFrac: baseScaleY,
    survivingAreaFrac: baseScaleX * baseScaleY,
    targetCx,
    cx,
    windowLeft,
    windowRight,
    uvScaleX,
    uvScaleY,
    uvOffsetX,
    uvOffsetY,
    panX: clampedPanX,
    panY: clampedPanY,
    zoom: clampedZoom,
  };
}

/**
 * Map pointer look coordinates (`lx, ly` in [-1, 1]) and wheel lean (`leanFov` in [-14, 4])
 * to gentle oversized-plane pan (+/-3% X, +/-2% Y) and subtle zoom (max +4%).
 */
export function mapLooneyLookAround({ lx = 0, ly = 0, leanFov = 0 } = {}) {
  const nx = clamp(Number(lx) || 0, -1, 1);
  const ny = clamp(Number(ly) || 0, -1, 1);
  const lean01 = clamp(-(Number(leanFov) || 0) / 14, 0, 1);
  return {
    panX: clamp(-nx * LOONEY_RIDE_MAX_PAN_X, -LOONEY_RIDE_MAX_PAN_X, LOONEY_RIDE_MAX_PAN_X) + 0,
    panY: clamp(ny * LOONEY_RIDE_MAX_PAN_Y, -LOONEY_RIDE_MAX_PAN_Y, LOONEY_RIDE_MAX_PAN_Y) + 0,
    zoom: 1.0 + lean01 * LOONEY_RIDE_MAX_ZOOM,
  };
}

/**
 * Return true when touch/brush raycasts should be suppressed during the painted Looney ride.
 */
export function isLooneyRideBlockingTouch(look, { enabled = true } = {}) {
  if (!enabled || !look) return false;
  if (look.to === LOOK.LOONEY) return true;
  if (look.from === LOOK.LOONEY && look.wipe < 0.85) return true;
  return false;
}

/**
 * Pure state machine evaluating Looney ride phase, opacity, video playback time, preload trigger,
 * and 3D scene hiding from film timeline time `t` and `sampleLook(tl, t)`.
 */
export function computeLooneyRideState({
  look,
  t = 0,
  tl = null,
  playing = true,
  wipeDuration = WIPE,
  videoDuration = LOONEY_RIDE_DEFAULT_DURATION,
  enabled = true,
} = {}) {
  const win = getWorldTimeWindow(tl, LOOK.LOONEY, videoDuration + wipeDuration);
  const playbackStart = win.t0 + wipeDuration;
  const playbackDuration = Math.max(0.1, win.t1 - playbackStart);
  const windowInfo = {
    t0: win.t0,
    t1: win.t1,
    duration: win.duration,
    wipeDuration,
    playbackStart,
    playbackDuration,
  };

  if (!enabled || !look) {
    return {
      phase: 'inactive',
      visible: false,
      active: false,
      opacity: 0,
      videoTime: 0,
      shouldPlay: false,
      shouldPreload: false,
      holdFrame: null,
      hide3D: false,
      hideLooneyProps: false,
      hideLooneyFront: false,
      blockTouch: false,
      window: windowInfo,
    };
  }

  const effDur = Number.isFinite(videoDuration) && videoDuration > 0.1 ? videoDuration : LOONEY_RIDE_DEFAULT_DURATION;
  const lastFrameT = Math.max(0, effDur - 1 / 24);

  // 1) Wipe-in: Storm -> Looney. Hold first frame (t = 0) while wet-paint wipe sweeps across.
  if (look.to === LOOK.LOONEY && look.from !== LOOK.LOONEY && look.wipe < 0.999) {
    const opacity = smoothstep(0.12, 0.88, look.wipe);
    return {
      phase: 'wipe-in',
      visible: opacity > 0.002,
      active: true,
      opacity,
      videoTime: 0,
      shouldPlay: false,
      shouldPreload: true,
      holdFrame: 'first',
      hide3D: look.wipe >= 0.92,
      hideLooneyProps: true,
      hideLooneyFront: true,
      blockTouch: true,
      window: windowInfo,
    };
  }

  // 2) Active Looney ride: wipe-in complete; play in sync with film timeline (videoTime = t - playbackStart).
  if (look.to === LOOK.LOONEY && (look.from === LOOK.LOONEY || look.wipe >= 0.999)) {
    const rawLocal = t - playbackStart;
    const videoTime = clamp(rawLocal, 0, lastFrameT);
    const shouldPlay = Boolean(playing && rawLocal >= 0 && videoTime < lastFrameT - 0.02);
    return {
      phase: 'active',
      visible: true,
      active: true,
      opacity: 1,
      videoTime,
      shouldPlay,
      shouldPreload: true,
      holdFrame: rawLocal < 0 ? 'first' : (videoTime >= lastFrameT - 0.02 ? 'last' : null),
      hide3D: true,
      hideLooneyProps: true,
      hideLooneyFront: true,
      blockTouch: true,
      window: windowInfo,
    };
  }

  // 3) Wipe-out: Looney -> Finale. Hold last frame cleanly while wet-paint wipe reveals Finale underneath.
  if (look.from === LOOK.LOONEY && look.to !== LOOK.LOONEY && look.wipe < 0.999) {
    const opacity = 1 - smoothstep(0.12, 0.88, look.wipe);
    return {
      phase: 'wipe-out',
      visible: opacity > 0.002,
      active: true,
      opacity,
      videoTime: lastFrameT,
      shouldPlay: false,
      shouldPreload: true,
      holdFrame: 'last',
      hide3D: false,
      hideLooneyProps: true,
      hideLooneyFront: true,
      blockTouch: look.wipe < 0.85,
      window: windowInfo,
    };
  }

  // 4) Preload during Storm (or right before Looney entry) without touching Lush startup.
  const inStorm = look.to === LOOK.STORM || look.from === LOOK.STORM;
  const approachingLooney = t >= Math.max(0, win.t0 - 15) && t < win.t0;
  return {
    phase: (inStorm || approachingLooney) ? 'preloading' : 'inactive',
    visible: false,
    active: false,
    opacity: 0,
    videoTime: 0,
    shouldPlay: false,
    shouldPreload: Boolean(inStorm || approachingLooney),
    holdFrame: null,
    hide3D: false,
    hideLooneyProps: false,
    hideLooneyFront: false,
    blockTouch: false,
    window: windowInfo,
  };
}

/**
 * Create the fullscreen Looney painted ride layer (1 draw call, 1 VideoTexture, poster fallback).
 */
export function createLooneyRideLayer({
  enabled = true,
  mp4 = LOONEY_RIDE_ASSETS.mp4,
  webm = LOONEY_RIDE_ASSETS.webm,
  poster = LOONEY_RIDE_ASSETS.poster,
  muted = true,
  linearize = true,
  videoFactory = null,
  textureLoader = null,
} = {}) {
  const group = new THREE.Group();
  group.name = 'looney-ride-layer';
  group.visible = false;

  let videoEl = null;
  let videoTex = null;
  let posterTex = null;
  let preloaded = false;
  let videoReady = false;
  let videoFailed = false;
  let autoplayBlocked = false;
  let waitingSince = 0;
  let disposed = false;

  const chosenSrc = enabled ? pickSupportedPlateSource({ webm, mp4 }) : null;

  const ensureVideo = () => {
    if (videoEl || !enabled || !chosenSrc) return videoEl;
    if (!videoFactory && typeof document === 'undefined') return null;
    videoEl = videoFactory ? videoFactory() : document.createElement('video');
    videoEl.muted = muted;
    videoEl.loop = false;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    if (/^https?:\/\//i.test(chosenSrc)) videoEl.crossOrigin = 'anonymous';
    videoEl.playbackRate = 1.0;

    videoEl.addEventListener?.('loadeddata', () => {
      if (disposed) return;
      videoReady = true;
      videoFailed = false;
      waitingSince = 0;
    });
    videoEl.addEventListener?.('canplay', () => {
      if (disposed) return;
      videoReady = true;
      waitingSince = 0;
    });
    videoEl.addEventListener?.('playing', () => {
      if (disposed) return;
      videoReady = true;
      autoplayBlocked = false;
      waitingSince = 0;
    });
    videoEl.addEventListener?.('waiting', () => {
      if (!waitingSince) waitingSince = performance.now();
    });
    videoEl.addEventListener?.('stalled', () => {
      if (!waitingSince) waitingSince = performance.now();
    });
    videoEl.addEventListener?.('error', () => {
      videoFailed = true;
      videoReady = false;
    });

    videoTex = new THREE.VideoTexture(videoEl);
    videoTex.colorSpace = THREE.NoColorSpace;
    videoTex.minFilter = THREE.LinearFilter;
    videoTex.magFilter = THREE.LinearFilter;
    videoTex.generateMipmaps = false;
    quadMat.uniforms.uVideo.value = videoTex;
    return videoEl;
  };

  const ensurePoster = () => {
    if (posterTex || !enabled || !poster) return posterTex;
    if (!textureLoader && typeof Image === 'undefined') return null;
    const loader = textureLoader || new THREE.TextureLoader();
    posterTex = loader.load(
      poster,
      (tex) => {
        if (disposed) { tex.dispose?.(); return; }
        tex.colorSpace = THREE.NoColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        quadMat.uniforms.uPoster.value = tex;
        quadMat.uniforms.uHasPoster.value = 1.0;
      },
      undefined,
      () => {
        quadMat.uniforms.uHasPoster.value = 0.0;
      },
    );
    if (posterTex) {
      posterTex.colorSpace = THREE.NoColorSpace;
      posterTex.minFilter = THREE.LinearFilter;
      posterTex.magFilter = THREE.LinearFilter;
      posterTex.generateMipmaps = false;
      quadMat.uniforms.uPoster.value = posterTex;
      if (textureLoader) quadMat.uniforms.uHasPoster.value = 1.0;
    }
    return posterTex;
  };

  // Single fullscreen NDC quad (1 draw call, no extra passes, behind hands, in front of world 3D)
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMat = new THREE.ShaderMaterial({
    uniforms: {
      uVideo: { value: null },
      uPoster: { value: null },
      uUseVideo: { value: 0.0 },
      uHasPoster: { value: 0.0 },
      uOpacity: { value: 0.0 },
      uUvScale: { value: new THREE.Vector2(1 / LOONEY_RIDE_OVERSCAN, 1 / LOONEY_RIDE_OVERSCAN) },
      uUvOffset: { value: new THREE.Vector2(0, 0) },
      uLinearize: { value: linearize ? 1.0 : 0.0 },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.999, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uVideo;
      uniform sampler2D uPoster;
      uniform float uUseVideo, uHasPoster, uOpacity, uLinearize;
      uniform vec2 uUvScale, uUvOffset;
      varying vec2 vUv;
      void main() {
        if (uOpacity <= 0.002) discard;
        vec2 uv = clamp((vUv - 0.5) * uUvScale + 0.5 + uUvOffset, 0.001, 0.999);
        vec3 col = vec3(0.08, 0.09, 0.16);
        if (uUseVideo > 0.5) {
          col = texture2D(uVideo, uv).rgb;
        } else if (uHasPoster > 0.5) {
          col = texture2D(uPoster, uv).rgb;
        }
        if (uLinearize > 0.5) {
          col = pow(max(col, vec3(0.0)), vec3(2.2));
        }
        gl_FragColor = vec4(col, clamp(uOpacity, 0.0, 1.0));
      }
    `,
  });

  const quad = new THREE.Mesh(quadGeo, quadMat);
  quad.name = 'looney-ride-quad';
  quad.frustumCulled = false;
  quad.renderOrder = LOONEY_RIDE_RENDER_ORDER;
  quad.userData.noTouch = true;
  quad.raycast = () => {};
  group.add(quad);

  const preload = () => {
    if (!enabled || disposed || preloaded) return false;
    preloaded = true;
    ensurePoster();
    const el = ensureVideo();
    if (el && chosenSrc) {
      el.src = chosenSrc;
      el.load?.();
    }
    return true;
  };

  const getVideoDuration = () => {
    if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0.1) {
      return videoEl.duration;
    }
    return LOONEY_RIDE_DEFAULT_DURATION;
  };

  const isStalled = (nowMs) => {
    if (!waitingSince) return false;
    return (nowMs - waitingSince) * 0.001 >= LOONEY_STALL_FALLBACK_SEC;
  };

  let smoothedCx = null;

  return {
    object: group,
    quad,
    material: quadMat,
    draws: 1,
    enabled: Boolean(enabled),
    get videoEl() { return videoEl; },
    get preloaded() { return preloaded; },
    get usingPosterFallback() { return quadMat.uniforms.uUseVideo.value < 0.5; },
    preload,
    getDuration: getVideoDuration,
    evaluate({ look, t = 0, tl = null, playing = true, wipeDuration = WIPE, enabled: enabledOverride } = {}) {
      const effEnabled = enabledOverride === undefined ? Boolean(enabled) : Boolean(enabled && enabledOverride);
      return computeLooneyRideState({
        look,
        t,
        tl,
        playing,
        wipeDuration,
        videoDuration: getVideoDuration(),
        enabled: effEnabled,
      });
    },
    pause() {
      if (videoEl && !videoEl.paused) videoEl.pause?.();
    },
    update(state, { viewAspect = LOONEY_RIDE_VIDEO_ASPECT, panX = 0, panY = 0, zoom = 1, dt = 1 / 60, nowMs = (typeof performance !== 'undefined' ? performance.now() : 0) } = {}) {
      if (!enabled || !state) {
        group.visible = false;
        this.pause();
        return { visible: false, usingVideo: false, uv: null };
      }

      if (state.shouldPreload) preload();

      group.visible = Boolean(state.visible);
      quadMat.uniforms.uOpacity.value = state.opacity || 0;

      if (!state.visible) {
        this.pause();
        return { visible: false, usingVideo: false, uv: null };
      }

      // Sync video element to hold frame (wipe-in/out) or film timeline (active).
      if (videoEl && !videoFailed) {
        if (videoEl.playbackRate !== 1.0) videoEl.playbackRate = 1.0;
        const targetT = Math.max(0, Number(state.videoTime) || 0);
        const curT = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
        const driftTol = state.shouldPlay ? 0.18 : 0.03;
        if (Math.abs(curT - targetT) > driftTol && (videoEl.readyState >= 1 || !state.shouldPlay)) {
          try { videoEl.currentTime = targetT; } catch { /* ignore before metadata */ }
        }
        if (state.shouldPlay) {
          if (videoEl.paused && !autoplayBlocked) {
            const p = videoEl.play?.();
            if (p && typeof p.catch === 'function') {
              p.catch(() => { autoplayBlocked = true; });
            }
          }
        } else if (!videoEl.paused) {
          videoEl.pause?.();
        }
      }

      const readyNow = Boolean(videoEl && !videoFailed && (videoReady || (videoEl.readyState ?? 0) >= 2));
      const stalled = Boolean(state.shouldPlay && isStalled(nowMs));
      const useVideo = Boolean(readyNow && !autoplayBlocked && !stalled);
      quadMat.uniforms.uUseVideo.value = useVideo ? 1.0 : 0.0;

      const targetUv = computeLooneyCoverUv({
        viewAspect,
        videoAspect: LOONEY_RIDE_VIDEO_ASPECT,
        panX,
        panY,
        zoom,
      });
      if (smoothedCx === null) {
        smoothedCx = targetUv.targetCx;
      } else {
        const effDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
        const k = effDt > 0 ? 1 - Math.exp(-effDt / LOONEY_RIDE_CX_EASE_TAU) : 1;
        smoothedCx += (targetUv.targetCx - smoothedCx) * k;
      }
      const uv = computeLooneyCoverUv({
        viewAspect,
        videoAspect: LOONEY_RIDE_VIDEO_ASPECT,
        panX,
        panY,
        zoom,
        cxOverride: smoothedCx,
      });
      quadMat.uniforms.uUvScale.value.set(uv.uvScaleX, uv.uvScaleY);
      quadMat.uniforms.uUvOffset.value.set(uv.uvOffsetX, uv.uvOffsetY);

      return { visible: true, usingVideo: useVideo, stalled, autoplayBlocked, uv };
    },
    dispose() {
      disposed = true;
      if (videoEl) {
        videoEl.pause?.();
        videoEl.removeAttribute?.('src');
        videoEl.load?.();
      }
      videoTex?.dispose?.();
      posterTex?.dispose?.();
      quadGeo.dispose();
      quadMat.dispose();
    },
  };
}
