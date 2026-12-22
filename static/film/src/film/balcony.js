import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeGLTFLoader } from './gltf';
import { stylize } from './style';
import { glowPoints } from './glow';

const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

const _seat = new THREE.Vector3();
const _ahead = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _right = new THREE.Vector3();
const _ws = new THREE.Vector3();
const _qSeat = new THREE.Quaternion();
const _qWorld = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _basis = new THREE.Matrix4();
const _railRay = new THREE.Raycaster();
const _railOrigin = new THREE.Vector3();
const _railDir = new THREE.Vector3(0, -1, 0);
const _railInvMat = new THREE.Matrix4();
const _railHits = [];

function partGeo(geo, x, y, z, rx = 0, ry = 0, rz = 0) {
  _q.setFromEuler(_e.set(rx, ry, rz));
  _m.compose(_p.set(x, y, z), _q, _s);
  return geo.applyMatrix4(_m);
}

function mergeParts(geos, material) {
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  return new THREE.Mesh(merged, material);
}

function markNoTouch(root) {
  root.traverse((o) => {
    o.userData.noTouch = true;
    o.raycast = () => {};
  });
  return root;
}

// Every balcony part is a rider-attached foreground prop: shade it like the hands (viewmodel-skin path: own albedo +
// each world's key colours, no fake ground AO / canopy cookie). Through the world grade the rail bar and beams went
// near-black under the plates (#7773449608 item 2).
const RIDER_PROP = Object.freeze({ viewmodel: true, viewmodelSkin: true, riderProp: true });

function styleMat(opts) {
  return stylize(new THREE.MeshStandardMaterial(opts), null, RIDER_PROP);
}

// Timber cantilever truss jutting 22+ units from the giant's left shell rim (+Z in balcony local space)
// so the rider clearly sees the heavy carved beams, iron straps & angled knee-braces anchoring the balcony
// directly into the giant tortoise's left shell flank even at default forward gaze.
function addCantileverBeams(root) {
  const timberMat = styleMat({ color: '#4d3524', roughness: 0.92 });
  const ironMat = styleMat({ color: '#222429', roughness: 0.65, metalness: 0.35 });
  const timber = [];
  const iron = [];

  // Two heavy main deck girders running from under the balcony (z = -1.1) deep into the shell flank (z = +26).
  const beamLen = 27.5;
  const beamMidZ = -1.1 + beamLen * 0.5;
  for (const bx of [0.82, -0.85]) {
    timber.push(partGeo(new THREE.BoxGeometry(0.46, 0.52, beamLen), bx, -0.92, beamMidZ));
  }
  // Visible upper timber outrigger beams connecting the right edge of the railing/deck back to the shell flank
  // (placed at y = -0.48 so they sit visibly in the lower-right of the 16:9 viewport, bolting into the tortoise shell!).
  const railLen = 25.5;
  const railMidZ = 0.65 + railLen * 0.5;
  for (const bx of [0.88, -0.45]) {
    timber.push(partGeo(new THREE.BoxGeometry(0.26, 0.24, railLen), bx, -0.48, railMidZ));
  }
  // Forward-angled timber outrigger struts running from the front-right balcony corner toward the shell shoulder
  // so the rider sees the cantilever anchoring directly into the tortoise shell at default forward gaze.
  const fwdOutLen = 26.5;
  const fwdOutYaw = Math.atan2(8.5, 24.5);
  timber.push(partGeo(new THREE.BoxGeometry(0.32, 0.34, fwdOutLen), 4.8, -0.78, 12.8, 0, fwdOutYaw, 0));
  timber.push(partGeo(new THREE.BoxGeometry(0.24, 0.22, fwdOutLen), 5.0, -0.46, 12.8, 0, fwdOutYaw, 0));
  // Angled diagonal knee-braces descending from under the balcony outrigger into the lower shell rim.
  const braceLen = 24.8;
  const braceAng = Math.atan2(7.6, 22.8); // slopes down toward +Z (shell lower rim)
  for (const bx of [0.82, -0.85]) {
    timber.push(partGeo(new THREE.BoxGeometry(0.36, 0.42, braceLen), bx, -4.4, 12.6, braceAng, 0, 0));
  }
  // Cross-ties and wrought-iron strap collars spanning between the front & rear cantilever beams.
  for (const cz of [1.8, 4.8, 8.6, 12.8, 17.2]) {
    timber.push(partGeo(new THREE.BoxGeometry(2.15, 0.26, 0.30), 0.0, -0.78, cz));
    timber.push(partGeo(new THREE.BoxGeometry(1.90, 0.18, 0.24), 0.18, -0.48, cz));
    iron.push(partGeo(new THREE.BoxGeometry(0.54, 0.58, 0.20), 0.82, -0.92, cz));
    iron.push(partGeo(new THREE.BoxGeometry(0.50, 0.32, 0.18), 0.88, -0.48, cz));
  }

  const beamsMesh = mergeParts(timber, timberMat);
  beamsMesh.name = 'balcony-cantilever-beams';
  const ironMesh = mergeParts(iron, ironMat);
  ironMesh.name = 'balcony-cantilever-iron';
  root.add(beamsMesh, ironMesh);
}

