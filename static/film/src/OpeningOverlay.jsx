import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OPENING_PHASE } from './film/opening';
import {
  WALK_CARD_PX,
  WALK_CARD_SYNC_DRIFT_MS,
  WALK_CARD_URL,
  buildWalkCardKeyframes,
  walkCardSyncTimeMs,
  walkCardTransform,
} from './film/walkCard';
import { holdGltfParse, releaseGltfParse } from './film/gltf';

// Task 24(2)-(9): Ultra-lightweight opening & ending overlay.
// - Zero rAF loops and zero duplicate image decodes during LOADING so cold load stays fast (~11-12s); the walk card
//   is re-projected per presented video frame (requestVideoFrameCallback), not per display frame.
// - Plays the full walk v3 video (video/walkin.mp4), falling back to the quiet CSS gallery wall if it fails.
// - During READY, draws a crisp CSS-animated calibration hexagon reticle + "touch" over the 3D painting object.
// - During ENDING, renders the 1.5s blackout curtain, subtle museum vignette, and legible 14px annotation-style
//   "replay film" / "explore cathedral" buttons as the viewer's right hand lifts off the canvas.

const HEX_POINTS = '28,8 45.3,18 45.3,38 28,48 10.7,38 10.7,18';

// Walk v3: full 17 s walkin.mp4 (footsteps in its audio, follows the app mute) with the live sprint label drawn
// into the blank wall card via a compositor-driven WAAPI steps(1, end) animation re-synced from the video clock.
function WalkVideo({ label, muted, started, onEnded, onFailed }) {
  const videoRef = useRef(null);
  const cardRef = useRef(null);
  const [buffering, setBuffering] = useState(false);

  // Let the video start cleanly: the stage's GLBs download but don't parse until the walk is 1.5 s in.
  useLayoutEffect(() => {
    const v = videoRef.current;
    if (!started) { setBuffering(false); return undefined; } // waiting at the door: load and parse freely
    setBuffering(!v || v.readyState < 3 || v.paused);
    holdGltfParse();
    if (!v) { releaseGltfParse(); return undefined; }
    const check = () => { if (v.currentTime >= 1.5 || v.ended) releaseGltfParse(); };
    const onPlaying = () => setBuffering(false);
    const onWaiting = () => setBuffering(true);
    v.addEventListener('timeupdate', check);
    v.addEventListener('ended', releaseGltfParse);
    v.addEventListener('error', releaseGltfParse);
    v.addEventListener('playing', onPlaying);
    v.addEventListener('canplay', onPlaying);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('stalled', onWaiting);
    return () => {
      v.removeEventListener('timeupdate', check);
      v.removeEventListener('ended', releaseGltfParse);
      v.removeEventListener('error', releaseGltfParse);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('canplay', onPlaying);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('stalled', onWaiting);
      releaseGltfParse();
    };
  }, [started]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = muted;
    if (started && v.paused && !v.ended) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
  }, [muted, started]);

  useEffect(() => {
    const v = videoRef.current, card = cardRef.current;
    if (!v || !card) return undefined;
    let data = null, track = null, anim = null, ro = null;
    let lastW = 0, lastH = 0, synced = false, rvfc = 0, raf = 0, dead = false;

    const placeStyle = (t) => {
      const m = data && walkCardTransform(data, t, v.clientWidth, v.clientHeight);
      card.style.opacity = m ? '1' : '0';
      if (m) card.style.transform = `matrix3d(${m.join(',')})`;
    };

    const syncAnim = (mediaTime, force = false) => {
      if (!anim || !track) return;
      const targetMs = walkCardSyncTimeMs(mediaTime, track.durationMs, track.fps);
      const rate = v.playbackRate || 1;
      if (anim.playbackRate !== rate) anim.playbackRate = rate;
      // play() can resolve seconds before the first frame moves: never let the words leave without the picture
      const shouldRun = !v.paused && !v.ended && v.readyState >= 2 && v.currentTime > 0;
      if (shouldRun && anim.playState !== 'running') anim.play();
      else if (!shouldRun && anim.playState === 'running') anim.pause();
      const cur = Number(anim.currentTime);
      if (force || !synced || !Number.isFinite(cur) || Math.abs(cur - targetMs) > WALK_CARD_SYNC_DRIFT_MS) {
        anim.currentTime = targetMs;
        synced = true;
      }
    };

    const rebuildAnim = () => {
      if (dead || !data) return;
      const w = v.clientWidth, h = v.clientHeight;
      if (!(w > 0) || !(h > 0)) return;
      if (anim && w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      if (typeof card.animate !== 'function') {
        placeStyle(v.currentTime);
        return;
      }
      const nextTrack = buildWalkCardKeyframes(data, w, h);
      if (!nextTrack) return;
      anim?.cancel();
      track = nextTrack;
      synced = false;
      anim = card.animate(track.keyframes, { duration: track.durationMs, fill: 'both', easing: 'linear' });
      syncAnim(v.currentTime, true);
    };

    const onFrame = (_now, meta) => {
      if (dead) return;
      if (v.clientWidth !== lastW || v.clientHeight !== lastH) rebuildAnim();
      if (anim) syncAnim(meta.mediaTime, false);
      else placeStyle(meta.mediaTime);
      rvfc = v.requestVideoFrameCallback(onFrame);
    };

    const onTick = () => {
      if (dead) return;
      if (v.clientWidth !== lastW || v.clientHeight !== lastH) rebuildAnim();
      if (anim) syncAnim(v.currentTime, false);
      else placeStyle(v.currentTime);
      if (!v.paused && !v.ended) raf = requestAnimationFrame(onTick);
    };

    const onPlay = () => {
      rebuildAnim();
      if (anim) syncAnim(v.currentTime, true);
      else placeStyle(v.currentTime);
      if (!v.requestVideoFrameCallback && data && !raf) onTick();
    };
    const onPauseOrWait = () => {
      if (anim && track) {
        anim.pause();
        anim.currentTime = walkCardSyncTimeMs(v.currentTime, track.durationMs, track.fps);
        synced = true;
      }
    };
    const onSeeked = () => {
      if (anim) syncAnim(v.currentTime, true);
      else placeStyle(v.currentTime);
    };
    const onRateChange = () => {
      if (anim) anim.playbackRate = v.playbackRate || 1;
    };
    const onEnded = () => {
      if (anim && track) {
        anim.pause();
        anim.currentTime = track.durationMs;
        synced = true;
      }
    };
    const onLoadedMetadata = () => rebuildAnim();
    const onResize = () => {
      if (typeof card.animate === 'function') rebuildAnim();
      else placeStyle(v.currentTime);
    };

    v.addEventListener('play', onPlay);
    v.addEventListener('playing', onPlay);
    v.addEventListener('pause', onPauseOrWait);
    v.addEventListener('waiting', onPauseOrWait);
    v.addEventListener('stalled', onPauseOrWait);
    v.addEventListener('seeked', onSeeked);
    v.addEventListener('ratechange', onRateChange);
    v.addEventListener('ended', onEnded);
    v.addEventListener('loadedmetadata', onLoadedMetadata);
    window.addEventListener('resize', onResize);
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(v);
    }

    fetch(WALK_CARD_URL).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (dead || !d) return;
      data = d;
      rebuildAnim();
      if (v.requestVideoFrameCallback) rvfc = v.requestVideoFrameCallback(onFrame);
      else if (!v.paused && !v.ended) onTick();
    }).catch(() => {});

    return () => {
      dead = true;
      anim?.cancel();
      ro?.disconnect();
      if (rvfc) v.cancelVideoFrameCallback?.(rvfc);
      cancelAnimationFrame(raf);
      v.removeEventListener('play', onPlay);
      v.removeEventListener('playing', onPlay);
      v.removeEventListener('pause', onPauseOrWait);
      v.removeEventListener('waiting', onPauseOrWait);
      v.removeEventListener('stalled', onPauseOrWait);
      v.removeEventListener('seeked', onSeeked);
      v.removeEventListener('ratechange', onRateChange);
      v.removeEventListener('ended', onEnded);
      v.removeEventListener('loadedmetadata', onLoadedMetadata);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return (
    <>
      <video
        ref={videoRef}
        src="video/walkin.mp4"
        poster="video/walkin.jpg"
        muted
        playsInline
        preload="auto"
        onEnded={onEnded}
        onError={onFailed}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
      />
      <div
        ref={cardRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: WALK_CARD_PX.w,
          height: WALK_CARD_PX.h,
          boxSizing: 'border-box',
          padding: '58px 54px 48px',
          transformOrigin: '0 0',
          opacity: 0,
          willChange: 'transform, opacity',
          pointerEvents: 'none',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          color: '#1d1a17',
          mixBlendMode: 'multiply', // takes the rendered card's light falloff instead of reading as a pasted sticker
          fontFamily: "'Helvetica Neue', Arial, sans-serif",
        }}
      >
        {label && (
          <>
            <div style={{ fontSize: 40, fontWeight: 700, lineHeight: 1.1 }}>{label.title}</div>
            {label.dates && <div style={{ fontSize: 25, opacity: 0.8 }}>{label.dates}</div>}
            {label.goal && (
              <div style={{ fontSize: 26, fontStyle: 'italic', lineHeight: 1.3, marginTop: 10, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical' }}>
                {label.goal}
              </div>
            )}
            {label.counts && <div style={{ fontSize: 23, marginTop: 'auto', opacity: 0.85 }}>{label.counts}</div>}
          </>
        )}
      </div>
      {started && buffering && (
        <div
          data-sf-walk-loading="true"
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 22,
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
            fontSize: 12,
            letterSpacing: '0.1em',
            color: '#fffaf0',
            WebkitTextStroke: '2.2px rgba(14, 12, 10, 0.90)',
            paintOrder: 'stroke fill',
            pointerEvents: 'none',
            zIndex: 8,
          }}
        >
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ffd479', animation: 'sfEnterBreath 1.2s ease-in-out infinite' }} />
          preparing the worlds...
        </div>
      )}
    </>
  );
}

