import * as THREE from 'three';
import { SHORE_X } from './ocean';

const DEFAULT_STRIDE = 5.5;
const EMIT_COUNT = 18;

/**
 * Tracks tortoise half-stride footfalls from distance `gx` and drives a
 * critically damped vertical camera dip (~ -0.16 peak, ~0.35s recovery).
 */
export function createFootstepTracker(strideWorld = DEFAULT_STRIDE) {
  const half = Math.max(0.5, strideWorld * 0.5);
  const footPos = new THREE.Vector3();
  let lastGx = null;
  let lastIdx = 0;
  let side = 1;
  let dip = 0;
  let dipVel = 0;

  return {
    update({ gx, gait = 1, kneel = 0, dt = 0.016 }) {
      const idx = Math.floor(gx / half);
      let stepped = false;

      if (lastGx === null) {
        lastGx = gx;
        lastIdx = idx;
      } else {
        const dx = gx - lastGx;
        lastGx = gx;
        if (Math.abs(dx) > strideWorld * 2) {
          lastIdx = idx;
          dip = 0;
          dipVel = 0;
        } else if (kneel > 0.5 || gait < 0.15) {
          lastIdx = idx;
        } else if (idx !== lastIdx) {
          lastIdx = idx;
          stepped = true;
          side = (idx & 1) ? 1 : -1;
          footPos.set(gx + (side > 0 ? 22 : -20), 0.25, side * 25);
          // Colossal 6a: heavy, low-frequency downward impulse on each footfall (weight, not shake).
          dipVel -= 1.05 * Math.min(1, gait) * (1 - Math.min(1, kneel));
        }
      }

      // Critically damped low-frequency vertical spring (omega = 5.2 rad/s, zeta = 0.96 -> smooth ~-0.14u dip, ~0.55s settle).
      const h = Math.min(Math.max(dt, 0.001), 0.05);
      const omega = 5.2;
      const zeta = 0.96;
      const acc = -omega * omega * dip - 2 * zeta * omega * dipVel;
      dipVel += acc * h;
      dip = THREE.MathUtils.clamp(dip + dipVel * h, -0.22, 0.04);
      if (Math.abs(dip) < 1e-4 && Math.abs(dipVel) < 1e-4) { dip = 0; dipVel = 0; }
      return { stepped, side, footPos, dip };
    },
  };
}

/**
 * Single-draw-call GPU ring-buffer particle system for tortoise footfall dust
 * puffs on dry salt/land and pale expanding splash/ripple droplets near shore.
 */
