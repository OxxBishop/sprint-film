import { LOOK } from './style';
import { cueCrossed, finaleEventsBetween, finaleHush } from './finaleSound';
import { lookWeight } from './timeline';

// Pure WebAudio procedural sound engine (zero external assets, 100% CSP compliant).
// Reuses window.__sfAudio created by checks.js without ever closing it on dispose().

const ALL_LOOKS = [LOOK.PENCIL, LOOK.LUSH, LOOK.STORM, LOOK.LOONEY, LOOK.NIGHT, LOOK.DAWN];
const MASTER_VOL = 0.72;
const DUCK_GAIN = Math.pow(10, -6 / 20); // ~0.501 (-6 dB ambience duck while voice speaks)
// Recorded world sound (see assets/CREDITS.md): seamless beds plus the soft Lush footfall.
// The synth beds stay underneath as the fallback while these decode or if one fails to load.
const SFX_DIR = 'sfx/world/';
const BED_FILES = [
  // Owner pick 2026-12-22 (sample 1): one warm breeze-and-leaves bed with sparse distant birds, from the first step of the walk.
  [LOOK.LUSH, 'lush-forest', 1.0],
  // Owner picks 2026-12-22: Storm = rain + thunder (sample 1) with sample 2's whooshing wind under it; Finale = sea on stone (1b).
  [LOOK.STORM, 'storm-rain', 1.0], [LOOK.STORM, 'storm-wind', 1.0],
  [LOOK.DAWN, 'finale-sea', 1.0],
];
// Owner 2026-12-22: the crunching steps and random branch snaps/creaks read as chaos. Lush steps are a soft padded thud on moss.
const SHOT_FILES = ['lush-pad-1', 'storm-thunder', 'storm-disperse', 'finale-splash', 'finale-lights', 'finale-trail', 'finale-bell', 'finale-lap'];
const STORM_SND = Object.freeze({ fade0: 17.5, fade1: 23.5, disperseLead: 0.2 }); // the storm bed leaves with the mirage (plate cues.disperse_t)
const FINALE_SND = Object.freeze({ splashLead: 0.12, lightsLead: 0.1, trailIn: 1.2, trailOut: 0.9, lapDur: 3.4, lapOut: 0.8 });
const LUSH_FADE_IN_SEC = 3; // the Lush bed rises over the first seconds of the walk; silent through the opening
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smoothstep = (a, b, x) => {
  const u = clamp01((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};

// Seamless 2s pink-noise buffer (Paul Kellet filter + equal-power loop crossfade).
function makePinkBuffer(ctx, seconds = 2) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const fade = Math.min(Math.floor(ctx.sampleRate * 0.05), Math.floor(len * 0.1));
  const raw = new Float32Array(len + fade);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < raw.length; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = raw[i];
  for (let i = 0; i < fade; i++) {
    const a = (i / fade) * Math.PI * 0.5;
    d[i] = raw[i] * Math.sin(a) + raw[len + i] * Math.cos(a);
  }
  return buf;
}

// Hook ctx.resume cleanly across multiple Stage mounts without wrapping twice.
function hookResume(ctx, fn) {
  if (!ctx || typeof ctx.resume !== 'function') return () => {};
  if (!ctx.__sfResumeHooks) {
    const orig = ctx.resume.bind(ctx);
    const hooks = new Set();
    ctx.__sfResumeHooks = hooks;
    ctx.resume = function sfWrappedResume() {
      const p = orig();
      hooks.forEach((h) => { try { h(); } catch { /* ignore */ } });
      return p;
    };
  }
  ctx.__sfResumeHooks.add(fn);
  return () => { ctx.__sfResumeHooks?.delete(fn); };
}

function resolveLookId(look) {
  if (look && typeof look === 'object') return look.to ?? look.from ?? LOOK.PENCIL;
  return typeof look === 'number' ? look : LOOK.PENCIL;
}

export function createSound() {
  let ctx = null;
  let bus = null; // safety compressor -> duckGain -> master
  let duckGain = null;
  let master = null;
  let noiseBuf = null;
  let graphBuilt = false;
  let disposed = false;

  let muted = true;
  let ducked = false;
  let silenced = false;
  let unlocked = false;
  let explicitMute = false;
  let resuming = false;
  let unhookResume = null;

  const nodes = [];
  const sources = [];
  const beds = new Map(); // lookId -> { gain, last }
  let swell = null; // { gain, filter, last }
  const shots = new Map(); // one-shot name -> AudioBuffer
  let lastShot = '';
  let thunderAt = -1e9;
  let rustle = null; // close leaves and shrubs: swells with the gusts and with each footfall
  let rustleT = 0;
  let rustleKick = 0;

  // Runtime tracking for footsteps, transitions, and sparse world events.
  let prevGx = null;
  let prevStep = null;
  let fallbackStep = 0;
  let prevLookT0 = null;
  let lastStride = 5.8;
  let nextBirdIn = 1.6;
  let nextShimmerIn = 1.4;
  let bellTolled = false;
  let prevStormLocalT = null;
  const firedThunder = new Set();
  let prevFinaleT = null;
  let prevStormSndT = null;
  let prevLushFlashT = null;

  const track = (n) => { nodes.push(n); return n; };
  const trackSrc = (s) => { sources.push(s); nodes.push(s); return s; };
  const mkGain = (v = 0, dst = null) => {
    const g = track(ctx.createGain());
    g.gain.value = v;
    if (dst) g.connect(dst);
    return g;
  };
  const mkFilter = (type, freq, Q = 1, dst = null) => {
    const f = track(ctx.createBiquadFilter());
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = Q;
    if (dst) f.connect(dst);
    return f;
  };
  const mkOsc = (type, freq, dst = null) => {
    const o = trackSrc(ctx.createOscillator());
    o.type = type;
    o.frequency.value = freq;
    if (dst) o.connect(dst);
    o.start();
    return o;
  };

  function ensureCtx() {
    if (disposed) return null;
    if (ctx) return ctx;
    if (typeof window === 'undefined') return null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = window.__sfAudio || (AC ? new AC() : null);
      if (!ctx) return null;
      if (!window.__sfAudio) window.__sfAudio = ctx;
      unhookResume = hookResume(ctx, () => {
        if (!disposed && !unlocked) unlock();
      });
      return ctx;
    } catch {
      ctx = null;
      return null;
    }
  }

  function effectiveMaster() {
    return muted || silenced ? 0 : MASTER_VOL;
  }

  function rampMaster(target, tau = 0.06) {
    if (!ctx || !master) return;
    try {
      master.gain.setTargetAtTime(target, ctx.currentTime, tau);
    } catch { /* ignore */ }
  }

  function ensureGraph() {
    if (disposed || !ensureCtx()) return false;
    if (graphBuilt) return true;
    try {
      master = ctx.createGain();
      master.gain.value = effectiveMaster();
      master.connect(ctx.destination);

      duckGain = track(ctx.createGain());
      duckGain.gain.value = ducked ? DUCK_GAIN : 1;
      duckGain.connect(master);

      const comp = track(ctx.createDynamicsCompressor());
      comp.threshold.value = -10;
      comp.knee.value = 14;
      comp.ratio.value = 4;
      comp.attack.value = 0.005;
      comp.release.value = 0.18;
      comp.connect(duckGain);
      bus = comp;

      noiseBuf = makePinkBuffer(ctx, 2);
      const noise = trackSrc(ctx.createBufferSource());
      noise.buffer = noiseBuf;
      noise.loop = true;
      noise.start();

      const addBed = (id) => {
        const g = mkGain(0, bus);
        const synth = mkGain(1, g); // the synth bed under each world: muted once its recorded bed decodes
        beds.set(id, { gain: g, synth, last: 0, recorded: false });
        return synth;
      };

      // 1. PENCIL (5): soft airy breeze + gentle warm paper-whisper + quiet curious fifth (D3 + A3).
      {
        const b = addBed(LOOK.PENCIL);
        noise.connect(mkFilter('lowpass', 380, 0.7, mkGain(0.10, b)));
        const bp = mkFilter('bandpass', 1150, 1.4, mkGain(0.065, b));
        noise.connect(bp);
        mkOsc('sine', 0.22, mkGain(260, bp.frequency));
        const pLp = mkFilter('lowpass', 420, 0.7, b);
        mkOsc('sine', 146.83, mkGain(0.022, pLp));
        mkOsc('sine', 220.0, mkGain(0.014, pLp));
      }

      // 2. LUSH (4): warm meadow wind + lush open fifth/third pad (F2 + C3 + A3) + sparse pentatonic bird chirps.
      {
        const b = addBed(LOOK.LUSH);
        const bp = mkFilter('bandpass', 520, 0.85, mkGain(0.14, b));
        noise.connect(bp);
        mkOsc('sine', 0.14, mkGain(180, bp.frequency));
        const lLp = mkFilter('lowpass', 480, 0.7, b);
        mkOsc('sine', 87.31, mkGain(0.032, lLp));
        mkOsc('triangle', 130.81, mkGain(0.020, lLp));
        mkOsc('sine', 220.0, mkGain(0.014, lLp));
      }

      // 3. STORM (2): howling icy bandpass wind with slow LFO sweep (+ sparse metallic shimmer).
      {
        const b = addBed(LOOK.STORM);
        const bp = mkFilter('bandpass', 480, 4.2, mkGain(0.18, b));
        noise.connect(bp);
        mkOsc('sine', 0.17, mkGain(260, bp.frequency));
        noise.connect(mkFilter('bandpass', 1480, 4.8, mkGain(0.04, b)));
      }

      // 4. LOONEY (6): dry desert wind + subtle playful warm desert drone.
      {
        const b = addBed(LOOK.LOONEY);
        noise.connect(mkFilter('bandpass', 880, 1.6, mkGain(0.11, b)));
        const lp = mkFilter('lowpass', 460, 0.7, mkGain(0.055, b));
        const d1 = mkOsc('triangle', 146.83, mkGain(0.65, lp));
        mkOsc('sine', 220.0, mkGain(0.45, lp));
        mkOsc('sine', 0.35, mkGain(1.4, d1.frequency));
      }

      // 5. NIGHT (1): deep serene starry-night fifth drone + soft rhythmic high cricket shimmer.
      {
        const b = addBed(LOOK.NIGHT);
        const lp = mkFilter('lowpass', 520, 0.7, b);
        mkOsc('sine', 98.0, mkGain(0.065, lp));
        mkOsc('sine', 146.83, mkGain(0.045, lp));
        mkOsc('sine', 196.0, mkGain(0.02, lp));
        const cGain = mkGain(0.008, b);
        const cBp = mkFilter('bandpass', 4150, 3.0, cGain);
        mkOsc('sine', 4150, cBp);
        mkOsc('sine', 4.2, mkGain(0.007, cGain.gain));
      }

      // 6. DAWN (3): slow rhythmic ocean wave swell + warm sunlit harmonic pad.
      {
        const b = addBed(LOOK.DAWN);
        const waveGain = mkGain(0.11, b);
        const waveLp = mkFilter('lowpass', 240, 0.8, waveGain);
        noise.connect(waveLp);
        const waveLfo = mkOsc('sine', 0.11);
        waveLfo.connect(mkGain(185, waveLp.frequency));
        waveLfo.connect(mkGain(0.08, waveGain.gain));

        const padLp = mkFilter('lowpass', 780, 0.7, b);
        mkOsc('sine', 174.61, mkGain(0.04, padLp));
        mkOsc('triangle', 261.63, mkGain(0.024, padLp));
        mkOsc('sine', 392.0, mkGain(0.02, padLp));
      }

      // Finale swell: major-9th harmonic string/pad (F3, C4, E4, G4, A4).
      {
        const sg = mkGain(0, bus);
        const sf = mkFilter('lowpass', 620, 0.7, sg);
        for (const [type, f, a] of [
          ['triangle', 174.61, 0.24],
          ['sine', 261.63, 0.20],
          ['sine', 329.63, 0.16],
          ['sine', 392.00, 0.14],
          ['sine', 440.00, 0.14],
        ]) {
          mkOsc(type, f, mkGain(a, sf));
        }
        swell = { gain: sg, filter: sf, last: 0 };
      }

      graphBuilt = true;
      loadWorldSamples();
      return true;
    } catch {
      return false;
    }
  }

  function loadWorldSamples() {
    const grab = (name) => fetch(`${SFX_DIR}${name}.mp3`)
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`${name} ${res.status}`))))
      .then((buf) => ctx.decodeAudioData(buf));
    BED_FILES.forEach(([id, name, gain]) => grab(name).then((buf) => {
      if (disposed || !beds.get(id)) return;
      const src = trackSrc(ctx.createBufferSource());
      src.buffer = buf;
      src.loop = true;
      // MP3 pads both ends with silence: loop inside it so the seam stays inaudible.
      src.loopStart = 0.06;
      src.loopEnd = buf.duration - 0.06;
      src.connect(mkGain(gain, beds.get(id).gain));
      src.start(0, 0.06);
      const bd = beds.get(id); bd.recorded = true; bd.synth.gain.setTargetAtTime(0, ctx.currentTime, 0.5);
    }).catch(() => {}));
    SHOT_FILES.forEach((name) => grab(name).then((buf) => { if (!disposed) shots.set(name, buf); }).catch(() => {}));
  }

  // Play a random take of a recorded one-shot, never the same one twice in a row. False when none has loaded.
  function playShot(prefix, { gain = 1, pan = 0, rate = 1 } = {}) {
    const names = [...shots.keys()].filter((n) => n.startsWith(prefix));
    if (!names.length) return false;
    const pool = names.length > 1 ? names.filter((n) => n !== lastShot) : names;
    lastShot = pool[Math.floor(Math.random() * pool.length)];
    const src = ctx.createBufferSource();
    src.buffer = shots.get(lastShot);
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = gain;
    const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (p) { p.pan.value = pan; src.connect(g); g.connect(p); p.connect(bus); } else { src.connect(g); g.connect(bus); }
    src.onended = () => { src.disconnect(); g.disconnect(); p?.disconnect(); };
    src.start();
    return true;
  }

  // One named recorded sample with an envelope (fade in, length, fade out). False when it has not loaded.
  function playSample(name, { gain = 1, pan = 0, fadeIn = 0.005, dur = null, fadeOut = 0.3 } = {}) {
    const buf = shots.get(name);
    if (!buf || !ctx) return false;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); const t0 = ctx.currentTime; const len = Math.min(buf.duration, dur ?? buf.duration);
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + fadeIn);
    g.gain.setValueAtTime(gain, t0 + Math.max(fadeIn, len - fadeOut)); g.gain.linearRampToValueAtTime(0, t0 + len);
    const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (p) { p.pan.value = pan; src.connect(g); g.connect(p); p.connect(bus); } else { src.connect(g); g.connect(bus); }
    src.onended = () => { src.disconnect(); g.disconnect(); p?.disconnect(); };
    src.start(t0, 0, len + 0.02);
    return true;
  }

  function readyForSound(allowResuming = false) {
    if (disposed || muted || !unlocked) return false;
    if (!ensureGraph()) return false;
    return ctx.state === 'running' || (allowResuming && resuming);
  }

  function resumeCtx() {
    if (!ctx || typeof ctx.resume !== 'function') return;
    try {
      resuming = ctx.state === 'suspended';
      const p = ctx.resume();
      if (p && typeof p.then === 'function') {
        p.then(() => { resuming = false; }, () => { resuming = false; });
      } else {
        resuming = false;
      }
    } catch {
      resuming = false;
    }
  }

  function unlock() {
    if (disposed) return false;
    const c = ensureCtx();
    if (!c) return false;
    ensureGraph();
    unlocked = true;
    resumeCtx();
    if (!explicitMute) {
      muted = false;
      rampMaster(effectiveMaster(), 0.12);
    }
    return true;
  }

  function setMuted(next) {
    if (disposed) return muted;
    const wantMuted = !!next;
    // Preserve canvas-click auto-unlock if caller syncs initial muted=true before any gesture.
    if (wantMuted && !unlocked && muted) return muted;
    explicitMute = true;
    muted = wantMuted;
    if (!muted) {
      unlocked = true;
      if (ensureCtx()) {
        ensureGraph();
        resumeCtx();
        rampMaster(effectiveMaster(), 0.08);
      }
    } else {
      rampMaster(0, 0.05);
    }
    return muted;
  }

  function setSilence(active) {
    if (disposed) return false;
    silenced = !!active;
    // Fast hard cut (15ms) into blackout silence; smooth return when resuming film/explore.
    rampMaster(effectiveMaster(), silenced ? 0.015 : 0.18);
    return silenced;
  }

  function isSilenced() {
    return silenced;
  }

  function isMuted() {
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  function spawnTone({ type = 'sine', f0, f1, dur = 0.3, gain = 0.12, attack = 0.006, delay = 0, pan = 0, dst = bus }) {
    if (!ctx || !dst) return;
    const t0 = ctx.currentTime + delay;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    let out = g;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p);
      out = p;
    }
    out.connect(dst);

    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 != null && f1 !== f0) {
      o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur * 0.85);
    }
    o.connect(g);
    o.start(t0);
    o.stop(t0 + dur + 0.03);
    o.onended = () => { try { o.disconnect(); g.disconnect(); if (out !== g) out.disconnect(); } catch { /* ignore */ } };
  }

  function spawnNoise({ filterType = 'bandpass', f0, f1, Q = 1.5, dur = 0.2, gain = 0.12, attack = 0.008, delay = 0, pan = 0 }) {
    if (!ctx || !bus || !noiseBuf) return;
    const t0 = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;

    const flt = ctx.createBiquadFilter();
    flt.type = filterType;
    flt.Q.value = Q;
    flt.frequency.setValueAtTime(f0, t0);
    if (f1 != null && f1 !== f0) {
      flt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t0 + dur);
    }

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    let out = g;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p);
      out = p;
    }
    s.connect(flt);
    flt.connect(g);
    out.connect(bus);

    s.start(t0, Math.random() * 1.5);
    s.stop(t0 + dur + 0.03);
    s.onended = () => { try { s.disconnect(); flt.disconnect(); g.disconnect(); if (out !== g) out.disconnect(); } catch { /* ignore */ } };
  }

  function playBirdChirp() {
    const notes = [587.33, 659.25, 739.99, 880, 987.77, 1174.66];
    const base = notes[Math.floor(Math.random() * notes.length)];
    const count = Math.random() < 0.55 ? 2 : 1;
    const pan = (Math.random() - 0.5) * 0.6;
    for (let i = 0; i < count; i++) {
      spawnTone({
        type: 'sine',
        f0: base * (i ? 1.12 : 0.92),
        f1: base * (i ? 1.25 : 1.15),
        dur: 0.14,
        gain: 0.028,
        attack: 0.012,
        delay: i * 0.12,
        pan,
      });
    }
  }

  function playColdShimmer() {
    const freqs = [1760, 2093, 2349.32, 2637.02, 3135.96];
    const f = freqs[Math.floor(Math.random() * freqs.length)];
    const pan = (Math.random() - 0.5) * 0.7;
    spawnTone({ type: 'sine', f0: f, f1: f * 0.995, dur: 0.9, gain: 0.018, attack: 0.06, pan });
    spawnTone({ type: 'sine', f0: f * 1.503, f1: f * 1.5, dur: 0.75, gain: 0.01, attack: 0.08, pan: -pan });
  }

  function playFootstep(look, gx) {
    if (!readyForSound()) return;
    const half = Math.max(0.5, lastStride * 0.5);
    const parity = typeof gx === 'number' ? Math.abs(Math.floor(gx / half)) % 2 : (fallbackStep++ % 2);
    const pan = parity ? 0.16 : -0.16;
    const fStart = parity ? 68 : 60;
    const fEnd = parity ? 34 : 30;
    const id = resolveLookId(look);
    if (id === LOOK.LUSH) rustleKick = 1;
    if (id === LOOK.LUSH && playShot('lush-pad', { gain: 0.85, pan: pan * 1.8, rate: 0.94 + Math.random() * 0.12 })) return;

    // Deep soft sub-bass stone thump (~0.22s).
    spawnTone({ type: 'sine', f0: fStart, f1: fEnd, dur: 0.22, gain: 0.24, attack: 0.008, pan });
    // Subtle low-passed gravel/salt crunch burst.
    const cutoff = id === LOOK.STORM ? 950 : id === LOOK.LUSH ? 580 : 720;
    spawnNoise({
      filterType: 'lowpass',
      f0: parity ? cutoff * 1.08 : cutoff * 0.92,
      f1: 240,
      Q: 0.8,
      dur: 0.14,
      gain: 0.075,
      attack: 0.008,
      pan,
    });
    // Lush forest-floor Foley: dry leaf crunch + occasional soft branch snap.
    if (id === LOOK.LUSH) {
      spawnNoise({
        filterType: 'bandpass',
        f0: parity ? 1900 : 1650,
        f1: 920,
        Q: 1.4,
        dur: 0.19,
        gain: 0.048,
        attack: 0.012,
        delay: 0.018,
        pan,
      });
      if ((parity ? 1 : 0) !== (Math.floor(fallbackStep++ / 3) % 2)) {
        spawnNoise({
          filterType: 'bandpass',
          f0: 2900,
          f1: 1150,
          Q: 2.6,
          dur: 0.045,
          gain: 0.036,
          attack: 0.002,
          delay: 0.042,
          pan: pan * 1.2,
        });
      }
    }
  }

  function playEruption(look) {
    if (!readyForSound()) return;
    const id = resolveLookId(look);
    const now = ctx.currentTime;

    // Dramatic sweeping bandpass noise whoosh (~1.4s).
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 2.0;
    bp.frequency.setValueAtTime(170, now);
    bp.frequency.exponentialRampToValueAtTime(1350, now + 0.5);
    bp.frequency.exponentialRampToValueAtTime(280, now + 1.42);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.26);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 1.45);
    s.connect(bp);
    bp.connect(g);
    g.connect(bus);
    s.start(now, Math.random() * 1.2);
    s.stop(now + 1.48);
    s.onended = () => { try { s.disconnect(); bp.disconnect(); g.disconnect(); } catch { /* ignore */ } };

    // Subtle world-flavored tonal shimmer.
    const chords = {
      [LOOK.PENCIL]: [293.66, 440.0],
      [LOOK.LUSH]: [392.0, 493.88, 587.33],
      [LOOK.STORM]: [329.63, 440.0, 659.25],
      [LOOK.LOONEY]: [261.63, 329.63, 440.0],
      [LOOK.NIGHT]: [196.0, 293.66, 880.0],
      [LOOK.DAWN]: [174.61, 261.63, 392.0, 440.0],
    };
    const notes = chords[id] || chords[LOOK.PENCIL];
    notes.forEach((f, i) => {
      spawnTone({
        type: i === 0 ? 'triangle' : 'sine',
        f0: id === LOOK.LOONEY && i === 0 ? f * 0.85 : f,
        f1: id === LOOK.LOONEY && i === 0 ? f * 1.15 : f,
        dur: 1.25,
        gain: 0.036 / Math.sqrt(notes.length),
        attack: 0.16,
        delay: 0.08 + i * 0.04,
      });
    });
  }

  function playTouch(look) {
    if (!readyForSound(true)) return;
    const id = resolveLookId(look);

    if (id === LOOK.PENCIL) {
      // Crisp graphite scratch + soft harp pluck.
      spawnNoise({ filterType: 'bandpass', f0: 2200, f1: 3500, Q: 2.8, dur: 0.075, gain: 0.09, attack: 0.004 });
      const notes = [293.66, 329.63, 369.99, 440.0, 587.33];
      const f = notes[Math.floor(Math.random() * notes.length)];
      spawnTone({ type: 'triangle', f0: f, dur: 0.45, gain: 0.13, attack: 0.004, delay: 0.015 });
      spawnTone({ type: 'sine', f0: f * 2, dur: 0.28, gain: 0.045, attack: 0.004, delay: 0.015 });
    } else if (id === LOOK.LUSH) {
      // Bright wooden marimba / leaf bell chime.
      const notes = [523.25, 587.33, 659.25, 783.99, 880.0];
      const f = notes[Math.floor(Math.random() * notes.length)];
      spawnTone({ type: 'sine', f0: f, dur: 0.28, gain: 0.16, attack: 0.003 });
      spawnTone({ type: 'sine', f0: f * 3.98, dur: 0.055, gain: 0.055, attack: 0.002 });
      spawnTone({ type: 'sine', f0: f * 2, dur: 0.36, gain: 0.05, attack: 0.005, delay: 0.03 });
    } else if (id === LOOK.STORM) {
      // Cold glassy ice-crystal ping.
      const notes = [1318.51, 1567.98, 1760.0, 2093.0];
      const f = notes[Math.floor(Math.random() * notes.length)];
      spawnTone({ type: 'sine', f0: f, dur: 0.65, gain: 0.09, attack: 0.003 });
      spawnTone({ type: 'sine', f0: f * 1.588, dur: 0.48, gain: 0.045, attack: 0.004 });
    } else if (id === LOOK.LOONEY) {
      // Playful 1950s cartoon upward slide/pop boing.
      spawnTone({ type: 'triangle', f0: 220, f1: 720, dur: 0.16, gain: 0.14, attack: 0.005 });
      spawnTone({ type: 'sine', f0: 940, f1: 310, dur: 0.055, gain: 0.13, attack: 0.002, delay: 0.13 });
    } else if (id === LOOK.NIGHT) {
      // Warm glowing celesta chime.
      const notes = [587.33, 659.25, 783.99, 880.0, 1174.66];
      const f = notes[Math.floor(Math.random() * notes.length)];
      spawnTone({ type: 'sine', f0: f, dur: 0.78, gain: 0.12, attack: 0.008 });
      spawnTone({ type: 'sine', f0: f * 2, dur: 0.55, gain: 0.05, attack: 0.01 });
      spawnTone({ type: 'sine', f0: f * 3, dur: 0.22, gain: 0.025, attack: 0.006 });
    } else {
      // DAWN (3): resonant warm anime bell chord.
      for (const [i, f] of [349.23, 440.0, 523.25, 783.99].entries()) {
        spawnTone({ type: 'sine', f0: f, dur: 0.95, gain: 0.06, attack: 0.01, delay: i * 0.018 });
      }
    }
  }

  let brushIdx = 0;
  let lastBrushMs = 0;
  function playBrushChime(look, speed = 1, pan = 0) {
    if (!readyForSound(true)) return false;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - lastBrushMs < 90) return false;
    lastBrushMs = nowMs;
    const id = resolveLookId(look);
    const vel = Math.min(1.4, Math.max(0.35, Number(speed) || 1));
    const p = Math.max(-0.7, Math.min(0.7, Number(pan) || 0));
    if (id === LOOK.LUSH) {
      // Option 2A: ascending harp glissando pentatonic notes across Lush chime tendrils.
      const harp = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];
      const f = harp[brushIdx % harp.length];
      brushIdx = (brushIdx + 1) % harp.length;
      spawnTone({ type: 'sine', f0: f, dur: 0.42, gain: 0.095 * vel, attack: 0.004, pan: p });
      spawnTone({ type: 'triangle', f0: f * 2, dur: 0.24, gain: 0.032 * vel, attack: 0.003, delay: 0.012, pan: -p * 0.5 });
      return true;
    }
    // Soft foliage rustle + faint bell harmonic in other worlds.
    const rustleFreq = id === LOOK.STORM ? 1850 : 1280;
    spawnNoise({ filterType: 'bandpass', f0: rustleFreq, f1: rustleFreq * 0.72, Q: 2.2, dur: 0.12, gain: 0.048 * vel, attack: 0.006, pan: p });
    const notes = [392.0, 440.0, 523.25, 587.33, 659.25];
    const f = notes[brushIdx % notes.length];
    brushIdx = (brushIdx + 1) % notes.length;
    spawnTone({ type: 'sine', f0: f, dur: 0.26, gain: 0.036 * vel, attack: 0.006, pan: p });
    return true;
  }

  // A flower's light lands in the lantern: each one a step higher than the last. Petting the tortoise: a deep, pleased rumble.
  function playLantern(count = 1) {
    if (!readyForSound(true)) return false;
    const scale = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66], f = scale[Math.min(scale.length, Math.max(1, count)) - 1];
    spawnTone({ type: 'sine', f0: f, dur: 1.5, gain: 0.11, attack: 0.008, pan: -0.35 });
    spawnTone({ type: 'sine', f0: f * 1.5, dur: 1.1, gain: 0.05, attack: 0.01, delay: 0.07, pan: -0.3 });
    spawnTone({ type: 'triangle', f0: f * 2, dur: 0.7, gain: 0.03, attack: 0.005, delay: 0.14, pan: -0.25 });
    return true;
  }
  function playRustle(strength = 1, pan = 0) {
    if (!readyForSound(true)) return false;
    for (let i = 0; i < 4; i++) spawnNoise({ filterType: 'bandpass', f0: 3600 - i * 420, f1: 2100, Q: 1.1, dur: 0.16 + 0.07 * i, gain: 0.05 * strength, attack: 0.012, delay: i * 0.07, pan });
    return true;
  }
  function playPurr() {
    if (!readyForSound(true)) return false;
    for (let i = 0; i < 7; i++) { spawnTone({ type: 'sawtooth', f0: 58 + 5 * Math.sin(i), f1: 49, dur: 0.20, gain: 0.05 * Math.sin((i + 1) / 8 * Math.PI), attack: 0.03, delay: i * 0.15 }); spawnTone({ type: 'sine', f0: 92, f1: 78, dur: 0.24, gain: 0.11 * Math.sin((i + 1) / 8 * Math.PI), attack: 0.03, delay: i * 0.15 }); }
    return true;
  }

  // Procedural WebAudio thunder driven by Storm flashes.json cues (#7659928987).
  // Big strikes (strength >= 0.75 or kind === 'big') crack sharply then roll deep; distant strikes rumble after a short acoustic delay.
  function playThunder(strength = 0.5, kind = 'distant') {
    // Recorded thunder (owner pick): one crack-and-roll per strike group; a restrike within 2 s rides the same roll.
    if (shots.has('storm-thunder') && ctx) {
      if (ctx.currentTime - thunderAt < 2) return;
      thunderAt = ctx.currentTime;
      const big = kind === 'big' || strength >= 0.75;
      if (playSample('storm-thunder', { gain: big ? 1 : 0.5 * Math.max(0.3, strength), fadeOut: 1.5 })) return;
    }
    if (!readyForSound()) return false;
    const s = clamp01(Number(strength) || 0.5);
    const isBig = kind === 'big' || s >= 0.75;
    const pan = isBig ? 0 : ((Math.random() - 0.5) * 0.45);

    if (isBig) {
      // Immediate close lightning snap + high-voltage crack
      spawnNoise({
        filterType: 'bandpass',
        f0: 1900,
        f1: 380,
        Q: 1.4,
        dur: 0.22,
        gain: 0.28 * Math.max(0.65, s),
        attack: 0.003,
        delay: 0.0,
        pan,
      });
      // Deep chest-thump sub boom
      spawnTone({
        type: 'sine',
        f0: 56,
        f1: 24,
        dur: 0.95,
        gain: 0.30 * Math.max(0.7, s),
        attack: 0.012,
        delay: 0.03,
        pan,
      });
      // Rolling low-passed thunder tail + two reverberant re-strike swells
      spawnNoise({
        filterType: 'lowpass',
        f0: 280,
        f1: 58,
        Q: 0.8,
        dur: 3.1,
        gain: 0.26 * Math.max(0.7, s),
        attack: 0.05,
        delay: 0.04,
        pan: pan * 0.5,
      });
      spawnNoise({
        filterType: 'lowpass',
        f0: 220,
        f1: 52,
        Q: 0.9,
        dur: 1.9,
        gain: 0.16 * s,
        attack: 0.08,
        delay: 0.45,
        pan: -0.18,
      });
      spawnNoise({
        filterType: 'lowpass',
        f0: 180,
        f1: 48,
        Q: 0.9,
        dur: 1.6,
        gain: 0.12 * s,
        attack: 0.10,
        delay: 0.92,
        pan: 0.22,
      });
      return true;
    }

    // Distant rumble with brief acoustic delay scaled inversely by flash strength
    const delay = 0.22 + (1 - s) * 0.32;
    spawnTone({
      type: 'sine',
      f0: 46,
      f1: 26,
      dur: 0.65,
      gain: 0.12 * s,
      attack: 0.04,
      delay,
      pan,
    });
    spawnNoise({
      filterType: 'lowpass',
      f0: 175 + s * 60,
      f1: 52,
      Q: 0.8,
      dur: 1.35 + s * 0.95,
      gain: 0.16 * Math.max(0.35, s),
      attack: 0.09,
      delay,
      pan,
    });
    return true;
  }

  // Deep resonant bronze cathedral bell toll when shipped light streams crown the drowned spire.
  function playCathedralBell() {
    if (!readyForSound()) return;
    const partials = [
      [110.0, 0.14, 5.4],
      [220.0, 0.11, 4.6],
      [261.63, 0.065, 3.8],
      [329.63, 0.055, 3.2],
      [440.0, 0.045, 2.5],
      [659.25, 0.024, 1.7],
    ];
    for (const [freq, gain, dur] of partials) {
      spawnTone({ type: 'sine', f0: freq, dur, gain, attack: 0.012 });
    }
    spawnNoise({ filterType: 'bandpass', f0: 520, Q: 2.5, dur: 0.22, gain: 0.06, attack: 0.008 }); // was an undefined spawnNoiseBurst: threw at the crown
  }

  // The tortoise's sip at the water: a soft low slurp and two small bloops (finale_cut cues.drink_t).
  function playSip() {
    if (!readyForSound()) return;
    spawnNoise({ filterType: 'bandpass', f0: 900, f1: 380, Q: 1.2, dur: 0.38, gain: 0.07, attack: 0.03 });
    spawnTone({ type: 'sine', f0: 520, f1: 210, dur: 0.16, gain: 0.05, delay: 0.05 });
    spawnTone({ type: 'sine', f0: 430, f1: 190, dur: 0.14, gain: 0.035, delay: 0.22 });
  }

  // A drop falling off the beak back into still water; k steps each later drop a little lower and quieter.
  function playDrip(k = 0) {
    if (!readyForSound()) return;
    spawnTone({ type: 'sine', f0: 1500 - k * 140, f1: 720 - k * 60, dur: 0.09, gain: 0.032 - k * 0.006, pan: k % 2 ? 0.12 : -0.08 });
  }

  function update(dt = 0.016, state = {}) {
    if (disposed) return;
    const {
      t = 0,
      gx = 0,
      gait = 0,
      kneel = 0,
      look = null,
      arrive = 75,
      duration = 100,
      strideWorld = 5.8,
      playing = false,
      stormFlashCue = null,
      finaleCue = null, // { cues: finaleCues(track), localT } while the plated Finale plays
      lushFlashCue = null, // { at: lush track cues.flash_t, localT } while Lush plays: thunder on the reveal flash
      stormCue = null, // { localT, disperse } while the Storm plate plays (film-local s)
      lushStepCue = false, // true while the Lush plate plays: Stage plays its thuds on the plate's footfalls instead
    } = state;

    if (strideWorld > 0.1) lastStride = strideWorld;
    const half = Math.max(0.5, lastStride * 0.5);
    const step = Math.floor(gx / half);

    // Track look transitions and stride boundaries even while muted so unmuting never bursts.
    if (prevGx === null) {
      prevGx = gx;
      prevStep = step;
    } else {
      const dx = Math.abs(gx - prevGx);
      if (!lushStepCue && playing && gait > 0.15 && kneel < 0.5 && step !== prevStep && dx <= lastStride * 2) {
        playFootstep(look, gx);
      }
      prevGx = gx;
      prevStep = step;
    }

    if (look) {
      if (prevLookT0 === null) {
        prevLookT0 = look.t0;
      } else if (look.t0 !== prevLookT0) {
        if (playing && look.from !== look.to && look.wipe < 0.95) {
          playEruption(look.to);
        }
        prevLookT0 = look.t0;
      }
    }

    // Scrub-safe thunder cues synced to Storm flashes.json (#7659928987).
    if (stormFlashCue && Number.isFinite(stormFlashCue.localT)) {
      if (prevStormLocalT !== null && stormFlashCue.localT < prevStormLocalT - 0.25) {
        firedThunder.clear();
      }
      prevStormLocalT = stormFlashCue.localT;
      if (playing && Number.isInteger(stormFlashCue.index) && stormFlashCue.index >= 0 && !firedThunder.has(stormFlashCue.index)) {
        firedThunder.add(stormFlashCue.index);
        playThunder(stormFlashCue.strength, stormFlashCue.kind);
      }
    } else if (!look || lookWeight(look, LOOK.STORM) < 0.02) {
      if (prevStormLocalT !== null) {
        prevStormLocalT = null;
        firedThunder.clear();
      }
    }

    // Finale sips and drips, scrub-safe: only forward crossings in normal playback fire.
    const finaleT = finaleCue?.cues && Number.isFinite(finaleCue.localT) ? finaleCue.localT : null;
    if (playing && finaleT !== null) {
      for (const e of finaleEventsBetween(finaleCue.cues, prevFinaleT, finaleT)) {
        if (shots.has('finale-lap')) { // owner: a tortoise drinks by lapping, not slurping: one lapping run from the first sip
          if (e.id === 'sip0') playSample('finale-lap', { dur: FINALE_SND.lapDur, fadeOut: FINALE_SND.lapOut });
        } else if (e.kind === 'sip') playSip(); else playDrip(e.k);
      }
    }
    if (playing && finaleT !== null) {
      const c = finaleCue.cues;
      for (const at of c.landings || []) if (cueCrossed(at - FINALE_SND.splashLead, prevFinaleT, finaleT)) playSample('finale-splash');
      if (Number.isFinite(c.lights) && cueCrossed(c.lights - FINALE_SND.lightsLead, prevFinaleT, finaleT)) {
        playSample('finale-lights');
        // The shimmer follows the lights from the lantern until they reach the cathedral top (owner), fading into the bell.
        const until = Number.isFinite(c.arrive) ? c.arrive : c.lights + 7.6;
        playSample('finale-trail', { fadeIn: FINALE_SND.trailIn, dur: Math.max(2, until - c.lights), fadeOut: FINALE_SND.trailOut });
      }
      if (Number.isFinite(c.arrive) && cueCrossed(c.arrive, prevFinaleT, finaleT) && !playSample('finale-bell', { fadeOut: 2 })) playCathedralBell();
    }
    prevFinaleT = finaleT;
    const stormT = stormCue && Number.isFinite(stormCue.localT) ? stormCue.localT : null;
    if (playing && stormT !== null && Number.isFinite(stormCue.disperse) && cueCrossed(stormCue.disperse - STORM_SND.disperseLead, prevStormSndT, stormT)) playSample('storm-disperse');
    prevStormSndT = stormT;

    // Lush's reveal flash (ending A): one big thunder on the plate's own flash_t, scrub-safe like the Finale cues.
    const lushT = lushFlashCue && Number.isFinite(lushFlashCue.localT) ? lushFlashCue.localT : null;
    if (playing && lushT !== null && cueCrossed(lushFlashCue.at, prevLushFlashT, lushT)) playThunder(1.0, 'big');
    prevLushFlashT = lushT;

    if (!graphBuilt || !ctx) return;
    const now = ctx.currentTime;

    // Crossfade the 6 per-world ambience beds with lookWeight(look, id).
    for (const id of ALL_LOOKS) {
      const b = beds.get(id);
      if (!b) continue;
      let w = look ? lookWeight(look, id) : (id === LOOK.PENCIL ? 1 : 0);
      if (id === LOOK.LUSH) w *= smoothstep(0, LUSH_FADE_IN_SEC, t);
      if (id === LOOK.STORM && stormCue && Number.isFinite(stormCue.localT)) w *= 1 - smoothstep(STORM_SND.fade0, STORM_SND.fade1, stormCue.localT);
      if (Math.abs(w - b.last) > 0.002 || (w < 0.001 && b.last !== 0)) {
        const target = w < 0.001 ? 0 : w;
        b.gain.gain.setTargetAtTime(target, now, 0.08);
        b.last = target;
      }
    }

    // Soft finale major-9th swell (ARRIVE -> arrive + 25) + single bronze cathedral bell toll at spire awakening.
    if (t < arrive) bellTolled = false;
    else if (playing && !bellTolled && !finaleCue && t >= arrive + 10.5) {
      bellTolled = true;
      playCathedralBell();
    }
    if (swell) {
      const span = Math.max(1, duration - arrive);
      const u = clamp01((t - arrive) / span);
      const env = t > arrive ? smoothstep(0, 0.28, u) * (1 - smoothstep(0.74, 1.0, u)) : 0;
      const hush = finaleT !== null ? finaleHush(finaleCue.cues, finaleT) : 1;
      const target = env < 0.001 || finaleCue ? 0 : env * 0.18 * hush; // the plated Finale carries its own sound (owner pick 1b)
      if (Math.abs(target - swell.last) > 0.002 || (target === 0 && swell.last !== 0)) {
        swell.gain.gain.setTargetAtTime(target, now, 0.15);
        swell.filter.frequency.setTargetAtTime(580 + env * 380, now, 0.2);
        swell.last = target;
      }
    }

    // Sparse ambient accents (only when audible and running).
    if (readyForSound() && look) {
      const stepDt = Math.min(Math.max(dt, 0), 0.1);
      const wLush = lookWeight(look, LOOK.LUSH);
      if (wLush > 0.2) {
        rustleT += stepDt;
        rustleKick *= Math.exp(-stepDt / 0.55);
        if (rustle) {
          const g = Math.min(1, Math.max(0, 0.5 + 0.5 * Math.sin(0.62 * rustleT) + 0.25 * Math.sin(1.13 * rustleT + 1.7)));
          rustle.gain.setTargetAtTime(0.25 + 1.75 * g * g + 0.8 * rustleKick, ctx.currentTime, 0.12);
        }
        // Owner 2026-12-22: no random snaps/creaks or synth chirps over the walk; the recorded bed carries the birds.
        // The synth chirps stay only as the fallback while the bed has not decoded.
        nextBirdIn -= stepDt * wLush;
        if (!shots.size && t > LUSH_FADE_IN_SEC && nextBirdIn <= 0) {
          playBirdChirp();
          nextBirdIn = 2.2 + Math.random() * 2.6;
        }
      }
      const wStorm = lookWeight(look, LOOK.STORM);
      if (wStorm > 0.2) {
        nextShimmerIn -= stepDt * wStorm;
        if (nextShimmerIn <= 0 && !beds.get(LOOK.STORM)?.recorded) {
          playColdShimmer();
          nextShimmerIn = 1.9 + Math.random() * 2.2;
        }
      }
    }
  }

  function setDucking(active) {
    if (disposed) return false;
    ducked = !!active;
    if (ctx && duckGain) {
      try {
        duckGain.gain.setTargetAtTime(ducked ? DUCK_GAIN : 1, ctx.currentTime, ducked ? 0.08 : 0.22);
      } catch { /* ignore */ }
    }
    return ducked;
  }

  function isDucked() {
    return ducked;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    ducked = false;
    unhookResume?.();
    unhookResume = null;
    for (const s of sources) {
      try { s.stop(); } catch { /* ignore */ }
    }
    for (const n of nodes) {
      try { n.disconnect(); } catch { /* ignore */ }
    }
    try { master?.disconnect(); } catch { /* ignore */ }
    sources.length = 0;
    nodes.length = 0;
    beds.clear();
    swell = null;
    duckGain = null;
    master = null;
    bus = null;
    noiseBuf = null;
    graphBuilt = false;
    // Intentionally leave shared window.__sfAudio open for subsequent Stage mounts.
  }

  return { unlock, setMuted, isMuted, toggleMute, setDucking, isDucked, setSilence, isSilenced, update, playTouch, playBrushChime, playLantern, playRustle, playPurr, playEruption, playFootstep, playThunder, playCathedralBell, dispose };
}
