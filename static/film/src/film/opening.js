// Task 20 & Task 24(2)-(5): 3D Gallery Opening Sequence State Machine.
//   loading (zero-rAF static / walk-in video) -> push_in (settles at ~70% 3D painting object)
//   With walkVideo (walk v3, d2f5b1b): loading plays the full 17 s walkin.mp4, which ends on the ready framing,
//   so it goes straight to ready once BOTH the video has ended and the stage is ready (push_in only if it failed).
//   -> ready (reticle on angled 3D canvas + "Oh... what's this?")
//   -> touch_reach (right hand reaches to clicked point on canvas)
//   -> touch_ripple (fingertips meet canvas, paint ripples & bleeds, 3D eruption begins)
//   -> pull_through (3D eruption bursts out of canvas, camera pulls THROUGH painting into 3D world)
//   -> hands (pitched gently down -0.28 rad on rail, zero sleeve clip, calibration HUD)
//   -> reveal (2.5s tilt-up) -> live (walk clock starts).

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const easeInOutCubic = (v) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);

export const OPENING_PHASE = Object.freeze({
  LOADING: 'loading',
  PUSH_IN: 'push_in',
  READY: 'ready',
  TOUCH_REACH: 'touch_reach',
  TOUCH_RIPPLE: 'touch_ripple',
  PULL_THROUGH: 'pull_through',
  HANDS: 'hands',
  REVEAL: 'reveal',
  LIVE: 'live',
});

const OPENING_TIMING_BASE = Object.freeze({
  pushInDur: 5.6, // s: calm 6-7 step human walk-up down gallery hall settling at ~70% framing
  touchReachDur: 1.35, // s: right hand reaches via 2-bone elbow IK to clicked canvas point ("Wait—it's moving.", 2.12s MP3)
  touchRippleDur: 2.40, // s: SHOCK — hand jolts back off rippling canvas ("Whoa... hold on.", 2.69s MP3 fires at 1.05s -> 0 overlap!)
  eruptVoiceAt: 1.05, // s into touchRippleDur: 1.35 + 1.05 = 2.40s (> 2.12s intro-touch.mp3 -> zero cutoff/queue lag!)
  pullThroughDur: 1.55, // s: SHOCK -> FRIGHT — crisp directional brushstroke streak hands off to balcony (1.35 + 1.55 = 2.90s > 2.69s MP3!)
  handsDur: 7.20, // s: FRIGHT -> GROUNDING — hands brace & turn palms up ("Are those... my hands?", 2.19s) -> settle ("Okay. I'm really here.", 3.63s)
  calDoneAt: 3.00, // s: grounding settles (2.19s hands-look finishes with 0.81s room; 3.63s hands-ready finishes with 0.57s room!)
  revealDur: 3.20, // s: EXCITEMENT — upward horizon pan + eager lean on rail ("Look how big it is.", 1.96s -> "Here we go.", 1.15s)
  handsPitch: -0.28, // rad (~-16 deg downward glance onto hands — counter-pitched on hands so sleeves never meld into rail)
});

export const OPENING_TIMING = OPENING_TIMING_BASE;

// Paint flood (paintFlood.js, owner 2026-12-20): wet paint spreads from the fingertips over the whole screen, then clears
// onto the rider's own hands on the rail; eyes come up while "Okay. I'm really here." is still being said.
export const FLOOD_TIMING = Object.freeze({
  // owner 2026-12-22: touch -> the paint melts off the canvas (3.2 s) -> black -> eyes open (wakePass, open at 3.7 s)
  // with builder's palm-face-up look already up as the lids part -> rail grasp by 6.6 s -> then the voice lines.
  ...OPENING_TIMING, touchReachDur: 1.10, touchRippleDur: 3.20, handsLookAt: 3.90, calDoneAt: 6.60, handsDur: 10.60, revealDur: 4.00, horizonAt: 2.05, handsPitch: -0.50,
  clearAt: 1.00, clearDur: 2.70, eruptVoiceAt: 0.55, // the touch reaction finishes before the room goes black
  // Owner 2026-12-22: lines follow what is seen. "Wait—it's moving." once the melt visibly moves; "Whoa... hold on." after it.
  touchVoiceAt: 0.35, eruptLineAt: 2.55,
  whereAmIAt: 7.00, whereIsThisAt: 8.20, whatIsThatAt: 9.40,
});

