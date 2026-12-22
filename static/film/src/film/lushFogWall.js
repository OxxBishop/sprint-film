import * as THREE from 'three';

/**
 * Live 3D Lush -> Storm fog wall transition (#7728147172 — owner-approved 2026-12-15):
 *   - Lush 25.0 s: heavy grey fog wall appears far ahead on the path with internal lightning flickers + rain ahead.
 *   - Lush 25.0 -> 27.3 s: rolls smoothly toward the rider (`INREACH_05` at 26.4 s is touched with fog close behind).
 *   - Lush 27.3 -> 27.83 s: passes through the rider, wrapping balcony & hands into a brief storm grey-out.
 *   - Storm 0.0 -> 1.5 s: Storm starts inside the fog, which thins out with rain + lightning flash as it clears.
 *
 * Timing & plumbing are wired here; final fog look is isolated in `LUSH_FOGWALL_LOOK_DEFAULTS` so atelier/owner
 * look-mock adjustments only tune palette/noise/contrast parameters without touching transition choreography.
 */

export const LUSH_FOGWALL_APPEAR_S = 25.0;
export const LUSH_FOGWALL_VOICE_OFFSET_S = 25.4;
export const LUSH_FOGWALL_ENGULF_START_S = 27.3;
export const LUSH_FOGWALL_STORM_CLEAR_S = 1.5;
// The fog wall is timed back from its cut (the end of Lush, or the plate's reveal flash): these keep the owner-approved
// 27.83 s timing (appear 25.0, engulf 27.3) on any plate length.
const LUSH_V1_DURATION_S = 668 / 24;
export const LUSH_FOGWALL_APPEAR_BEFORE_CUT_S = LUSH_V1_DURATION_S - LUSH_FOGWALL_APPEAR_S;
export const LUSH_FOGWALL_ENGULF_BEFORE_CUT_S = LUSH_V1_DURATION_S - LUSH_FOGWALL_ENGULF_START_S;
const r6 = (v) => Math.round(v * 1e6) / 1e6;

export const LUSH_FOGWALL_DIST_FAR_M = 120.0;
export const LUSH_FOGWALL_DIST_NEAR_M = 2.2;

export const LUSH_FOGWALL_LOOK_DEFAULTS = Object.freeze({
  baseColor: '#565e68',
  coreColor: '#363d46',
  flashColor: '#d7e6ff',
  maxWallAlpha: 0.94,
  maxWrapAlpha: 0.97,
  noiseScale: 2.8,
  scrollSpeed: 0.24,
});

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smoothstep = (a, b, x) => {
  const u = clamp01((x - a) / Math.max(1e-5, b - a));
  return u * u * (3 - 2 * u);
};

// Deterministic multi-pulse lightning flashes inside the fog wall (approach flickers + clearing flash in Storm).
const APPROACH_FLASH_PULSES = Object.freeze([
  { t: 25.55, dur: 0.24, amp: 0.55 },
  { t: 26.18, dur: 0.28, amp: 0.72 },
  { t: 26.82, dur: 0.26, amp: 0.85 },
  { t: 27.22, dur: 0.22, amp: 0.95 },
]);

const CLEAR_FLASH_PULSES = Object.freeze([
  { t: 0.35, dur: 0.26, amp: 0.82 },
  { t: 0.72, dur: 0.34, amp: 1.0 },
]);

function evalFlashPulses(localT, pulses) {
  let peak = 0;
  for (let i = 0; i < pulses.length; i++) {
    const p = pulses[i];
    const dt = localT - p.t;
    if (dt < 0 || dt > p.dur) continue;
    const u = dt / p.dur;
    // Fast sharp rise (first 18%), double-flicker tail decay
    const env = u < 0.18
      ? (u / 0.18)
      : Math.exp(-4.2 * (u - 0.18)) * (0.78 + 0.22 * Math.sin(u * Math.PI * 5.0));
    const v = clamp01(env) * p.amp;
    if (v > peak) peak = v;
  }
  return peak;
}

/**
 * Pure deterministic evaluator for the Lush -> Storm fog wall transition (#7728147172).
 * Accepts timeline time `t` (plus optional RVFC-synced `lushLocalT` while Lush plate is active)
 * and returns wall distance, wall/wrap opacities, internal lightning flash, and rain boost.
 */