export default function OpeningOverlay({
  opening,
  ending = null,
  reticlePos = null,
  onTouchClick,
  onSkip,
  onReplay,
  onExplore,
  onWalkEnded,
  onEnter,
  walkLabel = null,
  muted = true,
  suppressWalk = false,
}) {
  const [videoFailed, setVideoFailed] = useState(false);
  const waiting = Boolean(opening?.showEnter);
  useEffect(() => {
    if (!waiting) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault(); e.stopImmediatePropagation();
      onEnter?.();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [waiting, onEnter]);

  const showOpeningLayer = opening && !opening.isLive;
  const showEndingLayer = ending && ending.active;
  if (!showOpeningLayer && !showEndingLayer) return null;

  const isReady = Boolean(showOpeningLayer && opening.phase === OPENING_PHASE.READY);
  const rx = reticlePos ? `${(reticlePos.u * 100).toFixed(2)}%` : '52.5%';
  const ry = reticlePos ? `${(reticlePos.v * 100).toFixed(2)}%` : '53.5%';

  const handleClick = (e) => {
    if (!isReady) return;
    onTouchClick?.(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
  };

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 6,
        pointerEvents: isReady ? 'auto' : 'none',
        cursor: isReady ? 'pointer' : 'default',
      }}
      onClick={handleClick}
    >
      <style>{`
        @keyframes sfEnterBreath { 0%, 100% { opacity: 0.62; } 50% { opacity: 1; } }
        @keyframes sfReticlePulse {
          0%, 100% { transform: translate(-50%, -50%) scale(0.96); opacity: 0.84; }
          50% { transform: translate(-50%, -50%) scale(1.10); opacity: 1; }
        }
        @keyframes sfRingExpand {
          0% { transform: translate(-50%, -50%) scale(0.75); opacity: 0.55; }
          100% { transform: translate(-50%, -50%) scale(1.65); opacity: 0; }
        }
      `}</style>

      {/* LOADING: zero-rAF static gallery backdrop (or drop-in Task 23 walkin.mp4 decoded off main thread) */}
      {showOpeningLayer && opening.showLoading && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'radial-gradient(ellipse at 50% 42%, #28231e 0%, #141210 56%, #070605 100%)',
            overflow: 'hidden',
          }}
        >
          {!videoFailed && !suppressWalk && (
            <WalkVideo
              label={walkLabel}
              muted={muted}
              started={!waiting}
              onEnded={() => onWalkEnded?.(true)}
              onFailed={() => { setVideoFailed(true); onWalkEnded?.(false); }}
            />
          )}
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(6, 5, 4, 0.72)', opacity: waiting ? 1 : 0, transition: 'opacity 1.6s ease-out', pointerEvents: 'none' }} />
          {(waiting || (!suppressWalk && opening.walkPending)) && (
            <button
              type="button"
              aria-label="Enter the gallery"
              onClick={(e) => { e.stopPropagation(); onEnter?.(); }}
              style={{
                position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none', background: 'none', cursor: 'pointer', outline: 'none',
                pointerEvents: waiting ? 'auto' : 'none', opacity: waiting ? 1 : 0, transition: 'opacity 0.7s ease-out',
                color: '#f6ecd8', fontFamily: "Georgia, 'Times New Roman', serif", fontWeight: 400, fontSize: 'clamp(22px, 2.5vw, 34px)', letterSpacing: '0.34em', textIndent: '0.34em',
              }}
            >
              <span style={{ position: 'absolute', left: 0, right: 0, bottom: 'calc(env(safe-area-inset-bottom, 0px) + 5.5vh)', animation: 'sfEnterBreath 3.6s ease-in-out infinite' }}>enter</span>
            </button>
          )}
          {!opening.walkPending && !waiting && (
          <div
            style={{
              position: 'absolute',
              left: '50%',
              bottom: 22,
              transform: 'translateX(-50%)',
              fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
              fontSize: 12,
              letterSpacing: '0.1em',
              color: '#fffaf0',
              WebkitTextStroke: '2.2px rgba(14, 12, 10, 0.90)',
              paintOrder: 'stroke fill',
              pointerEvents: 'none',
            }}
          >
            preparing the worlds…
          </div>
          )}
        </div>
      )}

      {/* Subtle museum vignette during Three.js gallery opening & ending */}
      {((showOpeningLayer && opening.inGallery) || (showEndingLayer && ending.inGallery)) && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            background: 'radial-gradient(ellipse at center, rgba(0,0,0,0) 48%, rgba(4,3,2,0.58) 100%)',
          }}
        />
      )}

      {/* READY: crisp CSS-animated calibration hexagon reticle + "touch" projected onto the angled 3D painting */}
      {isReady && (
        <div
          style={{
            position: 'absolute',
            left: rx,
            top: ry,
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: 48,
              height: 48,
              borderRadius: '50%',
              border: '1.2px solid rgba(255, 244, 214, 0.72)',
              animation: 'sfRingExpand 2.2s ease-out infinite',
            }}
          />
          <svg
            width="56"
            height="56"
            viewBox="0 0 56 56"
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              overflow: 'visible',
              animation: 'sfReticlePulse 2.2s ease-in-out infinite',
            }}
          >
            <polygon points={HEX_POINTS} fill="none" stroke="rgba(16, 14, 12, 0.8)" strokeWidth="3.4" />
            <polygon points={HEX_POINTS} fill="none" stroke="#fff7e2" strokeWidth="1.5" />
            <circle cx="28" cy="28" r="2.2" fill="#fff7e2" />
            <polyline points="47,23 68,10 92,10" fill="none" stroke="rgba(16, 14, 12, 0.78)" strokeWidth="3.0" />
            <polyline points="47,23 68,10 92,10" fill="none" stroke="#fff7e2" strokeWidth="1.3" />
            <text
              x="98"
              y="14"
              fill="#fffaf0"
              stroke="rgba(14, 12, 10, 0.9)"
              strokeWidth="2"
              paintOrder="stroke fill"
              fontFamily="ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
              fontSize="13"
              fontWeight="400"
              letterSpacing="0.06em"
            >
              touch
            </text>
          </svg>
        </div>
      )}

      {/* Subtle skip button during opening */}
      {showOpeningLayer && opening.canSkip && !waiting && (
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); onSkip?.(); }}
          style={{
            position: 'absolute',
            right: 16,
            top: 12,
            background: 'none',
            border: 'none',
            padding: '4px 8px',
            cursor: 'pointer',
            pointerEvents: 'auto',
            fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
            fontSize: 12.5,
            fontWeight: 600,
            letterSpacing: '0.06em',
            color: 'rgba(255, 250, 240, 0.92)',
            WebkitTextStroke: '2.2px rgba(14, 14, 14, 0.92)',
            paintOrder: 'stroke fill',
          }}
        >
          {opening.seenBefore ? 'skip · space' : 'skip'}
        </button>
      )}

      {/* Task 20b Ending: 1.5s hard cut to black silence */}
      {showEndingLayer && ending.isBlackout && (
        <div style={{ position: 'absolute', inset: 0, background: '#000', pointerEvents: 'none' }} />
      )}

      {/* Task 24(7) Legible annotation-style ending controls (14px high-contrast white + amber accent + dark halo) */}
      {showEndingLayer && ending.showControls && (
        <div
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 54,
            transform: 'translateX(-50%)',
            display: 'flex',
            gap: 16,
            opacity: ending.uiOpacity,
            transition: 'opacity 320ms ease',
            pointerEvents: ending.uiOpacity > 0.25 ? 'auto' : 'none',
          }}
        >
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onReplay?.(); }}
            style={{
              padding: '10px 22px',
              background: 'rgba(14, 12, 10, 0.88)',
              color: '#ffffff',
              border: '1.5px solid #ffd479',
              borderRadius: 4,
              cursor: 'pointer',
              fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
              fontSize: 14,
              fontWeight: 600,
              letterSpacing: '0.06em',
              textTransform: 'lowercase',
              boxShadow: '0 2px 14px rgba(0, 0, 0, 0.65)',
              WebkitTextStroke: '0.4px rgba(0, 0, 0, 0.6)',
            }}
          >
            replay film
          </button>
        </div>
      )}
    </div>
  );
}
