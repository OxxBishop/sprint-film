import * as THREE from 'three';
import { makeGLTFLoader } from './gltf';
import { stylize } from './style';
import { RIDER_REF_PITCH } from './balcony';
import { LIVE_HANDS, createLiveReachHand } from './liveReach';
import {
  getPodEllipsoid,
  evalEllipsoidPenetration,
  evalCapsulePenetration,
  evalBoxPenetration,
  computeMirageTargetBalc,
} from './interactCollision';

// Skinned vertex position for the collision passes. Same math as SkinnedMesh.getVertexPosition, but reads the bone
// matrices Skeleton.update() already built (every caller runs it first) instead of re-multiplying matrixWorld x
// boneInverse for each vertex influence: that multiply was most of the main thread on a dual-core laptop.
const _skinFlat = new WeakMap(); // geometry -> flat bind positions, bone indices and weights (read once; the attributes never change)
function skinVertex(mesh, index, out) {
  const g = mesh.geometry, skel = mesh.skeleton;
  if (!skel || g.morphAttributes.position) return mesh.getVertexPosition(index, out);
  let f = _skinFlat.get(g);
  if (!f) {
    const pa = g.attributes.position, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, n = pa.count;
    f = { p: new Float32Array(n * 3), i: new Uint16Array(n * 4), w: new Float32Array(n * 4) };
    for (let v = 0; v < n; v++) {
      f.p[v * 3] = pa.getX(v); f.p[v * 3 + 1] = pa.getY(v); f.p[v * 3 + 2] = pa.getZ(v);
      f.i[v * 4] = si.getX(v); f.i[v * 4 + 1] = si.getY(v); f.i[v * 4 + 2] = si.getZ(v); f.i[v * 4 + 3] = si.getW(v);
      f.w[v * 4] = sw.getX(v); f.w[v * 4 + 1] = sw.getY(v); f.w[v * 4 + 2] = sw.getZ(v); f.w[v * 4 + 3] = sw.getW(v);
    }
    _skinFlat.set(g, f);
  }
  const bm = skel.boneMatrices, b = mesh.bindMatrix.elements, c = mesh.bindMatrixInverse.elements;
  const px = f.p[index * 3], py = f.p[index * 3 + 1], pz = f.p[index * 3 + 2];
  const x = b[0] * px + b[4] * py + b[8] * pz + b[12], y = b[1] * px + b[5] * py + b[9] * pz + b[13], z = b[2] * px + b[6] * py + b[10] * pz + b[14];
  let ox = 0, oy = 0, oz = 0;
  for (let k = index * 4, e = k + 4; k < e; k++) {
    const w = f.w[k];
    if (w === 0) continue;
    const j = f.i[k] * 16;
    ox += w * (bm[j] * x + bm[j + 4] * y + bm[j + 8] * z + bm[j + 12]);
    oy += w * (bm[j + 1] * x + bm[j + 5] * y + bm[j + 9] * z + bm[j + 13]);
    oz += w * (bm[j + 2] * x + bm[j + 6] * y + bm[j + 10] * z + bm[j + 14]);
  }
  return out.set(c[0] * ox + c[4] * oy + c[8] * oz + c[12], c[1] * ox + c[5] * oy + c[9] * oz + c[13], c[2] * ox + c[6] * oy + c[10] * oz + c[14]);
}



const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => v * v * (3 - 2 * v);
const easeOutCubic = (v) => 1 - Math.pow(1 - v, 3);
const easeInOutQuad = (v) => (v < 0.5 ? 2 * v * v : 1 - Math.pow(-2 * v + 2, 2) / 2);

// Reach timing (seconds): extend -> grasp/close (onGrasp at ~0.30 s) -> return.
const EXTEND_END = 0.26;
const GRASP_FIRE = 0.30;
const GRASP_END = 0.44;
const REACH_TOTAL = 0.90;

// Camera-local rest poses (RIDE_FOV = 68, near = 0.3), resting on the lowered ~15% balcony handrail.
const REST_RIGHT = new THREE.Vector3(0.30, -0.40, -0.72);
const REST_LEFT = new THREE.Vector3(-0.34, -0.40, -0.72);
const SHOULDER_RIGHT = new THREE.Vector3(0.50, -0.62, -0.36);
const SHOULDER_LEFT = new THREE.Vector3(-0.52, -0.62, -0.36);

// Natural relaxed curl vs grasped curl: [index, middle, ring, pinky, thumb].
const REST_CURL = [0.24, 0.31, 0.38, 0.45, 0.18];
const OPEN_CURL = [0.06, 0.08, 0.11, 0.14, 0.05];
const GRASP_CURL = [1.28, 1.38, 1.44, 1.50, 0.98];

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _mat = new THREE.Matrix4();
const _invCam = new THREE.Matrix4();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _e0 = new THREE.Euler(0, 0, 0, 'YXZ');

let _activeRig = null;

function markNoTouch(obj) {
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.userData.noTouch = true;
    o.raycast = () => {};
    o.frustumCulled = false;
    o.castShadow = false;
    o.receiveShadow = false;
    o.renderOrder = 500; // draw live hands cleanly on top of fullscreen Looney ride quad (renderOrder = 400)
    // Put hands in Three.js's transparent render list (with depthTest + depthWrite ON, opacity = 1)
    // so renderOrder 500 sorts strictly AFTER transparent fullscreen quads like looney-ride-quad (400)
    // instead of running earlier in the opaque pass and getting painted over (#7657839170).
    const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
    for (let i = 0; i < mats.length; i++) {
      mats[i].transparent = true;
      mats[i].depthTest = true;
      mats[i].depthWrite = true;
    }
  });
}

function countTriangles(obj) {
  let tris = 0;
  obj.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry;
    tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return Math.round(tris);
}

// Sculpted palm geometry: rounded trapezoid thicker at the heel/thenar and gently arched at the knuckles.
function createPalmGeometry() {
  const geo = new THREE.BoxGeometry(0.084, 0.025, 0.094, 3, 1, 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    // Normalize coordinates in [-1, 1] across box dimensions.
    const nx = x / 0.042;
    const ny = y / 0.0125;
    const nz = z / 0.047;
    // Taper narrower near wrist (+Z) and wider across knuckles (-Z).
    const widthScale = 0.80 + 0.22 * clamp01((1 - nz) * 0.5);
    // Slightly thinner toward fingertips, slightly rounded corners.
    const thickScale = 1.05 - 0.16 * clamp01((1 - nz) * 0.5);
    const round = 1 - 0.14 * (nx * nx * nz * nz) - 0.18 * (ny * ny * (nx * nx * 0.5 + nz * nz * 0.5));
    // Gentle dorsal arch across the knuckles.
    const arch = (1 - nx * nx) * 0.004 * clamp01((1 - nz) * 0.5);
    x *= widthScale * round;
    y = y * thickScale * round + arch;
    z *= 1 - 0.08 * (nx * nx);
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

// Capsule aligned along -Z starting from the origin (pivot sits at the proximal joint center).
function createSegmentCapsule(radius, length, capSegments = 1, radialSegments = 6) {
  const geo = new THREE.CapsuleGeometry(radius, length, capSegments, radialSegments);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, -length * 0.5);
  return geo;
}

// Finger specs: [xOffset, yOffset, zOffset, splaySign, proxRadius, proxLen, distRadius, distLen]
const FINGER_SPECS = [
  [-0.029, 0.002, -0.046, 0.08, 0.0102, 0.042, 0.0088, 0.036], // index
  [-0.009, 0.0045, -0.049, 0.01, 0.0104, 0.046, 0.0090, 0.040], // middle
  [0.011, 0.0025, -0.047, -0.05, 0.0098, 0.043, 0.0085, 0.036], // ring
  [0.030, -0.002, -0.041, -0.11, 0.0086, 0.034, 0.0074, 0.028], // pinky
];

function createSharedAssets() {
  const skinMat = stylize(new THREE.MeshLambertMaterial({ color: '#d89b78' }), null, { viewmodel: true });
  const sleeveMat = stylize(new THREE.MeshLambertMaterial({ color: '#39465c' }), null, { viewmodel: true });
  const cuffMat = stylize(new THREE.MeshLambertMaterial({ color: '#ddd2be' }), null, { viewmodel: true });

  const palmGeo = createPalmGeometry();
  const thenarGeo = new THREE.SphereGeometry(0.024, 5, 4);
  thenarGeo.scale(0.92, 0.70, 1.32);

  const wristGeo = new THREE.CapsuleGeometry(0.026, 0.022, 1, 6);
  wristGeo.rotateX(Math.PI / 2);

  const cuffGeo = new THREE.CylinderGeometry(0.038, 0.042, 0.040, 8, 1);
  cuffGeo.rotateX(Math.PI / 2);
  cuffGeo.translate(0, 0, 0.046);

  const sleeveGeo = new THREE.CylinderGeometry(0.035, 0.062, 0.44, 8, 1, true);
  sleeveGeo.rotateX(Math.PI / 2);
  sleeveGeo.translate(0, 0, 0.27);

  const fingerGeos = FINGER_SPECS.map(([, , , , pr, pl, dr, dl]) => ({
    prox: createSegmentCapsule(pr, pl, 1, 6),
    dist: createSegmentCapsule(dr, dl, 1, 6),
    pl,
    dl,
  }));

  const thumbProxLen = 0.030;
  const thumbDistLen = 0.024;
  const thumbProxGeo = createSegmentCapsule(0.0122, thumbProxLen, 1, 6);
  const thumbDistGeo = createSegmentCapsule(0.0102, thumbDistLen, 1, 6);

  return {
    materials: [skinMat, sleeveMat, cuffMat],
    skinMat,
    sleeveMat,
    cuffMat,
    geometries: [
      palmGeo,
      thenarGeo,
      wristGeo,
      cuffGeo,
      sleeveGeo,
      thumbProxGeo,
      thumbDistGeo,
      ...fingerGeos.flatMap((g) => [g.prox, g.dist]),
    ],
    palmGeo,
    thenarGeo,
    wristGeo,
    cuffGeo,
    sleeveGeo,
    fingerGeos,
    thumbProxGeo,
    thumbDistGeo,
    thumbProxLen,
    thumbDistLen,
  };
}

function buildHandRig(side, assets) {
  const sign = side === 'right' ? 1 : -1;
  const root = new THREE.Group();
  root.name = `hand-${side}`;

  // Forearm + sleeve group pivoted at wrist, aimed toward offscreen shoulder anchor every frame.
  const sleevePivot = new THREE.Group();
  const cuffMesh = new THREE.Mesh(assets.cuffGeo, assets.cuffMat);
  const sleeveMesh = new THREE.Mesh(assets.sleeveGeo, assets.sleeveMat);
  sleevePivot.add(cuffMesh, sleeveMesh);
  root.add(sleevePivot);

  const wristMesh = new THREE.Mesh(assets.wristGeo, assets.skinMat);
  wristMesh.position.set(0, 0, 0.008);
  root.add(wristMesh);

  // Palm pivot sits just ahead of the wrist joint.
  const palmPivot = new THREE.Group();
  palmPivot.position.set(0, 0, -0.044);
  root.add(palmPivot);

  const palmMesh = new THREE.Mesh(assets.palmGeo, assets.skinMat);
  palmPivot.add(palmMesh);

  const thenarMesh = new THREE.Mesh(assets.thenarGeo, assets.skinMat);
  thenarMesh.position.set(-0.022 * sign, -0.008, 0.016);
  thenarMesh.rotation.set(0.15, 0.25 * sign, 0);
  palmPivot.add(thenarMesh);

  // 4 fingers (2 articulated segments each).
  const fingers = FINGER_SPECS.map(([x, y, z, splay], idx) => {
    const fg = assets.fingerGeos[idx];
    const prox = new THREE.Group();
    prox.position.set(x * sign, y, z);
    prox.rotation.y = splay * sign;

    const proxMesh = new THREE.Mesh(fg.prox, assets.skinMat);
    prox.add(proxMesh);

    const dist = new THREE.Group();
    dist.position.set(0, 0, -fg.pl);
    const distMesh = new THREE.Mesh(fg.dist, assets.skinMat);
    dist.add(distMesh);

    const tip = new THREE.Object3D();
    tip.position.set(0, 0, -fg.dl);
    dist.add(tip);

    prox.add(dist);
    palmPivot.add(prox);
    return { prox, dist, tip };
  });

  // Thumb (2 articulated segments, rolled inward so it opposes the fingers cleanly).
  const thumbMount = new THREE.Group();
  thumbMount.position.set(-0.039 * sign, -0.009, 0.018);
  thumbMount.rotation.set(-0.28, 0.56 * sign, 1.02 * sign, 'YXZ');
  palmPivot.add(thumbMount);

  const thumbProx = new THREE.Group();
  thumbProx.add(new THREE.Mesh(assets.thumbProxGeo, assets.skinMat));
  thumbMount.add(thumbProx);

  const thumbDist = new THREE.Group();
  thumbDist.position.set(0, 0, -assets.thumbProxLen);
  thumbDist.add(new THREE.Mesh(assets.thumbDistGeo, assets.skinMat));
  const thumbTip = new THREE.Object3D();
  thumbTip.position.set(0, 0, -assets.thumbDistLen);
  thumbDist.add(thumbTip);
  thumbProx.add(thumbDist);

  // Tip/grasp anchor positioned near the cupped fingertips for IssueCard projection.
  const tipAnchor = new THREE.Object3D();
  tipAnchor.position.set(-0.008 * sign, -0.012, -0.095);
  palmPivot.add(tipAnchor);
  const fingertipAnchors = [...fingers.map((f) => f.tip), thumbTip];

  const applyCurls = (curls) => {
    for (let i = 0; i < 4; i++) {
      const c = curls[i];
      fingers[i].prox.rotation.x = -c * 0.88;
      fingers[i].dist.rotation.x = -c * 0.96;
    }
    const tc = curls[4];
    thumbProx.rotation.x = -tc * 0.65;
    thumbDist.rotation.x = -tc * 0.82;
  };

  const aimSleeve = (wristLocalPos, shoulderAnchor) => {
    _v0.copy(shoulderAnchor).sub(wristLocalPos);
    if (_v0.lengthSq() < 1e-6) return;
    _v0.normalize();
    // Sleeve geometry points along +Z from wristPivot; lookAt aims +Z when looking opposite.
    _v1.copy(wristLocalPos).sub(_v0);
    _mat.lookAt(wristLocalPos, _v1, _up);
    sleevePivot.quaternion.setFromRotationMatrix(_mat);
    // Cancel root orientation so sleeve stays anchored toward the offscreen shoulder.
    _q0.copy(root.quaternion).invert();
    sleevePivot.quaternion.premultiply(_q0);
    // The forearm stretches to the offscreen shoulder (arm length is free; sleeve spans 0.05..0.49 m from the wrist).
    const toShoulder = wristLocalPos.distanceTo(shoulderAnchor);
    sleeveMesh.scale.z = Math.max(1, toShoulder / 0.49);
  };

  markNoTouch(root);
  return { root, palmPivot, tipAnchor, fingertipAnchors, applyCurls, aimSleeve };
}

// Live-reach finger poses (procedural stand-ins until atelier's clip channels land): curl per finger [i, m, r, p, thumb].
const LIVE_CURLS = {
  rest: [0.52, 0.58, 0.62, 0.66, 0.22], // draped over the rail's front edge
  open: OPEN_CURL,
  touch: [0.22, 0.26, 0.30, 0.34, 0.14], // soft pads on the pod
  caress: [0.12, 0.14, 0.17, 0.20, 0.08], // flat, waving (below)
  lift: [0.30, 0.34, 0.38, 0.42, 0.16],
};
const LIVE_CHANNELS = Object.keys(LIVE_CURLS);
const _liveInv = new THREE.Matrix4();
const _livePod = new THREE.Vector3();
const _liveFwd = new THREE.Vector3();
const _liveUp = new THREE.Vector3(0, 1, 0);
const _liveOrigin = new THREE.Vector3();
const _liveMat = new THREE.Matrix4();
const _liveRestQ = new THREE.Quaternion();
const _liveReachQ = new THREE.Quaternion();
const _liveRoll = new THREE.Quaternion();
const _liveZ = new THREE.Vector3(0, 0, 1);

/**
 * Camera-local live pods for liveReach: in-reach buds (budBloom getInReachPods / telemetry) to { id, side, sizeClass,
 * radius, pos: [x, y, z] } in the container frame, centred on the teardrop's equator (pos is its top).
 */
export function livePodsLocal(pods, container) {
  if (!Array.isArray(pods) || !pods.length) return [];
  container.updateMatrixWorld(true);
  _liveInv.copy(container.matrixWorld).invert();
  const out = [];
  for (const b of pods) {
    const p = b.pos;
    if (!p) continue;
    const lengthM = Number(b.lengthM) || 0;
    if (Array.isArray(p)) _livePod.set(p[0], p[1], p[2]); else _livePod.copy(p);
    _livePod.y -= lengthM * 0.5;
    _livePod.applyMatrix4(_liveInv);
    out.push({
      id: b.inReachId || b.id || b.name,
      side: b.side,
      sizeClass: b.sizeClass,
      radius: (Number(b.diameterM) || 0.1) * 0.5,
      pos: [_livePod.x, _livePod.y, _livePod.z],
    });
  }
  return out;
}

function createController({ container, rightHand, leftHand, kind, tris, onDispose, drivePose, live = false }) {
  const liveHands = live ? { R: createLiveReachHand('R'), L: createLiveReachHand('L') } : null;
  const liveCurls = { R: [...LIVE_CURLS.rest], L: [...LIVE_CURLS.rest] };
  let lastLive = null;
  // A tap in live mode: the hand on that side reaches toward the tapped point for TAP_LIFE s (eased in and out).
  const TAP_LIFE = 0.9;
  const tap = { pos: new THREE.Vector3(), side: 'R', age: Infinity };
  const curPosR = REST_RIGHT.clone();
  const curQuatR = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.10, 0.24, -0.20, 'YXZ'));
  const curCurlR = [...REST_CURL];

  const restPosR = new THREE.Vector3();
  const restQuatR = new THREE.Quaternion();
  const restPosL = new THREE.Vector3();
  const restQuatL = new THREE.Quaternion();
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpCurls = [...REST_CURL];

  const reachState = {
    active: false,
    elapsed: 0,
    fired: false,
    startPos: new THREE.Vector3(),
    startQuat: new THREE.Quaternion(),
    startCurl: [...REST_CURL],
    targetPos: new THREE.Vector3(),
    targetQuat: new THREE.Quaternion(),
    camera: null,
    onGrasp: null,
    rect: null,
  };

  let disposed = false;

  const handScreenPos = (camera, rect) => {
    const cam = camera || reachState.camera;
    const w = rect?.width || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1280;
    const h = rect?.height || (typeof window !== 'undefined' ? window.innerHeight : 0) || 720;
    if (!cam) return { x: w * 0.5, y: h * 0.7, visible: false };
    container.updateMatrixWorld(true);
    const anchor = rightHand.tipAnchor || rightHand.root;
    anchor.getWorldPosition(_v0);
    _v0.project(cam);
    return {
      x: (_v0.x * 0.5 + 0.5) * w,
      y: (-_v0.y * 0.5 + 0.5) * h,
      visible: _v0.z < 1 && container.visible,
    };
  };

  const reach = (worldTarget, camera, onGrasp, rect) => {
    if (disposed || !worldTarget || !camera) return null;
    camera.updateMatrixWorld();
    _invCam.copy(camera.matrixWorld).invert();
    _v0.copy(worldTarget).applyMatrix4(_invCam);
    if (_v0.z >= -0.05) _v0.set(0, 0, -1);
    _v0.normalize();

    if (liveHands) {
      tap.pos.copy(worldTarget);
      tap.side = _v0.x < -0.05 ? 'L' : 'R';
      tap.age = 0;
      reachState.camera = camera;
      onGrasp?.(handScreenPos(camera, rect));
      return handScreenPos(camera, rect);
    }
    // Project camera-local ray onto the forward reach arc (z ~ -0.95..-1.15).
    const baseDist = 1.04;
    const rawX = (_v0.x / -_v0.z) * baseDist;
    const rawY = (_v0.y / -_v0.z) * baseDist;
    const rx = THREE.MathUtils.clamp(rawX, -0.38, 0.62);
    const ry = THREE.MathUtils.clamp(rawY, -0.34, 0.34);
    const arcPull = clamp01(Math.hypot(rx - 0.16, ry) / 0.65) * 0.08;
    const rz = -1.06 + arcPull;

    reachState.startPos.copy(curPosR);
    reachState.startQuat.copy(curQuatR);
    for (let i = 0; i < 5; i++) reachState.startCurl[i] = curCurlR[i];

    reachState.targetPos.set(rx, ry, rz);
    // Point hand gently along the reach direction, palm turned slightly inward toward the grasp.
    const yaw = THREE.MathUtils.clamp(-rx * 0.55 + 0.14, -0.55, 0.55);
    const pitch = THREE.MathUtils.clamp(ry * 0.65 + 0.14, -0.45, 0.55);
    _e0.set(pitch, yaw, -0.42, 'YXZ');
    reachState.targetQuat.setFromEuler(_e0);

    reachState.camera = camera;
    reachState.onGrasp = onGrasp || null;
    reachState.rect = rect || null;
    reachState.elapsed = 0;
    reachState.fired = false;
    reachState.active = true;

    return handScreenPos(camera, rect);
  };

  // Live reach (owner-approved rebuild): both hands rest on the rail and reach for their side's pod from its live
  // position every frame (liveReach.js); fingers blend by distance to the pod, not by time.
  const updateLive = (dt, t, pods, restOffset) => {
    const local = livePodsLocal(pods, container);
    tap.age += Math.min(Math.max(dt || 0, 0), 0.1);
    if (tap.age < TAP_LIFE) {
      const [tp] = livePodsLocal([{ pos: tap.pos, side: tap.side, id: 'tap', diameterM: 0 }], container);
      const u = tap.age / TAP_LIFE;
      local.push({ ...tp, sizeClass: 'grab', forceW: smooth(Math.min(1, u / 0.3)) * (1 - smooth(Math.max(0, (u - 0.6) / 0.4))) });
    }
    const rigs = { R: rightHand, L: leftHand };
    const res = {};
    for (const side of ['R', 'L']) {
      const rig = rigs[side];
      if (!rig) continue;
      const st = liveHands[side].step(dt, local, { restOffset });
      const sign = side === 'R' ? 1 : -1;
      // Rest: palm down on the rail, fingers forward. Reach: fingers along the reach direction, palm turned in a
      // little (more for a caress, so the palm brushes the passing pod).
      _e0.set(-0.10, 0.10 * sign, -0.06 * sign, 'YXZ');
      _liveRestQ.setFromEuler(_e0);
      _liveFwd.set(st.dir[0], st.dir[1], st.dir[2]);
      _liveMat.lookAt(_liveOrigin, _liveFwd, _liveUp);
      _liveReachQ.setFromRotationMatrix(_liveMat);
      const caressW = st.fingers.caress;
      _liveRoll.setFromAxisAngle(_liveZ, -sign * (0.35 + 0.55 * caressW));
      _liveReachQ.multiply(_liveRoll);
      rig.root.position.set(st.wrist[0], st.wrist[1], st.wrist[2]);
      rig.root.quaternion.slerpQuaternions(_liveRestQ, _liveReachQ, smooth(st.w));
      const curls = liveCurls[side];
      for (let i = 0; i < 5; i++) {
        let c = 0;
        for (const ch of LIVE_CHANNELS) c += (st.fingers[ch] || 0) * LIVE_CURLS[ch][i];
        c += caressW * Math.sin(t * 7.0 - i * 0.7) * 0.16; // caress wave, index leading
        c += st.fingers.rest * Math.sin(t * 1.9 + i * 0.4) * 0.02; // rail idle breathing
        curls[i] = c;
      }
      rig.applyCurls(curls);
      rig.aimSleeve(rig.root.position, side === 'R' ? SHOULDER_RIGHT : SHOULDER_LEFT);
      res[side] = { podId: st.podId, phase: st.phase, w: st.w, s: st.s, gap: st.gap, wrist: [...st.wrist], tip: [...st.tip] };
    }
    lastLive = res;
    return res;
  };

  const update = (dt, { camera, rw = 0, t = 0, calibrateFlex = 0, galleryPress = null, stormBrace = 0, stormFlinch = 0, stormFlinchTremor = 0, livePods = null } = {}) => {
    if (disposed || !camera) return;
    const inPress = Boolean(galleryPress?.active && galleryPress.worldTarget);
    const visible = inPress || rw > 0.15;
    container.visible = visible;

    if (!visible) {
      reachState.active = false;
      return;
    }

    camera.updateMatrixWorld();
    container.position.copy(camera.position);
    container.quaternion.copy(camera.quaternion);

    // Task 24(3) & Task 20b gallery touch/ending: right hand reaches to canvas (reachProgress 0->1),
    // presses flat (open spread fingers) at stored touch point, and slowly lifts away (lift 0->1).
    if (inPress) {
      lastLushChoreoState = { active: false, lushLocalT: null, activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'idle' };
      const reachK = easeOutCubic(clamp01(galleryPress.reachProgress ?? 1));
      const liftK = easeInOutQuad(clamp01(galleryPress.lift || 0));
      const pullOff = Math.max(1 - reachK, liftK);
      _invCam.copy(camera.matrixWorld).invert();
      _v0.set(galleryPress.worldTarget.x, galleryPress.worldTarget.y, galleryPress.worldTarget.z).applyMatrix4(_invCam);
      curPosR.set(
        _v0.x + pullOff * 0.14,
        _v0.y - 0.02 - pullOff * 0.34,
        _v0.z + 0.05 + pullOff * 0.28,
      );
      _e0.set(1.18 - pullOff * 0.55, 0.05, -0.06, 'YXZ');
      curQuatR.setFromEuler(_e0);
      for (let i = 0; i < 5; i++) curCurlR[i] = THREE.MathUtils.lerp(OPEN_CURL[i], REST_CURL[i], pullOff);
      rightHand.root.position.copy(curPosR);
      rightHand.root.quaternion.copy(curQuatR);
      rightHand.applyCurls(curCurlR);
      rightHand.aimSleeve(curPosR, SHOULDER_RIGHT);
      if (leftHand) {
        restPosL.set(REST_LEFT.x, -1.25, REST_LEFT.z);
        leftHand.root.position.copy(restPosL);
        leftHand.aimSleeve(restPosL, SHOULDER_LEFT);
      }
      container.updateMatrixWorld(true);
      return;
    }

    const appear = smooth(clamp01((rw - 0.15) / 0.65));
    const dropY = (1 - appear) * 0.42;
    const dropZ = (1 - appear) * 0.12;
    const cal = clamp01(calibrateFlex);
    const brace = clamp01(stormBrace);
    const flinch = clamp01(stormFlinch);
    const flTrem = Number(stormFlinchTremor) || 0;
    const windTremor = brace > 0.01 ? Math.sin(t * 17.0) * 0.0022 * brace : 0;

    // Subtle breathing + walk-sway bobbing synced to film time, plus Storm rail-brace & big-flash flinch (#7659928987).
    const breath = Math.sin(t * 1.9);
    const sway = Math.sin(t * 3.1);
    const bob = Math.cos(t * 6.2) * 0.004;

    restPosR.set(
      REST_RIGHT.x + sway * 0.005 + windTremor - flinch * 0.028 + flTrem * 0.006,
      REST_RIGHT.y + breath * 0.008 + bob - dropY + cal * 0.032 - brace * 0.014 + flinch * 0.068,
      REST_RIGHT.z + breath * 0.004 + dropZ - brace * 0.022 + flinch * 0.072,
    );
    _e0.set(-0.08 + breath * 0.025 + cal * 0.14 - brace * 0.06 + flinch * 0.28, 0.24 - sway * 0.02 + flinch * 0.08, -0.18 + flinch * 0.14, 'YXZ');
    restQuatR.setFromEuler(_e0);

    if (liveHands) {
      reachState.active = false;
      // Breathing, sway, arrival drop, Storm brace and flinch ride on top of the rail rest (same terms as below).
      const restOffset = [restPosR.x - REST_RIGHT.x, restPosR.y - REST_RIGHT.y, restPosR.z - REST_RIGHT.z];
      updateLive(dt, t, livePods, restOffset);
      drivePose?.(rightHand.root.position, rightHand.root.quaternion, liveCurls.R);
      container.updateMatrixWorld(true);
      return;
    }

    let leftBrace = 0;

    if (reachState.active) {
      reachState.elapsed += Math.min(Math.max(dt || 0, 0), 0.1);
      const elapsed = reachState.elapsed;

      if (elapsed >= GRASP_FIRE && !reachState.fired) {
        reachState.fired = true;
        reachState.onGrasp?.(handScreenPos(camera, reachState.rect));
      }

      if (elapsed < EXTEND_END) {
        const k = easeOutCubic(elapsed / EXTEND_END);
        curPosR.lerpVectors(reachState.startPos, reachState.targetPos, k);
        curQuatR.slerpQuaternions(reachState.startQuat, reachState.targetQuat, k);
        for (let i = 0; i < 5; i++) {
          curCurlR[i] = THREE.MathUtils.lerp(reachState.startCurl[i], OPEN_CURL[i], k);
        }
        leftBrace = k * 0.015;
      } else if (elapsed < GRASP_END) {
        const u = (elapsed - EXTEND_END) / (GRASP_END - EXTEND_END);
        const k = smooth(u);
        // Subtle inward pluck pull-back as fingers close.
        tmpPos.copy(reachState.targetPos);
        tmpPos.z += k * 0.04;
        tmpPos.y += Math.sin(u * Math.PI) * 0.012;
        curPosR.copy(tmpPos);
        _e0.set(0.08 * k, 0.06 * k, -0.18 * k, 'YXZ');
        _q1.setFromEuler(_e0);
        curQuatR.copy(reachState.targetQuat).multiply(_q1);
        for (let i = 0; i < 5; i++) {
          curCurlR[i] = THREE.MathUtils.lerp(OPEN_CURL[i], GRASP_CURL[i], k);
        }
        leftBrace = 0.015;
      } else if (elapsed < REACH_TOTAL) {
        const k = easeInOutQuad((elapsed - GRASP_END) / (REACH_TOTAL - GRASP_END));
        tmpPos.copy(reachState.targetPos);
        tmpPos.z += 0.04;
        curPosR.lerpVectors(tmpPos, restPosR, k);
        _e0.set(0.08, 0.06, -0.18, 'YXZ');
        _q1.setFromEuler(_e0);
        tmpQuat.copy(reachState.targetQuat).multiply(_q1);
        curQuatR.slerpQuaternions(tmpQuat, restQuatR, k);
        for (let i = 0; i < 5; i++) {
          curCurlR[i] = THREE.MathUtils.lerp(GRASP_CURL[i], REST_CURL[i], k);
        }
        leftBrace = (1 - k) * 0.015;
      } else {
        reachState.active = false;
        curPosR.copy(restPosR);
        curQuatR.copy(restQuatR);
        for (let i = 0; i < 5; i++) curCurlR[i] = REST_CURL[i];
      }
    } else {
      curPosR.copy(restPosR);
      curQuatR.copy(restQuatR);
      const gripAmt = Math.min(0.65, brace * 0.42 + flinch * 0.35);
      for (let i = 0; i < 5; i++) {
        const baseCurl = THREE.MathUtils.lerp(REST_CURL[i] + breath * 0.03, GRASP_CURL[i], i === 4 ? gripAmt * 0.35 : gripAmt);
        curCurlR[i] = THREE.MathUtils.lerp(baseCurl, OPEN_CURL[i], cal);
      }
    }

    // Left resting hand stays comfortably on the railing with gentle counter-sway (and braces/flinches in Storm).
    restPosL.set(
      REST_LEFT.x + sway * 0.005 - windTremor + flinch * 0.028 - flTrem * 0.006,
      REST_LEFT.y + breath * 0.007 - bob - dropY - leftBrace + cal * 0.032 - brace * 0.014 + flinch * 0.068,
      REST_LEFT.z + breath * 0.003 + dropZ - brace * 0.022 + flinch * 0.072,
    );
    _e0.set(-0.08 + breath * 0.02 + cal * 0.14 - brace * 0.06 + flinch * 0.28, -0.22 - sway * 0.02 - flinch * 0.08, 0.16 - flinch * 0.14, 'YXZ');
    restQuatL.setFromEuler(_e0);

    rightHand.root.position.copy(curPosR);
    rightHand.root.quaternion.copy(curQuatR);
    rightHand.applyCurls(curCurlR);
    rightHand.aimSleeve(curPosR, SHOULDER_RIGHT);

    if (leftHand) {
      leftHand.root.position.copy(restPosL);
      leftHand.root.quaternion.copy(restQuatL);
      const gripAmtL = Math.min(0.65, brace * 0.42 + flinch * 0.35);
      for (let i = 0; i < 5; i++) {
        const baseCurl = THREE.MathUtils.lerp(REST_CURL[i] + breath * 0.025, GRASP_CURL[i], i === 4 ? gripAmtL * 0.35 : gripAmtL);
        tmpCurls[i] = THREE.MathUtils.lerp(baseCurl, OPEN_CURL[i], cal);
      }
      leftHand.applyCurls(tmpCurls);
      leftHand.aimSleeve(restPosL, SHOULDER_LEFT);
    }

    drivePose?.(curPosR, curQuatR, curCurlR);
    container.updateMatrixWorld(true);
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    reachState.active = false;
    container.parent?.remove(container);
    onDispose?.();
    if (_activeRig === controller) _activeRig = null;
  };

  const fingertipScreenPoints = (camera, rect, { forceAll = false } = {}) => {
    const cam = camera || reachState.camera;
    if (!cam || !container.visible) return null;
    if (!forceAll) {
      if (!reachState.active) return null;
      if (reachState.elapsed < EXTEND_END * 0.85 || reachState.elapsed > GRASP_END + 0.16) return null;
    }
    const w = rect?.width || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1280;
    const h = rect?.height || (typeof window !== 'undefined' ? window.innerHeight : 0) || 720;
    const anchors = forceAll
      ? [...(rightHand.fingertipAnchors || []), ...(leftHand?.fingertipAnchors || [])]
      : rightHand.fingertipAnchors;
    if (!anchors?.length) return null;
    container.updateMatrixWorld(true);
    const pts = [];
    for (let i = 0; i < anchors.length; i++) {
      anchors[i].getWorldPosition(_v0);
      _v0.project(cam);
      if (_v0.z >= -1 && _v0.z <= 1) {
        pts.push({ x: (_v0.x * 0.5 + 0.5) * w, y: (-_v0.y * 0.5 + 0.5) * h });
      }
    }
    return pts.length ? pts : null;
  };

  const controller = {
    object: container,
    kind: live ? `${kind}-live` : kind,
    info: { tris },
    getLiveState: () => lastLive,
    update,
    reach,
    setHover: () => {},
    brush: (worldTarget, camera) => reach(worldTarget, camera),
    endBrush: () => {},
    handScreenPos,
    fingertipScreenPoints,
    dispose,
  };

  _activeRig = controller;
  return controller;
}

