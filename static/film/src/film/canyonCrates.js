import * as THREE from 'three';
import { LOOK, stylize } from './style';

/**
 * World 3 — Cartoon Canyon Falling Crates (#7320654611, #7363377514).
 * - Data-driven issue overlay bound directly to `partitionSprintIssues(sprint)[LOOK.LOONEY]`
 *   (mid-sprint scope additions).
 * - Uses lightweight stylized wooden-crate placeholder meshes until atelier's Cartoon Canyon
 *   GLB crates & `crate_slots.json` land (`applySlotJson` + `swapMesh` swap cleanly in place).
 * - Handles overflow (> MAX_CANYON_CRATES) the exact same round-robin way as Lush `budBloom.js`
 *   so zero real sprint issues are ever silently dropped.
 * - Zero third-party trademarks (Cartoon Canyon / PLAT-* stencils only).
 */

export const MAX_CANYON_CRATES = 10;

export const CANYON_CRATE_PALETTE = Object.freeze([
  '#f4a24c', // ochre amber
  '#e87a3e', // canyon terracotta
  '#f6c453', // desert gold
  '#d95d39', // warm vermilion
]);

// Data-driven roadside ledge slots along the Cartoon Canyon stretch (facing balcony rider at y ~ 34).
// Replaceable verbatim via `applySlotJson(json)` once atelier delivers `crate_slots.json`.
export const DEFAULT_CANYON_CRATE_SLOTS = Object.freeze([
  { id: 'CRATE_01', pos: [-192, 18, -26], dropHeight: 38, landTime: 0.4, size: 6.4, rotY: 0.24, color: CANYON_CRATE_PALETTE[0] },
  { id: 'CRATE_02', pos: [-172, 22, 28],  dropHeight: 42, landTime: 1.2, size: 6.8, rotY: -0.32, color: CANYON_CRATE_PALETTE[1] },
  { id: 'CRATE_03', pos: [-152, 17, -30], dropHeight: 40, landTime: 2.0, size: 6.2, rotY: 0.41, color: CANYON_CRATE_PALETTE[2] },
  { id: 'CRATE_04', pos: [-132, 23, 25],  dropHeight: 44, landTime: 2.8, size: 7.0, rotY: -0.18, color: CANYON_CRATE_PALETTE[3] },
  { id: 'CRATE_05', pos: [-112, 19, -27], dropHeight: 39, landTime: 3.6, size: 6.5, rotY: 0.29, color: CANYON_CRATE_PALETTE[0] },
  { id: 'CRATE_06', pos: [-92,  21, 31],  dropHeight: 43, landTime: 4.4, size: 6.8, rotY: -0.37, color: CANYON_CRATE_PALETTE[1] },
  { id: 'CRATE_07', pos: [-72,  18, -25], dropHeight: 38, landTime: 5.2, size: 6.4, rotY: 0.16, color: CANYON_CRATE_PALETTE[2] },
  { id: 'CRATE_08', pos: [-52,  24, 27],  dropHeight: 45, landTime: 6.0, size: 7.1, rotY: -0.26, color: CANYON_CRATE_PALETTE[3] },
  { id: 'CRATE_09', pos: [-32,  19, -29], dropHeight: 40, landTime: 6.8, size: 6.6, rotY: 0.34, color: CANYON_CRATE_PALETTE[0] },
  { id: 'CRATE_10', pos: [-12,  22, 26],  dropHeight: 42, landTime: 7.6, size: 6.9, rotY: -0.22, color: CANYON_CRATE_PALETTE[1] },
]);

function makePlaceholderCrateObject(slot) {
  const holder = new THREE.Group();
  holder.name = slot.id;

  const bodyGeo = new THREE.BoxGeometry(1, 1, 1);
  const bodyMat = stylize(new THREE.MeshLambertMaterial({
    color: slot.color || CANYON_CRATE_PALETTE[0],
    emissive: '#3a1a08',
    emissiveIntensity: 0.28,
  }), null, { worldId: LOOK.LOONEY });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.name = `${slot.id}_body`;
  body.userData.isJiraLandmark = true;
  body.userData.slotKind = 'crate';
  holder.add(body);

  // Diagonal timber trim band so the placeholder reads immediately as a shipping crate.
  const trimGeo = new THREE.BoxGeometry(1.06, 0.18, 1.06);
  const trimMat = stylize(new THREE.MeshLambertMaterial({
    color: '#6b3b1e',
    emissive: '#221004',
    emissiveIntensity: 0.22,
  }), null, { worldId: LOOK.LOONEY });
  const trimTop = new THREE.Mesh(trimGeo, trimMat);
  trimTop.position.y = 0.36;
  trimTop.userData.isJiraLandmark = true;
  trimTop.userData.slotKind = 'crate';
  const trimBot = new THREE.Mesh(trimGeo, trimMat);
  trimBot.position.y = -0.36;
  trimBot.userData.isJiraLandmark = true;
  trimBot.userData.slotKind = 'crate';
  holder.add(trimTop, trimBot);

  return { holder, ownGeos: [bodyGeo, trimGeo], ownMats: [bodyMat, trimMat] };
}

