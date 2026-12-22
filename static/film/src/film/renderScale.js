// Render-scale URL override (?scale=0.5..1.0) and safe auto-drop watchdog.
// Pure ES module so Node tests can import it without browser globals.

export const RENDER_SCALE_MIN = 0.5;
export const RENDER_SCALE_MAX = 1.0;

export function parseRenderScale(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(RENDER_SCALE_MAX, Math.max(RENDER_SCALE_MIN, n));
}

export function resolveCanvasDpr({ explicitScale = null, autoDpr = null, quality = null } = {}) {
  if (typeof explicitScale === 'number' && Number.isFinite(explicitScale)) {
    return Math.min(RENDER_SCALE_MAX, Math.max(RENDER_SCALE_MIN, explicitScale));
  }
  if (typeof autoDpr === 'number' && Number.isFinite(autoDpr)) {
    return Math.min(RENDER_SCALE_MAX, Math.max(RENDER_SCALE_MIN, autoDpr));
  }
  if (!quality) return 1;
  return quality.tier <= 1 ? quality.dpr : [1, quality.dpr];
}

export function nextAutoDropDpr(currentDpr) {
  if (!(currentDpr > 0)) return null;
  if (currentDpr > 1.05) return 1.0;
  if (currentDpr > 0.75 + 1e-4) return 0.75;
  if (currentDpr > 0.6 + 1e-4) return 0.6;
  return null;
}

export function createRenderScaleWatchdog({
  windowMs = 3000,
  thresholdMs = 45,
  minSamples = 10,
  maxSampleMs = 500,
  locked = false,
} = {}) {
  let winStart = null;
  let lastMs = null;
  const samples = [];
  let isLocked = Boolean(locked);

  function reset() {
    winStart = null;
    lastMs = null;
    samples.length = 0;
  }

  function setLocked(v) {
    isLocked = Boolean(v);
    if (isLocked) reset();
  }

  function record(nowMs, currentDpr) {
    if (isLocked || !Number.isFinite(nowMs)) return null;
    if (lastMs === null) {
      lastMs = nowMs;
      winStart = nowMs;
      return null;
    }
    const dt = nowMs - lastMs;
    lastMs = nowMs;
    if (dt <= 0 || dt > maxSampleMs) {
      winStart = nowMs;
      samples.length = 0;
      return null;
    }
    samples.push(dt);
    if (nowMs - winStart < windowMs) return null;

    const sorted = samples.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    winStart = nowMs;
    samples.length = 0;

    if (sorted.length >= minSamples && median > thresholdMs) {
      return nextAutoDropDpr(currentDpr);
    }
    return null;
  }

  return { record, reset, setLocked };
}