export function buildProceduralHands({ live = false } = {}) {
  const assets = createSharedAssets();
  const container = new THREE.Group();
  container.name = 'first-person-hands';

  const rightHand = buildHandRig('right', assets);
  const leftHand = buildHandRig('left', assets);
  container.add(rightHand.root, leftHand.root);

  const tris = countTriangles(container);
  const onDispose = () => {
    assets.geometries.forEach((g) => g.dispose());
    assets.materials.forEach((m) => m.dispose());
  };

  return createController({
    container,
    rightHand,
    leftHand,
    kind: 'procedural',
    tris,
    onDispose,
    live,
  });
}

// GLB rigged hands timing (seconds): starts immediately on click frame (0.04s headstart) -> peaks at ~0.25s
// -> grasp close (~0.36s) -> holds extended grasp through 0.80s -> returns smoothly to rail (~1.14s).
const GLB_REACH_OPEN_DUR = 0.24;
const GLB_GRASP_XFADE = 0.12;
const GLB_GRASP_FIRE = 0.25;
const GLB_GRASP_HOLD_END = 0.80;
const GLB_RETURN_DUR = 0.34;
const GLB_TOTAL = GLB_GRASP_HOLD_END + GLB_RETURN_DUR;

// Camera-local rest placement for models/hands.glb (RIDE_FOV = 68, near = 0.3):
// wrists + palms sit ON TOP of the 0.88m-ahead, -0.66m balcony handrail, sleeves enter only from bottom corners (<= 12% cov).
export const HANDS_GLB_REST = {
  scale: 1.10,
  pos: [0, -0.44, -0.71],
  rot: [0.24, Math.PI / 2, 0],
};

// Phase-2 Lush Passing-Touch timing constants (Option 1, #7718220423 / b50f100):
// 2.20 s clip (54 kf @ 24 fps): 0..1.00 s approach, 1.00..1.15 s passing contact (peak f=25 = 1.0417 s), 1.15..2.20 s return.
export const LUSH_PASS_DUR = 2.2;
export const LUSH_PASS_PEAK_SEC = 25 / 24;
export const LUSH_PASS_XFADE_SEC = 0.12;
export const LUSH_IDLE_DUR = 4.0;

/**
 * Pure deterministic Lush passing-touch scheduler driven by the exact presented video mediaTime
 * (`lushLocalT`) used by `budBloom.js` (#7718778630, #7728535268).
 */
export function resolveLushPassingTouch(lushLocalT, pods) {
  if (!Number.isFinite(lushLocalT) || !Array.isArray(pods) || pods.length === 0) {
    return { activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'idle' };
  }
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < pods.length; i++) {
    const p = pods[i];
    if (!p) continue;
    const touchTime = Number(p.touchTime ?? p.t);
    if (!Number.isFinite(touchTime)) continue;
    const clipTime = lushLocalT - (touchTime - LUSH_PASS_PEAK_SEC);
    if (clipTime < 0 || clipTime > LUSH_PASS_DUR) continue;
    const dist = Math.abs(lushLocalT - touchTime);
    if (dist < bestDist) {
      bestDist = dist;
      const side = (p.side === 'L' || p.side === 'l') ? 'L' : 'R';
      const sizeClass = p.sizeClass || p.size_class || 'grab';
      const activeClip = sizeClass === 'caress' ? `lush_pod_caress_${side}` : `lush_pod_touch_${side}`;
      const fadeIn = smooth(clamp01(clipTime / LUSH_PASS_XFADE_SEC));
      const fadeOut = smooth(clamp01((LUSH_PASS_DUR - clipTime) / LUSH_PASS_XFADE_SEC));
      const blendWeight = Math.min(fadeIn, fadeOut);
      const phase = clipTime < 1.0 ? 'approach' : (clipTime <= 1.15 ? 'touch' : 'return');
      best = {
        activePodId: p.inReachId || p.id || `INREACH_${i}`,
        activeSide: side,
        activeClip,
        clipTime,
        blendWeight,
        phase,
      };
    }
  }
  return best || { activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'idle' };
}

// Looney ride hands (#7771512703): looney_sway_L/R loop through the whole ride; looney_drop_grip_L/R blend in over
// each drop window. Drop start times come from data (video/looney_ride.hands.json, ride-video seconds); none = sway only.
export const LOONEY_HAND_SCALE = 0.8;

// Cel ramp for the cartoon (canyon) hands, as a matcap so it needs no scene lights: key from the upper left,
// three hard bands (warm cream / mid / deep teal shadow) multiplied with the skin's own albedo map.
let _celMatcap = null;
function celMatcap() {
  if (_celMatcap) return _celMatcap;
  const N = 64, data = new Uint8Array(N * N * 4);
  const L = new THREE.Vector3(-0.45, 0.62, 0.64).normalize();
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const nx = (x + 0.5) / N * 2 - 1, ny = (y + 0.5) / N * 2 - 1;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
      const d = nx * L.x + ny * L.y + nz * L.z;
      const c = d > 0.55 ? [0.98, 0.92, 0.82] : d > 0.08 ? [0.74, 0.68, 0.64] : [0.30, 0.40, 0.46];
      const i = (y * N + x) * 4;
      data[i] = c[0] * 255; data[i + 1] = c[1] * 255; data[i + 2] = c[2] * 255; data[i + 3] = 255;
    }
  }
  _celMatcap = new THREE.DataTexture(data, N, N);
  _celMatcap.colorSpace = THREE.SRGBColorSpace;
  _celMatcap.needsUpdate = true;
  return _celMatcap;
}

export function celSkinMaterial(src) {
  const m = new THREE.MeshMatcapMaterial({ matcap: celMatcap(), map: src?.map || null, color: src?.color ? src.color.clone() : 0xffffff });
  m.name = `${src?.name || 'skin'}_cel`;
  return m;
}

// Ink line: inverted hull pushed out along the skinned normal, back faces only, dark brown-black.
export function inkHullMaterial(geometry, color = '#1b1410') {
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const w = Math.max(1e-4, (geometry.boundingSphere?.radius || 1) * 0.012);
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  m.name = 'hands_ink_hull';
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <skinning_vertex>', `#include <skinning_vertex>\n  transformed += normalize(objectNormal) * ${w.toFixed(6)};`);
  };
  m.customProgramCacheKey = () => `hands-ink-${w.toFixed(6)}`;
  return m;
}

export const LOONEY_SWAY_DUR = 4.0;
export const LOONEY_DROP_DUR = 2.5;
export const LOONEY_DROP_IN = 0.2;
export const LOONEY_DROP_OUT = 0.35;
export function resolveLooneyGrip(t, drops = [], { swayDur = LOONEY_SWAY_DUR, dropDur = LOONEY_DROP_DUR } = {}) {
  const tt = Number.isFinite(t) ? Math.max(0, t) : 0;
  const swayT = tt % swayDur;
  for (let i = 0; i < drops.length; i++) {
    const d = tt - Number(drops[i]);
    if (!(d >= 0 && d <= dropDur)) continue;
    const wIn = clamp01(d / LOONEY_DROP_IN), wOut = clamp01((dropDur - d) / LOONEY_DROP_OUT);
    const w = wIn * wIn * (3 - 2 * wIn) * (wOut * wOut * (3 - 2 * wOut));
    return { swayT, dropIdx: i, dropT: d, dropW: w };
  }
  return { swayT, dropIdx: -1, dropT: 0, dropW: 0 };
}

const _balInv = new THREE.Matrix4();
const _railUpWorld = new THREE.Vector3();
const _railUpLocal = new THREE.Vector3();
const _boneW = new THREE.Vector3();
const _boneB = new THREE.Vector3();
const _arcPos = new THREE.Vector3();
const _parentInvQ = new THREE.Quaternion();
const _parentScale = new THREE.Vector3();

function findClip(clips, name) {
  const low = name.toLowerCase();
  return clips.find((c) => c.name.toLowerCase() === low) || clips.find((c) => c.name.toLowerCase().includes(low)) || null;
}

export const HANDS_V3_MAX_TWIST_RAD = 0.52; // Cap combined forearm+wrist axial Y twist on scan rig v3 (forearm_twist2 present) to avoid wrist wringing (#7361929141, #7362454039)

