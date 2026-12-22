import { LOOK } from './style';

// Task 21(B): Event-triggered inner-voice player with no-repeat random pools,
// ~6 dB ambience ducking while speaking, annotation-style subtitles (always shown
// so muted viewing works), and clean subtitle-only fallback when MP3s are absent.
// Script source: docs/VOICE-SCRIPT.md (47 approved lines; finale-candles removed).

export const VOICE_LINES = Object.freeze({
  // 1. Intro (3)
  'intro-notice': { id: 'intro-notice', text: "Oh... what's this?", durationMs: 2200 },
  'intro-touch': { id: 'intro-touch', text: "Wait—it's moving.", durationMs: 1700 },
  'intro-erupt': { id: 'intro-erupt', text: 'Whoa... hold on.', durationMs: 1900 },

  // 2. Hands calibration (2) + New opening wake-up beats (#7930718665)
  'hands-look': { id: 'hands-look', text: 'Are those... my hands?', durationMs: 2200 },
  'hands-ready': { id: 'hands-ready', text: "Okay. I'm really here.", durationMs: 2200 },
  'hands-where-am-i': { id: 'hands-where-am-i', text: 'Where am I?', durationMs: 1400 },
  'hands-where-is-this': { id: 'hands-where-is-this', text: 'Where is this?', durationMs: 1400 },
  'hands-what-is-that': { id: 'hands-what-is-that', text: 'What is that?', durationMs: 1400 },

  // 3. Reveal (2)
  'reveal-horizon': { id: 'reveal-horizon', text: 'Look how big it is.', durationMs: 2100 },
  'reveal-walk': { id: 'reveal-walk', text: 'Here we go.', durationMs: 1600 },

  // 4. World entry (6) + Storm giant reveal (#7231154931) + Lush->Storm fog wall (#7728147172)
  'world-plan': { id: 'world-plan', text: 'Still fresh on the page.', durationMs: 2300 },
  'world-flow': { id: 'world-flow', text: "Now it's picking up.", durationMs: 1900 },
  'lush-fogwall': { id: 'lush-fogwall', text: "Whoa—what's coming at us?", durationMs: 2200 },
  'world-blocker': { id: 'world-blocker', text: "Something's freezing everything over.", durationMs: 2400 },
  'storm-giant-reveal': { id: 'storm-giant-reveal', text: 'What… what is that!', durationMs: 2100 },
  'world-creep': { id: 'world-creep', text: "Wait—the desert wasn't here.", durationMs: 2200 },
  'world-crunch': { id: 'world-crunch', text: 'Late night already.', durationMs: 1900 },
  'world-dawn': { id: 'world-dawn', text: 'There it is. Morning.', durationMs: 2300 },

  // 5. Touch reactions — planned (4)
  'touch-planned-1': { id: 'touch-planned-1', text: 'We started with this one.', durationMs: 2000 },
  'touch-planned-2': { id: 'touch-planned-2', text: 'Right from day one.', durationMs: 1800 },
  'touch-planned-3': { id: 'touch-planned-3', text: 'Still fresh ink here.', durationMs: 1900 },
  'touch-planned-4': { id: 'touch-planned-4', text: 'Looked so simple back then.', durationMs: 2100 },

  // 5. Touch reactions — shipped (4)
  'touch-shipped-1': { id: 'touch-shipped-1', text: 'That one went out clean.', durationMs: 2000 },
  'touch-shipped-2': { id: 'touch-shipped-2', text: 'Made it right through.', durationMs: 1800 },
  'touch-shipped-3': { id: 'touch-shipped-3', text: 'Good rhythm on this one.', durationMs: 2000 },
  'touch-shipped-4': { id: 'touch-shipped-4', text: 'Out the door, no fuss.', durationMs: 2000 },

  // 5. Touch reactions — blocked (4)
  'touch-blocked-1': { id: 'touch-blocked-1', text: 'Oh... this one froze us.', durationMs: 2100 },
  'touch-blocked-2': { id: 'touch-blocked-2', text: 'Stuck waiting right here.', durationMs: 1900 },
  'touch-blocked-3': { id: 'touch-blocked-3', text: 'Yeah. I remember this wall.', durationMs: 2100 },
  'touch-blocked-4': { id: 'touch-blocked-4', text: 'Nothing moved past this.', durationMs: 1900 },

  // 5. Touch reactions — added mid-sprint (4)
  'touch-added-1': { id: 'touch-added-1', text: 'Wait—was this always here?', durationMs: 2000 },
  'touch-added-2': { id: 'touch-added-2', text: 'This snuck in halfway.', durationMs: 1900 },
  'touch-added-3': { id: 'touch-added-3', text: "Wasn't on the map.", durationMs: 1800 },
  'touch-added-4': { id: 'touch-added-4', text: 'Another detour mid-road.', durationMs: 1900 },

  // 5. Touch reactions — late (4)
  'touch-late-1': { id: 'touch-late-1', text: 'Just before the buzzer.', durationMs: 1900 },
  'touch-late-2': { id: 'touch-late-2', text: 'Late night on this one.', durationMs: 2000 },
  'touch-late-3': { id: 'touch-late-3', text: 'Barely made it in.', durationMs: 1800 },
  'touch-late-4': { id: 'touch-late-4', text: 'Still warm from the finish.', durationMs: 2000 },

  // 5. Touch reactions — still open (4)
  'touch-open-1': { id: 'touch-open-1', text: "Didn't quite make it.", durationMs: 1900 },
  'touch-open-2': { id: 'touch-open-2', text: 'This one waits for next time.', durationMs: 2200 },
  'touch-open-3': { id: 'touch-open-3', text: 'Still hanging in the air.', durationMs: 2000 },
  'touch-open-4': { id: 'touch-open-4', text: 'Not finished yet.', durationMs: 1700 },

  // 6. Finale & gallery outro (2 — finale-candles cut, outro-what added per Task 20b)
  'finale-kneel': { id: 'finale-kneel', text: "It's kneeling for us.", durationMs: 2200 },
  'outro-what': { id: 'outro-what', text: 'What... what was that?!', durationMs: 2200 },

  // 7. Empty-world calm (6)
  'calm-plan': { id: 'calm-plan', text: 'Quiet start. Blank page.', durationMs: 2000 },
  'calm-flow': { id: 'calm-flow', text: 'Nothing out the door yet.', durationMs: 2100 },
  'calm-blocker': { id: 'calm-blocker', text: 'Clear skies. No walls.', durationMs: 2000 },
  'calm-creep': { id: 'calm-creep', text: 'Steady road. No surprises.', durationMs: 2000 },
  'calm-crunch': { id: 'calm-crunch', text: 'No late rush tonight.', durationMs: 2000 },
  'calm-dawn': { id: 'calm-dawn', text: 'Still in flight.', durationMs: 1800 },

  // 8. Continuous ride, tortoise and retro actions (2026-12-16, owner-approved wording; same voice: ElevenLabs
  //    premade Will bIHbv24MWmeRgasZH58o, eleven_v4, default settings, owner tags; loudness-matched to -18.5 LUFS mono)
  'trans-storm': { id: 'trans-storm', text: "The light's going...", durationMs: 1500 },
  'trans-wave': { id: 'trans-wave', text: 'Is it... turning to paint?', durationMs: 2400 },
  'trans-arch': { id: 'trans-arch', text: 'Through here. Hold on.', durationMs: 1900 },
  'tortoise-glance': { id: 'tortoise-glance', text: 'Hey... you saw that too?', durationMs: 2500 },
  'tortoise-change': { id: 'tortoise-change', text: "He's changing with it.", durationMs: 2400 },
  'retro-actions': { id: 'retro-actions', text: "Okay. Let's fix that next time.", durationMs: 3000 },
  // 9. Mirage + Finale cutscene lines (subtitle fallback until ElevenLabs MP3s drop in public/voice/)
  'mirage-whats-that': { id: 'mirage-whats-that', text: "What's that?", durationMs: 1600 },
  'finale-wow': { id: 'finale-wow', text: 'Wow.', durationMs: 1400 },
});

