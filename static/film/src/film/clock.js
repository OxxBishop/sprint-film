// Master clock. The only source of film time; advanced once per frame by the stage.
export function createClock(duration) {
  const c = {
    t: 0, playing: true, rate: 1, duration, ended: false,
    listeners: new Set(),
    tick(dt) {
      if (!c.playing) return;
      c.t = Math.min(c.duration, c.t + Math.min(dt, 0.1) * c.rate);
      if (c.t >= c.duration && !c.ended) { c.ended = true; c.playing = false; c.emit('end'); }
    },
    play() { if (c.t >= c.duration) c.t = 0; c.ended = false; c.playing = true; c.emit('play'); },
    pause() { c.playing = false; c.emit('pause'); },
    seek(t) { c.t = Math.max(0, Math.min(c.duration, t)); c.ended = c.t >= c.duration; c.emit('seek'); },
    on(fn) { c.listeners.add(fn); return () => c.listeners.delete(fn); },
    emit(e) { c.listeners.forEach((fn) => fn(e)); },
  };
  return c;
}
