import * as THREE from 'three';
import { applyCameraTrackPose, sampleCameraTrack } from './cameraTrack';
import { FOREST_GLSL, makeForestUniforms } from './forestTouch';
const PLAY_SEEK_DRIFT_SEC = 1.5; // while playing, drift below this is closed by playback rate, above it by a seek
const HOLD_NO_SEEK_SEC = 0.15; // a freeze hold entered this close to its frame stops in place instead of seeking

/**
 * Full-Screen Video Plate + Depth Occlusion Spike (#7195795713).
 *
 * Architecture:
 * 1. Fullscreen NDC background quad (renderOrder = -1000, depthTest = false, depthWrite = false, 1 draw)
 *    playing a pre-rendered MP4/WebM world plate via THREE.VideoTexture.
 * 2. Frame-accurate sync: reads exact presented video time via `requestVideoFrameCallback` (RVFC)
 *    when supported (falling back to `video.currentTime`), then drives the Three.js camera from the
 *    matching per-frame Blender camera track JSON so 3D overlays (buds, hands, cards) stick with zero slip.
 * 3. Two occlusion options so 3D overlays hide cleanly behind pre-rendered trunks & arches:
 *    - Option A (zero extra geometry): per-frame linear Z/depth video pass writing `gl_FragDepth`
 *      on a depth-only fullscreen pass (`colorWrite = false, depthWrite = true, renderOrder = -500`).
 *    - Option B (zero depth video needed): `applyDepthOnlyOcclusion(root)` turns invisible `COL_*`
 *      meshes into depth-only occluders (`colorWrite = false, depthWrite = true, renderOrder = -500`).
 */

export function pickSupportedPlateSource({ webm = null, mp4 = null } = {}, videoEl = null) {
  const probe = videoEl || (typeof document !== 'undefined' ? document.createElement('video') : null);
  if (probe?.canPlayType) {
    if (webm && probe.canPlayType('video/webm; codecs="vp9"')) return webm;
    if (mp4 && probe.canPlayType('video/mp4; codecs="avc1.42E01E"')) return mp4;
  }
  return mp4 || webm || null;
}

/**
 * Turn invisible `COL_*` collider meshes into depth-only occluders (`colorWrite = false`,
 * `depthWrite = true`, `renderOrder = -500`) so 3D overlays (buds, spores, hands, cards)
 * occlude behind pre-rendered Blender trunks/rocks/arches at ~0 fragment cost.
 */
export function applyDepthOnlyOcclusion(root) {
  if (!root) return { count: 0, dispose() {} };
  const depthMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
  });
  depthMat.name = 'plate_col_depth_occluder';
  let count = 0;

  root.traverse((o) => {
    if (!o.isMesh) return;
    if (/^COL_/i.test(o.name || '')) {
      o.visible = true;
      o.material = depthMat;
      o.renderOrder = -500;
      o.userData.noTouch = true;
      o.userData.isDepthOccluder = true;
      o.raycast = () => {};
      count++;
    }
  });

  return {
    count,
    material: depthMat,
    dispose() {
      depthMat.dispose();
    },
  };
}

/**
 * Optional fullscreen depth-pass prepass quad that writes exact per-frame Z-buffer depth
 * from a linear-depth video texture (`R = clamp((viewZ - near) / (far - near), 0, 1)`).
 */
/**
 * Compute UV crop scale when the video plate was rendered with wider overscan FOV (`plateFov`, e.g. 48 deg)
 * than the viewer's Three.js camera FOV (`camFov`, e.g. 44 deg) so 3D overlays align pixel-for-pixel.
 */
export function computePlateUvScale(camFov, plateFov) {
  if (!(plateFov > 1) || !(camFov > 1) || Math.abs(plateFov - camFov) < 1e-4) return 1.0;
  return Math.tan(THREE.MathUtils.degToRad(camFov * 0.5)) / Math.tan(THREE.MathUtils.degToRad(plateFov * 0.5));
}

const _fit = new THREE.Vector2(1, 1);
export function fitPlate(camera, camFov, plateFov, plateAspect = 16 / 9) {
  const k = computePlateUvScale(camFov, plateFov);
  if (!camera?.isPerspectiveCamera || !(camera.aspect > 0)) return _fit.set(k, k);
  const tp = Math.tan(THREE.MathUtils.degToRad((plateFov > 1 ? plateFov : camFov) * 0.5));
  const tv = camera.aspect >= plateAspect ? (tp * k) : ((tp * k * plateAspect) / camera.aspect);
  const fov = THREE.MathUtils.radToDeg(Math.atan(tv)) * 2;
  if (Math.abs(camera.fov - fov) > 1e-4) { camera.fov = fov; camera.updateProjectionMatrix(); }
  return _fit.set((tv * camera.aspect) / (tp * plateAspect), tv / tp);
}

