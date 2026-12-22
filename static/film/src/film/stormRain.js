import * as THREE from 'three';

/**
 * Storm Foreground Rain, Impact Splash Crowns, Fingertip/Rail Drips & Flash-Cue Sync
 * (#7244466620, #7244488201, #7246219660, #7246314855).
 *
 * Physical spec from atelier (#7246314855):
 * - Plate rain falls along Blender world dir (0.12, -1.15, -1.0) normalised at 18 u/f @ 24 fps (36 u = 1 m).
 *   In Blender (X forward, Y left, Z up), -Y is screen-right from the rider's view:
 *   1.15:1 sideways (left-to-right) to down, speed = (18 / 36) * 24 = 12.0 m/s.
 * - Lightning flashes come from storm.track.json cues.flashes[] ({ t, strength, kind?, pulses? })
 *   where big strikes pulse 3 re-strikes over +0.4..+1.4 s.
 * - HD 520 budget: strictly 3 draw calls total (streaks + rail/arm splashes + drips), zero per-frame allocations,
 *   mesh/UV-agnostic so rigger's final scanned hands GLB swaps in cleanly.
 */

export const STORM_RAIN_SPEC = Object.freeze({
  blenderWorldDir: Object.freeze([0.12, -1.15, -1.0]),
  unitsPerFrame: 18,
  fps: 24,
  unitsPerMeter: 36,
  speedMetersPerSec: (18 / 36) * 24, // 12.0 m/s
  sidewaysToDownRatio: 1.15,
});

/** Exact 4x2 (1024x512) cell layout for atelier's rain_droplet_atlas.png (#7317341153). */
export const STORM_DROPLET_CELLS = Object.freeze({
  BEAD_S: 0,
  BEAD_M: 1,
  BEAD_L: 2,
  CLUSTER: 3,
  RUNOFF: 4,
  DRIP_FORMING: 5,
  DRIP_FALLING: 6,
  SPECK: 7,
});

/** Storm 1024x512 4x2 rain sprite atlases from atelier (#7319557595). */
export const STORM_RAIN_ATLAS_MANIFEST = Object.freeze({
  splashUrl: 'textures/storm/rain_splash_atlas.png',
  dropletUrl: 'textures/storm/rain_droplet_atlas.png',
  dropletNormalUrl: 'textures/storm/rain_droplet_normal.png',
  cols: 4,
  rows: 2,
  splashGroundLine: 0.77, // 77% down from top = 23% from bottom (offset +0.27 on [-0.5, 0.5] quad)
  splashFps: 27,          // squarely within atelier's 24-30 fps spec
});

/** Shipped Storm v12 flash cues (672 frames @ 24 fps = 28.0 s, #7659928987). */
export const STORM_V12_FLASHES = Object.freeze([
  Object.freeze({ t: 0.6, strength: 0.3, kind: 'distant' }),
  Object.freeze({ t: 3.8, strength: 0.3, kind: 'distant' }),
  Object.freeze({ t: 11.2, strength: 1.0, kind: 'big' }),
  Object.freeze({ t: 15.6, strength: 0.25, kind: 'distant' }),
  Object.freeze({ t: 22.4, strength: 0.7, kind: 'distant' }),
  Object.freeze({ t: 26.2, strength: 0.3, kind: 'distant' }),
]);

/** Motion-test flash cues supplied by atelier (#7246314855). */
export const STORM_TEST_FLASHES = Object.freeze([
  Object.freeze({ t: 0.4, strength: 0.3, kind: 'distant' }),
  Object.freeze({ t: 1.9, strength: 0.3, kind: 'distant' }),
  Object.freeze({
    t: 3.3,
    strength: 1.0,
    kind: 'big',
    pulses: Object.freeze([
      Object.freeze({ offset: 0.45, strength: 0.78 }),
      Object.freeze({ offset: 0.85, strength: 0.62 }),
      Object.freeze({ offset: 1.25, strength: 0.46 }),
    ]),
  }),
  Object.freeze({ t: 6.4, strength: 0.25, kind: 'distant' }),
]);

const DEFAULT_BIG_RESTRIKES = Object.freeze([
  Object.freeze({ offset: 0.45, strength: 0.78 }),
  Object.freeze({ offset: 0.85, strength: 0.62 }),
  Object.freeze({ offset: 1.25, strength: 0.46 }),
]);

