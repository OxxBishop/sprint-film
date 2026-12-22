import * as THREE from 'three';
import { createCreatureSpecies, evaluateCreatureBudget, loadVatAsset } from './creatures';

/**
 * Item 13 Part 3 (#7135949863): Data-driven creature behaviour presets.
 * Presets:
 * - 'flock'       : boids-lite CPU update (capped at 200 agents) with separation, alignment, cohesion & soft bounds
 * - 'orbit'       : smooth 3D orbit around an anchor point (beacon, spire, lantern) with banking & altitude wave
 * - 'perch-flush' : perches on shell/rail points, flushes into scatter flight on footfall events from createFootstepTracker
 * - 'graze-flee'  : ground walkers that graze along terrain and flee away from the tortoise's feet
 * - 'skim'        : glides smoothly over a water plane with wing-dip & low wave oscillation
 */

export const MAX_FLOCK_AGENTS = 200;

export const BEHAVIOUR_PRESETS = Object.freeze([
  'flock',
  'orbit',
  'perch-flush',
  'graze-flee',
  'skim',
]);

function makeRng(seed = 1337) {
  let s = (seed | 0) || 1337;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

const _dummy = new THREE.Object3D();
const _dir = new THREE.Vector3();
const _colPos = new THREE.Vector3();
const _colRep = new THREE.Vector3();

function writeMatrix(mesh, i, x, y, z, vx, vy, vz, scale, bank = 0, yawOffset = 0) {
  _dummy.position.set(x, y, z);
  const horiz = Math.hypot(vx, vz);
  const yaw = (horiz > 1e-4 ? Math.atan2(-vz, vx) : 0) + yawOffset;
  const pitch = horiz > 1e-4 ? Math.atan2(vy, horiz) * 0.65 : 0;
  _dummy.rotation.set(bank, yaw, pitch, 'YXZ');
  _dummy.scale.setScalar(scale);
  _dummy.updateMatrix();
  mesh.setMatrixAt(i, _dummy.matrix);
}

/** 1) Boids-lite flock (capped at 200 agents, soft bounds relative to tortoise gx or fixed anchor). */
function createFlockBehaviour(count, cfg) {
  const n = Math.min(MAX_FLOCK_AGENTS, Math.max(1, count));
  const rnd = makeRng(cfg.seed ?? 101);
  const p = cfg.params || {};
  const followGiant = p.followGiant !== false;
  const yMin = p.yMin ?? 10.0;
  const yMax = p.yMax ?? 24.0;
  const zMin = p.zMin ?? -72.0;
  const zMax = p.zMax ?? 72.0;
  const xSpan = p.xSpan ?? 140.0;
  const speed = p.speed ?? 14.0;
  const sepDist = p.separationDist ?? 5.5;
  const neighDist = p.neighborDist ?? 18.0;
  const baseScale = cfg.scale ?? 1.0;
  const yawOffset = Number(cfg.yawOffset ?? 0);

  const pos = new Float32Array(n * 3);
  const vel = new Float32Array(n * 3);
  const scales = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    pos[i * 3] = (rnd() - 0.5) * xSpan;
    pos[i * 3 + 1] = yMin + rnd() * (yMax - yMin);
    const side = (i % 2 === 0 ? -1 : 1);
    const zAbs = Math.max(18, Math.abs(zMin) * (0.3 + 0.7 * rnd()));
    pos[i * 3 + 2] = side * Math.min(zMax, zAbs);
    const ang = rnd() * Math.PI * 2;
    vel[i * 3] = Math.cos(ang) * speed * 0.8 - speed * 0.35;
    vel[i * 3 + 1] = (rnd() - 0.5) * 1.2;
    vel[i * 3 + 2] = Math.sin(ang) * speed * 0.6;
    scales[i] = baseScale * (0.85 + rnd() * 0.35);
  }

  return {
    agentCount: n,
    getAgentPos: (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]],
    reactAt(point, radius = 55) {
      if (!point) return 0;
      const rSq = radius * radius;
      let hitCount = 0;
      for (let i = 0; i < n; i++) {
        const ix = i * 3;
        const dx = pos[ix] - point.x, dy = pos[ix + 1] - point.y, dz = pos[ix + 2] - point.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < rSq) {
          const inv = 1 / Math.max(Math.sqrt(d2), 0.1);
          vel[ix] += dx * inv * speed * 0.9;
          vel[ix + 1] += Math.abs(dy * inv) * 4.0 + 3.0;
          vel[ix + 2] += dz * inv * speed * 0.9;
          hitCount++;
        }
      }
      return hitCount;
    },
    update(mesh, { dt = 0.016, gx = 0, collider = null }) {
      const step = Math.min(Math.max(dt, 0.001), 0.05);
      const centerX = followGiant ? gx + (p.xOffset ?? 15.0) : (p.anchor?.[0] ?? 0);
      const sepSq = sepDist * sepDist;
      const neighSq = neighDist * neighDist;

      for (let i = 0; i < n; i++) {
        const ix = i * 3;
        const px = pos[ix], py = pos[ix + 1], pz = pos[ix + 2];
        let sx = 0, sy = 0, sz = 0;
        let ax = 0, ay = 0, az = 0;
        let cx = 0, cy = 0, cz = 0;
        let nc = 0;

        // Strided neighbor sample for O(n * min(n, 24)) HD-520-safe CPU cost
        const stride = Math.max(1, Math.floor(n / 24));
        for (let j = i % stride; j < n; j += stride) {
          if (j === i) continue;
          const jx = j * 3;
          const dx = px - pos[jx], dy = py - pos[jx + 1], dz = pz - pos[jx + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 > 1e-5 && d2 < neighSq) {
            if (d2 < sepSq) {
              const inv = 1 / Math.sqrt(d2);
              sx += dx * inv; sy += dy * inv; sz += dz * inv;
            }
            ax += vel[jx]; ay += vel[jx + 1]; az += vel[jx + 2];
            cx += pos[jx]; cy += pos[jx + 1]; cz += pos[jx + 2];
            nc++;
          }
        }

        let vx = vel[ix], vy = vel[ix + 1], vz = vel[ix + 2];
        if (nc > 0) {
          vx += (sx * 4.5 + (ax / nc - vx) * 0.45 + (cx / nc - px) * 0.18) * step;
          vy += (sy * 2.5 + (ay / nc - vy) * 0.35 + (cy / nc - py) * 0.15) * step;
          vz += (sz * 4.5 + (az / nc - vz) * 0.45 + (cz / nc - pz) * 0.18) * step;
        }
        if (collider?.enabled) {
          _colPos.set(px, py, pz);
          collider.computeRepulsion(_colPos, 4.5, _colRep);
          if (_colRep.lengthSq() > 1e-5) {
            vx += _colRep.x * 18.0 * step;
            vy += _colRep.y * 12.0 * step;
            vz += _colRep.z * 18.0 * step;
          }
        }

        // Soft containment bounds around centerX, [yMin..yMax], [zMin..zMax]
        const relX = px - centerX;
        if (relX < -xSpan * 0.5) vx += 18 * step;
        else if (relX > xSpan * 0.5) vx -= 18 * step;
        if (py < yMin) vy += 14 * step;
        else if (py > yMax) vy -= 14 * step;
        if (pz < zMin) vz += 14 * step;
        else if (pz > zMax) vz -= 14 * step;

        const spd = Math.hypot(vx, vy, vz) || 1;
        const clampedSpd = Math.min(speed * 1.35, Math.max(speed * 0.65, spd));
        vx = (vx / spd) * clampedSpd;
        vy = Math.max(-4.0, Math.min(4.0, (vy / spd) * clampedSpd));
        vz = (vz / spd) * clampedSpd;

        vel[ix] = vx; vel[ix + 1] = vy; vel[ix + 2] = vz;
        pos[ix] = px + vx * step;
        pos[ix + 1] = Math.min(yMax + 2.5, Math.max(yMin - 1.5, py + vy * step));
        pos[ix + 2] = pz + vz * step;

        const bank = Math.max(-0.45, Math.min(0.45, -vz * 0.025));
        writeMatrix(mesh, i, pos[ix], pos[ix + 1], pos[ix + 2], vx, vy, vz, scales[i], bank, yawOffset);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

/** 2) Orbit around a point (beacon, spire, lantern). */
function createOrbitBehaviour(count, cfg) {
  const rnd = makeRng(cfg.seed ?? 202);
  const p = cfg.params || {};
  const center = p.center || [0, 26, 0];
  const radiusRange = p.radiusRange || [10, 24];
  const ySpread = p.ySpread ?? 6.0;
  const speedRange = p.angularSpeedRange || [0.35, 0.75];
  const baseScale = cfg.scale ?? 1.0;
  const yawOffset = Number(cfg.yawOffset ?? 0);

  const radii = new Float32Array(count);
  const phases = new Float32Array(count);
  const speeds = new Float32Array(count);
  const yOffs = new Float32Array(count);
  const scales = new Float32Array(count);
  const lastPos = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    radii[i] = radiusRange[0] + rnd() * (radiusRange[1] - radiusRange[0]);
    phases[i] = rnd() * Math.PI * 2;
    speeds[i] = (speedRange[0] + rnd() * (speedRange[1] - speedRange[0])) * (i % 2 === 0 ? 1 : -1);
    yOffs[i] = (rnd() - 0.5) * ySpread;
    scales[i] = baseScale * (0.85 + rnd() * 0.35);
  }

  return {
    agentCount: count,
    getAgentPos: (i) => [lastPos[i * 3], lastPos[i * 3 + 1], lastPos[i * 3 + 2]],
    update(mesh, { t = 0 }) {
      for (let i = 0; i < count; i++) {
        const ang = phases[i] + t * speeds[i];
        const r = radii[i];
        const x = center[0] + Math.cos(ang) * r;
        const z = center[2] + Math.sin(ang) * r;
        const y = center[1] + yOffs[i] + Math.sin(ang * 2.0 + phases[i]) * 1.6;
        const vx = -Math.sin(ang) * r * speeds[i];
        const vz = Math.cos(ang) * r * speeds[i];
        const vy = Math.cos(ang * 2.0 + phases[i]) * 1.6 * speeds[i];
        lastPos[i * 3] = x; lastPos[i * 3 + 1] = y; lastPos[i * 3 + 2] = z;
        writeMatrix(mesh, i, x, y, z, vx, vy, vz, scales[i], speeds[i] > 0 ? 0.25 : -0.25, yawOffset);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

/** 3) Perch-flush: sits on shell/rail points, flushes into scatter flight on footfall events from createFootstepTracker. */
function createPerchFlushBehaviour(count, cfg) {
  const rnd = makeRng(cfg.seed ?? 303);
  const p = cfg.params || {};
  const perches = p.perches || [
    [12, 35, -18], [4, 38, -14], [-8, 41, -10], [18, 34, 16], [-14, 39, 14],
  ];
  const flushDuration = p.flushDuration ?? 3.6;
  const followGiant = p.followGiant !== false;
  const baseScale = cfg.scale ?? 1.0;
  const yawOffset = Number(cfg.yawOffset ?? 0);

  const homeIdx = new Uint16Array(count);
  const jitter = new Float32Array(count * 3);
  const scatter = new Float32Array(count * 3);
  const flushTimer = new Float32Array(count);
  const scales = new Float32Array(count);
  const curPos = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    homeIdx[i] = i % perches.length;
    jitter[i * 3] = (rnd() - 0.5) * 4.0;
    jitter[i * 3 + 1] = rnd() * 0.8;
    jitter[i * 3 + 2] = (rnd() - 0.5) * 4.0;
    const ang = rnd() * Math.PI * 2;
    scatter[i * 3] = Math.cos(ang) * (12 + rnd() * 14);
    scatter[i * 3 + 1] = 8 + rnd() * 12;
    scatter[i * 3 + 2] = Math.sin(ang) * (12 + rnd() * 14);
    scales[i] = baseScale * (0.85 + rnd() * 0.3);
  }

  return {
    agentCount: count,
    isFlushed: (i) => flushTimer[i] > 0.01,
    getAgentPos: (i) => [curPos[i * 3], curPos[i * 3 + 1], curPos[i * 3 + 2]],
    reactAt() {
      for (let i = 0; i < count; i++) {
        flushTimer[i] = flushDuration * (0.85 + (i % 4) * 0.1);
      }
      return count;
    },
    update(mesh, { dt = 0.016, gx = 0, footStepped = false }) {
      const step = Math.min(Math.max(dt, 0.001), 0.1);
      if (footStepped) {
        for (let i = 0; i < count; i++) {
          if (flushTimer[i] <= 0.05) {
            flushTimer[i] = flushDuration * (0.75 + (i % 5) * 0.1);
          }
        }
      }
      const xOff = followGiant ? gx : 0;
      const clipAttr = mesh.geometry?.attributes?.aClipBlend;
      for (let i = 0; i < count; i++) {
        const home = perches[homeIdx[i]];
        const hx = xOff + home[0] + jitter[i * 3];
        const hy = home[1] + jitter[i * 3 + 1];
        const hz = home[2] + jitter[i * 3 + 2];

        let x = hx, y = hy, z = hz, vx = 1, vy = 0, vz = 0;
        const flushed = flushTimer[i] > 0;
        if (flushed) {
          flushTimer[i] = Math.max(0, flushTimer[i] - step);
          const u = 1 - flushTimer[i] / flushDuration; // 0 -> 1
          const arc = Math.sin(Math.min(1, u) * Math.PI);
          x = hx + scatter[i * 3] * arc;
          y = hy + scatter[i * 3 + 1] * arc;
          z = hz + scatter[i * 3 + 2] * arc;
          const dArc = Math.cos(Math.min(1, u) * Math.PI);
          vx = scatter[i * 3] * dArc + 0.5;
          vy = scatter[i * 3 + 1] * dArc;
          vz = scatter[i * 3 + 2] * dArc;
        }
        if (clipAttr) {
          const cur = clipAttr.getX(i);
          const tgt = flushed ? 1.0 : 0.0;
          clipAttr.setX(i, cur + (tgt - cur) * Math.min(1, step * 8.0));
        }
        curPos[i * 3] = x; curPos[i * 3 + 1] = y; curPos[i * 3 + 2] = z;
        writeMatrix(mesh, i, x, y, z, vx, vy, vz, scales[i], 0, yawOffset);
      }
      if (clipAttr) clipAttr.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

/** 4) Graze-flee: ground walkers that graze and flee away from the tortoise's feet (or roam on the tortoise shell when followGiant is true). */
function createGrazeFleeBehaviour(count, cfg) {
  const rnd = makeRng(cfg.seed ?? 404);
  const p = cfg.params || {};
  const followGiant = p.followGiant === true;
  const xRange = p.xRange || (followGiant ? [-16, 14] : [-320, 0]);
  const zRange = p.zRange || (followGiant ? [-14, 14] : [-58, 58]);
  const fleeRadius = p.fleeRadius ?? 42.0;
  const fleeSpeed = p.fleeSpeed ?? 16.0;
  const grazeSpeed = p.grazeSpeed ?? 1.8;
  const groundY = p.groundY ?? 0.0;
  const runBurstDuration = p.runBurstDuration ?? 2.4;
  const baseScale = cfg.scale ?? 1.0;
  const yawOffset = Number(cfg.yawOffset ?? 0);

  const pos = new Float32Array(count * 3);
  const dir = new Float32Array(count * 2);
  const scales = new Float32Array(count);
  const runTimer = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    pos[i * 3] = xRange[0] + rnd() * (xRange[1] - xRange[0]);
    pos[i * 3 + 1] = groundY;
    if (followGiant) {
      pos[i * 3 + 2] = zRange[0] + rnd() * (zRange[1] - zRange[0]);
    } else {
      const side = i % 2 === 0 ? -1 : 1;
      pos[i * 3 + 2] = side * (16 + rnd() * Math.max(4, Math.abs(zRange[1]) - 16));
    }
    const a = rnd() * Math.PI * 2;
    dir[i * 2] = Math.cos(a);
    dir[i * 2 + 1] = Math.sin(a);
    scales[i] = baseScale * (0.85 + rnd() * 0.35);
  }

  let lastGx = 0;
  let clickThreat = null;

  return {
    agentCount: count,
    getAgentPos: (i) => [(followGiant ? lastGx : 0) + pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]],
    reactAt(point) {
      if (followGiant) {
        for (let i = 0; i < count; i++) runTimer[i] = runBurstDuration * 1.25;
        return count;
      }
      if (!point) return 0;
      clickThreat = { x: point.x, z: point.z, timer: 2.8 };
      return count;
    },
    update(mesh, { dt = 0.016, gx = 0, footPos = null, footStepped = false, collider = null }) {
      lastGx = gx;
      const step = Math.min(Math.max(dt, 0.001), 0.1);
      if (clickThreat) {
        clickThreat.timer -= step;
        if (clickThreat.timer <= 0) clickThreat = null;
      }
      const threatX = clickThreat ? clickThreat.x : (footPos ? footPos.x : gx);
      const threatZ = clickThreat ? clickThreat.z : (footPos ? footPos.z : 0);
      const activeFleeRadius = clickThreat ? Math.max(fleeRadius, 64.0) : fleeRadius;
      const fleeSq = activeFleeRadius * activeFleeRadius;

      if (followGiant && footStepped) {
        for (let i = 0; i < count; i++) {
          if (runTimer[i] <= 0.05) runTimer[i] = runBurstDuration * (0.8 + (i % 3) * 0.15);
        }
      }

      const clipAttr = mesh.geometry?.attributes?.aClipBlend;
      const xOff = followGiant ? gx : 0;
      for (let i = 0; i < count; i++) {
        const ix = i * 3;
        let vx, vz;
        let fleeing = false;
        if (followGiant) {
          if (runTimer[i] > 0) {
            runTimer[i] = Math.max(0, runTimer[i] - step);
            fleeing = true;
          }
          const spd = fleeing ? fleeSpeed : grazeSpeed;
          vx = dir[i * 2] * spd;
          vz = dir[i * 2 + 1] * spd;
        } else {
          const dx = pos[ix] - threatX;
          const dz = pos[ix + 2] - threatZ;
          const d2 = dx * dx + dz * dz;
          fleeing = d2 < fleeSq && d2 > 1e-4;
          if (fleeing) {
            const inv = 1 / Math.sqrt(d2);
            dir[i * 2] = dx * inv;
            dir[i * 2 + 1] = dz * inv;
            vx = dir[i * 2] * fleeSpeed;
            vz = dir[i * 2 + 1] * fleeSpeed;
          } else {
            vx = dir[i * 2] * grazeSpeed;
            vz = dir[i * 2 + 1] * grazeSpeed;
          }
          if (collider?.enabled) {
            _colPos.set(pos[ix], pos[ix + 1] + 1.2, pos[ix + 2]);
            collider.computeRepulsion(_colPos, 3.2, _colRep);
            const repLen = Math.hypot(_colRep.x, _colRep.z);
            if (repLen > 1e-4) {
              dir[i * 2] = (dir[i * 2] + (_colRep.x / repLen) * 1.5);
              dir[i * 2 + 1] = (dir[i * 2 + 1] + (_colRep.z / repLen) * 1.5);
              const nLen = Math.hypot(dir[i * 2], dir[i * 2 + 1]) || 1;
              dir[i * 2] /= nLen;
              dir[i * 2 + 1] /= nLen;
              vx = dir[i * 2] * (fleeing ? fleeSpeed : grazeSpeed * 1.6);
              vz = dir[i * 2 + 1] * (fleeing ? fleeSpeed : grazeSpeed * 1.6);
            }
          }
        }
        if (clipAttr) {
          const cur = clipAttr.getX(i);
          const tgt = fleeing ? 1.0 : 0.0;
          clipAttr.setX(i, cur + (tgt - cur) * Math.min(1, step * 5.0));
        }
        pos[ix] += vx * step;
        pos[ix + 2] += vz * step;
        // Soft return inside grazing pasture (or shell bounds when followGiant)
        if (pos[ix] < xRange[0]) { pos[ix] = xRange[0]; dir[i * 2] = Math.abs(dir[i * 2]); }
        else if (pos[ix] > xRange[1]) { pos[ix] = xRange[1]; dir[i * 2] = -Math.abs(dir[i * 2]); }
        if (pos[ix + 2] < zRange[0]) { pos[ix + 2] = zRange[0]; dir[i * 2 + 1] = Math.abs(dir[i * 2 + 1]); }
        else if (pos[ix + 2] > zRange[1]) { pos[ix + 2] = zRange[1]; dir[i * 2 + 1] = -Math.abs(dir[i * 2 + 1]); }

        const yVal = (!followGiant && collider?.enabled)
          ? collider.raycastGround(pos[ix], pos[ix + 2], { fromY: groundY + 18, maxDist: 32, fallbackY: groundY })
          : groundY;
        pos[ix + 1] = yVal;
        writeMatrix(mesh, i, xOff + pos[ix], yVal, pos[ix + 2], vx, 0, vz, scales[i], 0, yawOffset);
      }
      if (clipAttr) clipAttr.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

/** 5) Skim: glides over a water plane with gentle altitude wave and wing-dip. */
function createSkimBehaviour(count, cfg) {
  const rnd = makeRng(cfg.seed ?? 505);
  const p = cfg.params || {};
  const xRange = p.xRange || [105, 360];
  const zRange = p.zRange || [-90, 90];
  const waterY = p.waterY ?? 0.0;
  const altitude = p.altitude ?? 2.2;
  const speed = p.speed ?? 15.0;
  const baseScale = cfg.scale ?? 1.0;
  const yawOffset = Number(cfg.yawOffset ?? 0);

  const phases = new Float32Array(count);
  const lanesZ = new Float32Array(count);
  const speeds = new Float32Array(count);
  const scales = new Float32Array(count);
  const lastPos = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    phases[i] = rnd();
    lanesZ[i] = zRange[0] + rnd() * (zRange[1] - zRange[0]);
    speeds[i] = speed * (0.8 + rnd() * 0.4);
    scales[i] = baseScale * (0.85 + rnd() * 0.3);
  }

  return {
    agentCount: count,
    getAgentPos: (i) => [lastPos[i * 3], lastPos[i * 3 + 1], lastPos[i * 3 + 2]],
    update(mesh, { t = 0 }) {
      const span = Math.max(10, xRange[1] - xRange[0]);
      for (let i = 0; i < count; i++) {
        const u = ((phases[i] * span + t * speeds[i]) % span + span) % span;
        const x = xRange[0] + u;
        const z = lanesZ[i] + Math.sin(t * 0.7 + phases[i] * 12.0) * 6.5;
        const y = waterY + altitude + Math.sin(t * 2.4 + phases[i] * 9.0) * 0.85;
        const vz = Math.cos(t * 0.7 + phases[i] * 12.0) * 6.5 * 0.7;
        const vy = Math.cos(t * 2.4 + phases[i] * 9.0) * 0.85 * 2.4;
        lastPos[i * 3] = x; lastPos[i * 3 + 1] = y; lastPos[i * 3 + 2] = z;
        writeMatrix(mesh, i, x, y, z, speeds[i], vy, vz, scales[i], -vz * 0.04, yawOffset);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

export function createBehaviourController(behaviourName, count, cfg) {
  switch (behaviourName) {
    case 'flock':
      return createFlockBehaviour(count, cfg);
    case 'orbit':
      return createOrbitBehaviour(count, cfg);
    case 'perch-flush':
      return createPerchFlushBehaviour(count, cfg);
    case 'graze-flee':
      return createGrazeFleeBehaviour(count, cfg);
    case 'skim':
      return createSkimBehaviour(count, cfg);
    default:
      throw new Error(`Unknown creature behaviour "${behaviourName}". Expected one of: ${BEHAVIOUR_PRESETS.join(', ')}`);
  }
}

/**
 * High-level data-driven creature system: builds all species from JSON configs, enforces
 * per-world budget guard (<= 25k extra tris, <= 8 draws), lazily swaps in baked VAT GLBs
 * when configured `model` assets exist, and updates all behaviours each frame.
 */
export function createCreatureSystem(speciesConfigs = [], { autoloadModels = false, warn = console.warn } = {}) {
  const root = new THREE.Group();
  root.name = 'creature-system';
  const entries = [];
  let disposed = false;

  for (const cfg of speciesConfigs) {
    const requestedCount = cfg.behaviour === 'flock'
      ? Math.min(MAX_FLOCK_AGENTS, Math.max(1, cfg.count ?? 24))
      : Math.max(1, cfg.count ?? 12);

    const species = createCreatureSpecies({
      id: cfg.id || cfg.name || `species_${entries.length}`,
      name: cfg.name,
      count: requestedCount,
      scale: cfg.scale ?? 1.0,
      world: Number.isInteger(cfg.world) ? cfg.world : -1,
      layer: cfg.layer || 'mid',
      color: cfg.color || '#6b8c7a',
      alienTint: cfg.alienTint || null,
      proceduralKind: cfg.proceduralKind || (cfg.behaviour === 'graze-flee' ? 'walker' : 'glider'),
      seed: cfg.seed ?? (101 + entries.length * 37),
    });

    const controller = createBehaviourController(cfg.behaviour || 'flock', species.count, cfg);
    // Prime frame-0 transforms so bounding boxes and tests see valid positions immediately
    controller.update(species.mesh, { dt: 0.016, t: 0, gx: cfg.params?.initialGx ?? 0 });

    root.add(species.mesh);
    const entry = { cfg, species, controller };
    entries.push(entry);

    if (autoloadModels && cfg.model) {
      Promise.all([
        loadVatAsset(cfg.model),
        cfg.fleeModel ? loadVatAsset(cfg.fleeModel).catch(() => null) : Promise.resolve(null),
      ])
        .then(([asset, fleeAsset]) => {
          if (disposed) {
            asset.vat?.dispose?.();
            fleeAsset?.vat?.dispose?.();
            return;
          }
          species.swapVatAsset({
            geometry: asset.geometry,
            map: asset.map,
            vat: asset.vat,
            vatB: fleeAsset?.vat || null,
          });
          evaluateCreatureBudget(entries.map((e) => e.species), { warn });
        })
        .catch(() => {
          // Placeholder species stays active cleanly until the real VAT model lands
        });
    }
  }

  const budget = evaluateCreatureBudget(entries.map((e) => e.species), { warn });

  return {
    object: root,
    entries,
    getBudgetReport() {
      return evaluateCreatureBudget(entries.map((e) => e.species), { warn: null });
    },
    initialBudget: budget,
    update(frameState) {
      for (let i = 0; i < entries.length; i++) {
        entries[i].controller.update(entries[i].species.mesh, frameState);
      }
    },
    reactAt(worldPoint, { speciesId = null, radius = 55 } = {}) {
      let reacted = 0;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (speciesId && e.species.id !== speciesId) continue;
        if (e.controller.reactAt) reacted += e.controller.reactAt(worldPoint, radius);
      }
      return reacted;
    },
    dispose() {
      disposed = true;
      for (const e of entries) e.species.dispose();
    },
  };
}