export function evaluateLushStormFogWall({
  t = 0,
  lushT0 = 0,
  lushDuration = 668 / 24,
  stormT0 = null,
  lushLocalT = null,
  lookDefaults = LUSH_FOGWALL_LOOK_DEFAULTS,
  mode = 'end', // 'end' | 'flash' | 'off' (flags.FOG_MODE)
  flashT = null, // Lush-local s of the plate's reveal flash (lush track cues.flash_t), for mode 'flash'
} = {}) {
  const dur = Math.max(1.0, Number(lushDuration) || (668 / 24));
  const sT0 = Number.isFinite(stormT0) ? stormT0 : (lushT0 + dur);
  const atFlash = mode === 'flash' && Number.isFinite(flashT) && flashT > 1 && flashT < dur;
  const cut = atFlash ? flashT : dur;   // the engulf peaks here; then it clears (in Storm, or in Lush after the flash)
  const appearS = r6(Math.max(0, cut - LUSH_FOGWALL_APPEAR_BEFORE_CUT_S));
  const engulfStartS = r6(Math.max(appearS + 0.5, cut - LUSH_FOGWALL_ENGULF_BEFORE_CUT_S));
  const clearDur = LUSH_FOGWALL_STORM_CLEAR_S;

  const effLushT = Number.isFinite(lushLocalT) ? lushLocalT : (t - lushT0);
  const stormLocalT = t - sT0;
  const clearT = atFlash ? (stormLocalT >= 0 ? Infinity : effLushT - cut) : stormLocalT;
  const pulseT = effLushT - (cut - LUSH_V1_DURATION_S);   // APPROACH_FLASH_PULSES are on the 27.83 s plate's clock

  // Outside the [appear .. clear] window (or ?fog=off) -> completely inactive (0 GPU cost)
  if (mode === 'off' || (clearT < 0 && effLushT < appearS)) {
    return {
      active: false,
      phase: 'idle',
      wallVisible: false,
      wrapVisible: false,
      wallDistM: LUSH_FOGWALL_DIST_FAR_M,
      wallAlpha: 0,
      wrapAlpha: 0,
      flash: 0,
      rainBoost: 0,
      progress: 0,
    };
  }
  if (clearT >= clearDur) {
    return {
      active: false,
      phase: 'done',
      wallVisible: false,
      wrapVisible: false,
      wallDistM: LUSH_FOGWALL_DIST_NEAR_M,
      wallAlpha: 0,
      wrapAlpha: 0,
      flash: 0,
      rainBoost: 0,
      progress: 1,
    };
  }

  // Phase 3: Storm 0 -> 1.5 s, or 1.5 s after the flash (inside fog thinning out with rain + clearing lightning flash)
  if (clearT >= 0) {
    const clearU = smoothstep(0, clearDur, clearT);
    const wrapAlpha = (1 - clearU) * lookDefaults.maxWrapAlpha;
    const flash = evalFlashPulses(clearT, CLEAR_FLASH_PULSES);
    const rainBoost = (1 - clearU) * 0.92;
    return {
      active: wrapAlpha > 0.004 || rainBoost > 0.01,
      phase: 'clear',
      wallVisible: false,
      wrapVisible: wrapAlpha > 0.004,
      wallDistM: LUSH_FOGWALL_DIST_NEAR_M,
      wallAlpha: 0,
      wrapAlpha,
      flash,
      rainBoost,
      progress: 0.72 + 0.28 * clearU,
    };
  }

  // Phase 1 & 2: Lush 25.0 -> 27.833 s
  if (effLushT < engulfStartS) {
    // Approach: 25.0 -> 27.3 s (exponential perspective roll from 120 m -> 2.2 m; ~32 m at 26.4 s behind INREACH_05)
    const u = smoothstep(appearS, engulfStartS, effLushT);
    const wallDistM = LUSH_FOGWALL_DIST_FAR_M * Math.pow(LUSH_FOGWALL_DIST_NEAR_M / LUSH_FOGWALL_DIST_FAR_M, u);
    const fadeIn = smoothstep(appearS, appearS + 0.45, effLushT);
    const wallAlpha = fadeIn * lookDefaults.maxWallAlpha;
    const flash = evalFlashPulses(pulseT, APPROACH_FLASH_PULSES);
    const rainBoost = smoothstep(appearS + 0.15, engulfStartS, effLushT) * 0.55;
    return {
      active: true,
      phase: 'approach',
      wallVisible: wallAlpha > 0.004,
      wrapVisible: false,
      wallDistM,
      wallAlpha,
      wrapAlpha: 0,
      flash,
      rainBoost,
      progress: u * 0.52,
    };
  }

  // Engulf / grey-out: 27.3 -> 27.833 s (fog passes through camera, wraps balcony & hands)
  const eU = smoothstep(engulfStartS, cut, effLushT);
  const wallDistM = LUSH_FOGWALL_DIST_NEAR_M * (1 - 0.85 * eU);
  const wallAlpha = (1 - eU * 0.45) * lookDefaults.maxWallAlpha;
  const wrapAlpha = eU * lookDefaults.maxWrapAlpha;
  const flash = Math.max(
    evalFlashPulses(pulseT, APPROACH_FLASH_PULSES),
    0.25 * Math.sin(eU * Math.PI),
  );
  const rainBoost = 0.55 + 0.37 * eU;
  return {
    active: true,
    phase: 'engulf',
    wallVisible: wallAlpha > 0.004,
    wrapVisible: wrapAlpha > 0.004,
    wallDistM,
    wallAlpha,
    wrapAlpha,
    flash,
    rainBoost,
    progress: 0.52 + 0.20 * eU,
  };
}

