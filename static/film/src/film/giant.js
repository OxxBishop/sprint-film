import * as THREE from 'three';
import { makeGLTFLoader } from './gltf';
import { NOISE, STYLE, STYLE_GLSL, stylize } from './style';
import { buildGiant } from './world';
import { waterfallMaterial } from './waterfall';
import { glowPoints } from './glow';
import { HEAD_LOOK } from './interact';
import { createNeckMotion } from './neck';
import LIGHTS from './lights.json';
import { DRINK } from './drink';

// The giant behind one interface, so the placeholder and the rigged model are interchangeable:
//   giant.object                      the THREE.Object3D to add to the scene
//   giant.update({ gx, gait, kneel }) pose it for film time; must be a pure function of its inputs
//   giant.setOutlines(on)
export const GIANT = {
  url: 'models/giant.glb',
  length: 105, // behemoth scale (2.5x): ~105 long, ~69 wide, ~73 tall so the balcony and town are tiny on its back
  // Stride per `walk` cycle in model units, measured by the rigger (RIGGING.md "Results", 72-frame loop).
  stride: 0.1389,
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const _headPos = new THREE.Vector3();
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qWorldDelta = new THREE.Quaternion();
const _qParent = new THREE.Quaternion();
const _qParentInv = new THREE.Quaternion();

export function placeholderGiant() {
  const g = buildGiant();
  g.scale.setScalar(3);
  return {
    object: g,
    kind: 'placeholder',
    stride: (Math.PI * 2) / 1.9,
    update({ gx, gait, kneel, lookTarget = null, lookAngles = null, lookFrozen = false, dt = 0.016 }) {
      g.position.set(gx, Math.sin(gx * 3.8) * 0.06 * gait - 0.7 * kneel, 0);
      g.userData.body.rotation.z = -0.12 * kneel;
      g.userData.legs.forEach((l) => {
        l.rotation.z = Math.sin(gx * 1.9 + l.userData.phase) * 0.32 * gait + (l.userData.front ? 0.5 : -0.2) * kneel;
      });
      g.userData.head.rotation.z = -0.25 * kneel;
      if (lookAngles) {
        g.userData.head.rotation.y = Math.max(-HEAD_LOOK.maxYaw, Math.min(HEAD_LOOK.maxYaw, lookAngles.yaw || 0));
      } else if (!lookFrozen) {
        const damp = 1 - Math.exp(-Math.min(Math.max(dt, 0), 0.1) / HEAD_LOOK.tauSec);
        let yaw = 0;
        if (lookTarget && kneel < 0.5) {
          const dx = lookTarget.x - (gx + 14), dz = lookTarget.z;
          const horiz = Math.hypot(dx, dz);
          const ang = Math.atan2(-dz, dx);
          if (dx >= HEAD_LOOK.minDx && horiz > 1e-3 && horiz < HEAD_LOOK.maxDist && Math.abs(ang) <= HEAD_LOOK.coneRad) {
            yaw = Math.max(-HEAD_LOOK.maxYaw, Math.min(HEAD_LOOK.maxYaw, ang));
          }
        }
        g.userData.head.rotation.y += (yaw - g.userData.head.rotation.y) * damp;
      }
    },
    setOutlines(on) { g.traverse((o) => { if (o.userData.hull) o.visible = on; }); },
    getHeadNeckWorldPoints(outArr = []) {
      outArr.length = 0;
      if (!g.visible || !g.userData?.head) return outArr;
      g.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(g.userData.head);
      if (box.isEmpty()) return outArr;
      const c = box.getCenter(new THREE.Vector3());
      outArr.push(c, box.min.clone(), box.max.clone());
      return outArr;
    },
  };
}

function findClip(clips, name) {
  return clips.find((c) => c.name.toLowerCase() === name) || clips.find((c) => c.name.toLowerCase().includes(name));
}

// Ensure every QuaternionKeyframeTrack stays in a single consistent hemisphere (no q/-q sign flips
// like neck_02.quaternion in walk/idle) so AnimationMixer blending across clips never spins 180-360 deg.
function normalizeClipQuaternions(clips, refByBone) {
  for (const clip of clips) {
    for (const tr of clip.tracks) {
      if (!tr.name.endsWith('.quaternion') || tr.values.length < 4) continue;
      const boneName = tr.name.slice(0, -'.quaternion'.length);
      const ref = refByBone.get(boneName);
      let px = ref ? ref.x : tr.values[0];
      let py = ref ? ref.y : tr.values[1];
      let pz = ref ? ref.z : tr.values[2];
      let pw = ref ? ref.w : tr.values[3];
      for (let i = 0; i < tr.values.length; i += 4) {
        const dot = tr.values[i] * px + tr.values[i + 1] * py + tr.values[i + 2] * pz + tr.values[i + 3] * pw;
        if (dot < 0) {
          tr.values[i] = -tr.values[i];
          tr.values[i + 1] = -tr.values[i + 1];
          tr.values[i + 2] = -tr.values[i + 2];
          tr.values[i + 3] = -tr.values[i + 3];
        }
        px = tr.values[i]; py = tr.values[i + 1]; pz = tr.values[i + 2]; pw = tr.values[i + 3];
      }
    }
  }
}

export function loadGiant(url = GIANT.url) {
  return new Promise((resolve, reject) => {
    makeGLTFLoader().load(url, (gltf) => {
      const model = gltf.scene;
      // Normalise: Blender -Y forward exports as glTF +Z; the film walks along +X.
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const unit = Math.max(size.x, size.z); // model's own length
      const scale = GIANT.length / unit;
      model.scale.setScalar(scale);
      model.position.y = -box.min.y * scale;
      const turn = new THREE.Group(); turn.rotation.y = Math.PI / 2; turn.add(model);
      const root = new THREE.Group(); root.add(turn);

      let waterfall = false, tris = 0;
      model.traverse((o) => {
        if (!o.isMesh) return;
        tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
        const isWater = /waterfall/i.test(o.name) || /waterfall/i.test(o.material?.name || '');
        if (isWater) {
          o.geometry.computeBoundingBox();
          const b = o.geometry.boundingBox;
          o.material = waterfallMaterial({ unit, yMin: b.min.y, yMax: b.max.y }); o.renderOrder = 2; waterfall = true; return;
        }
        o.material = stylize(o.material.clone(), null, { giant: true });
      });

      // Town windows and shell veins ride the shell bone, so they move with the walk.
      root.updateMatrixWorld(true);
      let shell = null, head = null, jaw = null;
      model.traverse((o) => { if (o.isBone && /shell/i.test(o.name)) shell = shell || o; if (o.isBone && /^head$/i.test(o.name)) head = head || o; if (o.isBone && /^jaw$/i.test(o.name)) jaw = jaw || o; });
      const headRest = head ? head.quaternion.clone() : null;
      const toBone = (pts, bone) => pts.map(([x, y, z]) => {
        if (!bone) return [x, y, z];
        return bone.worldToLocal(model.localToWorld(new THREE.Vector3(x, y, z))).toArray();
      });
      const host = shell || model;
      // The blocker's glowing eyes ride the head bone and burn only in that look.
      if (LIGHTS.giantEyes) (head || model).add(glowPoints(toBone(LIGHTS.giantEyes, head), { color: [0.6, 2.6, 3.4], size: 1.8, gain: 1.6, pulse: 0.15, stormOnly: true }));
      const ws = new THREE.Vector3(); host.getWorldScale(ws);
      // Exclude the single stray forward neck point (z > 0.30) that sat in front of the seat.
      const townLights = LIGHTS.giant.filter(([, , z]) => z <= 0.30);
      host.add(glowPoints(toBone(townLights, shell), { color: [3.2, 1.7, 0.6], size: 2.5, gain: 1.4, pulse: 0.25 }));
      host.add(glowPoints(toBone(LIGHTS.giantVeins, shell), { color: [2.6, 0.9, 0.25], size: 4.4, gain: 1.0, pulse: 0.5 }));

      // The viewer's seat (Task 17 cantilever shell-rim forward view): perched on a timber cantilever jutting
      // 22 units outboard of the LEFT-FLANK shell rim, below the town (world offset [-8, 34, -52]), facing FORWARD
      // (+X, yaw 1 deg left) so:
      // - the shell reads as a curved silhouette (<= 20% on the right) with head & neck visible ahead-right in profile;
      // - look-right shows the curving shell dome, small town on top, head forward, and cantilever timber beams;
      // - sparse touchable lane offerings pass within arm's reach on the left (z = -64..-80) with open vista ahead.
      const seat = new THREE.Object3D(); seat.position.fromArray(toBone([[0.4950, 0.3236, -0.0761]], shell)[0]); host.add(seat);
      const lookYawRad = (1 * Math.PI) / 180;
      const lookDir = new THREE.Vector3(Math.cos(lookYawRad), 0, -Math.sin(lookYawRad)).normalize();
      const ahead = new THREE.Object3D(); ahead.position.set(0.4950 + Math.sin(lookYawRad) * 3.0, 0.30, -0.0761 + Math.cos(lookYawRad) * 3.0); model.add(ahead);
      root.updateMatrixWorld(true);
      const seatBaseOffset = new THREE.Vector3();
      seat.getWorldPosition(seatBaseOffset);
      if ((typeof location !== 'undefined' && new URLSearchParams(location.search).get('balcony') !== 'bracket')) { const s1 = new THREE.Object3D(); s1.position.fromArray(toBone([[-0.04, +(new URLSearchParams(location.search).get('sy') || 0.54), +(new URLSearchParams(location.search).get('sz') || 0.16)]], shell)[0]); host.add(s1); s1.updateWorldMatrix(true, false); s1.getWorldPosition(seatBaseOffset); }

      const boneRest = new Map();
      model.traverse((o) => { if (o.isBone) boneRest.set(o.name, o.quaternion.clone()); });
      normalizeClipQuaternions(gltf.animations || [], boneRest);
      const neckMotion = createNeckMotion(model);

      const mixer = new THREE.AnimationMixer(model);
      const act = {};
      for (const n of ['walk', 'kneel', 'idle', 'drink']) {
        const clip = findClip(gltf.animations, n);
        if (clip) { act[n] = mixer.clipAction(clip); act[n].play(); act[n].paused = true; act[n].setEffectiveWeight(0); }
      }
      const strideWorld = GIANT.stride * scale;
      let headYaw = 0, headPitch = 0, petT = 99, headPts = null, headNeckPts = null;

      resolve({
        object: root,
        kind: 'rigged',
        stride: strideWorld,
        rig: { seat, ahead, seatBaseOffset, lookDir, head, jaw, neckBones: neckMotion.bones },
        info: { tris: Math.round(tris), clips: Object.keys(act), waterfall, unit: +unit.toFixed(3), neckBones: neckMotion.count },
        getHeadYaw() { return headYaw; },
        pet() { petT = 0; },
        getHeadNeckWorldPoints(outArr = []) {
          outArr.length = 0;
          if (!root.visible) return outArr;
          if (!headNeckPts) {
            headNeckPts = [];
            model.traverse((o) => {
              if (!o.isSkinnedMesh || !o.skeleton) return;
              const boneIdxs = new Set();
              o.skeleton.bones.forEach((b, idx) => {
                if (/^(head|jaw|neck)/i.test(b.name || '')) boneIdxs.add(idx);
              });
              if (!boneIdxs.size) return;
              const si = o.geometry.attributes.skinIndex;
              const sw = o.geometry.attributes.skinWeight;
              const all = [];
              for (let v = 0; v < si.count; v++) {
                for (let c = 0; c < 4; c++) {
                  if (boneIdxs.has(si.getComponent(v, c)) && sw.getComponent(v, c) > 0.45) {
                    all.push(v);
                    break;
                  }
                }
              }
              const step = Math.max(1, Math.floor(all.length / 120));
              for (let k = 0; k < all.length; k += step) headNeckPts.push([o, all[k]]);
            });
          }
          root.updateMatrixWorld(true);
          for (let i = 0; i < headNeckPts.length; i++) {
            const [o, v] = headNeckPts[i];
            const p = new THREE.Vector3();
            o.getVertexPosition(v, p).applyMatrix4(o.matrixWorld);
            outArr.push(p);
          }
          return outArr;
        },
        /** Is this screen point on (or just above) the head? Uses a few dozen skin points: testing the whole mesh takes 0.3 s. */
        headTouched(camera, px, py, w, h) {
          if (!head || !root.visible) return false;
          if (!headPts) {
            headPts = [];
            model.traverse((o) => {
              if (!o.isSkinnedMesh) return;
              const hi = o.skeleton.bones.indexOf(head), si = o.geometry.attributes.skinIndex, sw = o.geometry.attributes.skinWeight, all = [];
              for (let v = 0; hi >= 0 && v < si.count; v++) for (let c = 0; c < 4; c++) if (si.getComponent(v, c) === hi && sw.getComponent(v, c) > 0.6) { all.push(v); break; }
              for (let k = 0; k < all.length; k += Math.max(1, Math.floor(all.length / 90))) headPts.push([o, all[k]]);
            });
          }
          let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
          for (const [o, v] of headPts) {
            o.getVertexPosition(v, _headPos).applyMatrix4(o.matrixWorld).project(camera); if (_headPos.z > 1) continue;
            const x = (_headPos.x * 0.5 + 0.5) * w, y = (0.5 - _headPos.y * 0.5) * h; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
          }
          const pad = 0.03 * h; return px > x0 - pad && px < x1 + pad && py > y0 - pad * 1.5 && py < y1 + pad;
        },
        update({ gx, gait, kneel, lookTarget = null, lookAngles = null, lookFrozen = false, dt = 0.016, t = null, drink = 0, drinkT = 0 }) {
          const dk = act.drink ? clamp01(drink) : 0; // Finale drinking cutscene (drink.js) replaces the kneel
          root.position.set(gx, -DRINK.sink * dk, 0);
          root.quaternion.identity(); // plated worlds re-seat the root under the plate camera after this (Stage)
          // Always restore head & neck rest poses BEFORE mixer.update(0) so quaternions NEVER accumulate across frames
          // when a clip has no head/neck track, weight is 0, or mixer skips unchanged time (fixes head-spinning bug).
          if (head && headRest) head.quaternion.copy(headRest);
          neckMotion.restoreRest();
          // Walk phase comes from distance travelled, so the feet never slide and scrubbing is exact.
          const k = act.kneel ? clamp01(kneel * 4) : 0;
          if (act.walk) {
            const d = act.walk.getClip().duration;
            act.walk.time = (((gx / strideWorld) % 1) + 1) % 1 * d;
            act.walk.setEffectiveWeight(gait * (1 - k) * (1 - dk));
          }
          if (act.idle) { act.idle.time = (t != null ? t : performance.now() / 1000) % act.idle.getClip().duration; act.idle.setEffectiveWeight((1 - gait) * (1 - k) * (1 - dk)); }
          if (act.drink) { act.drink.time = Math.min(Math.max(drinkT, 0), act.drink.getClip().duration); act.drink.setEffectiveWeight(dk); }
          if (act.kneel) { act.kneel.time = kneel * act.kneel.getClip().duration; act.kneel.setEffectiveWeight(k); }
          if (!act.kneel) root.position.y = -0.04 * GIANT.length * kneel; // static model: just settle
          mixer.update(0);
          neckMotion.update({ gx, gait, kneel: Math.max(kneel, dk), strideWorld, dt, t: t != null ? t : performance.now() / 1000 });
          if (head) {
            root.updateMatrixWorld(true);
            if (lookAngles) {
              headYaw = Math.max(-HEAD_LOOK.maxYaw, Math.min(HEAD_LOOK.maxYaw, lookAngles.yaw || 0));
              headPitch = Math.max(-HEAD_LOOK.maxPitch, Math.min(HEAD_LOOK.maxPitch, lookAngles.pitch || 0));
            } else if (!lookFrozen) {
              let targetYaw = 0, targetPitch = 0;
              if (lookTarget && kneel < 0.5) {
                head.getWorldPosition(_headPos);
                const dx = lookTarget.x - _headPos.x;
                const dy = lookTarget.y - _headPos.y;
                const dz = lookTarget.z - _headPos.z;
                const horiz = Math.hypot(dx, dz);
                const ang = Math.atan2(-dz, dx);
                if (dx >= HEAD_LOOK.minDx && horiz > 1e-3 && horiz < HEAD_LOOK.maxDist && Math.abs(ang) <= HEAD_LOOK.coneRad) {
                  const kneelFade = 1 - clamp01(kneel * 2);
                  targetYaw = Math.max(-HEAD_LOOK.maxYaw, Math.min(HEAD_LOOK.maxYaw, ang)) * kneelFade;
                  targetPitch = Math.max(-HEAD_LOOK.maxPitch, Math.min(HEAD_LOOK.maxPitch, Math.atan2(dy, horiz))) * kneelFade;
                }
              }
              const damp = 1 - Math.exp(-Math.min(Math.max(dt, 0), 0.1) / HEAD_LOOK.tauSec);
              headYaw = Math.max(-HEAD_LOOK.maxYaw, Math.min(HEAD_LOOK.maxYaw, headYaw + (targetYaw - headYaw) * damp));
              headPitch = Math.max(-HEAD_LOOK.maxPitch, Math.min(HEAD_LOOK.maxPitch, headPitch + (targetPitch - headPitch) * damp));
            }
            petT += dt; // a pat: the head rises into the hand, leans, and settles
            const pk = petT < 2.6 ? Math.sin(Math.PI * petT / 2.6) ** 2 : 0, pYaw = headYaw + pk * 0.10 * Math.sin(petT * 5.2), pPitch = headPitch + pk * 0.32;
            if (head.parent && (Math.abs(pYaw) > 1e-4 || Math.abs(pPitch) > 1e-4)) {
              _qYaw.setFromAxisAngle(_axisY, pYaw);
              _qPitch.setFromAxisAngle(_axisZ, pPitch);
              _qWorldDelta.multiplyQuaternions(_qYaw, _qPitch);
              head.parent.getWorldQuaternion(_qParent);
              _qParentInv.copy(_qParent).invert();
              head.quaternion.premultiply(_qParent).premultiply(_qWorldDelta).premultiply(_qParentInv);
            }
          }
        },
        setOutlines() {},
      });
    }, undefined, reject);
  });
}