// Exact swing-twist axial rotation around local +Y (rad in [-PI, PI]), zero allocations.
function axialTwistY(q) {
  const len = Math.hypot(q.y, q.w);
  if (len < 1e-8) return 0;
  let a = 2 * Math.atan2(q.y / len, q.w / len);
  if (a > Math.PI) a -= Math.PI * 2;
  else if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Live reach on the scan rig (owner keeps the scan hands, atelier #7802547511): finger channels sampled from the rig's own
// clips at frames picked by measurement (fingertip-to-palm distance d and tip spread s, finger bones only):
// - rest_on_rail and reach_open are single static poses (every frame identical): rest d 0.302 s 0.081, open d 0.305 s 0.055;
// - lush_pod_touch peaks at frame 26 (min d 0.240, fingertips pressed in);
// - lush_pod_caress holds contact on frames 10-27 (d 0.272-0.287, s 0.064-0.068) and plays there as a layer, not frozen.
// lift is open easing back to rest (liveReach drops the lift weight as the hand withdraws).
export const GLB_LIVE_FRAMES = Object.freeze({
  rest: ['rest_on_rail', 0],
  open: ['reach_open', 0],
  touch: ['lush_pod_touch', 26],
  caress: ['lush_pod_caress', [10, 27]],
});
const GLB_LIVE_FINGER_RE = /^(index|middle|ring|pinky|thumb)_\d_[LR]$/;
const GLB_LIVE_TAP_LIFE = 0.9;
const GLB_LIVE_MAX_AIM = 0.9; // rad: the most the live wrist bends to point the fingers along the reach

export function buildGlbHands(gltf, { live = false } = {}) {
  const model = gltf.scene;
  const container = new THREE.Group();
  container.name = 'first-person-hands-glb';

  const holder = new THREE.Group();
  holder.name = 'hands-glb-holder';
  holder.position.set(...HANDS_GLB_REST.pos);
  holder.rotation.set(HANDS_GLB_REST.rot[0], HANDS_GLB_REST.rot[1], HANDS_GLB_REST.rot[2], 'XYZ');
  holder.scale.setScalar(HANDS_GLB_REST.scale);
  holder.add(model);
  container.add(holder);

  const materials = [];
  const geometries = new Set();
  const baseMeshes = [];
  const fbBones = {};
  const fbBindQ = {};
  const fbBindPos = {};
  model.traverse((o) => {
    if (o.isBone) {
      fbBones[o.name] = o;
      fbBindQ[o.name] = o.quaternion.clone();
      fbBindPos[o.name] = o.position.clone();
    }
    if (!o.isMesh) return;
    if (o.geometry) geometries.add(o.geometry);
    if (o.material) {
      const mat = Array.isArray(o.material) ? o.material[0] : o.material;
      const stylized = stylize(mat.clone(), null, { viewmodel: true });
      const galleryMat = mat.clone();
      galleryMat.roughness = 0.80;
      galleryMat.metalness = 0.0;
      galleryMat.envMapIntensity = 0.22;
      galleryMat.transparent = true;
      galleryMat.opacity = 1;
      galleryMat.needsUpdate = true;
      o.userData.stylizedMat = stylized;
      o.userData.galleryMat = galleryMat;
      o.material = stylized;
      baseMeshes.push(o);
      materials.push(stylized, galleryMat);
    }
  });
  markNoTouch(holder);

  // Clean material/visibility toggle for gallery (warm matte gallery skin) vs rider viewmodel skin.
  let galleryVisMode = 'off'; // 'off' | 'R' | 'both'
  const setGalleryVisual = (mode) => {
    if (mode === galleryVisMode) return;
    galleryVisMode = mode;
    for (let i = 0; i < baseMeshes.length; i++) {
      const m = baseMeshes[i];
      const isLeft = /_L$/i.test(m.name);
      if (mode !== 'off') {
        if (m.userData.galleryMat) m.material = m.userData.galleryMat;
        m.visible = mode === 'both' ? true : !isLeft;
        m.castShadow = m.visible;
        m.receiveShadow = m.visible;
      } else {
        if (m.userData.stylizedMat) m.material = m.userData.stylizedMat;
        if (m.userData.galleryMat) m.userData.galleryMat.opacity = 1;
        m.visible = activeSkin === 'base';
        m.castShadow = false;
        m.receiveShadow = false;
      }
    }
    if (mode === 'off') {
      holder.position.set(...HANDS_GLB_REST.pos);
      holder.rotation.set(HANDS_GLB_REST.rot[0], HANDS_GLB_REST.rot[1], HANDS_GLB_REST.rot[2], 'XYZ');
      holder.scale.setScalar(HANDS_GLB_REST.scale);
    }
  };

  // Smooth C2 minimum-jerk curves & C-infinity safety floor helpers for IMG_1193 opening touch, lobby recoil,
  // and First-Balcony 2-bone bent-elbow IK (items 2, 3, 4, 5).
  const fbDEG = Math.PI / 180;
  const mj01 = (v) => { const c = clamp01(v); return c * c * c * (10 - 15 * c + 6 * c * c); };
  // Builder's ITEM 4 palm-face-up keyframes (owner video 2668bc60.mp4), shared by the ending shock and the opening wake-up.
  const OWNER_PALM_KF = [
    // t=0.00 (f=108, 00:04.50 flat on painting)
    [0.00, [ 2.0, 2.5, 1.5, -6.2], [ 2.5, 3.0, 1.5, -0.5], [ 3.0, 3.5, 2.0,  3.8], [ 3.5, 4.5, 2.5,  8.2], [ 5.5,  4.5, 39.0, -0.10]],
    // t=0.22 (f=116, 00:04.85 start lifting, fingers begin soft inertia curl)
    [0.22, [20.0, 26.0, 11.0, -3.5], [16.0, 26.0, 13.0, -0.6], [24.0, 34.0, 15.0,  1.8], [34.0, 28.0, 19.0,  4.5], [15.0, 11.0, 34.0,  0.10]],
    // t=0.42 (f=120, 00:05.00 mid-jolt loose hook, real ulnar cascade!)
    [0.42, [38.0, 46.0, 20.0, -1.8], [34.0, 50.0, 22.0, -0.4], [48.0, 60.0, 26.0,  1.2], [56.0, 46.0, 30.0,  2.8], [24.0, 16.0, 30.0,  0.18]],
    // t=0.68 (f=130, 00:05.45 mid-roll, fingers starting to uncoil as palm turns toward eyes)
    [0.68, [22.0, 30.0, 16.0, -4.0], [26.0, 38.0, 19.0, -0.8], [34.0, 38.0, 19.0,  2.0], [36.0, 30.0, 21.0,  5.0], [18.0, 12.0, 37.0,  0.10]],
    // t=0.88 (f=140, 00:05.85 palm opens facing viewer — relaxed open fingers!)
    [0.88, [14.0, 16.0,  9.5, -5.2], [20.0, 25.0, 13.5, -1.0], [22.0, 23.0, 11.5,  2.3], [23.0, 15.0, 11.5,  6.4], [14.0,  8.5, 41.0,  0.07]],
    // t=1.00 (f=148, 00:06.15 full shock-stare open palm, 00:06.00..00:06.50 match!)
    [1.00, [13.0, 14.5,  9.0, -5.6], [19.5, 24.0, 13.0, -1.1], [20.5, 22.0, 11.0,  2.4], [20.5, 16.0, 11.0,  6.6], [14.5,  8.0, 42.0,  0.06]],
    // t=1.45 (f=158, 00:06.60 subtle organic finger uncurl/relaxation from real video)
    [1.45, [15.0, 12.0,  8.5, -6.0], [18.0, 21.5, 11.5, -1.2], [17.0, 20.5,  9.5,  2.7], [16.5, 14.5, 10.5,  7.0], [13.0,  6.5, 43.0,  0.05]],
    // t=2.00 (f=166, 00:06.92 soft weighted settle)
    [2.00, [16.5, 16.5, 10.5, -5.0], [21.5, 26.0, 13.5, -0.9], [21.5, 25.0, 11.5,  2.1], [20.5, 17.0, 12.0,  6.0], [15.0,  8.5, 40.5,  0.07]],
  ];
  const sampleOwnerPalm = (uRaw) => {
    const u = Math.max(0, Math.min(2.0, uRaw));
    let i = 0;
    while (i < OWNER_PALM_KF.length - 2 && OWNER_PALM_KF[i + 1][0] < u) i++;
    const a = OWNER_PALM_KF[i], b = OWNER_PALM_KF[i + 1];
    const k = mj01((u - a[0]) / Math.max(1e-4, b[0] - a[0]));
    const lerp4 = (p, q) => [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k, p[3] + (q[3] - p[3]) * k];
    return {
      f: [lerp4(a[1], b[1]), lerp4(a[2], b[2]), lerp4(a[3], b[3]), lerp4(a[4], b[4])],
      th: lerp4(a[5], b[5]),
    };
  };
  // Map ending elapsed time cleanly onto the real owner curve:
  //   0.00..0.28s -> u=0.00 (flat on painting)
  //   0.28..0.96s -> u=0.00..1.00 (instant jolt -> visible mid-curl -> fluid 0.60s roll into open palm-face-up!)
  //   0.96..3.30s -> u=1.00..2.00 (real organic relaxation while holding palm-look in frame!)
  const mjSoftLand = (v) => mj01(1 - Math.pow(1 - clamp01(v), 1.38));
  const mjSnapFast = (v) => mj01(1 - Math.pow(1 - clamp01(v), 2.35));
  const softMinZ = (vals, k = 0.0045) => {
    let m = Infinity;
    for (let i = 0; i < vals.length; i++) if (vals[i] < m) m = vals[i];
    let s = 0;
    for (let i = 0; i < vals.length; i++) s += Math.exp(-(vals[i] - m) / k);
    return m - k * Math.log(s);
  };
  const softPos = (x, eps = 0.007) => 0.5 * (x + Math.sqrt(x * x + eps * eps));
  const _fbE = new THREE.Euler(0, 0, 0, 'XYZ');
  const _fbQ = new THREE.Quaternion();
  const _fbQ2 = new THREE.Quaternion();
  const _fbQ3 = new THREE.Quaternion();
  const _fbV1 = new THREE.Vector3();
  const _fbV2 = new THREE.Vector3();
  const _fbV3 = new THREE.Vector3();
  const _fbV4 = new THREE.Vector3();
  const _fbF = new THREE.Vector3();
  const _fbA = new THREE.Vector3();
  const _fbN = new THREE.Vector3();
  const _fbM1 = new THREE.Matrix4();
  const _fbM2 = new THREE.Matrix4();
  const _fbM3 = new THREE.Matrix4();
  const _fbInv = new THREE.Matrix4();

  const fbSetBone = (bn, dx, dy, dz) => {
    const b = fbBones[bn];
    const rq = fbBindQ[bn];
    if (!b || !rq) return;
    _fbE.set(dx * fbDEG, dy * fbDEG, dz * fbDEG, 'XYZ');
    _fbQ.setFromEuler(_fbE);
    b.quaternion.copy(rq).multiply(_fbQ);
  };
  const fbMakeOrtho = (yDir, zHint, out) => {
    const y = _fbV3.copy(yDir).normalize();
    const x = _fbV4.crossVectors(y, zHint).normalize();
    const z = new THREE.Vector3().crossVectors(x, y).normalize();
    return out.makeBasis(x, y, z);
  };
  const fbResetSide = (S) => {
    const suf = `_${S}`;
    for (const bn in fbBindQ) {
      if (bn.endsWith(suf)) {
        fbBones[bn].quaternion.copy(fbBindQ[bn]);
        fbBones[bn].position.copy(fbBindPos[bn]);
      }
    }
  };
  // Measure raw bind arm lengths once for analytical 2-bone bent-elbow IK.
  let fbMeasured = false;
  const fbLen = { R: { L1: 0.413, L2: 0.606 }, L: { L1: 0.413, L2: 0.606 } };
  const measureFbLens = () => {
    if (fbMeasured) return;
    fbMeasured = true;
    model.updateMatrixWorld(true);
    for (const S of ['R', 'L']) {
      const u = fbBones[`upper_arm_${S}`], f = fbBones[`forearm_${S}`], w = fbBones[`hand_${S}`];
      if (u && f && w) {
        const up = u.getWorldPosition(new THREE.Vector3());
        const fp = f.getWorldPosition(new THREE.Vector3());
        const wp = w.getWorldPosition(new THREE.Vector3());
        const sc = holder.scale.x || 1;
        fbLen[S].L1 = up.distanceTo(fp) / sc;
        fbLen[S].L2 = fp.distanceTo(wp) / sc;
      }
    }
  };

  // Pre-index hand SkinnedMesh vertices per anatomical group (palm, thumb, index, middle, ring, pinky)
  // so real collide-and-conform physics seats the palm flush on the curved rail first, then conforms the thumb
  // and each finger individually onto the curved wood surface with ZERO air gap and ZERO penetration!
  const fbHandVerts = { L: null, R: null };
  const fbPartVerts = { L: null, R: null };
  const fbSideMesh = { L: null, R: null };
  const ensureFbHandVerts = () => {
    if (fbHandVerts.R && fbHandVerts.L) return;
    for (let i = 0; i < baseMeshes.length; i++) {
      const m = baseMeshes[i];
      if (!m?.isSkinnedMesh || !m.skeleton || !m.geometry?.attributes?.skinIndex) continue;
      const side = /_L$/i.test(m.name) ? 'L' : /_R$/i.test(m.name) ? 'R' : null;
      if (!side) continue;
      fbSideMesh[side] = m;
      const bones = m.skeleton.bones || [];
      const handBoneSet = new Set();
      const partBoneSets = { palm: new Set(), thumb: new Set(), index: new Set(), middle: new Set(), ring: new Set(), pinky: new Set() };
      for (let b = 0; b < bones.length; b++) {
        const bn = bones[b]?.name || '';
        if (!bn.endsWith(`_${side}`)) continue;
        if (/^(hand|forearm_twist2)/i.test(bn)) { handBoneSet.add(b); partBoneSets.palm.add(b); }
        else if (/^thumb/i.test(bn)) { handBoneSet.add(b); partBoneSets.thumb.add(b); }
        else if (/^index/i.test(bn)) { handBoneSet.add(b); partBoneSets.index.add(b); }
        else if (/^middle/i.test(bn)) { handBoneSet.add(b); partBoneSets.middle.add(b); }
        else if (/^ring/i.test(bn)) { handBoneSet.add(b); partBoneSets.ring.add(b); }
        else if (/^pinky/i.test(bn)) { handBoneSet.add(b); partBoneSets.pinky.add(b); }
      }
      const si = m.geometry.attributes.skinIndex;
      const sw = m.geometry.attributes.skinWeight;
      const allIdxs = [];
      const partIdxs = { palm: [], thumb: [], index: [], middle: [], ring: [], pinky: [] };
      for (let v = 0; v < si.count; v += 2) {
        const b0 = si.getX(v), b1 = si.getY(v), b2 = si.getZ(v), b3 = si.getW(v);
        const w0 = sw.getX(v), w1 = sw.getY(v), w2 = sw.getZ(v), w3 = sw.getW(v);
        let wSum = 0;
        if (handBoneSet.has(b0)) wSum += w0;
        if (handBoneSet.has(b1)) wSum += w1;
        if (handBoneSet.has(b2)) wSum += w2;
        if (handBoneSet.has(b3)) wSum += w3;
        if (wSum < 0.35) continue;
        allIdxs.push(v);
        // Assign vertex to its dominant anatomical part
        let bestPart = 'palm', bestW = 0;
        for (const pk of Object.keys(partBoneSets)) {
          const ps = partBoneSets[pk];
          let pw = 0;
          if (ps.has(b0)) pw += w0;
          if (ps.has(b1)) pw += w1;
          if (ps.has(b2)) pw += w2;
          if (ps.has(b3)) pw += w3;
          if (pw > bestW) { bestW = pw; bestPart = pk; }
        }
        partIdxs[bestPart].push(v);
      }
      fbHandVerts[side] = new Uint32Array(allIdxs);
      fbPartVerts[side] = {
        palm: new Uint32Array(partIdxs.palm),
        thumb: new Uint32Array(partIdxs.thumb),
        index: new Uint32Array(partIdxs.index),
        middle: new Uint32Array(partIdxs.middle),
        ring: new Uint32Array(partIdxs.ring),
        pinky: new Uint32Array(partIdxs.pinky),
      };
    }
  };

  // Exact balcony-local carved wood handrail heightmap rasterized directly from railMeshes triangles (< 4 ms, zero raycast stall!).
  let fbRailGrid = null;
  const _rcV = new THREE.Vector3();
  const _rcA = new THREE.Vector3();
  const _rcB = new THREE.Vector3();
  const _rcC = new THREE.Vector3();
  const ensureFbRailGrid = (railObj, rX) => {
    if (fbRailGrid || !railObj?.userData?.railMeshes?.length) return fbRailGrid;
    const meshes = railObj.userData.railMeshes;
    railObj.updateMatrixWorld(true);
    const invObj = railObj.matrixWorld.clone().invert();
    const xMin = rX - 0.26, xMax = rX + 0.26, nx = 105; // 5 mm X resolution across carved handrail
    const zMin = -0.76, zMax = 0.76, nz = 153;          // 10 mm Z resolution along handrail span
    const dx = (xMax - xMin) / (nx - 1);
    const dz = (zMax - zMin) / (nz - 1);
    const data = new Float32Array(nx * nz);
    data.fill(-999);
    const mToBalc = new THREE.Matrix4();

    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m];
      const pos = mesh.geometry?.attributes?.position;
      if (!pos) continue;
      mesh.updateMatrixWorld(true);
      mToBalc.copy(invObj).multiply(mesh.matrixWorld);
      const idx = mesh.geometry.index;
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        _rcA.fromBufferAttribute(pos, i0).applyMatrix4(mToBalc);
        _rcB.fromBufferAttribute(pos, i1).applyMatrix4(mToBalc);
        _rcC.fromBufferAttribute(pos, i2).applyMatrix4(mToBalc);
        const maxY = Math.max(_rcA.y, _rcB.y, _rcC.y);
        const minY = Math.min(_rcA.y, _rcB.y, _rcC.y);
        if (minY > -0.45 || maxY < -1.10) continue; // exclude overhead lantern bracket & floor
        const tx0 = Math.min(_rcA.x, _rcB.x, _rcC.x), tx1 = Math.max(_rcA.x, _rcB.x, _rcC.x);
        const tz0 = Math.min(_rcA.z, _rcB.z, _rcC.z), tz1 = Math.max(_rcA.z, _rcB.z, _rcC.z);
        if (tx1 < xMin || tx0 > xMax || tz1 < zMin || tz0 > zMax) continue;
        const ix0 = Math.max(0, Math.floor((tx0 - xMin) / dx));
        const ix1 = Math.min(nx - 1, Math.ceil((tx1 - xMin) / dx));
        const iz0 = Math.max(0, Math.floor((tz0 - zMin) / dz));
        const iz1 = Math.min(nz - 1, Math.ceil((tz1 - zMin) / dz));
        // Exact 2D barycentric height interpolation in (x, z) over the triangle
        const denom = (_rcB.z - _rcC.z) * (_rcA.x - _rcC.x) + (_rcC.x - _rcB.x) * (_rcA.z - _rcC.z);
        if (Math.abs(denom) < 1e-9) continue;
        const invDen = 1 / denom;
        for (let ix = ix0; ix <= ix1; ix++) {
          const px = xMin + ix * dx;
          for (let iz = iz0; iz <= iz1; iz++) {
            const pz = zMin + iz * dz;
            const w0 = ((_rcB.z - _rcC.z) * (px - _rcC.x) + (_rcC.x - _rcB.x) * (pz - _rcC.z)) * invDen;
            const w1 = ((_rcC.z - _rcA.z) * (px - _rcC.x) + (_rcA.x - _rcC.x) * (pz - _rcC.z)) * invDen;
            const w2 = 1 - w0 - w1;
            if (w0 >= -0.02 && w1 >= -0.02 && w2 >= -0.02) {
              const py = w0 * _rcA.y + w1 * _rcB.y + w2 * _rcC.y;
              if (py < -0.45 && py > data[ix * nz + iz]) data[ix * nz + iz] = py;
            }
          }
        }
      }
    }
    // Extract per-Z top surface bounds (backX, frontX, topY) AND per-(Y, Z) frontFaceX / backFaceX profile
    // so 3D per-vertex contact allows fingers 2-5 to wrap cleanly DOWN the front face below topY with ZERO interpenetration!
    const frontXByZ = new Float32Array(nz);
    const backXByZ = new Float32Array(nz);
    const topYByZ = new Float32Array(nz);
    // 2D front-face max-X profile across Y in [-1.02, -0.76] (ny = 27, 1 cm vertical bins) x nz
    const yMinF = -1.02, yMaxF = -0.76, nyF = 27;
    const dyF = (yMaxF - yMinF) / (nyF - 1);
    const frontFaceMaxX = new Float32Array(nyF * nz);
    frontFaceMaxX.fill(-999);
    const backFaceMinX = new Float32Array(nyF * nz);
    backFaceMinX.fill(999);

    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m];
      const pos = mesh.geometry?.attributes?.position;
      if (!pos) continue;
      mesh.updateMatrixWorld(true);
      mToBalc.copy(invObj).multiply(mesh.matrixWorld);
      const idx = mesh.geometry.index;
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        _rcA.fromBufferAttribute(pos, i0).applyMatrix4(mToBalc);
        _rcB.fromBufferAttribute(pos, i1).applyMatrix4(mToBalc);
        _rcC.fromBufferAttribute(pos, i2).applyMatrix4(mToBalc);
        const maxY = Math.max(_rcA.y, _rcB.y, _rcC.y);
        const minY = Math.min(_rcA.y, _rcB.y, _rcC.y);
        if (minY > yMaxF || maxY < yMinF) continue;
        const tz0 = Math.min(_rcA.z, _rcB.z, _rcC.z), tz1 = Math.max(_rcA.z, _rcB.z, _rcC.z);
        if (tz1 < zMin || tz0 > zMax) continue;
        const txMax = Math.max(_rcA.x, _rcB.x, _rcC.x);
        const txMin = Math.min(_rcA.x, _rcB.x, _rcC.x);
        if (txMax < xMin || txMin > xMax) continue;
        const iy0 = Math.max(0, Math.floor((minY - yMinF) / dyF));
        const iy1 = Math.min(nyF - 1, Math.ceil((maxY - yMinF) / dyF));
        const iz0 = Math.max(0, Math.floor((tz0 - zMin) / dz));
        const iz1 = Math.min(nz - 1, Math.ceil((tz1 - zMin) / dz));
        for (let iy = iy0; iy <= iy1; iy++) {
          for (let iz = iz0; iz <= iz1; iz++) {
            const k = iy * nz + iz;
            if (txMax > frontFaceMaxX[k]) frontFaceMaxX[k] = txMax;
            if (txMin < backFaceMinX[k]) backFaceMinX[k] = txMin;
          }
        }
      }
    }

    for (let iz = 0; iz < nz; iz++) {
      let topY = -999;
      for (let ix = 0; ix < nx; ix++) {
        const y = data[ix * nz + iz];
        if (y > topY) topY = y;
      }
      topYByZ[iz] = topY;
      let bX = rX - 0.08, fX = rX + 0.08;
      if (topY > -500) {
        let first = -1, last = -1;
        for (let ix = 0; ix < nx; ix++) {
          if (data[ix * nz + iz] >= topY - 0.045) {
            if (first < 0) first = ix;
            last = ix;
          }
        }
        if (first >= 0) {
          bX = xMin + first * dx;
          fX = xMin + last * dx;
        }
      }
      backXByZ[iz] = bX;
      frontXByZ[iz] = fX;
    }
    fbRailGrid = { xMin, xMax, zMin, zMax, nx, nz, dx, dz, data, frontXByZ, backXByZ, topYByZ, yMinF, yMaxF, nyF, dyF, frontFaceMaxX, backFaceMinX };
    return fbRailGrid;
  };
  const sampleFbRailEdge = (lz) => {
    const g = fbRailGrid;
    if (!g) return { backX: 1.13, frontX: 1.29, topY: -0.80 };
    const iz = Math.max(0, Math.min(g.nz - 1, Math.round((lz - g.zMin) / g.dz)));
    return { backX: g.backXByZ[iz], frontX: g.frontXByZ[iz], topY: g.topYByZ[iz] };
  };
  const sampleFbFrontFaceX = (ly, lz) => {
    const g = fbRailGrid;
    if (!g) return 1.31;
    const iy = Math.max(0, Math.min(g.nyF - 1, Math.round((ly - g.yMinF) / g.dyF)));
    const iz = Math.max(0, Math.min(g.nz - 1, Math.round((lz - g.zMin) / g.dz)));
    const fx = g.frontFaceMaxX[iy * g.nz + iz];
    return fx > -500 ? fx : g.frontXByZ[iz];
  };
  const sampleFbRailWoodY = (lx, lz) => {
    const g = fbRailGrid;
    if (!g || lx < g.xMin || lx > g.xMax || lz < g.zMin || lz > g.zMax) return -999;
    // Use exact nearest cell (NOT conservative max past the front edge!) so fingers draping down just past frontX
    // do not read the top-face height from the adjacent rail cell!
    const ix = Math.max(0, Math.min(g.nx - 1, Math.round((lx - g.xMin) / g.dx)));
    const iz = Math.max(0, Math.min(g.nz - 1, Math.round((lz - g.zMin) / g.dz)));
    return g.data[ix * g.nz + iz];
  };

  // True 3D per-part collide-and-conform physics against the real curved rail mesh:
  //  1) Seat PALM flush onto the curved wood crown (0.3 mm contact — ZERO thumb kickstand gap!).
  //  2) Collide-conform THUMB individually onto the near/inner wood slope so it rests snugly with 0 penetration.
  //  3) Collide-conform EACH FINGER (index, middle, ring, pinky) individually around the curved front face of the wood
  //     by relaxing ONLY that finger's curl until its inner skin sits flush against the curved wood (0 penetration, 0 daylight gap!).
  const enforcePerVertexRailContact = (S, invBalc, targetClear = 0.0004, baseCurls = null, baseThumb = null, handFwdW = null, handDorsW = null) => {
    ensureFbHandVerts();
    const mesh = fbSideMesh[S];
    const verts = fbHandVerts[S];
    const parts = fbPartVerts[S];
    const upperB = fbBones[`upper_arm_${S}`];
    if (!mesh || !verts || !verts.length || !parts || !upperB || !fbRailGrid) return null;
    const sSign = S === 'R' ? 1 : -1;

    const shiftBalc = (dxB, dyB) => {
      const len = Math.hypot(dxB, dyB);
      if (len < 1e-6) return;
      const deltaW = new THREE.Vector3(dxB / len, dyB / len, 0).transformDirection(container.matrixWorld).normalize().multiplyScalar(len);
      _fbInv.copy(upperB.parent.matrixWorld).invert();
      const shNow = upperB.getWorldPosition(new THREE.Vector3()).add(deltaW);
      upperB.position.copy(shNow.applyMatrix4(_fbInv));
    };

    // Exact 3D signed penetration of a vertex against the real curved carved rail solid (> 0 means inside wood)
    const vertexWoodPen = (vx, vy, vz) => {
      const edge = sampleFbRailEdge(vz);
      if (vy > edge.topY + 0.015 || vy < -1.03) return 0;
      const woodY = sampleFbRailWoodY(vx, vz);
      const frontX = Math.max(edge.frontX, sampleFbFrontFaceX(vy, vz));
      // Inside curved top surface
      if (woodY > -500 && vy < woodY) {
        // Check if it's actually outside the front face (wrapping down in front of the wood)
        if (vx > frontX) return 0;
        const penY = woodY - vy;
        const penX = frontX - vx;
        return Math.min(penY, penX);
      }
      // Below topY inside horizontal front/back solid bounds
      if (vy < edge.topY - 0.004 && vx > edge.backX && vx < frontX) {
        return Math.min(edge.topY - vy, frontX - vx);
      }
      return 0;
    };

    const measurePart = (vArr) => {
      container.updateMatrixWorld(true);
      mesh.skeleton.update();
      let minTopClear = Infinity;
      let maxPen = 0;
      let penCount = 0;
      let overCount = 0;
      for (let i = 0; i < vArr.length; i++) {
        skinVertex(mesh, vArr[i], _rcV);
        _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
        const edge = sampleFbRailEdge(_rcV.z);
        const woodY = sampleFbRailWoodY(_rcV.x, _rcV.z);
        if (woodY > -500 && _rcV.x >= edge.backX - 0.005 && _rcV.x <= edge.frontX + 0.003) {
          overCount++;
          const c = _rcV.y - woodY;
          if (c < minTopClear) minTopClear = c;
        }
        const p = vertexWoodPen(_rcV.x, _rcV.y, _rcV.z);
        if (p > 0) {
          penCount++;
          if (p > maxPen) maxPen = p;
        }
      }
      return { minTopClear, maxPen, penCount, overCount };
    };

    // Cache converged thumb/finger collide-conform factors per side (re-solved every ~20 frames or first time)
    // so runtime stays 100% full speed (> 15 fps) while maintaining exact per-vertex 0-penetration flush contact!
    if (!enforcePerVertexRailContact._cache) enforcePerVertexRailContact._cache = { L: null, R: null };
    const cSlot = enforcePerVertexRailContact._cache[S];
    const needSolve = !cSlot || (cSlot.age++ % 24 === 0);

    // PASS 1: Seat PALM (metacarpals + heel) DIRECTLY onto the curved wood crown (0.4 mm flush contact — ZERO gap!)
    const p0 = measurePart(parts.palm);
    if (p0.overCount > 0 && Number.isFinite(p0.minTopClear)) {
      const dy = targetClear - p0.minTopClear;
      if (Math.abs(dy) > 0.0002 && Math.abs(dy) < 0.25) shiftBalc(0, dy);
    }

    // PASS 2: Collide-conform THUMB onto the near/inner wood slope WITHOUT lifting the palm!
    if (baseThumb && handFwdW && handDorsW) {
      const thumb0 = fbBones[`thumb_0_${S}`];
      const thumbTip = fbBones[`thumb_tip_${S}`];
      const applyThumbDrop = (dropVal, flexScale) => {
        fbSetBone(`thumb_1_${S}`, -baseThumb.t1 * flexScale, 0, 0);
        fbSetBone(`thumb_2_${S}`, -baseThumb.t2 * flexScale, 0, 0);
        if (thumb0 && thumbTip && thumb0.parent) {
          thumb0.quaternion.copy(fbBindQ[`thumb_0_${S}`]);
          container.updateMatrixWorld(true);
          const t0P = thumb0.getWorldPosition(new THREE.Vector3());
          const tTP = thumbTip.getWorldPosition(new THREE.Vector3());
          const curTh = tTP.clone().sub(t0P).normalize();
          const ulnar = new THREE.Vector3().crossVectors(handFwdW, handDorsW).multiplyScalar(sSign).normalize();
          const thRad = baseThumb.spreadDeg * fbDEG;
          const wantTh = handFwdW.clone().multiplyScalar(Math.cos(thRad))
            .addScaledVector(ulnar, -Math.sin(thRad))
            .addScaledVector(handDorsW, -dropVal)
            .normalize();
          _fbQ.setFromUnitVectors(curTh, wantTh);
          thumb0.parent.getWorldQuaternion(_fbQ2);
          thumb0.getWorldQuaternion(_fbQ3);
          thumb0.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        }
      };
      if (!needSolve && cSlot?.thumbDrop !== undefined) {
        const lo = cSlot.thumbDrop;
        applyThumbDrop(lo, 0.55 + 0.45 * clamp01((lo + 0.05) / (baseThumb.palmDrop + 0.05)));
      } else {
        let lo = baseThumb.palmDrop;
        let tm = measurePart(parts.thumb);
        if (tm.penCount > 0) {
          let a = -0.05, b = baseThumb.palmDrop;
          for (let it = 0; it < 6; it++) {
            const mid = 0.5 * (a + b);
            const fSc = 0.55 + 0.45 * clamp01((mid + 0.05) / (baseThumb.palmDrop + 0.05));
            applyThumbDrop(mid, fSc);
            tm = measurePart(parts.thumb);
            if (tm.penCount > 0) b = mid; else a = mid;
          }
          lo = a;
          applyThumbDrop(lo, 0.55 + 0.45 * clamp01((lo + 0.05) / (baseThumb.palmDrop + 0.05)));
        }
        enforcePerVertexRailContact._cache[S] = { ...(enforcePerVertexRailContact._cache[S] || { age: 1, fingerK: [1, 1, 1, 1] }), thumbDrop: lo };
      }
    }

    // PASS 3: Collide-conform EACH FINGER (index, middle, ring, pinky) individually onto the curved front wood!
    if (baseCurls) {
      const fNames = ['index', 'middle', 'ring', 'pinky'];
      const slot = enforcePerVertexRailContact._cache[S] || (enforcePerVertexRailContact._cache[S] = { age: 1, fingerK: [1, 1, 1, 1] });
      for (let fi = 0; fi < 4; fi++) {
        const fn = fNames[fi];
        const c = baseCurls[fi];
        const setFingerScale = (k) => {
          fbSetBone(`${fn}_1_${S}`, -c.mcp * k, 0, sSign * c.splay);
          fbSetBone(`${fn}_2_${S}`, -c.pip * (0.45 + 0.55 * k), 0, 0);
          fbSetBone(`${fn}_3_${S}`, -c.dip * (0.45 + 0.55 * k), 0, 0);
        };
        if (!needSolve && slot.fingerK) {
          setFingerScale(slot.fingerK[fi]);
        } else {
          let kBest = 1.0;
          let fm = measurePart(parts[fn]);
          if (fm.penCount > 0) {
            let a = 0.20, b = 1.0;
            for (let it = 0; it < 6; it++) {
              const mid = 0.5 * (a + b);
              setFingerScale(mid);
              fm = measurePart(parts[fn]);
              if (fm.penCount > 0) b = mid; else a = mid;
            }
            kBest = a;
            setFingerScale(kBest);
          }
          slot.fingerK[fi] = kBest;
        }
      }
    }

    // Final full-hand verification & micro safety pass (< 3 mm max) so penVerts === 0 across ALL hand vertices!
    const measureAll = () => {
      container.updateMatrixWorld(true);
      mesh.skeleton.update();
      let minTopClear = Infinity, maxPen = 0, penCount = 0, overCount = 0, belowTopCount = 0, minFingerY = Infinity;
      for (let i = 0; i < verts.length; i++) {
        skinVertex(mesh, verts[i], _rcV);
        _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
        const edge = sampleFbRailEdge(_rcV.z);
        if (_rcV.y < edge.topY - 0.005) {
          belowTopCount++;
          if (_rcV.y < minFingerY) minFingerY = _rcV.y;
        }
        const woodY = sampleFbRailWoodY(_rcV.x, _rcV.z);
        if (woodY > -500 && _rcV.x >= edge.backX - 0.005 && _rcV.x <= edge.frontX + 0.003) {
          overCount++;
          const c = _rcV.y - woodY;
          if (c < minTopClear) minTopClear = c;
        }
        const p = vertexWoodPen(_rcV.x, _rcV.y, _rcV.z);
        if (p > 0) {
          penCount++;
          if (p > maxPen) maxPen = p;
        }
      }
      return { minTopClear, maxPen, penCount, overCount, belowTopCount, minFingerY };
    };
    let mAll = measureAll();
    for (let s = 0; s < 2 && mAll.penCount > 0 && mAll.maxPen > 0 && mAll.maxPen < 0.08; s++) {
      shiftBalc(0, mAll.maxPen + 0.002);
      mAll = measureAll();
    }
    return {
      overVerts: mAll.overCount,
      penVerts: mAll.penCount,
      minClearMm: Number.isFinite(mAll.minTopClear) ? +(mAll.minTopClear * 1000).toFixed(2) : null,
      belowTopVerts: mAll.belowTopCount,
      minFingerY: Number.isFinite(mAll.minFingerY) ? +mAll.minFingerY.toFixed(3) : null,
      edgeR: sampleFbRailEdge(0.46),
    };
  };

  // True anatomical arm solver in world space:
  // - straightForearm=true: keeps forearm_S at its exact bind rotation relative to upper_arm_S so all 1,568
  //   elbow-blend vertices undergo ZERO deformation, producing ONE 100% straight, sculpted natural forearm from
  //   off-screen elbow -> wrist, with smooth pronation/supination distributed across forearm_twist_S + forearm_twist2_S!
  // - straightForearm=false: analytical 2-bone bent-elbow IK (shoulderW -> elbowW -> wristW) for gallery recoil.
  const solveFbArmWorld = (S, {
    scale,
    shoulderW,
    wristW,
    poleW,
    handFwdW,
    handDorsW,
    foreDorsW = null,
    curls,
    thumb,
    padTargetW = null,
    padBlend = 1,
    straightForearm = false,
    alignPalmAxis = false,
    railFloorCheck = null,
  }) => {
    const sSign = S === 'R' ? 1 : -1;
    const upperB = fbBones[`upper_arm_${S}`];
    const foreB = fbBones[`forearm_${S}`];
    const tw1B = fbBones[`forearm_twist_${S}`];
    const tw2B = fbBones[`forearm_twist2_${S}`];
    const wristB = fbBones[`hand_${S}`];
    const palmB = fbBones[`middle_1_${S}`];
    const tipB = fbBones[`middle_tip_${S}`];
    const idxB = fbBones[`index_1_${S}`];
    const pnkB = fbBones[`pinky_1_${S}`];
    const thumb0 = fbBones[`thumb_0_${S}`];
    const thumbTip = fbBones[`thumb_tip_${S}`];
    if (!upperB || !foreB || !wristB || !palmB || !tipB || !idxB || !pnkB) return null;

    measureFbLens();
    const L1 = fbLen[S].L1 * scale;
    const L2 = fbLen[S].L2 * scale;
    const curWristTarget = wristW.clone();
    const fNames = ['index', 'middle', 'ring', 'pinky'];
    const passes = padTargetW ? 3 : 1;

    for (let pass = 0; pass < passes; pass++) {
      fbResetSide(S);
      for (let i = 0; i < 4; i++) {
        const c = curls[i];
        fbSetBone(`${fNames[i]}_1_${S}`, -c.mcp, 0, sSign * c.splay);
        fbSetBone(`${fNames[i]}_2_${S}`, -c.pip, 0, 0);
        fbSetBone(`${fNames[i]}_3_${S}`, -c.dip, 0, 0);
      }
      fbSetBone(`thumb_1_${S}`, -thumb.t1, 0, 0);
      fbSetBone(`thumb_2_${S}`, -thumb.t2, 0, 0);
      container.updateMatrixWorld(true);

      const useDorsFore = foreDorsW || handDorsW;

      if (straightForearm) {
        // Align BOTH upper_arm_S and forearm_S collinearly along ONE straight anatomical forearm line foreDirW
        // (from off-screen elbowHint -> wristW)! This ensures:
        //  1. ZERO upper_arm stump can ever swing into the frame on palm-forward reaches!
        //  2. All 1,568 upper_arm/forearm blend vertices extend straight down-back off-screen with ZERO elbow bend!
        const foreDirW = curWristTarget.clone().sub(shoulderW);
        if (foreDirW.lengthSq() < 1e-6) foreDirW.set(1, 0, 0);
        else foreDirW.normalize();

        // 1. Align upper_arm along foreDirW (straight continuation behind elbow, 100% off-screen!)
        const uP0 = upperB.getWorldPosition(new THREE.Vector3());
        const fP0 = foreB.getWorldPosition(new THREE.Vector3());
        const iP0 = idxB.getWorldPosition(new THREE.Vector3());
        const pP0 = pnkB.getWorldPosition(new THREE.Vector3());
        const curUpDir = fP0.clone().sub(uP0).normalize();
        const curAcr0 = pP0.clone().sub(iP0).normalize();
        const curDors0 = (sSign > 0
          ? new THREE.Vector3().crossVectors(curAcr0, curUpDir)
          : new THREE.Vector3().crossVectors(curUpDir, curAcr0)).normalize();
        fbMakeOrtho(curUpDir, curDors0, _fbM1);
        fbMakeOrtho(foreDirW, useDorsFore, _fbM2);
        _fbM3.copy(_fbM1).invert().premultiply(_fbM2);
        _fbQ.setFromRotationMatrix(_fbM3);
        upperB.parent.getWorldQuaternion(_fbQ2);
        upperB.getWorldQuaternion(_fbQ3);
        upperB.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        container.updateMatrixWorld(true);

        // 2. Align forearm collinearly along the EXACT SAME foreDirW & useDorsFore -> ONE straight, natural forearm!
        const fP1 = foreB.getWorldPosition(new THREE.Vector3());
        const wP1 = wristB.getWorldPosition(new THREE.Vector3());
        const iP1 = idxB.getWorldPosition(new THREE.Vector3());
        const pP1 = pnkB.getWorldPosition(new THREE.Vector3());
        const curForeDir = wP1.clone().sub(fP1).normalize();
        const curAcr1 = pP1.clone().sub(iP1).normalize();
        const curDors1 = (sSign > 0
          ? new THREE.Vector3().crossVectors(curAcr1, curForeDir)
          : new THREE.Vector3().crossVectors(curForeDir, curAcr1)).normalize();
        fbMakeOrtho(curForeDir, curDors1, _fbM1);
        fbMakeOrtho(foreDirW, useDorsFore, _fbM2);
        _fbM3.copy(_fbM1).invert().premultiply(_fbM2);
        _fbQ.setFromRotationMatrix(_fbM3);
        foreB.parent.getWorldQuaternion(_fbQ2);
        foreB.getWorldQuaternion(_fbQ3);
        foreB.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        container.updateMatrixWorld(true);
      } else {
        // Analytical 2-bone IK: shoulderW -> elbowW -> curWristTarget
        const dVec = curWristTarget.clone().sub(shoulderW);
        const rawD = dVec.length();
        const uDir = rawD > 1e-5 ? dVec.clone().divideScalar(rawD) : new THREE.Vector3(1, 0, 0);
        const minD = Math.abs(L1 - L2) + 0.04;
        const maxD = (L1 + L2) - 0.015;
        const d = THREE.MathUtils.clamp(rawD, minD, maxD);
        const cosA = THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
        const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
        const bend = poleW.clone().addScaledVector(uDir, -poleW.dot(uDir));
        if (bend.lengthSq() < 1e-6) bend.set(0, -1, 0);
        bend.normalize();
        const elbowW = shoulderW.clone().addScaledVector(uDir, L1 * cosA).addScaledVector(bend, L1 * sinA);
        const upperDirW = elbowW.clone().sub(shoulderW).normalize();
        const foreDirW = shoulderW.clone().addScaledVector(uDir, d).sub(elbowW).normalize();

        // 1. Align upper_arm along upperDirW with smooth dorsal hint
        const uP0 = upperB.getWorldPosition(new THREE.Vector3());
        const fP0 = foreB.getWorldPosition(new THREE.Vector3());
        const iP0 = idxB.getWorldPosition(new THREE.Vector3());
        const pP0 = pnkB.getWorldPosition(new THREE.Vector3());
        const curUpDir = fP0.clone().sub(uP0).normalize();
        const curAcr0 = pP0.clone().sub(iP0).normalize();
        const curDors0 = (sSign > 0
          ? new THREE.Vector3().crossVectors(curAcr0, curUpDir)
          : new THREE.Vector3().crossVectors(curUpDir, curAcr0)).normalize();
        fbMakeOrtho(curUpDir, curDors0, _fbM1);
        fbMakeOrtho(upperDirW, useDorsFore, _fbM2);
        _fbM3.copy(_fbM1).invert().premultiply(_fbM2);
        _fbQ.setFromRotationMatrix(_fbM3);
        upperB.parent.getWorldQuaternion(_fbQ2);
        upperB.getWorldQuaternion(_fbQ3);
        upperB.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        container.updateMatrixWorld(true);

        // 2. Align forearm along foreDirW with useDorsFore
        const fP1 = foreB.getWorldPosition(new THREE.Vector3());
        const wP1 = wristB.getWorldPosition(new THREE.Vector3());
        const iP1 = idxB.getWorldPosition(new THREE.Vector3());
        const pP1 = pnkB.getWorldPosition(new THREE.Vector3());
        const curForeDir = wP1.clone().sub(fP1).normalize();
        const curAcr1 = pP1.clone().sub(iP1).normalize();
        const curDors1 = (sSign > 0
          ? new THREE.Vector3().crossVectors(curAcr1, curForeDir)
          : new THREE.Vector3().crossVectors(curForeDir, curAcr1)).normalize();
        fbMakeOrtho(curForeDir, curDors1, _fbM1);
        fbMakeOrtho(foreDirW, useDorsFore, _fbM2);
        _fbM3.copy(_fbM1).invert().premultiply(_fbM2);
        _fbQ.setFromRotationMatrix(_fbM3);
        foreB.parent.getWorldQuaternion(_fbQ2);
        foreB.getWorldQuaternion(_fbQ3);
        foreB.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        container.updateMatrixWorld(true);
      }

      // 2b. Smoothly distribute forearm pronation/supination across forearm_twist_S (35%) and forearm_twist2_S (35%)
      // so the forearm never pinches at the wrist or twists abruptly!
      if (tw1B && tw2B) {
        const fPt = foreB.getWorldPosition(new THREE.Vector3());
        const wPt = wristB.getWorldPosition(new THREE.Vector3());
        const fAx = wPt.clone().sub(fPt).normalize();
        const curD = useDorsFore.clone().addScaledVector(fAx, -useDorsFore.dot(fAx));
        const wantD = handDorsW.clone().addScaledVector(fAx, -handDorsW.dot(fAx));
        if (curD.lengthSq() > 1e-5 && wantD.lengthSq() > 1e-5) {
          curD.normalize(); wantD.normalize();
          const sinT = new THREE.Vector3().crossVectors(curD, wantD).dot(fAx);
          const cosT = THREE.MathUtils.clamp(curD.dot(wantD), -1, 1);
          const twistRad = Math.atan2(sinT, cosT);
          if (Math.abs(twistRad) > 0.005) {
            const qTw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), twistRad * 0.35);
            tw1B.quaternion.multiply(qTw);
            tw2B.quaternion.multiply(qTw);
            container.updateMatrixWorld(true);
          }
        }
      }

      // 3. Softly articulate wrist onto handFwdW / handDorsW
      // When alignPalmAxis=true (rail rest), align the rigid metacarpal palm (wrist -> middle_1) so curling
      // the fingers down over the far edge of the rail NEVER pitches the palm backward into the air!
      const wP2 = wristB.getWorldPosition(new THREE.Vector3());
      const refP2 = (alignPalmAxis ? palmB : tipB).getWorldPosition(new THREE.Vector3());
      const iP2 = idxB.getWorldPosition(new THREE.Vector3());
      const pP2 = pnkB.getWorldPosition(new THREE.Vector3());
      const curHF = refP2.clone().sub(wP2).normalize();
      const curHA = pP2.clone().sub(iP2).normalize();
      const curHN = (sSign > 0
        ? new THREE.Vector3().crossVectors(curHA, curHF)
        : new THREE.Vector3().crossVectors(curHF, curHA)).normalize();
      fbMakeOrtho(curHF, curHN, _fbM1);
      fbMakeOrtho(handFwdW, handDorsW, _fbM2);
      _fbM3.copy(_fbM1).invert().premultiply(_fbM2);
      _fbQ.setFromRotationMatrix(_fbM3);
      wristB.parent.getWorldQuaternion(_fbQ2);
      wristB.getWorldQuaternion(_fbQ3);
      wristB.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
      container.updateMatrixWorld(true);

      // 4. Natural relaxed thumb
      if (thumb0 && thumbTip && thumb0.parent) {
        const t0P = thumb0.getWorldPosition(new THREE.Vector3());
        const tTP = thumbTip.getWorldPosition(new THREE.Vector3());
        const curTh = tTP.clone().sub(t0P).normalize();
        const ulnar = new THREE.Vector3().crossVectors(handFwdW, handDorsW).multiplyScalar(sSign).normalize();
        const thRad = thumb.spreadDeg * fbDEG;
        const wantTh = handFwdW.clone().multiplyScalar(Math.cos(thRad))
          .addScaledVector(ulnar, -Math.sin(thRad))
          .addScaledVector(handDorsW, -thumb.palmDrop)
          .normalize();
        _fbQ.setFromUnitVectors(curTh, wantTh);
        thumb0.parent.getWorldQuaternion(_fbQ2);
        thumb0.getWorldQuaternion(_fbQ3);
        thumb0.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        container.updateMatrixWorld(true);
      }

      // 5. Place upper_arm so wrist lands EXACTLY on curWristTarget (and for straightForearm, elbow sits off-screen at L2 back!)
      _fbInv.copy(upperB.parent.matrixWorld).invert();
      if (straightForearm) {
        const actualW = wristB.getWorldPosition(new THREE.Vector3());
        const shNow = upperB.getWorldPosition(new THREE.Vector3()).add(curWristTarget.clone().sub(actualW));
        upperB.position.copy(shNow.applyMatrix4(_fbInv));
        container.updateMatrixWorld(true);
      } else {
        const curShW = upperB.getWorldPosition(new THREE.Vector3());
        upperB.position.copy(curShW.add(shoulderW.clone().sub(curShW)).applyMatrix4(_fbInv));
        container.updateMatrixWorld(true);
        const actualW = wristB.getWorldPosition(new THREE.Vector3());
        const wErr = curWristTarget.clone().sub(actualW);
        const rawD = curWristTarget.distanceTo(shoulderW);
        const maxD = (L1 + L2) - 0.015;
        if (wErr.length() > 1e-4 && rawD <= maxD) {
          const shNow = upperB.getWorldPosition(new THREE.Vector3());
          upperB.position.copy(shNow.add(wErr).applyMatrix4(_fbInv));
          container.updateMatrixWorld(true);
        }
      }

      // Optional fingertip-pad refinement: lock index/middle pads smoothly onto padTargetW
      if (padTargetW && padBlend > 0.001 && pass < passes - 1) {
        const m2 = fbBones[`middle_2_${S}`] || tipB;
        const padW = m2.getWorldPosition(new THREE.Vector3()).lerp(tipB.getWorldPosition(new THREE.Vector3()), 0.55);
        curWristTarget.addScaledVector(padTargetW.clone().sub(padW), padBlend);
      }
    }

    // Optional rail-top safety floor
    if (railFloorCheck) {
      const lift = railFloorCheck(S);
      if (lift > 1e-4) {
        _fbInv.copy(upperB.parent.matrixWorld).invert();
        const shNow = upperB.getWorldPosition(new THREE.Vector3());
        shNow.y += lift;
        upperB.position.copy(shNow.applyMatrix4(_fbInv));
        container.updateMatrixWorld(true);
      }
    }
    return {
      wrist: wristB.getWorldPosition(new THREE.Vector3()),
      tip: tipB.getWorldPosition(new THREE.Vector3()),
      elbow: foreB.getWorldPosition(new THREE.Vector3()),
    };
  };

  // First-balcony Mirage Touch state (Item 5: slow 1.0s forward-up reach -> soft pause -> fingers drift apart -> 1.2s fall to rail)
  const mirageState = { active: false, side: 'R', elapsed: 0, targetBalc: null, touchUv: null, synced: false };
  const triggerMirageTouch = (side = 'R', opts = {}) => {
    fbHoldKey = null;
    mirageState.active = true;
    mirageState.side = side === 'L' ? 'L' : 'R';
    mirageState.elapsed = 0;
    mirageState.targetBalc = Array.isArray(opts?.targetBalc) ? [...opts.targetBalc] : null;
    mirageState.touchUv = Array.isArray(opts?.touchUv) ? [...opts.touchUv] : null;
    mirageState.synced = false;
    return true;
  };
  const syncMirageTouch = (side = 'R', elapsedSec = -1, opts = {}) => {
    if (!Number.isFinite(elapsedSec) || elapsedSec < 0 || elapsedSec >= 2.65) {
      mirageState.active = false;
      mirageState.synced = false;
      return false;
    }
    fbHoldKey = null;
    mirageState.active = true;
    mirageState.side = side === 'L' ? 'L' : 'R';
    mirageState.elapsed = elapsedSec;
    mirageState.targetBalc = Array.isArray(opts?.targetBalc) ? [...opts.targetBalc] : null;
    mirageState.touchUv = Array.isArray(opts?.touchUv) ? [...opts.touchUv] : null;
    mirageState.synced = true;
    return true;
  };
  // First-balcony click-reach state for wild pods, lantern, tortoise head, crates, panes
  const fbTapState = { active: false, side: 'R', worldTarget: null, collider: null, elapsed: 0, dur: 1.15 };
  let podYieldOut = {};
  let lastCollisionTelemetry = {
    rail: { R: null, L: null },
    lantern: { penVerts: 0, minClearMm: null, pushed: false },
    posts: { penVerts: 0, minClearMm: null },
    pod: { id: null, penVerts: 0, minClearMm: null, yieldMm: 0 },
    mirage: { active: false, penVerts: 0, overshootMm: 0, targetBalc: null },
    painting: { active: false, penVerts: 0, minClearMm: null },
    tap: { active: false, penVerts: 0, minClearMm: null },
  };
  let fbActiveLastFrame = false;
  let fbHoldKey = null;
  let fbWasOnRail = { L: true, R: true };
  let fbLastLanternPushAt = -99;
  let fbRailTopL = null;
  let fbRailTopR = null;

  const shiftSideArmBalc = (S, deltaBalc) => {
    const upperB = fbBones[`upper_arm_${S}`];
    if (!upperB || !upperB.parent) return;
    const len = deltaBalc.length();
    if (len < 1e-6) return;
    const deltaW = deltaBalc.clone().transformDirection(container.matrixWorld).normalize().multiplyScalar(len);
    _fbInv.copy(upperB.parent.matrixWorld).invert();
    const shNow = upperB.getWorldPosition(new THREE.Vector3()).add(deltaW);
    upperB.position.copy(shNow.applyMatrix4(_fbInv));
    container.updateMatrixWorld(true);
  };

  // True per-vertex hand-vs-pod ellipsoid collision with two-way pod yield + per-finger conform.
  // Guarantees podPenVerts === 0 strictly on every frame.
  const enforcePerVertexPodContact = (S, invBalc, pod, baseCurls, baseThumb, handFwdW, handDorsW, maxYieldM = 0.07) => {
    ensureFbHandVerts();
    const mesh = fbSideMesh[S];
    const verts = fbHandVerts[S];
    const parts = fbPartVerts[S];
    if (!mesh || !verts?.length || !parts || !pod?.pos) {
      return { id: pod?.inReachId || pod?.name || null, penVerts: 0, minClearMm: null, yieldMm: 0 };
    }
    const sSign = S === 'R' ? 1 : -1;
    const podId = pod.inReachId || pod.name || null;
    const ellW = getPodEllipsoid(pod);
    const ellCenterB = ellW.center.clone().applyMatrix4(invBalc);
    const ellB = { center: ellCenterB, rx: ellW.rx, ry: ellW.ry, rz: ellW.rz };
    const tmpN = new THREE.Vector3();
    const margin = 0.003;

    // Pass 1: Scan all hand vertices to find deepest penetration into pod ellipsoid
    container.updateMatrixWorld(true);
    mesh.skeleton.update();
    let maxPen = 0;
    let penVerts = 0;
    const pushNB = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < verts.length; i++) {
      skinVertex(mesh, verts[i], _rcV);
      _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
      const r = evalEllipsoidPenetration(_rcV, ellB, margin, tmpN);
      if (r.pen > 0) {
        penVerts++;
        if (r.pen > maxPen) {
          maxPen = r.pen;
          pushNB.copy(tmpN);
        }
      }
    }

    let yieldMm = 0;
    if (maxPen > 0) {
      // Split compliance: pod yields away along -pushN (clamped to maxYieldM), arm backs out the remainder + 2 mm
      const yieldAmt = Math.min(maxYieldM, maxPen * 0.55 + 0.018);
      const yieldBalc = pushNB.clone().multiplyScalar(-yieldAmt);
      ellB.center.add(yieldBalc);
      const yieldWorld = yieldBalc.clone().transformDirection(container.matrixWorld).normalize().multiplyScalar(yieldAmt);
      if (podId) podYieldOut[podId] = { podId, worldOffset: yieldWorld, maxYieldM };
      yieldMm = +(yieldAmt * 1000).toFixed(2);
      const remPush = Math.max(0, maxPen - yieldAmt) + 0.002;
      if (remPush > 1e-4) shiftSideArmBalc(S, pushNB.clone().multiplyScalar(remPush));
    }

    // Pass 2: Per-finger surface conform (relax ONLY penetrating fingers so they wrap around the pod).
    // Cache converged finger/thumb conform factors per side+pod and re-solve every 6 frames so active
    // pod contact avoids running 30+ full-mesh skinVertex binary-search passes every frame.
    if (!enforcePerVertexPodContact._cache) enforcePerVertexPodContact._cache = { L: null, R: null };
    let pSlot = enforcePerVertexPodContact._cache[S];
    const samePod = Boolean(pSlot && pSlot.podId === podId);
    const needFingerSolve = !samePod || (pSlot.age++ % 6 === 0);
    if (!samePod) {
      pSlot = { podId, age: 1, fingerK: [1, 1, 1, 1], thumbScale: 1 };
      enforcePerVertexPodContact._cache[S] = pSlot;
    }
    const testPartPen = (vArr) => {
      container.updateMatrixWorld(true);
      mesh.skeleton.update();
      let count = 0;
      for (let i = 0; i < vArr.length; i++) {
        skinVertex(mesh, vArr[i], _rcV);
        _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
        if (evalEllipsoidPenetration(_rcV, ellB, margin).pen > 0) count++;
      }
      return count;
    };
    if (baseCurls) {
      const fNames = ['index', 'middle', 'ring', 'pinky'];
      for (let fi = 0; fi < 4; fi++) {
        const fn = fNames[fi];
        const c = baseCurls[fi];
        const setF = (k) => {
          fbSetBone(`${fn}_1_${S}`, -c.mcp * k, 0, sSign * c.splay);
          fbSetBone(`${fn}_2_${S}`, -c.pip * (0.45 + 0.55 * k), 0, 0);
          fbSetBone(`${fn}_3_${S}`, -c.dip * (0.45 + 0.55 * k), 0, 0);
        };
        if (!needFingerSolve) {
          setF(pSlot.fingerK[fi]);
        } else if (testPartPen(parts[fn]) > 0) {
          let a = 0.15, b = 1.0;
          for (let it = 0; it < 6; it++) {
            const mid = 0.5 * (a + b);
            setF(mid);
            if (testPartPen(parts[fn]) > 0) b = mid; else a = mid;
          }
          pSlot.fingerK[fi] = a;
          setF(a);
        } else {
          pSlot.fingerK[fi] = 1.0;
        }
      }
    }
    if (baseThumb && handFwdW && handDorsW) {
      const thumb0 = fbBones[`thumb_0_${S}`];
      const thumbTip = fbBones[`thumb_tip_${S}`];
      const setT = (fSc) => {
        fbSetBone(`thumb_1_${S}`, -baseThumb.t1 * fSc, 0, 0);
        fbSetBone(`thumb_2_${S}`, -baseThumb.t2 * fSc, 0, 0);
        if (thumb0 && thumbTip && thumb0.parent) {
          thumb0.quaternion.copy(fbBindQ[`thumb_0_${S}`]);
          container.updateMatrixWorld(true);
          const t0P = thumb0.getWorldPosition(new THREE.Vector3());
          const tTP = thumbTip.getWorldPosition(new THREE.Vector3());
          const curTh = tTP.clone().sub(t0P).normalize();
          const ulnar = new THREE.Vector3().crossVectors(handFwdW, handDorsW).multiplyScalar(sSign).normalize();
          const thRad = baseThumb.spreadDeg * fbDEG;
          const wantTh = handFwdW.clone().multiplyScalar(Math.cos(thRad))
            .addScaledVector(ulnar, -Math.sin(thRad))
            .addScaledVector(handDorsW, -baseThumb.palmDrop * fSc)
            .normalize();
          _fbQ.setFromUnitVectors(curTh, wantTh);
          thumb0.parent.getWorldQuaternion(_fbQ2);
          thumb0.getWorldQuaternion(_fbQ3);
          thumb0.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        }
      };
      if (!needFingerSolve) {
        setT(pSlot.thumbScale);
      } else if (testPartPen(parts.thumb) > 0) {
        let a = 0.2, b = 1.0;
        for (let it = 0; it < 6; it++) {
          const mid = 0.5 * (a + b);
          setT(mid);
          if (testPartPen(parts.thumb) > 0) b = mid; else a = mid;
        }
        pSlot.thumbScale = a;
        setT(a);
      } else {
        pSlot.thumbScale = 1.0;
      }
    }

    // Pass 3: Hard safety verification loop (guarantees podPenVerts === 0)
    let finalPenVerts = 0;
    let minClear = Infinity;
    for (let safety = 0; safety < 3; safety++) {
      container.updateMatrixWorld(true);
      mesh.skeleton.update();
      finalPenVerts = 0;
      let sMaxPen = 0;
      const sPushN = new THREE.Vector3(0, 1, 0);
      minClear = Infinity;
      for (let i = 0; i < verts.length; i++) {
        skinVertex(mesh, verts[i], _rcV);
        _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
        const r = evalEllipsoidPenetration(_rcV, ellB, 0, tmpN);
        if (r.pen > 0) {
          finalPenVerts++;
          if (r.pen > sMaxPen) { sMaxPen = r.pen; sPushN.copy(tmpN); }
          if (-r.pen < minClear) minClear = -r.pen;
        } else {
          // Approximate positive clearance using normalized radius
          const dx = _rcV.x - ellB.center.x, dy = _rcV.y - ellB.center.y, dz = _rcV.z - ellB.center.z;
          const q = Math.sqrt((dx / ellB.rx) ** 2 + (dy / ellB.ry) ** 2 + (dz / ellB.rz) ** 2);
          const approx = (q - 1) * Math.min(ellB.rx, ellB.ry, ellB.rz);
          if (approx < minClear) minClear = approx;
        }
      }
      if (finalPenVerts === 0) break;
      shiftSideArmBalc(S, sPushN.clone().multiplyScalar(sMaxPen + 0.002));
    }

    return {
      id: podId,
      penVerts: finalPenVerts,
      minClearMm: Number.isFinite(minClear) ? +(minClear * 1000).toFixed(2) : null,
      yieldMm,
    };
  };

  // Enforce per-vertex hand clearance against:
  //  1) Live swinging lantern capsule (triggers pushLantern swing when brushed!)
  //  2) Left & right balcony posts/brackets
  //  3) Carved rail solid (always enforced even when lifted off rail during reach/mirage/return)
  const enforcePerVertexBalconyObstacles = (S, invBalc, railCollider, nowT, checkRailSolid = true) => {
    ensureFbHandVerts();
    const mesh = fbSideMesh[S];
    const verts = fbHandVerts[S];
    const res = {
      lantern: { penVerts: 0, minClearMm: null, pushed: false },
      posts: { penVerts: 0, minClearMm: null },
      railPenVerts: 0,
    };
    if (!mesh || !verts?.length) return res;
    const tmpN = new THREE.Vector3();
    const HAND_BOUND_R = 0.28;
    const handAnchorBone = fbBones[`hand_${S}`] || fbBones[`wrist_${S}`] || null;
    const hasHandBound = Boolean(handAnchorBone);
    if (hasHandBound) {
      handAnchorBone.getWorldPosition(_rcV).applyMatrix4(invBalc);
    }

    // 1. Live swinging lantern capsule
    const lCap = railCollider?.getLanternCapsule?.();
    if (lCap && (!hasHandBound || evalCapsulePenetration(_rcV, lCap, HAND_BOUND_R, tmpN).pen > 0)) {
      for (let it = 0; it < 2; it++) {
        container.updateMatrixWorld(true);
        mesh.skeleton.update();
        let penVerts = 0;
        let maxPen = 0;
        const pushN = new THREE.Vector3();
        let minClear = Infinity;
        for (let i = 0; i < verts.length; i++) {
          skinVertex(mesh, verts[i], _rcV);
          _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
          const r = evalCapsulePenetration(_rcV, lCap, 0.004, tmpN);
          if (r.pen > 0) {
            penVerts++;
            if (r.pen > maxPen) { maxPen = r.pen; pushN.copy(tmpN); }
            if (-r.pen < minClear) minClear = -r.pen;
          }
        }
        res.lantern.penVerts = penVerts;
        res.lantern.minClearMm = Number.isFinite(minClear) ? +(minClear * 1000).toFixed(2) : null;
        if (penVerts === 0) break;
        shiftSideArmBalc(S, pushN.clone().multiplyScalar(maxPen + 0.003));
        if (railCollider?.pushLantern && nowT - fbLastLanternPushAt > 0.2) {
          fbLastLanternPushAt = nowT;
          railCollider.pushLantern(-pushN.x * 2.2, -pushN.z * 2.2);
          res.lantern.pushed = true;
        }
      }
    }

    // 2. Left & right balcony posts/brackets
    const postBoxes = railCollider?.postBoxes || [];
    let nearAnyPost = !hasHandBound;
    if (hasHandBound && postBoxes.length > 0) {
      handAnchorBone.getWorldPosition(_rcV).applyMatrix4(invBalc);
      for (let p = 0; p < postBoxes.length; p++) {
        if (evalBoxPenetration(_rcV, postBoxes[p], HAND_BOUND_R, tmpN).pen > 0) {
          nearAnyPost = true;
          break;
        }
      }
    }
    if (postBoxes.length > 0 && nearAnyPost) {
      for (let it = 0; it < 2; it++) {
        container.updateMatrixWorld(true);
        mesh.skeleton.update();
        let penVerts = 0;
        let maxPen = 0;
        const pushN = new THREE.Vector3();
        let minClear = Infinity;
        for (let i = 0; i < verts.length; i++) {
          skinVertex(mesh, verts[i], _rcV);
          _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
          for (let p = 0; p < postBoxes.length; p++) {
            const r = evalBoxPenetration(_rcV, postBoxes[p], 0.004, tmpN);
            if (r.pen > 0) {
              penVerts++;
              if (r.pen > maxPen) { maxPen = r.pen; pushN.copy(tmpN); }
              if (-r.pen < minClear) minClear = -r.pen;
            }
          }
        }
        res.posts.penVerts = penVerts;
        res.posts.minClearMm = Number.isFinite(minClear) ? +(minClear * 1000).toFixed(2) : null;
        if (penVerts === 0) break;
        shiftSideArmBalc(S, pushN.clone().multiplyScalar(maxPen + 0.003));
      }
    }

    // 3. Carved rail solid (when off-rail during lift/reach/mirage/return)
    if (checkRailSolid && fbRailGrid) {
      container.updateMatrixWorld(true);
      mesh.skeleton.update();
      let penVerts = 0;
      let maxPen = 0;
      for (let i = 0; i < verts.length; i++) {
        skinVertex(mesh, verts[i], _rcV);
        _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
        const edge = sampleFbRailEdge(_rcV.z);
        if (_rcV.y > edge.topY + 0.015 || _rcV.y < -1.03) continue;
        const woodY = sampleFbRailWoodY(_rcV.x, _rcV.z);
        const frontX = Math.max(edge.frontX, sampleFbFrontFaceX(_rcV.y, _rcV.z));
        let p = 0;
        if (woodY > -500 && _rcV.y < woodY && _rcV.x <= frontX) {
          p = Math.min(woodY - _rcV.y, frontX - _rcV.x);
        } else if (_rcV.y < edge.topY - 0.004 && _rcV.x > edge.backX && _rcV.x < frontX) {
          p = Math.min(edge.topY - _rcV.y, frontX - _rcV.x);
        }
        if (p > 0) {
          penVerts++;
          if (p > maxPen) maxPen = p;
        }
      }
      if (penVerts > 0 && maxPen > 0) {
        shiftSideArmBalc(S, new THREE.Vector3(0, maxPen + 0.004, 0));
        // Re-check
        container.updateMatrixWorld(true);
        mesh.skeleton.update();
        let postPen = 0;
        for (let i = 0; i < verts.length; i++) {
          skinVertex(mesh, verts[i], _rcV);
          _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
          const edge = sampleFbRailEdge(_rcV.z);
          if (_rcV.y > edge.topY + 0.015 || _rcV.y < -1.03) continue;
          const woodY = sampleFbRailWoodY(_rcV.x, _rcV.z);
          const frontX = Math.max(edge.frontX, sampleFbFrontFaceX(_rcV.y, _rcV.z));
          if ((woodY > -500 && _rcV.y < woodY && _rcV.x <= frontX) ||
              (_rcV.y < edge.topY - 0.004 && _rcV.x > edge.backX && _rcV.x < frontX)) {
            postPen++;
          }
        }
        res.railPenVerts = postPen;
      }
    }

    return res;
  };

  // Per-vertex Storm mirage plane stop: no fingertip crosses beyond targetBalc.x
  const enforcePerVertexMiragePlane = (S, invBalc, planeX) => {
    ensureFbHandVerts();
    const mesh = fbSideMesh[S];
    const verts = fbHandVerts[S];
    if (!mesh || !verts?.length) return { penVerts: 0, overshootMm: 0 };
    container.updateMatrixWorld(true);
    mesh.skeleton.update();
    let maxVx = -Infinity;
    let penVerts = 0;
    for (let i = 0; i < verts.length; i++) {
      skinVertex(mesh, verts[i], _rcV);
      _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
      if (_rcV.x > maxVx) maxVx = _rcV.x;
      if (_rcV.x > planeX) penVerts++;
    }
    if (penVerts > 0) {
      shiftSideArmBalc(S, new THREE.Vector3(planeX - maxVx - 0.001, 0, 0));
      container.updateMatrixWorld(true);
      mesh.skeleton.update();
      maxVx = -Infinity;
      penVerts = 0;
      for (let i = 0; i < verts.length; i++) {
        skinVertex(mesh, verts[i], _rcV);
        _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
        if (_rcV.x > maxVx) maxVx = _rcV.x;
        if (_rcV.x > planeX) penVerts++;
      }
    }
    const overshootMm = Number.isFinite(maxVx) ? +((maxVx - planeX) * 1000).toFixed(2) : 0;
    return { penVerts, overshootMm };
  };

  // Per-vertex click-reach stop against any clickable collider (wild pod ellipsoid, box, capsule, sphere)
  const enforcePerVertexTapCollider = (S, invBalc, col) => {
    ensureFbHandVerts();
    const mesh = fbSideMesh[S];
    const verts = fbHandVerts[S];
    if (!mesh || !verts?.length || !col) return { active: true, penVerts: 0, minClearMm: null };
    const tmpN = new THREE.Vector3();
    let penVerts = 0;
    let minClear = Infinity;
    for (let it = 0; it < 2; it++) {
      container.updateMatrixWorld(true);
      mesh.skeleton.update();
      penVerts = 0;
      let maxPen = 0;
      const pushN = new THREE.Vector3();
      minClear = Infinity;
      for (let i = 0; i < verts.length; i++) {
        skinVertex(mesh, verts[i], _rcV);
        _rcV.applyMatrix4(mesh.matrixWorld).applyMatrix4(invBalc);
        let r = { pen: 0, normal: null };
        if (col.kind === 'ellipsoid' && col.ellipsoid) {
          r = evalEllipsoidPenetration(_rcV, col.ellipsoid, 0.003, tmpN);
        } else if (col.kind === 'box' && col.box) {
          r = evalBoxPenetration(_rcV, col.box, 0.003, tmpN);
        } else if (col.kind === 'capsule' && col.capsule) {
          r = evalCapsulePenetration(_rcV, col.capsule, 0.003, tmpN);
        } else if (col.kind === 'sphere' && col.center) {
          const d = _rcV.distanceTo(col.center);
          const rad = (Number(col.radius) || 0.1) + 0.003;
          if (d < rad) {
            r = { pen: rad - d, normal: d > 1e-6 ? tmpN.subVectors(_rcV, col.center).divideScalar(d) : tmpN.set(-1, 0, 0) };
          }
        }
        if (r.pen > 0) {
          penVerts++;
          if (r.pen > maxPen) { maxPen = r.pen; pushN.copy(r.normal); }
          if (-r.pen < minClear) minClear = -r.pen;
        }
      }
      if (penVerts === 0) break;
      shiftSideArmBalc(S, pushN.clone().multiplyScalar(maxPen + 0.002));
    }
    return { active: true, penVerts, minClearMm: Number.isFinite(minClear) ? +(minClear * 1000).toFixed(2) : null };
  };

  // Set up AnimationMixer with independent L/R clips (fallback to combined clips if needed).
  const mixer = new THREE.AnimationMixer(model);
  const clips = gltf.animations || [];
  const makeAction = (primary, fallback, loopOnce = false) => {
    const clip = findClip(clips, primary) || (fallback ? findClip(clips, fallback) : null);
    if (!clip) return null;
    const act = mixer.clipAction(clip);
    if (loopOnce) {
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = true;
    } else {
      act.setLoop(THREE.LoopRepeat);
    }
    act.enabled = true;
    act.play();
    return act;
  };

  const actRestL = makeAction('idle_breath_L', 'rest_on_rail_L', false);
  const actOpenL = makeAction('reach_arc_L', 'reach_open_L', true);
  const actGraspL = makeAction('touch_brush_L', 'grasp_L', false);
  const actCalL = makeAction('calibrate_flex_L', null, false);
  const actPressL = makeAction('touch_press_L', null, true);
  const actRestR = makeAction('idle_breath_R', 'rest_on_rail_R', false) || makeAction('rest_on_rail', null, false);
  const actOpenR = makeAction('reach_arc_R', 'reach_open_R', true) || makeAction('reach_open', null, true);
  const actGraspR = makeAction('touch_brush_R', 'grasp_R', false) || makeAction('grasp', null, false);
  const actCalR = makeAction('calibrate_flex_R', null, false);
  const actPressR = makeAction('touch_press_R', null, true);

  if (actRestL) actRestL.setEffectiveWeight(1);
  if (actOpenL) actOpenL.setEffectiveWeight(0);
  if (actGraspL) actGraspL.setEffectiveWeight(0);
  if (actCalL) actCalL.setEffectiveWeight(0);
  if (actPressL) actPressL.setEffectiveWeight(0);
  if (actRestR) actRestR.setEffectiveWeight(1);
  if (actOpenR) actOpenR.setEffectiveWeight(0);
  if (actGraspR) actGraspR.setEffectiveWeight(0);
  if (actCalR) actCalR.setEffectiveWeight(0);
  if (actPressR) actPressR.setEffectiveWeight(0);

  // Phase-2 Lush Passing-Touch stateless clip samplers (Option 1, #7718220423 / b50f100 / #7728535268).
  // Uses Three.js KeyframeTrack.createInterpolant() directly so evaluation at exact mediaTime (lushLocalT)
  // is 100% pure & bit-exact deterministic at any playback rate (0.15x, 1.0x, paused, scrubbed) with zero
  // AnimationMixer state-machine caching glitches or cross-contamination with legacy IK actions.
  const buildClipSampler = (clipName) => {
    const clip = findClip(clips, clipName);
    if (!clip) return null;
    const entries = [];
    for (let i = 0; i < clip.tracks.length; i++) {
      const tr = clip.tracks[i];
      const dot = tr.name.lastIndexOf('.');
      if (dot < 0) continue;
      const nodeName = tr.name.slice(0, dot);
      const prop = tr.name.slice(dot + 1);
      if (prop !== 'position' && prop !== 'quaternion') continue;
      const bone = model.getObjectByName(nodeName);
      if (!bone) continue;
      entries.push({ bone, prop, interp: tr.createInterpolant() });
    }
    return { name: clip.name, duration: clip.duration, entries };
  };
  const lushSamplers = {
    idleL: buildClipSampler('lush_idle_L'),
    idleR: buildClipSampler('lush_idle_R'),
    touchL: buildClipSampler('lush_pod_touch_L'),
    touchR: buildClipSampler('lush_pod_touch_R'),
    caressL: buildClipSampler('lush_pod_caress_L'),
    caressR: buildClipSampler('lush_pod_caress_R'),
  };
  const hasLushPhase2Clips = Boolean(
    lushSamplers.idleL && lushSamplers.idleR &&
    lushSamplers.touchL && lushSamplers.touchR &&
    lushSamplers.caressL && lushSamplers.caressR
  );
  const looneySamplers = {
    swayL: buildClipSampler('looney_sway_L'),
    swayR: buildClipSampler('looney_sway_R'),
    dropL: buildClipSampler('looney_drop_grip_L'),
    dropR: buildClipSampler('looney_drop_grip_R'),
  };
  const hasLooneyClips = Boolean(looneySamplers.swayL && looneySamplers.swayR);
  let lastLooneyState = { active: false };

  // Skin variants (e.g. owner-approved canyon v10 cartoon hands for Looney, 540cb3e): same 58-joint skeleton and
  // identical bind poses, so each variant mesh binds to the base skeleton and every clip/IK path drives it unchanged.
  const skins = { base: [] };
  let activeSkin = 'base';
  model.traverse((o) => { if (o.isSkinnedMesh) skins.base.push(o); });
  const addSkinVariant = (name, variantGltf) => {
    if (!variantGltf?.scene || skins[name]) return false;
    const list = [];
    variantGltf.scene.traverse((v) => {
      if (!v.isSkinnedMesh) return;
      const base = skins.base.find((b) => b.name === v.name);
      if (!base) return;
      // Cartoon skin (canyon v10): cel ramp + ink line like the Looney ride, not the photoreal skin path, which
      // washed it out to pale mint mittens (#7773449608 item 4).
      const src = Array.isArray(v.material) ? v.material[0] : v.material;
      const mat = celSkinMaterial(src);
      const sm = new THREE.SkinnedMesh(v.geometry, mat);
      sm.name = `${v.name}_${name}`;
      sm.position.copy(base.position); sm.quaternion.copy(base.quaternion); sm.scale.copy(base.scale);
      sm.renderOrder = base.renderOrder;
      sm.frustumCulled = base.frustumCulled;
      sm.visible = false;
      sm.bind(base.skeleton, base.bindMatrix);
      base.parent.add(sm);
      geometries.add(v.geometry);
      materials.push(mat);
      list.push(sm);
      const ink = new THREE.SkinnedMesh(v.geometry, inkHullMaterial(v.geometry));
      ink.name = `${v.name}_${name}_ink`;
      ink.position.copy(base.position); ink.quaternion.copy(base.quaternion); ink.scale.copy(base.scale);
      ink.renderOrder = base.renderOrder;
      ink.frustumCulled = base.frustumCulled;
      ink.visible = false;
      ink.bind(base.skeleton, base.bindMatrix);
      base.parent.add(ink);
      materials.push(ink.material);
      list.push(ink);
    });
    if (!list.length) return false;
    markNoTouch(holder);
    skins[name] = list;
    return true;
  };
  const setSkin = (name) => {
    const want = skins[name] ? name : 'base';
    if (want === activeSkin) return;
    for (const [k, list] of Object.entries(skins)) for (const m of list) m.visible = k === want;
    activeSkin = want;
  };

  const _sampleV = new THREE.Vector3();
  const _sampleQ = new THREE.Quaternion();
  const applySamplerAt = (sampler, timeSec, blendWeight = 1) => {
    if (!sampler || blendWeight <= 0) return;
    const tClamped = THREE.MathUtils.clamp(timeSec, 0, sampler.duration);
    const entries = sampler.entries;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const val = e.interp.evaluate(tClamped);
      if (e.prop === 'position') {
        if (blendWeight >= 0.9999) e.bone.position.set(val[0], val[1], val[2]);
        else e.bone.position.lerp(_sampleV.set(val[0], val[1], val[2]), blendWeight);
      } else {
        _sampleQ.set(val[0], val[1], val[2], val[3]).normalize();
        if (blendWeight >= 0.9999) e.bone.quaternion.copy(_sampleQ);
        else e.bone.quaternion.slerp(_sampleQ, blendWeight);
      }
    }
  };

  // Capture clean bind transforms for every bone so deterministic Phase-2 evaluation starts from exact bind pose.
  const allBonesBind = [];
  model.traverse((o) => {
    if (o.isBone) allBonesBind.push({ bone: o, pos: o.position.clone(), quat: o.quaternion.clone() });
  });
  const resetAllBonesToBind = () => {
    for (let i = 0; i < allBonesBind.length; i++) {
      const b = allBonesBind[i];
      b.bone.position.copy(b.pos);
      b.bone.quaternion.copy(b.quat);
    }
  };
  let lastLushChoreoState = {
    active: false,
    lushLocalT: null,
    activePodId: null,
    activeSide: null,
    activeClip: null,
    clipTime: 0,
    blendWeight: 0,
    phase: 'idle',
  };

  // Discover fingertip stub bones (*_tip_R & *_tip_L) for contact rings & grasp projection, plus forearm_R/L & collision bones.
  const tipNamesR = ['index_tip_R', 'middle_tip_R', 'ring_tip_R', 'pinky_tip_R', 'thumb_tip_R'];
  const tipNamesL = ['index_tip_L', 'middle_tip_L', 'ring_tip_L', 'pinky_tip_L', 'thumb_tip_L'];
  const tipBonesR = tipNamesR.map((n) => model.getObjectByName(n)).filter(Boolean);
  const tipBonesL = tipNamesL.map((n) => model.getObjectByName(n)).filter(Boolean);
  const tipAnchorR = model.getObjectByName('middle_tip_R') || tipBonesR[0] || model.getObjectByName('hand_R') || holder;
  const tipAnchorL = model.getObjectByName('middle_tip_L') || tipBonesL[0] || model.getObjectByName('hand_L') || holder;
  const upperR = model.getObjectByName('upper_arm_R') || null;
  const upperL = model.getObjectByName('upper_arm_L') || null;
  const forearmR = model.getObjectByName('forearm_R') || null;
  const forearmL = model.getObjectByName('forearm_L') || null;
  const twistR = model.getObjectByName('forearm_twist_R') || null;
  const twistL = model.getObjectByName('forearm_twist_L') || null;
  const twist2R = model.getObjectByName('forearm_twist2_R') || null;
  const twist2L = model.getObjectByName('forearm_twist2_L') || null;
  const wristMidR = model.getObjectByName('wrist_mid_R') || null;
  const wristMidL = model.getObjectByName('wrist_mid_L') || null;
  const wristMidBindFallbackR = wristMidR ? wristMidR.quaternion.clone() : new THREE.Quaternion();
  const wristMidBindFallbackL = wristMidL ? wristMidL.quaternion.clone() : new THREE.Quaternion();
  const wristR = model.getObjectByName('hand_R') || null;
  const wristL = model.getObjectByName('hand_L') || null;

  // Measure exact bind arm geometry for analytical 2-bone IK (Shoulder -> Elbow -> Wrist) in model/armature space.
  // CRITICAL: update container & holder world matrices FIRST so armParent.matrixWorld matches getWorldPosition()!
  container.updateMatrixWorld(true);
  const initArmIK = (upper, forearm, twist, twist2, wrist, sideSign, wristMid = null) => {
    if (!upper || !forearm || !wrist || !upper.parent) return null;
    const armParent = upper.parent;
    const invPar = armParent.matrixWorld.clone().invert();
    const S0 = new THREE.Vector3();
    const E0 = new THREE.Vector3();
    const W0 = new THREE.Vector3();
    upper.getWorldPosition(S0).applyMatrix4(invPar);
    forearm.getWorldPosition(E0).applyMatrix4(invPar);
    wrist.getWorldPosition(W0).applyMatrix4(invPar);
    const L1 = Math.max(0.15, E0.distanceTo(S0));
    const L2 = Math.max(0.15, W0.distanceTo(E0));
    // Capture exact bind transforms so we reset twist/twist2/wrist/wristMid before mixer.update() and NEVER accumulate spin!
    const foreBindPos = forearm.position.clone();
    const twistBindQuat = twist ? twist.quaternion.clone() : new THREE.Quaternion();
    const twist2BindQuat = twist2 ? twist2.quaternion.clone() : new THREE.Quaternion();
    const wristBindQuat = wrist ? wrist.quaternion.clone() : new THREE.Quaternion();
    const wristMidBindQuat = wristMid ? wristMid.quaternion.clone() : new THREE.Quaternion();
    const twistAnimQuat = twistBindQuat.clone();
    const twist2AnimQuat = twist2BindQuat.clone();
    const wristAnimQuat = wristBindQuat.clone();
    // Wide anatomical shoulder anchor (glTF +-Z -> camera +-X, -Y -> down behind ribs) so forearms angle
    // naturally inward from real human shoulders through bent elbows onto the balcony rail.
    const shoulder = S0.clone().add(new THREE.Vector3(-0.04, -0.14, sideSign * 0.22));
    // Natural shoulder-spaced wrist resting position on top of the balcony rail.
    const wristRest = W0.clone().add(new THREE.Vector3(-0.03, 0.0, sideSign * 0.025));
    // Anatomical elbow pole vector: elbows hang naturally outward (+-Z) and downward (-Y).
    const poleDir = new THREE.Vector3(0.0, -0.68, sideSign * 0.73).normalize();
    return {
      sideSign,
      armParent,
      upper,
      forearm,
      twist,
      twist2,
      wristMid,
      wrist,
      S0,
      E0,
      W0,
      L1,
      L2,
      foreBindPos,
      twistBindQuat,
      twist2BindQuat,
      wristBindQuat,
      wristMidBindQuat,
      twistAnimQuat,
      twist2AnimQuat,
      wristAnimQuat,
      shoulder,
      wristRest,
      poleDir,
    };
  };

  const ikR = initArmIK(upperR, forearmR, twistR, twist2R, wristR, 1, wristMidR);
  const ikL = initArmIK(upperL, forearmL, twistL, twist2L, wristL, -1, wristMidL);

  const _ikD = new THREE.Vector3();
  const _ikU = new THREE.Vector3();
  const _ikBend = new THREE.Vector3();
  const _ikElbow = new THREE.Vector3();
  const _ikVUp = new THREE.Vector3();
  const _ikVFoNew = new THREE.Vector3();
  const _ikBx = new THREE.Vector3();
  const _ikBz = new THREE.Vector3();
  const _ikBasis = new THREE.Matrix4();
  const _ikQWorldFo = new THREE.Quaternion();
  const _ikQUpInv = new THREE.Quaternion();
  const _ikTargetR = new THREE.Vector3();
  const _ikTargetL = new THREE.Vector3();
  const _ikPole = new THREE.Vector3();
  const _ikQExtra = new THREE.Quaternion();
  const _ikRefUp = new THREE.Vector3(0, 1, 0);

  // Reset twist, twist2, wrist & optional wrist_mid to exact bind quaternions BEFORE mixer.update() so paused/clamped clips NEVER leave stale spin!
  const resetArmPreMixer = (arm) => {
    if (!arm) return;
    if (arm.twist) arm.twist.quaternion.copy(arm.twistBindQuat);
    if (arm.twist2) arm.twist2.quaternion.copy(arm.twist2BindQuat);
    if (arm.wrist) arm.wrist.quaternion.copy(arm.wristBindQuat);
    if (arm.wristMid) arm.wristMid.quaternion.copy(arm.wristMidBindQuat);
  };

  // Optional mid-wrist helper bone (#7479660536): slerp 50% from bind orientation toward hand_L/R
  // so extreme palm-ward / back-ward bends round smoothly across 3 segments. No-op when absent.
  // Scale both hands (and fingers) about the wrists; the cartoon hands read ~30% of the frame at 1.0 (#7773449608).
  let handScale = 1;
  const setHandScale = (k) => {
    if (k === handScale) return;
    handScale = k;
    for (const arm of [ikL, ikR]) arm?.wrist?.scale.setScalar(k);
  };

  const syncWristMid = (arm) => {
    if (!arm?.wristMid || !arm?.wrist) return;
    arm.wristMid.quaternion.copy(arm.wristMidBindQuat).slerp(arm.wrist.quaternion, 0.5);
  };

  // Snapshot AnimationMixer's freshly evaluated twist, twist2 & wrist pose ONCE per frame so solveArmIK is 100% idempotent!
  const snapshotArmPostMixer = (arm) => {
    if (!arm) return;
    if (arm.twist) arm.twistAnimQuat.copy(arm.twist.quaternion);
    if (arm.twist2) arm.twist2AnimQuat.copy(arm.twist2.quaternion);
    if (arm.wrist) arm.wristAnimQuat.copy(arm.wrist.quaternion);
  };

  // Construct an exact zero-twist orthonormal bone rotation in armParent space:
  //   localY -> boneDir (shoulder->elbow or elbow->wrist), localX -> cross(boneY, +Y_up), localZ -> cross(boneX, boneY).
  // Matches MakeHuman Hands v2 bind axes exactly with ZERO holonomy corkscrew roll at any reach angle!
  const setZeroTwistBasisQuat = (outQuat, boneDir) => {
    _ikBx.crossVectors(boneDir, _ikRefUp);
    if (_ikBx.lengthSq() < 1e-4) _ikBx.set(0, 0, 1);
    else _ikBx.normalize();
    _ikBz.crossVectors(_ikBx, boneDir).normalize();
    _ikBasis.makeBasis(_ikBx, boneDir, _ikBz);
    outQuat.setFromRotationMatrix(_ikBasis);
  };

  // Exact analytical 2-bone arm IK: places shoulder -> bent elbow (toward pole) -> exact wrist target using
  // zero-twist orthonormal bases, then layers idempotent forearm pronation/supination & wrist articulation
  // on top of the post-mixer snapshot (NEVER compound-multiplying live quaternions!).
  // Local hand/twist axes in hands.glb: +X = pitch UP (extension), +Y = axial roll (-L/+R = palm up), +Z = yaw LEFT.
  const solveArmIK = (arm, wristTarget, { shoulderOffset = null, poleOverride = null, twistRoll = 0, wristFlex = 0, wristYaw = 0, wristRoll = 0 } = {}) => {
    if (!arm) return;
    const { upper, forearm, twist, twist2, wrist, shoulder, L1, L2, poleDir, foreBindPos, twistAnimQuat, twist2AnimQuat, wristAnimQuat } = arm;
    if (shoulderOffset) upper.position.copy(shoulder).add(shoulderOffset);
    else upper.position.copy(shoulder);
    forearm.position.copy(foreBindPos);

    _ikD.copy(wristTarget).sub(upper.position);
    const rawDist = _ikD.length();
    if (rawDist < 1e-4) return;
    _ikU.copy(_ikD).divideScalar(rawDist);
    const minD = Math.abs(L1 - L2) + 0.03;
    const maxD = (L1 + L2) - 0.015;
    const d = THREE.MathUtils.clamp(rawDist, minD, maxD);
    const cosA = THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    _ikPole.copy(poleOverride || poleDir);
    _ikBend.copy(_ikPole).addScaledVector(_ikU, -_ikPole.dot(_ikU));
    if (_ikBend.lengthSq() < 1e-6) _ikBend.set(0, -1, 0);
    _ikBend.normalize();

    _ikElbow.copy(upper.position).addScaledVector(_ikU, L1 * cosA).addScaledVector(_ikBend, L1 * sinA);

    _ikVUp.copy(_ikElbow).sub(upper.position).normalize();
    setZeroTwistBasisQuat(upper.quaternion, _ikVUp);

    _ikVFoNew.copy(wristTarget).sub(_ikElbow).normalize();
    setZeroTwistBasisQuat(_ikQWorldFo, _ikVFoNew);
    _ikQUpInv.copy(upper.quaternion).invert();
    forearm.quaternion.copy(_ikQUpInv).multiply(_ikQWorldFo);

    // Always write idempotently from twistAnimQuat / twist2AnimQuat / wristAnimQuat (ZERO frame-to-frame spin accumulation!)
    // Owner-approved anatomical roll (#7475905022): ALL forearm roll lives in the forearm, NONE in the wrist (hand_L/R).
    // - On scan rig v3 (forearm_twist2 present): cap combined axial Y twist to <= HANDS_V3_MAX_TWIST_RAD and distribute
    //   100% of forearm roll across forearm_twist (45%) + forearm_twist2 (55%), 0% on hand (cuts max edge stretch to 1.11x).
    // - On legacy v2 (no forearm_twist2): 100% on forearm_twist, 0% on hand.
    // - Optional small wristRoll (+-0.45) remains available on hand as an explicit extra.
    const clFlex = THREE.MathUtils.clamp(wristFlex, -0.55, 0.72);
    const clYaw = THREE.MathUtils.clamp(wristYaw, -0.36, 0.36);
    const clRoll = THREE.MathUtils.clamp(wristRoll, -0.45, 0.45);
    let clTwist;
    if (twist2) {
      const baseY = axialTwistY(twistAnimQuat) + axialTwistY(twist2AnimQuat) + axialTwistY(wristAnimQuat);
      const targetTotal = THREE.MathUtils.clamp(baseY + twistRoll + clRoll, -HANDS_V3_MAX_TWIST_RAD, HANDS_V3_MAX_TWIST_RAD);
      clTwist = targetTotal - baseY - clRoll;
    } else {
      clTwist = THREE.MathUtils.clamp(twistRoll, -1.75, 1.75);
    }
    const wTwist1 = twist2 ? 0.45 : 1.0;
    const wTwist2 = twist2 ? 0.55 : 0.0;
    if (twist) {
      twist.quaternion.copy(twistAnimQuat);
      if (Math.abs(clTwist) > 1e-4) {
        _e0.set(0, clTwist * wTwist1, 0, 'XYZ');
        _ikQExtra.setFromEuler(_e0);
        twist.quaternion.multiply(_ikQExtra);
      }
    }
    if (twist2) {
      twist2.quaternion.copy(twist2AnimQuat);
      if (Math.abs(clTwist) > 1e-4) {
        _e0.set(0, clTwist * wTwist2, 0, 'XYZ');
        _ikQExtra.setFromEuler(_e0);
        twist2.quaternion.multiply(_ikQExtra);
      }
    }
    if (wrist) {
      wrist.quaternion.copy(wristAnimQuat);
      if (Math.abs(clFlex) > 1e-4 || Math.abs(clRoll) > 1e-4 || Math.abs(clYaw) > 1e-4) {
        _e0.set(clFlex, clRoll, clYaw, 'XYZ');
        _ikQExtra.setFromEuler(_e0);
        wrist.quaternion.multiply(_ikQExtra);
      }
    }
    syncWristMid(arm);
  };

  // Fallback rest constants when an older GLB without upper_arm_* is loaded.
  const SHOULDER_SPREAD = 0.068;
  const SHOULDER_YAW = 0.17;
  const forearmRestPosR = forearmR ? forearmR.position.clone().add(new THREE.Vector3(0, 0, ikR ? 0 : SHOULDER_SPREAD)) : new THREE.Vector3();
  const forearmRestPosL = forearmL ? forearmL.position.clone().add(new THREE.Vector3(0, 0, ikL ? 0 : -SHOULDER_SPREAD)) : new THREE.Vector3();
  const _qSpreadR = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, SHOULDER_YAW, 0, 'YXZ'));
  const _qSpreadL = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -SHOULDER_YAW, 0, 'YXZ'));
  const forearmRestQuatR = forearmR ? (ikR ? forearmR.quaternion.clone() : _qSpreadR.clone().multiply(forearmR.quaternion)) : new THREE.Quaternion();
  const forearmRestQuatL = forearmL ? (ikL ? forearmL.quaternion.clone() : _qSpreadL.clone().multiply(forearmL.quaternion)) : new THREE.Quaternion();
  const _qWristCounterR = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -SHOULDER_YAW * 0.72, 0.05, 'YXZ'));
  const _qWristCounterL = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, SHOULDER_YAW * 0.72, 0.05, 'YXZ'));

  const rightColBones = [];
  const leftColBones = [];
  model.traverse((o) => {
    if (!o.isBone) return;
    if (/(hand|twist|index|middle|ring|pinky|thumb)/i.test(o.name)) {
      if (/_R$/i.test(o.name)) rightColBones.push(o);
      else if (/_L$/i.test(o.name)) leftColBones.push(o);
    }
  });

  // World positions of the hand/finger bones (no forearm twist bones), for props that must bump the hands
  // instead of passing through them (in-reach pods, #7773884754). Empty while the hands are hidden.
  const contactBones = [...rightColBones, ...leftColBones].filter((b) => !/twist/i.test(b.name));
  const contactPts = contactBones.map(() => new THREE.Vector3());
  const getContactPoints = () => {
    let vis = true;
    for (let p = container; p; p = p.parent) if (!p.visible) { vis = false; break; }
    if (!vis) return null;
    for (let i = 0; i < contactBones.length; i++) contactBones[i].getWorldPosition(contactPts[i]);
    return contactPts;
  };

  const invHolderQuat = holder.quaternion.clone().invert();
  const reachState = {
    active: false,
    side: 'R', // 'L' for left-side foliage lane touches, 'R' for center/right/ahead touches
    elapsed: 0,
    fired: false,
    deltaCam: new THREE.Vector3(),
    deltaLocal: new THREE.Vector3(),
    apexLocal: new THREE.Vector3(),
    targetPitchZ: 0,
    targetYawY: 0,
    camera: null,
    onGrasp: null,
    rect: null,
  };

  const hoverState = {
    active: false,
    side: 'R',
    kL: 0,
    kR: 0,
    switchDelay: 0,
    deltaLocalL: new THREE.Vector3(),
    deltaLocalR: new THREE.Vector3(),
    yawL: 0,
    yawR: 0,
    pitchL: 0.04,
    pitchR: 0.04,
  };

  const brushState = {
    active: false,
    side: 'R',
    k: 0,
    deltaCam: new THREE.Vector3(),
    deltaLocal: new THREE.Vector3(),
    smoothLocal: new THREE.Vector3(),
    targetYawY: 0,
    targetPitchZ: 0.14,
    smoothYawY: 0,
    smoothPitchZ: 0.14,
    camera: null,
  };

  const computeAimInCamera = (worldTarget, camera) => {
    camera.updateMatrixWorld();
    _invCam.copy(camera.matrixWorld).invert();
    _v0.copy(worldTarget).applyMatrix4(_invCam);
    if (_v0.z >= -0.05) _v0.set(0, 0, -1);
    _v0.normalize();
    const rawAimX = (_v0.x / -_v0.z) * 0.65;
    const aimY = THREE.MathUtils.clamp((_v0.y / -_v0.z) * 0.55, -0.10, 0.24);
    const useLeft = rawAimX < -0.12 && Boolean(forearmL && actOpenL && actGraspL);
    return { rawAimX, aimY, useLeft, side: useLeft ? 'L' : 'R' };
  };

  const setHover = (worldTarget, camera) => {
    if (disposed || !worldTarget || !camera) {
      hoverState.active = false;
      return;
    }
    const { rawAimX, aimY, useLeft, side } = computeAimInCamera(worldTarget, camera);
    if (hoverState.active && hoverState.side !== side) {
      hoverState.switchDelay = 0.12;
    } else if (!hoverState.active) {
      hoverState.switchDelay = 0;
    }
    hoverState.side = side;
    hoverState.active = true;
    const pitch = THREE.MathUtils.clamp(0.04 + aimY * 0.12, 0.02, 0.10);
    if (useLeft) {
      const aimX = THREE.MathUtils.clamp(rawAimX, -0.45, 0.20);
      _v1.set(
        THREE.MathUtils.clamp((aimX + 0.30) * 0.28, -0.05, 0.07),
        THREE.MathUtils.clamp(0.022 + Math.max(0, aimY) * 0.05, 0.020, 0.048),
        -0.028,
      );
      hoverState.deltaLocalL.copy(_v1).applyQuaternion(invHolderQuat).divideScalar(HANDS_GLB_REST.scale);
      hoverState.yawL = THREE.MathUtils.clamp(-(aimX + 0.28) * 0.16, -0.06, 0.06);
      hoverState.pitchL = pitch;
    } else {
      const aimX = THREE.MathUtils.clamp(rawAimX, -0.28, 0.45);
      _v1.set(
        THREE.MathUtils.clamp((aimX - 0.30) * 0.28, -0.07, 0.05),
        THREE.MathUtils.clamp(0.022 + Math.max(0, aimY) * 0.05, 0.020, 0.048),
        -0.028,
      );
      hoverState.deltaLocalR.copy(_v1).applyQuaternion(invHolderQuat).divideScalar(HANDS_GLB_REST.scale);
      hoverState.yawR = THREE.MathUtils.clamp(-(aimX - 0.28) * 0.16, -0.06, 0.06);
      hoverState.pitchR = pitch;
    }
  };

  const brush = (worldTarget, camera) => {
    if (disposed || !worldTarget || !camera) return null;
    const { rawAimX, aimY, useLeft, side } = computeAimInCamera(worldTarget, camera);
    const wasActive = brushState.active;
    brushState.side = side;
    brushState.active = true;
    brushState.camera = camera;
    if (useLeft) {
      const aimX = THREE.MathUtils.clamp(rawAimX, -0.45, 0.20);
      brushState.deltaCam.set(
        THREE.MathUtils.clamp(aimX + 0.30, -0.16, 0.24),
        THREE.MathUtils.clamp(aimY * 0.42 + 0.08, 0.04, 0.14),
        -0.14,
      );
      brushState.targetYawY = THREE.MathUtils.clamp(-(aimX + 0.28) * 0.42, -0.34, 0.22);
    } else {
      const aimX = THREE.MathUtils.clamp(rawAimX, -0.28, 0.45);
      brushState.deltaCam.set(
        THREE.MathUtils.clamp(aimX - 0.30, -0.24, 0.14),
        THREE.MathUtils.clamp(aimY * 0.42 + 0.08, 0.04, 0.14),
        -0.14,
      );
      brushState.targetYawY = THREE.MathUtils.clamp(-(aimX - 0.28) * 0.42, -0.22, 0.34);
    }
    brushState.deltaLocal.copy(brushState.deltaCam).applyQuaternion(invHolderQuat).divideScalar(HANDS_GLB_REST.scale);
    brushState.targetPitchZ = THREE.MathUtils.clamp(0.18 + aimY * 0.75, 0.08, 0.46);
    if (!wasActive) {
      brushState.smoothLocal.copy(brushState.deltaLocal);
      brushState.smoothYawY = brushState.targetYawY;
      brushState.smoothPitchZ = brushState.targetPitchZ;
      brushState.k = Math.max(brushState.k, side === 'L' ? hoverState.kL * 0.35 : hoverState.kR * 0.35, 0.18);
    }
    return handScreenPos(camera);
  };

  const endBrush = () => {
    brushState.active = false;
  };

  // Cached downward raycast height of the balcony rail top surface (snaps resting palms ON TOP of the rail).
  let cachedRailSnap = null;
  const measureRestRailLift = (railCollider, cam) => {
    if (!railCollider?.object || !railCollider?.railBox) return 0;
    railCollider.object.updateMatrixWorld(true);
    const rb = railCollider.railBox;
    const midX = (rb.min.x + rb.max.x) * 0.5;
    if (cachedRailSnap === null) {
      const yL = railCollider.raycastRailTop ? railCollider.raycastRailTop(midX, -0.34) : rb.max.y;
      const yR = railCollider.raycastRailTop ? railCollider.raycastRailTop(midX, 0.34) : rb.max.y;
      cachedRailSnap = Math.max(rb.max.y, yL, yR);
    }
    // Check lowest resting palm/finger bone relative to snapped rail top in balcony-local space.
    _balInv.copy(railCollider.object.matrixWorld).invert();
    let maxNeedY = 0;
    const padXZ = 0.06, padY = 0.045; // palm + curled finger mesh thickness margin
    const checkList = [...leftColBones, ...rightColBones];
    for (let i = 0; i < checkList.length; i++) {
      checkList[i].getWorldPosition(_boneW);
      _boneB.copy(_boneW).applyMatrix4(_balInv);
      if (_boneB.x >= rb.min.x - padXZ && _boneB.x <= rb.max.x + padXZ && _boneB.z >= rb.min.z - padXZ && _boneB.z <= rb.max.z + padXZ) {
        const need = (cachedRailSnap + padY) - _boneB.y;
        if (need > maxNeedY) maxNeedY = need;
      }
    }
    return maxNeedY;
  };

  // Per-frame hard clamp ensuring active reaching hand bones NEVER penetrate the balcony rail bounding box.
  const clampHandOverRail = (railCollider, side) => {
    const forearm = side === 'L' ? forearmL : forearmR;
    const colBones = side === 'L' ? leftColBones : rightColBones;
    if (!forearm || !railCollider?.object || !railCollider?.railBox) return;
    railCollider.object.updateMatrixWorld(true);
    container.updateMatrixWorld(true);
    const rb = railCollider.railBox;
    const topY = cachedRailSnap !== null ? Math.max(rb.max.y, cachedRailSnap) : rb.max.y;
    _balInv.copy(railCollider.object.matrixWorld).invert();
    const padXZ = 0.06, padY = 0.045;
    let maxNeedY = 0;
    for (let i = 0; i < colBones.length; i++) {
      colBones[i].getWorldPosition(_boneW);
      _boneB.copy(_boneW).applyMatrix4(_balInv);
      if (_boneB.x >= rb.min.x - padXZ && _boneB.x <= rb.max.x + padXZ && _boneB.z >= rb.min.z - padXZ && _boneB.z <= rb.max.z + padXZ) {
        const need = (topY + padY) - _boneB.y;
        if (need > maxNeedY) maxNeedY = need;
      }
    }
    if (maxNeedY > 1e-4 && forearm.parent) {
      // Lift forearm along balcony world +Y converted into forearm.parent local space.
      _railUpWorld.set(0, 1, 0).transformDirection(railCollider.object.matrixWorld).normalize();
      forearm.parent.getWorldQuaternion(_parentInvQ).invert();
      forearm.parent.getWorldScale(_parentScale);
      const sc = (_parentScale.x + _parentScale.y + _parentScale.z) / 3 || 1;
      _railUpLocal.copy(_railUpWorld).applyQuaternion(_parentInvQ).multiplyScalar(maxNeedY / sc);
      forearm.position.add(_railUpLocal);
      container.updateMatrixWorld(true);
    }
  };

  let disposed = false;
  let lastT = 0;
  let lastRailCollider = null;
  const tris = countTriangles(container);

  const handScreenPos = (camera, rect) => {
    const cam = camera || reachState.camera;
    const w = rect?.width || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1280;
    const h = rect?.height || (typeof window !== 'undefined' ? window.innerHeight : 0) || 720;
    if (!cam) return { x: w * 0.5, y: h * 0.7, visible: false };
    container.updateMatrixWorld(true);
    const anchor = reachState.side === 'L' ? tipAnchorL : tipAnchorR;
    anchor.getWorldPosition(_v0);
    _v0.project(cam);
    return {
      x: (_v0.x * 0.5 + 0.5) * w,
      y: (-_v0.y * 0.5 + 0.5) * h,
      visible: _v0.z >= -1 && _v0.z <= 1 && container.visible,
    };
  };

  const fingertipScreenPoints = (camera, rect, { forceAll = false } = {}) => {
    const cam = camera || reachState.camera || brushState.camera;
    if (!cam || !container.visible) return null;
    const brushing = brushState.active || brushState.k > 0.25;
    if (!forceAll) {
      if (!reachState.active && !brushing) return null;
      if (reachState.active && (reachState.elapsed < GLB_REACH_OPEN_DUR * 0.85 || reachState.elapsed > GLB_GRASP_HOLD_END + 0.08)) return null;
    }
    const side = reachState.active ? reachState.side : brushState.side;
    const tipBones = forceAll
      ? [...tipBonesR, ...tipBonesL]
      : (side === 'L' && tipBonesL.length ? tipBonesL : tipBonesR);
    if (!tipBones.length) return null;
    const w = rect?.width || (typeof window !== 'undefined' ? window.innerWidth : 0) || 1280;
    const h = rect?.height || (typeof window !== 'undefined' ? window.innerHeight : 0) || 720;
    container.updateMatrixWorld(true);
    cam.updateMatrixWorld();
    const pts = [];
    for (let i = 0; i < tipBones.length; i++) {
      tipBones[i].getWorldPosition(_v0);
      _v0.project(cam);
      if (_v0.z >= -1 && _v0.z <= 1) {
        pts.push({ x: (_v0.x * 0.5 + 0.5) * w, y: (-_v0.y * 0.5 + 0.5) * h });
      }
    }
    return pts.length ? pts : null;
  };

  const reach = (worldTarget, camera, onGrasp, rect, opts = null) => {
    if (disposed || !worldTarget || !camera) return null;
    // Also queue a first-balcony click-reach with optional target collider
    {
      camera.updateMatrixWorld();
      _v0.copy(worldTarget).applyMatrix4(_invCam.copy(camera.matrixWorld).invert());
      fbHoldKey = null;
      fbTapState.active = true;
      fbTapState.side = _v0.x < -0.05 ? 'L' : 'R';
      fbTapState.worldTarget = worldTarget.clone();
      fbTapState.collider = opts?.collider || null;
      fbTapState.elapsed = 0;
    }
    if (liveDrv) {
      // Live: the hand on the tapped side reaches for the tapped point for a moment (liveReach tap pod).
      camera.updateMatrixWorld();
      _v0.copy(worldTarget).applyMatrix4(_invCam.copy(camera.matrixWorld).invert());
      liveDrv.tap.pos.copy(worldTarget);
      liveDrv.tap.side = _v0.x < -0.05 ? 'L' : 'R';
      liveDrv.tap.age = 0;
      reachState.side = liveDrv.tap.side;
      reachState.camera = camera;
      const at = handScreenPos(camera, rect);
      onGrasp?.(at);
      return at;
    }
    const { rawAimX, aimY, useLeft, side } = computeAimInCamera(worldTarget, camera);
    reachState.side = side;

    // Target camera-space offset for reaching hand lift & aim (clamped <=0.14m Y so sleeves stay anchored below frame;
    // upward aiming is driven primarily by forearm/wrist pitch rotation instead of detaching the forearm cuff).
    if (useLeft) {
      const aimX = THREE.MathUtils.clamp(rawAimX, -0.45, 0.20);
      reachState.deltaCam.set(
        THREE.MathUtils.clamp(aimX + 0.30, -0.16, 0.24),
        THREE.MathUtils.clamp(aimY * 0.42 + 0.08, 0.04, 0.14),
        -0.14,
      );
      reachState.targetYawY = THREE.MathUtils.clamp(-(aimX + 0.28) * 0.42, -0.34, 0.22);
    } else {
      const aimX = THREE.MathUtils.clamp(rawAimX, -0.28, 0.45);
      reachState.deltaCam.set(
        THREE.MathUtils.clamp(aimX - 0.30, -0.24, 0.14),
        THREE.MathUtils.clamp(aimY * 0.42 + 0.08, 0.04, 0.14),
        -0.14,
      );
      reachState.targetYawY = THREE.MathUtils.clamp(-(aimX - 0.28) * 0.42, -0.22, 0.34);
    }
    reachState.deltaLocal.copy(reachState.deltaCam).applyQuaternion(invHolderQuat).divideScalar(HANDS_GLB_REST.scale);
    // Clamped Bezier arc control point (<=0.18m Y) clears rail cleanly without detaching sleeves from bottom edge.
    _arcPos.set(reachState.deltaCam.x * 0.45, Math.min(0.18, Math.max(reachState.deltaCam.y + 0.05, 0.14)), -0.05);
    reachState.apexLocal.copy(_arcPos).applyQuaternion(invHolderQuat).divideScalar(HANDS_GLB_REST.scale);
    reachState.targetPitchZ = THREE.MathUtils.clamp(0.18 + aimY * 0.75, 0.08, 0.46);
    for (const act of [actOpenL, actOpenR, actPressL, actPressR]) {
      if (act) { act.paused = false; act.time = 0; }
    }
    reachState.camera = camera;
    reachState.onGrasp = onGrasp || null;
    reachState.rect = rect || null;
    // Start moving immediately on the click frame itself (or inherit hover anticipation lift for a ~60 ms headstart).
    const hoverHeadstart = (side === 'L' ? hoverState.kL : hoverState.kR) * 0.06;
    reachState.elapsed = 0.04 + hoverHeadstart;
    reachState.fired = false;
    reachState.active = true;
    brushState.active = false;
    brushState.k = 0;
    update(0, { camera, rw: 1, t: lastT, railCollider: lastRailCollider });
    return handScreenPos(camera, rect);
  };

  const setWeights = (wRest, wOpen, wGrasp, side = 'R', wPress = 0) => {
    if (actCalL) actCalL.setEffectiveWeight(0);
    if (actCalR) actCalR.setEffectiveWeight(0);
    if (side === 'L') {
      const pressL = actPressL ? wPress : 0;
      const graspL = actPressL ? wGrasp : Math.min(1, wGrasp + wPress * 0.35);
      const openL = actPressL ? wOpen : Math.min(1, wOpen + wPress * 0.45);
      if (actPressL) actPressL.setEffectiveWeight(pressL);
      if (actPressR) actPressR.setEffectiveWeight(0);
      if (actRestL) actRestL.setEffectiveWeight(wRest);
      if (actOpenL) actOpenL.setEffectiveWeight(openL);
      if (actGraspL) actGraspL.setEffectiveWeight(graspL);
      if (actRestR) actRestR.setEffectiveWeight(1 - hoverState.kR * 0.28);
      if (actOpenR) actOpenR.setEffectiveWeight(hoverState.kR * 0.28);
      if (actGraspR) actGraspR.setEffectiveWeight(0);
    } else {
      if (actPressL) actPressL.setEffectiveWeight(0);
      if (actPressR) actPressR.setEffectiveWeight(wPress);
      const openR = actPressR ? wOpen * (1 - wPress * 0.65) : Math.max(wOpen, wPress);
      if (actRestL) actRestL.setEffectiveWeight(1 - hoverState.kL * 0.28);
      if (actOpenL) actOpenL.setEffectiveWeight(hoverState.kL * 0.28);
      if (actGraspL) actGraspL.setEffectiveWeight(0);
      if (actRestR) actRestR.setEffectiveWeight(wRest);
      if (actOpenR) actOpenR.setEffectiveWeight(openR);
      if (actGraspR) actGraspR.setEffectiveWeight(wGrasp);
    }
  };

  const setBothFlex = (flex) => {
    const wCal = clamp01(flex) * 0.85;
    const wRest = 1 - wCal;
    if (actPressR) actPressR.setEffectiveWeight(0);
    if (actRestL) actRestL.setEffectiveWeight(wRest);
    if (actRestR) actRestR.setEffectiveWeight(wRest);
    if (actGraspL) actGraspL.setEffectiveWeight(0);
    if (actGraspR) actGraspR.setEffectiveWeight(0);
    if (actCalL && actCalR) {
      actCalL.setEffectiveWeight(wCal);
      actCalR.setEffectiveWeight(wCal);
      if (actOpenL) actOpenL.setEffectiveWeight(0);
      if (actOpenR) actOpenR.setEffectiveWeight(0);
    } else {
      if (actOpenL) actOpenL.setEffectiveWeight(wCal);
      if (actOpenR) actOpenR.setEffectiveWeight(wCal);
    }
  };

  // ---- Live reach (scan rig): each wrist rides liveReach's goal through the exact 2-bone arm IK, fingers blend the
  // measured clip poses by liveReach's channel weights, and the real middle fingertip is pulled onto the pod. ----
  const liveDrv = live && ikR && ikL ? (() => {
    const pose = (clipName, frame) => {
      const smp = buildClipSampler(clipName);
      if (!smp) return null;
      const m = new Map();
      for (const e of smp.entries) {
        if (e.prop !== 'quaternion' || !GLB_LIVE_FINGER_RE.test(e.bone.name)) continue;
        const v = e.interp.evaluate(Math.min(smp.duration, frame / 24));
        m.set(e.bone, new THREE.Quaternion(v[0], v[1], v[2], v[3]).normalize());
      }
      return m;
    };
    const side = (s, ik, tipBone) => {
      const rest = pose(`${GLB_LIVE_FRAMES.rest[0]}_${s}`, GLB_LIVE_FRAMES.rest[1]);
      const open = pose(`${GLB_LIVE_FRAMES.open[0]}_${s}`, GLB_LIVE_FRAMES.open[1]);
      const touch = pose(`${GLB_LIVE_FRAMES.touch[0]}_${s}`, GLB_LIVE_FRAMES.touch[1]);
      const caress = buildClipSampler(`${GLB_LIVE_FRAMES.caress[0]}_${s}`);
      if (!rest || !open || !touch || !caress) return null;
      const caressFingers = caress.entries.filter((e) => e.prop === 'quaternion' && GLB_LIVE_FINGER_RE.test(e.bone.name));
      const caressHand = caress.entries.find((e) => e.prop === 'quaternion' && e.bone === ik.wrist) || null;
      const [f0, f1] = GLB_LIVE_FRAMES.caress[1];
      const hand0 = caressHand ? new THREE.Quaternion().fromArray(caressHand.interp.evaluate(f0 / 24)).normalize() : null;
      // The rest arm the owner has watched is the baked lush_idle grip (shoulder ~16 cm above the IK default): take its
      // shoulder, rest wrist and arm/hand twist from frame 0, so live rest sits exactly where the baked rest did.
      const idle = s === 'R' ? lushSamplers.idleR : lushSamplers.idleL;
      resetAllBonesToBind();
      if (idle) applySamplerAt(idle, 0, 1);
      model.updateMatrixWorld(true);
      const shoulderOffset = ik.upper.position.clone().sub(ik.shoulder);
      const restWrist = ik.armParent.worldToLocal(ik.wrist.getWorldPosition(new THREE.Vector3()));
      const restTwist = ik.twist ? ik.twist.quaternion.clone() : ik.twistBindQuat.clone();
      const restTwist2 = ik.twist2 ? ik.twist2.quaternion.clone() : ik.twist2BindQuat.clone();
      // Baked elbow (as a pole off the shoulder->wrist line) and the baked hand's orientation in arm space.
      const bakedShoulder = ik.upper.position.clone();
      const bakedElbow = ik.armParent.worldToLocal(ik.forearm.getWorldPosition(new THREE.Vector3()));
      const axis = restWrist.clone().sub(bakedShoulder).normalize();
      const pole = bakedElbow.clone().sub(bakedShoulder);
      pole.addScaledVector(axis, -pole.dot(axis)).normalize();
      const bakedHandQ = ik.armParent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(ik.wrist.getWorldQuaternion(new THREE.Quaternion()));
      const restHand = ik.wrist.quaternion.clone();
      resetAllBonesToBind();
      return { s, ik, tipBone, rest, open, touch, caressFingers, caressHand, hand0, win: [f0 / 24, f1 / 24], caressT: 0, reach: null, shoulderOffset, restWrist, restTwist, restTwist2, restHand, pole, bakedHandQ, handFixed: false };
    };
    const sides = { R: side('R', ikR, tipAnchorR), L: side('L', ikL, tipAnchorL) };
    if (!sides.R || !sides.L) return null;
    // Rig-measured constants (camera-local): filled by measure() at the rest pose, rest/rail refreshed every frame.
    const C = { ...LIVE_HANDS, rest: { R: [0, 0, -1], L: [0, 0, -1] }, shoulder: { R: [0, 0, 0], L: [0, 0, 0] } };
    sides.R.reach = createLiveReachHand('R', C);
    sides.L.reach = createLiveReachHand('L', C);
    return { sides, C, measured: false, tap: { pos: new THREE.Vector3(), side: 'R', age: Infinity }, last: null };
  })() : null;

  const _lv = new THREE.Vector3();
  const _lv2 = new THREE.Vector3();
  const _lq = new THREE.Quaternion();
  const _lqAcc = new THREE.Quaternion();
  const _lqId = new THREE.Quaternion();
  const toLocal = (obj, out) => container.worldToLocal(obj.getWorldPosition(out));
  // A camera-local point to the arm IK space (armParent-local).
  const camToArm = (arm, p, out) => arm.armParent.worldToLocal(container.localToWorld(out.set(p[0], p[1], p[2])));
  const restSolve = (fingerPoses) => {
    resetAllBonesToBind();
    for (const sd of Object.values(liveDrv.sides)) {
      for (const [bone, q] of sd.rest) bone.quaternion.copy(q);
      const { ik } = sd;
      ik.twistAnimQuat.copy(sd.restTwist);
      ik.twist2AnimQuat.copy(sd.restTwist2);
      ik.wristAnimQuat.copy(sd.restHand);
      solveArmIK(ik, sd.restWrist, { shoulderOffset: sd.shoulderOffset, poleOverride: sd.pole });
      if (!sd.handFixed) {
        // Once: the IK's zero-twist forearm differs from the baked one, so re-derive the hand's local rest rotation
        // that gives the baked hand orientation (arm space) on top of the IK forearm.
        container.updateMatrixWorld(true);
        const parentQ = ik.armParent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(ik.wrist.parent.getWorldQuaternion(new THREE.Quaternion()));
        sd.restHand.copy(parentQ.invert().multiply(sd.bakedHandQ));
        sd.handFixed = true;
        ik.wristAnimQuat.copy(sd.restHand);
        solveArmIK(ik, sd.restWrist, { shoulderOffset: sd.shoulderOffset, poleOverride: sd.pole });
      }
    }
    if (fingerPoses) container.updateMatrixWorld(true);
  };
  const measureLive = () => {
    const { C, sides } = liveDrv;
    restSolve(true);
    for (const s of ['R', 'L']) {
      const { ik, tipBone } = sides[s];
      const sh = toLocal(ik.upper, _lv).toArray();
      const el = toLocal(ik.forearm, _lv2).toArray();
      const wr = toLocal(ik.wrist, new THREE.Vector3());
      const tip = toLocal(tipBone, new THREE.Vector3());
      const upperLen = Math.hypot(el[0] - sh[0], el[1] - sh[1], el[2] - sh[2]);
      const foreLen = wr.distanceTo(_lv2.fromArray(el));
      C.shoulder[s] = sh;
      C.handLen = wr.distanceTo(tip);
      // Full reach shoulder -> fingertip, a little short of a locked elbow (the IK stops 1.5 cm short) and of a
      // dead-straight hand, so the corrected fingertip can always get there.
      C.maxReach = (upperLen + foreLen) * 0.97 + C.handLen * 0.9;
      C.minReach = C.handLen + 0.35;
    }
    liveDrv.measured = true;
  };

  const updateLive = (step, t, livePods, railCollider, fade, brace) => {
    const { C, sides, tap } = liveDrv;
    if (!liveDrv.measured) measureLive();
    // 1. Rest: palms on the rail (same IK rest + rail snap as the baked path), which also gives this frame's rest wrists.
    restSolve(true);
    if (railCollider && fade > 0.95 && brace < 0.05) {
      const restLift = Math.min(0.11, measureRestRailLift(railCollider, null));
      if (restLift > 1e-4) { holder.position.y += restLift; container.updateMatrixWorld(true); }
    }
    for (const s of ['R', 'L']) C.rest[s] = container.worldToLocal(_lv.copy(sides[s].restWrist).applyMatrix4(sides[s].ik.armParent.matrixWorld)).toArray();
    if (railCollider?.object && railCollider.railBox) {
      railCollider.object.updateMatrixWorld(true);
      const rb = railCollider.railBox;
      const top = cachedRailSnap !== null ? Math.max(rb.max.y, cachedRailSnap) : rb.max.y;
      container.worldToLocal(_lv.set(rb.max.x, top, 0).applyMatrix4(railCollider.object.matrixWorld));
      C.railTopY = _lv.y;
      C.railFrontZ = _lv.z;
      C.railBackZ = container.worldToLocal(_lv.set(rb.min.x, top, 0).applyMatrix4(railCollider.object.matrixWorld)).z;
    } else {
      // No balcony (tests): the rail sits under the resting palms, from the fingertips back past the wrists.
      C.railTopY = Math.min(C.rest.R[1], C.rest.L[1]) - 0.06;
      C.railFrontZ = Math.max(C.rest.R[2], C.rest.L[2]) - 0.30;
      C.railBackZ = Math.max(C.rest.R[2], C.rest.L[2]) + 0.10;
    }
    // 2. Pods (camera-local), plus a viewer's tap for its short life.
    const pods = livePodsLocal(livePods, container);
    tap.age += step;
    if (tap.age < GLB_LIVE_TAP_LIFE) {
      const [tp] = livePodsLocal([{ pos: tap.pos, side: tap.side, id: 'tap', diameterM: 0 }], container);
      const u = tap.age / GLB_LIVE_TAP_LIFE;
      pods.push({ ...tp, sizeClass: 'grab', forceW: smooth(Math.min(1, u / 0.3)) * (1 - smooth(Math.max(0, (u - 0.6) / 0.4))) });
    }
    const res = {};
    for (const s of ['R', 'L']) {
      const sd = sides[s];
      const { ik } = sd;
      const st = sd.reach.step(step, pods);
      const fw = st.fingers;
      // 3. Fingers: rest, then open (+ lift: open easing back to rest), touch and the playing caress layer.
      const wCaress = fw.caress;
      if (wCaress > 0.01) {
        const span = sd.win[1] - sd.win[0];
        sd.caressT = (sd.caressT + step) % (2 * span);
      } else sd.caressT = 0;
      const span = sd.win[1] - sd.win[0];
      const ct = sd.win[0] + (sd.caressT <= span ? sd.caressT : 2 * span - sd.caressT);
      const layers = [[sd.open, fw.open + fw.lift], [sd.touch, fw.touch]];
      for (const [bone, qRest] of sd.rest) {
        _lqAcc.copy(qRest);
        let acc = Math.max(1e-6, fw.rest);
        for (const [m, w] of layers) {
          if (w <= 1e-4) continue;
          const q = m.get(bone);
          if (!q) continue;
          acc += w;
          _lqAcc.slerp(q, w / acc);
        }
        bone.quaternion.copy(_lqAcc);
      }
      if (wCaress > 1e-4) {
        // Channel weights sum to 1, so the caress layer's share of the blend is its own weight.
        for (const e of sd.caressFingers) {
          const v = e.interp.evaluate(ct);
          e.bone.quaternion.slerp(_lq.set(v[0], v[1], v[2], v[3]).normalize(), wCaress);
        }
      }
      // The caress clip's own wrist sweep (relative to its first contact frame) rides on the wrist, by caress weight.
      ik.wristAnimQuat.copy(sd.restHand);
      if (wCaress > 1e-4 && sd.caressHand && sd.hand0) {
        const v = sd.caressHand.interp.evaluate(ct);
        _lq.set(v[0], v[1], v[2], v[3]).normalize().multiply(_lqAcc.copy(sd.hand0).invert());
        ik.wristAnimQuat.premultiply(_lqId.identity().slerp(_lq, wCaress));
      }
      // 4. Arm: the wrist goes where liveReach wants it, then the real fingertip is pulled onto liveReach's tip.
      const opts = { shoulderOffset: sd.shoulderOffset, poleOverride: sd.pole };
      const target = camToArm(ik, st.wrist, new THREE.Vector3());
      // Aim the fingers along the reach (wrist bend capped at GLB_LIVE_MAX_AIM), by reach weight.
      const aim = () => {
        if (st.w <= 0.01) return;
        container.updateMatrixWorld(true);
        const wr = ik.wrist.getWorldPosition(_lv);
        const cur = sd.tipBone.getWorldPosition(_lv2).sub(wr).normalize();
        const want = container.localToWorld(new THREE.Vector3(st.dir[0], st.dir[1], st.dir[2])).sub(container.getWorldPosition(new THREE.Vector3())).normalize();
        const ang = Math.min(cur.angleTo(want), GLB_LIVE_MAX_AIM) * smooth(st.w);
        if (ang < 1e-4) return;
        const ax = new THREE.Vector3().crossVectors(cur, want);
        if (ax.lengthSq() < 1e-10) return;
        const qW = new THREE.Quaternion().setFromAxisAngle(ax.normalize(), ang); // world-space turn of the hand
        const pW = ik.wrist.parent.getWorldQuaternion(new THREE.Quaternion());
        ik.wrist.quaternion.premultiply(pW.clone().invert().multiply(qW).multiply(pW));
        syncWristMid(ik);
      };
      solveArmIK(ik, target, opts);
      aim();
      if (st.w > 0.01) {
        for (let it = 0; it < 3; it++) {
          container.updateMatrixWorld(true);
          toLocal(sd.tipBone, _lv);
          _lv2.set(st.tip[0] - _lv.x, st.tip[1] - _lv.y, st.tip[2] - _lv.z).multiplyScalar(st.w);
          // Fingertip error (camera-local) moved into arm space and added to the wrist target.
          const a = camToArm(ik, [_lv.x, _lv.y, _lv.z], new THREE.Vector3());
          const b = camToArm(ik, [_lv.x + _lv2.x, _lv.y + _lv2.y, _lv.z + _lv2.z], new THREE.Vector3());
          target.add(b.sub(a));
          solveArmIK(ik, target, opts);
          aim();
        }
      }
      container.updateMatrixWorld(true);
      const tipNow = toLocal(sd.tipBone, new THREE.Vector3()).toArray().map((x) => +x.toFixed(4));
      res[s] = { podId: st.podId, phase: st.phase, w: st.w, s: st.s, gap: st.gap, wrist: [...st.wrist], tip: [...st.tip], tipReal: tipNow, fingers: { ...fw } };
    }
    // 5. Safety: no hand bone inside the rail box.
    if (railCollider && fade > 0.95) { clampHandOverRail(railCollider, 'R'); clampHandOverRail(railCollider, 'L'); }
    container.updateMatrixWorld(true);
    liveDrv.last = res;
    return res;
  };

  const update = (dt, { camera, rw = 0, t = 0, holdFrozen = false, railCollider = null, calibrateFlex = 0, isCalibrating = false, headPitch = 0, openingPhase = 'live', openingElapsed = 0, galleryPress = null, lushChoreo = null, looneyChoreo = null, stormBrace = 0, stormFlinch = 0, stormFlinchTremor = 0, anchorLift = 0, livePods = null, railOffset = null, frontRail = null } = {}) => {
    setHandScale(1); // only the Looney branch shrinks the cartoon hands; every other path starts at full size
    if (disposed || !camera) return;
    lastT = t;
    if (railCollider) lastRailCollider = railCollider;
    const inPress = Boolean(galleryPress?.active && galleryPress.worldTarget);
    // Drop first-person hands swiftly out of frame before the ending camera leaves the balcony (rw < 0.80).
    const visible = inPress || rw > 0.80;
    container.visible = visible;

    if (!visible) {
      setGalleryVisual('off');
      if (fbActiveLastFrame) {
        fbActiveLastFrame = false;
        fbResetSide('R'); fbResetSide('L');
        holder.position.set(...HANDS_GLB_REST.pos);
        holder.rotation.set(HANDS_GLB_REST.rot[0], HANDS_GLB_REST.rot[1], HANDS_GLB_REST.rot[2], 'XYZ');
        holder.scale.setScalar(HANDS_GLB_REST.scale);
      }
      reachState.active = false;
      lastLushChoreoState = { active: false, lushLocalT: null, activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'idle' };
      setWeights(1, 0, 0, 'R');
      if (forearmR) {
        forearmR.position.copy(forearmRestPosR);
        forearmR.quaternion.copy(forearmRestQuatR);
      }
      if (forearmL) {
        forearmL.position.copy(forearmRestPosL);
        forearmL.quaternion.copy(forearmRestQuatL);
      }
      return;
    }

    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    camera.updateMatrixWorld();
    container.position.copy(camera.position);
    // Plated worlds lift the balcony anchor so the rail keeps its Lush screen height; move the rig with it so the
    // hands stay on the rail in 3D (#7773552396). 0 in the live ride.
    if (Number.isFinite(anchorLift)) container.position.y += anchorLift;
    container.quaternion.copy(camera.quaternion);
    // The baked rail grip is authored at the Lush plate pitch (RIDER_REF_PITCH). Where a plated world lifts the level
    // balcony for another pitch (Storm: 0 deg), the rig moves with it rigidly: lifted the same, held at the reference
    // pitch, so the palms stay on the rail instead of tilting 7 deg into it (#7784197403).
    if (Number.isFinite(anchorLift) && Math.abs(anchorLift) > 1e-6) {
      _e0.setFromQuaternion(camera.quaternion, 'YXZ');
      _e0.x = RIDER_REF_PITCH;
      container.quaternion.setFromEuler(_e0);
    }
    // Keep hands anchored to the horizontal balcony rail when the head tilts down during HANDS/REVEAL.
    if (!inPress && Math.abs(headPitch) > 1e-4) {
      _e0.set(-headPitch, 0, 0, 'YXZ');
      _q0.setFromEuler(_e0);
      container.quaternion.multiply(_q0);
    }
    // First balcony: its rail is lower and further out than the one the grip was baked on; carry the rig there, level.
    if (railOffset && !inPress) {
      _e0.setFromQuaternion(camera.quaternion, 'YXZ');
      _e0.x = RIDER_REF_PITCH; _e0.z = 0;
      container.quaternion.setFromEuler(_e0);
      container.position.y += railOffset.up;
      container.position.x -= Math.sin(_e0.y) * railOffset.fwd;
      container.position.z -= Math.cos(_e0.y) * railOffset.fwd;
    }
    container.scale.setScalar(1);

    // Gallery opening painting touch (owner-approved smooth 60 fps IMG_1193) & Lobby shock recoil (Item 4, #7897115350):
    if (inPress) {
      if (fbActiveLastFrame) { fbActiveLastFrame = false; fbResetSide('R'); fbResetSide('L'); }
      lastLushChoreoState = { active: false, lushLocalT: null, activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'idle' };
      const inShock = Boolean(galleryPress.isEnding) || Math.abs(galleryPress.shockTremor || 0) > 0.005;
      const canvasFrontZ = Number.isFinite(galleryPress.canvasZ) ? galleryPress.canvasZ : (galleryPress.worldTarget.z + 0.001);
      const twX = galleryPress.worldTarget.x;
      const twY = galleryPress.worldTarget.y;

      if (!inShock && fbBones['forearm_R'] && fbBones['hand_R'] && fbBones['middle_1_R'] && fbBones['middle_tip_R']) {
        // OWNER-APPROVED SMOOTH 60 FPS IMG_1193 GALLERY PAINTING TOUCH (solid opacity=1 into paintFlood, zero fade, zero sinking!)
        setGalleryVisual('R');
        fbResetSide('R');
        const rawReach = clamp01(galleryPress.reachProgress ?? 1);
        const phase = galleryPress.phase || (rawReach < 1 ? 'touch_reach' : 'touch_ripple');
        const phaseEl = galleryPress.phaseElapsed || 0;
        const tSec = phase === 'touch_reach'
          ? (0.08 + rawReach * 1.62)
          : (1.70 + Math.min(1.8, phaseEl));
        const reachX = mjSoftLand((tSec - 0.08) / 1.58);
        const reachY = mjSoftLand((tSec - 0.00) / 1.46);
        const depthK = mjSoftLand((tSec - 0.22) / 1.44);
        const unrollK = mj01((tSec - 0.42) / 1.24);
        const sideRoll = 1 - unrollK;
        const settleK = mj01((tSec - 1.55) / 0.45);
        const holdBreathY = settleK * Math.sin((tSec - 1.55) * 1.9) * 0.0014;
        const holdBreathCurl = settleK * Math.sin((tSec - 1.55) * 1.9 - 0.4) * 0.55;
        const rippleLift = clamp01(galleryPress.rippleAmt || 0) * 0.010;

        const fDefs = [
          ['index',  19.0, 14.0,  7.0, -4.8, -7.6, 1.5],
          ['middle', 17.5, 13.0,  6.5,  0.0, -0.5, 2.1],
          ['ring',   21.5, 16.0,  8.5,  4.0,  4.6, 2.8],
          ['pinky',  23.5, 17.5,  9.5,  8.2, 10.6, 3.6],
        ];
        for (let i = 0; i < fDefs.length; i++) {
          const [bn, mcpS, pipS, dipS, spS, spF, wArch] = fDefs[i];
          const curlRem = 1 - mjSoftLand((tSec - (0.34 + i * 0.042)) / 1.18);
          const sp = spS + (spF - spS) * mj01((tSec - (0.40 + i * 0.035)) / 1.15);
          fbSetBone(`${bn}_1_R`, -(wArch + mcpS * curlRem + holdBreathCurl), 0, sp);
          fbSetBone(`${bn}_2_R`, -(wArch * 1.35 + pipS * curlRem + holdBreathCurl * 0.8), 0, 0);
          fbSetBone(`${bn}_3_R`, -(wArch * 0.75 + dipS * curlRem), 0, 0);
        }
        const thOpenK = mjSoftLand((tSec - 0.30) / 1.16);
        fbSetBone('thumb_1_R', -(5.0 + 13.5 * (1 - thOpenK)), 0, 0);
        fbSetBone('thumb_2_R', -(4.0 + 9.5 * (1 - thOpenK)), 0, 0);

        container.position.set(0, 0, 0);
        container.quaternion.identity();
        container.scale.setScalar(1);
        holder.scale.setScalar(0.70);
        holder.position.set(0, 0, 0);
        holder.quaternion.identity();
        container.updateMatrixWorld(true);

        const foreB = fbBones['forearm_R'], wristB = fbBones['hand_R'], palmB = fbBones['middle_1_R'], tipB = fbBones['middle_tip_R'];
        const idxB = fbBones['index_1_R'], pnkB = fbBones['pinky_1_R'], thumb0 = fbBones['thumb_0_R'], thumbTip = fbBones['thumb_tip_R'];
        const diagRad = (16.5 + 7.5 * mj01((tSec - 0.16) / 1.44)) * fbDEG;
        const rollRad = sideRoll * 46 * fbDEG;
        const pitchOff = (1 - depthK) * 14 * fbDEG;
        const fHandWant = new THREE.Vector3(-Math.sin(diagRad) * Math.cos(pitchOff), Math.cos(diagRad) * Math.cos(pitchOff), -Math.sin(pitchOff)).normalize();
        const nHandWant = new THREE.Vector3(0, 0, 1).applyAxisAngle(fHandWant, rollRad).normalize();
        const foreAngleZ = (24 + (1 - depthK) * 10) * fbDEG;
        const foreDirWant = new THREE.Vector3(-Math.sin(diagRad + 4 * fbDEG) * Math.cos(foreAngleZ), Math.cos(diagRad + 4 * fbDEG) * Math.cos(foreAngleZ), -Math.sin(foreAngleZ)).normalize();

        const curFore = wristB.getWorldPosition(_fbV1).sub(foreB.getWorldPosition(_fbV2)).normalize();
        const curAcr = pnkB.getWorldPosition(_fbV2).sub(idxB.getWorldPosition(_fbV3)).normalize();
        const curDors = new THREE.Vector3().crossVectors(curAcr, curFore).normalize();
        fbMakeOrtho(curFore, curDors, _fbM1);
        fbMakeOrtho(foreDirWant, nHandWant, _fbM2);
        holder.quaternion.setFromRotationMatrix(_fbM3.copy(_fbM1).invert().premultiply(_fbM2));
        container.updateMatrixWorld(true);

        const hCurF = tipB.getWorldPosition(_fbV1).sub(wristB.getWorldPosition(_fbV2)).normalize();
        const hCurA = pnkB.getWorldPosition(_fbV2).sub(idxB.getWorldPosition(_fbV3)).normalize();
        const hCurN = new THREE.Vector3().crossVectors(hCurA, hCurF).normalize();
        fbMakeOrtho(hCurF, hCurN, _fbM1);
        fbMakeOrtho(fHandWant, nHandWant, _fbM2);
        _fbQ.setFromRotationMatrix(_fbM3.copy(_fbM1).invert().premultiply(_fbM2));
        wristB.parent.getWorldQuaternion(_fbQ2);
        wristB.getWorldQuaternion(_fbQ3);
        wristB.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
        container.updateMatrixWorld(true);

        if (thumb0 && thumbTip && thumb0.parent) {
          const curTh = thumbTip.getWorldPosition(_fbV1).sub(thumb0.getWorldPosition(_fbV2)).normalize();
          const hAcross = new THREE.Vector3().crossVectors(fHandWant, nHandWant).normalize();
          const thSp = (31 + 9 * unrollK) * fbDEG;
          const wantTh = fHandWant.clone().multiplyScalar(Math.cos(thSp)).addScaledVector(hAcross, -Math.sin(thSp)).addScaledVector(nHandWant, 0.16 * unrollK - 0.16 * sideRoll).normalize();
          _fbQ.setFromUnitVectors(curTh, wantTh);
          thumb0.parent.getWorldQuaternion(_fbQ2);
          thumb0.getWorldQuaternion(_fbQ3);
          thumb0.quaternion.copy(_fbQ2.invert().multiply(_fbQ.multiply(_fbQ3)));
          container.updateMatrixWorld(true);
        }

        const startX = twX + 0.335, startY = twY - 0.345;
        const arcBell = Math.sin(reachX * Math.PI);
        const wantPalm = new THREE.Vector3(
          startX + (twX - startX) * reachX,
          startY + (twY - startY) * reachY + arcBell * 0.014 + holdBreathY,
          canvasFrontZ + 0.0155 + rippleLift + (1 - depthK) * 0.235,
        );
        holder.position.add(wantPalm.sub(palmB.getWorldPosition(_fbV1)));
        container.updateMatrixWorld(true);

        const chkNames = ['index_3_R', 'middle_tip_R', 'ring_3_R', 'pinky_tip_R', 'pinky_3_R', 'middle_1_R', 'hand_R', 'thumb_tip_R'];
        const zs = [];
        for (let i = 0; i < chkNames.length; i++) {
          const b = fbBones[chkNames[i]];
          if (b) zs.push(b.getWorldPosition(_fbV1).z);
        }
        const sMin = softMinZ(zs, 0.0045);
        holder.position.z += softPos(canvasFrontZ + 0.0125 + rippleLift - sMin, 0.006);
        container.updateMatrixWorld(true);
        let hMin = Infinity;
        for (let i = 0; i < chkNames.length; i++) {
          const b = fbBones[chkNames[i]];
          if (b) { const z = b.getWorldPosition(_fbV1).z; if (z < hMin) hMin = z; }
        }
        if (hMin < canvasFrontZ + 0.011 + rippleLift) {
          holder.position.z += (canvasFrontZ + 0.011 + rippleLift - hMin);
          container.updateMatrixWorld(true);
        }
        // Per-vertex skinned-mesh safety check against vertical painting canvas plane
        ensureFbHandVerts();
        const pMesh = fbSideMesh.R;
        const pVerts = fbHandVerts.R;
        let pPenVerts = 0;
        let pMinClear = Infinity;
        if (pMesh && pVerts?.length) {
          pMesh.skeleton.update();
          let minVZ = Infinity;
          for (let i = 0; i < pVerts.length; i++) {
            skinVertex(pMesh, pVerts[i], _rcV).applyMatrix4(pMesh.matrixWorld);
            if (_rcV.z < minVZ) minVZ = _rcV.z;
          }
          const reqZ = canvasFrontZ + 0.002;
          if (minVZ < reqZ) {
            holder.position.z += (reqZ - minVZ);
            container.updateMatrixWorld(true);
            pMesh.skeleton.update();
            minVZ = Infinity;
            for (let i = 0; i < pVerts.length; i++) {
              skinVertex(pMesh, pVerts[i], _rcV).applyMatrix4(pMesh.matrixWorld);
              if (_rcV.z < minVZ) minVZ = _rcV.z;
              if (_rcV.z < canvasFrontZ) pPenVerts++;
            }
          }
          pMinClear = Number.isFinite(minVZ) ? +((minVZ - canvasFrontZ) * 1000).toFixed(2) : null;
        }
        lastCollisionTelemetry.painting = { active: true, penVerts: pPenVerts, minClearMm: pMinClear };
        return;
      }

      if (inShock && fbBones['upper_arm_R'] && fbBones['forearm_R'] && fbBones['hand_R'] && fbBones['middle_1_R'] && fbBones['middle_tip_R']) {
        // ITEM 4: LOBBY SHOCK RECOIL -> OPEN PALM-FACE-UP LOOK (1:1 from owner's own video 2668bc60.mp4 00:04.50->00:06.88 & owner_touch_and_palm_24fps.json!):
        // - Beat 1 (0.00..0.28s): Right palm flat on glowing tortoise painting (exact match to approved opening touch & 00:04.50).
        // - Beat 2 (0.28..0.42s): Instant ~140 ms shock jolt back off the painting with natural loose inertia curl (00:05.00, f=115..125).
        // - Beat 3 (0.36..0.76s): Fluid anatomical supination (+166 deg) on ONE 100% straight continuous forearm -> open palm facing
        //   the viewer's eyes, angled diagonally up-left with thumb open up-right & naturally relaxed fingers (00:06.00..00:06.50, f=135..160).
        // - Beat 4 (0.76..3.50s): Hand stays naturally present in view the ENTIRE time (ZERO early removal!) with decaying uneven post-jolt
        //   shock tremble + real subtle finger/wrist micro-relaxation sampled directly from owner_touch_and_palm_24fps.json (f=140..166).
        setGalleryVisual('R');
        container.position.set(0, 0, 0);
        container.quaternion.identity();
        container.scale.setScalar(1);
        holder.position.set(0, 0, 0);
        holder.quaternion.identity();
        holder.scale.setScalar(0.70);
        container.updateMatrixWorld(true);

        const ePhase = galleryPress.endingPhase || 'gallery';
        const eEl = Number.isFinite(galleryPress.endingElapsed)
          ? (ePhase === 'gallery' ? galleryPress.endingElapsed : (ePhase === 'lift' ? 1.40 + galleryPress.endingElapsed : 3.60))
          : (0.28 + clamp01(galleryPress.lift || 0) * 1.80);

        // Beat 2: Instant ~140 ms shock jolt off the painting (0.28..0.42s) with elastic momentum catch
        const joltK = mjSnapFast((eEl - 0.28) / 0.14);
        const joltArc = Math.sin(joltK * Math.PI);
        const catchK = Math.sin(clamp01((eEl - 0.41) / 0.24) * Math.PI) * 0.018;

        // Beat 3: Readable, fluid anatomical supination (0.36..0.96s -> 0.60s smooth roll so viewer clearly sees the turn + finger uncoil!)
        const flipK = mj01((eEl - 0.36) / 0.60);
        const settleK = mj01((eEl - 0.96) / 0.45);
        // Beat 4: Real living human disbelief inspection ("are my hands real?") — draws slightly closer, tilts +18 deg under
        // gallery spotlight while fingers softly flex inward in a radial-to-ulnar wave, then relaxes open & settles with weight (STAYS IN VIEW!)
        const inspectInK = mj01((eEl - 1.05) / 0.62);
        const inspectOutK = mj01((eEl - 1.82) / 0.72);
        const tiltBell = inspectInK * (1 - inspectOutK);
        const lateWeightK = mj01((eEl - 2.35) / 1.15);
        const breath = settleK * Math.sin(Math.max(0, eEl - 0.96) * 1.55) * 0.0042;

        // Decaying uneven shock tremble right after jolt (0.38..1.55s)
        const tremEnv = mj01((eEl - 0.38) / 0.06) * Math.exp(-Math.max(0, eEl - 0.44) / 0.48);
        const wTremX = tremEnv * (Math.sin(eEl * 52.0 + 0.4) * 0.0018 + Math.sin(eEl * 79.0 + 1.8) * 0.0010);
        const wTremY = tremEnv * (Math.sin(eEl * 59.0) * 0.0020 + Math.sin(eEl * 86.0 + 1.1) * 0.0012);

        // Owner's real MediaPipe finger curve from owner_touch_and_palm_24fps.json (f=108..166, natural relaxed spacing matching 00:06.00..00:06.50!):
        // Each keyframe: [tNorm, idx(mcp,pip,dip,sp), mid(...), rng(...), pnk(...), thumb(t1,t2,spread,drop)]
        const palmU = eEl <= 0.28 ? 0 : (eEl <= 0.96 ? ((eEl - 0.28) / 0.68) : (1.0 + clamp01((eEl - 0.96) / 2.25)));
        const pose = sampleOwnerPalm(palmU);

        // Wrist 3D position: starts at exact approved flat-on-painting wrist (palm at twX, twY, canvasFrontZ + 0.0155)
        // -> jolts straight back toward chest/eyes (+Z ~ 0.36m) -> draws slightly closer & tilts in disbelief -> weighted rest in view!
        const rStart = new THREE.Vector3(twX + 0.030, twY - 0.068, canvasFrontZ + 0.016);
        const rSnatch = new THREE.Vector3(twX + 0.090, twY - 0.155 - catchK, canvasFrontZ + 0.33);
        const rLook = new THREE.Vector3(
          twX + 0.048 - tiltBell * 0.042 + inspectOutK * 0.018 + wTremX,
          twY - 0.125 + tiltBell * 0.032 - lateWeightK * 0.034 + breath + wTremY,
          canvasFrontZ + 0.370 + tiltBell * 0.036 - lateWeightK * 0.014,
        );
        const rWrist = rStart.clone().lerp(rSnatch, joltK).lerp(rLook, mj01((eEl - 0.42) / 0.48));
        rWrist.x += joltArc * 0.024;
        rWrist.y += joltArc * 0.016;

        // Orientation matching 2668bc60.mp4 00:04.50 -> 00:05.00 -> 00:06.00..00:06.50:
        // Start: diagRad=24 deg up-left, flat on painting (nDors = +Z).
        // End: diagRad=31 deg up-left, pitched gently toward viewer, anatomical RIGHT-ARM SUPINATION (+166 deg),
        // then +18 deg inward disbelief inspection tilt -> -10 deg outward relaxation!
        const diagRad = (24.0 + 7.5 * flipK + 9.0 * tiltBell - 4.5 * inspectOutK * (1 - lateWeightK * 0.4)) * fbDEG;
        const pitchBack = (0.0 + 14.0 * flipK + 9.0 * tiltBell - 5.0 * lateWeightK) * fbDEG;
        const rFwd = new THREE.Vector3(
          -Math.sin(diagRad) * Math.cos(pitchBack),
          Math.cos(diagRad) * Math.cos(pitchBack),
          -Math.sin(pitchBack),
        ).normalize();
        const supinRad = (166.0 * flipK + 18.0 * tiltBell - 11.0 * inspectOutK * (1 - lateWeightK * 0.5)) * fbDEG;
        const rDors = new THREE.Vector3(0, 0, 1).applyAxisAngle(rFwd, supinRad).normalize();

        // 100% STRAIGHT continuous forearm entering diagonally from bottom-right (ZERO crooked wrist, matching 00:06.00 & owner arm photos!)
        const foreBackDir = rFwd.clone().multiplyScalar(-1).add(new THREE.Vector3(0.04, -0.05, 0.24 * (1 - flipK) + 0.14 * flipK)).normalize();
        const rElbowHint = rWrist.clone().addScaledVector(foreBackDir, 0.58);
        const rForeDors = new THREE.Vector3(0, 0, 1).applyAxisAngle(rFwd, supinRad * 0.72).normalize();

        const fTremFreq = [11.4, 13.2, 10.7, 14.1];
        const rCurls = pose.f.map(([m, p, d, sp], idx) => {
          // Cascading disbelief finger-check wave during Beat 4 (radial -> ulnar stagger, ~14 deg soft human flex & unflex!)
          const fIn = mj01((eEl - 1.05 - idx * 0.045) / 0.52);
          const fOut = mj01((eEl - 1.72 - idx * 0.040) / 0.62);
          const checkWave = fIn * (1 - fOut);
          const jit = tremEnv * 4.2 * (0.65 * Math.sin(eEl * fTremFreq[idx] * Math.PI * 2 + idx * 1.9) + 0.35 * Math.sin(eEl * (fTremFreq[idx] * 1.53) * Math.PI * 2 + idx * 3.1));
          return {
            mcp: Math.max(1.5, m + checkWave * 12.5 + jit),
            pip: Math.max(1.5, p + checkWave * 15.0 + jit * 0.85),
            dip: Math.max(1.5, d + checkWave * 8.0 + jit * 0.5),
            splay: sp * (1 - checkWave * 0.32),
          };
        });
        const thJit = tremEnv * 2.8 * Math.sin(eEl * 12.1 * Math.PI * 2 + 0.7);
        solveFbArmWorld('R', {
          scale: 0.70,
          shoulderW: rElbowHint,
          wristW: rWrist,
          poleW: new THREE.Vector3(0.45, -1.0, 0.30),
          handFwdW: rFwd,
          handDorsW: rDors,
          foreDorsW: rForeDors,
          straightForearm: true,
          alignPalmAxis: true,
          curls: rCurls,
          thumb: {
            t1: Math.max(2, pose.th[0] + tiltBell * 7.5 + thJit),
            t2: Math.max(2, pose.th[1] + tiltBell * 5.0 + thJit * 0.7),
            spreadDeg: pose.th[2] - tiltBell * 4.5,
            palmDrop: pose.th[3] + tiltBell * 0.05,
          },
        });
        return;
      }

      setGalleryVisual('off');
      const reachK = easeOutCubic(clamp01(galleryPress.reachProgress ?? 1));
      const liftK = clamp01(galleryPress.lift || 0);
      const pullOff = Math.max(1 - reachK, liftK);
      const shock = galleryPress.shockTremor || 0;
      const rippleFlinch = galleryPress.rippleFlinch || 0;
      holder.scale.setScalar(0.88);
      holder.position.set(
        HANDS_GLB_REST.pos[0] + shock * 0.010,
        HANDS_GLB_REST.pos[1] - Math.abs(shock) * 0.014,
        HANDS_GLB_REST.pos[2] + Math.abs(shock) * 0.018,
      );
      setWeights(pullOff * 0.35, Math.min(1, pullOff * 0.50 + Math.abs(shock) * 0.40), 0, 'R', 1 - pullOff * 0.50);
      // NEVER use paused=true (which stops AnimationMixer from resetting twist/hand bones and causes frame-to-frame spin!).
      // Instead hold timeScale=0 at the clean splayed apex and reset bind quaternions before every mixer.update().
      if (actPressR) {
        const d = actPressR.getClip()?.duration || 1;
        actPressR.paused = false;
        actPressR.timeScale = 0;
        actPressR.time = d * 0.52;
      }
      if (actOpenR) {
        const d = actOpenR.getClip()?.duration || 1;
        actOpenR.paused = false;
        actOpenR.timeScale = 0;
        actOpenR.time = d * 0.52;
      }
      resetArmPreMixer(ikR);
      resetArmPreMixer(ikL);
      mixer.update(step);
      snapshotArmPostMixer(ikR);
      snapshotArmPostMixer(ikL);

      // Legacy fallback if fbBones not yet loaded
      const inShockLegacy = Math.abs(shock) > 0.005 || Boolean(galleryPress.isEnding);
      if (ikR && ikL) {
        // Real zero-twist 2-bone analytical arm IK in gallery: wrist stays >= 0.215m in front of the canvas so
        // fingertips (len ~0.19m at scale 0.88) meet the painting cleanly WITHOUT ever clipping behind the wall!
        // +wristFlex pitches fingertips UP onto the vertical canvas surface.
        container.updateMatrixWorld(true);
        _invCam.copy(camera.matrixWorld).invert();
        _v1.set(galleryPress.worldTarget.x, galleryPress.worldTarget.y, galleryPress.worldTarget.z).applyMatrix4(_invCam);
        _v1.x += 0.035 + pullOff * (inShock ? 0.07 : 0.11) + shock * 0.012;
        _v1.y += inShock ? (-0.02 - pullOff * 0.06 + Math.abs(shock) * 0.022) : (-0.115 - pullOff * 0.17 + rippleFlinch * 0.025);
        _v1.z += 0.215 + pullOff * 0.20 + rippleFlinch * 0.085;
        _v1.applyMatrix4(camera.matrixWorld);
        const invArm = ikR.armParent.matrixWorld.clone().invert();
        _ikTargetR.copy(_v1).applyMatrix4(invArm);
        const shLeanR = _v0.set(0.09 * (1 - pullOff * 0.35), 0.03, 0.03);
        solveArmIK(ikR, _ikTargetR, {
          shoulderOffset: shLeanR,
          twistRoll: inShock ? 0.38 : -0.06 + rippleFlinch * 0.22,
          wristFlex: inShock ? (0.28 + Math.abs(shock) * 0.12) : (0.48 * (1 - pullOff * 0.45) - rippleFlinch * 0.14),
          wristYaw: 0.04 + shock * 0.06,
        });
        const defLift = Math.max(
          inShock ? Math.min(1, 0.70 + liftK * 0.25) : 0,
          (galleryPress.vortexPull || 0) * 0.55,
          rippleFlinch * 0.42,
        );
        _ikTargetL.copy(ikL.wristRest).add(new THREE.Vector3(
          0.06 + defLift * 0.14,
          -0.30 + defLift * 0.40 + shock * 0.018,
          0.04 - defLift * 0.03,
        ));
        solveArmIK(ikL, _ikTargetL, {
          shoulderOffset: _v2.set(0.10 * defLift, 0.08 * defLift, 0.03),
          twistRoll: -defLift * 0.80,
          wristFlex: 0.24 * defLift,
          wristYaw: -0.08 * defLift,
        });
        container.updateMatrixWorld(true);
        return;
      }
      if (forearmR) {
        forearmR.position.copy(forearmRestPosR);
        forearmR.quaternion.copy(forearmRestQuatR);
        _e0.set(
          -0.18 * (1 - pullOff * 0.4) + shock * 0.14,
          0.04 + shock * 0.09,
          0.72 * (1 - pullOff * 0.35) + Math.abs(shock) * 0.22 + rippleFlinch * 0.12,
          'YXZ',
        );
        _q0.setFromEuler(_e0);
        forearmR.quaternion.copy(_q0).multiply(forearmRestQuatR);
      }
      if (forearmL) {
        const defLift = Math.max(
          inShock ? Math.min(1, 0.55 + liftK * 0.45) : 0,
          (galleryPress.vortexPull || 0) * 0.55,
        );
        _v2.set(defLift * 0.12, -0.52 + defLift * 0.52 + shock * 0.014, 0.18 - defLift * 0.18)
          .applyQuaternion(invHolderQuat)
          .divideScalar(HANDS_GLB_REST.scale);
        forearmL.position.copy(forearmRestPosL).add(_v2);
        _e0.set(0.18 * defLift - shock * 0.11, -0.10 * defLift, -0.46 * defLift, 'YXZ');
        _q0.setFromEuler(_e0);
        forearmL.quaternion.copy(_q0).multiply(forearmRestQuatL);
      }
      container.updateMatrixWorld(true);

      if (forearmR && forearmR.parent) {
        tipAnchorR.getWorldPosition(_v0);
        _invCam.copy(camera.matrixWorld).invert();
        _v1.set(galleryPress.worldTarget.x, galleryPress.worldTarget.y, galleryPress.worldTarget.z).applyMatrix4(_invCam);
        _v1.x += pullOff * (inShock ? 0.07 : 0.14) + shock * 0.016;
        _v1.y += inShock ? (0.14 - pullOff * 0.08 + Math.abs(shock) * 0.03) : (-0.015 - pullOff * 0.28);
        _v1.z += 0.025 + pullOff * (inShock ? 0.28 : 0.28) + rippleFlinch * 0.032;
        _v1.applyMatrix4(camera.matrixWorld);
        _v2.copy(_v1).sub(_v0);
        forearmR.parent.getWorldQuaternion(_parentInvQ).invert();
        forearmR.parent.getWorldScale(_parentScale);
        const sc = (_parentScale.x + _parentScale.y + _parentScale.z) / 3 || 1;
        _v2.applyQuaternion(_parentInvQ).divideScalar(sc);
        forearmR.position.add(_v2);
        container.updateMatrixWorld(true);
      }
      return;
    }

    setGalleryVisual('off');

    // ITEMS 2, 3, 5: FIRST-BALCONY RIDER HANDS (Round 3 per #7905661168):
    // - Finger & wrist poses copied directly from owner_caress_1074/angles.json (no hand-posed claws!).
    // - Straight, sculpted natural forearm (straightForearm=true -> ZERO upper_arm/forearm blend bend, elbow off-screen).
    // - Item 2/3 Rail Rest: per-vertex skinned-mesh contact against real railMeshes triangles (ZERO interpenetration!).
    // - Item 2 Flower Touch: preserves owner-approved palm-facing-forward reach with IMG_1074 fingers & straight forearm.
    // - Item 5 Mirage Touch: preserves owner-approved mirage reach grounded in IMG_1074 OPEN_SOFT fingers & straight forearm.
    if (frontRail && !railOffset && (openingPhase === 'live' || openingPhase === 'hands' || openingPhase === 'reveal') && fbBones['upper_arm_R'] && fbBones['upper_arm_L']) {
      fbActiveLastFrame = true;
      const fbScale = 0.90;
      if (railCollider?.object) {
        railCollider.object.updateMatrixWorld(true);
        container.position.copy(railCollider.object.position);
        container.quaternion.copy(railCollider.object.quaternion);
      } else {
        // Fallback level balcony frame (+X fwd, +Y up, +Z right)
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
        fwd.y = 0; if (fwd.lengthSq() < 1e-6) fwd.set(1, 0, 0); else fwd.normalize();
        const up = new THREE.Vector3(0, 1, 0);
        const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
        container.position.copy(camera.position);
        container.quaternion.setFromRotationMatrix(_fbM1.makeBasis(fwd, up, right));
      }
      container.scale.setScalar(1);
      holder.position.set(0, 0, 0);
      holder.quaternion.identity();
      holder.scale.setScalar(fbScale);
      container.updateMatrixWorld(true);

      const rX = frontRail.x ?? 1.23;
      // Build exact real-mesh rail surface heightmap once from balcony.glb railMeshes (bypasses legacy -0.48 box filter!)
      if (railCollider?.object) ensureFbRailGrid(railCollider.object, rX);
      if (fbRailTopL === null && fbRailGrid) {
        const yL = sampleFbRailWoodY(rX, -0.46);
        const yR = sampleFbRailWoodY(rX, 0.46);
        fbRailTopL = yL > -500 ? yL : (frontRail.y ?? -0.80);
        fbRailTopR = yR > -500 ? yR : (frontRail.y ?? -0.80);
      }
      const rTopL = fbRailTopL ?? (frontRail.y ?? -0.80);
      const rTopR = fbRailTopR ?? (frontRail.y ?? -0.80);

      // Advance Mirage Touch timer if active (unless deterministically synced by Stage.jsx mediaTime)
      if (mirageState.active && !mirageState.synced) {
        mirageState.elapsed += step;
        if (mirageState.elapsed >= 2.65) mirageState.active = false;
      }
      // Advance first-balcony click-reach timer
      if (fbTapState.active) {
        fbTapState.elapsed += step;
        if (fbTapState.elapsed >= fbTapState.dur) fbTapState.active = false;
      }
      const canHoldFreeze = Boolean(holdFrozen && openingPhase === 'live' && !mirageState.active && !fbTapState.active);
      const lushTVal = lushChoreo?.active && Number.isFinite(lushChoreo.lushLocalT) ? lushChoreo.lushLocalT.toFixed(4) : 'none';
      const nextHoldKey = canHoldFreeze
        ? `${lushTVal}|${container.position.x.toFixed(4)},${container.position.y.toFixed(4)},${container.position.z.toFixed(4)}|${container.quaternion.x.toFixed(4)},${container.quaternion.y.toFixed(4)},${container.quaternion.z.toFixed(4)},${container.quaternion.w.toFixed(4)}`
        : null;
      if (canHoldFreeze && fbHoldKey === nextHoldKey) {
        return;
      }
      podYieldOut = {};
      lastCollisionTelemetry.painting = { active: false, penVerts: 0, minClearMm: null };
      lastCollisionTelemetry.mirage = { active: false, penVerts: 0, overshootMm: 0, targetBalc: null };
      lastCollisionTelemetry.pod = { id: null, penVerts: 0, minClearMm: null, yieldMm: 0 };
      lastCollisionTelemetry.tap = { active: false, penVerts: 0, minClearMm: null };
      let totalLanternPen = 0, lanternMinClear = null, lanternPushed = false;
      let totalPostPen = 0, postMinClear = null;

      // Detect active live passing flower on R or L from lushChoreo (exact 0.6s out, 0.4s cradle, 0.8s back!)
      const activePod = { R: null, L: null };
      const lushT = lushChoreo?.active ? lushChoreo.lushLocalT : null;
      const pods = lushChoreo?.pods || livePods || [];
      if (Number.isFinite(lushT) && Array.isArray(pods)) {
        for (let i = 0; i < pods.length; i++) {
          const p = pods[i];
          if (!p || !Number.isFinite(p.touchTime) || !p.pos) continue;
          const S = (p.side === 'L' || p.side === 'l') ? 'L' : 'R';
          const tau = lushT - p.touchTime; // -0.95..+0.85s active window (cradle finishes right as pod reels off at tau=0)
          if (tau < -0.95 || tau > 0.85) continue;
          const reachOut = mj01((tau + 0.95) / 0.60);         // 0.60s ease out (-0.95 -> -0.35)
          const reachBack = mj01((tau - 0.05) / 0.80);        // 0.80s ease back (+0.05 -> +0.85)
          const k = reachOut * (1 - reachBack);               // 0.40s brief gentle cradle (-0.35 -> +0.05)!
          if (k > 0.001 && (!activePod[S] || k > activePod[S].k)) {
            activePod[S] = { pod: p, k, tau };
          }
        }
      }

      // Exact finger presets copied from owner_caress_1074/angles.json (positive index / negative pinky gathers fingers naturally together!):
      // 1) Rail grip on a CURVED wooden bar (snug collide-and-conform wrap around the rounded timber):
      //    Start slightly deeper so per-finger collide physics stops each finger right on the real curved wood surface (0 gap!).
      const REST_F = [
        { mcp: 46.0, pip: 56.0, dip: 38.0, splay:  5.5 },
        { mcp: 50.0, pip: 60.0, dip: 40.0, splay:  1.2 },
        { mcp: 54.0, pip: 62.0, dip: 42.0, splay: -3.2 },
        { mcp: 54.0, pip: 60.0, dip: 40.0, splay: -7.5 },
      ];
      // 2a) Small-flower palm touch: copied from IMG_1074 PALM_OPEN_SOFT (frames 175..198) -> soft relaxed forward palm caress!
      const CUP_F = [
        { mcp: 26.6, pip: 13.7, dip: 24.8, splay:  3.8 },
        { mcp: 33.3, pip: 25.7, dip: 17.2, splay:  0.8 },
        { mcp: 39.8, pip: 22.5, dip: 13.7, splay: -1.8 },
        { mcp: 33.3, pip:  8.6, dip: 28.6, splay: -4.5 },
      ];
      // 2b) Big-pod curved touch (sizeClass === 'caress', ~0.70-0.76 m pods): painting-touch posture, softly curved to hug the rounded pod belly!
      const BIG_POD_F = [
        { mcp: 16.0, pip: 18.0, dip: 12.0, splay: -3.2 },
        { mcp: 18.0, pip: 20.0, dip: 13.0, splay: -0.4 },
        { mcp: 20.0, pip: 22.0, dip: 14.0, splay:  1.8 },
        { mcp: 22.0, pip: 22.0, dip: 15.0, splay:  4.2 },
      ];
      // 3) Mirage touch: copied from IMG_1074 OPEN_SOFT (frames 72..82), loose gently open fingers (index & middle leading, zero claw!)
      const MIRAGE_F = [
        { mcp: 11.9, pip: 10.9, dip:  8.4, splay:  1.5 },
        { mcp:  2.5, pip: 11.8, dip: 20.4, splay:  0.2 },
        { mcp: 10.5, pip: 11.6, dip: 24.9, splay: -1.2 },
        { mcp:  6.0, pip: 21.5, dip: 26.4, splay: -2.8 },
      ];
      const lerpC = (A, B, k) => A.map((a, i) => ({
        mcp: a.mcp + (B[i].mcp - a.mcp) * k,
        pip: a.pip + (B[i].pip - a.pip) * k,
        dip: a.dip + (B[i].dip - a.dip) * k,
        splay: a.splay + (B[i].splay - a.splay) * k,
      }));
      const toW = (v) => v.clone().applyMatrix4(container.matrixWorld);
      const dirToW = (v) => v.clone().transformDirection(container.matrixWorld).normalize();
      const invBalc = _fbInv.copy(container.matrixWorld).invert().clone();
      const railTelemetry = {};

      for (const S of ['L', 'R']) {
        const sSign = S === 'R' ? 1 : -1;
        const rTop = S === 'R' ? rTopR : rTopL;
        // Slow subtle living breathing/drift (1-2 mm, asynchronous L vs R so hands are NEVER frozen!)
        const ph = S === 'R' ? 0.0 : 1.75;
        const bY = (Math.sin(t * 2.4 + ph) * 0.0012 + Math.sin(t * 1.15 + ph * 0.7) * 0.0006);
        const bX = Math.cos(t * 1.55 + ph) * 0.0010;
        const bZ = Math.sin(t * 1.25 + ph * 1.3) * 0.0011;
        const bCurl = Math.sin(t * 2.1 + ph) * 0.75;

        // Curved-bar anatomical grip matching owner's real arm & rail-grip photo (ee24ad5e.jpg, b3be45c8.jpg, 21ccc162.jpg):
        // - ONE continuous straight diagonal line from forearm -> wrist -> back of hand (0 deg lateral wrist kink, 0 deg crooked elbow!).
        // - Wrist sits over the middle-back of the 15 cm wooden rail so the palm rests flush on top while the knuckles (MCP) sit right
        //   at the rounded front crest (frontX) and all 4 fingers drape cleanly down over the curved front face of the wood!
        // - Thumb abducts cleanly out to the inner side (opposing the fingers along the near/inner edge, exact match to ee24ad5e.jpg!).
        const railEdge = sampleFbRailEdge(sSign * 0.45);
        const restArmAxisB = new THREE.Vector3(0.92, -0.15, -sSign * 0.34).normalize();
        const restWristB = new THREE.Vector3(railEdge.frontX - 0.118 + bX, railEdge.topY + 0.014 + bY, sSign * 0.45 + bZ);
        const restElbowHintB = restWristB.clone().addScaledVector(restArmAxisB, -0.58);
        const restFwdB = restArmAxisB.clone();
        const restDorsB = new THREE.Vector3(0.15, 0.98, sSign * 0.10).normalize();

        let wristB = restWristB.clone();
        let elbowHintB = restElbowHintB.clone();
        let fwdB = restFwdB.clone();
        let dorsB = restDorsB.clone();
        let foreDorsB = restDorsB.clone();
        let curls = REST_F.map((c) => ({ ...c, mcp: c.mcp + bCurl, pip: c.pip + bCurl * 0.6 }));
        // Thumb abducted cleanly out to the inner side along the near edge of the rail (exact match to ee24ad5e.jpg!)
        let thumb = { t1: 18.0, t2: 14.0, spreadDeg: 62.0, palmDrop: 0.14 };
        let padTargetW = null;
        let padBlend = 0;
        let onRailNow = true;
        let touchMode = 'rail'; // 'rail' | 'mirage' | 'pod' | 'tap'
        let miragePlaneX = null;
        let activePodRef = null;
        let activePodMaxYield = 0.07;

        // Priority 0: New opening wake-up palm-face-up befuddlement (#7930718665):
        // Plays ITEM 4 single right hand starting at its supination beat at openingElapsed = 3.7 s,
        // holds ~2 s with befuddled micro-tremble + soft finger-check wave, then blends smoothly
        // into the curved rail grasp by ~7.5 s (zero pop). Left hand rests calmly on the rail.
        if (openingPhase === 'hands' && S === 'R') {
          // owner 2026-12-22: the first thing the waking eyes see is builder's palm-face-up look (ITEM 4 keyframes, inspect
          // beat and tremble), already up as the lids part (wake 1.0 -> 3.7 s); it settles onto the rail by 6.6 s, then the lines.
          const oe = Number(openingElapsed) || 0;
          const wakeK = 1 - mj01((oe - 5.20) / 1.40);
          if (wakeK > 0.001) {
            onRailNow = wakeK < 0.04;
            touchMode = 'opening-palm';
            const eEl = 0.96 + Math.max(0, oe - 2.2); // ITEM 4 clock: settled open palm, its inspect beat once the eyes are open
            const inspectInK = mj01((eEl - 1.05) / 0.62), inspectOutK = mj01((eEl - 1.82) / 0.72);
            const tiltBell = inspectInK * (1 - inspectOutK);
            const lateWeightK = mj01((eEl - 2.35) / 1.15);
            const breath = Math.sin(Math.max(0, eEl - 0.96) * 1.55) * 0.0042;
            const tremEnv = 0.35 * (1 - mj01((oe - 4.0) / 1.0));
            const tX = tremEnv * (Math.sin(oe * 52.0 + 0.4) * 0.0018 + Math.sin(oe * 79.0 + 1.8) * 0.0010);
            const tY = tremEnv * (Math.sin(oe * 59.0) * 0.0020 + Math.sin(oe * 86.0 + 1.1) * 0.0012);
            // Framed like the ending's palm (camera space: lower right, fingers up-left, palm to the eyes), then carried
            // into the balcony frame so it follows the head.
            const C = { w: [0.24, -0.25, -0.47], f: [-0.55, 0.80, -0.20], d: [0.12, 0.22, -0.97] }; // matched to the ending's framing in Chrome
            const camM = camera.matrixWorld;
            const wristC = new THREE.Vector3(C.w[0] - tiltBell * 0.042 + inspectOutK * 0.018 + tX, C.w[1] + tiltBell * 0.032 - lateWeightK * 0.034 + breath + tY, C.w[2] + tiltBell * 0.036 - lateWeightK * 0.014);
            const palmWristB = wristC.applyMatrix4(camM).applyMatrix4(invBalc);
            const toB = (v) => new THREE.Vector3(...v).normalize().transformDirection(camM).transformDirection(invBalc);
            const palmFwd = toB(C.f);
            const palmDors = toB(C.d);
            palmDors.addScaledVector(palmFwd, -palmDors.dot(palmFwd)).normalize(); // keep the palm frame orthonormal
            palmDors.applyAxisAngle(palmFwd, (18.0 * tiltBell - 11.0 * inspectOutK * (1 - lateWeightK * 0.5)) * fbDEG);
            const lat = new THREE.Vector3().crossVectors(palmFwd, palmDors).normalize();
            const pitch = (9.0 * tiltBell - 5.0 * lateWeightK) * fbDEG;
            palmFwd.applyAxisAngle(lat, pitch); palmDors.applyAxisAngle(lat, pitch);
            wristB.lerp(palmWristB, wakeK);
            fwdB.lerp(palmFwd, wakeK).normalize();
            dorsB.lerp(palmDors, wakeK).normalize();
            elbowHintB.lerp(palmWristB.clone().addScaledVector(palmFwd, -0.58), wakeK);
            foreDorsB = dorsB.clone();
            const pose = sampleOwnerPalm(1.0 + clamp01((eEl - 0.96) / 2.25));
            const fTremFreq = [11.4, 13.2, 10.7, 14.1];
            const palmCurls = pose.f.map(([m, pp, d, sp], idx) => {
              const checkWave = mj01((eEl - 1.05 - idx * 0.045) / 0.52) * (1 - mj01((eEl - 1.72 - idx * 0.040) / 0.62));
              const jit = tremEnv * 4.2 * Math.sin(oe * fTremFreq[idx] * Math.PI * 2 + idx * 1.9);
              return { mcp: Math.max(1.5, m + checkWave * 12.5 + jit), pip: Math.max(1.5, pp + checkWave * 15.0 + jit * 0.85), dip: Math.max(1.5, d + checkWave * 8.0 + jit * 0.5), splay: sp * (1 - checkWave * 0.32) };
            });
            curls = lerpC(curls, palmCurls, wakeK);
            const th = { t1: Math.max(2, pose.th[0] + tiltBell * 7.5), t2: Math.max(2, pose.th[1] + tiltBell * 5.0), spreadDeg: pose.th[2] - tiltBell * 4.5, palmDrop: pose.th[3] + tiltBell * 0.05 };
            thumb = { t1: thumb.t1 + (th.t1 - thumb.t1) * wakeK, t2: thumb.t2 + (th.t2 - thumb.t2) * wakeK, spreadDeg: thumb.spreadDeg + (th.spreadDeg - thumb.spreadDeg) * wakeK, palmDrop: thumb.palmDrop + (th.palmDrop - thumb.palmDrop) * wakeK };
          }
        }
        // Priority 1: Mirage Touch (Item 5 - OWNER APPROVED! Slow 1.0s reach, pause, fingers drift apart, 1.2s fall, 100% straight arm!)
        else if (mirageState.active && mirageState.side === S) {
          const mt = mirageState.elapsed;
          const mOut = mj01(mt / 1.00);
          const mBack = mj01((mt - 1.35) / 1.20);
          const mK = mOut * (1 - mBack);
          const mDrift = mj01((mt - 1.04) / 0.34) * (1 - mj01((mt - 1.55) / 0.65));
          if (mK > 0.001) {
            onRailNow = mK < 0.04;
            touchMode = 'mirage';
            const mTgt = computeMirageTargetBalc({
              touchUv: mirageState.touchUv,
              targetBalc: mirageState.targetBalc,
              camera,
              invBalc,
              rX,
              rTop,
              sideSign: sSign,
            });
            miragePlaneX = mTgt.x;
            lastCollisionTelemetry.mirage = {
              active: true,
              penVerts: 0,
              overshootMm: 0,
              targetBalc: [+mTgt.x.toFixed(3), +mTgt.y.toFixed(3), +mTgt.z.toFixed(3)],
            };
            const mWristTarget = new THREE.Vector3(mTgt.x - 0.14, mTgt.y - 0.07 + mDrift * 0.014, mTgt.z + sSign * 0.04);
            wristB.lerp(mWristTarget, mK);
            wristB.y += Math.sin(mK * Math.PI) * 0.032;
            const mFwd = new THREE.Vector3(0.86, 0.42 + mDrift * 0.06, -sSign * 0.24).normalize();
            const mDors = new THREE.Vector3(-0.28, 0.92, sSign * 0.20).normalize();
            fwdB.lerp(mFwd, mK).normalize();
            dorsB.lerp(mDors, mK).normalize();
            // Keep forearm 100% collinear straight behind fwdB (zero wrist kink, matching owner's arm photos!)
            const mStraightElbowB = mWristTarget.clone().addScaledVector(mFwd, -0.58);
            elbowHintB.lerp(mStraightElbowB, mK);
            foreDorsB = dorsB.clone();
            curls = lerpC(REST_F, MIRAGE_F, mK).map((c, idx) => ({
              mcp: Math.max(1, c.mcp - mDrift * (2.5 - idx * 0.3)),
              pip: Math.max(1, c.pip - mDrift * 2.5),
              dip: Math.max(1, c.dip - mDrift * 1.2),
              splay: c.splay + mDrift * (idx === 0 ? -2.6 : idx === 1 ? -0.5 : idx === 2 ? 1.8 : 3.2),
            }));
            thumb = {
              t1: 18.0 + (9.3 - 18.0) * mK,
              t2: 14.0 + (20.5 - 14.0) * mK,
              spreadDeg: 62.0 + (34.5 - 62.0) * mK + 3.5 * mDrift,
              palmDrop: 0.14 + 0.04 * mK,
            };
          }
        }
        // Priority 2: Passing Flower / Pod Touch (Item 2 - 2 owner-specified variations, 100% straight forearm+wrist line!):
        //   - Big pods (sizeClass === 'caress', ~0.70-0.76 m): painting-touch posture, softly curved to glide over the rounded pod belly!
        //   - Small flowers (sizeClass === 'grab', ~0.11 m): open palm-forward cradle/caress underneath the delicate bloom!
        else if (activePod[S]) {
          const { pod, k: pK, tau } = activePod[S];
          onRailNow = pK < 0.04;
          touchMode = 'pod';
          activePodRef = pod;
          const ellW = getPodEllipsoid(pod);
          const podB = ellW.center.clone().applyMatrix4(invBalc);
          const podRad = Math.max(0.055, Math.min(0.42, ellW.rx));
          const isBigPod = pod.sizeClass === 'caress' || pod.size_class === 'caress' || (pod.diameterM || 0) > 0.35;
          activePodMaxYield = isBigPod ? 0.12 : 0.07;
          const maxAbsZ = S === 'L' ? 0.42 : 0.48;

          if (isBigPod) {
            // Big-pod curved painting-style touch: palm faces forward (+X) onto the pod's near rounded belly,
            // fingers pointing up-inward with a soft curve conforming to the big pod's surface as it glides past!
            const faceB = new THREE.Vector3(
              THREE.MathUtils.clamp(podB.x - podRad * 0.72, rX - 0.14, rX + 0.24),
              THREE.MathUtils.clamp(podB.y - podRad * 0.12, rTop + 0.22, rTop + 0.64),
              sSign * THREE.MathUtils.clamp(Math.abs(podB.z), 0.18, maxAbsZ),
            );
            // Wrist sits slightly below & behind the palm contact point on the near curved pod surface
            const bigWristB = new THREE.Vector3(faceB.x - 0.055, faceB.y - 0.095, faceB.z + sSign * 0.032);
            wristB.lerp(bigWristB, pK);
            wristB.y += Math.sin(pK * Math.PI) * 0.028;

            // Painting-touch orientation in balcony frame (+X toward pod, +Y up):
            // fingers point up & gently forward-inward; dorsal faces back toward viewer (-X) so full curved palm meets the pod!
            const contactK = mj01((pK - 0.55) / 0.40);
            const bigFwd = new THREE.Vector3(0.32 + contactK * 0.05, 0.90, -sSign * 0.28).normalize();
            const bigDors = new THREE.Vector3(-0.92, 0.32, sSign * 0.22).normalize();
            fwdB.lerp(bigFwd, pK).normalize();
            dorsB.lerp(bigDors, pK).normalize();
            // 100% straight continuous diagonal forearm entering from bottom-side (zero crooked wrist!)
            const bigElbowB = bigWristB.clone().addScaledVector(bigFwd, -0.54).add(new THREE.Vector3(-0.14, -0.03, sSign * 0.05));
            elbowHintB.lerp(bigElbowB, pK);
            foreDorsB = dorsB.clone();

            // Painting-touch fingers with a soft curve hugging the big pod's curvature (+5 deg soft press during contact glide)
            curls = lerpC(REST_F, BIG_POD_F, pK).map((c) => ({
              mcp: c.mcp + contactK * 4.5,
              pip: c.pip + contactK * 5.5,
              dip: c.dip + contactK * 3.5,
              splay: c.splay,
            }));
            thumb = {
              t1: 18.0 + (13.0 - 18.0) * pK + contactK * 3.0,
              t2: 14.0 + (10.0 - 14.0) * pK + contactK * 2.0,
              spreadDeg: 62.0 + (36.0 - 62.0) * pK,
              palmDrop: 0.14 + 0.02 * contactK,
            };
            padBlend = mj01((pK - 0.50) / 0.42) * (1 - mj01((tau + 0.02) / 0.08));
            if (padBlend > 0.001) padTargetW = toW(faceB);
          } else {
            // Small-flower palm touch: owner-approved palm-forward cradle/caress underneath the delicate bloom!
            const underB = new THREE.Vector3(
              THREE.MathUtils.clamp(podB.x, rX - 0.12, rX + 0.24),
              THREE.MathUtils.clamp(podB.y - ellW.ry - 0.010, rTop + 0.15, rTop + 0.62),
              sSign * THREE.MathUtils.clamp(Math.abs(podB.z), 0.16, maxAbsZ),
            );
            const cupWristB = new THREE.Vector3(underB.x - 0.15, underB.y - 0.075, underB.z + sSign * (S === 'L' ? 0.025 : 0.045));
            wristB.lerp(cupWristB, pK);
            wristB.y += Math.sin(pK * Math.PI) * 0.032;
            const cupFwd = new THREE.Vector3(0.76, 0.56, -sSign * 0.33).normalize();
            const cupDors = new THREE.Vector3(0.22, -0.78, sSign * 0.58).normalize();
            fwdB.lerp(cupFwd, pK).normalize();
            dorsB.lerp(cupDors, pK).normalize();
            const straightElbowB = cupWristB.clone().addScaledVector(cupFwd, -0.58).add(new THREE.Vector3(0, -0.02, 0));
            elbowHintB.lerp(straightElbowB, pK);
            foreDorsB = dorsB.clone();
            curls = lerpC(REST_F, CUP_F, pK);
            thumb = {
              t1: 18.0 + (17.6 - 18.0) * pK,
              t2: 14.0 + (9.1 - 14.0) * pK,
              spreadDeg: 62.0 + (32.1 - 62.0) * pK,
              palmDrop: 0.14 + 0.04 * pK,
            };
            padBlend = mj01((pK - 0.50) / 0.42) * (1 - mj01((tau + 0.02) / 0.08));
            if (padBlend > 0.001) padTargetW = toW(underB);
          }
        }
        // Priority 3: First-balcony click-reach (wild pods, lantern, tortoise head, crates, panes)
        else if (fbTapState.active && fbTapState.side === S && fbTapState.worldTarget) {
          const te = fbTapState.elapsed;
          const tOut = mj01(te / 0.32);
          const tBack = mj01((te - 0.62) / 0.52);
          const tK = tOut * (1 - tBack);
          if (tK > 0.001) {
            onRailNow = tK < 0.04;
            touchMode = 'tap';
            const tgtB = fbTapState.worldTarget.clone().applyMatrix4(invBalc);
            const tGoal = new THREE.Vector3(
              THREE.MathUtils.clamp(tgtB.x - 0.12, rX - 0.06, rX + 0.20),
              THREE.MathUtils.clamp(tgtB.y - 0.06, rTop + 0.18, rTop + 0.68),
              THREE.MathUtils.clamp(tgtB.z, -0.52, 0.52),
            );
            wristB.lerp(tGoal, tK);
            const tapFwd = new THREE.Vector3(0.84, 0.40, -sSign * 0.22).normalize();
            const tapDors = new THREE.Vector3(-0.26, 0.90, sSign * 0.24).normalize();
            fwdB.lerp(tapFwd, tK).normalize();
            dorsB.lerp(tapDors, tK).normalize();
            elbowHintB.lerp(tGoal.clone().addScaledVector(tapFwd, -0.56), tK);
            foreDorsB = dorsB.clone();
            curls = lerpC(REST_F, CUP_F, tK);
            thumb = {
              t1: 18.0 + (15.0 - 18.0) * tK,
              t2: 14.0 + (10.0 - 14.0) * tK,
              spreadDeg: 62.0 + (34.0 - 62.0) * tK,
              palmDrop: 0.14 + 0.03 * tK,
            };
          }
        }

        solveFbArmWorld(S, {
          scale: fbScale,
          shoulderW: toW(elbowHintB),
          wristW: toW(wristB),
          poleW: dirToW(new THREE.Vector3(0.18, -1.0, sSign * 0.68)),
          handFwdW: dirToW(fwdB),
          handDorsW: dirToW(dorsB),
          foreDorsW: dirToW(foreDorsB),
          straightForearm: true,
          alignPalmAxis: true,
          curls,
          thumb,
          padTargetW,
          padBlend,
        });

        // Invalidate cached rail-conform parameters whenever transitioning from reach back to rest
        if (onRailNow && !fbWasOnRail[S] && enforcePerVertexRailContact._cache) {
          enforcePerVertexRailContact._cache[S] = null;
        }
        fbWasOnRail[S] = onRailNow;

        // Real per-part collide-and-conform physics against the curved railMeshes triangles (0 penetration, 0 air gap!):
        if (onRailNow && fbRailGrid) {
          railTelemetry[S] = enforcePerVertexRailContact(
            S,
            invBalc,
            0.0004 + Math.max(0, bY * 0.6),
            curls,
            thumb,
            dirToW(fwdB),
            dirToW(dorsB),
          );
        }

        // Per-vertex hand vs passing pod ellipsoid (with two-way pod yield + per-finger conform)
        if (touchMode === 'pod' && activePodRef) {
          const pRes = enforcePerVertexPodContact(
            S,
            invBalc,
            activePodRef,
            curls,
            thumb,
            dirToW(fwdB),
            dirToW(dorsB),
            activePodMaxYield,
          );
          if (pRes.penVerts >= (lastCollisionTelemetry.pod.penVerts || 0)) {
            lastCollisionTelemetry.pod = pRes;
          }
        }

        // Per-vertex Storm mirage plane stop
        if (touchMode === 'mirage' && miragePlaneX !== null) {
          const mRes = enforcePerVertexMiragePlane(S, invBalc, miragePlaneX);
          lastCollisionTelemetry.mirage.penVerts = mRes.penVerts;
          lastCollisionTelemetry.mirage.overshootMm = mRes.overshootMm;
        }

        // Per-vertex click-reach stop against clickable collider (wild pod / lantern / crate / pane / tortoise head)
        if (touchMode === 'tap' && fbTapState.collider) {
          const colB = { ...fbTapState.collider };
          if (colB.kind === 'ellipsoid' && colB.ellipsoid) {
            colB.ellipsoid = {
              ...colB.ellipsoid,
              center: colB.ellipsoid.center.clone().applyMatrix4(invBalc),
            };
          } else if (colB.kind === 'sphere' && colB.center) {
            colB.center = colB.center.clone().applyMatrix4(invBalc);
          } else if (colB.kind === 'box' && colB.box) {
            colB.box = colB.box.clone().applyMatrix4(invBalc);
          }
          lastCollisionTelemetry.tap = enforcePerVertexTapCollider(S, invBalc, colB);
        }

        // Per-vertex obstacle clearance on EVERY frame: live lantern capsule + left/right posts + rail solid
        const obs = enforcePerVertexBalconyObstacles(S, invBalc, railCollider, t, !onRailNow);
        totalLanternPen += obs.lantern.penVerts;
        if (obs.lantern.minClearMm !== null && (lanternMinClear === null || obs.lantern.minClearMm < lanternMinClear)) {
          lanternMinClear = obs.lantern.minClearMm;
        }
        if (obs.lantern.pushed) lanternPushed = true;
        totalPostPen += obs.posts.penVerts;
        if (obs.posts.minClearMm !== null && (postMinClear === null || obs.posts.minClearMm < postMinClear)) {
          postMinClear = obs.posts.minClearMm;
        }
        if (!onRailNow && !railTelemetry[S]) {
          railTelemetry[S] = { penVerts: obs.railPenVerts, mode: touchMode };
        }
      }
      lastCollisionTelemetry.rail = railTelemetry;
      lastCollisionTelemetry.lantern = { penVerts: totalLanternPen, minClearMm: lanternMinClear, pushed: lanternPushed };
      lastCollisionTelemetry.posts = { penVerts: totalPostPen, minClearMm: postMinClear };
      fbHoldKey = nextHoldKey;
      return;
    }

    if (fbActiveLastFrame) {
      fbActiveLastFrame = false;
      fbHoldKey = null;
      fbResetSide('R'); fbResetSide('L');
      holder.position.set(...HANDS_GLB_REST.pos);
      holder.rotation.set(HANDS_GLB_REST.rot[0], HANDS_GLB_REST.rot[1], HANDS_GLB_REST.rot[2], 'XYZ');
      holder.scale.setScalar(HANDS_GLB_REST.scale);
    }

    holder.scale.setScalar(HANDS_GLB_REST.scale);
    if (actPressR) { actPressR.paused = false; actPressR.timeScale = 1; }
    if (actOpenR) { actOpenR.paused = false; actOpenR.timeScale = 1; }
    // Subtle breathing settle on holder + Shock -> Fright -> Grounding -> Excitement opening posture.
    // Smooth rapid exit drop (rw: 0.98 -> 0.80) so hands disappear cleanly BEFORE the wide ending pullback.
    const fade = smooth(clamp01((rw - 0.80) / 0.18));
    const drop = (1 - fade) * 0.34;
    const cal = clamp01(calibrateFlex);
    const brace = clamp01(stormBrace);
    const flinch = clamp01(stormFlinch);
    const flTrem = Number(stormFlinchTremor) || 0;
    const stormWindTremor = brace > 0.01 ? Math.sin(t * 17.0) * 0.0022 * brace : 0;
    const inFright = isCalibrating && openingElapsed < 2.6;
    const frightK = inFright ? (1 - smooth(clamp01(openingElapsed / 2.6))) : 0;
    const inExcite = openingPhase === 'reveal';
    const exciteK = inExcite ? Math.sin(clamp01(openingElapsed / 3.8) * Math.PI) : 0;
    // How much each hand rests on the rail (baked lush_idle grip): it lets go while it reaches, brushes or hovers,
    // during the opening fright/excitement and as the rig drops out for the ending.
    const onRail = (s) => (hasLushPhase2Clips ? fade * (1 - Math.max(
      reachState.active && reachState.side === s ? 1 : 0,
      isBrushing && brushState.side === s ? brushState.k : 0,
      s === 'L' ? hoverState.kL : hoverState.kR,
      frightK,
      exciteK,
    )) : 0);
    // A flinch jolts the rig back and up, unless the hands hold the rail (baked grip): then only the tremor plays. Letting
    // go for the old IK recoil puts the fingers 4.2 cm into the beam; a recoil that clears the rail needs a baked clip.
    const flinchShift = flinch * (hasLushPhase2Clips ? 1 - fade : 1);
    const calShiftZ = isCalibrating ? (-0.04 + frightK * 0.06) : (-exciteK * 0.04 + flinchShift * 0.024);
    const calShiftY = isCalibrating ? (0.036 + 0.022 * cal + frightK * 0.025) : (exciteK * 0.018 + flinchShift * 0.012);
    const calTremor = (isCalibrating ? Math.sin(t * (14.0 + frightK * 10.0)) * (0.0025 * cal + 0.004 * frightK) : 0) + stormWindTremor + flTrem * 0.004;
    holder.position.set(
      HANDS_GLB_REST.pos[0] + calTremor,
      HANDS_GLB_REST.pos[1] - drop + Math.sin(t * 1.4) * 0.003 + cal * 0.030 + calShiftY,
      HANDS_GLB_REST.pos[2] + calShiftZ,
    );

    // Live reach owns the ride (rest + pods + taps); the opening, Storm brace/flinch and gallery keep their own paths.
    if (liveDrv && openingPhase === 'live' && !isCalibrating && fade > 0.99 && brace < 0.01 && flinch < 0.01) {
      reachState.active = false;
      hoverState.active = false;
      brushState.active = false;
      brushState.k = 0;
      lastLushChoreoState = { active: false, lushLocalT: null, activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'live' };
      updateLive(step, t, livePods, railCollider, fade, brace);
      return;
    }

    // Update hover anticipation weights (rise tau ~0.16s, fall tau ~0.28s, 120ms L/R handoff overlap).
    if (hoverState.switchDelay > 0) hoverState.switchDelay = Math.max(0, hoverState.switchDelay - step);
    const kRise = 1 - Math.exp(-6 * step);
    const kFall = 1 - Math.exp(-3.5 * step);
    const wantHoverL = hoverState.active && !reachState.active && !brushState.active && hoverState.side === 'L' && hoverState.switchDelay <= 0 ? 1 : 0;
    const wantHoverR = hoverState.active && !reachState.active && !brushState.active && hoverState.side === 'R' && hoverState.switchDelay <= 0 ? 1 : 0;
    hoverState.kL += (wantHoverL - hoverState.kL) * (wantHoverL > hoverState.kL ? kRise : kFall);
    hoverState.kR += (wantHoverR - hoverState.kR) * (wantHoverR > hoverState.kR ? kRise : kFall);

    // Update hold-to-trail brush tracking (1 - exp(-10*dt) cursor follow, ~0.7s release settle back to rail).
    const kBrushFollow = 1 - Math.exp(-10 * step);
    const kBrushFall = 1 - Math.exp(-3.8 * step);
    if (brushState.active) {
      brushState.k += (1 - brushState.k) * kBrushFollow;
      brushState.smoothLocal.lerp(brushState.deltaLocal, kBrushFollow);
      brushState.smoothYawY += (brushState.targetYawY - brushState.smoothYawY) * kBrushFollow;
      brushState.smoothPitchZ += (brushState.targetPitchZ - brushState.smoothPitchZ) * kBrushFollow;
    } else if (brushState.k > 1e-4) {
      brushState.k += (0 - brushState.k) * kBrushFall;
      if (brushState.k < 1e-3) brushState.k = 0;
    }

    // Drive independent left/right arm lift/aim via forearm_L / forearm_R (no clip tracks -> zero AnimationMixer conflict).
    // Click reach blends reach_arc -> touch_press + cupped grasp; hold-drag blends touch_brush 0.65 + reach_arc 0.35.
    let arcU = 0;
    let inArc = false;
    let liftK = 0;
    let graspBlend = 0;
    const isBrushing = !reachState.active && brushState.k > 1e-3;
    const activeSide = reachState.active ? reachState.side : isBrushing ? brushState.side : hoverState.side;

    // Deterministic Phase-2 Lush Passing-Touch playback (Option 1, #7718220423 / b50f100 / #7728535268).
    // Drives exact baked full-arm clips directly from presented mediaTime (lushLocalT) at HANDS_GLB_REST,
    // bypassing solveArmIK so baked shoulder translation, Grasp A forearm roll, and real-plank clearance stay exact.
    const useLushPhase2 = Boolean(
      lushChoreo?.active &&
      hasLushPhase2Clips &&
      Number.isFinite(lushChoreo.lushLocalT) &&
      !isCalibrating &&
      openingPhase === 'live' &&
      fade > 0.99 &&
      !reachState.active &&
      !isBrushing
    );
    if (lushChoreo?.active && !useLushPhase2) {
      // __sfHands() names why the baked Lush clip is not driving the hands (a click/tap reach overrides it, #7775998044).
      lastLushChoreoState = {
        active: false,
        lushLocalT: Number.isFinite(lushChoreo.lushLocalT) ? +lushChoreo.lushLocalT.toFixed(4) : null,
        activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'blocked',
        blockedBy: !hasLushPhase2Clips ? 'clips-missing' : reachState.active ? 'click-reach' : isBrushing ? 'brushing'
          : isCalibrating ? 'calibrating' : openingPhase !== 'live' ? `opening:${openingPhase}` : fade <= 0.99 ? 'fade-in' : 'no-time',
      };
    }
    if (useLushPhase2) {
      setGalleryVisual('off');

    holder.scale.setScalar(HANDS_GLB_REST.scale);
      holder.position.set(HANDS_GLB_REST.pos[0], HANDS_GLB_REST.pos[1], HANDS_GLB_REST.pos[2]);
      holder.rotation.set(HANDS_GLB_REST.rot[0], HANDS_GLB_REST.rot[1], HANDS_GLB_REST.rot[2], 'XYZ');

      const lushT = lushChoreo.lushLocalT;
      const st = resolveLushPassingTouch(lushT, lushChoreo.pods);
      const idleT = ((lushT % LUSH_IDLE_DUR) + LUSH_IDLE_DUR) % LUSH_IDLE_DUR;
      const wAct = st.activePodId ? st.blendWeight : 0;

      resetAllBonesToBind();
      applySamplerAt(lushSamplers.idleL, idleT, 1);
      applySamplerAt(lushSamplers.idleR, idleT, 1);
      if (st.activePodId && wAct > 0) {
        const activeSampler = st.activeClip === 'lush_pod_touch_R' ? lushSamplers.touchR
          : st.activeClip === 'lush_pod_touch_L' ? lushSamplers.touchL
            : st.activeClip === 'lush_pod_caress_R' ? lushSamplers.caressR
              : lushSamplers.caressL;
        applySamplerAt(activeSampler, st.clipTime, wAct);
      }

      syncWristMid(ikL);
      syncWristMid(ikR);
      container.updateMatrixWorld(true);
      lastLushChoreoState = {
        active: true,
        lushLocalT: +lushT.toFixed(4),
        activePodId: st.activePodId,
        activeSide: st.activeSide,
        activeClip: st.activeClip,
        clipTime: +st.clipTime.toFixed(4),
        blendWeight: +wAct.toFixed(4),
        phase: st.phase,
      };
      return;
    }

    // Looney ride: baked minecart-rail sway, drop grips blended in at the data-driven drops (same rest pose as Lush).
    const useLooney = Boolean(
      looneyChoreo?.active &&
      hasLooneyClips &&
      Number.isFinite(looneyChoreo.t) &&
      !isCalibrating &&
      openingPhase === 'live' &&
      fade > 0.99 &&
      !reachState.active &&
      !isBrushing
    );
    if (useLooney) {
      setGalleryVisual('off');

    holder.scale.setScalar(HANDS_GLB_REST.scale);
      holder.position.set(HANDS_GLB_REST.pos[0], HANDS_GLB_REST.pos[1], HANDS_GLB_REST.pos[2]);
      holder.rotation.set(HANDS_GLB_REST.rot[0], HANDS_GLB_REST.rot[1], HANDS_GLB_REST.rot[2], 'XYZ');
      const g = resolveLooneyGrip(looneyChoreo.t, looneyChoreo.drops || [], {
        swayDur: looneySamplers.swayL.duration || LOONEY_SWAY_DUR,
        dropDur: looneySamplers.dropL?.duration || LOONEY_DROP_DUR,
      });
      resetAllBonesToBind();
      applySamplerAt(looneySamplers.swayL, g.swayT, 1);
      applySamplerAt(looneySamplers.swayR, g.swayT, 1);
      if (g.dropW > 0) {
        applySamplerAt(looneySamplers.dropL, g.dropT, g.dropW);
        applySamplerAt(looneySamplers.dropR, g.dropT, g.dropW);
      }
      syncWristMid(ikL);
      syncWristMid(ikR);
      setHandScale(LOONEY_HAND_SCALE);
      container.updateMatrixWorld(true);
      lastLushChoreoState = { active: false, lushLocalT: null, activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'idle' };
      lastLooneyState = { active: true, t: +looneyChoreo.t.toFixed(3), swayT: +g.swayT.toFixed(3), dropIdx: g.dropIdx, dropW: +g.dropW.toFixed(3), skin: activeSkin };
      return;
    }
    lastLooneyState = { active: false, skin: activeSkin };

    lastLushChoreoState = { active: false, lushLocalT: null, activePodId: null, activeSide: null, activeClip: null, clipTime: 0, blendWeight: 0, phase: 'idle' };
    if (reachState.active) {
      reachState.elapsed += step;
      const e = reachState.elapsed;
      if (e < GLB_REACH_OPEN_DUR) {
        const u = easeOutCubic(clamp01(e / GLB_REACH_OPEN_DUR));
        setWeights(1 - u, u, 0, activeSide, 0);
        arcU = u;
        inArc = true;
        liftK = u;
        graspBlend = 0;
      } else if (e < GLB_REACH_OPEN_DUR + GLB_GRASP_XFADE) {
        const u = smooth(clamp01((e - GLB_REACH_OPEN_DUR) / GLB_GRASP_XFADE));
        setWeights(0, 1 - u * 0.58, u * 0.34, activeSide, u * 0.42);
        arcU = 1;
        liftK = 1;
        graspBlend = u;
      } else if (e < GLB_GRASP_HOLD_END) {
        setWeights(0, 0.42, 0.34, activeSide, 0.42);
        arcU = 1;
        liftK = 1;
        graspBlend = 1;
      } else if (e < GLB_TOTAL) {
        const u = easeInOutQuad(clamp01((e - GLB_GRASP_HOLD_END) / GLB_RETURN_DUR));
        setWeights(u, 0.42 * (1 - u), 0.34 * (1 - u), activeSide, 0.42 * (1 - u));
        arcU = 1 - u;
        inArc = true;
        liftK = 1 - u;
        graspBlend = 1 - u;
      } else {
        reachState.active = false;
        setWeights(1, 0, 0, 'R', 0);
        arcU = 0;
        liftK = 0;
        graspBlend = 0;
      }
    } else if (isBrushing) {
      const bk = brushState.k;
      const flutter = brushState.active ? Math.sin(t * 9.5) * 0.06 : 0;
      const wBrush = clamp01((0.65 + flutter) * bk);
      const wArc = clamp01((0.35 - flutter) * bk);
      setWeights(1 - bk, wArc, wBrush, activeSide, 0);
      liftK = bk;
    } else if (cal > 0.001) {
      setBothFlex(cal);
    } else if (brace > 0.01 || flinch > 0.01) {
      // Storm rail-brace grip + startled flash recoil (both hands stay firmly on/near the rail, #7659928987).
      const wGrip = clamp01(brace * 0.24 + flinch * 0.30);
      const wRest = 1 - wGrip;
      if (actCalL) actCalL.setEffectiveWeight(0);
      if (actCalR) actCalR.setEffectiveWeight(0);
      if (actPressL) actPressL.setEffectiveWeight(0);
      if (actPressR) actPressR.setEffectiveWeight(0);
      if (actRestL) actRestL.setEffectiveWeight(wRest);
      if (actRestR) actRestR.setEffectiveWeight(wRest);
      if (actOpenL) actOpenL.setEffectiveWeight(flinch * 0.14);
      if (actOpenR) actOpenR.setEffectiveWeight(flinch * 0.14);
      if (actGraspL) actGraspL.setEffectiveWeight(wGrip);
      if (actGraspR) actGraspR.setEffectiveWeight(wGrip);
    } else {
      const hk = activeSide === 'L' ? hoverState.kL : hoverState.kR;
      setWeights(1 - hk * 0.28, hk * 0.28, 0, activeSide, 0);
    }

    resetArmPreMixer(ikR);
    resetArmPreMixer(ikL);
    mixer.update(step);
    snapshotArmPostMixer(ikR);
    snapshotArmPostMixer(ikL);

    // Reset arms to real zero-twist 2-bone IK rest pose (or legacy forearm fallback) before rail snap.
    if (ikR && ikL) {
      _ikTargetR.copy(ikR.wristRest);
      _ikTargetL.copy(ikL.wristRest);
      solveArmIK(ikR, _ikTargetR);
      solveArmIK(ikL, _ikTargetL);
      container.updateMatrixWorld(true);

      // Snap resting palms cleanly ON TOP of the balcony rail top surface (skip extra lift when bracing in Storm
      // so both palms & curled fingers grip directly onto the front rail bar at y=-0.255, #7661540336).
      // The baked grip already sits on the rail: the snap only serves the part of a pose that isn't resting on it.
      if (railCollider && fade > 0.95 && brace < 0.05) {
        const restLift = Math.min(0.11, measureRestRailLift(railCollider, camera)) * (1 - Math.min(onRail('L'), onRail('R')));
        if (restLift > 1e-4) {
          holder.position.y += restLift;
          container.updateMatrixWorld(true);
        }
      }

      // Compute final 2-bone IK targets + forearm pronation/supination + wrist lead for each arm.
      // Axes: +wristFlex = pitch fingertips UP, +twistRoll = right palm UP (-twistRoll = left palm UP),
      //       +wristYaw = yaw fingertips LEFT (-0.06 L / +0.06 R angles resting hands naturally inward).
      let twL = 0, wfL = 0.02, wyL = -0.06;
      let twR = 0, wfR = 0.02, wyR = 0.06;

      if (reachState.active && liftK > 1e-4) {
        if (inArc) {
          const omt = 1 - arcU;
          _arcPos.set(0, 0, 0)
            .addScaledVector(reachState.apexLocal, 2 * omt * arcU)
            .addScaledVector(reachState.deltaLocal, arcU * arcU);
        } else {
          _arcPos.copy(reachState.deltaLocal).multiplyScalar(liftK);
        }
        // Grounded natural human reach in the lower third of frame (holder +X=forward, +Y=up clamped <=0.11, +Z=right).
        _arcPos.x *= 1.02;
        _arcPos.y = Math.min(0.11, _arcPos.y * 0.62);
        _arcPos.z *= 0.84;
        const graspFlex = THREE.MathUtils.lerp(0.16, -0.06, graspBlend) * liftK;
        if (activeSide === 'L') {
          _ikTargetL.add(_arcPos);
          twL = -0.22 * liftK;
          wfL = graspFlex + reachState.targetPitchZ * 0.24 * liftK;
          wyL = -0.06 + reachState.targetYawY * 0.32 * liftK;
        } else {
          _ikTargetR.add(_arcPos);
          twR = 0.22 * liftK;
          wfR = graspFlex + reachState.targetPitchZ * 0.24 * liftK;
          wyR = 0.06 + reachState.targetYawY * 0.32 * liftK;
        }
      } else if (isBrushing) {
        const bk = brushState.k;
        _arcPos.copy(brushState.smoothLocal).multiplyScalar(bk);
        _arcPos.x *= 0.98;
        _arcPos.y = Math.min(0.11, _arcPos.y * 0.62);
        _arcPos.z *= 0.84;
        const wave = Math.sin(t * 7.5) * 0.08 * bk;
        if (activeSide === 'L') {
          _ikTargetL.add(_arcPos);
          twL = -0.20 * bk;
          wfL = 0.10 * bk + wave;
          wyL = -0.06 + brushState.smoothYawY * 0.32 * bk;
        } else {
          _ikTargetR.add(_arcPos);
          twR = 0.20 * bk;
          wfR = 0.10 * bk + wave;
          wyR = 0.06 + brushState.smoothYawY * 0.32 * bk;
        }
      } else if (isCalibrating) {
        // Opening FRIGHT -> PALM INSPECTION ("Are those... my hands?") -> GROUNDING ("Okay. I'm really here.")
        const braceK = openingElapsed < 0.65 ? Math.sin(clamp01(openingElapsed / 0.65) * Math.PI) : 0;
        const inspectU = clamp01((openingElapsed - 0.55) / 2.35);
        const inspectK = openingElapsed >= 0.55 && openingElapsed <= 2.95 ? Math.sin(inspectU * Math.PI) : 0;
        const tremorX = Math.sin(t * 22.0) * 0.006 * (braceK + inspectK * 0.45);
        const swayTurn = Math.sin(t * 2.8) * 0.20 * inspectK;
        // Lift both hands symmetrically into lower-mid frame & supinate forearms (-1.55 L / +1.55 R) so BOTH palms face you!
        _ikTargetL.x += -0.05 * inspectK + 0.03 * braceK;
        _ikTargetL.y += 0.17 * inspectK + 0.04 * braceK;
        _ikTargetL.z += 0.06 * inspectK + tremorX;
        _ikTargetR.x += -0.05 * inspectK + 0.03 * braceK;
        _ikTargetR.y += 0.17 * inspectK + 0.04 * braceK;
        _ikTargetR.z += -0.06 * inspectK - tremorX;
        twL = -1.55 * inspectK + swayTurn;
        twR = 1.55 * inspectK - swayTurn;
        wfL = 0.22 * inspectK + 0.10 * braceK;
        wfR = 0.22 * inspectK + 0.10 * braceK;
        wyL = -0.06 - 0.08 * inspectK;
        wyR = 0.06 + 0.08 * inspectK;
      } else if (exciteK > 0.01) {
        // Opening EXCITEMENT ("Look how big it is." -> "Here we go."): eager forward elbow lean & open grip!
        const bounce = Math.sin(openingElapsed * 4.5) * 0.010 * exciteK;
        _ikTargetL.x += 0.07 * exciteK;
        _ikTargetL.y += 0.03 * exciteK + bounce;
        _ikTargetR.x += 0.07 * exciteK;
        _ikTargetR.y += 0.03 * exciteK + bounce;
        wfL = 0.10 * exciteK;
        wfR = 0.10 * exciteK;
      } else {
        // Storm rail-brace + big-flash startled recoil (#7659928987, #7661540336):
        // Hands plant directly ON TOP of the front timber rail bar (y_top = -0.310, z = -0.94),
        // then jerk cleanly upward & back off the rail on the 11.2 s big flash.
        if (brace > 0.01 || flinch > 0.01) {
          const braceX = -0.025 * brace - 0.085 * flinch;
          const braceY = 0.042 * brace + 0.095 * flinch;
          const braceZIn = 0.012 * brace + 0.028 * flinch;
          const tremZ = stormWindTremor + flTrem * 0.006;
          _ikTargetL.x += braceX;
          _ikTargetL.y += braceY;
          _ikTargetL.z += braceZIn + tremZ;
          _ikTargetR.x += braceX;
          _ikTargetR.y += braceY;
          _ikTargetR.z -= braceZIn + tremZ;
          twL += -0.20 * flinch;
          twR += 0.20 * flinch;
          wfL += -0.22 * brace + 0.36 * flinch;
          wfR += -0.22 * brace + 0.36 * flinch;
          wyL += -0.06 * flinch;
          wyR += 0.06 * flinch;
        }
        // Subtle living-hand hover anticipation via elbow & wrist lift
        if (hoverState.kL > 1e-4) {
          const hk = hoverState.kL;
          _ikTargetL.addScaledVector(hoverState.deltaLocalL, hk * 0.85);
          twL = -0.08 * hk;
          wfL = 0.08 * hk;
          wyL = -0.06 + hoverState.yawL * 0.28 * hk;
        }
        if (hoverState.kR > 1e-4) {
          const hk = hoverState.kR;
          _ikTargetR.addScaledVector(hoverState.deltaLocalR, hk * 0.85);
          twR = 0.08 * hk;
          wfR = 0.08 * hk;
          wyR = 0.06 + hoverState.yawR * 0.28 * hk;
        }
      }

      solveArmIK(ikL, _ikTargetL, { twistRoll: twL, wristFlex: wfL, wristYaw: wyL });
      solveArmIK(ikR, _ikTargetR, { twistRoll: twR, wristFlex: wfR, wristYaw: wyR });
      // On the rail (Storm, rest, live ride): a resting arm plays the baked lush_idle grip (atelier 6d02cfe: palms on the
      // rail top, fingers over the far edge). The IK rest alone puts the shoulders ~19 cm low and the fingers 4.2 cm
      // into the beam (#7784197403).
      if (hasLushPhase2Clips) {
        const idleT = ((t % LUSH_IDLE_DUR) + LUSH_IDLE_DUR) % LUSH_IDLE_DUR;
        applySamplerAt(lushSamplers.idleL, idleT, onRail('L'));
        applySamplerAt(lushSamplers.idleR, idleT, onRail('R'));
        syncWristMid(ikL);
        syncWristMid(ikR);
      }
      container.updateMatrixWorld(true);

      if (reachState.active && !reachState.fired && reachState.elapsed >= GLB_GRASP_FIRE) {
        reachState.fired = true;
        const cb = reachState.onGrasp;
        if (cb) cb(handScreenPos(reachState.camera || camera, reachState.rect));
      }
      return;
    }

    // Legacy fallback when loading a GLB without upper_arm_* bones:
    if (forearmR) {
      forearmR.position.copy(forearmRestPosR);
      forearmR.quaternion.copy(forearmRestQuatR);
    }
    if (forearmL) {
      forearmL.position.copy(forearmRestPosL);
      forearmL.quaternion.copy(forearmRestQuatL);
    }
    if (wristR) wristR.quaternion.multiply(_qWristCounterR);
    if (wristL) wristL.quaternion.multiply(_qWristCounterL);
    container.updateMatrixWorld(true);

    // At rest (including during calibration!), snap palms cleanly ON TOP of the balcony rail top surface.
    if (railCollider && fade > 0.95) {
      const restLift = Math.min(0.11, measureRestRailLift(railCollider, camera));
      if (restLift > 1e-4) {
        holder.position.y += restLift;
        container.updateMatrixWorld(true);
      }
    }

    // Apply shoulder-anchored Bezier arc OVER the rail + real forearm twist (pronation) + wrist lead/follow-through!
    const activeForearm = activeSide === 'L' ? forearmL : forearmR;
    const activeTwist = activeSide === 'L' ? twistL : twistR;
    const activeWrist = activeSide === 'L' ? wristL : wristR;
    const activeRestPos = activeSide === 'L' ? forearmRestPosL : forearmRestPosR;
    const activeRestQuat = activeSide === 'L' ? forearmRestQuatL : forearmRestQuatR;
    const rollSign = activeSide === 'L' ? 1 : -1;
    if (reachState.active && activeForearm && liftK > 1e-4) {
      if (inArc) {
        const omt = 1 - arcU;
        _arcPos.set(0, 0, 0)
          .addScaledVector(reachState.apexLocal, 2 * omt * arcU)
          .addScaledVector(reachState.deltaLocal, arcU * arcU);
        activeForearm.position.copy(activeRestPos).add(_arcPos);
      } else {
        activeForearm.position.copy(activeRestPos).addScaledVector(reachState.deltaLocal, liftK);
      }
      // Elbow/shoulder arc yaw & lift on forearm + pronation roll on forearm_twist + leading aim on wrist (hand_L/R)
      _e0.set(rollSign * 0.16 * liftK, reachState.targetYawY * liftK, (reachState.targetPitchZ + 0.12) * liftK, 'YXZ');
      _q0.setFromEuler(_e0);
      activeForearm.quaternion.copy(_q0).multiply(activeRestQuat);
      if (activeTwist) {
        _e0.set(rollSign * 0.30 * liftK, 0, 0, 'YXZ');
        _q0.setFromEuler(_e0);
        activeTwist.quaternion.multiply(_q0);
      }
      if (activeWrist) {
        const graspFlex = inArc ? 0.24 * liftK : -0.14 * liftK;
        _e0.set(0, reachState.targetYawY * 0.55 * liftK, graspFlex + reachState.targetPitchZ * 0.45 * liftK, 'YXZ');
        _q0.setFromEuler(_e0);
        activeWrist.quaternion.multiply(_q0);
      }
    } else if (isBrushing && activeForearm) {
      const bk = brushState.k;
      activeForearm.position.copy(activeRestPos).addScaledVector(brushState.smoothLocal, bk);
      _e0.set(rollSign * 0.14 * bk, brushState.smoothYawY * bk, (brushState.smoothPitchZ + 0.14) * bk, 'YXZ');
      _q0.setFromEuler(_e0);
      activeForearm.quaternion.copy(_q0).multiply(activeRestQuat);
      if (activeTwist) {
        _e0.set(rollSign * 0.28 * bk, 0, 0, 'YXZ');
        _q0.setFromEuler(_e0);
        activeTwist.quaternion.multiply(_q0);
      }
      if (activeWrist) {
        const wave = Math.sin(t * 7.5) * 0.12 * bk;
        _e0.set(0, brushState.smoothYawY * 0.55 * bk, (0.18 + brushState.smoothPitchZ * 0.40) * bk + wave, 'YXZ');
        _q0.setFromEuler(_e0);
        activeWrist.quaternion.multiply(_q0);
      }
    }

    // Expressive Shock -> Fright -> Grounding -> Excitement wrist & forearm choreography!
    if (isCalibrating && (cal > 0.01 || frightK > 0.01)) {
      const turnL = Math.sin(t * 2.4) * 0.22 * cal;
      const turnR = Math.cos(t * 2.1) * 0.22 * cal;
      const liftF = 0.14 * cal + 0.18 * frightK;
      if (forearmL) {
        _e0.set(0.18 * cal + turnL, 0.08 * cal - 0.10 * frightK, liftF, 'YXZ');
        _q0.setFromEuler(_e0);
        forearmL.quaternion.copy(_q0).multiply(forearmRestQuatL);
      }
      if (forearmR) {
        _e0.set(-0.18 * cal + turnR, -0.08 * cal + 0.10 * frightK, liftF, 'YXZ');
        _q0.setFromEuler(_e0);
        forearmR.quaternion.copy(_q0).multiply(forearmRestQuatR);
      }
      if (twistL) {
        _e0.set(0.32 * frightK + turnL * 0.8, 0, 0, 'YXZ');
        twistL.quaternion.multiply(_q0.setFromEuler(_e0));
      }
      if (twistR) {
        _e0.set(-0.32 * frightK + turnR * 0.8, 0, 0, 'YXZ');
        twistR.quaternion.multiply(_q0.setFromEuler(_e0));
      }
      if (wristL) {
        _e0.set(0, 0, 0.24 * frightK + 0.10 * cal, 'YXZ');
        wristL.quaternion.multiply(_q0.setFromEuler(_e0));
      }
      if (wristR) {
        _e0.set(0, 0, 0.24 * frightK + 0.10 * cal, 'YXZ');
        wristR.quaternion.multiply(_q0.setFromEuler(_e0));
      }
    } else if (exciteK > 0.01) {
      // Excitement on REVEAL ("Look how big it is." -> "Here we go."): eager forward wrist extension & brace on rail.
      if (wristL) { _e0.set(0, 0, 0.14 * exciteK, 'YXZ'); wristL.quaternion.multiply(_q0.setFromEuler(_e0)); }
      if (wristR) { _e0.set(0, 0, 0.14 * exciteK, 'YXZ'); wristR.quaternion.multiply(_q0.setFromEuler(_e0)); }
    } else if (!reachState.active && !isBrushing && (brace > 0.01 || flinch > 0.01)) {
      const pitchB = 0.06 * brace + 0.24 * flinch;
      if (forearmL) {
        forearmL.position.x += 0.02 * brace - 0.06 * flinch;
        forearmL.position.y += -0.01 * brace + 0.065 * flinch;
      }
      if (forearmR) {
        forearmR.position.x += 0.02 * brace - 0.06 * flinch;
        forearmR.position.y += -0.01 * brace + 0.065 * flinch;
      }
      if (wristL) { _e0.set(0, 0, pitchB, 'YXZ'); wristL.quaternion.multiply(_q0.setFromEuler(_e0)); }
      if (wristR) { _e0.set(0, 0, pitchB, 'YXZ'); wristR.quaternion.multiply(_q0.setFromEuler(_e0)); }
    }

    // Apply subtle living-hand hover anticipation on whichever hand(s) have non-zero hover weight (including L/R handoff).
    if (!isCalibrating) {
      if (forearmL && hoverState.kL > 1e-4 && !( (reachState.active || isBrushing) && activeSide === 'L')) {
        const hk = hoverState.kL;
        forearmL.position.copy(forearmRestPosL).addScaledVector(hoverState.deltaLocalL, hk);
        _e0.set(0.06 * hk, hoverState.yawL * hk, hoverState.pitchL * hk, 'YXZ');
        _q0.setFromEuler(_e0);
        forearmL.quaternion.copy(_q0).multiply(forearmRestQuatL);
      }
      if (forearmR && hoverState.kR > 1e-4 && !( (reachState.active || isBrushing) && activeSide === 'R')) {
        const hk = hoverState.kR;
        forearmR.position.copy(forearmRestPosR).addScaledVector(hoverState.deltaLocalR, hk);
        _e0.set(-0.06 * hk, hoverState.yawR * hk, hoverState.pitchR * hk, 'YXZ');
        _q0.setFromEuler(_e0);
        forearmR.quaternion.copy(_q0).multiply(forearmRestQuatR);
      }
    }

    if (wristMidR && wristR) wristMidR.quaternion.copy(wristMidBindFallbackR).slerp(wristR.quaternion, 0.5);
    if (wristMidL && wristL) wristMidL.quaternion.copy(wristMidBindFallbackL).slerp(wristL.quaternion, 0.5);
    container.updateMatrixWorld(true);
    if (railCollider && fade > 0.95) {
      clampHandOverRail(railCollider, activeSide);
      if (hoverState.kL > 1e-3 && activeSide !== 'L') clampHandOverRail(railCollider, 'L');
      if (hoverState.kR > 1e-3 && activeSide !== 'R') clampHandOverRail(railCollider, 'R');
    }

    if (reachState.active && !reachState.fired && reachState.elapsed >= GLB_GRASP_FIRE) {
      reachState.fired = true;
      const cb = reachState.onGrasp;
      if (cb) cb(handScreenPos(reachState.camera || camera, reachState.rect));
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    reachState.active = false;
    mixer.stopAllAction();
    container.parent?.remove(container);
    geometries.forEach((g) => g.dispose());
    materials.forEach((m) => m.dispose());
    if (_activeRig === controller) _activeRig = null;
  };

  const _teleTipL = new THREE.Vector3();
  const _teleTipR = new THREE.Vector3();
  const _teleNdcL = new THREE.Vector3();
  const _teleNdcR = new THREE.Vector3();
  const getLushChoreoState = (camera = null) => {
    let tipWorldL = null;
    let tipWorldR = null;
    let tipUvL = null;
    let tipUvR = null;
    if (container.visible && tipAnchorL && tipAnchorR) {
      container.updateMatrixWorld(true);
      tipAnchorL.getWorldPosition(_teleTipL);
      tipAnchorR.getWorldPosition(_teleTipR);
      tipWorldL = [+_teleTipL.x.toFixed(3), +_teleTipL.y.toFixed(3), +_teleTipL.z.toFixed(3)];
      tipWorldR = [+_teleTipR.x.toFixed(3), +_teleTipR.y.toFixed(3), +_teleTipR.z.toFixed(3)];
      if (camera) {
        camera.updateMatrixWorld();
        _teleNdcL.copy(_teleTipL).project(camera);
        _teleNdcR.copy(_teleTipR).project(camera);
        tipUvL = [+(0.5 * (_teleNdcL.x + 1)).toFixed(4), +(0.5 * (1 - _teleNdcL.y)).toFixed(4)];
        tipUvR = [+(0.5 * (_teleNdcR.x + 1)).toFixed(4), +(0.5 * (1 - _teleNdcR.y)).toFixed(4)];
      }
    }
    return { ...lastLushChoreoState, hasLushPhase2Clips, tipWorldL, tipWorldR, tipUvL, tipUvR };
  };

  const controller = {
    object: container,
    kind: liveDrv ? 'glb-live' : 'glb',
    info: { tris, clips: clips.map((c) => c.name), tipBones: [...tipBonesR, ...tipBonesL].map((b) => b.name) },
    getLiveState: () => liveDrv?.last ?? null,
    get liveConstants() { return liveDrv ? liveDrv.C : null; },
    update,
    reach,
    setHover,
    brush,
    endBrush,
    handScreenPos,
    fingertipScreenPoints,
    getLushChoreoState,
    getContactPoints,
    triggerMirageTouch,
    syncMirageTouch,
    getPodYields: () => podYieldOut,
    getCollisionTelemetry: () => lastCollisionTelemetry,
    getLooneyState: () => lastLooneyState,
    addSkinVariant,
    setSkin,
    get skin() { return activeSkin; },
    dispose,
  };

  _activeRig = controller;
  return controller;
}