function normalizeSlotDefs(rawSlots) {
  const arr = Array.isArray(rawSlots) ? rawSlots : [];
  return arr.map((s, i) => {
    const p = Array.isArray(s.pos) ? s.pos : (Array.isArray(s.world_pos) ? s.world_pos : [-140 + i * 18, 20, i % 2 ? 28 : -28]);
    return {
      index: i,
      id: String(s.id || s.name || `CRATE_${String(i + 1).padStart(2, '0')}`),
      pos: new THREE.Vector3(Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0),
      dropHeight: Number.isFinite(Number(s.dropHeight)) ? Number(s.dropHeight) : 40,
      landTime: Number.isFinite(Number(s.landTime)) ? Number(s.landTime) : (0.4 + i * 0.8),
      size: Number.isFinite(Number(s.size)) ? Number(s.size) : (Number(s.scale) || 6.5),
      rotY: Number.isFinite(Number(s.rotY)) ? Number(s.rotY) : ((i % 2 === 0 ? 1 : -1) * 0.25),
      color: s.color || CANYON_CRATE_PALETTE[i % CANYON_CRATE_PALETTE.length],
      glow: s.glow || '#ff9f43',
      issues: [],
      pulseAt: -999,
      holder: null,
      ownGeos: [],
      ownMats: [],
    };
  });
}

