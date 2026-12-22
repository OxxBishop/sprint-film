import * as THREE from 'three';

/**
 * Per-frame Blender Camera Track loader & sampler (#7195795713).
 * Locks a Three.js PerspectiveCamera frame-accurately to a pre-rendered video plate
 * so 3D overlays (buds/bloom, hands, issue cards, creatures) stick to the plate with zero slip.
 *
 * Expected JSON schema (exported by atelier from Blender in glTF Y-up space):
 * {
 *   version: 1,
 *   world: "lush",
 *   fps: 24,
 *   duration: 25.0,
 *   near: 0.5,
 *   far: 2000,
 *   frames: [
 *     { frame: 0, t: 0.0, pos: [x, y, z], quat: [qx, qy, qz, qw], fov: 42.0 },
 *     ...
 *   ]
 * }
 */

export function parseCameraTrack(raw) {
  if (!raw || !Array.isArray(raw.frames) || raw.frames.length === 0) {
    throw new Error('Camera track JSON must contain a non-empty "frames" array');
  }
  const fps = Number(raw.fps) > 0 ? Number(raw.fps) : 24;
  const frames = raw.frames
    .map((f, idx) => {
      const frameNum = Number.isFinite(Number(f.frame)) ? Number(f.frame) : idx;
      const t = Number.isFinite(Number(f.t)) ? Number(f.t) : frameNum / fps;
      const pos = new THREE.Vector3(
        Number(f.pos?.[0]) || 0,
        Number(f.pos?.[1]) || 0,
        Number(f.pos?.[2]) || 0,
      );
      const quat = new THREE.Quaternion(
        Number(f.quat?.[0]) || 0,
        Number(f.quat?.[1]) || 0,
        Number(f.quat?.[2]) || 0,
        Number.isFinite(Number(f.quat?.[3])) ? Number(f.quat[3]) : 1,
      ).normalize();
      const fov = Number(f.fov) > 1 ? Number(f.fov) : 42;
      return { frame: frameNum, t, pos, quat, fov };
    })
    .sort((a, b) => a.t - b.t);

  const duration = Number(raw.duration) > 0
    ? Number(raw.duration)
    : Math.max(frames[frames.length - 1].t, (frames.length - 1) / fps);

  // Optional pause holds (#7196987927, #7212025050):
  // - Loop hold: { at_frame, loop_start, loop_end (> loop_start), duration?, label? }
  // - Freeze hold: { at_frame, duration?, label? } (loop_start == loop_end == at_frame: pauses plate while live 3D layers run)
  const holds = Array.isArray(raw.holds)
    ? raw.holds
        .map((h, idx) => {
          const atFrame = Number(h?.at_frame ?? h?.atFrame);
          const loopStart = Number(h?.loop_start ?? h?.loopStart ?? atFrame);
          const loopEnd = Number(h?.loop_end ?? h?.loopEnd ?? loopStart);
          if (!Number.isFinite(atFrame) || !Number.isFinite(loopStart) || !Number.isFinite(loopEnd) || loopEnd < loopStart) {
            return null;
          }
          const isFreeze = loopEnd === loopStart;
          return {
            id: h.id || `hold-${idx}`,
            atFrame,
            loopStart,
            loopEnd,
            isFreeze,
            atTime: atFrame / fps,
            loopStartTime: loopStart / fps,
            loopEndTime: loopEnd / fps,
            duration: Number(h.duration) > 0 ? Number(h.duration) : 6.0,
            label: h.label || 'Pause to explore',
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.atFrame - b.atFrame)
    : [];

  const plateFov = Number(raw.plate_fov ?? raw.plateFov) > 1 ? Number(raw.plate_fov ?? raw.plateFov) : null;

  const cues = raw.cues && typeof raw.cues === 'object' ? { ...raw.cues } : {};

  return {
    version: raw.version ?? 1,
    world: raw.world || 'unknown',
    fps,
    duration,
    near: Number(raw.near) > 0 ? Number(raw.near) : 0.5,
    far: Number(raw.far) > 10 ? Number(raw.far) : 2000,
    plateFov,
    frames,
    holds,
    cues,
  };
}

/**
 * Sample a parsed camera track at `timeSec` (e.g. `video.currentTime` or RVFC `mediaTime`).
 * Uses binary search + linear `pos`/`fov` interpolation + spherical `quat` slerp.
 */
export function sampleCameraTrack(track, timeSec, out = null) {
  const res = out || {
    pos: new THREE.Vector3(),
    quat: new THREE.Quaternion(),
    fov: 42,
    frame: 0,
  };
  const frames = track?.frames;
  if (!frames || frames.length === 0) return res;

  if (timeSec <= frames[0].t || frames.length === 1) {
    res.pos.copy(frames[0].pos);
    res.quat.copy(frames[0].quat);
    res.fov = frames[0].fov;
    res.frame = frames[0].frame;
    return res;
  }
  const last = frames[frames.length - 1];
  if (timeSec >= last.t) {
    res.pos.copy(last.pos);
    res.quat.copy(last.quat);
    res.fov = last.fov;
    res.frame = last.frame;
    return res;
  }

  // Binary search for bracketing pair [lo, lo + 1]
  let lo = 0;
  let hi = frames.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= timeSec) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[lo + 1];
  const span = Math.max(1e-6, b.t - a.t);
  const alpha = Math.min(1, Math.max(0, (timeSec - a.t) / span));

  res.pos.lerpVectors(a.pos, b.pos, alpha);
  res.quat.slerpQuaternions(a.quat, b.quat, alpha);
  res.fov = a.fov + (b.fov - a.fov) * alpha;
  res.frame = a.frame + (b.frame - a.frame) * alpha;
  return res;
}

/** Lock a Three.js PerspectiveCamera directly to a sampled camera track pose. */
export function applyCameraTrackPose(camera, pose, { near = null, far = null } = {}) {
  if (!camera || !pose) return;
  camera.position.copy(pose.pos);
  camera.quaternion.copy(pose.quat);
  let projDirty = false;
  if (Math.abs(camera.fov - pose.fov) > 1e-4) {
    camera.fov = pose.fov;
    projDirty = true;
  }
  if (near != null && Math.abs(camera.near - near) > 1e-4) {
    camera.near = near;
    projDirty = true;
  }
  if (far != null && Math.abs(camera.far - far) > 1e-4) {
    camera.far = far;
    projDirty = true;
  }
  if (projDirty) camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

/** Load and parse a camera track JSON file via fetch. */
export async function loadCameraTrack(url, fetchImpl = fetch) {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Failed to load camera track ${url} (${res.status})`);
  const json = await res.json();
  return parseCameraTrack(json);
}

/** Build a synthetic Lush corridor camera track for offline tests & prototyping. */
export function buildSyntheticCameraTrack({
  world = 'lush',
  fps = 24,
  duration = 4.0,
  startX = -728,
  endX = -618,
  y = 28,
  fovStart = 42,
  fovEnd = 44,
  holds = [],
} = {}) {
  const count = Math.max(2, Math.round(fps * duration) + 1);
  const frames = [];
  const lookMat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const target = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion();

  for (let i = 0; i < count; i++) {
    const u = i / (count - 1);
    const x = startX + (endX - startX) * u;
    const z = Math.sin(u * Math.PI) * 6.0;
    pos.set(x, y, z);
    target.set(x + 120, y + 6, z * 0.5);
    lookMat.lookAt(pos, target, up);
    q.setFromRotationMatrix(lookMat);
    frames.push({
      frame: i,
      t: i / fps,
      pos: [pos.x, pos.y, pos.z],
      quat: [q.x, q.y, q.z, q.w],
      fov: fovStart + (fovEnd - fovStart) * u,
    });
  }
  return parseCameraTrack({ version: 1, world, fps, duration, near: 0.5, far: 2000, frames, holds });
}