export function buildDepthPassQuad({ depthTexture = null, near = 0.5, far = 2000 } = {}) {
  const geo = new THREE.PlaneGeometry(2, 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uDepthMap: { value: depthTexture },
      uNear: { value: near },
      uFar: { value: far },
      uCameraNear: { value: near },
      uCameraFar: { value: far },
      uUvScale: { value: new THREE.Vector2(1, 1) },
    },
    colorWrite: false,
    depthTest: false,
    depthWrite: true,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDepthMap;
      uniform float uNear, uFar, uCameraNear, uCameraFar; uniform vec2 uUvScale;
      varying vec2 vUv;
      void main() {
        vec2 uv = clamp((vUv - 0.5) * uUvScale + 0.5, 0.0, 1.0);
        float lin01 = texture2D(uDepthMap, uv).r;
        float viewZ = mix(uNear, uFar, lin01);
        // Convert linear view-space depth into perspective NDC depth [0..1]
        float a = (uCameraFar + uCameraNear) / (uCameraFar - uCameraNear);
        float b = (2.0 * uCameraFar * uCameraNear) / (uCameraFar - uCameraNear);
        float ndcZ = (a * viewZ - b) / max(viewZ, 1e-4);
        gl_FragDepth = clamp(ndcZ * 0.5 + 0.5, 0.0, 1.0);
        gl_FragColor = vec4(0.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'video-plate-depth-pass';
  mesh.frustumCulled = false;
  mesh.renderOrder = -500;
  mesh.userData.noTouch = true;
  mesh.raycast = () => {};
  return {
    mesh,
    material: mat,
    updateCamera(camera, uvScale = 1.0) {
      if (!camera) return;
      mat.uniforms.uCameraNear.value = camera.near;
      mat.uniforms.uCameraFar.value = camera.far;
      mat.uniforms.uUvScale.value.copy(uvScale);
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}

/**
 * Create a full-screen video plate + camera-track driver for R3F / Three.js.
 * Renders the video plate in 1 draw at renderOrder = -1000 and locks `camera` to `track`
 * using exact presented video time (`mediaTime` via RVFC when available).
 */
export function createVideoPlateLayer({
  webm = null,
  mp4 = null,
  depthTexture = null,
  track = null,
  muted = true,
  loop = false,
  videoFactory = null,
  onHoldChange = null,
} = {}) {
  const group = new THREE.Group();
  group.name = 'video-plate-layer';

  let videoEl = null;
  let videoTex = null;
  let rvfcId = null;
  let hasRvfc = false;
  let presentedTime = 0;
  let disposed = false;

  const chosenSrc = pickSupportedPlateSource({ webm, mp4 });
  if (chosenSrc && (videoFactory || typeof document !== 'undefined')) {
    videoEl = videoFactory ? videoFactory() : document.createElement('video');
    videoEl.muted = muted;
    videoEl.loop = loop;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    videoEl.crossOrigin = 'anonymous';
    videoEl.playbackRate = 1.0;
    videoEl.src = chosenSrc;

    videoTex = new THREE.VideoTexture(videoEl);
    // Keep NoColorSpace on raw plate quad (ShaderMaterial without colorspace_fragment) so pre-graded
    // video pixels pass through 1:1 without double-gamma or milky wash (#7217712455).
    videoTex.colorSpace = THREE.NoColorSpace;
    videoTex.minFilter = THREE.LinearFilter;
    videoTex.magFilter = THREE.LinearFilter;
    videoTex.generateMipmaps = false;

    if (typeof videoEl.requestVideoFrameCallback === 'function') {
      hasRvfc = true;
      const onFrame = (_now, meta) => {
        if (disposed) return;
        if (Number.isFinite(meta?.mediaTime)) presentedTime = meta.mediaTime;
        rvfcId = videoEl.requestVideoFrameCallback(onFrame);
      };
      rvfcId = videoEl.requestVideoFrameCallback(onFrame);
    }
  }

  // Fullscreen NDC quad (1 draw, always behind 3D overlays)
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMat = new THREE.ShaderMaterial({
    uniforms: {
      uPlate: { value: videoTex },
      uHasPlate: { value: videoTex ? 1.0 : 0.0 },
      uUvScale: { value: new THREE.Vector2(1, 1) },
      uStill: { value: null },
      uStillMix: { value: 0 },
      uView: { value: new THREE.Vector4(1, 1, 0, 1) }, // tan half width, tan half height, sin/cos of the extra tilt against the still
      uStillTan: { value: new THREE.Vector2(1, 1) },
      ...makeForestUniforms(),
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.9999, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uPlate;
      uniform float uHasPlate;
      uniform vec2 uUvScale, uStillTan;
      uniform sampler2D uStill;
      uniform float uStillMix;
      uniform vec4 uView;
      varying vec2 vUv;
      ${FOREST_GLSL}
      void main() {
        if (uHasPlate < 0.5) {
          gl_FragColor = vec4(0.04, 0.06, 0.07, 1.0);
          return;
        }
        vec2 uv = (vUv - 0.5) * uUvScale + 0.5;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
          gl_FragColor = vec4(0.02, 0.024, 0.03, 1.0);
          return;
        }
        bool lit = uRipN > 0 || uLamp.z > 0.0;
        vec3 L = lit ? forestLight(vUv, uv) : vec3(0.0);
        gl_FragColor = texture2D(uPlate, uv);
        if (lit) gl_FragColor.rgb = forestLit(gl_FragColor.rgb, L);
        if (uStillMix > 0.0) { // head tilted: the same moment seen through a much wider still from the same spot
          vec3 d = vec3((vUv * 2.0 - 1.0) * uView.xy, -1.0);
          d = vec3(d.x, d.y * uView.w - d.z * uView.z, d.y * uView.z + d.z * uView.w);
          vec2 s = d.xy / -d.z / uStillTan * 0.5 + 0.5;
          gl_FragColor.rgb = mix(gl_FragColor.rgb, texture2D(uStill, s).rgb, uStillMix);
        }
      }
    `,
  });
  const plateQuad = new THREE.Mesh(quadGeo, quadMat);
  plateQuad.name = 'video-plate-quad';
  plateQuad.frustumCulled = false;
  plateQuad.renderOrder = -1000;
  plateQuad.userData.noTouch = true;
  plateQuad.raycast = () => {};
  group.add(plateQuad);

  const depthPass = depthTexture ? buildDepthPassQuad({ depthTexture, near: track?.near ?? 0.5, far: track?.far ?? 2000 }) : null;
  if (depthPass) group.add(depthPass.mesh);

  let activeTrack = track;
  let activeHold = null;
  const completedHolds = new Set();
  const poseOut = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 42, frame: 0 };

  const enterHold = (hold) => {
    activeHold = { hold, elapsed: 0, loopT: hold.loopStartTime, at: hold.atTime };
    if (videoEl) {
      const cur = videoEl.currentTime || 0;
      if (hold.isFreeze && Math.abs(cur - hold.atTime) < HOLD_NO_SEEK_SEC) {
        // Already on the frame: stop here. A seek decodes from the last keyframe (8.3 s GOP), a 1-2 s stall on a laptop
        // while the live hands and pods run on (owner 2026-12-22: "lag and stuttering after the pod touches").
        if (!videoEl.paused) videoEl.pause?.();
        activeHold.at = videoEl.currentTime || cur;
        activeHold.loopT = activeHold.at;
        presentedTime = activeHold.at;
      } else {
        videoEl.currentTime = hold.loopStartTime;
        presentedTime = hold.loopStartTime;
        if (hold.isFreeze && !videoEl.paused) videoEl.pause?.();
      }
    }
    onHoldChange?.({
      id: hold.id,
      label: hold.label,
      duration: hold.duration,
      atFrame: hold.atFrame,
      loopStart: hold.loopStart,
      loopEnd: hold.loopEnd,
      isFreeze: Boolean(hold.isFreeze),
    });
  };

  const resumeHold = () => {
    if (!activeHold) return { resumed: false, resumeTime: null };
    const hold = activeHold.hold;
    completedHolds.add(hold.id);
    const resumeTime = hold.isFreeze ? activeHold.at : Math.max(hold.atTime, hold.loopEndTime);
    activeHold = null;
    if (videoEl) {
      if (Math.abs((videoEl.currentTime || 0) - resumeTime) > 0.01) videoEl.currentTime = resumeTime; // paused on it: play on, no seek
      presentedTime = resumeTime;
      if (videoEl.paused) videoEl.play?.().catch?.(() => {});
    }
    onHoldChange?.(null);
    return { resumed: true, resumeTime };
  };

  return {
    object: group,
    plateQuad,
    depthPass,
    videoEl,
    draws: depthPass ? 2 : 1,
    setTrack(nextTrack) {
      activeTrack = nextTrack;
      activeHold = null;
      completedHolds.clear();
      onHoldChange?.(null);
    },
    getTrack() {
      return activeTrack;
    },
    getActiveHold() {
      return activeHold ? { ...activeHold.hold, elapsed: activeHold.elapsed, remaining: Math.max(0, activeHold.hold.duration - activeHold.elapsed) } : null;
    },
    resumeHold,
    resetHolds() {
      activeHold = null;
      completedHolds.clear();
      onHoldChange?.(null);
    },
    getDuration() {
      if (activeTrack?.duration > 0) return activeTrack.duration;
      if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0) return videoEl.duration;
      return 0;
    },
    pause() {
      if (videoEl && !videoEl.paused) videoEl.pause?.();
    },
    getMediaTime(fallbackTime = 0) {
      if (videoEl) {
        if (hasRvfc && presentedTime > 0) return presentedTime;
        if (Number.isFinite(videoEl.currentTime)) return videoEl.currentTime;
      }
      return fallbackTime;
    },
    syncPlayback({ t = 0, playing = true, rate = 1.0, maxDrift = 0.25 } = {}) {
      if (!videoEl) return;
      const targetRate = Number.isFinite(rate) ? Math.min(4.0, Math.max(0.1, rate)) : 1.0;
      const maxT = (Number.isFinite(videoEl.duration) && videoEl.duration > 0.08)
        ? videoEl.duration - 0.04
        : (activeTrack?.duration > 0.08 ? activeTrack.duration - 0.04 : Infinity);
      const targetT = Math.min(Math.max(0, t), maxT);
      const curTime = (hasRvfc && presentedTime > 0) ? presentedTime : (videoEl.currentTime || 0);
      const drift = targetT - curTime; // > 0: the video is behind the film clock
      // While playing, small drift (a restart after a pause, a slow frame) closes by speed, not by a seek: a seek decodes
      // from the last keyframe (8.3 s GOP) and stalls the picture 1-3 s, and re-seeking before it lands restarts that
      // (owner 2026-12-22: "a brief lag after Resume"). Real jumps (scrub, next issue, paused) still seek.
      let trim = 1;
      if (!videoEl.seeking) {
        if (!playing || Math.abs(drift) > PLAY_SEEK_DRIFT_SEC) {
          if (Math.abs(drift) > maxDrift) {
            videoEl.currentTime = targetT;
            presentedTime = targetT;
          }
        } else if (Math.abs(drift) > 0.12) { // dead zone: ~3 video frames, so presented-time jitter never makes the rate hunt
          trim = 1 + Math.round(Math.min(0.25, Math.max(-0.25, drift * 0.6)) * 20) / 20;
        }
      }
      const wantRate = targetRate * trim;
      if (Number.isFinite(videoEl.playbackRate) && Math.abs(videoEl.playbackRate - wantRate) > 1e-3) {
        videoEl.playbackRate = wantRate;
      }
      if (playing && videoEl.paused && targetT < maxT - 0.01) {
        videoEl.play?.().catch?.(() => {});
      } else if ((!playing || targetT >= maxT - 0.01) && !videoEl.paused) {
        videoEl.pause?.();
      }
    },
    /**
     * Lock `camera` to the exact presented video frame via `activeTrack`.
     * When `activeTrack.holds` defines a pause hold at the current frame, seamlessly loops
     * `[loopStart, loopEnd]` while live 3D overlays keep running, resuming on timer or `resumeHold()`.
     */
    update(camera, { t = 0, dt = 0, playing = true, rate = 1.0 } = {}) {
      if (activeHold) {
        const hold = activeHold.hold;
        if (playing) activeHold.elapsed += Math.max(0, dt);
        if (activeHold.elapsed >= hold.duration) {
          const { resumeTime } = resumeHold();
          if (activeTrack && camera) {
            sampleCameraTrack(activeTrack, resumeTime, poseOut);
            applyCameraTrackPose(camera, poseOut, { near: activeTrack.near, far: activeTrack.far });
          }
          depthPass?.updateCamera(camera);
          return { mediaTime: resumeTime, pose: poseOut, holding: false, hold: null, resumed: true };
        }
        if (hold.isFreeze) {
          activeHold.loopT = activeHold.at;
          if (videoEl && !videoEl.paused) videoEl.pause?.();
        } else {
          const loopSpan = Math.max(1e-3, hold.loopEndTime - hold.loopStartTime);
          activeHold.loopT = hold.loopStartTime + (activeHold.elapsed % loopSpan);
          if (videoEl) {
            const curTime = (hasRvfc && presentedTime > 0) ? presentedTime : (videoEl.currentTime || 0);
            if (curTime < hold.loopStartTime - 0.02 || curTime >= hold.loopEndTime - 0.02) {
              videoEl.currentTime = hold.loopStartTime;
              presentedTime = hold.loopStartTime;
            }
            if (playing && videoEl.paused) videoEl.play?.().catch?.(() => {});
            else if (!playing && !videoEl.paused) videoEl.pause?.();
          }
        }
        if (activeTrack && camera) {
          sampleCameraTrack(activeTrack, hold.isFreeze ? activeHold.at : hold.atTime, poseOut);
          applyCameraTrackPose(camera, poseOut, { near: activeTrack.near, far: activeTrack.far });
        }
        const uvScale = fitPlate(camera, poseOut.fov, activeTrack?.plateFov);
        quadMat.uniforms.uUvScale.value.copy(uvScale);
        depthPass?.updateCamera(camera, uvScale);
        return {
          mediaTime: activeHold.loopT,
          pose: poseOut,
          holding: true,
          hold,
          holdElapsed: activeHold.elapsed,
          holdRemaining: Math.max(0, hold.duration - activeHold.elapsed),
        };
      }

      this.syncPlayback({ t, playing, rate });
      const mediaT = this.getMediaTime(t);

      // Check data-driven holds in activeTrack.holds
      if (playing && activeTrack?.holds?.length) {
        const hitHold = activeTrack.holds.find(
          (h) => !completedHolds.has(h.id) && mediaT >= h.atTime && mediaT <= h.loopEndTime + 0.25,
        );
        if (hitHold) {
          enterHold(hitHold);
          if (camera) {
            sampleCameraTrack(activeTrack, activeHold.at, poseOut);
            applyCameraTrackPose(camera, poseOut, { near: activeTrack.near, far: activeTrack.far });
          }
          const uvScale = fitPlate(camera, poseOut.fov, activeTrack?.plateFov);
          quadMat.uniforms.uUvScale.value.copy(uvScale);
          depthPass?.updateCamera(camera, uvScale);
          return {
            mediaTime: activeHold.loopT,
            pose: poseOut,
            holding: true,
            hold: hitHold,
            holdElapsed: 0,
            holdRemaining: hitHold.duration,
          };
        }
      }

      if (activeTrack && camera) {
        sampleCameraTrack(activeTrack, mediaT, poseOut);
        applyCameraTrackPose(camera, poseOut, { near: activeTrack.near, far: Math.max(4000, activeTrack.far || 2000) });
      }
      const uvScale = fitPlate(camera, poseOut.fov, activeTrack?.plateFov);
      quadMat.uniforms.uUvScale.value.copy(uvScale);
      depthPass?.updateCamera(camera, uvScale);
      return { mediaTime: mediaT, pose: poseOut, holding: false, hold: null };
    },
    // Opening hands scene: the rider looks down, past the edge of the video. still = { tex, tanX, tanY, tilt } shot from
    // the same spot; tilt = how far the live camera is turned from the plate's own view (rad, negative = down).
    setTilt(camera, tilt, mix, still) {
      const u = quadMat.uniforms;
      u.uStillMix.value = still?.tex?.image ? mix : 0;
      if (!u.uStillMix.value) return;
      u.uStill.value = still.tex; u.uStillTan.value.set(still.tanX, still.tanY);
      const th = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2), a = tilt - still.tilt;
      u.uView.value.set(th * camera.aspect, th, Math.sin(a), Math.cos(a));
    },
    dispose() {
      disposed = true;
      if (videoEl && rvfcId != null && typeof videoEl.cancelVideoFrameCallback === 'function') {
        videoEl.cancelVideoFrameCallback(rvfcId);
      }
      if (videoEl) {
        videoEl.pause?.();
        videoEl.removeAttribute?.('src');
        videoEl.load?.();
      }
      videoTex?.dispose?.();
      quadGeo.dispose();
      quadMat.dispose();
      depthPass?.dispose?.();
    },
  };
}