const FOG_NOISE_GLSL = /* glsl */ `
float sfHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float sfNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = sfHash(i);
  float b = sfHash(i + vec2(1.0, 0.0));
  float c = sfHash(i + vec2(0.0, 1.0));
  float d = sfHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float sfFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  for (int i = 0; i < 4; i++) {
    v += a * sfNoise(p);
    p = p * 2.03 + vec2(13.7, 7.3);
    a *= 0.5;
  }
  return v;
}
`;

/**
 * Create the live 3D Lush -> Storm fog wall renderer (at most 2 draws during the ~4.3 s transition window,
 * 0 draws everywhere else; depth-tested wall plane so INREACH_05/balcony/hands stay cleanly in front during approach,
 * plus fullscreen wrap veil during 27.3s -> Storm 1.5s to wrap balcony & hands into grey-out and clear).
 */
export function createLushFogWall({ enabled = true, look = LUSH_FOGWALL_LOOK_DEFAULTS } = {}) {
  const cfg = { ...LUSH_FOGWALL_LOOK_DEFAULTS, ...(look || {}) };
  const group = new THREE.Group();
  group.name = 'lush-storm-fog-wall';
  group.visible = false;

  const baseCol = new THREE.Color(cfg.baseColor);
  const coreCol = new THREE.Color(cfg.coreColor);
  const flashCol = new THREE.Color(cfg.flashColor);

  // 1) World-space approaching fog wall (depthTest=true so INREACH_05, balcony & hands stay in front until engulf)
  const wallGeo = new THREE.PlaneGeometry(1, 1);
  const wallMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 0 },
      uFlash: { value: 0 },
      uNoiseScale: { value: cfg.noiseScale },
      uScrollSpeed: { value: cfg.scrollSpeed },
      uBaseColor: { value: baseCol.clone() },
      uCoreColor: { value: coreCol.clone() },
      uFlashColor: { value: flashCol.clone() },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uAlpha;
      uniform float uFlash;
      uniform float uNoiseScale;
      uniform float uScrollSpeed;
      uniform vec3 uBaseColor;
      uniform vec3 uCoreColor;
      uniform vec3 uFlashColor;
      varying vec2 vUv;
      ${FOG_NOISE_GLSL}
      void main() {
        vec2 p = (vUv - 0.5) * vec2(1.9, 1.35);
        float t = uTime * uScrollSpeed;
        float n1 = sfFbm(vUv * uNoiseScale + vec2(t * 0.45, -t * 0.18));
        float n2 = sfFbm(vUv * (uNoiseScale * 1.9) + vec2(-t * 0.35, t * 0.25));
        float billow = mix(n1, n2, 0.42);
        // Heavy stormy silhouette: denser low/center bank with soft billowing top/side skirt
        float radial = length(p * vec2(0.82, 0.95));
        float edgeMask = 1.0 - smoothstep(0.45, 1.08, radial - (billow - 0.5) * 0.38);
        float groundBank = smoothstep(1.05, 0.12, vUv.y + (billow - 0.5) * 0.22);
        float density = clamp(edgeMask * (0.55 + 0.55 * groundBank) * (0.72 + 0.55 * billow), 0.0, 1.0);

        // Internal lightning core illuminates billowing folds from inside
        vec2 boltCenter = vec2(0.48 + 0.12 * sin(uTime * 3.1), 0.56);
        float coreGlow = exp(-5.2 * dot(vUv - boltCenter, vUv - boltCenter)) * (0.45 + 0.85 * billow);
        vec3 col = mix(uCoreColor, uBaseColor, clamp(billow * 0.9 + vUv.y * 0.25, 0.0, 1.0));
        col += uFlashColor * (uFlash * (0.35 + 1.15 * coreGlow));

        float a = clamp(density * uAlpha, 0.0, 1.0);
        if (a <= 0.003) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
  });
  const wallMesh = new THREE.Mesh(wallGeo, wallMat);
  wallMesh.name = 'lush-fog-wall-plane';
  wallMesh.renderOrder = 40;
  wallMesh.frustumCulled = false;
  wallMesh.userData.noTouch = true;
  wallMesh.raycast = () => {};
  wallMesh.visible = false;
  group.add(wallMesh);

  // 2) Fullscreen engulf/wrap veil (renderOrder=650, depthTest=false) wraps balcony & hands during 27.3s -> Storm 1.5s
  const wrapGeo = new THREE.PlaneGeometry(2, 2);
  const wrapMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 0 },
      uFlash: { value: 0 },
      uNoiseScale: { value: cfg.noiseScale },
      uScrollSpeed: { value: cfg.scrollSpeed },
      uBaseColor: { value: baseCol.clone() },
      uCoreColor: { value: coreCol.clone() },
      uFlashColor: { value: flashCol.clone() },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uAlpha;
      uniform float uFlash;
      uniform float uNoiseScale;
      uniform float uScrollSpeed;
      uniform vec3 uBaseColor;
      uniform vec3 uCoreColor;
      uniform vec3 uFlashColor;
      varying vec2 vUv;
      ${FOG_NOISE_GLSL}
      void main() {
        float t = uTime * (uScrollSpeed * 1.35);
        float n = sfFbm(vUv * (uNoiseScale * 1.15) + vec2(t * 0.35, -t * 0.22));
        vec3 col = mix(uCoreColor, uBaseColor, clamp(0.35 + 0.65 * n, 0.0, 1.0));
        col += uFlashColor * (uFlash * (0.28 + 0.55 * n));
        // Slight edge-first wrap when thinning/thickening so hands/rail dissolve naturally into grey-out
        float edge = length((vUv - 0.5) * 1.6);
        float a = clamp(uAlpha * (0.86 + 0.14 * n + 0.08 * edge), 0.0, 1.0);
        if (a <= 0.003) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
  });
  const wrapMesh = new THREE.Mesh(wrapGeo, wrapMat);
  wrapMesh.name = 'lush-fog-wrap-veil';
  wrapMesh.renderOrder = 650;
  wrapMesh.frustumCulled = false;
  wrapMesh.userData.noTouch = true;
  wrapMesh.raycast = () => {};
  wrapMesh.visible = false;
  group.add(wrapMesh);

  const _fwd = new THREE.Vector3();
  let lastState = evaluateLushStormFogWall({ t: 0 });

  const update = ({
    t = 0,
    lushT0 = 0,
    lushDuration = 668 / 24,
    stormT0 = null,
    lushLocalT = null,
    mode = 'end',
    flashT = null,
    camera = null,
    time = 0,
    inGallery = false,
  } = {}) => {
    if (!enabled || inGallery) {
      group.visible = false;
      wallMesh.visible = false;
      wrapMesh.visible = false;
      lastState = evaluateLushStormFogWall({ t: -1, lushT0, lushDuration, stormT0 });
      return lastState;
    }

    const st = evaluateLushStormFogWall({ t, lushT0, lushDuration, stormT0, lushLocalT, lookDefaults: cfg, mode, flashT });
    lastState = st;

    group.visible = st.active;
    wallMesh.visible = st.wallVisible && Boolean(camera);
    wrapMesh.visible = st.wrapVisible;

    if (wallMesh.visible && camera) {
      camera.updateMatrixWorld();
      camera.getWorldDirection(_fwd);
      wallMesh.position.copy(camera.position).addScaledVector(_fwd, st.wallDistM);
      wallMesh.quaternion.copy(camera.quaternion);
      const fovRad = THREE.MathUtils.degToRad(camera.fov || 44);
      const aspect = Math.max(1.0, camera.aspect || (16 / 9));
      const h = 2 * st.wallDistM * Math.tan(fovRad * 0.5) * 1.55;
      const w = h * aspect * 1.15;
      wallMesh.scale.set(w, h, 1);
      wallMat.uniforms.uTime.value = time;
      wallMat.uniforms.uAlpha.value = st.wallAlpha;
      wallMat.uniforms.uFlash.value = st.flash;
    }

    if (wrapMesh.visible) {
      wrapMat.uniforms.uTime.value = time;
      wrapMat.uniforms.uAlpha.value = st.wrapAlpha;
      wrapMat.uniforms.uFlash.value = st.flash;
    }

    return st;
  };

  return {
    object: group,
    wallMesh,
    wrapMesh,
    enabled: Boolean(enabled),
    get state() { return lastState; },
    update,
    dispose() {
      wallGeo.dispose();
      wallMat.dispose();
      wrapGeo.dispose();
      wrapMat.dispose();
    },
  };
}