/**
 * Convert a Blender rider-world rain direction [fwdX, leftY, upZ] into Three.js camera-local
 * space (+X screen-right, +Y screen-up, -Z forward), normalised to unit length.
 */
export function blenderRainDirToCameraSpace(blenderDir = STORM_RAIN_SPEC.blenderWorldDir, out = new THREE.Vector3()) {
  const bx = Number(blenderDir?.[0]) || 0;
  const by = Number(blenderDir?.[1]) || 0;
  const bz = Number(blenderDir?.[2]) || 0;
  // Blender +X = forward -> Three camera -Z; Blender -Y = screen-right -> Three camera +X; Blender +Z = up -> Three camera +Y
  out.set(-by, bz, -bx);
  if (out.lengthSq() < 1e-8) out.set(1.15, -1.0, -0.12);
  return out.normalize();
}

function pulseEnvelope(age, duration = 0.24) {
  if (age < 0 || age > duration) return 0;
  const peak = Math.min(0.045, duration * 0.2);
  if (age < peak) {
    const u = age / Math.max(1e-4, peak);
    return Math.sin(u * Math.PI * 0.5);
  }
  const u = (age - peak) / Math.max(1e-4, duration - peak);
  return Math.pow(Math.max(0, 1 - u), 1.85);
}

/**
 * Scrub-safe deterministic evaluator for `storm.track.json` `cues.flashes[]` (#7246314855).
 * Returns `{ flash, primary, restrike, activeIndex }` in `[0, 1]`.
 */
export function evaluateStormFlashes(flashes, localT = 0) {
  if (!Array.isArray(flashes) || flashes.length === 0 || !Number.isFinite(localT)) {
    return { flash: 0, primary: 0, restrike: 0, activeIndex: -1 };
  }
  let bestFlash = 0;
  let bestPrimary = 0;
  let bestRestrike = 0;
  let activeIndex = -1;

  for (let i = 0; i < flashes.length; i++) {
    const ev = flashes[i];
    if (!ev) continue;
    const t0 = Number(ev.t);
    const strength = Math.min(1.5, Math.max(0, Number(ev.strength ?? 0.5)));
    if (!Number.isFinite(t0) || strength <= 0) continue;

    const age = localT - t0;
    if (age < 0 || age > 2.2) continue;

    const isBig = ev.kind === 'big' || ev.big === true || strength >= 0.75;
    const pVal = pulseEnvelope(age, isBig ? 0.28 : 0.24) * strength;
    let rVal = 0;

    if (isBig) {
      const pulses = Array.isArray(ev.pulses) && ev.pulses.length ? ev.pulses : DEFAULT_BIG_RESTRIKES;
      for (let j = 0; j < pulses.length; j++) {
        const p = pulses[j];
        const off = Number(p?.offset ?? p?.dt ?? p?.t);
        const ps = Number(p?.strength ?? 0.6);
        if (!Number.isFinite(off) || ps <= 0) continue;
        const v = pulseEnvelope(age - off, 0.20) * strength * ps;
        if (v > rVal) rVal = v;
      }
    }

    const combined = Math.min(1, Math.max(pVal, rVal));
    if (combined > bestFlash) {
      bestFlash = combined;
      activeIndex = i;
    }
    if (pVal > bestPrimary) bestPrimary = Math.min(1, pVal);
    if (rVal > bestRestrike) bestRestrike = Math.min(1, rVal);
  }

  return { flash: bestFlash, primary: bestPrimary, restrike: bestRestrike, activeIndex };
}

/**
 * Scrub-safe deterministic rider flinch curve driven by `storm.track.json` `cues.flashes[]` (#7659928987).
 * Big strikes (e.g. t = 11.2 s, strength = 1.0) trigger a sharp startled recoil (~0.09 s onset),
 * brief adrenaline hold/tremor through the re-strikes (~0.45 s), and a smooth >= 0.7 s recovery onto the rail.
 * Returns `{ flinch, peak, tremor, isBig, activeIndex }`.
 */