export const VOICE_POOLS = Object.freeze({
  'intro.notice': ['intro-notice'],
  'intro.touch': ['intro-touch'],
  'intro.erupt': ['intro-erupt'],
  'hands.look': ['hands-look'],
  'hands.ready': ['hands-ready'],
  'hands.whereAmI': ['hands-where-am-i'],
  'hands.whereIsThis': ['hands-where-is-this'],
  'hands.whatIsThat': ['hands-what-is-that'],
  'reveal.horizon': ['reveal-horizon'],
  'reveal.walk': ['reveal-walk'],
  'lush.fogwall': ['lush-fogwall'],
  'storm.giantReveal': ['storm-giant-reveal'],
  'mirage.whatsThat': ['mirage-whats-that'],
  'finale.wow': ['finale-wow'],
  'finale.kneel': ['finale-kneel'],
  'outro.what': ['outro-what'],
  'touch.planned': ['touch-planned-1', 'touch-planned-2', 'touch-planned-3', 'touch-planned-4'],
  'touch.shipped': ['touch-shipped-1', 'touch-shipped-2', 'touch-shipped-3', 'touch-shipped-4'],
  'touch.blocked': ['touch-blocked-1', 'touch-blocked-2', 'touch-blocked-3', 'touch-blocked-4'],
  'touch.added': ['touch-added-1', 'touch-added-2', 'touch-added-3', 'touch-added-4'],
  'touch.late': ['touch-late-1', 'touch-late-2', 'touch-late-3', 'touch-late-4'],
  'touch.open': ['touch-open-1', 'touch-open-2', 'touch-open-3', 'touch-open-4'],
});

