import * as THREE from 'three';
import { LOOK, stylize } from './style';

/**
 * World 4 — Drowned Cathedral (Finale) Stained-Glass Issue Panes (#7320654611, #7363377514).
 * - Data-driven issue overlay bound directly to `partitionSprintIssues(sprint)[LOOK.DAWN]`
 *   (late-shipped issues -> warm golden lit panes; carried-over/unfinished issues -> cool submerged panes).
 * - Uses lightweight pointed-arch stained-glass placeholder meshes until atelier's Drowned Cathedral
 *   meshes & `cathedral_panes.json` land (`applySlotJson` + `swapMesh` swap cleanly in place).
 * - Handles overflow (> MAX_CATHEDRAL_PANES) the exact same round-robin way as Lush `budBloom.js`
 *   so zero real sprint issues are ever silently dropped.
 */

export const MAX_CATHEDRAL_PANES = 10;

// Curved sanctuary arc framing the Drowned Cathedral ahead of the kneeling shoreline (X1 = 44 -> Cathedral x = 178).
// Replaceable verbatim via `applySlotJson(json)` once atelier delivers `cathedral_panes.json`.
export const DEFAULT_CATHEDRAL_PANE_SLOTS = Object.freeze([
  { id: 'PANE_01', pos: [126, 22, -32], rotY: -Math.PI * 0.38, width: 6.4, height: 11.5 },
  { id: 'PANE_02', pos: [134, 25, -24], rotY: -Math.PI * 0.42, width: 6.4, height: 12.2 },
  { id: 'PANE_03', pos: [141, 28, -16], rotY: -Math.PI * 0.46, width: 6.6, height: 13.0 },
  { id: 'PANE_04', pos: [146, 30, -8],  rotY: -Math.PI * 0.49, width: 6.8, height: 13.6 },
  { id: 'PANE_05', pos: [148, 31, 0],   rotY: -Math.PI * 0.50, width: 7.0, height: 14.0 },
  { id: 'PANE_06', pos: [146, 30, 8],   rotY: -Math.PI * 0.51, width: 6.8, height: 13.6 },
  { id: 'PANE_07', pos: [141, 28, 16],  rotY: -Math.PI * 0.54, width: 6.6, height: 13.0 },
  { id: 'PANE_08', pos: [134, 25, 24],  rotY: -Math.PI * 0.58, width: 6.4, height: 12.2 },
  { id: 'PANE_09', pos: [126, 22, 32],  rotY: -Math.PI * 0.62, width: 6.4, height: 11.5 },
  { id: 'PANE_10', pos: [138, 17, 0],   rotY: -Math.PI * 0.50, width: 6.2, height: 10.6 },
]);

const LIT_COLOR = '#ffd27a';
const LIT_EMISSIVE = '#ff9c38';
const SUBMERGED_COLOR = '#5a7e9e';
const SUBMERGED_EMISSIVE = '#204260';

function makePointedArchGeometry(width, height) {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const shoulderY = hh * 0.32;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, -hh);
  shape.lineTo(hw, -hh);
  shape.lineTo(hw, shoulderY);
  shape.quadraticCurveTo(hw * 0.86, hh * 0.82, 0, hh);
  shape.quadraticCurveTo(-hw * 0.86, hh * 0.82, -hw, shoulderY);
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 8);
}

function makePlaceholderPaneObject(slot) {
  const holder = new THREE.Group();
  holder.name = slot.id;

  const glassGeo = makePointedArchGeometry(slot.width, slot.height);
  const glassMat = stylize(new THREE.MeshLambertMaterial({
    color: LIT_COLOR,
    emissive: LIT_EMISSIVE,
    emissiveIntensity: 0.65,
    transparent: true,
    opacity: 0.90,
    side: THREE.DoubleSide,
  }), null, { worldId: LOOK.DAWN });
  const glass = new THREE.Mesh(glassGeo, glassMat);
  glass.name = `${slot.id}_glass`;
  glass.userData.isJiraLandmark = true;
  glass.userData.slotKind = 'pane';
  holder.add(glass);

  // Dark leaded mullion frame around the pane for clear cathedral silhouette.
  const frameGeo = makePointedArchGeometry(slot.width * 1.12, slot.height * 1.07);
  const frameMat = stylize(new THREE.MeshLambertMaterial({
    color: '#222630',
    emissive: '#0c0e14',
    emissiveIntensity: 0.15,
    side: THREE.DoubleSide,
  }), null, { worldId: LOOK.DAWN });
  const frame = new THREE.Mesh(frameGeo, frameMat);
  frame.position.z = -0.18;
  frame.userData.isJiraLandmark = true;
  frame.userData.slotKind = 'pane';
  holder.add(frame);

  return { holder, glass, glassMat, ownGeos: [glassGeo, frameGeo], ownMats: [glassMat, frameMat] };
}