export function evaluateStormFlinch(flashes, localT = 0) {
  if (!Array.isArray(flashes) || flashes.length === 0 || !Number.isFinite(localT)) {
    return { flinch: 0, peak: 0, tremor: 0, isBig: false, activeIndex: -1 };
  }
  let bestFlinch = 0;
  let bestPeak = 0;
  let bestTremor = 0;
  let bestIsBig = false;
  let activeIndex = -1;

  for (let i = 0; i < flashes.length; i++) {
    const ev = flashes[i];
    if (!ev) continue;
    const t0 = Number(ev.t);
    const strength = Math.min(1.5, Math.max(0, Number(ev.strength ?? 0.5)));
    if (!Number.isFinite(t0) || strength <= 0) continue;

    const isBig = ev.kind === 'big' || ev.big === true || strength >= 0.75;
    const dur = isBig ? 1.25 : 0.55;
    const age = localT - t0;
    if (age < 0 || age > dur) continue;

    let env = 0;
    if (isBig) {
      if (age < 0.09) {
        const u = age / 0.09;
        env = Math.sin(u * Math.PI * 0.5);
      } else if (age < 0.45) {
        const u = (age - 0.09) / 0.36;
        env = 1.0 - 0.18 * u;
      } else {
        const u = (age - 0.45) / (dur - 0.45);
        const s = u * u * (3 - 2 * u);
        env = 0.82 * (1 - s);
      }
    } else {
      const peakT = 0.08;
      if (age < peakT) {
        env = Math.sin((age / peakT) * Math.PI * 0.5);
      } else {
        const u = (age - peakT) / (dur - peakT);
        const s = u * u * (3 - 2 * u);
        env = 1 - s;
      }
    }

    const scale = isBig ? Math.min(1, strength) : Math.min(0.32, strength * 0.36);
    const val = Math.min(1, Math.max(0, env * scale));
    const peak = age < 0.22 ? val * Math.sin(Math.min(1, age / 0.14) * Math.PI * 0.5) : val * Math.max(0, 1 - (age - 0.22) / 0.28);
    if (val > bestFlinch) {
      bestFlinch = val;
      bestPeak = peak;
      bestIsBig = isBig;
      activeIndex = i;
      bestTremor = Math.sin(age * (isBig ? 44.0 : 28.0)) * val;
    }
  }

  return { flinch: bestFlinch, peak: bestPeak, tremor: bestTremor, isBig: bestIsBig, activeIndex };
}

function makeRng(seed = 4207) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeFallbackAtlasTex() {
  const d = new Uint8Array([255, 255, 255, 255]);
  const t = new THREE.DataTexture(d, 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

function makeFallbackNormalTex() {
  const d = new Uint8Array([128, 128, 255, 255]);
  const t = new THREE.DataTexture(d, 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

function makeNoTouch(mesh) {
  mesh.frustumCulled = false;
  mesh.userData.noTouch = true;
  mesh.raycast = () => {};
  mesh.renderOrder = 55;
  return mesh;
}

function buildStreakLayer(count, rand, dirCam) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const phases = new Float32Array(count);
  const speeds = new Float32Array(count);
  const origins = new Float32Array(count * 3);
  const sizes = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    phases[i] = rand();
    speeds[i] = 0.85 + rand() * 0.35;
    origins[i * 3 + 0] = (rand() - 0.5) * 3.8;
    origins[i * 3 + 1] = (rand() - 0.5) * 2.4;
    origins[i * 3 + 2] = -(0.55 + rand() * 2.15);
    sizes[i * 2 + 0] = 0.0055 + rand() * 0.0045; // thin crisp streak width (m)
    sizes[i * 2 + 1] = 0.16 + rand() * 0.22;     // motion-blurred streak length (m)
  }

  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
  geo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(speeds, 1));
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origins, 3));
  geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 2));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uFlash: { value: 0 },
      uDir: { value: dirCam.clone() },
      uSpeedMps: { value: STORM_RAIN_SPEC.speedMetersPerSec },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aPhase;
      attribute float aSpeed;
      attribute vec3 aOrigin;
      attribute vec2 aSize;
      uniform float uTime, uSpeedMps;
      uniform vec3 uDir;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        vUv = uv;
        float travel = 3.2;
        float frac = fract(aPhase + uTime * (uSpeedMps * aSpeed) / travel);
        vec3 center = aOrigin + uDir * ((frac - 0.5) * travel);
        // Align quad Y axis with rain fall direction in camera-local space, X perpendicular in screen plane
        vec2 d2 = normalize(uDir.xy);
        vec3 upA = vec3(d2.x, d2.y, 0.0);
        vec3 rightA = vec3(-d2.y, d2.x, 0.0);
        vec3 localPos = center + rightA * (position.x * aSize.x) + upA * (position.y * aSize.y);
        vAlpha = smoothstep(0.0, 0.14, frac) * smoothstep(1.0, 0.84, frac);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uIntensity, uFlash;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        if (uIntensity <= 0.01) discard;
        float edgeX = 1.0 - smoothstep(0.12, 0.5, abs(vUv.x - 0.5));
        float edgeY = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.65, vUv.y);
        float a = edgeX * edgeY * vAlpha * uIntensity * (0.28 + 0.52 * uFlash);
        if (a <= 0.006) discard;
        vec3 col = mix(vec3(0.54, 0.68, 0.78), vec3(0.92, 0.97, 1.0), clamp(uFlash * 0.85, 0.0, 1.0));
        gl_FragColor = vec4(col * a, a);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'FX_STORM_RAIN_STREAKS';
  const idMat = new THREE.Matrix4();
  for (let i = 0; i < count; i++) mesh.setMatrixAt(i, idMat);
  mesh.instanceMatrix.needsUpdate = true;
  return { mesh: makeNoTouch(mesh), geo, mat };
}

