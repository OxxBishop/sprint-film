import * as THREE from 'three';
import { LOOK } from './style';

// Touch (owner's direction): from the balcony you reach out, and anything you touch becomes a Jira issue,
// one from the stretch of the sprint you are riding through. Each world has its own pool of issues.

const DAY = 864e5;

/**
 * Disjoint 4-world partition of a real Jira sprint (#7322216765):
 * Every issue in `sprint.issues` is assigned to EXACTLY ONE world (zero duplicates, 100% union coverage):
 * - Storm (LOOK.STORM): flagged/blocked issues (`blocked.length > 0`)
 * - Cartoon Canyon (LOOK.LOONEY): mid-sprint additions (`created > sprint.start + 1 day`)
 * - Lush (LOOK.LUSH): early shipped flow issues (`status === 'done'` before final 25% window)
 * - Finale / Drowned Cathedral (LOOK.DAWN): late-shipped issues (lit panes) + remaining unfinished issues (submerged panes)
 */
export function partitionSprintIssues(sprint) {
  const start = Date.parse(sprint?.start);
  const end = Date.parse(sprint?.end);
  const validSpan = Number.isFinite(start) && Number.isFinite(end) && end > start;
  const span = validSpan ? end - start : 14 * DAY;
  const dayOf = (iso) => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || !Number.isFinite(start)) return 0;
    return Math.max(0, Math.round(((ms - start) / DAY) * 10) / 10);
  };
  const all = Array.isArray(sprint?.issues) ? sprint.issues : [];
  const byWorld = {
    [LOOK.LUSH]: [],
    [LOOK.STORM]: [],
    [LOOK.LOONEY]: [],
    [LOOK.DAWN]: [],
  };

  for (const issue of all) {
    if (!issue) continue;
    if (Array.isArray(issue.blocked) && issue.blocked.length > 0) {
      byWorld[LOOK.STORM].push({
        issue,
        why: `blocked ${issue.blocked.length === 1 ? 'once' : `${issue.blocked.length} times`}`,
      });
    } else if (issue.created && Number.isFinite(start) && Date.parse(issue.created) > start + DAY) {
      byWorld[LOOK.LOONEY].push({
        issue,
        why: `added on day ${dayOf(issue.created)}`,
      });
    } else if (
      issue.status === 'done'
      && issue.resolved
      && Number.isFinite(Date.parse(issue.resolved))
      && (!Number.isFinite(start) || (Date.parse(issue.resolved) - start) / span < 0.75)
    ) {
      byWorld[LOOK.LUSH].push({
        issue,
        why: `shipped on day ${dayOf(issue.resolved)}`,
      });
    } else {
      byWorld[LOOK.DAWN].push({
        issue,
        why: issue.status === 'done'
          ? (issue.resolved ? `shipped late, on day ${dayOf(issue.resolved)}` : 'shipped')
          : 'still not done',
      });
    }
  }

  return byWorld;
}

export function issuePools(sprint) {
  const start = Date.parse(sprint.start), end = Date.parse(sprint.end), span = Math.max(1, end - start);
  const dayOf = (iso) => Math.max(0, Math.round(((Date.parse(iso) - start) / DAY) * 10) / 10);
  const all = sprint.issues;
  const done = all.filter((i) => i.status === 'done' && i.resolved).sort((a, b) => Date.parse(a.resolved) - Date.parse(b.resolved));
  const late = done.filter((i) => (Date.parse(i.resolved) - start) / span >= 0.75);
  const pools = {
    [LOOK.PENCIL]: all.filter((i) => !i.created || Date.parse(i.created) <= start + DAY).map((i) => [i, 'planned at the start']),
    [LOOK.LUSH]: done.filter((i) => !late.includes(i)).map((i) => [i, `shipped on day ${dayOf(i.resolved)}`]),
    [LOOK.STORM]: (all.some((i) => i.blocked?.length) ? all.filter((i) => i.blocked?.length) : all.filter((i) => i.status !== 'done'))
      .map((i) => [i, i.blocked?.length ? `blocked ${i.blocked.length === 1 ? 'once' : `${i.blocked.length} times`}` : 'still not done']),
    [LOOK.LOONEY]: all.filter((i) => i.created && Date.parse(i.created) > start + DAY).map((i) => [i, `added on day ${dayOf(i.created)}`]),
    [LOOK.NIGHT]: late.map((i) => [i, `shipped late, on day ${dayOf(i.resolved)}`]),
    [LOOK.DAWN]: done.map((i) => [i, 'shipped']),
  };
  const fallback = all.map((i) => [i, i.status === 'done' ? 'shipped' : 'in the sprint']);
  const next = {};
  const poolOf = (look) => (pools[look]?.length ? pools[look] : fallback);
  // The next issue for a world: walks its pool without repeats, then starts over.
  const pick = (look) => {
    const pool = poolOf(look);
    if (!pool.length) return null;
    const k = (next[look] = ((next[look] ?? -1) + 1) % pool.length);
    const [issue, why] = pool[k];
    return { issue, why };
  };
  // Other issues in the same world pool, for micro-annotation dotted link arcs.
  pick.related = (look, excludeKey, max = 3) => {
    const pool = poolOf(look);
    const out = [];
    for (let i = 0; i < pool.length && out.length < max; i++) {
      const [issue, why] = pool[i];
      if (issue.key !== excludeKey) out.push({ issue, why });
    }
    return out;
  };
  // True when a world has zero native issues in its own phase pool (used for honest empty-world captions).
  pick.isEmpty = (look) => (pools[look]?.length ?? 0) === 0;
  // Deterministic ordered list of native issues for a world (used for reachable pod-to-issue mapping, #7230132421).
  pick.entries = (look) => (pools[look] || []).map(([issue, why]) => ({ issue, why }));
  // Pod-mapping entries for a world on any real Jira sprint (owner decision #7952793735):
  // For Lush, fills pods from ALL sprint issues: Done (by resolution date) first, then In Progress,
  // then To Do / other open (by created date). Card labels stay truthful per status (never "shipped"
  // for open work). Empty sprint (0 issues) returns [] honestly.
  pick.entriesForPods = (look) => {
    if (look === LOOK.LUSH) {
      if (!all.length) return [];
      const createdMs = (i) => {
        const ms = Date.parse(i?.created);
        return Number.isFinite(ms) ? ms : Infinity;
      };
      const doneDated = all
        .filter((i) => i && i.status === 'done' && i.resolved && Number.isFinite(Date.parse(i.resolved)))
        .sort((a, b) => Date.parse(a.resolved) - Date.parse(b.resolved));
      const doneUndated = all
        .filter((i) => i && i.status === 'done' && (!i.resolved || !Number.isFinite(Date.parse(i.resolved))))
        .sort((a, b) => createdMs(a) - createdMs(b) || String(a.key || '').localeCompare(String(b.key || '')));
      const inProgress = all
        .filter((i) => i && i.status === 'indeterminate')
        .sort((a, b) => createdMs(a) - createdMs(b) || String(a.key || '').localeCompare(String(b.key || '')));
      const todo = all
        .filter((i) => i && i.status !== 'done' && i.status !== 'indeterminate')
        .sort((a, b) => createdMs(a) - createdMs(b) || String(a.key || '').localeCompare(String(b.key || '')));
      const out = [];
      const seen = new Set();
      const pushUnique = (issue, why) => {
        const k = String(issue?.key || '');
        if (k && seen.has(k)) return;
        if (k) seen.add(k);
        out.push({ issue, why });
      };
      for (const i of doneDated) pushUnique(i, `shipped on day ${dayOf(i.resolved)}`);
      for (const i of doneUndated) pushUnique(i, 'shipped');
      for (const i of inProgress) pushUnique(i, `${i.statusName || 'In Progress'} · open`);
      for (const i of todo) pushUnique(i, `${i.statusName || 'To Do'} · open`);
      return out;
    }
    const native = pools[look] || [];
    if (native.length > 0) return native.map(([issue, why]) => ({ issue, why }));
    return fallback.map(([issue, why]) => ({ issue, why }));
  };
  return pick;
}

