import { RETICLE_ANCHOR } from './opening';

// Task 20b: Gallery bookend ending state machine.
// After the cathedral pull-out finishes:
//   retro (optional, `retro: true`): the end-of-film action panel ("the retro that acts", #7761764562) holds on the
//     last frame with VO "retro-actions" until the viewer continues (continueFromRetro)
//   -> blackout (1.5s hard cut to black + silence)
//   -> gallery (3.0s hold in dim gallery, right palm pressed flat at opening touch point, shimmer settling, VO "outro-what")
//   -> lift (1.8s right hand slowly lifts off canvas as replay/explore UI fades in)
//   -> done (holds quietly in gallery with replay / explore controls).

const clamp01 = (v) => Math.min(1, Math.max(0, v));

export const ENDING_PHASE = Object.freeze({
  INACTIVE: 'inactive',
  RETRO: 'retro',
  BLACKOUT: 'blackout',
  GALLERY: 'gallery',
  LIFT: 'lift',
  DONE: 'done',
});

export const ENDING_TIMING = Object.freeze({
  blackoutDur: 1.5, // s: hard cut to black + ambience silence
  voiceAt: 0.16, // s into gallery: "What... what was that?!" + immediate startled hand recoil off canvas
  galleryDur: 1.4, // s: startled recoil hold staring at hand & shimmering painting in shock
  liftDur: 2.2, // s: hands tremble & settle back as replay/explore UI fades in
});

export function createEnding({
  onPhase = null,
  onVoice = null,
  onSilence = null,
  retro = false,
} = {}) {
  let phase = ENDING_PHASE.INACTIVE;
  let elapsed = 0;
  let touchOrigin = { u: RETICLE_ANCHOR.u, v: RETICLE_ANCHOR.v };
  let voiceFired = false;

  const snapshot = () => {
    const active = phase !== ENDING_PHASE.INACTIVE;
    const inGallery = phase === ENDING_PHASE.GALLERY || phase === ENDING_PHASE.LIFT || phase === ENDING_PHASE.DONE;
    // Expressive shock recoil: at voiceAt (0.16s into GALLERY, "What... what was that?!"), the viewer immediately
    // snatches their right hand back off the canvas in shock (0 -> 0.72 in 0.30s with startled tremor), then finishes lifting in LIFT.
    const shockElapsed = phase === ENDING_PHASE.GALLERY ? Math.max(0, elapsed - ENDING_TIMING.voiceAt) : 0;
    const shockRecoil = phase === ENDING_PHASE.GALLERY
      ? clamp01(shockElapsed / 0.30) * 0.72
      : phase === ENDING_PHASE.LIFT || phase === ENDING_PHASE.DONE ? 1 : 0;
    const lift =
      phase === ENDING_PHASE.GALLERY ? shockRecoil
        : phase === ENDING_PHASE.LIFT ? 0.72 + clamp01(elapsed / ENDING_TIMING.liftDur) * 0.28
          : phase === ENDING_PHASE.DONE ? 1
            : 0;
    const shockTremor =
      phase === ENDING_PHASE.GALLERY && elapsed >= ENDING_TIMING.voiceAt
        ? Math.sin(shockElapsed * 34.0) * Math.exp(-shockElapsed * 1.4)
        : phase === ENDING_PHASE.LIFT
          ? Math.sin((ENDING_TIMING.galleryDur + elapsed) * 26.0) * Math.exp(-(0.8 + elapsed * 1.6))
          : 0;
    const shimmerAmt =
      phase === ENDING_PHASE.GALLERY ? Math.max(0.32, 1 - (elapsed / ENDING_TIMING.galleryDur) * 0.55)
        : phase === ENDING_PHASE.LIFT ? 0.45 * (1 - clamp01(elapsed / ENDING_TIMING.liftDur))
          : 0;
    const uiOpacity =
      phase === ENDING_PHASE.LIFT ? clamp01((elapsed / ENDING_TIMING.liftDur - 0.12) / 0.88)
        : phase === ENDING_PHASE.DONE ? 1
          : 0;

    return {
      phase,
      elapsed,
      active,
      isRetro: phase === ENDING_PHASE.RETRO,
      isBlackout: phase === ENDING_PHASE.BLACKOUT,
      inGallery,
      touchOrigin,
      handLift: lift,
      shockTremor,
      shimmerAmt,
      uiOpacity,
      showControls: phase === ENDING_PHASE.LIFT || phase === ENDING_PHASE.DONE,
    };
  };

  const setPhase = (next) => {
    if (phase === next) return;
    phase = next;
    elapsed = 0;
    try { onPhase?.(snapshot()); } catch { /* ignore */ }
  };

  const start = (origin = RETICLE_ANCHOR) => {
    if (phase !== ENDING_PHASE.INACTIVE) return snapshot();
    touchOrigin = {
      u: clamp01(origin?.u ?? RETICLE_ANCHOR.u),
      v: clamp01(origin?.v ?? RETICLE_ANCHOR.v),
    };
    voiceFired = false;
    if (retro) {
      setPhase(ENDING_PHASE.RETRO);
      try { onVoice?.('retro-actions'); } catch { /* ignore */ }
      return snapshot();
    }
    try { onSilence?.(true); } catch { /* ignore */ }
    setPhase(ENDING_PHASE.BLACKOUT);
    return snapshot();
  };

  // The viewer is done with the action panel: on to the gallery bookend.
  const continueFromRetro = () => {
    if (phase !== ENDING_PHASE.RETRO) return snapshot();
    try { onSilence?.(true); } catch { /* ignore */ }
    setPhase(ENDING_PHASE.BLACKOUT);
    return snapshot();
  };

  const reset = () => {
    if (phase === ENDING_PHASE.INACTIVE) return snapshot();
    voiceFired = false;
    try { onSilence?.(false); } catch { /* ignore */ }
    setPhase(ENDING_PHASE.INACTIVE);
    return snapshot();
  };

  const tick = (dt = 0) => {
    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    if (phase === ENDING_PHASE.INACTIVE || phase === ENDING_PHASE.DONE || phase === ENDING_PHASE.RETRO) return snapshot();
    elapsed += step;

    if (phase === ENDING_PHASE.BLACKOUT) {
      if (elapsed >= ENDING_TIMING.blackoutDur) {
        setPhase(ENDING_PHASE.GALLERY);
      }
    } else if (phase === ENDING_PHASE.GALLERY) {
      if (!voiceFired && elapsed >= ENDING_TIMING.voiceAt) {
        voiceFired = true;
        try { onVoice?.('outro-what'); } catch { /* ignore */ }
      }
      if (elapsed >= ENDING_TIMING.galleryDur) {
        setPhase(ENDING_PHASE.LIFT);
      }
    } else if (phase === ENDING_PHASE.LIFT) {
      if (elapsed >= ENDING_TIMING.liftDur) {
        setPhase(ENDING_PHASE.DONE);
      }
    }
    return snapshot();
  };

  return {
    getState: snapshot,
    start,
    continueFromRetro,
    reset,
    tick,
  };
}