// Focal tortoise touch target in normalized painting UV coordinates (centered on painted-3 tortoise heart).
export const RETICLE_ANCHOR = Object.freeze({ u: 0.66, v: 0.72 });

// Final owner-approved opening/ending painting (painted-3 oil/ink-blot dusk, 1920x1080 16:9).
export const OPENING_PAINTING_URL = 'textures/opening-painting.jpg';
export const OPENING_SEEN_KEY = 'sf.openingSeen';

export function shouldBypassOpening(search = '') {
  try {
    const q = new URLSearchParams(search);
    const at = Number(q.get('at'));
    if (Number.isFinite(at) && at > 0) return true;
    if (q.get('freeze')) return true;
    if (q.get('skipOpening') === '1') return true;
  } catch { /* ignore */ }
  return false;
}

export function openingCameraPitch(phase, elapsed = 0, OPENING_TIMING = OPENING_TIMING_BASE) {
  if (phase === OPENING_PHASE.LIVE) return 0;
  if (phase === OPENING_PHASE.REVEAL) {
    const u = easeInOutCubic(clamp01(elapsed / OPENING_TIMING.revealDur));
    const p = OPENING_TIMING.handsPitch * (1 - u);
    return Math.abs(p) < 1e-6 ? 0 : p;
  }
  return OPENING_TIMING.handsPitch;
}

// Smooth two-pulse finger spread/flex envelope during the hands calibration beat.
export function openingHandsFlex(phase, elapsed = 0, OPENING_TIMING = OPENING_TIMING_BASE) {
  if (phase !== OPENING_PHASE.HANDS) return 0;
  const u = clamp01(elapsed / OPENING_TIMING.handsDur);
  const p1 = u >= 0.12 && u <= 0.52 ? Math.sin(((u - 0.12) / 0.40) * Math.PI) : 0;
  const p2 = u >= 0.56 && u <= 0.90 ? Math.sin(((u - 0.56) / 0.34) * Math.PI) * 0.85 : 0;
  return clamp01(Math.max(p1, p2));
}