function buildSplashLayer(count, rand, fallbackTex) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const params = new Float32Array(count * 4); // x: phase, y: rate, z: size, w: zone (0=rail, 1=arm)
  const anchors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const isArm = i >= Math.floor(count * 0.62);
    params[i * 4 + 0] = rand();
    params[i * 4 + 1] = 0.42 + rand() * 0.36; // total cycle duration (s); active 8-frame flipbook plays at 27 fps (~0.296 s)
    params[i * 4 + 2] = isArm ? (0.048 + rand() * 0.028) : (0.068 + rand() * 0.042);
    params[i * 4 + 3] = isArm ? 1.0 : 0.0;

    if (isArm) {
      const side = (i % 2 === 0) ? -1 : 1;
      anchors[i * 3 + 0] = side * (0.20 + rand() * 0.22);
      anchors[i * 3 + 1] = -0.36 + rand() * 0.14;
      anchors[i * 3 + 2] = -(0.46 + rand() * 0.26);
    } else {
      // Front balcony handrail top in camera-local space: ~1.04 m ahead (-Z), ~0.31 m below eye (-Y), spanning X
      anchors[i * 3 + 0] = (rand() - 0.5) * 2.2;
      anchors[i * 3 + 1] = -0.31 + (rand() - 0.5) * 0.02;
      anchors[i * 3 + 2] = -(0.98 + rand() * 0.14);
    }
  }

  geo.setAttribute('aParam', new THREE.InstancedBufferAttribute(params, 4));
  geo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 3));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uFlash: { value: 0 },
      uBalconyAmt: { value: 1.0 },
      uRailY: { value: -0.31 },
      uRailZ: { value: -1.04 },
      uSplashDur: { value: 8.0 / STORM_RAIN_ATLAS_MANIFEST.splashFps },
      uAtlas: { value: fallbackTex },
      uAtlasGrid: { value: new THREE.Vector2(4, 2) },
      uUseAtlas: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aParam;
      attribute vec3 aAnchor;
      uniform float uTime, uBalconyAmt, uRailY, uRailZ, uSplashDur, uUseAtlas;
      varying vec2 vUv;
      varying float vAge;
      varying float vKeep;
      void main() {
        vUv = uv;
        float cyc = aParam.x + uTime / max(0.32, aParam.y);
        float cell = floor(cyc);
        float elapsed = fract(cyc) * aParam.y;
        vAge = elapsed / max(0.1, uSplashDur);
        // Deterministic per-cycle horizontal jitter along rail / forearm so impacts never repeat in one spot
        float jx = fract(sin(cell * 127.1 + aParam.x * 311.7) * 43758.5453) - 0.5;
        float jz = fract(sin(cell * 269.5 + aParam.x * 183.3) * 43758.5453) - 0.5;
        vec3 base = aAnchor;
        if (aParam.w < 0.5) {
          base.x += jx * 0.45;
          base.y = uRailY;
          base.z = uRailZ + jz * 0.06;
          vKeep = uBalconyAmt;
        } else {
          base.x += jx * 0.08;
          base.y += jz * 0.04;
          vKeep = 1.0;
        }
        // Atlas already animates crown growth/collapse inside cells with ground line at 77% from top (v = 0.23 -> +0.27 quad Y offset).
        float sc = uUseAtlas > 0.5 ? aParam.z : aParam.z * (0.45 + 0.85 * clamp(vAge, 0.0, 1.0));
        float yOff = uUseAtlas > 0.5 ? 0.27 : 0.35;
        vec3 localPos = base + vec3(position.x * sc, (position.y + yOff) * sc, 0.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uIntensity, uFlash, uUseAtlas;
      uniform sampler2D uAtlas;
      uniform vec2 uAtlasGrid;
      varying vec2 vUv;
      varying float vAge;
      varying float vKeep;
      void main() {
        if (uIntensity <= 0.01 || vKeep <= 0.01 || vAge < 0.0 || vAge >= 1.0) discard;
        float a = 0.0;
        float shade = 1.0;
        if (uUseAtlas > 0.5) {
          float total = max(1.0, uAtlasGrid.x * uAtlasGrid.y);
          float idx = floor(clamp(vAge, 0.0, 0.999) * total);
          float col = mod(idx, uAtlasGrid.x);
          float row = floor(idx / uAtlasGrid.x);
          vec2 cellUv = (vec2(col, uAtlasGrid.y - 1.0 - row) + vUv) / uAtlasGrid;
          vec4 tex = texture2D(uAtlas, cellUv);
          // Straight-alpha white/neutral splash atlas (#7319557595): 8-frame flipbook already includes rise & fade
          shade = max(tex.r, max(tex.g, tex.b));
          a = tex.a;
        } else {
          float env = smoothstep(0.0, 0.14, vAge) * (1.0 - smoothstep(0.45, 1.0, vAge));
          // Procedural crown splash: expanding rim + tilted fan of micro-jets biased left-to-right by wind
          vec2 p = vUv - vec2(0.46, 0.22);
          p.x -= p.y * 0.28; // wind tilt
          float r = length(p * vec2(1.0, 1.35));
          float ang = atan(p.y, p.x);
          float rimR = 0.10 + vAge * 0.34;
          float crown = smoothstep(0.075, 0.012, abs(r - rimR)) * smoothstep(-0.04, 0.10, p.y);
          float jets = pow(max(0.0, sin(ang * 7.0 + 0.8)), 3.0) * smoothstep(rimR + 0.14, rimR - 0.04, r) * smoothstep(0.04, 0.16, r);
          float core = smoothstep(0.14, 0.0, length((vUv - vec2(0.48, 0.18)) * vec2(0.9, 2.2))) * (1.0 - vAge);
          a = clamp((crown * 0.68 + jets * 0.55 + core * 0.50) * env, 0.0, 1.0);
        }
        a *= uIntensity * vKeep * (0.42 + 0.55 * uFlash);
        if (a <= 0.008) discard;
        vec3 col = mix(vec3(0.62, 0.76, 0.86), vec3(0.95, 0.98, 1.0), clamp(uFlash * 0.9, 0.0, 1.0)) * shade;
        gl_FragColor = vec4(col * a, a);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'FX_STORM_RAIN_SPLASHES';
  const idMat = new THREE.Matrix4();
  for (let i = 0; i < count; i++) mesh.setMatrixAt(i, idMat);
  mesh.instanceMatrix.needsUpdate = true;
  return { mesh: makeNoTouch(mesh), geo, mat };
}

function buildDripLayer(count, rand, dirCam, fallbackTex, fallbackNormalTex) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const params = new Float32Array(count * 4); // x: phase, y: cycleSec, z: size, w: zone (0=rail, 1=finger)
  const anchors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const isFinger = i >= Math.floor(count * 0.55);
    params[i * 4 + 0] = rand();
    params[i * 4 + 1] = 1.4 + rand() * 1.6;
    params[i * 4 + 2] = isFinger ? (0.014 + rand() * 0.008) : (0.018 + rand() * 0.010);
    params[i * 4 + 3] = isFinger ? 1.0 : 0.0;

    if (isFinger) {
      const side = (i % 2 === 0) ? -1 : 1;
      anchors[i * 3 + 0] = side * (0.16 + rand() * 0.16);
      anchors[i * 3 + 1] = -0.31 + rand() * 0.08;
      anchors[i * 3 + 2] = -(0.52 + rand() * 0.16);
    } else {
      anchors[i * 3 + 0] = (rand() - 0.5) * 2.0;
      anchors[i * 3 + 1] = -0.36;
      anchors[i * 3 + 2] = -(0.98 + rand() * 0.10);
    }
  }

  geo.setAttribute('aParam', new THREE.InstancedBufferAttribute(params, 4));
  geo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 3));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uFlash: { value: 0 },
      uBalconyAmt: { value: 1.0 },
      uRailBottomY: { value: -0.38 },
      uRailZ: { value: -1.04 },
      uDir: { value: dirCam.clone() },
      uAtlas: { value: fallbackTex },
      uNormalAtlas: { value: fallbackNormalTex },
      uAtlasGrid: { value: new THREE.Vector2(4, 2) },
      uUseAtlas: { value: 0 },
      uUseNormal: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aParam;
      attribute vec3 aAnchor;
      uniform float uTime, uBalconyAmt, uRailBottomY, uRailZ;
      uniform vec3 uDir;
      varying vec2 vUv;
      varying float vFall;
      varying float vKeep;
      void main() {
        vUv = uv;
        float u = fract(aParam.x + uTime / max(0.4, aParam.y));
        // 0..0.48: hanging bead swells; 0.48..1.0: detaches & falls with wind slant
        float swell = smoothstep(0.0, 0.46, u);
        float fallT = max(0.0, (u - 0.48) / 0.52);
        vFall = fallT;
        vec3 base = aAnchor;
        if (aParam.w < 0.5) {
          base.y = uRailBottomY;
          base.z = uRailZ;
          vKeep = uBalconyAmt;
        } else {
          vKeep = 1.0;
        }
        vec3 fallOff = vec3(uDir.x * 0.22 * fallT * fallT, -0.45 * fallT * fallT, 0.0);
        float sx = aParam.z * mix(0.55, 1.0, swell) * (1.0 - 0.25 * fallT);
        float sy = aParam.z * (1.25 + 1.8 * fallT) * mix(0.6, 1.0, swell);
        vec3 localPos = base + fallOff + vec3(position.x * sx, position.y * sy, 0.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(localPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uIntensity, uFlash, uUseAtlas, uUseNormal;
      uniform sampler2D uAtlas, uNormalAtlas;
      uniform vec2 uAtlasGrid;
      varying vec2 vUv;
      varying float vFall;
      varying float vKeep;
      void main() {
        if (uIntensity <= 0.01 || vKeep <= 0.01) discard;
        float a = 0.0;
        float shade = 1.0;
        if (uUseAtlas > 0.5) {
          // Exact 4x2 cell layout (#7317341153): cell 5 = drip forming, cell 6 = drip falling
          float idx = vFall > 0.02 ? 6.0 : 5.0;
          float col = mod(idx, uAtlasGrid.x);
          float row = floor(idx / uAtlasGrid.x);
          vec2 cellUv = (vec2(col, uAtlasGrid.y - 1.0 - row) + vUv) / uAtlasGrid;
          vec4 tex = texture2D(uAtlas, cellUv);
          a = tex.a;
          shade = max(tex.r, max(tex.g, tex.b));
          if (uUseNormal > 0.5) {
            vec3 n = normalize(texture2D(uNormalAtlas, cellUv).xyz * 2.0 - 1.0);
            vec3 lightDir = normalize(vec3(-0.35, 0.65, 0.68));
            float spec = pow(max(dot(n, lightDir), 0.0), 10.0);
            float rim = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.2);
            shade *= 0.65 + spec * (0.75 + 0.95 * uFlash) + rim * (0.45 + 0.65 * uFlash);
          }
        } else {
          // Crisp teardrop bead with specular glint
          vec2 p = (vUv - vec2(0.5, 0.42)) * vec2(1.75, 1.0);
          p.x *= 1.0 + max(0.0, p.y) * 1.15; // taper top
          float body = smoothstep(0.44, 0.14, length(p));
          float glint = smoothstep(0.18, 0.02, length(vUv - vec2(0.42, 0.36)));
          a = clamp(body * 0.55 + glint * 0.65, 0.0, 1.0);
        }
        float fade = 1.0 - smoothstep(0.75, 1.0, vFall);
        a *= fade * uIntensity * vKeep * (0.48 + 0.52 * uFlash);
        if (a <= 0.008) discard;
        vec3 col = mix(vec3(0.66, 0.80, 0.90), vec3(0.96, 0.99, 1.0), clamp(uFlash * 0.85, 0.0, 1.0)) * shade;
        gl_FragColor = vec4(col * a, a);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'FX_STORM_RAIN_DRIPS';
  const idMat = new THREE.Matrix4();
  for (let i = 0; i < count; i++) mesh.setMatrixAt(i, idMat);
  mesh.instanceMatrix.needsUpdate = true;
  return { mesh: makeNoTouch(mesh), geo, mat };
}

/**
 * Create the 3-draw-call HD 520-budgeted Storm foreground rain controller.
 */
export function createStormForegroundRain({
  enabled = true,
  streakCount = 120,
  splashCount = 32,
  dripCount = 20,
  seed = 4207,
  blenderDir = STORM_RAIN_SPEC.blenderWorldDir,
} = {}) {
  const rand = makeRng(seed);
  const dirCam = blenderRainDirToCameraSpace(blenderDir);
  const fallbackTex = makeFallbackAtlasTex();
  const fallbackNormalTex = makeFallbackNormalTex();

  const group = new THREE.Group();
  group.name = 'storm-foreground-rain';
  group.visible = false;

  const streaks = buildStreakLayer(streakCount, rand, dirCam);
  const splashes = buildSplashLayer(splashCount, rand, fallbackTex);
  const drips = buildDripLayer(dripCount, rand, dirCam, fallbackTex, fallbackNormalTex);
  group.add(streaks.mesh, splashes.mesh, drips.mesh);

  let lastIntensity = 0;
  let lastFlash = 0;
  let lastWetness = 0;
  let disposed = false;
  const ownedTextures = [];

  const configureAtlasTex = (tex, isNormal = false) => {
    if (!tex) return tex;
    tex.colorSpace = isNormal ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.premultiplyAlpha = false;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  };

  const api = {
    object: group,
    enabled: Boolean(enabled),
    dirCam,
    drawCallCount: 3,
    meshes: { streaks: streaks.mesh, splashes: splashes.mesh, drips: drips.mesh },
    get intensity() { return lastIntensity; },
    get flash() { return lastFlash; },
    get wetness() { return lastWetness; },
    setSplashAtlas(texture, cols = 4, rows = 2) {
      if (!texture) {
        splashes.mat.uniforms.uAtlas.value = fallbackTex;
        splashes.mat.uniforms.uUseAtlas.value = 0;
        return;
      }
      splashes.mat.uniforms.uAtlas.value = texture;
      splashes.mat.uniforms.uAtlasGrid.value.set(Math.max(1, cols), Math.max(1, rows));
      splashes.mat.uniforms.uUseAtlas.value = 1;
    },
    setDropletAtlas(texture, cols = 4, rows = 2, normalTexture = null) {
      if (!texture) {
        drips.mat.uniforms.uAtlas.value = fallbackTex;
        drips.mat.uniforms.uUseAtlas.value = 0;
        drips.mat.uniforms.uNormalAtlas.value = fallbackNormalTex;
        drips.mat.uniforms.uUseNormal.value = 0;
        return;
      }
      drips.mat.uniforms.uAtlas.value = texture;
      drips.mat.uniforms.uAtlasGrid.value.set(Math.max(1, cols), Math.max(1, rows));
      drips.mat.uniforms.uUseAtlas.value = 1;
      if (normalTexture) {
        drips.mat.uniforms.uNormalAtlas.value = normalTexture;
        drips.mat.uniforms.uUseNormal.value = 1;
      }
    },
    setDropletNormal(normalTexture) {
      if (!normalTexture) {
        drips.mat.uniforms.uNormalAtlas.value = fallbackNormalTex;
        drips.mat.uniforms.uUseNormal.value = 0;
        return;
      }
      drips.mat.uniforms.uNormalAtlas.value = normalTexture;
      drips.mat.uniforms.uUseNormal.value = 1;
    },
    async loadAtlases(manifest = STORM_RAIN_ATLAS_MANIFEST, loader = null) {
      if (!enabled || disposed || !manifest) return { loaded: false };
      const texLoader = loader || new THREE.TextureLoader();
      const cols = manifest.cols || 4;
      const rows = manifest.rows || 2;
      const loadOne = (url, isNormal = false) => {
        if (!url) return Promise.resolve(null);
        return new Promise((resolve) => {
          texLoader.load(
            url,
            (tex) => {
              if (disposed) { tex.dispose?.(); resolve(null); return; }
              configureAtlasTex(tex, isNormal);
              ownedTextures.push(tex);
              resolve(tex);
            },
            undefined,
            () => resolve(null),
          );
        });
      };
      const [splashTex, dropletTex, dropletNorm] = await Promise.all([
        loadOne(manifest.splashUrl, false),
        loadOne(manifest.dropletUrl, false),
        loadOne(manifest.dropletNormalUrl, true),
      ]);
      if (disposed) return { loaded: false };
      if (splashTex) api.setSplashAtlas(splashTex, cols, rows);
      if (dropletTex) api.setDropletAtlas(dropletTex, cols, rows, dropletNorm);
      else if (dropletNorm) api.setDropletNormal(dropletNorm);
      return {
        loaded: Boolean(splashTex || dropletTex || dropletNorm),
        splash: Boolean(splashTex),
        droplet: Boolean(dropletTex),
        normal: Boolean(dropletNorm),
      };
    },
    update(dt = 0.016, {
      camera = null,
      stormWeight = 0,
      calm = 0,
      intensityScale = 1,
      flash = 0,
      time = 0,
      railBox = null,
      railTopY = null,
      balconyActive = true,
      inGallery = false,
    } = {}) {
      const scale = Math.min(1.5, Math.max(0, Number.isFinite(Number(intensityScale)) ? Number(intensityScale) : 1));
      const intensity = (enabled && !inGallery)
        ? Math.min(1, Math.max(0, stormWeight * (1 - calm * 0.72) * scale))
        : 0;
      const effFlash = Math.min(1, Math.max(0, Number(flash) || 0));
      const wetness = Math.min(1, Math.max(0, stormWeight * (1 - calm * 0.75) * Math.min(1.15, Math.max(0.25, scale))));

      lastIntensity = intensity;
      lastFlash = effFlash;
      lastWetness = wetness;

      const active = intensity > 0.01;
      group.visible = active;
      if (!active) return { active: false, intensity: 0, flash: effFlash, wetness };

      if (camera) {
        group.position.copy(camera.position);
        group.quaternion.copy(camera.quaternion);
      }

      const balcAmt = balconyActive ? 1.0 : 0.0;
      const rY = Number.isFinite(railTopY) ? railTopY : -0.31;
      // In balcony local space, +X is forward (camera -Z). Convert front handrail center X -> camera-local Z.
      const rZ = railBox ? -((railBox.min.x + railBox.max.x) * 0.5) : -1.04;
      const rBotY = railBox ? railBox.min.y : (rY - 0.08);

      streaks.mat.uniforms.uTime.value = time;
      streaks.mat.uniforms.uIntensity.value = intensity;
      streaks.mat.uniforms.uFlash.value = effFlash;

      splashes.mat.uniforms.uTime.value = time;
      splashes.mat.uniforms.uIntensity.value = intensity;
      splashes.mat.uniforms.uFlash.value = effFlash;
      splashes.mat.uniforms.uBalconyAmt.value = balcAmt;
      splashes.mat.uniforms.uRailY.value = rY;
      splashes.mat.uniforms.uRailZ.value = rZ;

      drips.mat.uniforms.uTime.value = time;
      drips.mat.uniforms.uIntensity.value = intensity;
      drips.mat.uniforms.uFlash.value = effFlash;
      drips.mat.uniforms.uBalconyAmt.value = balcAmt;
      drips.mat.uniforms.uRailBottomY.value = rBotY;
      drips.mat.uniforms.uRailZ.value = rZ;

      return { active: true, intensity, flash: effFlash, wetness };
    },
    dispose() {
      disposed = true;
      for (const tex of ownedTextures) tex.dispose?.();
      ownedTextures.length = 0;
      streaks.geo.dispose();
      streaks.mat.dispose();
      splashes.geo.dispose();
      splashes.mat.dispose();
      drips.geo.dispose();
      drips.mat.dispose();
      fallbackTex.dispose();
      fallbackNormalTex.dispose();
      group.clear();
    },
  };
  return api;
}
