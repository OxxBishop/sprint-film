import * as THREE from 'three';
import { isJiraLandmarkHit } from './touch';

/**
 * Item 2 (#7163058828): Interactivity pass — hover classification, cursor states,
 * 1-line contextual hints, and lantern click brighten/flicker reactor.
 * Behind `?interact=off` (enabled by default).
 */

export const HINTS = Object.freeze({
  bud: 'Click bioluminescent bud to bloom · hold to brush · scroll to lean',
  creature: 'Click creature to startle · hold to brush · scroll to lean',
  lantern: 'Click lantern to brighten · hold to brush · scroll to lean',
  foliage: 'Hold & drag to part foliage · click to inspect · scroll to lean',
  landmark: 'Click landmark to inspect sprint issue · hold to brush',
  world: 'Click to inspect · hold to brush · scroll to lean',
  explore: 'Explore mode: drag to orbit · scroll to zoom · press E to return',
  brushing: 'Brushing foliage… release to stop',
});

export function classifyHoverTarget(hit) {
  if (!hit || !hit.object) {
    return { kind: 'none', cursor: 'grab', hint: HINTS.world };
  }
  const o = hit.object;
  const name = o.name || '';
  const mat = Array.isArray(o.material) ? o.material[0] : o.material;
  const matName = mat?.name || '';

  if (o.userData?.isBudBloom || /^lush-buds-/i.test(name)) {
    return { kind: 'bud', cursor: 'pointer', hint: HINTS.bud };
  }
  if (o.userData?.speciesId || /^creature-/i.test(name)) {
    return { kind: 'creature', cursor: 'pointer', hint: HINTS.creature };
  }
  if (
    mat?.userData?.isEmissiveLantern ||
    /mat_lantern_glow/i.test(matName) ||
    /^LANTERN_/i.test(name) ||
    /lantern/i.test(name)
  ) {
    return { kind: 'lantern', cursor: 'pointer', hint: HINTS.lantern };
  }
  if (
    /^LEAF_|^ENV_FLORA/i.test(name) ||
    /^MAT_LEAF_|^MAT_LUSH_FLORA/i.test(matName) ||
    o.userData?.isFoliage
  ) {
    return { kind: 'foliage', cursor: 'grab', hint: HINTS.foliage };
  }
  if (isJiraLandmarkHit(hit)) {
    return { kind: 'landmark', cursor: 'pointer', hint: HINTS.landmark };
  }
  return { kind: 'world', cursor: 'crosshair', hint: HINTS.world };
}

/**
 * Click-to-brighten / flicker reactor for lantern meshes (both MeshBasicMaterial glow glass
 * and standard/lambert emissive lanterns). Zero extra draw calls.
 */
export function createLanternReactor() {
  const active = new Map(); // material -> { baseColor, baseEmissiveIntensity, timer, duration }

  return {
    trigger(mesh, { duration = 2.6, boost = 1.15 } = {}) {
      if (!mesh) return false;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      let triggered = false;
      for (const mat of mats) {
        if (!mat) continue;
        if (!active.has(mat)) {
          active.set(mat, {
            baseColor: mat.color ? mat.color.clone() : new THREE.Color(1, 1, 1),
            baseEmissiveIntensity: Number.isFinite(mat.emissiveIntensity) ? mat.emissiveIntensity : 0,
            timer: duration,
            duration,
            boost,
          });
        } else {
          const entry = active.get(mat);
          entry.timer = duration;
          entry.duration = duration;
          entry.boost = boost;
        }
        triggered = true;
      }
      return triggered;
    },
    update(dt = 0.016, t = 0) {
      if (active.size === 0) return;
      const step = Math.min(Math.max(dt, 0.001), 0.1);
      for (const [mat, entry] of active.entries()) {
        entry.timer = Math.max(0, entry.timer - step);
        const env = entry.duration > 0 ? entry.timer / entry.duration : 0;
        const flicker = 0.72 + 0.28 * Math.sin(t * 28.0 + entry.timer * 14.0);
        const mult = 1.0 + env * env * entry.boost * flicker;
        if (mat.isMeshBasicMaterial && mat.color) {
          mat.color.copy(entry.baseColor).multiplyScalar(mult);
        } else if (Number.isFinite(mat.emissiveIntensity)) {
          mat.emissiveIntensity = Math.max(entry.baseEmissiveIntensity * mult, entry.baseEmissiveIntensity + env * entry.boost);
        }
        if (entry.timer <= 0.0001) {
          if (mat.isMeshBasicMaterial && mat.color) mat.color.copy(entry.baseColor);
          else if (Number.isFinite(mat.emissiveIntensity)) mat.emissiveIntensity = entry.baseEmissiveIntensity;
          active.delete(mat);
        }
      }
    },
    get activeCount() {
      return active.size;
    },
    dispose() {
      for (const [mat, entry] of active.entries()) {
        if (mat.isMeshBasicMaterial && mat.color) mat.color.copy(entry.baseColor);
        else if (Number.isFinite(mat.emissiveIntensity)) mat.emissiveIntensity = entry.baseEmissiveIntensity;
      }
      active.clear();
    },
  };
}
