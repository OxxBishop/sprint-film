import * as THREE from 'three';
import { makeGLTFLoader } from './gltf';
import { stylize } from './style';
import { HANDS_3D_OFF } from './flags';

/**
 * Item 4 (#7163058828): 3D Hands Viewmodel Loader & Hand Camera Layer (web-side prep).
 * - Dedicated camera layer (`HANDS_CAMERA_LAYER = 2`) so foreground hands render cleanly
 *   without world-raycast interference or world-layer conflicts.
 * - Skinned GLB loader (`bindSkinnedHandsClips`) supporting `idle`, `grip`, and `reach` clips
 *   with smooth AnimationMixer crossfading.
 * - Stylized placeholder viewmodel active immediately until the Blender skinned GLB lands.
 * - Zero unsolicited 404s: `HANDS_VIEWMODEL_MANIFEST.url` stays null until the GLB is added.
 * - Behind `?hands3d=off` (`HANDS_3D_OFF`, enabled by default).
 */

export const HANDS_CAMERA_LAYER = 2;

export const HANDS_VIEWMODEL_CLIPS = Object.freeze(['idle', 'grip', 'reach']);

// Set `url: 'models/hands_viewmodel.glb'` once the Blender skinned GLB lands from the PC.
export const HANDS_VIEWMODEL_MANIFEST = Object.freeze({
  url: null,
});

export function attachHandCameraLayer(root, camera = null) {
  if (root) {
    root.layers.set(HANDS_CAMERA_LAYER);
    root.traverse((o) => {
      o.layers.set(HANDS_CAMERA_LAYER);
      if (o.isMesh) {
        o.userData.noTouch = true;
        o.raycast = () => {};
        o.frustumCulled = false;
        o.castShadow = false;
        o.receiveShadow = false;
        o.renderOrder = 50;
      }
    });
  }
  if (camera?.layers) {
    camera.layers.enable(HANDS_CAMERA_LAYER);
  }
}

/** Lightweight procedural placeholder pair of foreground hands until the skinned GLB lands. */
export function buildPlaceholderHandsViewmodel() {
  const group = new THREE.Group();
  group.name = 'hands-viewmodel-placeholder';

  const skinMat = stylize(new THREE.MeshLambertMaterial({ color: '#c89b7b' }), null, { viewmodel: true });
  const cuffMat = stylize(new THREE.MeshLambertMaterial({ color: '#3b332d' }), null, { viewmodel: true });

  const makeHand = (side) => {
    const h = new THREE.Group();
    h.name = side < 0 ? 'placeholder-hand-left' : 'placeholder-hand-right';
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.028, 0.11), skinMat);
    palm.position.set(0, 0, -0.05);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.28, 8), cuffMat);
    arm.rotation.x = Math.PI / 2;
    arm.position.set(0, -0.01, 0.14);
    h.add(palm, arm);
    h.position.set(side * 0.28, -0.34, -0.62);
    h.rotation.set(0.18, side * -0.14, side * 0.08);
    return h;
  };

  const left = makeHand(-1);
  const right = makeHand(1);
  group.add(left, right);
  attachHandCameraLayer(group);

  let state = 'idle';
  let blend = 0;

  return {
    object: group,
    left,
    right,
    setState(next) {
      if (HANDS_VIEWMODEL_CLIPS.includes(next)) state = next;
    },
    getState: () => state,
    update(dt = 0.016, t = 0) {
      const targetBlend = state === 'reach' ? 1.0 : state === 'grip' ? 0.5 : 0.0;
      blend += (targetBlend - blend) * Math.min(1, dt * 8.0);
      const bob = Math.sin(t * 1.9) * 0.008;
      // Right hand extends forward on 'reach', both hands lower/curl slightly on 'grip'
      const reachAmt = Math.max(0, (blend - 0.5) * 2.0);
      const gripAmt = 1.0 - Math.abs(blend - 0.5) * 2.0;
      left.position.set(-0.28, -0.34 + bob - gripAmt * 0.03, -0.62 - gripAmt * 0.04);
      left.rotation.x = 0.18 + gripAmt * 0.22;
      right.position.set(0.28 - reachAmt * 0.08, -0.34 + bob + reachAmt * 0.14 - gripAmt * 0.03, -0.62 - reachAmt * 0.24 - gripAmt * 0.04);
      right.rotation.x = 0.18 - reachAmt * 0.35 + gripAmt * 0.22;
    },
    dispose() {
      group.traverse((o) => {
        if (o.isMesh) o.geometry?.dispose?.();
      });
      skinMat.dispose();
      cuffMat.dispose();
    },
  };
}

function findClip(clips, patterns) {
  for (const re of patterns) {
    const found = clips.find((c) => re.test(c.name || ''));
    if (found) return found;
  }
  return clips[0] || null;
}