export function buildFootPuffs(count = 140) {
  const posArr = new Float32Array(count * 3);
  const velArr = new Float32Array(count * 3);
  const metaArr = new Float32Array(count * 4);
  const seedArr = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    metaArr[i * 4] = -999;
    metaArr[i * 4 + 1] = 1;
    seedArr[i] = Math.random();
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(posArr, 3);
  const velAttr = new THREE.BufferAttribute(velArr, 3);
  const metaAttr = new THREE.BufferAttribute(metaArr, 4);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('aVel', velAttr);
  geo.setAttribute('aMeta', metaAttr);
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seedArr, 1));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uRes: { value: 720 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime, uRes;
      attribute vec3 aVel;
      attribute vec4 aMeta;
      attribute float aSeed;
      varying float vAlpha;
      varying float vWet;
      varying float vSeed;
      void main() {
        float age = uTime - aMeta.x;
        float life = aMeta.y;
        float t = age / max(life, 0.001);
        if (age < 0.0 || t >= 1.0) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = 0.0;
          vAlpha = 0.0;
          return;
        }
        float wet = aMeta.w;
        vec3 p = position;
        if (wet > 0.5) {
          p += aVel * age;
          p.y -= 5.5 * age * age;
        } else {
          float drag = 1.0 - pow(1.0 - t, 2.2);
          p.xz += aVel.xz * (drag * life);
          p.y += aVel.y * age - 0.8 * age * age;
        }
        p.y = max(0.06, p.y);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float grow = wet > 0.5 ? (1.0 - t * 0.35) : (0.75 + t * 1.45);
        gl_PointSize = clamp(aMeta.z * grow * projectionMatrix[1][1] * uRes * 0.5 / max(1.0, -mv.z), 1.5, 48.0);
        float fade = smoothstep(0.0, 0.14, t) * (1.0 - smoothstep(0.35, 1.0, t));
        vAlpha = fade * (wet > 0.5 ? 0.7 : 0.45);
        vWet = wet;
        vSeed = aSeed;
      }`,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      varying float vWet;
      varying float vSeed;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5 || vAlpha <= 0.001) discard;
        float edge = vWet > 0.5 ? smoothstep(0.5, 0.16, d) : smoothstep(0.5, 0.04, d);
        vec3 dryCol = mix(vec3(0.52, 0.42, 0.28), vec3(0.34, 0.31, 0.27), vSeed);
        vec3 wetCol = mix(vec3(0.55, 0.84, 0.92), vec3(0.88, 0.96, 1.0), vSeed);
        vec3 col = mix(dryCol, wetCol, step(0.5, vWet));
        gl_FragColor = vec4(col, vAlpha * edge);
      }`,
  });

  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.userData.noTouch = true;
  pts.raycast = () => {};

  let cursor = 0;

  pts.emit = (pos, opts = {}) => {
    const px = Array.isArray(pos) ? pos[0] : pos.x;
    const py = Array.isArray(pos) ? pos[1] : pos.y;
    const pz = Array.isArray(pos) ? pos[2] : pos.z;
    const wet = opts.wet !== undefined ? Boolean(opts.wet) : px > SHORE_X - 10;
    const now = mat.uniforms.uTime.value;

    for (let i = 0; i < EMIT_COUNT; i++) {
      const idx = cursor;
      cursor = (cursor + 1) % count;
      const angle = (i / EMIT_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const r0 = 0.6 + Math.random() * 1.4;

      posArr[idx * 3] = px + cos * r0;
      posArr[idx * 3 + 1] = Math.max(0.1, py + Math.random() * 0.25);
      posArr[idx * 3 + 2] = pz + sin * r0;

      if (wet) {
        const ring = i % 3 === 0;
        const spd = ring ? 6.5 + Math.random() * 4.0 : 3.5 + Math.random() * 5.0;
        velArr[idx * 3] = cos * spd;
        velArr[idx * 3 + 1] = ring ? 0.5 + Math.random() * 0.8 : 3.8 + Math.random() * 3.4;
        velArr[idx * 3 + 2] = sin * spd;
        metaArr[idx * 4] = now;
        metaArr[idx * 4 + 1] = 0.65 + Math.random() * 0.3;
        metaArr[idx * 4 + 2] = ring ? 1.5 + Math.random() * 0.7 : 0.9 + Math.random() * 0.8;
        metaArr[idx * 4 + 3] = 1;
      } else {
        const spd = 3.5 + Math.random() * 5.0;
        velArr[idx * 3] = cos * spd;
        velArr[idx * 3 + 1] = 1.4 + Math.random() * 1.9;
        velArr[idx * 3 + 2] = sin * spd;
        metaArr[idx * 4] = now;
        metaArr[idx * 4 + 1] = 0.85 + Math.random() * 0.4;
        metaArr[idx * 4 + 2] = 2.6 + Math.random() * 2.0;
        metaArr[idx * 4 + 3] = 0;
      }
    }

    posAttr.needsUpdate = true;
    velAttr.needsUpdate = true;
    metaAttr.needsUpdate = true;
  };

  pts.tick = (dt, resY = 720) => {
    mat.uniforms.uTime.value += Math.max(0, dt);
    mat.uniforms.uRes.value = resY;
  };

  pts.dispose = () => {
    geo.dispose();
    mat.dispose();
  };

  return pts;
}

// Task 24(1): Head look-at constants — forward ±35 deg cone, 4s minimum hold,
// heavy 1.5s damping, frozen during art-style eruptions, yaw clamped to ±0.20 rad.
export const HEAD_LOOK = Object.freeze({
  coneRad: (35 * Math.PI) / 180,
  minDx: 12,
  maxDist: 160,
  holdSec: 4.0,
  tauSec: 1.5,
  maxYaw: 0.20,
  maxPitch: 0.08,
});

function isInAheadCone(anchor, headX, coneRad = HEAD_LOOK.coneRad, minDx = HEAD_LOOK.minDx) {
  if (!anchor) return false;
  const dx = anchor[0] - headX;
  if (dx < minDx || dx > HEAD_LOOK.maxDist) return false;
  const dz = anchor[2];
  const dist2 = dx * dx + dz * dz;
  if (dist2 > HEAD_LOOK.maxDist * HEAD_LOOK.maxDist) return false;
  return Math.abs(Math.atan2(dz, dx)) <= coneRad;
}

/**
 * Returns the nearest prop anchor strictly AHEAD of the tortoise within a ±35 deg
 * forward cone (12..160 units ahead), or `null` if none.
 */