// Local frame of the balcony:
//   origin (0, 0, 0) = viewer eye at rig.seat
//   +X = forward (toward rig.ahead), +Y = up, +Z = right (back toward the giant shell)
export function buildBalconyPlaceholder() {
  const root = new THREE.Group();
  root.name = 'balcony-placeholder';

  const timberMat = styleMat({ color: '#4a3324', roughness: 0.92 });
  const plankAMat = styleMat({ color: '#6d4c33', roughness: 0.88 });
  const plankBMat = styleMat({ color: '#5a3e29', roughness: 0.90 });
  const roofMat = styleMat({ color: '#362d2a', roughness: 0.95 });
  const plasterMat = styleMat({ color: '#c9b89c', roughness: 0.95 });
  const ironMat = styleMat({ color: '#1f2024', roughness: 0.65, metalness: 0.35 });
  const amberMat = styleMat({ color: '#ffba52', emissive: '#ff8a1f', emissiveIntensity: 2.4, roughness: 0.3 });
  const coreMat = styleMat({ color: '#ffe8a3', emissive: '#ffb838', emissiveIntensity: 3.5, roughness: 0.2 });

  const timber = [];
  const plankA = [];
  const plankB = [];
  const roof = [];
  const plaster = [];
  const iron = [];

  // Floor joists & deck fascia (wide open terrace: z = +-1.66 puts posts at extreme edges of 16:9 frame)
  for (const z of [-1.60, 0, 1.60]) {
    timber.push(partGeo(new THREE.BoxGeometry(1.96, 0.11, 0.09), 0.10, -1.16, z));
  }
  timber.push(partGeo(new THREE.BoxGeometry(0.08, 0.16, 3.48), 0.96, -1.15, 0));
  for (const s of [-1, 1]) {
    timber.push(partGeo(new THREE.BoxGeometry(1.98, 0.14, 0.06), 0.10, -1.14, s * 1.72));
  }

  // Wooden deck planks beneath the viewer's feet
  for (let i = 0; i < 11; i++) {
    const x = -0.84 + i * 0.18;
    (i % 2 === 0 ? plankA : plankB).push(partGeo(new THREE.BoxGeometry(0.165, 0.055, 3.36), x, -1.08, 0));
  }

  // Front & side lower sill rails and upper handrails (x = 1.08, y = -0.32 sits cleanly in lower ~14% of the 44 deg viewport)
  timber.push(partGeo(new THREE.BoxGeometry(0.07, 0.06, 3.32), 1.08, -0.86, 0));
  plankA.push(partGeo(new THREE.BoxGeometry(0.08, 0.045, 3.32), 1.08, -0.355, 0));
  plankA.push(partGeo(new THREE.BoxGeometry(0.11, 0.028, 3.36), 1.08, -0.32, 0));
  for (const s of [-1, 1]) {
    timber.push(partGeo(new THREE.BoxGeometry(1.92, 0.06, 0.07), 0.24, -0.86, s * 1.66));
    plankA.push(partGeo(new THREE.BoxGeometry(1.92, 0.045, 0.08), 0.24, -0.355, s * 1.66));
    plankA.push(partGeo(new THREE.BoxGeometry(1.96, 0.028, 0.11), 0.24, -0.32, s * 1.66));
  }

  // Open balustrade vertical spindles (slim, airy spacing so the world stays visible)
  for (let i = -4; i <= 4; i++) {
    const z = i * 0.35;
    plankA.push(partGeo(new THREE.BoxGeometry(0.032, 0.51, 0.032), 1.08, -0.61, z));
    plankB.push(partGeo(new THREE.BoxGeometry(0.048, 0.09, 0.048), 1.08, -0.605, z));
  }
  for (const s of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const x = 0.65 - i * 0.315;
      plankA.push(partGeo(new THREE.BoxGeometry(0.032, 0.51, 0.032), x, -0.73, s * 1.66));
      plankB.push(partGeo(new THREE.BoxGeometry(0.048, 0.09, 0.048), x, -0.725, s * 1.66));
    }
  }

  // Slim corner posts at the extreme left/right edges (half thickness, no overhead beam/roof cage)
  for (const s of [-1, 1]) {
    timber.push(partGeo(new THREE.BoxGeometry(0.072, 2.26, 0.072), 0.90, 0.06, s * 1.66));
    plankB.push(partGeo(new THREE.BoxGeometry(0.10, 0.12, 0.10), 0.90, -0.98, s * 1.66));
    plankB.push(partGeo(new THREE.BoxGeometry(0.095, 0.07, 0.095), 0.90, -0.455, s * 1.66));
    plankB.push(partGeo(new THREE.BoxGeometry(0.095, 0.06, 0.095), 0.90, 1.15, s * 1.66));

    // Rear facade posts behind the viewer (out of forward view, grounded when turning head)
    timber.push(partGeo(new THREE.BoxGeometry(0.10, 2.50, 0.10), -0.52, -0.41, s * 1.66));
    plaster.push(partGeo(new THREE.BoxGeometry(0.20, 2.45, 0.07), -0.64, -0.41, s * 1.70));
  }

  // Subtle top-corner eave sliver behind the viewer (never enters the central 80%+ forward view)
  const slope = Math.atan2(0.42, 1.45);
  roof.push(partGeo(new THREE.BoxGeometry(1.10, 0.06, 3.60), -0.15, 1.18, 0, 0, 0, slope));

  // Wrought-iron lantern bracket on the right edge post
  iron.push(partGeo(new THREE.BoxGeometry(0.032, 0.24, 0.026), 1.42, 0.24, 1.61));
  iron.push(partGeo(new THREE.BoxGeometry(0.028, 0.028, 0.24), 1.42, 0.32, 1.50));
  iron.push(partGeo(new THREE.BoxGeometry(0.022, 0.18, 0.022), 1.42, 0.24, 1.55, -Math.PI / 4, 0, 0));
  iron.push(partGeo(new THREE.TorusGeometry(0.022, 0.006, 6, 12), 1.42, 0.30, 1.40, 0, Math.PI / 2, 0));

  root.add(
    mergeParts(timber, timberMat),
    mergeParts(plankA, plankAMat),
    mergeParts(plankB, plankBMat),
    mergeParts(roof, roofMat),
    mergeParts(plaster, plasterMat),
    mergeParts(iron, ironMat),
  );

  // Hanging lantern pivot
  const lanternPivot = new THREE.Group();
  lanternPivot.name = 'balcony-lantern';
  lanternPivot.position.set(1.42, 0.30, 1.40);

  const cage = [
    partGeo(new THREE.CylinderGeometry(0.008, 0.008, 0.09, 6), 0, -0.045, 0),
    partGeo(new THREE.ConeGeometry(0.078, 0.065, 4), 0, -0.11, 0, 0, Math.PI / 4, 0),
    partGeo(new THREE.BoxGeometry(0.11, 0.016, 0.11), 0, -0.145, 0),
    partGeo(new THREE.BoxGeometry(0.095, 0.02, 0.095), 0, -0.30, 0),
    partGeo(new THREE.ConeGeometry(0.024, 0.04, 4), 0, -0.33, 0, Math.PI, Math.PI / 4, 0),
  ];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      cage.push(partGeo(new THREE.BoxGeometry(0.012, 0.15, 0.012), sx * 0.042, -0.222, sz * 0.042));
    }
  }
  lanternPivot.add(mergeParts(cage, ironMat));

  const glass = new THREE.Mesh(partGeo(new THREE.CylinderGeometry(0.044, 0.034, 0.135, 6), 0, -0.222, 0), amberMat);
  const core = new THREE.Mesh(partGeo(new THREE.SphereGeometry(0.022, 8, 6), 0, -0.225, 0), coreMat);
  const halo = glowPoints([[0, -0.225, 0]], { color: [3.2, 1.7, 0.45], size: 0.24, gain: 1.1, base: 0.18, pulse: 0.3 });
  lanternPivot.add(glass, core, halo);

  root.add(lanternPivot);
  root.userData.lantern = lanternPivot;
  root.userData.lanternSpec = { hook: lanternPivot.position.clone(), topY: -0.04, botY: -0.35, radius: 0.085 };
  root.userData.postBoxes = [
    new THREE.Box3(new THREE.Vector3(0.84, -0.72, -1.72), new THREE.Vector3(1.00, 1.18, -1.58)),
    new THREE.Box3(new THREE.Vector3(0.84, -0.72, 1.58), new THREE.Vector3(1.00, 1.18, 1.72)),
  ];
  addCantileverBeams(root);

  return markNoTouch(root);
}