export const WORLD_VOICE_ID = Object.freeze({
  [LOOK.PENCIL]: 'world-plan',
  [LOOK.LUSH]: 'world-flow',
  [LOOK.STORM]: 'world-blocker',
  [LOOK.LOONEY]: 'world-creep',
  [LOOK.NIGHT]: 'world-crunch',
  [LOOK.DAWN]: 'world-dawn',
});

export const CALM_VOICE_ID = Object.freeze({
  [LOOK.PENCIL]: 'calm-plan',
  [LOOK.LUSH]: 'calm-flow',
  [LOOK.STORM]: 'calm-blocker',
  [LOOK.LOONEY]: 'calm-creep',
  [LOOK.NIGHT]: 'calm-crunch',
  [LOOK.DAWN]: 'calm-dawn',
});

// Shuffle-bag picker that exhausts all items before repeating and never repeats back-to-back across cycles.
export function createNoRepeatPicker(items, rng = Math.random) {
  const source = Array.isArray(items) ? [...items] : [];
  let bag = [];
  let last = null;

  const refill = () => {
    bag = [...source];
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = bag[i];
      bag[i] = bag[j];
      bag[j] = tmp;
    }
    if (bag.length > 1 && bag[bag.length - 1] === last) {
      const tmp = bag[0];
      bag[0] = bag[bag.length - 1];
      bag[bag.length - 1] = tmp;
    }
  };

  return function next() {
    if (!source.length) return null;
    if (source.length === 1) {
      last = source[0];
      return last;
    }
    if (!bag.length) refill();
    last = bag.pop();
    return last;
  };
}

// Classify a touched issue into one of the six voice reaction pools without ever reading the issue key.
export function touchPoolFor({ issue = null, why = '', look = LOOK.PENCIL } = {}) {
  const w = String(why || '').toLowerCase();
  if (issue?.blocked?.length || /\bblocked\b/.test(w)) return 'touch.blocked';
  if (/\badded\b/.test(w) || look === LOOK.LOONEY) return 'touch.added';
  if (/\blate\b/.test(w) || look === LOOK.NIGHT) return 'touch.late';
  if (/\bplanned\b/.test(w) || look === LOOK.PENCIL) return 'touch.planned';
  if (/\bstill not done\b|\bin progress\b|\bin the sprint\b/.test(w)) return 'touch.open';
  if (issue && issue.status && issue.status !== 'done') return 'touch.open';
  return 'touch.shipped';
}

