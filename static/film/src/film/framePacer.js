/**
 * Quick Win 5 (#7137638690): Adaptive 30 fps frame pacer for integrated GPUs (Intel HD 520 / tier <= 1).
 *
 * Root cause from CDP trace (#7137437678): on Intel HD 520, submitting frames at 60 Hz when GPU
 * fragment/post work exceeds ~20 ms saturates the D3D11 command queue and causes periodic
 * 100-167 ms DXGI swapchain present stalls.
 *
 * When enabled (tier <= 1 and ?pace=off not set), if measured frame time stays > 20 ms for ~1 s,
 * locks to a steady 30 fps cadence (skipping alternating 60 Hz rAF frames) so the GPU drains
 * cleanly every frame with zero swapchain stalls.
 */
export function createFramePacer({
  enabled = false,
  highFrameMs = 20,
  holdMs = 1000,
  targetFps = 30,
} = {}) {
  const minIntervalMs = (1000 / Math.max(1, targetFps)) - 2.0; // ~31.3 ms for steady 30 Hz on 60 Hz display
  let lastFrameMs = -1;
  let lastRenderMs = -1;
  let overBudgetMs = 0;
  let locked30 = false;

  return {
    get enabled() { return enabled; },
    get locked30() { return locked30; },
    get overBudgetMs() { return overBudgetMs; },

    /** Record wall-clock timestamp of a rendered frame. Returns true on the transition into 30 fps lock. */
    recordFrame(nowMs) {
      if (!enabled) return false;
      if (lastFrameMs < 0) {
        lastFrameMs = nowMs;
        return false;
      }
      const dtMs = Math.max(0, Math.min(250, nowMs - lastFrameMs));
      lastFrameMs = nowMs;
      if (locked30) return false;

      if (dtMs > highFrameMs) {
        overBudgetMs += dtMs;
        if (overBudgetMs >= holdMs) {
          locked30 = true;
          lastRenderMs = nowMs;
          return true;
        }
      } else {
        overBudgetMs = Math.max(0, overBudgetMs - dtMs * 2);
      }
      return false;
    },

    /** For a 60 Hz rAF loop driving manual advance(): returns true when enough time has elapsed to render. */
    shouldRender(nowMs) {
      if (!enabled || !locked30) return true;
      if (lastRenderMs < 0 || (nowMs - lastRenderMs) >= minIntervalMs) {
        lastRenderMs = nowMs;
        return true;
      }
      return false;
    },

    reset() {
      lastFrameMs = -1;
      lastRenderMs = -1;
      overBudgetMs = 0;
      locked30 = false;
    },
  };
}