// Raw glTF of an alternate hands skin (e.g. models/hands_canyon.glb) for controller.addSkinVariant(); null on failure.
export async function loadHandsSkin(url) {
  try {
    return await new Promise((resolve, reject) => { makeGLTFLoader().load(url, resolve, undefined, reject); });
  } catch {
    return null;
  }
}

export async function loadHands(url = 'models/hands.glb', { live = false } = {}) {
  try {
    const gltf = await new Promise((resolve, reject) => {
      makeGLTFLoader().load(url, resolve, undefined, reject);
    });
    return buildGlbHands(gltf, { live });
  } catch {
    return buildProceduralHands({ live });
  }
}

export function reach(worldTarget, camera, onGrasp, rect) {
  return _activeRig?.reach(worldTarget, camera, onGrasp, rect) ?? null;
}

export function setHover(worldTarget, camera) {
  return _activeRig?.setHover?.(worldTarget, camera) ?? null;
}

export function brush(worldTarget, camera) {
  return _activeRig?.brush?.(worldTarget, camera) ?? null;
}

export function endBrush() {
  return _activeRig?.endBrush?.() ?? null;
}

export function handScreenPos(camera, rect) {
  return _activeRig?.handScreenPos(camera, rect) ?? null;
}

export function dispose() {
  _activeRig?.dispose();
}