export function makeController(object, placeholder) {
  let swayT = 0;
  // Lantern = a small damped pendulum hung from the hook: the tortoise's steps push it, a light breeze never lets it rest.
  const pend = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), raw: new THREE.Vector3(), prev: new THREE.Vector3(), on: false, ax: 0, az: 0, wx: 0, wz: 0 };
  const _a = new THREE.Vector3(), _q = new THREE.Quaternion();
  const swingLantern = (lantern, dt) => {
    if (dt <= 0) return;
    _a.copy(object.position).sub(pend.pos).divideScalar(dt); pend.pos.copy(object.position);
    if (!pend.on || _a.lengthSq() > 900) { pend.on = true; pend.raw.copy(pend.vel); _a.copy(pend.vel); } // a cut or a seek, not a push
    pend.raw.lerp(_a, 1 - Math.exp(-dt / 0.14)); pend.vel.lerp(pend.raw, 1 - Math.exp(-dt / 0.14)); // the ride is sampled at the video's frame rate: smooth its stairs out, twice, or they hold the lantern to one side
    _a.copy(pend.vel).sub(pend.prev).divideScalar(dt).clampLength(0, 14); pend.prev.copy(pend.vel);
    _a.applyQuaternion(_q.copy(object.quaternion).invert());
    const breeze = 0.35 * Math.sin(swayT * 0.83) + 0.25 * Math.sin(swayT * 2.1 + 1.3), W2 = 26, D = 1.1;
    for (let i = 0; i < 2; i++) { // two half steps keep it stable at low frame rates
      const h = dt / 2;
      pend.wz += (-W2 * pend.az - _a.x * 2.4 + breeze * 0.8 - (D + 60 * Math.max(0, Math.abs(pend.az) - 0.22)) * pend.wz) * h; pend.az += pend.wz * h;
      pend.wx += (-W2 * pend.ax + _a.z * 2.4 + breeze - _a.y * 0.5 * Math.sign(pend.ax || 1) - (D + 60 * Math.max(0, Math.abs(pend.ax) - 0.22)) * pend.wx) * h; pend.ax += pend.wx * h;
    }
    pend.ax = THREE.MathUtils.clamp(pend.ax, -0.42, 0.42); pend.az = THREE.MathUtils.clamp(pend.az, -0.42, 0.42); // the soft stop above ends a swing long before this
    lantern.rotation.set(pend.ax, 0, pend.az);
    lantern.userData.fire.uniforms.uT.value = swayT; lantern.userData.fire.uniforms.uLean.value = -pend.wx * 0.10;
    if (typeof window !== 'undefined') window.__sfLantern = [pend.ax, pend.az];
  };
  let anchorLift = 0;
  object.visible = false;

  const railBox = object.userData.railBox || new THREE.Box3(
    new THREE.Vector3(0.94, -0.46, -1.55),
    new THREE.Vector3(1.14, -0.32, 1.55),
  );
  const railTopY = object.userData.railTopY ?? railBox.max.y;
  const railMeshes = object.userData.railMeshes || [];

  // Raycast straight down in balcony-local space onto the real handrail geometry to snap resting palms ON TOP of the rail.
  const raycastRailTop = (localX, localZ) => {
    if (!railMeshes.length) return railTopY;
    object.updateMatrixWorld(true);
    _railOrigin.set(localX, railTopY + 0.45, localZ).applyMatrix4(object.matrixWorld);
    _railDir.set(0, -1, 0).transformDirection(object.matrixWorld).normalize();
    _railRay.set(_railOrigin, _railDir);
    _railRay.near = 0.01;
    _railRay.far = 1.2;
    _railHits.length = 0;
    for (let i = 0; i < railMeshes.length; i++) {
      THREE.Mesh.prototype.raycast.call(railMeshes[i], _railRay, _railHits);
    }
    if (!_railHits.length) return railTopY;
    _railInvMat.copy(object.matrixWorld).invert();
    let bestY = -1e9;
    for (let i = 0; i < _railHits.length; i++) {
      const lp = _railHits[i].point.clone().applyMatrix4(_railInvMat);
      if (lp.y <= railTopY + 0.04 && lp.y >= railBox.min.y - 0.1 && lp.y > bestY) bestY = lp.y;
    }
    return bestY > -1e8 ? bestY : railTopY;
  };

  const getLanternCapsule = () => {
    const lantern = object.userData.lantern;
    const spec = object.userData.lanternSpec;
    if (!lantern || !spec) return null;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pend.ax, 0, pend.az));
    const a = new THREE.Vector3(0, spec.topY, 0).applyQuaternion(q).add(lantern.position);
    const b = new THREE.Vector3(0, spec.botY, 0).applyQuaternion(q).add(lantern.position);
    return { a, b, radius: spec.radius };
  };

  const collider = {
    object,
    railBox,
    railTopY,
    raycastRailTop,
    postBoxes: object.userData.postBoxes || [],
    getLanternCapsule,
    pushLantern(x = 1, z = 1) { pend.wz += 1.15 * x; pend.wx += 0.9 * z; },
  };

  return {
    object,
    placeholder,
    railBox,
    railTopY,
    getRailCollider() { return collider; },
    // Steady world-space anchor sync (zero bone roll/pitch wobble, dead-level horizon unless rollRad is passed).
    syncAnchor(anchorPos, lookDir, rollRad = 0) {
      if (!anchorPos) return;
      _fwd.copy(lookDir || _fwd.set(0.9998, 0, -0.0175));
      _fwd.y = 0;
      if (_fwd.lengthSq() < 1e-6) _fwd.set(0.9998, 0, -0.0175);
      else _fwd.normalize();
      _right.crossVectors(_fwd, _up).normalize();
      _basis.makeBasis(_fwd, _up, _right);
      object.position.copy(anchorPos);
      object.quaternion.setFromRotationMatrix(_basis);
      if (rollRad) {
        object.quaternion.premultiply(_qRoll.setFromAxisAngle(_fwd, rollRad));
      }
      object.scale.setScalar(1);
      object.updateMatrixWorld(true);
    },
    // Rider-camera anchor for plated worlds (e.g. Storm plate with live web balcony + rail splashes, #7244488201, #7661540336).
    // Hides long cantilever outrigger beams (which bolt into giant.glb in live mode) so no disembodied chunk appears at screen right.
    // showBeams: the rider tortoise is seated under this anchor (plated rider view), so the beams bolt into its shell.
    syncToCamera(camera, showBeams = false, rollRad = 0) {
      if (!camera) return;
      const cBeams = object.getObjectByName('balcony-cantilever-beams');
      const cIron = object.getObjectByName('balcony-cantilever-iron');
      if (cBeams) cBeams.visible = showBeams;
      if (cIron) cIron.visible = showBeams;
      camera.getWorldDirection(_ahead);
      // The rider rest (rail + hands on it) was tuned under the Lush plate camera, which looks RIDER_REF_PITCH down.
      // The anchor frame stays level (dead-level horizon), so a plate camera at another pitch would slide the rail
      // and hands up/down the frame (Storm is level: they dropped ~10% of frame height, under the controls,
      // #7773329731). Keep the rail top at the same screen angle by lifting/lowering the anchor, never tilting it.
      _seat.copy(camera.position);
      anchorLift = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('balcony') !== 'bracket') ? 0 : railLiftForPitch(Math.asin(THREE.MathUtils.clamp(_ahead.y, -1, 1)), railBox, railTopY);
      _seat.y += anchorLift;
      this.syncAnchor(_seat, _ahead, rollRad);
    },
    // World-up metres the plate anchor sits above the camera; the hands rig follows it so it stays on the rail.
    get anchorLift() { return anchorLift; },
    attach(rig) {
      anchorLift = 0;
      if (!rig?.seat || !rig?.ahead) return;
      const cBeams = object.getObjectByName('balcony-cantilever-beams');
      const cIron = object.getObjectByName('balcony-cantilever-iron');
      if (cBeams) cBeams.visible = true;
      if (cIron) cIron.visible = true;
      rig.seat.updateWorldMatrix(true, false);
      rig.ahead.updateWorldMatrix(true, false);

      rig.seat.getWorldPosition(_seat);
      rig.ahead.getWorldPosition(_ahead);
      _fwd.subVectors(_ahead, _seat);
      _fwd.y = 0;
      if (_fwd.lengthSq() < 1e-6) _fwd.set(0.9998, 0, -0.0175);
      else _fwd.normalize();
      this.syncAnchor(_seat, rig.lookDir || _fwd);
    },
    /** A push from the rider's hand, or a flower's light landing in the lantern. */
    pushLantern(x = 1, z = 1) { pend.wz += 1.15 * x; pend.wx += 0.9 * z; },
    setBurn(k) { const f = object.userData.lantern?.userData?.fire; if (f) f.uniforms.uBurn.value = k; },
    getLamp(out) { const l = object.userData.lantern; return l && object.visible ? l.localToWorld(out.set(0, -0.26, 0)) : null; },
    update(dt, rw) {
      // Hide balcony cleanly before the ending camera pulls back into third-person (rw < 0.78) so camera never clips planks.
      const show = rw > 0.78;
      object.visible = show;
      if (!show) return;
      const lantern = object.userData.lantern;
      if (lantern) {
        const step = Math.min(dt, 0.05);
        swayT += step;
        if (lantern.userData.fire) swingLantern(lantern, step);
        else {
          lantern.rotation.z = Math.sin(swayT * 1.7) * 0.055;
          lantern.rotation.x = Math.cos(swayT * 1.15) * 0.03;
        }
      }
    },
    dispose() {
      object.parent?.remove(object);
      const mats = new Set();
      object.traverse((o) => {
        o.geometry?.dispose();
        if (Array.isArray(o.material)) o.material.forEach((m) => mats.add(m));
        else if (o.material) mats.add(o.material);
      });
      mats.forEach((m) => m.dispose());
    },
  };
}