export function createCanyonCrateSystem({
  enabled = true,
  slots = DEFAULT_CANYON_CRATE_SLOTS,
  meshFactory = null,
} = {}) {
  const group = new THREE.Group();
  group.name = 'canyon-issue-crates';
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
    s.ownGeos = [];
    s.ownMats = [];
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
            o.userData.slotKind = 'crate';
            o.userData.canyonCrateIndex = s.index;
          }
        });
        s.holder = obj;
      }
    }
    if (!s.holder) {
      const built = makePlaceholderCrateObject(s);
      s.holder = built.holder;
      s.ownGeos = built.ownGeos;
      s.ownMats = built.ownMats;
    }
    s.holder.position.copy(s.pos);
    s.holder.rotation.set(0, s.rotY, 0);
    s.holder.scale.setScalar(s.size);
    s.holder.visible = s.issues.length > 0;
    s.holder.userData.isJiraLandmark = true;
    s.holder.userData.slotKind = 'crate';
    s.holder.userData.canyonCrateIndex = s.index;
    s.holder.userData.slotName = s.id;
    s.holder.userData.issues = s.issues;
    s.holder.traverse((o) => {
      if (o.isMesh) {
        o.userData.canyonCrateIndex = s.index;
        o.userData.slotName = s.id;
        o.userData.issues = s.issues;
      }
    });
    group.add(s.holder);
  };

  const rebuildSlots = (rawSlots) => {
    slotList.forEach(disposeSlotMeshes);
    slotList = normalizeSlotDefs(rawSlots);
    slotList.forEach(buildSlotVisual);
    if (lastAssignedEntries.length > 0) {
      assignIssues(lastAssignedEntries);
    }
  };

  /**
   * Bind Cartoon Canyon sprint issues (`partitionSprintIssues(sprint)[LOOK.LOONEY]`) onto slots.
   * Overflow (> N slots) packs round-robin onto active slots exactly like Lush `budBloom.js`.
   */
  const assignIssues = (entries = [], { maxSlots = MAX_CANYON_CRATES } = {}) => {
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
      return { assigned: 0, usedSlots: 0, overflowPacked: 0, mapping: [] };
    }

    const usedCount = Math.min(cap, list.length);
    let overflowPacked = 0;
    for (let k = 0; k < list.length; k++) {
      const target = slotList[k % usedCount];
      if (k >= usedCount) overflowPacked++;
      target.issues.push(list[k]);
    }

    for (let i = 0; i < slotList.length; i++) {
      const s = slotList[i];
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
      glow: s.glow,
      issueKeys: s.issues.map((e) => e.issue.key),
    }));

    return {
      assigned: list.length,
      usedSlots: usedCount,
      overflowPacked,
      mapping: lastMapping.slice(),
    };
  };

  /** Apply atelier's `crate_slots.json` (`{ slots: [...] }` or `[...]`) at runtime without code changes. */
  const applySlotJson = (json) => {
    const raw = Array.isArray(json) ? json : (Array.isArray(json?.slots) ? json.slots : (json?.crates ? Object.entries(json.crates).map(([id, v]) => ({ id, ...v })) : []));
    if (raw.length > 0) rebuildSlots(raw);
    return slotList.length;
  };

  /** Swap placeholder crate geometry for atelier's GLB crate scene or factory function. */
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
  const pickNearestInScreenSpace = (clientX, clientY, viewW, viewH, camera, { radiusPx1080 = 60, maxDist = 650 } = {}) => {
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
          kind: 'crate',
          x: sx,
          y: sy,
          r: Math.min(54, Math.max(20, (s.size * viewH * 0.65) / Math.max(24, dist))),
          dist: +dist.toFixed(1),
          worldPos: _wpos.clone(),
          glow: s.glow,
          issues: s.issues,
        };
      }
    }
    return best;
  };

  const getVisibleIssueSlots = (camera, viewW, viewH, { maxDist = 650 } = {}) => {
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
        r: Math.min(48, Math.max(18, (s.size * viewH * 0.6) / Math.max(24, dist))),
        dist: +dist.toFixed(1),
        glow: s.glow,
        issueKeys: s.issues.map((e) => e.issue.key),
        wp: [_wpos.x, _wpos.y, _wpos.z],
      });
    }
    return out;
  };

  const update = ({ t = 0, localT = 10, active = false } = {}) => {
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
      // Staggered cartoon drop-in from above + elastic squash-and-stretch settle
      const fallDur = 0.65;
      const u = Math.min(1, Math.max(0, (localT - (s.landTime - fallDur)) / fallDur));
      const dropY = u < 1 ? s.dropHeight * Math.pow(1 - u, 2.2) : 0;
      const landAge = Math.max(0, localT - s.landTime);
      const landBounce = landAge < 0.55 ? Math.exp(-landAge * 6.5) * Math.sin(landAge * 20.0) : 0;
      const pulseAge = t - s.pulseAt;
      const tapBounce = pulseAge >= 0 && pulseAge < 0.7 ? Math.exp(-pulseAge * 5.0) * Math.sin(pulseAge * 24.0) * 0.22 : 0;

      const sy = s.size * (1 - landBounce * 0.20 + tapBounce);
      const sxz = s.size * (1 + landBounce * 0.14 - tapBounce * 0.5);
      // Floor stop: crate bottom never sinks below its resting ledge s.pos.y
      const minCenterY = s.pos.y + Math.max(0, (sy - s.size) * 0.5);
      s.holder.position.set(s.pos.x, Math.max(minCenterY, s.pos.y + dropY + Math.max(0, tapBounce) * 2.5), s.pos.z);
      s.holder.scale.set(sxz, sy, sxz);
      s.holder.rotation.set(0, s.rotY + Math.sin(t * 1.1 + i) * 0.03, landBounce * 0.08);
    }
    // Pairwise XZ separation so bouncing crates never overlap
    for (let i = 0; i < slotList.length; i++) {
      const a = slotList[i];
      if (!a.holder?.visible || a.issues.length === 0) continue;
      for (let j = i + 1; j < slotList.length; j++) {
        const b = slotList[j];
        if (!b.holder?.visible || b.issues.length === 0) continue;
        const dx = b.holder.position.x - a.holder.position.x;
        const dz = b.holder.position.z - a.holder.position.z;
        const minD = (a.holder.scale.x + b.holder.scale.x) * 0.55;
        const d = Math.hypot(dx, dz);
        if (d < minD) {
          const push = (minD - d) * 0.5;
          const nx = d > 1e-4 ? dx / d : 1;
          const nz = d > 1e-4 ? dz / d : 0;
          a.holder.position.x -= nx * push;
          a.holder.position.z -= nz * push;
          b.holder.position.x += nx * push;
          b.holder.position.z += nz * push;
        }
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
      if (!box.isEmpty()) out.push({ id: s.id, kind: 'box', box });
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