const VOICE_GAIN = 0.96;
const SUBTITLE_ONLY_TAIL_MS = 650;

export function createVoice({
  baseUrl = 'sfx/vo',
  muted: initialMuted = true,
  onSubtitle = null,
  onDuckChange = null,
  fetchImpl = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
  getAudioContext = () => (typeof window !== 'undefined' ? window.__sfAudio || null : null),
  rng = Math.random,
} = {}) {
  let muted = Boolean(initialMuted);
  let disposed = false;
  let seq = 0;
  let loadingSeq = 0; // line whose audio is still being fetched: it counts as speaking, so the next one queues behind it
  let activeSrc = null;
  let activeGain = null;
  let subtitleTimer = null;
  let queueTimer = null;
  let pendingStory = null;
  let lastTouchAt = 0;
  let ducking = false;
  let currentSub = null;

  const bufferCache = new Map(); // id -> AudioBuffer
  const missingCache = new Set(); // id -> known missing/undecodable
  const inflight = new Map(); // id -> Promise<AudioBuffer | null>
  const pickers = new Map();

  for (const [key, list] of Object.entries(VOICE_POOLS)) {
    pickers.set(key, createNoRepeatPicker(list, rng));
  }

  function setDuck(next) {
    const want = Boolean(next);
    if (ducking === want) return;
    ducking = want;
    try { onDuckChange?.(ducking); } catch { /* ignore */ }
  }

  function emitSubtitle(sub) {
    currentSub = sub;
    try { onSubtitle?.(sub); } catch { /* ignore */ }
  }

  function clearSubtitleTimer() {
    if (subtitleTimer != null) {
      clearTimeout(subtitleTimer);
      subtitleTimer = null;
    }
  }

  function stopAudioOnly() {
    if (activeSrc) {
      const s = activeSrc;
      activeSrc = null;
      try { s.onended = null; s.stop(); } catch { /* ignore */ }
      try { s.disconnect(); } catch { /* ignore */ }
    }
    if (activeGain) {
      const g = activeGain;
      activeGain = null;
      try { g.disconnect(); } catch { /* ignore */ }
    }
    setDuck(false);
  }

  function clearQueueTimer() {
    if (queueTimer != null) {
      clearTimeout(queueTimer);
      queueTimer = null;
    }
  }

  function stop() {
    seq++;
    pendingStory = null;
    clearQueueTimer();
    clearSubtitleTimer();
    stopAudioOnly();
    if (currentSub) emitSubtitle(null);
  }

  function loadBuffer(id, ctx) {
    if (bufferCache.has(id)) return Promise.resolve(bufferCache.get(id));
    if (missingCache.has(id) || !fetchImpl || !ctx || typeof ctx.decodeAudioData !== 'function') {
      return Promise.resolve(null);
    }
    if (inflight.has(id)) return inflight.get(id);

    const url = `${String(baseUrl).replace(/\/$/, '')}/${encodeURIComponent(id)}.mp3`;
    const p = Promise.resolve()
      .then(() => fetchImpl(url))
      .then((res) => {
        if (!res || !res.ok) return null;
        return res.arrayBuffer();
      })
      .then((arr) => {
        if (!arr || arr.byteLength === 0) return null;
        return ctx.decodeAudioData(arr.slice(0));
      })
      .then((buf) => {
        inflight.delete(id);
        if (buf) {
          bufferCache.set(id, buf);
          return buf;
        }
        missingCache.add(id);
        return null;
      })
      .catch(() => {
        inflight.delete(id);
        missingCache.add(id);
        return null;
      });
    inflight.set(id, p);
    return p;
  }

  function scheduleSubtitleEnd(token, ms) {
    clearSubtitleTimer();
    subtitleTimer = setTimeout(() => {
      if (disposed || seq !== token) return;
      subtitleTimer = null;
      emitSubtitle(null);
    }, Math.max(400, ms));
  }

  function play(id, { look = LOOK.PENCIL, interrupt = false, isTouch = false } = {}) {
    if (disposed) return null;
    const line = VOICE_LINES[id];
    if (!line) return null;

    // Never cut off a currently speaking voice line mid-sentence:
    // - Ambient touch clicks yield cleanly when a voice is already speaking or within 2.0s cooldown.
    // - Story lines (opening/world/finale) queue cleanly to fire 320ms after the current line ends (unless interrupt=true).
    if (isTouch) {
      const now = Date.now();
      if (activeSrc || (lastTouchAt > 0 && now - lastTouchAt < 2000)) {
        return null;
      }
      lastTouchAt = now;
    } else if ((activeSrc || (loadingSeq && loadingSeq === seq)) && !interrupt) {
      pendingStory = { id, look };
      return line;
    }

    const token = ++seq;
    pendingStory = null;
    clearQueueTimer();
    clearSubtitleTimer();
    stopAudioOnly();

    const fallbackDuration = line.durationMs + SUBTITLE_ONLY_TAIL_MS;
    const sub = {
      id: line.id,
      text: line.text,
      look,
      at: Date.now(),
      durationMs: fallbackDuration,
    };
    emitSubtitle(sub);
    scheduleSubtitleEnd(token, fallbackDuration);

    const ctx = getAudioContext?.();
    if (muted || !ctx || ctx.state === 'closed') {
      return line;
    }

    loadingSeq = token;
    loadBuffer(id, ctx).then((buf) => {
      if (loadingSeq === token) loadingSeq = 0;
      if (disposed || seq !== token) return;
      if (muted || !buf) { // no audio for this line: let the one waiting behind it speak
        const next = pendingStory; pendingStory = null;
        if (next) play(next.id, { look: next.look, interrupt: true });
        return;
      }
      try {
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().catch(() => {});
        }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const g = ctx.createGain();
        g.gain.value = VOICE_GAIN;
        src.connect(g);
        g.connect(ctx.destination);

        activeSrc = src;
        activeGain = g;
        setDuck(true);

        const audioMs = Math.max(800, Math.round((buf.duration || 1.6) * 1000) + 350);
        scheduleSubtitleEnd(token, audioMs);

        src.onended = () => {
          if (activeSrc === src) activeSrc = null;
          if (activeGain === g) activeGain = null;
          try { src.disconnect(); g.disconnect(); } catch { /* ignore */ }
          if (seq === token) setDuck(false);
          if (!disposed && pendingStory) {
            const next = pendingStory;
            pendingStory = null;
            clearQueueTimer();
            queueTimer = setTimeout(() => {
              queueTimer = null;
              if (!disposed) play(next.id, { look: next.look, interrupt: true });
            }, 320);
          }
        };
        src.start(0);
      } catch {
        stopAudioOnly();
      }
    });

    return line;
  }

  function playPool(poolKey, opts = {}) {
    const picker = pickers.get(poolKey);
    if (!picker) return null;
    const id = picker();
    return id ? play(id, opts) : null;
  }

  function playWorld(look, { empty = false } = {}) {
    const id = empty ? CALM_VOICE_ID[look] : WORLD_VOICE_ID[look];
    return id ? play(id, { look }) : null;
  }

  function playTouch({ issue = null, why = '', look = LOOK.PENCIL, empty = false } = {}) {
    if (empty) return playWorld(look, { empty: true });
    const pool = touchPoolFor({ issue, why, look });
    return playPool(pool, { look, isTouch: true });
  }

  function setMuted(next) {
    muted = Boolean(next);
    if (muted) stopAudioOnly();
    return muted;
  }

  function isMuted() {
    return muted;
  }

  function isDucked() {
    return ducking;
  }

  function currentSubtitle() {
    return currentSub;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    bufferCache.clear();
    missingCache.clear();
    inflight.clear();
  }

  return {
    play,
    playPool,
    playWorld,
    playTouch,
    setMuted,
    isMuted,
    isDucked,
    currentSubtitle,
    stop,
    dispose,
  };
}