// Pitch of the Lush plate camera (lush.track.json: -7 deg throughout), where the rider rest was signed off.
export const RIDER_REF_PITCH = (-7 * Math.PI) / 180;

/**
 * Vertical anchor offset (m) that puts the rail top at the screen angle it has under RIDER_REF_PITCH, for a camera
 * at `pitch` (rad, negative = looking down). Rail top in anchor space: forward = rail box centre x, height = railTopY.
 */
export function railLiftForPitch(pitch, railBox, railTopY) {
  if (!Number.isFinite(pitch) || !railBox) return 0;
  const fx = (railBox.min.x + railBox.max.x) / 2;
  const y = Number.isFinite(railTopY) ? railTopY : railBox.max.y;
  if (!(fx > 0.05)) return 0;
  const below = Math.atan2(-y, fx); // angle of the rail top below the horizon (the anchor is at eye height)
  const want = THREE.MathUtils.clamp(below + (RIDER_REF_PITCH - pitch), -1.2, 1.2);
  return -fx * Math.tan(want) - y;
}

function dequantizeAndBake(mesh) {
  mesh.updateWorldMatrix(true, false);
  const geo = mesh.geometry.clone();
  for (const name of ['position', 'normal']) {
    const a = geo.getAttribute(name);
    if (!a) continue;
    const f = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) {
      f[i * 3] = a.getX(i);
      f[i * 3 + 1] = a.getY(i);
      f[i * 3 + 2] = a.getZ(i);
    }
    geo.setAttribute(name, new THREE.BufferAttribute(f, 3));
  }
  geo.applyMatrix4(mesh.matrixWorld);
  return geo;
}