export function createOpening({
  bypass = false,
  seenBefore = false,
  onPhase = null,
  onVoice = null,
  onEruptAudio = null,
  onComplete = null,
  walkVideo = false,
  waitEnter = false, // hold on the dark gallery until the viewer clicks "enter" (browsers block sound before a click)
  flood = false, // paint flood into the hands scene (the film); off = the original pull through the canvas
} = {}) {
  const OPENING_TIMING = flood ? FLOOD_TIMING : OPENING_TIMING_BASE;
  let phase = bypass ? OPENING_PHASE.LIVE : OPENING_PHASE.LOADING;
  let elapsed = 0;
  let eruptOrigin = { u: RETICLE_ANCHOR.u, v: RETICLE_ANCHOR.v };
  let eruptVoiceFired = false;
  let touchVoiceFired = false;
  let eruptAudioFired = false;
  let calVoiceFired = false;
  let completed = bypass;
  let stageReady = false;
  let lookVoiceFired = false;
  let whereAmIFired = false;
  let whereIsThisFired = false;
  let whatIsThatFired = false;
  let horizonVoiceFired = false;
  let walk = walkVideo ? (waitEnter ? 'waiting' : 'playing') : 'none'; // 'waiting' | 'playing' | 'played' | 'failed' | 'none'

  const snapshot = () => {
    const dur =
      phase === OPENING_PHASE.PUSH_IN ? OPENING_TIMING.pushInDur
        : phase === OPENING_PHASE.TOUCH_REACH ? OPENING_TIMING.touchReachDur
          : phase === OPENING_PHASE.TOUCH_RIPPLE ? OPENING_TIMING.touchRippleDur
            : phase === OPENING_PHASE.PULL_THROUGH ? OPENING_TIMING.pullThroughDur
              : phase === OPENING_PHASE.HANDS ? OPENING_TIMING.handsDur
                : phase === OPENING_PHASE.REVEAL ? OPENING_TIMING.revealDur
                  : 1;
    const progress = phase === OPENING_PHASE.LIVE ? 1 : clamp01(elapsed / dur);
    const pushProgress =
      phase === OPENING_PHASE.LOADING ? 0
        : phase === OPENING_PHASE.PUSH_IN ? progress
          : 1;
    const inGallery =
      phase === OPENING_PHASE.PUSH_IN ||
      phase === OPENING_PHASE.READY ||
      phase === OPENING_PHASE.TOUCH_REACH ||
      phase === OPENING_PHASE.TOUCH_RIPPLE ||
      phase === OPENING_PHASE.PULL_THROUGH;

    const touchReach =
      phase === OPENING_PHASE.TOUCH_REACH ? progress
        : phase === OPENING_PHASE.TOUCH_RIPPLE || phase === OPENING_PHASE.PULL_THROUGH ? 1
          : 0;
    const rippleAge =
      phase === OPENING_PHASE.TOUCH_RIPPLE ? elapsed
        : phase === OPENING_PHASE.PULL_THROUGH ? OPENING_TIMING.touchRippleDur + elapsed
          : 0;
    const rippleAmt =
      phase === OPENING_PHASE.TOUCH_RIPPLE ? Math.min(1, elapsed / 0.25)
        : phase === OPENING_PHASE.PULL_THROUGH ? 1
          : 0;
    const burstAmt =
      phase === OPENING_PHASE.TOUCH_RIPPLE ? Math.pow(progress, 0.85) * 0.58
        : phase === OPENING_PHASE.PULL_THROUGH ? 0.58 + progress * 0.42
          : 0;
    const pullProgress = phase === OPENING_PHASE.PULL_THROUGH ? progress : 0;
    const dissolveAmt =
      phase === OPENING_PHASE.TOUCH_RIPPLE ? Math.max(0, (progress - 0.45) / 0.55) * 0.35
        : phase === OPENING_PHASE.PULL_THROUGH ? 0.35 + progress * 0.65
          : 0;
    // Swirling painterly portal veil as the camera passes through the living canvas into the 3D world.
    const portalFlash =
      flood ? 0 : phase === OPENING_PHASE.PULL_THROUGH ? clamp01((progress - 0.58) / 0.42)
        : phase === OPENING_PHASE.HANDS ? Math.max(0, 1 - elapsed / 0.85)
          : 0;
    // In-world 3D paint materialization wave sweeping outward from the giant tortoise across the Pencil world upon arrival.
    const worldMaterialize =
      flood ? 1 : phase === OPENING_PHASE.HANDS ? clamp01(elapsed / (OPENING_TIMING.handsDur * 0.85))
        : phase === OPENING_PHASE.REVEAL || phase === OPENING_PHASE.LIVE ? 1
          : 0;

    return {
      phase,
      elapsed,
      progress,
      pushProgress,
      inGallery,
      touchReach,
      rippleAge,
      rippleAmt,
      burstAmt,
      pullProgress,
      dissolveAmt,
      portalFlash,
      worldMaterialize,
      flood: !flood ? null
        : phase === OPENING_PHASE.TOUCH_RIPPLE ? { cover: progress, clear: 0 }
          : phase === OPENING_PHASE.HANDS && elapsed < OPENING_TIMING.clearAt + OPENING_TIMING.clearDur ? { cover: 1, clear: clamp01((elapsed - OPENING_TIMING.clearAt) / OPENING_TIMING.clearDur) } : null,
      pitchOffset: openingCameraPitch(phase, elapsed, OPENING_TIMING),
      handsFlex: openingHandsFlex(phase, elapsed, OPENING_TIMING),
      calDone: phase === OPENING_PHASE.HANDS ? elapsed >= OPENING_TIMING.calDoneAt : phase === OPENING_PHASE.REVEAL || phase === OPENING_PHASE.LIVE,
      eruptOrigin,
      seenBefore: Boolean(seenBefore),
      canSkip: phase === OPENING_PHASE.LOADING ? stageReady : phase !== OPENING_PHASE.LIVE,
      showLoading: phase === OPENING_PHASE.LOADING,
      showEnter: phase === OPENING_PHASE.LOADING && walk === 'waiting',
      walkPending: phase === OPENING_PHASE.LOADING && walk === 'playing',
      showReticle: phase === OPENING_PHASE.READY,
      showCalibration: !flood && phase === OPENING_PHASE.HANDS, // the fingertip readouts stay out of the film
      isLive: phase === OPENING_PHASE.LIVE,
    };
  };

  const setPhase = (next) => {
    if (phase === next) return;
    phase = next;
    elapsed = 0;
    try { onPhase?.(snapshot()); } catch { /* ignore */ }
  };

  // Leave loading once the stage is ready and the walk video (if any) has finished or failed.
  const leaveLoading = () => {
    if (phase !== OPENING_PHASE.LOADING || !stageReady || walk === 'playing' || walk === 'waiting') return snapshot();
    if (walk === 'played') {
      setPhase(OPENING_PHASE.READY);
      try { onVoice?.('intro-notice'); } catch { /* ignore */ }
    } else {
      setPhase(OPENING_PHASE.PUSH_IN);
    }
    return snapshot();
  };

  const markReady = () => {
    stageReady = true;
    return leaveLoading();
  };

  const enter = () => {
    if (walk === 'waiting') walk = 'playing';
    return snapshot();
  };

  const walkEnded = (played = true) => {
    if (walk === 'playing' || walk === 'waiting') walk = played ? 'played' : 'failed';
    return leaveLoading();
  };

  const replay = () => {
    completed = false;
    lookVoiceFired = false;
    horizonVoiceFired = false;
    eruptVoiceFired = false;
    calVoiceFired = false;
    seenBefore = true;
    setPhase(OPENING_PHASE.PUSH_IN);
    return snapshot();
  };

  const triggerTouch = (u = RETICLE_ANCHOR.u, v = RETICLE_ANCHOR.v) => {
    if (phase !== OPENING_PHASE.READY) return snapshot();
    eruptOrigin = { u: clamp01(u), v: clamp01(v) };
    eruptVoiceFired = false;
    eruptAudioFired = false;
    calVoiceFired = false;
    setPhase(OPENING_PHASE.TOUCH_REACH);
    touchVoiceFired = false;
    if (!flood) { touchVoiceFired = true; try { onVoice?.('intro-touch'); } catch { /* ignore */ } }
    return snapshot();
  };

  const finishToLive = (speakWalk = true) => {
    if (phase === OPENING_PHASE.LIVE) return snapshot();
    setPhase(OPENING_PHASE.LIVE);
    if (!completed) {
      completed = true;
      if (speakWalk) {
        try { onVoice?.('reveal-walk'); } catch { /* ignore */ }
      }
      try { onComplete?.(); } catch { /* ignore */ }
    }
    return snapshot();
  };

  const skip = () => {
    if (phase === OPENING_PHASE.LIVE || (phase === OPENING_PHASE.LOADING && !stageReady)) return snapshot();
    return finishToLive(false);
  };

  const tick = (dt = 0) => {
    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    if (phase === OPENING_PHASE.LIVE || phase === OPENING_PHASE.LOADING || phase === OPENING_PHASE.READY) {
      return snapshot();
    }
    elapsed += step;

    if (phase === OPENING_PHASE.PUSH_IN) {
      if (elapsed >= OPENING_TIMING.pushInDur) {
        setPhase(OPENING_PHASE.READY);
        try { onVoice?.('intro-notice'); } catch { /* ignore */ }
      }
    } else if (phase === OPENING_PHASE.TOUCH_REACH) {
      if (elapsed >= OPENING_TIMING.touchReachDur) {
        setPhase(OPENING_PHASE.TOUCH_RIPPLE);
      }
    } else if (phase === OPENING_PHASE.TOUCH_RIPPLE) {
      if (flood) { // the melt starts with this phase: the voice reacts to it, the erupt sound stays on its beat
        if (!touchVoiceFired && elapsed >= FLOOD_TIMING.touchVoiceAt) { touchVoiceFired = true; try { onVoice?.('intro-touch'); } catch { /* ignore */ } }
        if (!eruptAudioFired && elapsed >= FLOOD_TIMING.eruptVoiceAt) { eruptAudioFired = true; try { onEruptAudio?.(); } catch { /* ignore */ } }
        if (!eruptVoiceFired && elapsed >= FLOOD_TIMING.eruptLineAt) { eruptVoiceFired = true; try { onVoice?.('intro-erupt'); } catch { /* ignore */ } }
      } else if (!eruptVoiceFired && elapsed >= (OPENING_TIMING.eruptVoiceAt ?? 1.6)) {
        eruptVoiceFired = true;
        try { onEruptAudio?.(); } catch { /* ignore */ }
        try { onVoice?.('intro-erupt'); } catch { /* ignore */ }
      }
      if (elapsed >= OPENING_TIMING.touchRippleDur) {
        if (!eruptVoiceFired) {
          eruptVoiceFired = true;
          try { onEruptAudio?.(); } catch { /* ignore */ }
          try { onVoice?.('intro-erupt'); } catch { /* ignore */ }
        }
        setPhase(flood ? OPENING_PHASE.HANDS : OPENING_PHASE.PULL_THROUGH);
      }
    } else if (phase === OPENING_PHASE.PULL_THROUGH) {
      if (elapsed >= OPENING_TIMING.pullThroughDur) {
        setPhase(OPENING_PHASE.HANDS);
        try { onVoice?.('hands-look'); } catch { /* ignore */ }
      }
    } else if (phase === OPENING_PHASE.HANDS) {
      if (flood) {
        if (!whereAmIFired && elapsed >= OPENING_TIMING.whereAmIAt) {
          whereAmIFired = true;
          try { onVoice?.('hands-where-am-i'); } catch { /* ignore */ }
        }
        if (!whereIsThisFired && elapsed >= OPENING_TIMING.whereIsThisAt) {
          whereIsThisFired = true;
          try { onVoice?.('hands-where-is-this'); } catch { /* ignore */ }
        }
        if (!whatIsThatFired && elapsed >= OPENING_TIMING.whatIsThatAt) {
          whatIsThatFired = true;
          try { onVoice?.('hands-what-is-that'); } catch { /* ignore */ }
        }
      } else {
        if (!calVoiceFired && elapsed >= OPENING_TIMING.calDoneAt) {
          calVoiceFired = true;
          try { onVoice?.('hands-ready'); } catch { /* ignore */ }
        }
      }
      if (elapsed >= OPENING_TIMING.handsDur) {
        setPhase(OPENING_PHASE.REVEAL);
      }
    } else if (phase === OPENING_PHASE.REVEAL) {
      if (!horizonVoiceFired && elapsed >= (OPENING_TIMING.horizonAt || 0)) {
        horizonVoiceFired = true;
        try { onVoice?.('reveal-horizon'); } catch { /* ignore */ }
      }
      if (elapsed >= OPENING_TIMING.revealDur) {
        finishToLive(true);
      }
    }
    return snapshot();
  };

  return {
    getState: snapshot,
    markReady,
    walkEnded,
    enter,
    replay,
    triggerTouch,
    skip,
    tick,
  };
}