// The touched spot bursts into the world's colour: a quick puff of motes.
const BURST_COL = { [LOOK.PENCIL]: '#5a4a3a', [LOOK.LUSH]: '#9be05a', [LOOK.STORM]: '#9fe8ff', [LOOK.LOONEY]: '#ffd23a', [LOOK.NIGHT]: '#ffd860', [LOOK.DAWN]: '#ffb27a' };
export function buildBurst(count = 90) {
  const geo = new THREE.BufferGeometry();
  const dir = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(0.4 + Math.random());
    dir.set([v.x, v.y, v.z], i * 3);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uAge: { value: 9 }, uAt: { value: new THREE.Vector3() }, uCol: { value: new THREE.Color() }, uRes: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float uAge, uRes; uniform vec3 uAt; attribute vec3 aDir; varying float vA;
      void main(){
        if (uAge > 1.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vA = 0.0; return; }
        float a = clamp(uAge / 1.1, 0.0, 1.0);
        vec3 p = uAt + aDir * (1.0 - pow(1.0 - a, 3.0)) * 6.0;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(1.6 * projectionMatrix[1][1] * uRes * 0.5 / max(1.0, -mv.z), 1.0, 40.0) * (1.0 - a * 0.6);
        vA = (1.0 - a) * step(uAge, 1.1);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uCol; varying float vA;
      void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(uCol * (1.0 - d * 1.6) * 1.6, vA); }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.raycast = () => {};
  pts.fire = (at, look) => { mat.uniforms.uAt.value.copy(at); mat.uniforms.uCol.value.set(BURST_COL[look] || '#ffffff'); mat.uniforms.uAge.value = 0; };
  pts.tick = (dt, resY) => { mat.uniforms.uAge.value += dt; mat.uniforms.uRes.value = resY; };
  return pts;
}

// What a touch can land on: solid things within reach, never the sky, particles or lines.
// 480u covers both left-lane props (25-180u) and horizon-side ground clicks (~360u from y=34 seat).
export const REACH = 480;
export const CLICK_MAX_DIST_PX = 6;
export const CLICK_MAX_HOLD_MS = 450;
export const BRUSH_CHIME_MIN_MS = 90;

export function classifyPointerGesture({ dx = 0, dy = 0, durationMs = 0 } = {}) {
  const dist = Math.hypot(dx, dy);
  const isBrush = dist > CLICK_MAX_DIST_PX || durationMs > CLICK_MAX_HOLD_MS;
  return { isClick: !isBrush, isBrush, dist, durationMs };
}

export function isJiraLandmarkHit(hit, worldGround = null) {
  let obj = hit?.object || null;
  if (!obj || obj === worldGround) return false;
  while (obj) {
    if (obj.userData?.isFoliage) return false;
    if (obj.userData?.isJiraLandmark) return true;
    obj = obj.parent;
  }
  return false;
}

export function touchHit(raycaster, targets) {
  raycaster.far = REACH;
  const list = Array.isArray(targets) ? targets.filter(Boolean) : [targets].filter(Boolean);
  const hits = raycaster.intersectObjects(list, true);
  return hits.find((h) => h.object.isMesh && h.object.visible && !h.object.userData.noTouch) || null;
}