export function nearestPropPos(gx, propsObject, outVec = null) {
  const anchors = propsObject?.userData?.anchors || propsObject?.object?.userData?.anchors;
  if (!anchors || !anchors.length) return null;

  const headX = gx + 14;
  let best = null;
  let bestD2 = HEAD_LOOK.maxDist * HEAD_LOOK.maxDist;

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    if (!isInAheadCone(a, headX)) continue;
    const dx = a[0] - headX;
    const dy = a[1] - 10;
    const dz = a[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = a;
    }
  }

  if (!best) return null;
  const out = outVec || new THREE.Vector3();
  return out.set(best[0], best[1], best[2]);
}

/**
 * Stateful tortoise head look-at controller:
 * - Only picks targets strictly AHEAD within ±35 degrees.
 * - Holds each chosen target for at least 4.0 seconds before switching.
 * - Freezes target selection and yaw/pitch updates during art-style eruption waves.
 * - Heavy exponential damping (tau = 1.5 s) and strict yaw clamp (±0.20 rad).
 */
export function createHeadLookController() {
  let locked = null; // [x, y, z]
  let holdAge = 0;
  let yaw = 0;
  let pitch = 0;
  let lastGx = null;

  function reset() {
    locked = null;
    holdAge = 0;
    yaw = 0;
    pitch = 0;
    lastGx = null;
  }

  function update({ gx = 0, headPos = null, propsObject = null, anchors = null, dt = 0.016, frozen = false, kneel = 0 } = {}) {
    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    const list = anchors || propsObject?.userData?.anchors || propsObject?.object?.userData?.anchors || null;
    const hx = headPos ? headPos.x : gx + 14;
    const hy = headPos ? headPos.y : 22;
    const hz = headPos ? headPos.z : 0;

    // Reset lock cleanly on large scrub jumps so seeking stays deterministic.
    if (lastGx !== null && Math.abs(gx - lastGx) > 35) {
      locked = null;
      holdAge = 0;
    }
    lastGx = gx;

    // During art-style eruption waves, freeze look-at completely so world prop gating never twitches the head.
    if (frozen) {
      return { yaw, pitch, target: locked, frozen: true };
    }

    if (kneel >= 0.5) {
      locked = null;
      holdAge = 0;
    } else {
      holdAge += step;
      // Drop current target only if it passes behind/outside a slightly wider release cone (±42 deg).
      const releaseCone = (42 * Math.PI) / 180;
      const stillValid = locked && isInAheadCone(locked, hx, releaseCone, 6);
      if (!stillValid) {
        locked = null;
      }

      // Only acquire a new target if unlocked or minimum 4.0 s hold has elapsed.
      if ((!locked || holdAge >= HEAD_LOOK.holdSec) && list && list.length) {
        let best = null;
        let bestD2 = HEAD_LOOK.maxDist * HEAD_LOOK.maxDist;
        for (let i = 0; i < list.length; i++) {
          const a = list[i];
          if (!isInAheadCone(a, hx)) continue;
          const dx = a[0] - hx;
          const dz = a[2] - hz;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            best = a;
          }
        }
        if (best && (!locked || best !== locked)) {
          locked = best;
          holdAge = 0;
        }
      }
    }

    let targetYaw = 0;
    let targetPitch = 0;
    if (locked && kneel < 0.5) {
      const dx = locked[0] - hx;
      const dy = locked[1] - hy;
      const dz = locked[2] - hz;
      const horiz = Math.hypot(dx, dz);
      if (dx > 0 && horiz > 1e-3) {
        const kneelFade = 1 - Math.min(1, Math.max(0, kneel * 2));
        targetYaw = Math.max(-HEAD_LOOK.maxYaw, Math.min(HEAD_LOOK.maxYaw, Math.atan2(-dz, dx))) * kneelFade;
        targetPitch = Math.max(-HEAD_LOOK.maxPitch, Math.min(HEAD_LOOK.maxPitch, Math.atan2(dy, horiz))) * kneelFade;
      }
    }

    // Heavy damping (tau = 1.5 s) + hard final clamp to ±0.20 rad.
    const damp = 1 - Math.exp(-step / HEAD_LOOK.tauSec);
    yaw = Math.max(-HEAD_LOOK.maxYaw, Math.min(HEAD_LOOK.maxYaw, yaw + (targetYaw - yaw) * damp));
    pitch = Math.max(-HEAD_LOOK.maxPitch, Math.min(HEAD_LOOK.maxPitch, pitch + (targetPitch - pitch) * damp));
    return { yaw, pitch, target: locked, frozen: false };
  }

  return { update, reset, getYaw: () => yaw, getPitch: () => pitch };
}