/**
 * Bind a loaded skinned GLB (`gltf`) with `idle`, `grip`, and `reach` AnimationClips
 * onto `HANDS_CAMERA_LAYER` with smooth AnimationMixer crossfading.
 */
export function bindSkinnedHandsClips(gltf) {
  const root = gltf?.scene || gltf?.scenes?.[0];
  if (!root) throw new Error('Hands viewmodel GLB contains no scene');

  const clips = gltf.animations || [];
  const mixer = new THREE.AnimationMixer(root);

  const clipMap = {
    idle: findClip(clips, [/^idle$/i, /idle|rest|breath/i]),
    grip: findClip(clips, [/^grip$/i, /grip|hold|rail|clasp/i]),
    reach: findClip(clips, [/^reach$/i, /reach|touch|grab|extend/i]),
  };

  const actions = {};
  for (const name of HANDS_VIEWMODEL_CLIPS) {
    const clip = clipMap[name];
    if (clip) {
      const action = mixer.clipAction(clip);
      if (name === 'reach') action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = name === 'reach';
      actions[name] = action;
    }
  }

  root.traverse((o) => {
    if (o.isMesh && o.material) {
      o.material = Array.isArray(o.material)
        ? o.material.map((m) => stylize(m, null, { viewmodel: true }))
        : stylize(o.material, null, { viewmodel: true });
    }
  });
  attachHandCameraLayer(root);

  let currentState = 'idle';
  if (actions.idle) actions.idle.reset().play();

  return {
    object: root,
    mixer,
    actions,
    availableClips: Object.keys(actions),
    setState(next, fadeSec = 0.22) {
      if (!HANDS_VIEWMODEL_CLIPS.includes(next) || next === currentState) return false;
      const prevAction = actions[currentState];
      const nextAction = actions[next];
      currentState = next;
      if (nextAction) {
        nextAction.reset().fadeIn(fadeSec).play();
        if (prevAction && prevAction !== nextAction) prevAction.fadeOut(fadeSec);
      }
      return true;
    },
    getState: () => currentState,
    update(dt = 0.016) {
      mixer.update(Math.min(Math.max(dt, 0), 0.1));
    },
    dispose() {
      mixer.stopAllAction();
      root.traverse((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose?.());
          else o.material?.dispose?.();
        }
      });
    },
  };
}

/**
 * High-level 3D hands viewmodel controller:
 * - Mounts immediately with the placeholder viewmodel on `HANDS_CAMERA_LAYER`.
 * - Optionally loads a skinned GLB (`idle`/`grip`/`reach`) and hot-swaps seamlessly.
 * - Follows camera position & orientation in camera-local space during ride (`rw > 0.15`).
 */
export function createHandsViewmodel({
  enabled = !HANDS_3D_OFF,
  url = HANDS_VIEWMODEL_MANIFEST.url,
  loader = null,
} = {}) {
  const root = new THREE.Group();
  root.name = 'hands-viewmodel-root';
  root.layers.set(HANDS_CAMERA_LAYER);
  root.visible = Boolean(enabled);

  const placeholder = buildPlaceholderHandsViewmodel();
  root.add(placeholder.object);

  let glbRig = null;
  let mode = 'placeholder';
  let disposed = false;

  const loadGlb = async (glbUrl) => {
    if (!enabled || !glbUrl || disposed) return null;
    try {
      const gltfLoader = loader || makeGLTFLoader();
      const gltf = await gltfLoader.loadAsync(glbUrl);
      if (disposed) return null;
      const bound = bindSkinnedHandsClips(gltf);
      if (glbRig) {
        root.remove(glbRig.object);
        glbRig.dispose();
      }
      glbRig = bound;
      placeholder.object.visible = false;
      root.add(glbRig.object);
      glbRig.setState(placeholder.getState(), 0.05);
      mode = 'glb';
      return bound;
    } catch {
      // Keep placeholder active cleanly if GLB is missing or fails to parse
      return null;
    }
  };

  if (enabled && url) {
    loadGlb(url);
  }

  return {
    object: root,
    enabled: Boolean(enabled),
    layer: HANDS_CAMERA_LAYER,
    getMode: () => mode,
    getState: () => (glbRig ? glbRig.getState() : placeholder.getState()),
    setState(next, fadeSec = 0.22) {
      placeholder.setState(next);
      glbRig?.setState(next, fadeSec);
    },
    loadGlb,
    update(dt = 0.016, { camera = null, rw = 1, t = 0 } = {}) {
      if (!enabled) {
        root.visible = false;
        return;
      }
      root.visible = rw > 0.15;
      if (camera) {
        attachHandCameraLayer(null, camera);
        root.position.copy(camera.position);
        root.quaternion.copy(camera.quaternion);
      }
      if (glbRig) glbRig.update(dt);
      else placeholder.update(dt, t);
    },
    dispose() {
      disposed = true;
      placeholder.dispose();
      glbRig?.dispose?.();
      glbRig = null;
    },
  };
}