// The lantern is modelled into the balcony mesh: lift its triangles out onto a pivot at the hook, so it can swing.
const LANTERN_HOOK = [1.281, -0.055, -0.661];
function splitLantern(mesh) {
  const g = mesh.geometry, p = g.attributes.position, ix = g.index, stay = [], hang = [];
  const inside = (i) => p.getY(i) < LANTERN_HOOK[1] && p.getY(i) > -0.56 && Math.abs(p.getZ(i) - LANTERN_HOOK[2]) < 0.14 && Math.abs(p.getX(i) - LANTERN_HOOK[0]) < 0.14;
  for (let t = 0; t < ix.count; t += 3) { const v = [ix.getX(t), ix.getX(t + 1), ix.getX(t + 2)]; (v.every(inside) ? hang : stay).push(...v); }
  if (!hang.length) return null;
  const lg = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(g.attributes)) lg.setAttribute(k, a.clone());
  lg.setIndex(hang); lg.translate(-LANTERN_HOOK[0], -LANTERN_HOOK[1], -LANTERN_HOOK[2]); lg.computeBoundingSphere();
  g.setIndex(stay);
  const pivot = new THREE.Group(); pivot.name = 'balcony-lantern'; pivot.position.fromArray(LANTERN_HOOK);
  const body = new THREE.Mesh(lg, mesh.material); body.name = 'balcony-lantern-body'; pivot.add(body);
  // a flame burning behind each of the four panes (the glass itself is painted on, so the fire sits just outside it)
  const flame = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uLean: { value: 0 }, uBurn: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    vertexShader: 'attribute float aK; varying vec2 vP; varying float vK; void main() { vP = uv; vK = aK; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform float uT, uLean, uBurn; varying vec2 vP; varying float vK;
      float h(float n) { return fract(sin(n) * 43758.5453); }
      float n1(float x) { float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h(i), h(i + 1.0), f); }
      void main() {
        float flick = 0.72 + 0.28 * n1(uT * 7.3) + 0.14 * (n1(uT * 19.0 + 5.0) - 0.5);
        vec2 p = vec2((vP.x - 0.5) * 2.0, vP.y);
        p.x += (n1(uT * 3.1 + vP.y * 2.4 - uT * 2.0) - 0.5) * 0.30 * p.y + uLean * p.y * p.y;
        float tall = 0.70 * flick + 0.10, y = (p.y - 0.10) / tall;
        float w = 0.44 * sqrt(clamp(y * 3.2, 0.0, 1.0)) * (1.0 - clamp(y, 0.0, 1.0));
        float body = smoothstep(w + 0.10, w * 0.35, abs(p.x)) * step(0.0, y) * step(y, 1.0);
        float core = smoothstep(w * 0.6 + 0.04, 0.0, abs(p.x)) * smoothstep(0.75, 0.1, y) * step(0.0, y);
        float glow = exp(-dot(p - vec2(0.0, 0.38), (p - vec2(0.0, 0.38)) * vec2(1.6, 3.2))) * flick;
        float edge = smoothstep(0.0, 0.16, vP.x) * smoothstep(1.0, 0.84, vP.x) * smoothstep(0.0, 0.10, vP.y) * smoothstep(1.0, 0.88, vP.y);
        vec3 c = vec3(1.0, 0.36, 0.06) * glow * 0.30 + vec3(1.0, 0.50, 0.10) * body * 0.55 + vec3(1.0, 0.86, 0.50) * core * 0.45;
        c += uBurn * (vec3(1.0, 0.66, 0.26) * (0.25 + glow) + vec3(0.9, 0.85, 0.7) * body * 0.5);
        gl_FragColor = vec4(c * edge, 1.0);
      }`,
  });
  const yT = -0.250 - LANTERN_HOOK[1], yB = -0.380 - LANTERN_HOOK[1], wT = 0.066, wB = 0.054, dT = 0.094, dB = 0.079, pos = [], uv = [], k = [], idx = [];
  for (let q = 0; q < 4; q++) {
    const a = q * Math.PI / 2, c = Math.cos(a), sn = Math.sin(a), put = (x, y, d) => pos.push(d * c - x * sn, y, d * sn + x * c);
    put(-wB, yB, dB); put(wB, yB, dB); put(wT, yT, dT); put(-wT, yT, dT); uv.push(0, 0, 1, 0, 1, 1, 0, 1); k.push(q, q, q, q);
    idx.push(q * 4, q * 4 + 2, q * 4 + 1, q * 4, q * 4 + 3, q * 4 + 2);
  }
  const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); fg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); fg.setAttribute('aK', new THREE.Float32BufferAttribute(k, 1)); fg.setIndex(idx);
  const panes = new THREE.Mesh(fg, flame); panes.name = 'balcony-lantern-fire'; panes.renderOrder = 5; pivot.add(panes);
  pivot.userData.fire = flame;
  return pivot;
}

export function prepareBalconyScene(gltfScene) {
  const root = new THREE.Group();
  root.name = 'balcony-glb';
  gltfScene.updateMatrixWorld(true);
  const meshes = [];
  let lantern = null;
  gltfScene.traverse((o) => {
    if (!lantern && /lantern/i.test(o.name)) lantern = o;
    if (o.isMesh) meshes.push(o);
  });

  // Dequantize (KHR_mesh_quantization Int16 -> Float32) & bake GLB node transforms so stylize()
  // sees unit-scale Float32 geometry, then orient open balcony front (-Z) -> +X forward (-pi/2 around Y).
  const built = meshes.map((m) => {
    const geo = dequantizeAndBake(m);
    geo.rotateY(-Math.PI / 2);
    // Through the world grade the textured GLB read as a flat slab (black in Lush, slate-blue in Storm: #7773329731).
    const mat = Array.isArray(m.material)
      ? m.material.map((mm) => stylize(mm.clone(), null, RIDER_PROP))
      : stylize(m.material.clone(), null, RIDER_PROP);
    const out = new THREE.Mesh(geo, mat);
    out.name = m.name;
    return out;
  });

  const bb = new THREE.Box3();
  built.forEach((m) => { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox); });
  const sz = bb.getSize(new THREE.Vector3());
  const maxDim = Math.max(sz.x, sz.y, sz.z) || 1;
  // Scale to crisp human arm's-reach balcony (~2.8 m tall, front rail 0.88 m ahead & 0.66 m below eye so hands rest directly on it).
  const FIRST = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('balcony') !== 'bracket');
  const s = (FIRST ? 3.9 : 2.85) / maxDim;

  const bb2 = new THREE.Box3();
  built.forEach((m) => {
    m.geometry.scale(s, s, FIRST ? s : s * 1.48);
    m.geometry.computeBoundingBox();
    bb2.union(m.geometry.boundingBox);
  });

  // Find front handrail top Y in the open right-of-centre railing band (z in [0, 0.6], guaranteed clear of the left lantern post).
  let railTopY = -1e9;
  built.forEach((m) => {
    const p = m.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      if (x > bb2.max.x - 0.25 && z > 0.0 && z < 0.65 && y > railTopY) railTopY = y;
    }
  });
  if (railTopY === -1e9) railTopY = bb2.min.y + (bb2.max.y - bb2.min.y) * 0.5;

  // Place front railing 1.08 m ahead and handrail top 0.32 m below eye so the carved timber handrail,
  // spindles, and cantilever beams sit cleanly in the lower ~14% of the 44 deg forward viewport.
  // Shift tz outboard (-0.54) so the left lantern post stays strictly at the extreme left edge.
  const tx = (FIRST ? 1.42 : 1.08) - bb2.max.x;
  const ty = (FIRST ? -0.80 : -0.32) - railTopY;
  const tz = -(bb2.min.z + bb2.max.z) / 2 - (FIRST ? 0 : 0.54);
  const lanternPts = [];
  const railBox = new THREE.Box3();
  // Pivot for shrinking & lifting the hanging lantern (~40% smaller, higher, tucked at extreme upper-left edge < 5% frame).
  const pivX = 0.98, pivY = 0.58, pivZ = -1.62;
  built.forEach((m) => {
    m.geometry.translate(tx, ty, tz);
    const p = m.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      // Hanging lantern + inner bracket cluster above the handrail joint (y > 0.17, z < -0.88).
      if (!FIRST && x > 0.68 && y > 0.17 && z < -0.88) {
        const blend = Math.min(1, Math.max(0, (z - (-1.65)) / 0.11));
        const sc = 1 - 0.40 * blend;
        x = pivX + (x - pivX) * sc;
        y = pivY + (y - pivY) * sc;
        z = pivZ + (z - pivZ) * sc + 0.24 * blend;
        p.setXYZ(i, x, y, z);
      }
      if (x > 0.70 && y > 0.32 && y < 0.97 && z < -0.92 && z > -1.45) lanternPts.push([x, y, z]);
      if (x > 0.78 && y >= -0.54 && y <= -0.26 && Math.abs(z) < 1.65) {
        railBox.expandByPoint(_p.set(x, y, z));
      }
    }
    p.needsUpdate = true;
    m.geometry.computeBoundingBox();
    m.geometry.computeBoundingSphere();
    root.add(m);
  });
  if (railBox.isEmpty()) railBox.set(new THREE.Vector3(0.92, -0.48, -1.45), new THREE.Vector3(1.10, -0.32, 1.45));
  root.userData.railBox = railBox;
  root.userData.railTopY = railBox.max.y;
  root.userData.railMeshes = built;

  // Warm lantern glow in EVERY world (especially Van Gogh night, where dark-graded textures lose warmth):
  // keep flame and halo strictly below the 0.97 bloom threshold so the iron cage and glass stay crisp, never a white disc.
  if (lanternPts.length) {
    lanternPts.sort((a, b) => b[2] - a[2]);
    const top = lanternPts.slice(0, Math.max(10, Math.floor(lanternPts.length * 0.22)));
    const lc = top.reduce((acc, v) => [acc[0] + v[0], acc[1] + v[1], acc[2] + v[2]], [0, 0, 0]).map((v) => v / top.length);
    const flameMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.88, 0.48, 0.12),
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const flame = new THREE.Mesh(new THREE.SphereGeometry(0.030, 10, 8), flameMat);
    flame.name = 'balcony-lantern-flame';
    flame.position.set(lc[0], lc[1], lc[2]);
    const halo = glowPoints([lc], { color: [1.45, 0.72, 0.20], size: 0.22, gain: 0.5, base: 0.25, pulse: 0.2 });
    halo.name = 'balcony-lantern-halo';
    root.add(flame, halo);
  }

  const lanternMesh = built.find((m) => /lantern/i.test(m.name)) || null;
  if (lanternMesh) root.userData.lantern = lanternMesh;

  // Solid dark weathered-timber front handrail bar spanning directly beneath the bracing hands (x = 0.90, top y = -0.245 -> ndcY ~ -0.67)
  // so Storm/plated views always show a clear, grounded rail directly under both palms (#7661540336).
  const railCapMat = styleMat({ color: '#38291e', roughness: 0.88, metalness: 0.08 });
  const railParts = [
    partGeo(new THREE.BoxGeometry(0.105, 0.068, 2.86), 0.90, -0.283, 0),
    partGeo(new THREE.BoxGeometry(0.125, 0.022, 2.90), 0.90, -0.256, 0),
  ];
  for (let i = -5; i <= 5; i++) {
    railParts.push(partGeo(new THREE.BoxGeometry(0.042, 0.48, 0.042), 0.90, -0.54, i * 0.24));
  }
  const railCapMesh = mergeParts(railParts, railCapMat);
  railCapMesh.name = 'balcony-front-rail-bar';
  if (!FIRST) root.add(railCapMesh);
  root.userData.railBox = new THREE.Box3(
    new THREE.Vector3(0.83, -0.33, -1.45),
    new THREE.Vector3(0.97, -0.245, 1.45),
  );
  root.userData.railTopY = -0.245;
  root.userData.railMeshes = [...built, railCapMesh];
  if (FIRST) {
    // where the open front rail runs, for the hands
    let n = 0, sx = 0, sy = -1e9;
    built.forEach((m) => { const p = m.geometry.attributes.position; for (let i = 0; i < p.count; i++) if (p.getX(i) > 0.5 && Math.abs(p.getZ(i)) < 0.45 && p.getY(i) > -0.95 && p.getY(i) < -0.6) { sx += p.getX(i); n++; sy = Math.max(sy, p.getY(i)); } });
    root.userData.frontRail = { x: n ? sx / n : 1.30, y: n ? sy : -0.80 };
    for (const m of built) { const l = m.geometry.index && splitLantern(m); if (l) { root.add(l); root.userData.lantern = l; break; } }
    root.userData.lanternSpec = { hook: new THREE.Vector3(...LANTERN_HOOK), topY: -0.05, botY: -0.50, radius: 0.115 };
    const leftPost = new THREE.Box3();
    const rightPost = new THREE.Box3();
    const _pv = new THREE.Vector3();
    for (const m of built) {
      const p = m.geometry.attributes.position;
      const ix = m.geometry.index;
      if (ix) {
        for (let t = 0; t < ix.count; t++) {
          const i = ix.getX(t);
          const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
          if (x > 0.55 && y > -0.72 && y < 0.85) {
            if (z < -0.52) leftPost.expandByPoint(_pv.set(x, y, z));
            else if (z > 0.52) rightPost.expandByPoint(_pv.set(x, y, z));
          }
        }
      } else {
        for (let i = 0; i < p.count; i++) {
          const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
          if (x > 0.55 && y > -0.72 && y < 0.85) {
            if (z < -0.52) leftPost.expandByPoint(_pv.set(x, y, z));
            else if (z > 0.52) rightPost.expandByPoint(_pv.set(x, y, z));
          }
        }
      }
    }
    root.userData.postBoxes = [leftPost, rightPost].filter((b) => !b.isEmpty());
    return markNoTouch(root);
  }

  // Non-FIRST mode post boxes
  {
    const leftPost = new THREE.Box3();
    const rightPost = new THREE.Box3();
    const _pv = new THREE.Vector3();
    for (const m of built) {
      const p = m.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        if (x > 0.55 && y > -0.72 && y < 0.85) {
          if (z < -0.52) leftPost.expandByPoint(_pv.set(x, y, z));
          else if (z > 0.52) rightPost.expandByPoint(_pv.set(x, y, z));
        }
      }
    }
    root.userData.postBoxes = [leftPost, rightPost].filter((b) => !b.isEmpty());
    if (root.userData.lantern) {
      const lp = new THREE.Box3().setFromObject(root.userData.lantern);
      const c = lp.getCenter(new THREE.Vector3());
      root.userData.lanternSpec = { hook: new THREE.Vector3(c.x, lp.max.y, c.z), topY: -0.02, botY: -(lp.max.y - lp.min.y), radius: Math.max(0.08, (lp.max.x - lp.min.x) * 0.5) };
    }
  }
  addCantileverBeams(root);
  return markNoTouch(root);
}

export async function loadBalcony(url = 'models/balcony.glb') {
  return new Promise((resolve) => {
    makeGLTFLoader().load(
      url,
      (gltf) => {
        resolve(makeController(prepareBalconyScene(gltf.scene), false));
      },
      undefined,
      () => {
        resolve(makeController(buildBalconyPlaceholder(), true));
      },
    );
  });
}
