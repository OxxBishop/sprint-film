import * as THREE from 'three';

// Storm R1.1 Lightning System (#7146936456, docs/RESEARCH-stylised-silhouettes.md):
// - Random double-strike bolt-flash events every 6-14 s while in Storm (deterministic PRNG, HD 520-cheap).
// - Drives STYLE.uStormFlash (lifts sky colour, fog colour, hemisphere light, and ONLY a thin rim on the Blocker;
//   the monster body value stays constant as a dark silhouette against the lit haze).
// - Pre-flash eye glow (~0.3 s before each strike) drives STYLE.uStormEyeGlow.
// - Placeholder onThunder hook fires 1-2 s after each strike (ready for thunder audio later).
// - Single-draw procedural forked bolt card (FX_LIGHTNING_BOLT) visible only during active flashes.
// - Opt-out via ?lightning=off.

export const PRE_FLASH_LEAD_S = 0.30;

function makeRng(seed = 1337) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function flashEnvelope(age) {
  if (age < 0 || age > 0.30) return 0;
  // Crisp double-strike with fast decay: primary (0..0.11 s) + secondary re-strike (0.15..0.28 s)
  const primary = age < 0.11 ? Math.pow(Math.sin((age / 0.11) * Math.PI), 0.7) : 0;
  const secondary = age >= 0.15 && age < 0.28 ? Math.sin(((age - 0.15) / 0.13) * Math.PI) * 0.68 : 0;
  return Math.min(1, Math.max(primary, secondary));
}

function makeBoltCard() {
  const geo = new THREE.PlaneGeometry(140, 260);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFlash: { value: 0 },
      uSeed: { value: 1.0 },
    },
    fog: false,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uFlash, uSeed;
      varying vec2 vUv;
      float zig(float y, float s) {
        return sin(y * 19.0 + s * 6.28) * 0.08 + sin(y * 47.0 - s * 11.3) * 0.035 + sin(y * 93.0 + s * 3.7) * 0.015;
      }
      void main() {
        if (uFlash <= 0.01) discard;
        float y = vUv.y;
        float mainX = 0.5 + zig(y, uSeed);
        float dMain = abs(vUv.x - mainX);
        float core = smoothstep(0.018, 0.002, dMain);
        float halo = smoothstep(0.11, 0.006, dMain) * 0.45;
        float forkMask = smoothstep(0.38, 0.46, y) * smoothstep(0.88, 0.72, y);
        float forkX = mainX + (y - 0.42) * 0.48 + zig(y * 1.4, uSeed + 2.3) * 0.55;
        float dFork = abs(vUv.x - forkX);
        float fork = (smoothstep(0.012, 0.002, dFork) * 0.75 + smoothstep(0.065, 0.006, dFork) * 0.25) * forkMask;
        float vertFade = smoothstep(0.02, 0.16, y) * smoothstep(1.0, 0.86, y);
        float intensity = (core + halo + fork) * vertFade * uFlash;
        if (intensity <= 0.01) discard;
        vec3 col = mix(vec3(0.56, 0.82, 1.0), vec3(0.95, 0.98, 1.0), clamp(core, 0.0, 1.0));
        gl_FragColor = vec4(col * intensity * 2.2, clamp(intensity, 0.0, 1.0));
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'FX_LIGHTNING_BOLT';
  mesh.rotation.y = -Math.PI / 2;
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.userData.noTouch = true;
  mesh.raycast = () => {};
  return { mesh, geo, mat };
}

export function createStormLightning({
  enabled = true,
  minInterval = 6,
  maxInterval = 14,
  preFlashLead = PRE_FLASH_LEAD_S,
  seed = 1337,
  onThunder = null,
} = {}) {
  const rand = makeRng(seed);
  const group = new THREE.Group();
  group.name = 'storm-lightning-system';
  const bolt = makeBoltCard();
  group.add(bolt.mesh);

  const pickInterval = () => minInterval + rand() * Math.max(0.1, maxInterval - minInterval);

  let timer = pickInterval();
  let strikeAge = -1;
  let flash = 0;
  let preFlash = 0;
  let strikeCount = 0;
  let thunderCount = 0;
  const pendingThunder = [];
  const intervals = [];

  return {
    object: group,
    boltMesh: bolt.mesh,
    get enabled() { return enabled; },
    get flash() { return flash; },
    get preFlash() { return preFlash; },
    get strikeCount() { return strikeCount; },
    get thunderCount() { return thunderCount; },
    get nextStrikeIn() { return Math.max(0, timer); },
    get recordedIntervals() { return intervals; },
    update(dt, { stormWeight = 0, calm = 0, gx = -420, rateScale = 1.0 } = {}) {
      const step = Math.min(Math.max(dt || 0, 0), 0.1);
      const effRate = Number.isFinite(rateScale) ? Math.max(0, rateScale) : 1.0;
      if (!enabled || stormWeight < 0.25 || calm > 0.85 || effRate <= 0.01) {
        flash = 0;
        preFlash = 0;
        strikeAge = -1;
        pendingThunder.length = 0;
        bolt.mesh.visible = false;
        bolt.mat.uniforms.uFlash.value = 0;
        return { flash: 0, preFlash: 0, thunderFired: false };
      }

      // Tick delayed thunder hooks (1-2 s after strike)
      let thunderFired = false;
      for (let i = pendingThunder.length - 1; i >= 0; i--) {
        pendingThunder[i].remaining -= step;
        if (pendingThunder[i].remaining <= 0) {
          const ev = pendingThunder.splice(i, 1)[0];
          thunderCount += 1;
          thunderFired = true;
          onThunder?.({ strikeCount: ev.strikeCount, delay: ev.delay });
        }
      }

      if (strikeAge >= 0) {
        strikeAge += step;
        preFlash = 0;
        flash = flashEnvelope(strikeAge) * stormWeight * (1 - calm * 0.7);
        if (strikeAge > 0.30) {
          strikeAge = -1;
          flash = 0;
        }
      } else {
        timer -= step * effRate;
        if (timer <= preFlashLead && timer > 0) {
          // Pre-flash eye glow ramps up ~0.3 s before the strike
          const p = 1 - timer / Math.max(0.01, preFlashLead);
          preFlash = p * p * stormWeight * (1 - calm * 0.7);
        } else {
          preFlash = 0;
        }

        if (timer <= 0) {
          strikeAge = 0;
          preFlash = 0;
          strikeCount += 1;
          const next = pickInterval();
          intervals.push(next);
          timer = next;
          // Queue thunder hook 1-2 s after strike
          const delay = 1.0 + rand() * 1.0;
          pendingThunder.push({ strikeCount, delay, remaining: delay });
          // Position forked bolt card in the Storm sky ahead of the giant
          bolt.mat.uniforms.uSeed.value = rand() * 10;
          bolt.mesh.position.set(
            gx + 210 + rand() * 140,
            165 + rand() * 45,
            (rand() - 0.5) * 180,
          );
          flash = flashEnvelope(0.03) * stormWeight * (1 - calm * 0.7);
        }
      }

      bolt.mat.uniforms.uFlash.value = flash;
      bolt.mesh.visible = flash > 0.02;
      return { flash, preFlash, thunderFired };
    },
    dispose() {
      pendingThunder.length = 0;
      bolt.geo.dispose();
      bolt.mat.dispose();
      group.clear();
    },
  };
}
