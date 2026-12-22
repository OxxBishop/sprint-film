import * as THREE from 'three';

// Item 9 (#7130895024): Procedural secondary motion for sauropod neck bones `neck_01..neck_N`.
// - Damped 2nd-order spring per bone (stiffness decreases slightly toward the head for natural lag).
// - Slow organic sinusoidal sway + delayed footfall follow-through synced to walk phase (gx / strideWorld).
// - Clean no-op when `neck_*` bones are absent (current giant.glb before Track 4 neck rig lands).

const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();

const NECK_RE = /^neck_(\d+)$/i;

export function findNeckBones(root) {
  if (!root) return [];
  const found = [];
  root.traverse((o) => {
    if (!o.isBone) return;
    const m = NECK_RE.exec(o.name || '');
    if (m) found.push({ index: Number(m[1]), bone: o });
  });
  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.bone);
}

export function createNeckMotion(root, opts = {}) {
  const bones = findNeckBones(root);
  if (!bones.length) {
    return {
      count: 0,
      bones: [],
      restoreRest() {},
      update() {},
      reset() {},
      getState() { return []; },
    };
  }

  const maxAngle = opts.maxAngle ?? 0.14; // rad per bone (~8 deg max -> ~40 deg across 5 bones, zero mesh collapse)
  const swayYawAmp = opts.swayYawAmp ?? 0.045;
  const swayPitchAmp = opts.swayPitchAmp ?? 0.025;
  const footfallAmp = opts.footfallAmp ?? 0.055;

  const restQuats = bones.map((b) => b.quaternion.clone());
  const springs = bones.map((_, i) => ({
    pitch: 0,
    pitchVel: 0,
    yaw: 0,
    yawVel: 0,
    // Slightly softer spring further up the neck so momentum ripples naturally base -> head
    omega: Math.max(3.2, 5.6 - i * 0.42),
    zeta: 0.82,
  }));

  function stepSpring(val, vel, target, omega, zeta, dt) {
    const acc = omega * omega * (target - val) - 2 * zeta * omega * vel;
    const nextVel = vel + acc * dt;
    const nextVal = val + nextVel * dt;
    return [nextVal, nextVel];
  }

  return {
    count: bones.length,
    bones,
    restoreRest() {
      for (let i = 0; i < bones.length; i++) {
        bones[i].quaternion.copy(restQuats[i]);
      }
    },
    reset() {
      for (let i = 0; i < springs.length; i++) {
        springs[i].pitch = 0;
        springs[i].pitchVel = 0;
        springs[i].yaw = 0;
        springs[i].yawVel = 0;
      }
    },
    getState() {
      return springs.map((s) => ({ pitch: s.pitch, yaw: s.yaw }));
    },
    update({ gx = 0, gait = 1, kneel = 0, strideWorld = 10, dt = 0.016, t = 0 } = {}) {
      const h = Math.min(Math.max(dt, 0.001), 0.05);
      const n = bones.length;
      const walkPhase = strideWorld > 1e-4 ? (gx / strideWorld) * Math.PI * 2 : 0;
      const kneelFade = Math.max(0.25, 1 - kneel * 0.75);
      const walkAmp = Math.max(0, Math.min(1, gait)) * (1 - Math.min(1, kneel));

      for (let i = 0; i < n; i++) {
        const frac = n > 1 ? (i + 1) / n : 1;
        const weight = 0.45 + 0.55 * frac;
        const lag = i * 0.48;

        // Slow organic breathing & lateral sway traveling up the neck
        const swayYaw = Math.sin(t * 1.15 - lag) * swayYawAmp * weight * kneelFade;
        const swayPitch = Math.sin(t * 1.52 - lag * 0.85) * swayPitchAmp * weight * kneelFade;

        // Two heavy footfalls per walk cycle -> delayed downward dip + elastic rebound up the neck
        const footImpulse = -Math.sin(walkPhase * 2.0 - i * 0.42) * footfallAmp * weight * walkAmp;

        const targetPitch = Math.max(-maxAngle, Math.min(maxAngle, swayPitch + footImpulse));
        const targetYaw = Math.max(-maxAngle, Math.min(maxAngle, swayYaw));

        const s = springs[i];
        [s.pitch, s.pitchVel] = stepSpring(s.pitch, s.pitchVel, targetPitch, s.omega, s.zeta, h);
        [s.yaw, s.yawVel] = stepSpring(s.yaw, s.yawVel, targetYaw, s.omega, s.zeta, h);
        s.pitch = Math.max(-maxAngle, Math.min(maxAngle, s.pitch));
        s.yaw = Math.max(-maxAngle, Math.min(maxAngle, s.yaw));

        _qYaw.setFromAxisAngle(_axisY, s.yaw);
        _qPitch.setFromAxisAngle(_axisZ, s.pitch);
        _qDelta.multiplyQuaternions(_qYaw, _qPitch);
        bones[i].quaternion.multiply(_qDelta);
      }
    },
  };
}