function normalizePaneSlots(rawSlots) {
  const arr = Array.isArray(rawSlots) ? rawSlots : [];
  return arr.map((s, i) => {
    const p = Array.isArray(s.pos) ? s.pos : (Array.isArray(s.world_pos) ? s.world_pos : [140, 24, -28 + i * 6]);
    return {
      index: i,
      id: String(s.id || s.name || `PANE_${String(i + 1).padStart(2, '0')}`),
      pos: new THREE.Vector3(Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0),
      rotY: Number.isFinite(Number(s.rotY)) ? Number(s.rotY) : -Math.PI * 0.5,
      width: Number.isFinite(Number(s.width)) ? Number(s.width) : 6.5,
      height: Number.isFinite(Number(s.height)) ? Number(s.height) : 12.5,
      issues: [],
      isLit: true,
      glow: '#ffe09c',
      pulseAt: -999,
      holder: null,
      glassMat: null,
      ownGeos: [],
      ownMats: [],
    };
  });
}

export function createCathedralPaneSystem({
  enabled = true,
  slots = DEFAULT_CATHEDRAL_PANE_SLOTS,
  meshFactory = null,
} = {}) {
  const group = new THREE.Group();
  group.name = 'cathedral-issue-panes';
  group.visible = false;

  let slotList = [];
  let customFactory = typeof meshFactory === 'function' ? meshFactory : null;
  let lastMapping = [];
  let lastAssignedEntries = [];
  let disposed = false;

  const disposeSlotMeshes = (s) => {
    if (s.holder) group.remove(s.holder);
    s.ownGeos?.forEach((g) => g.dispose?.());
    s.ownMats?.forEach((m) => m.dispose?.());
    s.holder = null;
    s.glassMat = null;
    s.ownGeos = [];
    s.ownMats = [];
  };

  const applyPaneTone = (s) => {
    const primary = s.issues[0]?.issue || null;
    const isLit = Boolean(primary && primary.status === 'done');
    s.isLit = isLit;
    s.glow = isLit ? '#ffe09c' : '#7eb6e6';
    if (s.glassMat) {
      s.glassMat.color?.set?.(isLit ? LIT_COLOR : SUBMERGED_COLOR);
      s.glassMat.emissive?.set?.(isLit ? LIT_EMISSIVE : SUBMERGED_EMISSIVE);
      s.glassMat.emissiveIntensity = isLit ? 0.72 : 0.24;
      s.glassMat.opacity = isLit ? 0.92 : 0.62;
    }
    if (s.holder) {
      s.holder.position.set(s.pos.x, isLit ? s.pos.y : s.pos.y - 4.2, s.pos.z);
    }
  };

  const buildSlotVisual = (s) => {
    disposeSlotMeshes(s);
    if (customFactory) {
      const obj = customFactory(s);
      if (obj) {
        obj.name = s.id;
        obj.traverse((o) => {
          if (o.isMesh) {
            o.userData.isJiraLandmark = true;
            o.userData.slotKind = 'pane';
            o.userData.cathedralPaneIndex = s.index;
          }
        });
        s.holder = obj;
      }
    }
    if (!s.holder) {
      const built = makePlaceholderPaneObject(s);
      s.holder = built.holder;
      s.glassMat = built.glassMat;
      s.ownGeos = built.ownGeos;
      s.ownMats = built.ownMats;
    }
    s.holder.position.copy(s.pos);
    s.holder.rotation.set(0, s.rotY, 0);
    s.holder.visible = s.issues.length > 0;
    s.holder.userData.isJiraLandmark = true;
    s.holder.userData.slotKind = 'pane';
    s.holder.userData.cathedralPaneIndex = s.index;
    s.holder.userData.slotName = s.id;
    s.holder.userData.issues = s.issues;
    s.holder.traverse((o) => {
      if (o.isMesh) {
        o.userData.cathedralPaneIndex = s.index;
        o.userData.slotName = s.id;
        o.userData.issues = s.issues;
      }
    });
    applyPaneTone(s);
    group.add(s.holder);
  };

  const rebuildSlots = (rawSlots) => {
    slotList.forEach(disposeSlotMeshes);
    slotList = normalizePaneSlots(rawSlots);
    slotList.forEach(buildSlotVisual);
    if (lastAssignedEntries.length > 0) {
      assignIssues(lastAssignedEntries);
    }
  };

  /**
   * Bind Drowned Cathedral (Finale) sprint issues (`partitionSprintIssues(sprint)[LOOK.DAWN]`) onto panes.
   * Done issues light up warm gold; unfinished issues stay cool submerged slate.
   * Overflow (> N slots) packs round-robin onto active panes exactly like Lush `budBloom.js`.
   */
  const assignIssues = (entries = [], { maxSlots = MAX_CATHEDRAL_PANES } = {}) => {
    const list = Array.isArray(entries) ? entries.filter((e) => e && e.issue) : [];
    lastAssignedEntries = list;
    for (let i = 0; i < slotList.length; i++) {
      slotList[i].issues = [];
    }

    const cap = Math.min(Math.max(0, maxSlots), slotList.length);
    if (!enabled || list.length === 0 || cap === 0) {
      lastMapping = [];
      for (let i = 0; i < slotList.length; i++) {
        if (slotList[i].holder) {
          slotList[i].holder.visible = false;
          slotList[i].holder.userData.issues = [];
        }
      }
      return { assigned: 0, usedSlots: 0, overflowPacked: 0, litCount: 0, submergedCount: 0, mapping: [] };
    }

    const usedCount = Math.min(cap, list.length);
    let overflowPacked = 0;
    for (let k = 0; k < list.length; k++) {
      const target = slotList[k % usedCount];
      if (k >= usedCount) overflowPacked++;
      target.issues.push(list[k]);
    }

    let litCount = 0;
    let submergedCount = 0;
    for (let i = 0; i < slotList.length; i++) {
      const s = slotList[i];
      if (s.issues.length > 0) {
        applyPaneTone(s);
        if (s.isLit) litCount++;
        else submergedCount++;
      }
      if (!s.holder) continue;
      s.holder.visible = s.issues.length > 0;
      s.holder.userData.issues = s.issues;
      s.holder.traverse((o) => {
        if (o.isMesh) o.userData.issues = s.issues;
      });
    }

    lastMapping = slotList.slice(0, usedCount).map((s) => ({
      index: s.index,
      id: s.id,
      pos: [s.pos.x, s.pos.y, s.pos.z],
      isLit: s.isLit,
      glow: s.glow,
      issueKeys: s.issues.map((e) => e.issue.key),
    }));

    return {
      assigned: list.length,
      usedSlots: usedCount,
      overflowPacked,
      litCount,
      submergedCount,
      mapping: lastMapping.slice(),
    };
  };

  /** Apply atelier's `cathedral_panes.json` (`{ panes: [...] }` or `[...]`) at runtime without code changes. */
  const applySlotJson = (json) => {
    const raw = Array.isArray(json) ? json : (Array.isArray(json?.panes) ? json.panes : (Array.isArray(json?.slots) ? json.slots : []));
    if (raw.length > 0) rebuildSlots(raw);
    return slotList.length;
  };

  /** Swap placeholder pane geometry for atelier's stained-glass GLB or factory function. */
  const swapMesh = (gltfSceneOrFactory) => {
    if (typeof gltfSceneOrFactory === 'function') {
      customFactory = gltfSceneOrFactory;
    } else if (gltfSceneOrFactory && typeof gltfSceneOrFactory.clone === 'function') {
      customFactory = () => gltfSceneOrFactory.clone(true);
    } else {
      customFactory = null;
    }
    slotList.forEach(buildSlotVisual);
  };

  const triggerAt = (index, nowTime = 0) => {
    const s = slotList[index];
    if (!s || s.issues.length === 0) return false;
    s.pulseAt = nowTime;
    return true;
  };

  const _ndc = new THREE.Vector3();
  const _wpos = new THREE.Vector3();

  /** Screen-space nearest pick (same 60px@1080p contract as Lush `budBloom.pickNearestInScreenSpace`). */
  const pickNearestInScreenSpace = (clientX, clientY, viewW, viewH, camera, { radiusPx1080 = 60, maxDist = 700 } = {}) => {
    if (!enabled || !camera || viewW <= 0 || viewH <= 0 || !group.visible) return null;
    camera.updateMatrixWorld();
    const radiusPx = Math.max(24, radiusPx1080 * (viewH / 1080));
    let best = null;
    let bestDistPx = radiusPx;

    for (let i = 0; i < slotList.length; i++) {
      const s = slotList[i];
      if (!s.holder || !s.holder.visible || s.issues.length === 0) continue;
      s.holder.getWorldPosition(_wpos);
      _ndc.copy(_wpos).project(camera);
      if (_ndc.z < -1 || _ndc.z > 1) continue;
      const dist = _wpos.distanceTo(camera.position);
      if (dist <= 2 || dist > maxDist) continue;
      const sx = (_ndc.x * 0.5 + 0.5) * viewW;
      const sy = (-_ndc.y * 0.5 + 0.5) * viewH;
      const dPx = Math.hypot(sx - clientX, sy - clientY);
      if (dPx <= bestDistPx) {
        bestDistPx = dPx;
        best = {
          index: i,
          slot: s,
          name: s.id,
          kind: 'pane',
          isLit: s.isLit,
          x: sx,
          y: sy,
          r: Math.min(54, Math.max(22, (s.height * viewH * 0.45) / Math.max(24, dist))),
          dist: +dist.toFixed(1),
          worldPos: _wpos.clone(),
          glow: s.glow,
          issues: s.issues,
        };
      }
    }
    return best;
  };

  const getVisibleIssueSlots = (camera, viewW, viewH, { maxDist = 700 } = {}) => {
    if (!enabled || !camera || viewW <= 0 || viewH <= 0 || !group.visible) return [];
    camera.updateMatrixWorld();
    const out = [];
    for (let i = 0; i < slotList.length; i++) {
      const s = slotList[i];
      if (!s.holder || !s.holder.visible || s.issues.length === 0) continue;
      s.holder.getWorldPosition(_wpos);
      _ndc.copy(_wpos).project(camera);
      if (_ndc.z < -1 || _ndc.z > 1 || Math.abs(_ndc.x) > 0.92 || Math.abs(_ndc.y) > 0.92) continue;
      const dist = _wpos.distanceTo(camera.position);
      if (dist <= 2 || dist > maxDist) continue;
      out.push({
        index: i,
        name: s.id,
        x: (_ndc.x * 0.5 + 0.5) * viewW,
        y: (-_ndc.y * 0.5 + 0.5) * viewH,
        r: Math.min(48, Math.max(20, (s.height * viewH * 0.42) / Math.max(24, dist))),
        dist: +dist.toFixed(1),
        glow: s.glow,
        isLit: s.isLit,
        issueKeys: s.issues.map((e) => e.issue.key),
        wp: [_wpos.x, _wpos.y, _wpos.z],
      });
    }
    return out;
  };

  const update = ({ t = 0, active = false } = {}) => {
    if (!enabled || disposed) {
      group.visible = false;
      return;
    }
    const hasAny = lastMapping.length > 0;
    group.visible = Boolean(active && hasAny);
    if (!group.visible) return;

    for (let i = 0; i < slotList.length; i++) {
      const s = slotList[i];
      if (!s.holder || s.issues.length === 0) continue;
      const baseY = s.isLit ? s.pos.y : s.pos.y - 4.2;
      const drift = Math.sin(t * 0.85 + i * 0.9) * (s.isLit ? 0.35 : 0.22);
      const pulseAge = t - s.pulseAt;
      const chimeBoost = pulseAge >= 0 && pulseAge < 1.2 ? Math.exp(-pulseAge * 2.4) : 0;

      s.holder.position.set(s.pos.x, baseY + drift + chimeBoost * 0.8, s.pos.z);
      const sc = 1 + chimeBoost * 0.10;
      s.holder.scale.set(sc, sc, 1);
      if (s.glassMat) {
        const baseEm = s.isLit ? (0.68 + 0.14 * Math.sin(t * 1.6 + i)) : 0.24;
        s.glassMat.emissiveIntensity = baseEm + chimeBoost * 0.85;
      }
    }
  };

  const getColliders = () => {
    const out = [];
    if (!enabled || disposed || !group.visible) return out;
    group.updateMatrixWorld(true);
    for (let i = 0; i < slotList.length; i++) {
      const s = slotList[i];
      if (!s.holder?.visible || s.issues.length === 0) continue;
      const box = new THREE.Box3().setFromObject(s.holder);
      if (!box.isEmpty()) {
        // Ensure thin stained-glass pane has non-zero collision thickness (0.25 m)
        const sz = box.getSize(new THREE.Vector3());
        if (sz.x < 0.25) { box.min.x -= (0.25 - sz.x) * 0.5; box.max.x += (0.25 - sz.x) * 0.5; }
        if (sz.z < 0.25) { box.min.z -= (0.25 - sz.z) * 0.5; box.max.z += (0.25 - sz.z) * 0.5; }
        out.push({ id: s.id, kind: 'box', box });
      }
    }
    return out;
  };

  rebuildSlots(slots);

  return {
    object: group,
    enabled: Boolean(enabled),
    get slotCount() { return slotList.length; },
    get usedCount() { return lastMapping.length; },
    getSlot: (idx) => slotList[idx] || null,
    getMapping: () => lastMapping.slice(),
    setSlots: rebuildSlots,
    applySlotJson,
    swapMesh,
    assignIssues,
    triggerAt,
    pickNearestInScreenSpace,
    getVisibleIssueSlots,
    getColliders,
    update,
    dispose() {
      disposed = true;
      slotList.forEach(disposeSlotMeshes);
      slotList = [];
      lastMapping = [];
      lastAssignedEntries = [];
    },
  };
}
