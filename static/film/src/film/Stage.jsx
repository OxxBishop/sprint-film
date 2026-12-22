import React, { useEffect, useMemo, useRef, useState } from 'react';
import { addAfterEffect, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import CameraControls from 'camera-controls';
import { makeGLTFLoader, sharpenTextures } from './gltf';
import { STYLE, LOOK, stylize } from './style';
import { SMEAR } from './smear';
import { ARRIVE, LUSH_FOGWALL_VOICE_OFFSET_S, LUSH_PLATE_DURATION, OPEN, borders, giantX, lookWeight, sampleCamera, sampleEstablishingShot, sampleLook } from './timeline';
import { pickClearEstablishingPose } from './establishing';
import { buildCathedral, buildGround, buildSky } from './world';
import { buildOcean } from './ocean';
import { buildStylisedOcean } from './stylisedWater';
import { GIANT, loadGiant, placeholderGiant } from './giant';
import { RIDER_VIEW_YAW, seatGiantUnderCamera } from './riderSeat';
import { buildTrackArcLength, sampleHeavyWalk } from './walkHeavy';
import { DRINK_BEATS_URL, drinkEvents, drinkState } from './drink';
import { loadBalcony } from './balcony';
import { loadHands, loadHandsSkin } from './hands';
import { createVideoHandsLayer } from './videoHands';
import { createSound } from './sound';
import { buildFootPuffs, createFootstepTracker, createHeadLookController } from './interact';
import { loadCathedral } from './cathedral';
import { issuePools, partitionSprintIssues, buildBurst, touchHit, classifyPointerGesture, isJiraLandmarkHit } from './touch';
import { rankHeroLushIssues, matchesLushFilter, findNextLushStop } from './lushLens';
import { emptyWorldCaption } from './onboarding';
import { createLegendTracker } from './legend';
import { buildGallery, galleryEndingPose, galleryOpeningPose, galleryPullThroughPose, galleryTouchLeanPose, galleryTouchWorld, worldToPaintingUV } from './gallery';
import { FLOOD_TIMING, OPENING_PHASE, RETICLE_ANCHOR } from './opening';
import { createPaintFlood } from './paintFlood';
import { buildFront } from './front';
import { buildProps } from './props';
import { createLushDioramaLoader, getR32DebugCamera, logDioramaMeshDiagnostics } from './lushDiorama';
import { buildColossalScaleCues } from './scaleCues';
import { buildDust, buildFish, buildShoreGrass, buildWorldAir, buildCathedralAwakening } from './arrival';
import { DEBUG_CAM, LIGHTNING_OFF, RAIN_OFF, PACE_ON, TOON_OFF, WATER_OLD, COLLIDE_OFF, INTERACT_OFF, BUD_BLOOM_OFF, PLATE_MODE, PLATE_SRC, PLATE_TRACK_URL, LOONEY_RIDE_OFF, LEGACY_WORLDS, LEGACY_FINALE, DRINK_FINALE, HANDS_LIVE, FOG_MODE, WALK_HEAVY, on, offList } from './flags';
import { createFramePacer } from './framePacer';
import { createRenderScaleWatchdog } from './renderScale';
import { createStormLightning } from './stormLightning';
import { createStormForegroundRain, evaluateStormFlashes, evaluateStormFlinch, STORM_V12_FLASHES } from './stormRain';
import { createLushFogWall } from './lushFogWall';
import { computeSprintMetrics } from './sprintMetrics';
import { buildLooneySky } from './looneyToon';
import { createCollisionManager } from './collisions';
import { enforceGiantClearOfBalcony, getPodEllipsoid } from './interactCollision';
import { HINTS, classifyHoverTarget, createLanternReactor } from './interactivity';
import { createForestTouch } from './forestTouch';
import { createBudBloomSystem, extractBudPlacementsFromScene, resolveLushBudActive } from './budBloom';
import { createCanyonCrateSystem } from './canyonCrates';
import { createCathedralPaneSystem } from './cathedralPanes';
import { formatCardStatus } from '../worldCardLayout';
import { loadCameraTrack } from './cameraTrack';
import { applyDepthOnlyOcclusion } from './videoPlate';
import { WORLD_PLATE_CONFIGS, RIDER_HIDE_LIVE_LAYERS, createWorldPlateManager, getWorldTimeWindow, resolveWorldPlateConfigs } from './worldPlates';
import { FINALE_HEAD_LIFT_M, applyFinaleViewOffset, applyStormRiderViewOffset, headDropWorldOffset, resolveFinaleCal, sampleFinaleOverlay } from './finaleOverlay';
const RIDER_HIDE_LIVE_LAYERS_SET = new Set(RIDER_HIDE_LIVE_LAYERS);
import {
  collectCompileTargets,
  collectRootTextures,
  compileTargetsChunked,
  defaultYield,
  isAllWorldsPlated,
  runBatched,
  selectWarmRoots,
} from './stageCompile';
import { cueCrossed, finaleCues, plateFootfalls } from './finaleSound';
import { createLooneyRideLayer, isLooneyRideBlockingTouch, mapLooneyLookAround } from './looneyRide';
import { loadLooneyAnchors, computeLooneyAnchorSpots, pickLooneyAnchor } from './looneyAnchors';

CameraControls.install({ THREE });

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const ease = (v) => v * v * (3 - 2 * v);
const tmp = new THREE.Object3D();
const SUN_W = new THREE.Vector3(520, 62, -480), SUN_NDC = new THREE.Vector3(); // matches arrival.js buildSun
const GIANT_FRONT = 45; // the 105-unit giant's front feet, ahead of its centre
const STALLPROF = new URLSearchParams(location.search).has('stallprof');
const BLOOM_TEST = new URLSearchParams(location.search).get('bloomtest') === '1';
// Task 20: Hands ON by default (opt-out only via ?hands=0).
const RAIL_LEAN = 0.45; // m the rider leans toward the rail while looking down at the hands
// Hands against the first balcony's rail; as the eyes rise (k 1 -> 0) they lift, draw back toward the rider, then drop away.
const handsOffRail = (rail, k) => {
  const w = 1 - k, s = (a, b) => ease(clamp01((w - a) / (b - a)));
  return { up: rail.y + 0.215 + 0.07 * s(0, 0.12) - 0.75 * s(0.16, 0.85), fwd: rail.x - 0.90 - RAIL_LEAN * k - 0.62 * s(0.02, 0.40) };
};
const SHOW_HANDS = new URLSearchParams(location.search).get('hands') !== '0';
const HANDS_DBG = new URLSearchParams(location.search).get('handsDbg') === '1';
// Task 20: Opening painting -> eruption -> hands calibration -> tilt-up reveal replaces the old wide shot + swoop;
// the viewer starts right on the cantilever balcony (rw = 1) and pulls back out at ARRIVE + 4 as the giant kneels.
const RIDE_FOV = 44;
const rideWeight = (t) => on('ride') ? (1 - ease(clamp01((t - (ARRIVE + 4)) / 6))) : 0;
const _seat = new THREE.Vector3(), _ahead = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _side = new THREE.Vector3();
const _drinkMouth = new THREE.Vector3();
const _camPos = new THREE.Vector3(), _camTgt = new THREE.Vector3(), _rideTgt = new THREE.Vector3();
const _annV = new THREE.Vector3(), _annBox = new THREE.Box3(), _annInstM = new THREE.Matrix4(), _annWorldM = new THREE.Matrix4();
const _hoverRay = new THREE.Raycaster(), _hoverNdc = new THREE.Vector2(), _hoverRoots = [], _cssRect = { width: 1280, height: 720 };
const HOVER_INTERVAL_MS = 125; // ~8 Hz hover raycast against touchRoots only

function computeHitBboxCorners(hit, worldGround) {
  const p = hit.point;
  let b = _annBox;
  if (hit.object === worldGround) {
    b.set(new THREE.Vector3(p.x - 3.5, p.y - 1.5, p.z - 3.5), new THREE.Vector3(p.x + 3.5, p.y + 3.5, p.z + 3.5));
  } else if (hit.object.isInstancedMesh && hit.instanceId != null && hit.object.geometry) {
    if (!hit.object.geometry.boundingBox) hit.object.geometry.computeBoundingBox();
    hit.object.getMatrixAt(hit.instanceId, _annInstM);
    _annWorldM.multiplyMatrices(hit.object.matrixWorld, _annInstM);
    b.copy(hit.object.geometry.boundingBox).applyMatrix4(_annWorldM);
  } else {
    b.setFromObject(hit.object);
  }
  const sz = b.getSize(_annV);
  if (!Number.isFinite(sz.x) || sz.x > 26 || sz.y > 26 || sz.z > 26 || (sz.x < 0.2 && sz.y < 0.2 && sz.z < 0.2)) {
    const pad = 5.0;
    b.min.set(Math.max(b.min.x, p.x - pad), Math.max(b.min.y, p.y - pad), Math.max(b.min.z, p.z - pad));
    b.max.set(Math.min(b.max.x, p.x + pad), Math.min(b.max.y, p.y + pad), Math.min(b.max.z, p.z + pad));
    if (b.isEmpty()) b.set(new THREE.Vector3(p.x - 3.5, p.y - 3.5, p.z - 3.5), new THREE.Vector3(p.x + 3.5, p.y + 3.5, p.z + 3.5));
  }
  const { min, max } = b;
  return [
    new THREE.Vector3(min.x, min.y, min.z), new THREE.Vector3(max.x, min.y, min.z),
    new THREE.Vector3(min.x, max.y, min.z), new THREE.Vector3(max.x, max.y, min.z),
    new THREE.Vector3(min.x, min.y, max.z), new THREE.Vector3(max.x, min.y, max.z),
    new THREE.Vector3(min.x, max.y, max.z), new THREE.Vector3(max.x, max.y, max.z),
  ];
}

function pickRelatedSpots(hitPoint, related, anchors, candles) {
  if (!related?.length) return [];
  const used = [];
  const spots = [];
  const tooClose = (v) => v.distanceTo(hitPoint) < 6 || used.some((u) => u.distanceTo(v) < 7);
  for (let i = 0; i < related.length; i++) {
    const { issue } = related[i];
    let pos = null;
    const candle = candles?.find((c) => c.issue?.key === issue.key);
    if (candle) {
      const cv = new THREE.Vector3(candle.x, 3.2, candle.z);
      if (cv.distanceTo(hitPoint) <= 150 && !tooClose(cv)) pos = cv;
    }
    if (!pos && anchors?.length) {
      let best = null, bestD = Infinity;
      for (let a = 0; a < anchors.length; a++) {
        const av = new THREE.Vector3(anchors[a][0], anchors[a][1], anchors[a][2]);
        const d = av.distanceTo(hitPoint);
        if (d >= 8 && d <= 145 && d < bestD && !tooClose(av)) { best = av; bestD = d; }
      }
      if (best) pos = best;
    }
    if (!pos) {
      const ang = (i * 2.15 + 0.65);
      const rad = 14 + i * 7;
      pos = new THREE.Vector3(
        hitPoint.x + Math.cos(ang) * rad,
        Math.max(2, hitPoint.y + 3 + (i % 2) * 5),
        hitPoint.z + Math.sin(ang) * rad * 0.75,
      );
    }
    used.push(pos);
    spots.push({ key: issue.key, worldPos: pos });
  }
  return spots;
}

const _tagV = new THREE.Vector3();

function projectToScreen(v, camera, w, h) {
  _annV.copy(v).project(camera);
  return { x: (_annV.x * 0.5 + 0.5) * w, y: (-_annV.y * 0.5 + 0.5) * h, visible: _annV.z >= -1 && _annV.z <= 1 };
}

// The film's 3D stage. Reads film time from the master clock every frame; owns no time itself.
const FINALE_SHOT_AT = 25.9; // s into finale_cut: last full look before fade_t 26.3

export default function Stage({ onFinaleShot = null, tl, clock, mode, quality, renderScaleLocked = false, onAutoDpr = null, onHover, onPick, onTouch, report, onReady, muted = true, onMuteChange, annotationBridge, touchedAt = null, voice = null, soundDuckRef = null, soundApiRef = null, galleryApiRef = null, onReticlePos = null, openingRef = null, onOpeningSnap = null, endingRef = null, onEndingSnap = null, onPhaseLegend = null, onHintChange = null, onPlateHoldChange = null, plateApiRef = null, onLooneyRideChange = null, lushFilter = null, lushApiRef = null }) {
  const { gl, camera, scene } = useThree();
  const scaleWatchdog = useMemo(() => createRenderScaleWatchdog({
    windowMs: 3000,
    thresholdMs: 45,
    minSamples: 10,
    locked: renderScaleLocked,
  }), []);
  useEffect(() => { scaleWatchdog.setLocked(renderScaleLocked); }, [scaleWatchdog, renderScaleLocked]);
  useEffect(() => {
    window.__sfRenderInfo = () => {
      const rect = gl.domElement.getBoundingClientRect();
      return {
        dpr: gl.getPixelRatio(),
        width: gl.domElement.width,
        height: gl.domElement.height,
        cssWidth: Math.round(rect.width),
        cssHeight: Math.round(rect.height),
      };
    };
    return () => { delete window.__sfRenderInfo; };
  }, [gl]);
  const advance = useThree((s) => s.advance);
  const setFrameloop = useThree((s) => s.setFrameloop);
  const pacer = useMemo(() => createFramePacer({ enabled: quality.tier <= 1 && PACE_ON && !PLATE_MODE }), [quality.tier]);
  const debugCam = useMemo(() => getR32DebugCamera(DEBUG_CAM), []);
  const debugDiagLoggedRef = useRef(false);
  useEffect(() => { gl.localClippingEnabled = true; }, [gl]);
  const paceRafRef = useRef(0);
  useEffect(() => () => {
    if (paceRafRef.current) {
      cancelAnimationFrame(paceRafRef.current);
      paceRafRef.current = 0;
    }
  }, []);
  const world = useMemo(() => {
    const w = {
      cathedral: buildCathedral(), ground: buildGround(tl.trail), ocean: WATER_OLD ? buildOcean() : buildStylisedOcean(), sky: buildSky(),
      dust: buildDust(), fish: buildFish(), grass: buildShoreGrass(), front: buildFront(),
      hemi: new THREE.HemisphereLight('#fff6e8', '#b89a7a', 1.7), sun: new THREE.DirectionalLight('#fff0d8', 2.0),
    };
    w.sun.position.set(-20, 30, 30);
    w.grass.userData.noTouch = true;
    w.grass.raycast = () => {};
    return w;
  }, [tl]);

  // Outlines are the most expensive extra; low tiers drop them.
  // The giant starts as the placeholder and swaps to the real model once its GLB loads.
  const [giant, setGiant] = useState(placeholderGiant);
  const loadedGiant = useRef(null); // the warm-up runs from the first render's closure, where `giant` is still the placeholder
  const ready = useRef(false);
  const alive = useRef(true);
  const perfObs = useRef(null);
  const rafs = useRef(new Set());
  const scheduleRaf = (fn) => {
    const id = requestAnimationFrame(() => {
      rafs.current.delete(id);
      if (alive.current) fn();
    });
    rafs.current.add(id);
    return id;
  };
  const pending = useRef(3); // giant + cathedral + landscapes; film holds on frame 0 until all settle
  // Compile every shader before frame 0, without blocking the page (KHR_parallel_shader_compile when
  // available): a slow driver compile shows as a longer load, never as a frozen tab.
  const settle = () => {
    if (!alive.current) return;
    if (--pending.current !== 0) return;
    compileWhenWalkDone();
  };
  // The walk-in video plays while the stage loads. Compiling every shader under it starved the video on weak GPUs
  // (HD 520: 101/384 walk frames presented, 9-29 s stalls, #7773954931 item 4, #7877489982), so the compile waits
  // for the walk; the opening already holds on "preparing the worlds" until the stage is ready.
  const compileWhenWalkDone = () => {
    if (!alive.current) return;
    if (openingRef?.current?.getState?.().walkPending) { setTimeout(compileWhenWalkDone, 200); return; }
    compileStage();
  };
  const compileStage = () => {
    const t0 = performance.now();
    // ?compileprof=1: compile each material on its own and time it, to find the programs that stall
    // the Direct3D shader compiler. Results go to window.__sfCompile and the console.
    if (new URLSearchParams(location.search).get('compileprof')) {
      const seen = new Map(), objs = [];
      scene.traverse((o) => { if ((o.isMesh || o.isPoints) && o.material) objs.push(o); }); // collect first: re-parenting mid-traverse skips objects
      objs.forEach((o) => {
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        if (seen.has(m.customProgramCacheKey?.() + m.type + (m.fragmentShader || '').length)) return;
        if (seen.has(m)) return;
        const solo = new THREE.Scene(); const parent = o.parent; solo.add(o);
        const a = performance.now(); gl.compile(solo, camera);
        const ctx = gl.getContext(); gl.info.programs.forEach((p) => ctx.getProgramParameter(p.program, ctx.LINK_STATUS)); // force the driver to finish
        seen.set(m, { name: `${o.type}:${o.name || m.type}:${m.name || ''}`, ms: Math.round(performance.now() - a) });
        parent?.add(o);
      });
      const list = [...seen.values()].sort((x, y) => y.ms - x.ms);
      window.__sfCompile = list; console.log('[compileprof]', JSON.stringify(list));
    }
    const done = () => {
      if (!alive.current) return;
      (gl.info.programs || []).forEach((p) => stall.current.seen.add(p));
      stall.current.last = stall.current.readyAt = performance.now();
      ready.current = true;
      if (STALLPROF && window.PerformanceObserver) {
        try {
          const obs = new PerformanceObserver((l) => {
            (window.__sfLong = window.__sfLong || []).push(...l.getEntries().map((e) => ({ at: Math.round(e.startTime), ms: Math.round(e.duration), name: e.name, src: e.attribution?.[0]?.containerSrc || e.attribution?.[0]?.name || '' })));
          });
          obs.observe({ type: 'longtask', buffered: true });
          perfObs.current = obs;
        } catch (e) { /* no longtask API */ }
      }
      onReady?.();
      const wt = window.__sfWarmTimings;
      const total = wt ? wt.totalMs : Math.round(performance.now() - t0);
      window.__sfReady = total;
      const detail = wt
        ? `shaders ready in ${wt.totalMs} ms (maxSlice ${wt.maxSliceMs} ms, g=${wt.galleryCompileMs} f=${wt.filmCompileMs} tex=${wt.texturesMs} draw=${wt.warmRenderMs}, ${wt.galleryMeshes}+${wt.filmMeshes} meshes, plated=${wt.allPlated ? 1 : 0})`
        : `shaders ready in ${total} ms`;
      report('compile', true, detail);
    };

    // Compiling under the walk-in video starves it: if the viewer clicks "enter" mid-way, the rest waits for the walk.
    const yieldForWalk = async () => {
      await defaultYield();
      while (alive.current && openingRef?.current?.getState?.().walkPending) await new Promise((r) => { setTimeout(r, 200); });
    };
    const isDescendantOf = (obj, ancestor) => {
      if (!ancestor) return false;
      let cur = obj;
      while (cur) {
        if (cur === ancestor) return true;
        cur = cur.parent;
      }
      return false;
    };
    const isHiddenLushVisual = (obj) => {
      const lushObj = lushDiorama?.object || null;
      if (!PLATE_MODE || !lushObj) return false;
      if (!isDescendantOf(obj, lushObj)) return false;
      return !obj.userData?.isDepthOccluder && obj !== lushObj;
    };
    const compileOne = (target, rt) => {
      const prev = gl.getRenderTarget();
      if (rt) gl.setRenderTarget(rt);
      const p = gl.compileAsync
        ? gl.compileAsync(target, camera, scene)
        : Promise.resolve(gl.compile(target, camera, scene));
      gl.setRenderTarget(prev);
      return p;
    };

    // Every material/shadow variant the hands (and skinned plate occluders) switch to later: compile them now, so the touch,
    // the melt and the eyes opening never hitch on a shader link (owner: "why's the melt stuttery", 2026-12-22).
    const warmVariants = async (roots, rt) => {
      const jobs = [];
      for (const root of roots) root?.traverse?.((o) => {
        if (!o.isMesh) return;
        const occluder = o.material?.name === 'plate_col_depth_occluder';
        if (!o.isSkinnedMesh && !o.userData.galleryMat && !occluder) return;
        const mats = [...new Set([o.material, o.userData.galleryMat, o.userData.stylizedMat].filter(Boolean))];
        for (const m of mats) for (const rs of [false, true]) jobs.push([o, m, rs]);
      });
      for (const [o, m, rs] of jobs) {
        if (!alive.current) return;
        const pm = o.material, pv = o.visible, pr = o.receiveShadow;
        o.material = m; o.visible = true; o.receiveShadow = rs;
        let a = o.parent; const hidden = []; while (a) { if (!a.visible) { hidden.push(a); a.visible = true; } a = a.parent; }
        try { await compileOne(o, rt); } catch { /* best effort */ }
        for (const h of hidden) h.visible = false;
        o.material = pm; o.visible = pv; o.receiveShadow = pr;
      }
    };

    (async () => {
      const allPlated = isAllWorldsPlated({
        plateMode: PLATE_MODE,
        debugCam,
        looks: tl?.looks,
        plateConfigs: WORLD_PLATE_CONFIGS,
      });
      const timings = {
        allPlated,
        galleryMeshes: 0,
        filmMeshes: 0,
        textureCount: 0,
        galleryCompileMs: 0,
        preloadMs: 0,
        texturesMs: 0,
        filmCompileMs: 0,
        estPickMs: 0,
        warmRenderMs: 0,
        advanceMs: 0,
        totalMs: 0,
        maxSliceMs: 0,
      };
      const trackSlice = (ms) => {
        if (ms > timings.maxSliceMs) timings.maxSliceMs = Math.round(ms);
      };

      // Phase 0: Preload fruit_bloom.glb + rain atlases before compiling/warming.
      // In PLATE_MODE legacy textures/ground/* were retired in the bundle trim, so skip ground PBR preload.
      const tPreload = performance.now();
      const preloadGround = !PLATE_MODE && world.ground.userData.preloadLooks
        ? world.ground.userData.preloadLooks([LOOK.LUSH, LOOK.STORM], gl)
        : Promise.resolve();
      const preloadBud = budBloom.readyPromise
        ? Promise.race([budBloom.readyPromise, new Promise((res) => setTimeout(res, 3000))])
        : Promise.resolve();
      const preloadRain = stormRain.enabled && stormRain.loadAtlases
        ? Promise.race([stormRain.loadAtlases(), new Promise((res) => setTimeout(res, 2500))])
        : Promise.resolve();
      await Promise.all([preloadGround, preloadBud, preloadRain]).catch(() => {});
      timings.preloadMs = Math.round(performance.now() - tPreload);
      if (!alive.current) return;

      const filmCandidates = [
        plateManager?.object,
        (loadedGiant.current || giant)?.object,
        flood?.object,
        balconyRef.current?.object,
        handsRef.current?.object,
        SHOW_HANDS ? videoHands.object : null,
        budBloom.enabled && on('props') ? budBloom.object : null,
        forest.object,
        lushDiorama?.object,
        stormRain.enabled ? stormRain.object : null,
        lushFogWall.enabled ? lushFogWall.object : null,
        burst,
      ];
      const { galleryRoots, filmRoots } = selectWarmRoots({
        allPlated,
        gallery: gallery.object,
        hands: handsRef.current?.object,
        filmRoots: filmCandidates,
        sceneChildren: scene.children,
      });

      const prevHandsVis = handsRef.current?.object?.visible ?? false;
      const rt = (on('post') && !PLATE_MODE) ? new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }) : null;

      // Phase 1: Gallery lighting compile (NUM_SPOT_LIGHTS = 1). Await completion before turning gallery off
      // so hands finish compiling their gallery variant before Pass 3 compiles the film variant.
      gallery.setActive(true, { shimmerAmt: 0.4, burstAmt: 0.4, rippleAmt: 0.4, dissolveAmt: 0.1, time: 0.5, resY: 720 });
      if (handsRef.current?.object) handsRef.current.object.visible = true;
      const tGallery = performance.now();
      const galleryTargets = collectCompileTargets(galleryRoots);
      timings.galleryMeshes = galleryTargets.length;
      await compileTargetsChunked(galleryTargets, (mesh) => compileOne(mesh, rt), {
        isAlive: () => alive.current,
        yieldFn: yieldForWalk,
        onSlice: trackSlice,
      });
      await warmVariants([handsRef.current?.object, ...scene.children], rt); // the balcony rig is drawn under the gallery light at the touch
      timings.galleryCompileMs = Math.round(performance.now() - tGallery);
      if (!alive.current) {
        rt?.dispose();
        gallery.setActive(false);
        if (handsRef.current?.object) handsRef.current.object.visible = prevHandsVis;
        return;
      }

      // Phase 2: Chunked texture upload across active roots only.
      if (typeof gl.initTexture === 'function') {
        const tTex = performance.now();
        const textures = collectRootTextures([...galleryRoots, ...filmRoots], { exclude: isHiddenLushVisual });
        if (lookDownRef.current.still?.tex.image) textures.push(lookDownRef.current.still.tex);
        timings.textureCount = textures.length;
        await runBatched(textures, 4, (tex) => {
          try { gl.initTexture(tex); } catch (e) { /* skip unready async texture */ }
        }, { isAlive: () => alive.current, yieldFn: yieldForWalk, onSlice: trackSlice });
        timings.texturesMs = Math.round(performance.now() - tTex);
        if (!alive.current) {
          rt?.dispose();
          gallery.setActive(false);
          if (handsRef.current?.object) handsRef.current.object.visible = prevHandsVis;
          return;
        }
      }

      // Phases 3-5: Switch to exact runtime film lighting (NUM_SPOT_LIGHTS = 0), compile, optionally pick poses, and warm draw.
      gallery.setActive(false);
      const prevFar = camera.far;
      const prevHemi = world.hemi.intensity;
      const prevSun = world.sun.intensity;
      const prevLookFrom = STYLE.uLookFrom.value;
      const prevLookTo = STYLE.uLookTo.value;
      const prevWipe = STYLE.uWipe.value;
      const prevStorm = STYLE.uStorm.value;
      const prevStormWet = STYLE.uStormWet.value;
      let detachBudPrewarm = null;
      const savedVis = [];
      const culled = [];

      try {
        if (camera.far < 4000) {
          camera.far = 4000;
          camera.updateProjectionMatrix();
        }
        world.hemi.intensity = 1.7;
        world.sun.intensity = 2.0;
        STYLE.uLookFrom.value = LOOK.STORM;
        STYLE.uLookTo.value = LOOK.STORM;
        STYLE.uWipe.value = 1;
        STYLE.uStorm.value = 1;
        STYLE.uStormWet.value = 1;
        detachBudPrewarm = budBloom.attachPrewarmClone?.(scene) || null;

        // Phase 3: Chunked film lighting compile.
        const tFilm = performance.now();
        const filmTargets = collectCompileTargets(filmRoots, { exclude: isHiddenLushVisual });
        timings.filmMeshes = filmTargets.length;
        await compileTargetsChunked(filmTargets, (mesh) => compileOne(mesh, rt), {
          isAlive: () => alive.current,
          yieldFn: yieldForWalk,
          onSlice: trackSlice,
        });
        await warmVariants([handsRef.current?.object, ...scene.children], rt);
        timings.filmCompileMs = Math.round(performance.now() - tFilm);
        if (!alive.current) return;

        // Phase 4: Precompute establishing shot clearance picks only when unplated worlds exist.
        if (!allPlated && tl?.looks?.length > 1) {
          const tEst = performance.now();
          const estOccluders = [
            on('props') ? propsRef.current?.object : null,
            on('props') && lushDiorama?.state === 'ready' ? lushDiorama.object : null,
            world.ground,
          ].filter(Boolean);
          const looksToPick = tl.looks.slice(1).filter((l) => l.t <= ARRIVE - 4);
          await runBatched(looksToPick, 1, (l) => {
            const key = `${l.id}@${l.t.toFixed(2)}`;
            if (!estPickCacheRef.current.has(key)) {
              estPickCacheRef.current.set(key, pickClearEstablishingPose({ gx: giantX(l.t + 0.6), occluders: estOccluders }));
            }
          }, { isAlive: () => alive.current, onSlice: trackSlice });
          timings.estPickMs = Math.round(performance.now() - tEst);
          if (!alive.current) return;
        }

        // Phase 5: One warm draw into the active target (null in PLATE_MODE to match exact sRGB + toneMapping keys).
        if (allPlated) {
          const filmRootSet = new Set(filmRoots);
          for (let i = 0; i < scene.children.length; i++) {
            const child = scene.children[i];
            if (!child || child.isLight || filmRootSet.has(child)) continue;
            if (child.visible) {
              savedVis.push([child, child.visible]);
              child.visible = false;
            }
          }
          for (let i = 0; i < filmRoots.length; i++) {
            filmRoots[i].traverse((o) => {
              if (!isHiddenLushVisual(o)) {
                if (!o.visible) {
                  savedVis.push([o, o.visible]);
                  o.visible = true;
                }
                if (o.frustumCulled) {
                  culled.push(o);
                  o.frustumCulled = false;
                }
              }
            });
          }
        } else {
          const galleryObj = gallery?.object || null;
          scene.traverse((o) => {
            if (!o.visible && !isDescendantOf(o, galleryObj) && !isHiddenLushVisual(o)) {
              savedVis.push([o, o.visible]);
              o.visible = true;
            }
            if (o.frustumCulled) {
              culled.push(o);
              o.frustumCulled = false;
            }
          });
        }

        const prevTarget = gl.getRenderTarget();
        const postWarmRt = (on('post') && !PLATE_MODE) ? new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }) : null;
        const tDraw = performance.now();
        try {
          gl.setRenderTarget(postWarmRt);
          gl.render(scene, camera);
        } catch (e) { /* best-effort */ }
        gl.setRenderTarget(prevTarget);
        postWarmRt?.dispose();
        const drawSlice = performance.now() - tDraw;
        timings.warmRenderMs = Math.round(drawSlice);
        trackSlice(drawSlice);
      } finally {
        detachBudPrewarm?.();
        for (let i = 0; i < culled.length; i++) culled[i].frustumCulled = true;
        for (let i = 0; i < savedVis.length; i++) savedVis[i][0].visible = savedVis[i][1];
        world.hemi.intensity = prevHemi;
        world.sun.intensity = prevSun;
        STYLE.uLookFrom.value = prevLookFrom;
        STYLE.uLookTo.value = prevLookTo;
        STYLE.uWipe.value = prevWipe;
        STYLE.uStorm.value = prevStorm;
        STYLE.uStormWet.value = prevStormWet;
        if (camera.far !== prevFar) {
          camera.far = prevFar;
          camera.updateProjectionMatrix();
        }
        gallery.setActive(false);
        if (handsRef.current?.object) handsRef.current.object.visible = prevHandsVis;
        rt?.dispose();
      }

      if (!alive.current) return;
      await defaultYield();
      if (!alive.current) return;

      // Only warm EffectComposer via advance() when unplated; in PLATE_MODE Post returns null and
      // running advance() with ready.current === false leaves hideSet === null and renders hidden legacy worlds.
      if (!allPlated) {
        const tAdv = performance.now();
        try { advance(performance.now()); } catch (e) { /* first frame is best-effort */ }
        const advSlice = performance.now() - tAdv;
        timings.advanceMs = Math.round(advSlice);
        trackSlice(advSlice);
        gallery.setActive(false);
        if (handsRef.current?.object) handsRef.current.object.visible = prevHandsVis;
      }

      timings.totalMs = Math.round(performance.now() - t0);
      if (typeof window !== 'undefined') window.__sfWarmTimings = timings;
      scheduleRaf(done);
    })();
  };
  useEffect(() => {
    loadGiant().then((g) => {
      if (!alive.current) return;
      sharpenTextures(g.object, gl); loadedGiant.current = g; setGiant(g); scheduleRaf(settle);
      report('giant', true, `rigged GLB: ${g.info.tris} tris, clips [${g.info.clips.join(', ') || 'none'}], waterfall ${g.info.waterfall ? 'yes' : 'no'}`);
    }).catch((e) => { if (!alive.current) return; settle(); report('giant', false, `kept placeholder: ${e?.message || e}`); });
  }, []);
  // Each world's landscape: hills, forest and meadow, ice spires, mesas, cypresses.
  const [props, setProps] = useState(null);
  const lushDiorama = useMemo(() => {
    if (!PLATE_MODE && !props?.ranges?.[LOOK.LUSH]) return null;
    return createLushDioramaLoader({
      lushRange: PLATE_MODE ? null : props.ranges[LOOK.LUSH],
      propsObject: props?.object || null,
      forceActive: PLATE_MODE,
      onLoaded: (prep) => {
        if (alive.current) sharpenTextures(prep.object, gl);
      },
    });
  }, [props, gl]);
  useEffect(() => () => lushDiorama?.dispose(), [lushDiorama]);
  useEffect(() => {
    if (PLATE_MODE) {
      // Legacy world prop/flora/veg GLBs were retired in the plate-mode bundle trim (#7363377514):
      // skip buildProps so zero 404 fetches fire and 'worlds' readiness settles immediately.
      setProps(null);
      scheduleRaf(settle);
      report('worlds', true, 'plate mode: legacy world props skipped');
      return undefined;
    }
    let cancelled = false;
    buildProps(tl).then((p) => { if (!alive.current || cancelled) return; sharpenTextures(p.object, gl); setProps(p); scheduleRaf(settle); report('worlds', true, 'landscapes built for all six worlds'); })
      .catch((e) => { if (!alive.current || cancelled) return; settle(); report('worlds', false, e?.message || e); });
    return () => { cancelled = true; };
  }, [tl]);

  // Same swap for the cathedral: placeholder blocks until the model is in.
  const [cathedral, setCathedral] = useState(null);
  const [balcony, setBalcony] = useState(null);
  const balconyRef = useRef(null); balconyRef.current = balcony;
  const lushStepPrevRef = useRef(null);
  const holdGaitRef = useRef(0);
  const holdIdleTRef = useRef(0);
  const galleryHidRef = useRef(new Set());
  // Owner 2026-12-22: the retro sits on the finale's own last look (plate + head + rail), grabbed just before the plate fades.
  const finaleShotRef = useRef({ taken: false, pending: false });
  const onFinaleShotRef = useRef(onFinaleShot);
  onFinaleShotRef.current = onFinaleShot;
  const glRef = useRef(null);
  useEffect(() => addAfterEffect(() => {
    const fs = finaleShotRef.current, canvas = glRef.current?.domElement;
    if (!fs.pending || !canvas) return;
    fs.pending = false; // same task as the render, so the drawing buffer still holds this frame
    canvas.toBlob((b) => { if (b) onFinaleShotRef.current?.(URL.createObjectURL(b)); }, 'image/jpeg', 0.92);
  }), []);
  useEffect(() => {
    let cancelled = false;
    loadBalcony().then((b) => { if (!alive.current || cancelled) { b.dispose(); return; } setBalcony(b); });
    return () => { cancelled = true; balconyRef.current?.dispose(); };
  }, []);
  useEffect(() => { if (giant.rig && balcony) balcony.attach(giant.rig); }, [giant, balcony]);
  const [hands, setHands] = useState(null);
  const handsRef = useRef(null); handsRef.current = hands;
  const videoHands = useMemo(() => createVideoHandsLayer({ enabled: SHOW_HANDS }), []);
  useEffect(() => () => videoHands.dispose(), [videoHands]);
  const rwRef = useRef(0);
  useEffect(() => {
    if (!SHOW_HANDS) return undefined;
    let cancelled = false;
    loadHands('models/hands.glb', { live: HANDS_LIVE }).then((h) => {
      if (!alive.current || cancelled) { h.dispose(); return; }
      // ?handsDbg=1 (Storm hands bisect, #7771405894): flat magenta, no depth test, drawn last. If magenta hands show
      // in Storm, the real hands are hidden by depth or shading; if not, they are never drawn.
      if (HANDS_DBG) {
        const dbgMat = new THREE.MeshBasicMaterial({ color: 0xff00ff, depthTest: false, depthWrite: false });
        h.object.traverse((o) => { if (o.isMesh) { o.material = dbgMat; o.renderOrder = 5000; } });
        window.__sfHandsDbg = () => {
          let chain = true;
          for (let p = h.object; p; p = p.parent) if (!p.visible) chain = false;
          const cam = camera;
          return { visible: h.object.visible, chainVisible: chain, inScene: Boolean(h.object.parent), camRel: cam ? h.object.position.clone().sub(cam.position).toArray().map((v) => +v.toFixed(3)) : null, near: cam?.near, far: cam?.far };
        };
      }
      setHands(h);
      // Owner-approved canyon v10 cartoon hands for the Looney world (540cb3e); the files left the bundle when Looney was cut.
      if (tl.looks.some((l) => l.id === LOOK.LOONEY)) loadHandsSkin('models/hands_canyon.glb').then((g) => { if (alive.current && !cancelled) h.addSkinVariant?.('canyon', g); });
    });
    return () => { cancelled = true; handsRef.current?.dispose(); };
  }, []);
  useEffect(() => {
    loadCathedral().then((c) => {
      if (!alive.current) return;
      sharpenTextures(c.object, gl); setCathedral(c); scheduleRaf(settle);
      report('cathedral', true, `GLB: ${c.info.tris} tris, ${c.info.height} tall`);
    }).catch((e) => { if (!alive.current) return; settle(); report('cathedral', false, `kept placeholder: ${e?.message || e}`); });
  }, []);
  useEffect(() => {
    giant.setOutlines(quality.outlines && on('outlines'));
    world.cathedral.traverse((o) => { if (o.userData.hull) o.visible = quality.outlines; });
  }, [giant, world, quality]);

  // Option 1 Finale — Cathedral Awakening (replaces scrapped candles) + Living World Air.
  const worldAir = useMemo(() => buildWorldAir(260), []);
  const scaleCues = useMemo(() => buildColossalScaleCues({ autoloadModels: !PLATE_MODE }), []);
  const stormLightning = useMemo(() => createStormLightning({ enabled: !LIGHTNING_OFF }), []);
  const stormRain = useMemo(() => createStormForegroundRain({ enabled: !RAIN_OFF }), []);
  const lushFogWall = useMemo(() => createLushFogWall({ enabled: !RAIN_OFF }), []);
  const looneySky = useMemo(() => (TOON_OFF ? null : buildLooneySky()), []);
  const collider = useMemo(() => createCollisionManager({ enabled: !COLLIDE_OFF }), []);
  const lanternReactor = useMemo(() => createLanternReactor(), []);
  const budBloom = useMemo(() => createBudBloomSystem({ enabled: !BUD_BLOOM_OFF, autoload: true }), []);
  const forest = useMemo(() => createForestTouch({ onArrive: (n) => { sound.playLantern?.(n); balconyRef.current?.pushLantern?.(1.2, 0.8); } }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => forest.dispose(), [forest]);
  const lampPos = useRef(new THREE.Vector3());
  const canyonCrates = useMemo(() => createCanyonCrateSystem({ enabled: true }), []);
  // The plated Finale is a rendered cut: the live cathedral and its issue panes never show there.
  const cathedralPanes = useMemo(() => createCathedralPaneSystem({ enabled: !(PLATE_MODE && WORLD_PLATE_CONFIGS[LOOK.DAWN]) }), []);
  useEffect(() => () => { canyonCrates.dispose(); cathedralPanes.dispose(); }, [canyonCrates, cathedralPanes]);
  const onPlateHoldRef = useRef(onPlateHoldChange);
  onPlateHoldRef.current = onPlateHoldChange;
  const plateManager = useMemo(() => {
    if (!PLATE_MODE) return null;
    const configs = resolveWorldPlateConfigs(WORLD_PLATE_CONFIGS, {
      plateSrc: PLATE_SRC,
      trackUrl: PLATE_TRACK_URL,
    });
    return createWorldPlateManager({
      configs,
      enabled: true,
      muted: true,
      loop: false,
      onHoldChange: (h) => {
        if (h?.id && /^pod-/.test(h.id) && h.look === LOOK.LUSH) {
          const podId = h.id.replace(/^pod-/, '');
          const pods = budBloom.getInReachPods?.() || [];
          const bud = pods.find((b) => b.inReachId === podId || b.name === podId);
          if (!bud?.issues?.length) {
            plateManager?.resumeHold?.();
            onPlateHoldRef.current?.(null);
            return;
          }
          onPlateHoldRef.current?.(h);
          if (bud?.issues?.length > 0) {
            const primary = bud.issues[0];
            const extraIssues = bud.issues.slice(1);
            const related = nextIssue.related ? nextIssue.related(LOOK.LUSH, primary.issue.key, 3) : [];
            const dprHold = gl.getPixelRatio() || 1;
            const hw = STYLE.uRes.value.x / dprHold;
            const hh = STYLE.uRes.value.y / dprHold;
            const proj = projectToScreen(bud.pos, camera, hw || 1280, hh || 720);
            onTouch?.({
              ...primary,
              soft: false,
              forcePause: true,
              isHoldCard: true,
              extraIssues,
              glow: bud.glow,
              podName: bud.name,
              look: LOOK.LUSH,
              x: proj.visible ? proj.x : (hw || 1280) * 0.5,
              y: proj.visible ? proj.y : (hh || 720) * 0.45,
              at: performance.now(),
              related,
              isSample: tl.sprint?.source === 'demo',
            });
          }
        } else {
          onPlateHoldRef.current?.(h);
        }
      },
    });
  }, []);
  // Looney is cut from the default film (#7785514984): its ride video only loads when the world is in the timeline.
  const looneyRide = useMemo(() => createLooneyRideLayer({
    enabled: !LOONEY_RIDE_OFF && tl.looks.some((l) => l.id === LOOK.LOONEY),
    muted: true,
    linearize: !PLATE_MODE && on('post'),
  }), []);
  const looneyPanRef = useRef({ panX: 0, panY: 0, zoom: 1 });
  const looneyWasHiddenRef = useRef(false);
  const looneyOverlayActiveRef = useRef(false);
  const onLooneyRideChangeRef = useRef(onLooneyRideChange);
  onLooneyRideChangeRef.current = onLooneyRideChange;
  useEffect(() => () => {
    if (looneyOverlayActiveRef.current) {
      looneyOverlayActiveRef.current = false;
      onLooneyRideChangeRef.current?.(false);
    }
  }, []);
  useEffect(() => {
    if (!plateApiRef) return undefined;
    if (!plateManager) {
      plateApiRef.current = null;
      return undefined;
    }
    plateApiRef.current = {
      resumeHold: () => {
        const res = plateManager.resumeHold();
        if (res.resumed && Number.isFinite(res.resumeTime)) clock.seek(res.resumeTime);
        return res;
      },
      resetHolds: () => plateManager.resetHolds(),
    };
    return () => { plateApiRef.current = null; };
  }, [plateApiRef, plateManager, clock]);
  useEffect(() => {
    if (!lushApiRef) return undefined;
    lushApiRef.current = {
      getStops: () => budBloom.getLushIssueStops?.() || [],
      stepNextIssue: (filter, currentKey) => {
        const lushWin = getWorldTimeWindow(tl, LOOK.LUSH);
        const lushStart = lushWin?.t0 ?? 0;
        const lushEnd = lushWin?.t1 ?? 48;
        const stops = budBloom.getLushIssueStops?.() || [];
        const localT = Math.max(0, clock.t - lushStart);
        const next = findNextLushStop(stops, localT, currentKey, filter);
        if (!next) return { ok: false, reason: 'no-match' };
        const targetT = Math.min(lushEnd - 0.4, Math.max(lushStart + 0.15, lushStart + Number(next.t || 0)));
        plateManager?.resetHolds?.();
        clock.seek(targetT);
        clock.pause();
        pendingLushFocusRef.current = {
          podIndex: next.podIndex,
          issueEntry: { issue: next.issue, why: next.why },
          extraIssues: next.extraIssues || [],
          at: performance.now(),
        };
        return { ok: true, key: next.key, t: targetT };
      },
      focusIssueByKey: (issueKey) => {
        const want = String(issueKey || '').trim().toUpperCase();
        if (!want) return { ok: false, reason: 'invalid-key' };
        const lushWin = getWorldTimeWindow(tl, LOOK.LUSH);
        const lushStart = lushWin?.t0 ?? 0;
        const lushEnd = lushWin?.t1 ?? 48;
        const stops = budBloom.getLushIssueStops?.() || [];
        let matched = null;
        for (let i = 0; i < stops.length; i++) {
          const s = stops[i];
          if (String(s?.key || '').toUpperCase() === want) {
            matched = s;
            break;
          }
          const extras = Array.isArray(s?.extraIssues) ? s.extraIssues : [];
          const hitIdx = extras.findIndex((e) => String(e?.issue?.key || '').toUpperCase() === want);
          if (hitIdx >= 0) {
            const promoted = extras[hitIdx];
            matched = {
              ...s,
              key: promoted.issue.key,
              issue: promoted.issue,
              why: promoted.why,
              extraIssues: [
                { issue: s.issue, why: s.why },
                ...extras.slice(0, hitIdx),
                ...extras.slice(hitIdx + 1),
              ],
            };
            break;
          }
        }
        if (!matched) return { ok: false, reason: 'not-found' };
        const targetT = Math.min(lushEnd - 0.4, Math.max(lushStart + 0.15, lushStart + Number(matched.t || 0)));
        plateManager?.resetHolds?.();
        clock.seek(targetT);
        clock.pause();
        pendingLushFocusRef.current = {
          podIndex: matched.podIndex,
          issueEntry: { issue: matched.issue, why: matched.why },
          extraIssues: matched.extraIssues || [],
          at: performance.now(),
        };
        return { ok: true, key: matched.key, t: targetT };
      },
    };
    return () => { lushApiRef.current = null; };
  }, [lushApiRef, budBloom, plateManager, clock, tl]);
  const plateOccluderRef = useRef(null);
  const plateColMeshesRef = useRef([]);
  const podMapKeyRef = useRef('');
  const bloomTestFiredRef = useRef(false);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    window.__sfBloom = (idx) => {
      const now = STYLE.uTime.value || 0;
      if (typeof idx === 'string') {
        return { ok: budBloom.triggerInReach(idx, now), id: idx };
      }
      if (Number.isInteger(idx)) {
        return { ok: budBloom.triggerAt(idx, now), index: idx };
      }
      return budBloom.triggerNearestInView(camera, now, { occluders: plateColMeshesRef.current });
    };
    window.__sfInReach = () => budBloom.getLiveInReachTelemetry(camera);
    window.__sfHands = () => handsRef.current?.getLushChoreoState?.(camera) || null;
    window.__sfLooneyHands = () => handsRef.current?.getLooneyState?.() || null;
    // Diagnostic (PC only, on call): every visible mesh whose bounds come within `radius` m of the camera, nearest
    // first, with its material, so one capture at a moment names what is on screen in reach (Lush ~8.8 s bug).
    // PC tuning for the balcony's rider-prop shading (style.js uRiderGain / uRiderFill), e.g. __sfRiderProp({ gain: 2.2 }).
    // skinFill tunes the hands' shadow-side fill (uSkinFill), e.g. __sfRiderProp({ skinFill: 0 }) for the old look.
    window.__sfRiderProp = ({ gain, fill, skinFill } = {}) => {
      if (Number.isFinite(gain)) STYLE.uRiderGain.value = gain;
      if (Number.isFinite(fill)) STYLE.uRiderFill.value = fill;
      if (Number.isFinite(skinFill)) STYLE.uSkinFill.value = skinFill;
      return { gain: STYLE.uRiderGain.value, fill: STYLE.uRiderFill.value, skinFill: STYLE.uSkinFill.value };
    };
    window.__sfNear = (radius = 4, limit = 40) => {
      const out = []; const sph = new THREE.Sphere(); const hex = (c) => (c?.isColor ? '#' + c.getHexString() : null);
      scene.traverseVisible((o) => {
        if (!o.isMesh || !o.geometry) return;
        if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
        sph.copy(o.geometry.boundingSphere).applyMatrix4(o.matrixWorld);
        const d = sph.center.distanceTo(camera.position) - sph.radius;
        if (d > radius) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const path = []; for (let p = o; p && path.length < 4; p = p.parent) path.push(p.name || p.type);
        out.push({ d: +d.toFixed(2), r: +sph.radius.toFixed(2), path: path.join(' < '), ro: o.renderOrder,
          mats: mats.map((m) => m && ({ type: m.type, name: m.name, color: hex(m.color), emissive: hex(m.emissive), ei: m.emissiveIntensity,
            map: Boolean(m.map), colorWrite: m.colorWrite, depthTest: m.depthTest, transparent: m.transparent, opacity: m.opacity, side: m.side })) });
      });
      out.sort((a, b) => a.d - b.d);
      return out.slice(0, limit);
    };
    window.__sfPodMap = () => {
      const dpr = gl.getPixelRatio() || 1;
      const w = (STYLE.uRes.value.x || gl.domElement.width || 1280) / dpr;
      const h = (STYLE.uRes.value.y || gl.domElement.height || 720) / dpr;
      return {
        map: budBloom.getIssuePodMap(),
        visible: budBloom.getVisibleIssuePods(camera, w, h, { occluders: plateColMeshesRef.current }),
      };
    };
    return () => { delete window.__sfBloom; delete window.__sfInReach; delete window.__sfHands; delete window.__sfLooneyHands; delete window.__sfNear; delete window.__sfRiderProp; delete window.__sfPodMap; };
  }, [budBloom, camera, gl, scene]);
  const lushColliderBuiltRef = useRef(false);
  const lastHintRef = useRef('');
  const setHint = (text) => {
    if (onHintChange && text !== lastHintRef.current) {
      lastHintRef.current = text;
      onHintChange(text);
    }
  };
  useEffect(() => {
    if (!plateManager) return undefined;
    let cancelled = false;
    const unwatch = [];
    for (const cfg of plateManager.configs) {
      // Video playback under the host's CSP shows up in `forge logs` (the track report above only covers the JSON).
      const v = plateManager.getLayer?.(cfg.look)?.videoEl;
      if (v) {
        const onPlaying = () => report('plate-video', true, `${cfg.id} playing ${v.videoWidth}x${v.videoHeight} (${String(v.currentSrc).split('/').pop()})`);
        const onError = () => report('plate-video', false, `${cfg.id} media error ${v.error?.code ?? '?'}: ${v.error?.message || 'no message'}`);
        v.addEventListener('playing', onPlaying, { once: true });
        v.addEventListener('error', onError, { once: true });
        unwatch.push(() => { v.removeEventListener('playing', onPlaying); v.removeEventListener('error', onError); });
      }
      if (PLATE_MODE && cfg.look === LOOK.DAWN) {
        fetch('plates/finale_cut.overlay.json')
          .then((r) => (r.ok ? r.json() : null))
          .then((arr) => {
            if (!cancelled && alive.current && Array.isArray(arr) && arr.length) {
              finaleOverlayRef.current = arr;
              report('plate', true, `loaded finale overlay (${arr.length} frames)`);
            }
          })
          .catch(() => {});
      }
      if (!cfg.trackUrl) continue;
      loadCameraTrack(cfg.trackUrl)
        .then((tr) => {
          if (cancelled || !alive.current) return;
          plateManager.setTrack(cfg.look, tr);
          if (cfg.look === LOOK.LUSH) budBloom.setPlateTrack(tr);
          report('plate', true, `loaded camera track ${cfg.trackUrl} (${tr.frames.length} frames @ ${tr.fps} fps, ${tr.holds?.length || 0} holds)`);
        })
        .catch((e) => {
          if (!cancelled && alive.current) report('plate', false, `camera track load failed (${cfg.id}): ${e?.message || e}`);
        });
    }
    return () => { cancelled = true; unwatch.forEach((f) => f()); };
  }, [plateManager, report]);
  useEffect(() => () => { worldAir.dispose(); scaleCues.dispose(); stormLightning.dispose(); stormRain.dispose(); lushFogWall.dispose(); looneySky?.dispose(); collider.dispose(); lanternReactor.dispose(); budBloom.dispose(); plateManager?.dispose(); looneyRide.dispose(); plateOccluderRef.current?.dispose(); }, [worldAir, scaleCues, stormLightning, stormRain, lushFogWall, looneySky, collider, lanternReactor, budBloom, plateManager, looneyRide]);
  useEffect(() => {
    if (props?.object) collider.setSource('props', props.object);
  }, [props, collider]);
  useEffect(() => {
    const activeCath = cathedral ? cathedral.object : world.cathedral;
    if (activeCath) collider.setSource('cathedral', activeCath);
  }, [cathedral, world.cathedral, collider]);
  // Finale arrival beat left empty by default (#7196436965: candles binned; awaiting owner's replacement).
  // Legacy Cathedral Awakening stays behind ?finale=legacy.
  const awakening = useMemo(() => (LEGACY_FINALE ? buildCathedralAwakening(tl.done.length, tl.open.length) : null), [tl.done.length, tl.open.length]);
  useEffect(() => {
    if (!awakening) {
      report('finale', true, 'Finale arrival beat empty (candles removed; awaiting owner replacement)');
      return undefined;
    }
    report('finale', true, `Cathedral Awakening (legacy): ${tl.done.length} shipped streams, ${tl.open.length} shore wisps, 2 draw calls`);
    return () => awakening.dispose();
  }, [awakening, tl.done.length, tl.open.length, report]);

  // Film <-> explore handoff. Explore starts from exactly where the film camera is.
  const target = useRef(new THREE.Vector3());
  const controls = useRef(null);
  const back = useRef(null);
  const stall = useRef({ n: 0, seen: new Set(), frames: [], last: 0 });
  // Touch: anything you reach out and click becomes an issue from the world you are in (touch.js).
  const nextIssue = useMemo(() => issuePools(tl.sprint), [tl]);
  const sprintPartition = useMemo(() => partitionSprintIssues(tl.sprint), [tl]);
  const sprintMetrics = useMemo(() => computeSprintMetrics(tl.sprint), [tl]);
  useEffect(() => {
    canyonCrates.assignIssues(sprintPartition[LOOK.LOONEY] || []);
    cathedralPanes.assignIssues(sprintPartition[LOOK.DAWN] || []);
  }, [sprintPartition, canyonCrates, cathedralPanes]);
  const burst = useMemo(() => buildBurst(), []);
  const sound = useMemo(() => createSound(), []);
  const footPuffs = useMemo(() => buildFootPuffs(), []);
  const drinkBeatsRef = useRef(null);
  const drinkPrevTRef = useRef(0);
  const finaleCuesRef = useRef({ track: undefined, cues: null }); // finaleCues() of the Finale plate track, recomputed when it loads
  useEffect(() => {
    if (!DRINK_FINALE) return undefined;
    let off = false;
    fetch(DRINK_BEATS_URL).then((r) => (r.ok ? r.json() : null)).then((j) => { if (!off && j) drinkBeatsRef.current = j; }).catch(() => {});
    return () => { off = true; };
  }, []);
  const gallery = useMemo(() => buildGallery(), []);
  const flood = useMemo(() => (PLATE_MODE ? createPaintFlood() : null), []);
  useEffect(() => () => flood?.dispose(), [flood]);
  const meltWarmRef = useRef(false);
  const lookDownRef = useRef({ still: null, cam: new THREE.PerspectiveCamera(), fwd: new THREE.Vector3(), k: 0 });
  useEffect(() => {
    if (!PLATE_MODE || openingRef?.current?.getState?.().isLive) return undefined;
    const tex = new THREE.TextureLoader().load('textures/lush-lookdown.jpg'); tex.colorSpace = THREE.NoColorSpace; tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter;
    const tanY = Math.tan(THREE.MathUtils.degToRad(50)); // rendered 100 deg tall, 16:9, 22 deg further down than the ride
    lookDownRef.current.still = { tex, tanX: tanY * 16 / 9, tanY, tilt: THREE.MathUtils.degToRad(-22) };
    return () => tex.dispose();
  }, []);
  const footTrackerRef = useRef({ stride: 0, tracker: null });
  const lushArcRef = useRef({ track: null, dist: null, fps: 24 });
  const voiceRef = useRef(voice); voiceRef.current = voice;
  const voiceStateRef = useRef({ lastLookT0: null, entered: new Set(), firedCues: new Set(), firedMirageTouches: new Set(), knelt: false, prevT: null });
  const finaleOverlayRef = useRef(null);
  const finaleViewActiveRef = useRef(false);
  const stormViewActiveRef = useRef(false);
  const finaleFadeMesh = useMemo(() => {
    const geo = new THREE.PlaneGeometry(2, 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: 0 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform float uOpacity; void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, uOpacity); }',
    });
    const m = new THREE.Mesh(geo, mat);
    m.name = 'finale-fade-quad';
    m.renderOrder = 999;
    m.frustumCulled = false;
    m.visible = false;
    return m;
  }, []);
  useEffect(() => () => { finaleFadeMesh.geometry.dispose(); finaleFadeMesh.material.dispose(); }, [finaleFadeMesh]);
  // A world whose line is a scheduled cue (the plated Finale's, at the cut's look_t) doesn't also speak on entry.
  const worldLineIsCued = (lookId) => Array.isArray(tl.voiceCues) && tl.voiceCues.some((c) => c.look === lookId && c.replacesWorldLine);
  const legendTracker = useMemo(() => createLegendTracker(), [tl]);
  const headLook = useMemo(() => createHeadLookController(), [tl]);
  const headPosVec = useMemo(() => new THREE.Vector3(), []);
  const lastOpeningKeyRef = useRef('');
  const lastEndingKeyRef = useRef('');
  const reticleSentRef = useRef(false);
  const galleryRayRef = useRef(new THREE.Raycaster());
  const galleryNdcRef = useRef(new THREE.Vector2());
  const lookTargetVec = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => () => { sound.dispose(); footPuffs.dispose(); gallery.dispose(); }, [sound, footPuffs, gallery]);
  useEffect(() => { sound.setMuted(muted); }, [sound, muted]);
  useEffect(() => {
    if (!soundDuckRef) return undefined;
    soundDuckRef.current = (d) => sound.setDucking(d);
    return () => { soundDuckRef.current = null; };
  }, [sound, soundDuckRef]);
  useEffect(() => {
    if (!soundApiRef) return undefined;
    soundApiRef.current = {
      unlock: () => { sound.unlock(); onMuteChange?.(sound.isMuted()); },
      playEruption: (look) => sound.playEruption(look),
      playTouch: (look) => sound.playTouch(look),
      setSilence: (active) => sound.setSilence(active),
    };
    return () => { soundApiRef.current = null; };
  }, [sound, soundApiRef, onMuteChange]);
  useEffect(() => {
    if (!galleryApiRef) return undefined;
    galleryApiRef.current = {
      pickUV: (clientX, clientY, rect) => {
        if (!rect || rect.width <= 0 || rect.height <= 0 || !gallery.paintMesh) return { ...RETICLE_ANCHOR };
        galleryNdcRef.current.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
        camera.updateMatrixWorld();
        gallery.object.updateMatrixWorld(true);
        galleryRayRef.current.far = 20;
        galleryRayRef.current.setFromCamera(galleryNdcRef.current, camera);
        const hits = galleryRayRef.current.intersectObject(gallery.paintMesh, false);
        if (hits.length) {
          const uv = worldToPaintingUV(hits[0].point);
          return {
            u: Math.min(0.92, Math.max(0.08, uv.u)),
            v: Math.min(0.92, Math.max(0.08, uv.v)),
          };
        }
        return { ...RETICLE_ANCHOR };
      },
    };
    return () => { galleryApiRef.current = null; };
  }, [gallery, galleryApiRef, camera]);
  // Exclude hands.object (and balcony) from both touchRoots and hover raycast so clicks/hovers always reach the world.
  const touchRoots = useRef([]);
  touchRoots.current = [
    giant.object,
    cathedral ? cathedral.object : world.cathedral,
    on('props') ? props?.object : null,
    on('props') && lushDiorama?.object ? lushDiorama.object : null,
    on('props') && budBloom.enabled ? budBloom.object : null,
    canyonCrates.enabled ? canyonCrates.object : null,
    cathedralPanes.enabled ? cathedralPanes.object : null,
    on('props') && !INTERACT_OFF ? scaleCues.creatures.object : null,
    world.ground,
  ].filter((o) => o && o !== hands?.object);
  const propsRef = useRef(null); propsRef.current = props;
  const activeAnnRef = useRef(null);
  const brushRipplesRef = useRef([]);
  // Ambient Jira tags (annotations v2): which issue objects are in view, refreshed ~7 Hz; projected every frame.
  const lushFilterRef = useRef(lushFilter);
  lushFilterRef.current = lushFilter;
  const pendingLushFocusRef = useRef(null);
  const walkCamRef = useRef({ cam: new THREE.PerspectiveCamera(), up: new THREE.Vector3(), fwd: new THREE.Vector3(), rollQ: new THREE.Quaternion(), active: false });
  const ambientTagsRef = useRef({ at: 0, list: [] });
  const hoverPtrRef = useRef({ inside: false, x: 0, y: 0 });
  const hoverStateRef = useRef({ lastRay: 0, worldPos: null, look: 0, dirty: false, streak: 0, isJira: false });
  const leanFovRef = useRef({ target: 0, current: 0, lastAt: 0 });
  const estPickRef = useRef({ entryKey: null, pick: null });
  const estPickCacheRef = useRef(new Map());
  useEffect(() => { if (touchedAt == null) activeAnnRef.current = null; }, [touchedAt]);
  // Jira anchors tracked on the painted Looney ride (replace the old yellow chips, owner 2026-12-16).
  const looneyAnchorDataRef = useRef(null);
  // Looney ride drop times (ride-video seconds) for the looney_drop_grip clips; optional, sway-only without it.
  const looneyHandsDataRef = useRef(null);
  useEffect(() => {
    if (!tl.looks.some((l) => l.id === LOOK.LOONEY)) return undefined;
    let cancelled = false;
    fetch('video/looney_ride.hands.json').then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled) looneyHandsDataRef.current = d; }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const looneySpotsRef = useRef([]);
  useEffect(() => {
    if (!tl.looks.some((l) => l.id === LOOK.LOONEY)) return undefined;
    let cancelled = false;
    loadLooneyAnchors().then((d) => { if (!cancelled) looneyAnchorDataRef.current = d; });
    return () => { cancelled = true; };
  }, []);
  const looneyAnchorWorld = (spot, r) => new THREE.Vector3((spot.x / r.width) * 2 - 1, -(spot.y / r.height) * 2 + 1, 0.5).unproject(camera);
  const modeRef = useRef(mode); modeRef.current = mode;
  useEffect(() => {
    const el = gl.domElement, ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let down = null, holdTimer = null;
    world.sky.traverse((o) => { o.userData.noTouch = true; });
    // Lush (video world): whatever the rider touches answers. Returns the point touched, on the wood or leaves under the pointer.
    const inPlateLush = () => PLATE_MODE && plateManager?.getActiveLook?.() === LOOK.LUSH;
    let lastBrush = 0;
    const touchForest = (px, py, r, opts) => {
      ndc.set((px / r.width) * 2 - 1, -(py / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera); ray.near = 0.5; ray.far = 400;
      const hits = []; for (const m of plateColMeshesRef.current) THREE.Mesh.prototype.raycast.call(m, ray, hits);
      const d = Math.min(34, hits.reduce((a, h) => Math.min(a, h.distance), 34) * 0.94); ray.near = 0; ray.far = Infinity;
      const at = ray.ray.at(d, new THREE.Vector3());
      forest.touch(at, { dist: d, ...opts });
      return at;
    };
    const screenNear = (w, px, py, r, rad) => { const v = w.clone().project(camera); return v.z < 1 && Math.hypot((v.x * 0.5 + 0.5) * r.width - px, (0.5 - v.y * 0.5) * r.height - py) < rad * (r.height / 1080); };
    const emitBrushAt = (clientX, clientY, speedPxSec = 180) => {
      if (modeRef.current !== 'film' || !alive.current) return;
      if (inPlateLush() && openingRef?.current?.getState().isLive !== false) { // dragging draws a trail of light through the forest
        const nowMs = performance.now(); if (nowMs - lastBrush < 130) return; lastBrush = nowMs;
        const r = el.getBoundingClientRect();
        touchForest(clientX - r.left, clientY - r.top, r, { strength: 0.55, leaves: 5, flies: 5 });
        sound.playBrushChime?.(LOOK.LUSH, Math.min(1.2, speedPxSec / 300), ((clientX - r.left) / r.width - 0.5) * 1.1); el.style.cursor = 'grabbing';
        return;
      }
      if (openingRef?.current && !openingRef.current.getState().isLive) return;
      if (endingRef?.current && endingRef.current.getState().active) return;
      if (isLooneyRideBlockingTouch(sampleLook(tl, clock.t), { enabled: looneyRide.enabled })) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hit = touchHit(ray, touchRoots.current.filter((o) => o !== giant.object && o !== handsRef.current?.object));
      if (!hit) return;
      const hitPoint = hit.point.clone();
      if (handsRef.current && rwRef.current > 0.25) {
        handsRef.current.brush?.(hitPoint, camera);
        videoHands.onBrush(true, STYLE.uLookTo.value);
      }
      STYLE.uTouchAt.value.copy(hitPoint);
      STYLE.uTouchAge.value = Math.min(STYLE.uTouchAge.value, 0.08);
      if (!INTERACT_OFF) {
        STYLE.uBrushAmt.value = 1.0;
        el.style.cursor = 'grabbing';
        setHint(HINTS.brushing);
      }
      if (speedPxSec >= 40) {
        const nowMs = performance.now();
        const look = sampleLook(tl, clock.t).to;
      if (isLooneyRideBlockingTouch(sampleLook(tl, clock.t), { enabled: looneyRide.enabled })) return;
        const chimed = sound.playBrushChime?.(look, Math.min(1.4, speedPxSec / 260), ndc.x * 0.55);
        if (chimed) {
          brushRipplesRef.current.push({ at: nowMs, worldPos: hitPoint, look });
          if (brushRipplesRef.current.length > 8) brushRipplesRef.current.shift();
        }
      }
    };
    const clearHold = () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    };
    const pd = (e) => {
      sound.unlock();
      onMuteChange?.(sound.isMuted());
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (down && e.pointerId !== down.id) return;
      const nowMs = performance.now();
      down = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, t: nowMs, lastT: nowMs, brushing: false };
      clearHold();
      holdTimer = setTimeout(() => {
        if (!down || down.brushing) return;
        down.brushing = true;
        emitBrushAt(down.lastX, down.lastY, 180);
      }, 455);
    };
    const pm = (e) => {
      if (!down || e.pointerId !== down.id) return;
      const nowMs = performance.now();
      const dtSec = Math.max(0.008, (nowMs - down.lastT) * 0.001);
      const stepDist = Math.hypot(e.clientX - down.lastX, e.clientY - down.lastY);
      const speed = stepDist / dtSec;
      down.lastX = e.clientX;
      down.lastY = e.clientY;
      down.lastT = nowMs;
      const g = classifyPointerGesture({ dx: e.clientX - down.x, dy: e.clientY - down.y, durationMs: nowMs - down.t });
      if (down.brushing || g.isBrush) {
        if (!down.brushing) {
          down.brushing = true;
          clearHold();
        }
        emitBrushAt(e.clientX, e.clientY, speed);
      }
    };
    const pc = (e) => {
      if (down && e.pointerId === down.id) {
        clearHold();
        if (down.brushing) {
          handsRef.current?.endBrush?.();
          videoHands.onBrush(false, STYLE.uLookTo.value);
        }
        down = null;
      }
    };
    const pu = (e) => {
      if (!down || e.pointerId !== down.id) return;
      const d = down;
      down = null;
      clearHold();
      const g = classifyPointerGesture({ dx: e.clientX - d.x, dy: e.clientY - d.y, durationMs: performance.now() - d.t });
      if (d.brushing || g.isBrush) {
        handsRef.current?.endBrush?.();
        return; // Hold-to-trail brush never opens a Jira issue on release
      }
      if (modeRef.current !== 'film') return;
      if (openingRef?.current && !openingRef.current.getState().isLive) return;
      if (endingRef?.current && endingRef.current.getState().active) return;
      if (!alive.current) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const look = sampleLook(tl, clock.t).to;
      if (isLooneyRideBlockingTouch(sampleLook(tl, clock.t), { enabled: looneyRide.enabled })) {
        const spot = INTERACT_OFF ? null : pickLooneyAnchor(looneySpotsRef.current, e.clientX - r.left, e.clientY - r.top);
        if (!spot) return;
        const primary = spot.issues[0];
        const extraIssues = spot.issues.slice(1);
        const wpos = looneyAnchorWorld(spot, r);
        const at = performance.now();
        activeAnnRef.current = { at, worldPos: wpos, bboxCorners: [], relatedSpots: [], look, anchorId: spot.id };
        sound.playBrushChime?.(look, 1.35, (spot.x / r.width) * 0.8 - 0.4);
        onTouch?.({
          ...primary,
          extraIssues,
          glow: null,
          podName: spot.id,
          look,
          x: spot.x,
          y: spot.y,
          at,
          related: [],
          isSample: tl.sprint?.source === 'demo',
        });
        voiceRef.current?.playTouch({ issue: primary.issue, why: primary.why, look, empty: false });
        report('touch', true, `${spot.id} -> ${primary.issue.key}${extraIssues.length ? ` (+${extraIssues.length})` : ''}`);
        return;
      }
      // Generous 60px@1080p screen-space pick for live issue objects:
      // - World 1 (Lush): bioluminescent pods
      // - World 3 (Cartoon Canyon): falling scope-addition crates (#7363377514)
      // - World 4 (Drowned Cathedral / Finale): stained-glass issue panes (#7363377514)
      if (!INTERACT_OFF) {
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        let slotPick = null;
        const lushPickOk = plateManager?.hasWorld?.(LOOK.LUSH)
          ? Boolean(plateManager.getActiveLook() === LOOK.LUSH)
          : (look === LOOK.LUSH);
        if (inPlateLush() && lushPickOk) {
          const lamp = balconyRef.current?.getLamp?.(lampPos.current);
          if (lamp && screenNear(lamp, px, py, r, 95)) {
            balconyRef.current.pushLantern(px < r.width * 0.2 ? 3.2 : -3.2, 2.2);
            sound.playBrushChime?.(look, 1.0, -0.5);
            const rc = balconyRef.current?.getRailCollider?.();
            const lCap = rc?.getLanternCapsule?.();
            handsRef.current?.reach?.(lamp, camera, null, r, lCap ? { collider: { kind: 'capsule', capsule: lCap } } : null);
            return;
          }
          const beast = loadedGiant.current || giant; // the handler outlives the placeholder
          if (beast.headTouched?.(camera, px, py, r.width, r.height) && !budBloom.pickNearestInScreenSpace(px, py, r.width, r.height, camera, { radiusPx1080: 40 })) {
            beast.pet(); sound.playPurr?.(); window.__sfPats = (window.__sfPats || 0) + 1; return; // unless a flower hangs in front
          }
        }
        if (budBloom.enabled && lushPickOk) {
          // Match exact ambient tag label box first, then 60px pod circle (prioritising issue-mapped pods).
          const p = budBloom.pickIssueTag?.(px, py, r.width, r.height, camera, { occluders: plateColMeshesRef.current })
            || budBloom.pickNearestInScreenSpace(px, py, r.width, r.height, camera, { radiusPx1080: 60, occluders: plateColMeshesRef.current });
          if (p) {
            budBloom.triggerAt(p.index, STYLE.uTime.value);
            if (inPlateLush()) {
              const at = (p.worldPos || p.bud.pos).clone(), d = at.distanceTo(camera.position);
              forest.touch(at, { dist: Math.min(d, 40), color: p.glow, leaves: 10, flies: 26, strength: 1.1 });
              if (!p.bud.harvested) { p.bud.harvested = true; forest.harvest(at, p.glow, camera); }
            }
            slotPick = {
              soft: inPlateLush(), // the ride never stops for a flower; only "Next issue" holds it
              worldPos: (p.worldPos || p.bud.pos).clone(),
              x: p.x,
              y: p.y,
              glow: p.glow,
              name: p.bud.name || `FRUIT_${p.index}`,
              issues: p.issues,
              collider: { kind: 'ellipsoid', ellipsoid: getPodEllipsoid(p.bud) },
            };
          } else if (PLATE_MODE) {
            // In plated Lush, empty forest clicks never open a fake nextIssue card or pause the ride (#7877489982):
            // the forest itself answers with light, leaves and fireflies.
            if (inPlateLush()) { touchForest(px, py, r); sound.playBrushChime?.(look, 1.2, (px / r.width) * 1.1 - 0.55); sound.playRustle?.(1, (px / r.width) * 1.1 - 0.55); }
            return;
          }
        } else if (canyonCrates.enabled && look === LOOK.LOONEY) {
          const p = canyonCrates.pickNearestInScreenSpace(px, py, r.width, r.height, camera, { radiusPx1080: 60 });
          if (p) {
            canyonCrates.triggerAt(p.index, STYLE.uTime.value);
            const cCol = canyonCrates.getColliders?.().find((c) => c.id === p.name) || null;
            slotPick = { worldPos: p.worldPos.clone(), x: p.x, y: p.y, glow: p.glow, name: p.name, issues: p.issues, collider: cCol };
          }
        } else if (cathedralPanes.enabled && look === LOOK.DAWN) {
          const p = cathedralPanes.pickNearestInScreenSpace(px, py, r.width, r.height, camera, { radiusPx1080: 60 });
          if (p) {
            cathedralPanes.triggerAt(p.index, STYLE.uTime.value);
            const pCol = cathedralPanes.getColliders?.().find((c) => c.id === p.name) || null;
            slotPick = { worldPos: p.worldPos.clone(), x: p.x, y: p.y, glow: p.glow, name: p.name, issues: p.issues, collider: pCol };
          }
        }
        if (slotPick) {
          if (!inPlateLush()) { STYLE.uTouchAt.value.copy(slotPick.worldPos); STYLE.uTouchAge.value = 0; } // would flash the balcony pale
          sound.playBrushChime?.(look, 1.35, (px / r.width) * 0.8 - 0.4);
          if (handsRef.current && rwRef.current > 0.25) {
            handsRef.current.reach(slotPick.worldPos, camera, null, r, slotPick.collider ? { collider: slotPick.collider } : null);
            videoHands.onReach(STYLE.uLookTo.value);
          }
          if (slotPick.issues.length > 0) {
            const primary = slotPick.issues[0];
            const extraIssues = slotPick.issues.slice(1);
            const related = nextIssue.related ? nextIssue.related(look, primary.issue.key, 3) : [];
            const relatedSpots = pickRelatedSpots(slotPick.worldPos, related, propsRef.current?.object?.userData?.anchors, tl.candles);
            const at = performance.now();
            activeAnnRef.current = slotPick.soft ? null : { at, worldPos: slotPick.worldPos, bboxCorners: [], relatedSpots, look };
            onTouch?.({
              ...primary,
              soft: slotPick.soft,
              extraIssues,
              glow: slotPick.glow,
              podName: slotPick.name,
              look,
              x: slotPick.x,
              y: slotPick.y,
              at,
              related,
              isSample: tl.sprint?.source === 'demo',
            });
            voiceRef.current?.playTouch({ issue: primary.issue, why: primary.why, look, empty: false });
            report('touch', true, `${slotPick.name} -> ${primary.issue.key}${extraIssues.length ? ` (+${extraIssues.length})` : ''}`);
          }
          return;
        }
      }
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hit = touchHit(ray, touchRoots.current);
      if (!hit) return;
      if (!INTERACT_OFF) {
        const targetInfo = classifyHoverTarget(hit);
        if (targetInfo.kind === 'bud' && budBloom.enabled && budBloom.object.visible) {
          budBloom.triggerByHit(hit, STYLE.uTime.value);
          STYLE.uTouchAt.value.copy(hit.point); STYLE.uTouchAge.value = 0;
          sound.playBrushChime?.(look, 1.35, ndc.x * 0.4);
          if (handsRef.current && rwRef.current > 0.25) {
            handsRef.current.reach(hit.point.clone(), camera, null, r);
            videoHands.onReach(STYLE.uLookTo.value);
          }
          return;
        }
        if (targetInfo.kind === 'creature') {
          scaleCues.creatures.reactAt(hit.point, { speciesId: hit.object.userData?.speciesId || null });
          STYLE.uTouchAt.value.copy(hit.point); STYLE.uTouchAge.value = 0;
          sound.playTouch(look);
          if (handsRef.current && rwRef.current > 0.25) {
            handsRef.current.reach(hit.point.clone(), camera, null, r);
            videoHands.onReach(STYLE.uLookTo.value);
          }
          return;
        }
        if (targetInfo.kind === 'lantern') {
          lanternReactor.trigger(hit.object);
          STYLE.uTouchAt.value.copy(hit.point); STYLE.uTouchAge.value = 0;
          sound.playBrushChime?.(look, 1.15, ndc.x * 0.45);
          if (handsRef.current && rwRef.current > 0.25) {
            handsRef.current.reach(hit.point.clone(), camera, null, r);
            videoHands.onReach(STYLE.uLookTo.value);
          }
          return;
        }
      }
      const worldEmpty = Boolean(tl.emptyWorlds?.[look]?.empty) || Boolean(nextIssue.isEmpty?.(look));
      const got = worldEmpty ? null : nextIssue(look);
      // When micro-annotations are active, expanding concentric rings replace the white particle puff so captions stay crisp.
      if (!annotationBridge?.current) burst.fire(hit.point, look);
      STYLE.uTouchAt.value.copy(hit.point); STYLE.uTouchAge.value = 0;
      sound.playTouch(look);
      const hitPoint = hit.point.clone();
      const bboxCorners = computeHitBboxCorners(hit, world.ground);
      if (got) {
        const related = nextIssue.related ? nextIssue.related(look, got.issue.key, 3) : [];
        const relatedSpots = pickRelatedSpots(hitPoint, related, propsRef.current?.object?.userData?.anchors, tl.candles);
        const at = performance.now();
        activeAnnRef.current = { at, worldPos: hitPoint, bboxCorners, relatedSpots, look };
        onTouch?.({ ...got, look, x: e.clientX - r.left, y: e.clientY - r.top, at, related, isSample: tl.sprint?.source === 'demo' });
        voiceRef.current?.playTouch({ issue: got.issue, why: got.why, look, empty: false });
        report('touch', true, `${hit.object.name || hit.object.type} -> ${got.issue.key}`);
      } else {
        // Honest empty-world fallback caption (never pretends an unrelated issue belongs to an empty phase).
        const emptyInfo = tl.emptyWorlds?.[look] || emptyWorldCaption(look);
        const at = performance.now();
        activeAnnRef.current = { at, worldPos: hitPoint, bboxCorners, relatedSpots: [], look };
        onTouch?.({ empty: true, emptyInfo, look, x: e.clientX - r.left, y: e.clientY - r.top, at, related: [], isSample: tl.sprint?.source === 'demo' });
        voiceRef.current?.playTouch({ look, empty: true });
        report('touch', true, `${hit.object.name || hit.object.type} -> calm (${emptyInfo.headline})`);
      }
      // Start hand reach immediately on the click frame itself (zero timer delay).
      if (handsRef.current && rwRef.current > 0.25) {
        handsRef.current.reach(hitPoint, camera, null, r);
        videoHands.onReach(STYLE.uLookTo.value);
      }
    };
    const onWheel = (e) => {
      if (modeRef.current !== 'film') return;
      if (openingRef?.current && !openingRef.current.getState().isLive) return;
      if (endingRef?.current && endingRef.current.getState().active) return;
      const dy = Math.max(-120, Math.min(120, e.deltaY || 0));
      if (Math.abs(dy) < 0.5) return;
      leanFovRef.current.target = THREE.MathUtils.clamp(leanFovRef.current.target + dy * 0.035, -4, 3);
      leanFovRef.current.lastAt = performance.now();
    };
    el.style.cursor = 'grab';
    el.addEventListener('pointerdown', pd); el.addEventListener('pointermove', pm); el.addEventListener('pointerup', pu); el.addEventListener('pointercancel', pc);
    el.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      clearHold();
      el.removeEventListener('pointerdown', pd); el.removeEventListener('pointermove', pm); el.removeEventListener('pointerup', pu); el.removeEventListener('pointercancel', pc);
      el.removeEventListener('wheel', onWheel);
      el.style.cursor = '';
    };
  }, [gl, camera, scene, tl]);
  // Looking around from the left-side balcony: pointer turns head steadily (right to see shell & head in profile),
  // with heavily damped walk drift clamped to <= 0.04 m (<= 0.05 m limit) and zero horizon roll.
  const ride = useRef({ init: false, p: new THREE.Vector3(), driftY: 0, driftZ: 0, yaw: 0, pitch: 0, lx: 0, ly: 0 });
  useEffect(() => {
    const el = gl.domElement;
    const move = (e) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      ride.current.lx = ((e.clientX - r.left) / r.width) * 2 - 1;
      ride.current.ly = ((e.clientY - r.top) / r.height) * 2 - 1;
      hoverPtrRef.current.inside = true;
      hoverPtrRef.current.x = e.clientX;
      hoverPtrRef.current.y = e.clientY;
      // Instant hover cursor + feathered glow + issue preview across Lush pods, Canyon crates, and Cathedral panes
      if (!INTERACT_OFF && modeRef.current === 'film' && ready.current && STYLE.uBrushAmt.value < 0.05) {
        const curLookObj = sampleLook(tl, clock.t);
        if (isLooneyRideBlockingTouch(curLookObj, { enabled: looneyRide.enabled })) {
          const hs = hoverStateRef.current;
          const spot = pickLooneyAnchor(looneySpotsRef.current, e.clientX - r.left, e.clientY - r.top);
          if (spot) {
            if (hs.anchorId !== spot.id) {
              hs.podHover = { issues: spot.issues, kind: 'looney', glow: null, r: 24 };
              hs.worldPos = looneyAnchorWorld(spot, r);
              hs.anchorId = spot.id;
              hs.isJira = true;
              hs.look = curLookObj.to;
              hs.dirty = true;
            }
            el.style.cursor = 'pointer';
            setHint('Click to inspect added issue');
            return;
          }
          hs.anchorId = null;
          if (hs.podHover || hs.worldPos) {
            hs.podHover = null;
            hs.worldPos = null;
            hs.isJira = false;
            hs.streak = 0;
            hs.dirty = true;
            handsRef.current?.setHover?.(null, null);
          }
          el.style.cursor = 'grab';
          return;
        }
        const curLook = curLookObj.to;
        const mx = e.clientX - r.left;
        const my = e.clientY - r.top;
        let slotHover = null;
        const lushHoverOk = plateManager?.hasWorld?.(LOOK.LUSH)
          ? Boolean(plateManager.getActiveLook() === LOOK.LUSH)
          : (curLook === LOOK.LUSH);
        if (budBloom.enabled && lushHoverOk) {
          slotHover = budBloom.pickIssueTag?.(mx, my, r.width, r.height, camera, { occluders: plateColMeshesRef.current })
            || budBloom.pickNearestInScreenSpace(mx, my, r.width, r.height, camera, { radiusPx1080: 60, occluders: plateColMeshesRef.current });
        } else if (canyonCrates.enabled && curLook === LOOK.LOONEY) {
          slotHover = canyonCrates.pickNearestInScreenSpace(mx, my, r.width, r.height, camera, { radiusPx1080: 60 });
        } else if (cathedralPanes.enabled && curLook === LOOK.DAWN) {
          slotHover = cathedralPanes.pickNearestInScreenSpace(mx, my, r.width, r.height, camera, { radiusPx1080: 60 });
        }
        const hs = hoverStateRef.current;
        if (slotHover) {
          hs.podHover = slotHover;
          hs.worldPos = (slotHover.worldPos || slotHover.bud?.pos || slotHover.slot?.pos).clone();
          hs.isJira = true;
          hs.look = curLook;
          hs.dirty = true;
          el.style.cursor = 'pointer';
          setHint(
            slotHover.kind === 'crate' ? 'Click crate to inspect added issue'
              : slotHover.kind === 'pane' ? 'Click pane to inspect sprint issue'
                : (slotHover.issues.length > 0 ? 'Click pod to inspect issue' : 'Click pod to bloom'),
          );
        } else if (hs.podHover) {
          hs.podHover = null;
          hs.worldPos = null;
          hs.isJira = false;
          hs.dirty = true;
          el.style.cursor = 'grab';
        }
      }
    };
    const leave = () => {
      ride.current.lx = 0;
      ride.current.ly = 0;
      hoverPtrRef.current.inside = false;
      if (hoverStateRef.current.worldPos) hoverStateRef.current.dirty = true;
      hoverStateRef.current.worldPos = null;
      hoverStateRef.current.streak = 0;
      hoverStateRef.current.isJira = false;
      handsRef.current?.setHover?.(null, null);
    };
    const up = (e) => { if (e.pointerType === 'touch') leave(); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerleave', leave); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', leave);
    return () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerleave', leave); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', leave); };
  }, [gl]);
  useEffect(() => {
    if (mode === 'explore') {
      if (!controls.current) {
        const c = new CameraControls(camera, gl.domElement);
        c.minDistance = 12; c.maxDistance = 300; c.maxPolarAngle = Math.PI * 0.47; c.smoothTime = 0.35;
        controls.current = c;
      }
      if (camera.position.y > 400) {
        // Leaving gallery bookend into explore mode: frame the kneeling tortoise and drowned cathedral cleanly.
        const pose = sampleCamera(tl, tl.duration);
        camera.position.set(...pose.pos);
        target.current.set(...pose.target);
        camera.fov = pose.fov;
        camera.near = 1;
        camera.updateProjectionMatrix();
      }
      const p = camera.position, q = target.current;
      controls.current.setLookAt(p.x, p.y, p.z, q.x, q.y, q.z, false);
      controls.current.enabled = true;
    } else if (controls.current) {
      controls.current.enabled = false;
      const q = new THREE.Vector3(); controls.current.getTarget(q);
      back.current = { pos: camera.position.clone(), target: q, at: performance.now() };
    }
  }, [mode]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      rafs.current.forEach((id) => cancelAnimationFrame(id));
      rafs.current.clear();
      perfObs.current?.disconnect();
      perfObs.current = null;
      controls.current?.dispose();
      controls.current = null;
      burst.geometry.dispose();
      burst.material.dispose();
      world.ground.userData.dispose?.();
    };
  }, [burst, world]);

  const perf = useRef({ n: 0, t0: 0, sent: false, win: 0, winN: 0 });
  useFrame((state, dt) => {
    const stepDt = Math.min(dt, 0.1);
    const openCtrl = openingRef?.current || null;
    const openSnap = openCtrl
      ? openCtrl.tick(stepDt)
      : { isLive: true, inGallery: false, pushProgress: 1, touchReach: 0, rippleAge: 0, rippleAmt: 0, burstAmt: 0, pullProgress: 0, dissolveAmt: 0, portalFlash: 0, pitchOffset: 0, handsFlex: 0, showCalibration: false, phase: 'live', calDone: true, eruptOrigin: RETICLE_ANCHOR };
    if (openCtrl && onOpeningSnap) {
      const flashBucket = Math.round((openSnap.portalFlash || 0) * 12);
      const k = `${openSnap.phase}:${openSnap.calDone ? 1 : 0}:${flashBucket}`;
      if (k !== lastOpeningKeyRef.current) {
        lastOpeningKeyRef.current = k;
        onOpeningSnap(openSnap);
      }
    }
    const endCtrl = endingRef?.current || null;
    const endSnap = endCtrl
      ? endCtrl.tick(stepDt)
      : { active: false, isBlackout: false, inGallery: false, touchOrigin: null, handLift: 0, shimmerAmt: 0, uiOpacity: 0, showControls: false, phase: 'inactive' };
    if (endCtrl && onEndingSnap) {
      const k = `${endSnap.phase}:${Math.round((endSnap.uiOpacity || 0) * 10)}`;
      if (k !== lastEndingKeyRef.current) {
        lastEndingKeyRef.current = k;
        onEndingSnap(endSnap);
      }
    }
    const inPlateHold = Boolean(plateManager?.getActiveHold());
    if (mode === 'film' && ready.current && openSnap.isLive && !endSnap.active && !inPlateHold) clock.tick(stepDt); // clock runs between reveal and finale end, pausing during video-plate holds
    const t = clock.t;
    // ?stallprof=1: after ready, record each of the first frames: its time, the shader programs it built
    // and the textures it uploaded. Results: window.__sfStall (the rigger reads it).
    if (STALLPROF && ready.current) { // any slow frame in the first 900: when, and what changed around it
      const s = stall.current, now = performance.now(), gap = s.lastAny ? now - s.lastAny : 0; s.lastAny = now; s.k = (s.k || 0) + 1;
      if (gap > 150 && s.k < 900) (window.__sfSlow = window.__sfSlow || []).push({ frame: s.k, ms: Math.round(gap), clock: +t.toFixed(2), dpr: gl.getPixelRatio(), w: gl.domElement.width, programs: (gl.info.programs || []).length, textures: gl.info.memory.textures, sinceReady: Math.round(now - s.readyAt) });
    }
    if (STALLPROF && ready.current && (stall.current.n++ < 8)) {
      const s = stall.current, now = performance.now(), progs = gl.info.programs || [];
      const fresh = progs.filter((p) => !s.seen.has(p)).map((p) => `${p.name}:${(p.cacheKey || '').slice(0, 60)}`);
      progs.forEach((p) => s.seen.add(p));
      s.frames.push({ ms: s.last ? Math.round(now - s.last) : 0, newPrograms: fresh.length, names: fresh.slice(0, 12), textures: gl.info.memory.textures, geometries: gl.info.memory.geometries });
      s.last = now; window.__sfStall = s.frames;
    }
    burst.tick(dt, gl.domElement.height);
    const floodTouch = openSnap.flood && openSnap.inGallery ? galleryTouchWorld(openSnap.eruptOrigin.u, openSnap.eruptOrigin.v) : null;
    flood?.update(openSnap.flood, { aspect: state.size.width / state.size.height, time: state.clock.elapsedTime, camera, touch: floodTouch });

    const look = sampleLook(tl, t);
    // When emerging from the gallery portal into HANDS, materialize the opening 3D world outward from the giant tortoise.
    const inPortalMat = mode === 'film' && !openSnap.inGallery && !openSnap.isLive && openSnap.worldMaterialize < 1;
    const effFrom = inPortalMat ? LOOK.DAY : look.from;
    const effTo = inPortalMat ? (LEGACY_WORLDS ? LOOK.PENCIL : LOOK.LUSH) : look.to;
    const effWipe = inPortalMat ? openSnap.worldMaterialize : look.wipe;
    STYLE.uFrom.value = effFrom; STYLE.uTo.value = effTo; STYLE.uWipe.value = effWipe;
    // The reference transition: when the giant crosses a border (or when the portal materializes the world),
    // the new world erupts from its front foot and sweeps visibly across the balcony, foreground, and horizon over 4.6 seconds.
    STYLE.uLookFrom.value = effFrom; STYLE.uLookTo.value = effTo;
    STYLE.uWidth.value = 38;
    STYLE.uFront.value.set(giantX(inPortalMat ? 0 : look.t0) + GIANT_FRONT, 0, 0);
    STYLE.uRadius.value = effWipe < 1 ? Math.pow(effWipe, 1.05) * 480 : 1e6;
    STYLE.uBound1.value = effWipe < 1 ? 1 : 1e6; // the particle burst is live while the wave travels
    STYLE.uTime.value = state.clock.elapsedTime;
    const fromCalm = tl.emptyWorlds?.[look.from]?.empty ? 1 : 0;
    const toCalm = tl.emptyWorlds?.[look.to]?.empty ? 1 : 0;
    const calmAmt = fromCalm * (1 - look.wipe) + toCalm * look.wipe;
    STYLE.uCalm.value = calmAmt;
    STYLE.uStorm.value = lookWeight(look, 2) * (tl.emptyWorlds?.[2]?.empty ? 0.15 : 1.0);
    const lgt = stormLightning.update(stepDt, {
      stormWeight: STYLE.uStorm.value,
      calm: calmAmt,
      gx: giantX(t),
      rateScale: sprintMetrics.storm.lightningRate,
    });
    // Sync foreground rain/wet-sheen flash, rider flinch, and thunder audio with storm.track.json cues.flashes[] (#7246314855, #7659928987).
    const stormTrack = plateManager?.getTrack?.(LOOK.STORM);
    const stormFlashes = stormTrack?.cues?.flashes?.length ? stormTrack.cues.flashes : STORM_V12_FLASHES;
    const stormWin = STYLE.uStorm.value > 0.01 ? getWorldTimeWindow(tl, LOOK.STORM) : null;
    const stormLocalT = stormWin ? Math.max(0, t - stormWin.t0) : 0;
    const cueFlash = (stormWin && stormFlashes.length)
      ? evaluateStormFlashes(stormFlashes, stormLocalT)
      : { flash: 0, primary: 0, restrike: 0, activeIndex: -1 };
    const cueFlinch = (stormWin && stormFlashes.length)
      ? evaluateStormFlinch(stormFlashes, stormLocalT)
      : { flinch: 0, peak: 0, tremor: 0, isBig: false, activeIndex: -1 };
    const stormFlashCue = (stormWin && STYLE.uStorm.value > 0.05)
      ? {
          localT: stormLocalT,
          index: cueFlash.activeIndex,
          strength: cueFlash.activeIndex >= 0 ? (stormFlashes[cueFlash.activeIndex]?.strength ?? 0.5) : 0,
          kind: cueFlash.activeIndex >= 0 ? (stormFlashes[cueFlash.activeIndex]?.kind ?? 'distant') : 'distant',
        }
      : null;
    const stormPlated = Boolean(plateManager?.hasWorld?.(LOOK.STORM));
    // Gentle rain-swell bridge across the Lush -> Storm cut when FOG_MODE === 'off' (zero flash, per atelier #7877320172).
    const cutStormWin = getWorldTimeWindow(tl, LOOK.STORM);
    const cutDt = (FOG_MODE === 'off' && cutStormWin && Number.isFinite(cutStormWin.t0)) ? (t - cutStormWin.t0) : 99;
    const cutBridgeRain = (cutDt >= -0.45 && cutDt <= 0.65)
      ? Math.max(0, Math.min(1, (cutDt + 0.45) / 0.55)) * 0.55
      : 0;
    STYLE.uStormFlash.value = stormPlated ? cueFlash.flash : Math.max(lgt.flash, cueFlash.flash);
    STYLE.uStormEyeGlow.value = lgt.preFlash;
    STYLE.uStormWet.value = clamp01(STYLE.uStorm.value * (1 - calmAmt * 0.75) * Math.min(1.15, Math.max(0.25, sprintMetrics.storm.rainIntensity)) + cutBridgeRain);
    gl.getDrawingBufferSize(STYLE.uRes.value);
    SUN_NDC.copy(SUN_W).project(camera);
    STYLE.uSunUv.value.set(SUN_NDC.z < 1 ? SUN_NDC.x * 0.5 + 0.5 : 0.5, SUN_NDC.z < 1 ? SUN_NDC.y * 0.5 + 0.5 : 1.3);

    // Drive BrushSmearEffect (tweeload_lbjjhl.mov wet-paint brushstroke smear) for Opening + 5 world crossings + Ending closure.
    SMEAR.uSmearTime.value = state.clock.elapsedTime;
    const gOrg = openSnap.eruptOrigin || RETICLE_ANCHOR;
    const endPullAmt = mode === 'film' && openSnap.isLive && !endSnap.active && tl
      ? clamp01((t - (tl.duration - 1.15)) / 1.15)
      : 0;
    if (mode === 'film' && openSnap.phase === OPENING_PHASE.TOUCH_RIPPLE) {
      const p = clamp01(openSnap.progress);
      SMEAR.uSmearMode.value = 0;
      SMEAR.uSmearCenter.value.set(gOrg.u, 1 - gOrg.v);
      SMEAR.uSmearFront.value = 0.05 + p * 0.52;
      SMEAR.uSmearWidth.value = 0.24 + p * 0.14;
      SMEAR.uSmearAmt.value = ease(p) * 0.72;
      SMEAR.uSmearTint.value.set(0.96, 0.80, 0.44);
    } else if (mode === 'film' && openSnap.phase === OPENING_PHASE.PULL_THROUGH) {
      const p = clamp01(openSnap.progress);
      SMEAR.uSmearMode.value = 0;
      SMEAR.uSmearCenter.value.set(gOrg.u, 1 - gOrg.v);
      SMEAR.uSmearFront.value = 0.56 + p * 0.62;
      SMEAR.uSmearWidth.value = 0.38 + ease(p) * 0.58;
      SMEAR.uSmearAmt.value = 0.72 + ease(p) * 0.28;
      SMEAR.uSmearTint.value.set(0.94, 0.82, 0.54);
    } else if (mode === 'film' && openSnap.phase === OPENING_PHASE.HANDS && openSnap.elapsed < 0.70) {
      // Clears 100% cleanly within 0.70s of landing on balcony so hands & palm inspection are razor-sharp (ZERO muddy blur!)
      const p = clamp01(openSnap.elapsed / 0.70);
      const k = ease(p);
      SMEAR.uSmearMode.value = 0;
      SMEAR.uSmearCenter.value.set(0.50, 0.34);
      SMEAR.uSmearFront.value = 0.22 + k * 1.38;
      SMEAR.uSmearWidth.value = 0.78 * (1 - k) + 0.20 * k;
      SMEAR.uSmearAmt.value = Math.pow(1 - p, 1.35);
      SMEAR.uSmearTint.value.set(0.95, 0.88, 0.68);
    } else if (endPullAmt > 0.005) {
      // Cohesive GPU wet-paint brushstroke closure into the 1.5s silent blackout & gallery return (replaces old CSS spin div)
      const k = ease(endPullAmt);
      SMEAR.uSmearMode.value = 3;
      SMEAR.uSmearCenter.value.set(0.52, 0.48);
      SMEAR.uSmearFront.value = 1.25 - k * 1.15;
      SMEAR.uSmearWidth.value = 0.32 + k * 0.72;
      SMEAR.uSmearAmt.value = k;
      SMEAR.uSmearTint.value.set(0.96, 0.78, 0.46);
    } else if (mode === 'film' && !openSnap.inGallery && !endSnap.inGallery && look.from !== look.to && look.wipe > 0.002 && look.wipe < 0.998) {
      const w = look.wipe;
      const bell = Math.sin(w * Math.PI);
      if (look.to === LOOK.LUSH) {
        SMEAR.uSmearMode.value = 0;
        SMEAR.uSmearCenter.value.set(0.52, 0.36);
        SMEAR.uSmearFront.value = 0.05 + w * 1.38;
        SMEAR.uSmearWidth.value = 0.34;
        SMEAR.uSmearAmt.value = bell * 0.72;
        SMEAR.uSmearTint.value.set(0.54, 0.88, 0.48);
      } else if (look.to === LOOK.STORM) {
        SMEAR.uSmearMode.value = 1;
        SMEAR.uSmearCenter.value.set(0.5, 0.5);
        SMEAR.uSmearFront.value = 0.02 + w * 1.32;
        SMEAR.uSmearWidth.value = 0.30;
        SMEAR.uSmearAmt.value = bell * 0.82;
        SMEAR.uSmearTint.value.set(0.56, 0.76, 0.96);
      } else if (look.to === LOOK.LOONEY) {
        SMEAR.uSmearMode.value = 2;
        SMEAR.uSmearCenter.value.set(0.50, 0.32);
        SMEAR.uSmearFront.value = 0.05 + w * 1.35;
        SMEAR.uSmearWidth.value = 0.28;
        SMEAR.uSmearAmt.value = bell * 0.74;
        SMEAR.uSmearTint.value.set(0.96, 0.64, 0.34);
      } else if (look.to === LOOK.NIGHT) {
        SMEAR.uSmearMode.value = 3;
        SMEAR.uSmearCenter.value.set(0.50, 0.44);
        SMEAR.uSmearFront.value = 0.04 + w * 1.35;
        SMEAR.uSmearWidth.value = 0.38;
        SMEAR.uSmearAmt.value = bell * 0.88;
        SMEAR.uSmearTint.value.set(0.24, 0.48, 0.84);
      } else if (look.to === LOOK.DAWN) {
        SMEAR.uSmearMode.value = 4;
        SMEAR.uSmearCenter.value.set(STYLE.uSunUv.value.x, STYLE.uSunUv.value.y);
        SMEAR.uSmearFront.value = 0.04 + w * 1.38;
        SMEAR.uSmearWidth.value = 0.36;
        SMEAR.uSmearAmt.value = bell * 0.68;
        SMEAR.uSmearTint.value.set(1.0, 0.82, 0.52);
      } else {
        SMEAR.uSmearAmt.value = 0;
      }
    } else {
      SMEAR.uSmearAmt.value = 0;
    }

    // Giant: legs and bob are driven by distance walked, so it stops cleanly and scrubs exactly (idles during plate holds).
    const lushPlateTrackPre = plateManager?.getTrack?.(LOOK.LUSH) || null;
    if (lushPlateTrackPre && lushArcRef.current.track !== lushPlateTrackPre && Array.isArray(lushPlateTrackPre.frames) && lushPlateTrackPre.frames.length > 1) {
      const dist = buildTrackArcLength(lushPlateTrackPre);
      if (dist) {
        lushArcRef.current = { track: lushPlateTrackPre, dist, fps: Number(lushPlateTrackPre.fps) || 24 };
      }
    }
    const sampleLushArc = (sec) => {
      const a = lushArcRef.current;
      if (!a.dist || a.dist.length < 2) return null;
      const f = Math.max(0, Math.min(a.dist.length - 1, sec * a.fps));
      const i0 = Math.floor(f), i1 = Math.min(a.dist.length - 1, i0 + 1);
      return a.dist[i0] + (a.dist[i1] - a.dist[i0]) * (f - i0);
    };
    const lushWinPre = getWorldTimeWindow(tl, LOOK.LUSH);
    const inLushTrack = Boolean(PLATE_MODE && look.to === LOOK.LUSH && lushArcRef.current.dist && lushWinPre);
    const lushSecPre = inLushTrack ? Math.max(0, t - lushWinPre.t0) : 0;
    const lushArcNow = inLushTrack ? sampleLushArc(lushSecPre) : null;
    const lushArcPrev = inLushTrack ? sampleLushArc(Math.max(0, lushSecPre - 0.05)) : null;
    const gx = giantX(t);
    const gaitGx = lushArcNow !== null ? lushArcNow : gx;
    const speed = inPlateHold
      ? 0
      : (lushArcNow !== null && lushArcPrev !== null
        ? (lushArcNow - lushArcPrev) / 0.05
        : (giantX(t + 0.05) - gx) / 0.05);
    // Finale: kneel by default; ?finale=drink previews the drinking cutscene (drink.js) while the owner picks the framing.
    // Owner 2026-12-22: in a Jira pause the tortoise keeps the pose it stopped in (the idle clip swung its head side to side).
    const kneel = DRINK_FINALE ? 0 : clamp01((t - ARRIVE) / 3.3), gait = inPlateHold ? holdGaitRef.current : Math.min(1, speed / 2.2);
    if (!inPlateHold) holdGaitRef.current = gait;
    const drink = DRINK_FINALE ? drinkState(t, ARRIVE, drinkBeatsRef.current) : null;
    const drinkW = drink?.w || 0;
    STYLE.uTouchAge.value += dt;
    STYLE.uBrushAmt.value = Math.max(0, STYLE.uBrushAmt.value - stepDt * 1.8);
    lanternReactor.update(stepDt, state.clock.elapsedTime);
    STYLE.uGiant.value.set(gx, 0, 0);
    footPuffs.tick(dt, gl.domElement.height);
    const strideWorld = giant.stride || (giant.info?.unit ? GIANT.stride * (GIANT.length / giant.info.unit) : 5.8);
    if (!footTrackerRef.current.tracker || footTrackerRef.current.stride !== strideWorld) {
      footTrackerRef.current = { stride: strideWorld, tracker: createFootstepTracker(strideWorld) };
    }
    const foot = footTrackerRef.current.tracker.update({ gx: gaitGx, gait, kneel, dt });
    if (foot.stepped) footPuffs.emit(foot.footPos);
    if (lushDiorama?.state === 'ready' && !lushColliderBuiltRef.current) {
      lushColliderBuiltRef.current = true;
      collider.setSource('lush', lushDiorama.object);
      const glbBuds = extractBudPlacementsFromScene(lushDiorama.object);
      if (glbBuds.length > 0) budBloom.setPlacements(glbBuds);
      if (PLATE_MODE && !plateOccluderRef.current) {
        plateOccluderRef.current = applyDepthOnlyOcclusion(lushDiorama.object);
        const cols = [];
        lushDiorama.object.traverse((o) => {
          if (o.isMesh && o.userData?.isDepthOccluder) cols.push(o);
          else if ((o.isMesh || o.isPoints) && !o.userData?.isDepthOccluder) o.visible = false;
        });
        plateColMeshesRef.current = cols;
      }
    }
    // Deterministically map Lush sprint issues onto reachable pods once track + COL_* + pods are ready (#7230132421, #7320495798).
    // Option B: assign top-ranked hero issues onto the 6 in-reach pods first, remaining issues onto background pods.
    const lushPlateTrack = plateManager?.getTrack?.(LOOK.LUSH) || null;
    if (budBloom.enabled && lushColliderBuiltRef.current && lushPlateTrack) {
      const tr = lushPlateTrack;
      const lushEntries = nextIssue.entriesForPods ? nextIssue.entriesForPods(LOOK.LUSH) : (nextIssue.entries ? nextIssue.entries(LOOK.LUSH) : []);
      const mapKey = `${tr.frames?.length || 0}:${budBloom.budCount}:${budBloom.inReachCount}:${lushEntries.length}:${tl.sprint?.id ?? tl.sprint?.name ?? ''}`;
      if (podMapKeyRef.current !== mapKey && (tr.frames?.length || 0) > 10) {
        podMapKeyRef.current = mapKey;
        if (budBloom.inReachCount > 0 && lushEntries.length > 0) {
          const { hero, rest } = rankHeroLushIssues(lushEntries, budBloom.inReachCount);
          budBloom.assignHeroInReachIssues(hero);
          budBloom.assignReachableIssuePods(tr, plateColMeshesRef.current, budBloom.assignWildIssues(rest), { preserveInReach: true });
        } else {
          budBloom.assignReachableIssuePods(tr, plateColMeshesRef.current, lushEntries);
        }
      }
    }
    scaleCues.update({ dt: stepDt, t: state.clock.elapsedTime, gx, footStepped: foot.stepped, footPos: foot.footPos, collider });
    const canyonWin = getWorldTimeWindow(tl, LOOK.LOONEY);
    const inOpeningGalleryPre = mode === 'film' && Boolean(openSnap.inGallery);
    const inEndingGalleryPre = mode === 'film' && Boolean(endSnap.inGallery);
    const inGalleryPre = inOpeningGalleryPre || inEndingGalleryPre;
    const looneyState = looneyRide.evaluate({
      look,
      t,
      tl,
      playing: Boolean(clock.playing && mode === 'film' && !inGalleryPre && openSnap.isLive && !endSnap.active),
      enabled: mode === 'film' && !inGalleryPre && !debugCam,
    });
    const looneyChipsActive = Boolean(looneyState.phase === 'active' && ready.current && mode === 'film' && openSnap.isLive && !endSnap.active);
    if (looneyChipsActive !== looneyOverlayActiveRef.current) {
      looneyOverlayActiveRef.current = looneyChipsActive;
      onLooneyRideChangeRef.current?.(looneyChipsActive);
    }
    canyonCrates.update({
      dt: stepDt,
      t: state.clock.elapsedTime,
      localT: Math.max(0, t - canyonWin.t0),
      active: !looneyState.hideLooneyProps && !openSnap.inGallery && !endSnap.inGallery && (look.to === LOOK.LOONEY || (look.from === LOOK.LOONEY && look.wipe < 0.99)),
    });
    cathedralPanes.update({
      dt: stepDt,
      t: state.clock.elapsedTime,
      active: !openSnap.inGallery && !endSnap.inGallery && (look.to === LOOK.DAWN || (look.from === LOOK.DAWN && look.wipe < 0.99)),
    });
    if (collider.enabled) {
      if (canyonCrates.object.visible) collider.setSource('crates', canyonCrates.object);
      else collider.removeSource('crates');
      if (cathedralPanes.object.visible) collider.setSource('panes', cathedralPanes.object);
      else collider.removeSource('panes');
    }
    if (props?.object) props.object.userData.looneyRideActive = looneyState.hideLooneyProps;
    handsRef.current?.setSkin?.(looneyState.hideLooneyProps ? 'canyon' : 'base');
    const looneyHandsChoreo = looneyState.phase === 'active'
      ? { active: true, t: Number(looneyState.videoTime) || 0, drops: looneyHandsDataRef.current?.drops || [] }
      : null;
    props?.object?.userData?.updateVisibility?.(gx);
    const headPos = giant.rig?.head ? giant.rig.head.getWorldPosition(headPosVec) : headPosVec.set(gx + 14, 22, 0);
    const lookFrozen = look.wipe < 1 || inPlateHold; // no new look-at target mid-pause
    const lookAngles = headLook.update({ gx, headPos, propsObject: props?.object, dt: stepDt, frozen: lookFrozen, kneel: Math.max(kneel, drinkW) });
    if (!inPlateHold) holdIdleTRef.current = performance.now() / 1000; // idle + neck sway stop on the pause's first frame
    giant.update({ gx: gaitGx, gait, kneel, lookAngles, lookFrozen, dt: stepDt, drink: drinkW, drinkT: drink?.clipT || 0, t: holdIdleTRef.current });
    if (drink && mode === 'film') {
      // Ripples where the mouth meets the water at each contact, small drips off the beak in the drip windows.
      const ev = drinkEvents(drinkPrevTRef.current, t, ARRIVE, drinkBeatsRef.current);
      if ((ev.contacts.length || ev.drips) && giant.rig?.jaw) {
        giant.rig.jaw.getWorldPosition(_drinkMouth);
        _drinkMouth.y = 0.12;
        for (let i = 0; i < ev.contacts.length; i++) { footPuffs.emit(_drinkMouth, { wet: true }); footPuffs.emit(_drinkMouth, { wet: true }); }
        if (ev.drips) footPuffs.emit(_drinkMouth, { wet: true });
      }
    }
    drinkPrevTRef.current = t;
    // Finale sips/drips and the hush before the first sip, from the plate's own cues (finaleSound.js).
    const finaleTrack = PLATE_MODE ? plateManager?.getTrack?.(LOOK.DAWN) : null;
    if (finaleTrack !== finaleCuesRef.current.track) finaleCuesRef.current = { track: finaleTrack, cues: finaleCues(finaleTrack) };
    const finaleWin = finaleCuesRef.current.cues ? getWorldTimeWindow(tl, LOOK.DAWN) : null;
    const finaleCue = finaleWin && t >= finaleWin.t0 ? { cues: finaleCuesRef.current.cues, localT: t - finaleWin.t0 } : null;
    // Lush reveal flash thunder, from the Lush plate's own cues.flash_t (none on plates without one).
    const lushFlashAt = PLATE_MODE ? Number(plateManager?.getTrack?.(LOOK.LUSH)?.cues?.flash_t) : NaN;
    const lushFlashWin = Number.isFinite(lushFlashAt) ? getWorldTimeWindow(tl, LOOK.LUSH) : null;
    const lushFlashCue = lushFlashWin && t >= lushFlashWin.t0 && t <= lushFlashWin.t1 ? { at: lushFlashAt, localT: t - lushFlashWin.t0 } : null;
    // Lush thuds land on the plate's own footfalls (played below, on the video's presented time): no distance beat there.
    const lushStepCue = PLATE_MODE && Boolean(plateManager?.getTrack?.(LOOK.LUSH)) && lookWeight(look, LOOK.LUSH) > 0.5;
    const stormSndWin = PLATE_MODE && stormTrack ? getWorldTimeWindow(tl, LOOK.STORM) : null;
    const stormCue = stormSndWin && t >= stormSndWin.t0 && t <= stormSndWin.t1 ? { localT: t - stormSndWin.t0, disperse: Number(stormTrack?.cues?.disperse_t) } : null;
    sound.update(dt, { t, gx: gaitGx, gait, kneel, look, arrive: ARRIVE, duration: tl.duration, strideWorld, playing: mode === 'film' && clock.playing, stormFlashCue, finaleCue, lushFlashCue, lushStepCue, stormCue });
    if (onPhaseLegend && mode === 'film' && ready.current && openSnap.isLive && !legendTracker.hasSeen(look.to)) {
      const emptyInfo = tl.emptyWorlds?.[look.to] || null;
      const touchable = !(PLATE_MODE && WORLD_PLATE_CONFIGS[look.to]?.hideLiveLayers?.includes('hands'));
      const entry = legendTracker.enter(look.to, { empty: Boolean(emptyInfo?.empty), emptyInfo, now: Date.now(), touchable });
      if (entry) onPhaseLegend(entry);
    }
    if (voice && mode === 'film' && ready.current && openSnap.isLive && clock.playing && !inPlateHold) {
      const vs = voiceStateRef.current;
      const dtClock = vs.prevT == null ? 0 : t - vs.prevT;
      const forwardStep = vs.prevT != null && dtClock > 0 && dtClock < 1.5;
      if (vs.prevT != null && dtClock < -0.5) {
        // Scrubbed backward: allow future worlds/cues/finale to speak again.
        vs.entered.clear();
        vs.firedCues.clear();
        vs.firedMirageTouches.clear();
        vs.knelt = false;
        vs.lastLookT0 = look.t0;
      }
      if (vs.lastLookT0 === null) {
        // Delay initial world-plan voice until t >= 3.2s so 'reveal-walk' ("Here we go.") finishes with breathing room!
        if (t >= 3.2) {
          vs.lastLookT0 = look.t0;
          if (!vs.entered.has(look.to)) {
            vs.entered.add(look.to);
            if (!worldLineIsCued(look.to)) voice.playWorld(look.to, { empty: Boolean(tl.emptyWorlds?.[look.to]?.empty) });
          }
        }
      } else if (look.t0 !== vs.lastLookT0) {
        vs.lastLookT0 = look.t0;
        if (forwardStep && !vs.entered.has(look.to)) {
          vs.entered.add(look.to);
          if (!worldLineIsCued(look.to)) voice.playWorld(look.to, { empty: Boolean(tl.emptyWorlds?.[look.to]?.empty) });
        }
      }
      // Scheduled in-world voice cues (e.g. Storm giant eyes reveal "What… what is that!", #7231154931).
      if (forwardStep && Array.isArray(tl.voiceCues)) {
        for (let i = 0; i < tl.voiceCues.length; i++) {
          const cue = tl.voiceCues[i];
          if (vs.firedCues.has(cue.id)) continue;
          const plateTr = plateManager?.getTrack?.(cue.look);
          const fogAtFlash = cue.id === 'lush-fogwall' && FOG_MODE === 'flash' && Number.isFinite(Number(plateTr?.cues?.flash_t));
          const mirageVo = cue.syncKey === 'mirage_vo_t' && Number.isFinite(Number(plateTr?.cues?.mirages?.[0]?.vo_t));
          const plateOffset = fogAtFlash
            ? Number(plateTr.cues.flash_t) - (668 / 24 - LUSH_FOGWALL_VOICE_OFFSET_S)   // as far before the flash as before the cut
            : mirageVo
              ? Number(plateTr.cues.mirages[0].vo_t)
              : cue.syncKey && Number.isFinite(Number(plateTr?.cues?.[cue.syncKey]))
                ? Number(plateTr.cues[cue.syncKey])
                : null;
          const cueT = plateOffset != null ? (cue.worldT0 + plateOffset) : cue.t;
          if (t >= cueT && t < cueT + 2.0) {
            vs.firedCues.add(cue.id);
            voice.play(cue.id, { look: cue.look });
          }
        }
      }
      if (!DRINK_FINALE && !plateManager?.hasWorld(LOOK.DAWN) && forwardStep && !vs.knelt && t >= ARRIVE + 0.5 && kneel >= 0.12) {
        vs.knelt = true;
        voice.play('finale-kneel', { look: LOOK.DAWN });
      }
      vs.prevT = t;
    } else if (voiceStateRef.current.prevT !== t) {
      voiceStateRef.current.prevT = t;
      voiceStateRef.current.lastLookT0 = look.t0;
    }
    const inOpeningGallery = mode === 'film' && Boolean(openSnap.inGallery);
    const inEndingGallery = mode === 'film' && Boolean(endSnap.inGallery);
    const inGallery = inOpeningGallery || inEndingGallery;
    if (!(PLATE_MODE && inGallery) && galleryHidRef.current.size) { // out of the gallery: back as they were, before the plate's hide list
      for (const o of galleryHidRef.current) o.visible = true;
      galleryHidRef.current.clear();
    }

    world.ground.material.uniforms.uTrail.value = gx - 2;
    world.ground.userData.updateLook?.(look, gl.capabilities.getMaxAnisotropy());
    world.grass.visible = !inGallery && gx > -120;
    world.fish.visible = !inGallery && t >= ARRIVE - 10;
    if (world.fish.visible) world.fish.userData.update(state.clock.elapsedTime);
    world.dust.visible = !inGallery && t >= ARRIVE - 12;
    world.dust.material.uniforms.uAmt.value = 0.25 + 0.75 * Math.max(lookWeight(look, 3), lookWeight(look, 1));

    worldAir.setVisible(!inGallery && on('dust'), gl.domElement.height || 720);
    awakening?.update(t, ARRIVE, tl.duration, state.clock.elapsedTime, gl.domElement.height || 720, inGallery);

    if (inGallery) {
      // Task 24(2)-(4) & Task 20b: Render real 3D Painting Object in Three.js gallery (slight angle, ~70% view,
      // picture light, canvas weave/impasto normal map, liquid paint ripple/bleed, 3D eruption, physical right hand).
      world.hemi.intensity = 0;
      world.sun.intensity = 0;
      world.sky.visible = false;
      // Neutralize world style uniforms in gallery so Dawn/Pencil grading never tints the hand or frame.
      STYLE.uFrom.value = 0; STYLE.uTo.value = 0; STYLE.uLookFrom.value = 0; STYLE.uLookTo.value = 0; STYLE.uWipe.value = 1;
      const gOrigin = inEndingGallery
        ? (endSnap.touchOrigin || RETICLE_ANCHOR)
        : (openSnap.eruptOrigin || RETICLE_ANCHOR);
      if (!meltWarmRef.current && inOpeningGallery && openSnap.flood !== undefined) { // upload the melt texture before the touch
        const mt = gallery.getMeltTexture?.();
        if (mt?.image?.readyState >= 2) { try { gl.initTexture(mt); } catch { /* ignore */ } meltWarmRef.current = true; }
      }
      gallery.setMelt?.(inOpeningGallery && openSnap.flood && openSnap.phase === OPENING_PHASE.TOUCH_RIPPLE ? (openSnap.elapsed || 0) : -1);
      gallery.setActive(true, {
        shimmerAmt: inEndingGallery ? endSnap.shimmerAmt : 0,
        burstAmt: inOpeningGallery && !openSnap.flood ? openSnap.burstAmt : 0, // no sparkles over the melting paint
        rippleAge: inOpeningGallery ? openSnap.rippleAge : 0,
        rippleAmt: inOpeningGallery ? openSnap.rippleAmt : 0,
        dissolveAmt: inOpeningGallery ? openSnap.dissolveAmt : 0,
        touchU: gOrigin.u,
        touchV: gOrigin.v,
        time: state.clock.elapsedTime,
        resY: gl.domElement.height,
      });

      let gPose;
      if (inEndingGallery) {
        gPose = galleryEndingPose(gOrigin.u, gOrigin.v, endSnap.handLift);
      } else if (openSnap.phase === OPENING_PHASE.PULL_THROUGH) {
        gPose = galleryPullThroughPose(gOrigin.u, gOrigin.v, openSnap.pullProgress);
      } else if (openSnap.phase === OPENING_PHASE.TOUCH_REACH || openSnap.phase === OPENING_PHASE.TOUCH_RIPPLE) {
        gPose = galleryTouchLeanPose(gOrigin.u, gOrigin.v, openSnap.touchReach);
      } else {
        gPose = galleryOpeningPose(openSnap.pushProgress);
      }

      camera.up.set(0, 1, 0);
      camera.position.set(...gPose.pos);
      camera.lookAt(gPose.target[0], gPose.target[1], gPose.target[2]);
      if (camera.near !== 0.06 || Math.abs(camera.fov - gPose.fov) > 0.01) {
        camera.near = 0.06;
        camera.fov = gPose.fov;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld();

      // Project the tortoise anchor on the angled 3D painting once entering READY so the reticle sits dead-on.
      if (inOpeningGallery && openSnap.phase === OPENING_PHASE.READY && !reticleSentRef.current && onReticlePos) {
        reticleSentRef.current = true;
        const tw = galleryTouchWorld(RETICLE_ANCHOR.u, RETICLE_ANCHOR.v, 0.002);
        _annV.set(tw.x, tw.y, tw.z).project(camera);
        onReticlePos({ u: _annV.x * 0.5 + 0.5, v: -_annV.y * 0.5 + 0.5 });
      } else if (!inOpeningGallery || openSnap.phase !== OPENING_PHASE.READY) {
        reticleSentRef.current = false;
      }

      rwRef.current = 0;
      const showOpeningTouchHand =
        inOpeningGallery &&
        (openSnap.phase === OPENING_PHASE.TOUCH_REACH ||
          openSnap.phase === OPENING_PHASE.TOUCH_RIPPLE ||
          openSnap.phase === OPENING_PHASE.PULL_THROUGH);
      if (inEndingGallery) {
        handsRef.current?.update(dt, {
          camera,
          rw: 0,
          t: state.clock.elapsedTime,
          galleryPress: {
            active: true,
            isEnding: true,
            worldTarget: galleryTouchWorld(gOrigin.u, gOrigin.v),
            reachProgress: 1,
            lift: endSnap.handLift,
            shockTremor: endSnap.shockTremor || 0,
            endingPhase: endSnap.phase,
            endingElapsed: endSnap.elapsed || 0,
          },
        });
      } else if (showOpeningTouchHand) {
        const rippleFlinch =
          openSnap.phase === OPENING_PHASE.TOUCH_RIPPLE
            ? Math.sin(Math.min(1, openSnap.elapsed / 0.55) * Math.PI) * 0.85
            : 0;
        const vortexPull = openSnap.phase === OPENING_PHASE.PULL_THROUGH ? openSnap.pullProgress : 0;
        handsRef.current?.update(dt, {
          camera,
          rw: 0,
          t: state.clock.elapsedTime,
          galleryPress: {
            active: true,
            worldTarget: galleryTouchWorld(gOrigin.u, gOrigin.v),
            reachProgress: openSnap.touchReach,
            lift: openSnap.phase === OPENING_PHASE.PULL_THROUGH ? openSnap.pullProgress * 0.42 : 0,
            rippleFlinch,
            vortexPull,
            phase: openSnap.phase,
            phaseElapsed: openSnap.elapsed || 0,
            rippleAmt: openSnap.rippleAmt || 0,
          },
        });
      } else {
        handsRef.current?.update(dt, { camera, rw: 0, t: state.clock.elapsedTime });
      }
    } else {
      gallery.setActive(false);
      world.hemi.intensity = 1.7;
      world.sun.intensity = 2.0;
      world.sky.visible = true;
      if (mode === 'film') {
        const pose = sampleCamera(tl, t);
        const pos = _camPos.set(pose.pos[0], pose.pos[1], pose.pos[2]);
        const tgt = _camTgt.set(pose.target[0], pose.target[1], pose.target[2]);
        let fov = pose.fov;
        const est = openSnap.isLive && !endSnap.active ? sampleEstablishingShot(tl, t, gx) : { weight: 0, entryKey: null, pos: [0, 0, 0], target: [0, 0, 0], fov: 28 };
        // A plate drives the camera: the establishing pick (raycasts over the forest + ground) froze the Lush -> Storm cut ~0.9 s.
        let estWeight = PLATE_MODE && plateManager?.getTrack?.(look.to) ? 0 : est.weight;
        let estPos = est.pos;
        let estTarget = est.target;
        let estFov = est.fov;
        if (estWeight > 0.001 && est.entryKey) {
          if (estPickRef.current.entryKey !== est.entryKey) {
            let pick = estPickCacheRef.current.get(est.entryKey);
            if (!pick) {
              const occluders = [
                on('props') ? propsRef.current?.object : null,
                on('props') && lushDiorama?.state === 'ready' ? lushDiorama.object : null,
                world.ground,
              ].filter(Boolean);
              pick = pickClearEstablishingPose({ gx, occluders });
              estPickCacheRef.current.set(est.entryKey, pick);
            }
            estPickRef.current = { entryKey: est.entryKey, pick };
          }
          const picked = estPickRef.current.pick;
          if (!picked || picked.skipped) {
            estWeight = 0;
          } else {
            // Keep picked offset relative to live gx as the tortoise walks through the shot
            const dx = picked.pos[0] - picked.target[0];
            estTarget = [gx + 10, picked.target[1], picked.target[2]];
            estPos = [estTarget[0] + dx, picked.pos[1], picked.pos[2]];
            estFov = picked.fov;
          }
        }
        STYLE.uEstHaze.value = estWeight;
        const rw = giant.rig ? rideWeight(t) * (1 - estWeight) : 0;
        if (estWeight > 0.001) {
          pos.set(
            pos.x + (estPos[0] - pos.x) * estWeight,
            pos.y + (estPos[1] - pos.y) * estWeight,
            pos.z + (estPos[2] - pos.z) * estWeight,
          );
          tgt.set(
            tgt.x + (estTarget[0] - tgt.x) * estWeight,
            tgt.y + (estTarget[1] - tgt.y) * estWeight,
            tgt.z + (estTarget[2] - tgt.z) * estWeight,
          );
          fov += (estFov - fov) * estWeight;
        }
        balconyRef.current?.update(dt, rw);
        if (rw > 0) {
          const r = ride.current;
          const kd = 1 - Math.exp(-Math.min(dt, 0.1) / 1.4); // slow, rock-steady walk drift damping
          const kl = 1 - Math.exp(-Math.min(dt, 0.1) / 0.24); // smooth steady look-around
          giant.rig.seat.getWorldPosition(_seat);
          const base = giant.rig.seatBaseOffset;
          const baseX = base ? gx + base.x : _seat.x;
          const baseY = base ? base.y : _seat.y;
          const baseZ = base ? base.z : _seat.z;
          // Heavily damped gentle walk drift strictly clamped to <= 0.04 m (<= 0.05 m limit), zero footfall dip.
          const rawDy = THREE.MathUtils.clamp((_seat.y - baseY) * 0.06, -0.04, 0.04);
          const rawDz = THREE.MathUtils.clamp((_seat.z - baseZ) * 0.06, -0.04, 0.04);
          if (!r.init || Math.abs(baseX - r.p.x) > 40) {
            r.driftY = rawDy;
            r.driftZ = rawDz;
            r.init = true;
          } else {
            r.driftY = THREE.MathUtils.clamp(r.driftY + (rawDy - r.driftY) * kd, -0.04, 0.04);
            r.driftZ = THREE.MathUtils.clamp(r.driftZ + (rawDz - r.driftZ) * kd, -0.04, 0.04);
          }
          // Subtle low-frequency heavy-gait footfall dip (Colossal 6a: weight, not shake) applied during live ride.
          const gaitDip = openSnap.isLive ? (foot.dip || 0) : 0;
          r.p.set(baseX, baseY + r.driftY + gaitDip, baseZ + r.driftZ);
          const lookBase = giant.rig.lookDir || _ahead.set(0.9998, 0, -0.0175);
          balconyRef.current?.syncAnchor(r.p, lookBase);

          // Pointer look-around from cantilever balcony: gentle left glance keeps lantern post at extreme left edge
          // (clear of 25%,55% lane clicks); right turn sweeps up to -56 deg + gentle upward dome lift to frame the town & head.
          // During painted Looney ride (#7621698708), freeze 3D camera rotation and map pointer/wheel to gentle video pan/zoom.
          const looneyLockCam = looneyState.active && looneyState.opacity > 0.35;
          const lookScale = (openSnap.isLive && !looneyLockCam) ? 1 : (looneyLockCam ? 0 : 0.12);
          const targetYaw = (r.lx >= 0 ? -r.lx * 0.98 : -r.lx * 0.26) * lookScale;
          const rightLift = Math.max(0, r.lx) * 0.115 * lookScale;
          const targetPitch = (-r.ly * 0.28 + rightLift) * lookScale;
          r.yaw += (targetYaw - r.yaw) * kl;
          r.pitch += (targetPitch - r.pitch) * kl;
          // Motivated per-world lens breathing around RIDE_FOV (44 deg cinema wide) — keeps giant monumental & balcony cleanly framed
          const wPen = lookWeight(look, 5), wLush = lookWeight(look, 4), wSto = lookWeight(look, 2);
          const wLoo = lookWeight(look, 6), wNig = lookWeight(look, 1), wDaw = lookWeight(look, 3);
          // Matt Nava (Journey) Border Compress -> Horizon Reveal arc across world boundaries (look.wipe 0 -> 1):
          // First 45% compresses pitch (-1.0 deg) & FOV (-1.4 deg); remaining 55% cranes up (+1.4 deg) & expands FOV (+1.8 deg).
          const inBorder = look.from !== look.to && look.wipe > 0.001 && look.wipe < 0.999;
          const borderArc = inBorder
            ? (look.wipe < 0.45
                ? -Math.sin((look.wipe / 0.45) * Math.PI)
                : Math.sin(((look.wipe - 0.45) / 0.55) * Math.PI))
            : 0;
          const borderPitch = (borderArc < 0 ? borderArc * 0.017 : borderArc * 0.024) * lookScale;
          const borderFov = (borderArc < 0 ? borderArc * 1.4 : borderArc * 1.8) * lookScale;
          const worldFov = wPen * 43 + wLush * 44 + wSto * 41 + wLoo * 45 + wNig * 42 + wDaw * 44 + borderFov;
          const worldPitch = (wPen * 0.0 + wLush * 0.012 - wSto * 0.008 + wLoo * 0.016 + wNig * 0.014 + wDaw * 0.012) * lookScale + borderPitch;
          const stormGust = wSto * (tl.emptyWorlds?.[2]?.empty ? 0.15 : 1.0);
          const gustPitch = stormGust * Math.sin(state.clock.elapsedTime * 7.3) * 0.0035;
          const gustYaw = stormGust * Math.cos(state.clock.elapsedTime * 5.9) * 0.003;
          // Motivated Steadicam Dutch roll (+-0.9 deg during Storm gusts + subtle bank on pointer look yaw)
          r.roll = (stormGust * Math.sin(state.clock.elapsedTime * 4.1) * 0.0155 - r.yaw * 0.018) * lookScale * rw;

          const dir = _ahead.copy(lookBase).normalize();
          dir.applyAxisAngle(_up, r.yaw + gustYaw);
          dir.applyAxisAngle(_side.crossVectors(dir, _up).normalize(), r.pitch - 0.035 + worldPitch + gustPitch + openSnap.pitchOffset);
          const rideTgt = _rideTgt.copy(r.p).addScaledVector(dir, 80);
          pos.lerpVectors(pos, r.p, rw);
          pos.y += Math.sin(Math.PI * rw) * 18 * (rw < 1 ? 1 : 0); // clean arc onto balcony, zero footfall dip
          tgt.lerpVectors(tgt, rideTgt, rw);
          const targetRideFov = worldFov > 10 ? worldFov : RIDE_FOV;
          const lf = leanFovRef.current;
          if (lf.lastAt > 0 && performance.now() - lf.lastAt > 3000) lf.target = 0;
          lf.current += (lf.target - lf.current) * (1 - Math.exp(-5 * Math.min(dt, 0.1)));
          const effectiveLeanFov = looneyLockCam ? 0 : lf.current;
          fov += (targetRideFov + effectiveLeanFov - fov) * rw;
          // Smoothly damp oversized video plane pan (+/-3% X, +/-2% Y) & lean zoom (max +4%) during Looney ride.
          const lpTarget = looneyState.active
            ? mapLooneyLookAround({ lx: openSnap.isLive ? r.lx : 0, ly: openSnap.isLive ? r.ly : 0, leanFov: lf.current })
            : { panX: 0, panY: 0, zoom: 1 };
          looneyPanRef.current.panX += (lpTarget.panX - looneyPanRef.current.panX) * kl;
          looneyPanRef.current.panY += (lpTarget.panY - looneyPanRef.current.panY) * kl;
          looneyPanRef.current.zoom += (lpTarget.zoom - looneyPanRef.current.zoom) * kl;
        } else {
          ride.current.init = false;
          ride.current.roll = 0;
        }
        // Task 24(5) follow-up: near = 0.08 ONLY during pitched-down calibration beat; 0.20 during normal ride
        // to preserve distant depth precision (20,000:1 vs 50,000:1) and prevent far z-fighting / edge-pass noise.
        const near = rw > 0.15 ? (openSnap.showCalibration ? 0.08 : 0.20) : 1;
        if (camera.near !== near) { camera.near = near; camera.updateProjectionMatrix(); }
        const b = back.current;
        if (b) { // ease from wherever the viewer left the camera back onto the film's path
          const k = ease(clamp01((performance.now() - b.at) / 1200));
          pos.lerpVectors(b.pos, pos, k); tgt.lerpVectors(b.target, tgt, k);
          if (k >= 1) back.current = null;
        }
        const camRoll = ride.current.roll || 0;
        camera.up.set(Math.sin(camRoll), Math.cos(camRoll), 0);
        if (openSnap.isLive && !endSnap.active) {
          collider.resolveCamera(pos, rw > 0.5 ? 1.4 : 1.8, { minGroundY: 1.5 });
        }
        camera.position.copy(pos); camera.lookAt(tgt); target.current.copy(tgt);
        if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
        rwRef.current = rw;
        const vidHandsActive = SHOW_HANDS && videoHands.update({ rw, lookId: look.to });
        if (handsRef.current?.object) handsRef.current.object.visible = !vidHandsActive;
        handsRef.current?.update(dt, {
          camera,
          rw,
          t: state.clock.elapsedTime,
          railCollider: balconyRef.current?.getRailCollider?.(),
          calibrateFlex: openSnap.handsFlex,
          isCalibrating: openSnap.showCalibration,
          headPitch: openSnap.pitchOffset || 0,
          openingPhase: openSnap.phase,
          openingElapsed: openSnap.elapsed || 0,
          looneyChoreo: looneyHandsChoreo,
          stormBrace: STYLE.uStorm.value,
          stormFlinch: cueFlinch.flinch * STYLE.uStorm.value,
          stormFlinchTremor: cueFlinch.tremor * STYLE.uStorm.value,
        });
      } else {
        controls.current?.update(dt);
        if (collider.enabled) {
          const slide = collider.resolveCamera(camera.position, 1.8, { minGroundY: 1.4 });
          if (slide.hit) {
            controls.current?.setPosition(camera.position.x, camera.position.y, camera.position.z, false);
          }
        }
        rwRef.current = 0;
        handsRef.current?.update(dt, { camera, rw: 0, t: state.clock.elapsedTime });
      }
    }
    if (debugCam) {
      // ?cam=r32entry|r32hero|r32deep (#7148016429): lock camera at exact Blender R3.2 station for side-by-side review
      gallery.setActive(false);
      world.hemi.intensity = 1.7;
      world.sun.intensity = 2.0;
      world.sky.visible = true;
      giant.object.visible = false;
      balconyRef.current?.update(dt, 0);
      if (handsRef.current?.object) handsRef.current.object.visible = false;
      videoHands.update({ rw: 0, lookId: LOOK.LUSH });
      STYLE.uFrom.value = LOOK.LUSH;
      STYLE.uTo.value = LOOK.LUSH;
      STYLE.uLookFrom.value = LOOK.LUSH;
      STYLE.uLookTo.value = LOOK.LUSH;
      STYLE.uWipe.value = 1;
      STYLE.uRadius.value = 1e6;
      camera.up.set(0, 1, 0);
      camera.position.set(...debugCam.pos);
      camera.lookAt(debugCam.target[0], debugCam.target[1], debugCam.target[2]);
      if (Math.abs(camera.fov - debugCam.fov) > 0.01 || camera.near !== 0.5) {
        camera.fov = debugCam.fov;
        camera.near = 0.5;
        camera.updateProjectionMatrix();
      }
      const pureLush = { from: LOOK.LUSH, to: LOOK.LUSH, wipe: 1 };
      lushDiorama?.update(debugCam.pos[0], pureLush, camera.position, STYLE.uFront.value, 1e6);
      STYLE.uLushDioramaActive.value = lushDiorama?.isActive ? 1 : 0;
      world.ground.position.y = lushDiorama?.isActive ? -2.4 : 0;
      if (lushDiorama?.isActive && !debugDiagLoggedRef.current) {
        debugDiagLoggedRef.current = true;
        logDioramaMeshDiagnostics(lushDiorama.object, camera);
      }
    } else {
      giant.object.visible = true;
      if (!PLATE_MODE || look.to === LOOK.LUSH) {
        lushDiorama?.update(gx, look, camera.position, STYLE.uFront.value, STYLE.uRadius.value);
      } else if (lushDiorama?.object) {
        lushDiorama.object.visible = false;
      }
      STYLE.uLushDioramaActive.value = lushDiorama?.isActive ? 1 : 0;
      world.ground.position.y = lushDiorama?.isActive ? -2.4 : 0;
    }
    // Hide distant procedural landmarks (white Dawn Cathedral, ocean, awakening streams, shore grass)
    // while Lush diorama is active so the enclosed-forest horizon is never broken (#7149180656).
    if (looneySky) {
      const inLooney = !looneyState.hideLooneyProps && openSnap.isLive && !endSnap.active && (look.to === LOOK.LOONEY || (look.from === LOOK.LOONEY && look.wipe < 0.99));
      looneySky.setVisible(inLooney, gx);
      if (inLooney && look.to === LOOK.LOONEY && look.wipe >= 0.99) {
        world.sky.visible = false;
      }
    }
    // Data-driven multi-world video plate driver (#7195795713, #7230681516):
    // Evaluates the active world's config entry in WORLD_PLATE_CONFIGS, hides its configured live layers
    // once warm-up finishes, and seamlessly restores live layers for any unplated world.
    const inRetroBackdrop = mode === 'film' && Boolean(endSnap.isRetro);
    const rawPlateRes = (plateManager && !inRetroBackdrop)
      ? plateManager.update(camera, { look: look.to, fromLook: look.from, wipe: look.wipe, t, tl, dt: stepDt, playing: clock.playing, rate: clock.rate, inGallery, mode, ready: ready.current })
      : { active: false, look: null, config: null, layer: null, hideSet: null, localT: 0, mediaTime: 0, t0: 0, plateStep: null, wipingOut: false };
    if (inRetroBackdrop && plateManager) {
      for (const id of [LOOK.LUSH, LOOK.STORM, LOOK.DAWN]) {
        const l = plateManager.getLayer?.(id);
        if (l?.object) l.object.visible = false;
      }
    }
    const plateRes = rawPlateRes;
    {
      const fs = finaleShotRef.current;
      if (plateRes.active && plateRes.look === LOOK.DAWN) {
        const mt = plateRes.mediaTime || 0;
        if (mt < FINALE_SHOT_AT - 1) fs.taken = false; // replay or scrub back: take it again
        else if (!fs.taken && mt >= FINALE_SHOT_AT) { fs.taken = true; fs.pending = true; glRef.current = gl; }
      }
    }
    const plateActive = Boolean(plateRes.active);
    const inStormPlate = plateActive && plateRes.look === LOOK.STORM;
    const inFinalePlate = plateActive && plateRes.look === LOOK.DAWN;
    const stormRainFade = inStormPlate ? (1 - clamp01((plateRes.mediaTime - 17.5) / 1.7)) : 1;
    const finaleSample = inFinalePlate ? sampleFinaleOverlay(finaleOverlayRef.current, plateRes.mediaTime) : null;
    const hideSet = (plateActive && ready.current)
      ? (inFinalePlate && finaleSample ? RIDER_HIDE_LIVE_LAYERS_SET : plateRes.hideSet)
      : null;

    if (inStormPlate) {
      applyStormRiderViewOffset(camera, true);
      stormViewActiveRef.current = true;
    } else if (stormViewActiveRef.current) {
      applyStormRiderViewOffset(camera, false);
      stormViewActiveRef.current = false;
    }

    // Clear any lingering Storm mirage touch when leaving Storm (so Finale hands stay resting on the rail).
    if (!(plateActive && plateRes.look === LOOK.STORM)) {
      handsRef.current?.syncMirageTouch?.('R', -1);
    }
    // Trigger or deterministically sync live mirage hand touch at track cues.mirages[].touch_t.
    if (plateActive && plateRes.look === LOOK.STORM && mode === 'film' && ready.current && openSnap.isLive && !inPlateHold) {
      const mirages = plateManager?.getTrack?.(LOOK.STORM)?.cues?.mirages;
      if (Array.isArray(mirages)) {
        const vs = voiceStateRef.current;
        let syncedAny = false;
        for (let i = 0; i < mirages.length; i++) {
          const m = mirages[i];
          const mid = m?.id || `mirage-${i}`;
          const touchAt = Number(m?.touch_t);
          if (!Number.isFinite(touchAt)) continue;
          const handSide = /^l/i.test(String(m?.side || 'R')) ? 'L' : 'R';
          if (clock.playing) {
            const touchT = plateRes.t0 + touchAt;
            if (!vs.firedMirageTouches.has(mid) && t >= touchT && t < touchT + 1.5) {
              vs.firedMirageTouches.add(mid);
              handsRef.current?.triggerMirageTouch?.(handSide, {
                targetBalc: m.targetBalc ?? null,
                touchUv: m.touch_uv ?? null,
              });
            }
          }
          // Deterministic mediaTime sync so scrubbing / ?at=N&freeze=1 shows exact mirage touch frame
          if (plateRes.mediaTime >= touchAt && plateRes.mediaTime <= touchAt + 2.65) {
            handsRef.current?.syncMirageTouch?.(handSide, plateRes.mediaTime - touchAt, {
              targetBalc: m.targetBalc ?? null,
              touchUv: m.touch_uv ?? null,
            });
            syncedAny = true;
          }
        }
        if (!syncedAny && !clock.playing) {
          handsRef.current?.syncMirageTouch?.('R', -1);
        }
      }
    }

    // Lock foreground viewmodel & rail shading directly to Storm whenever Storm plate is active (prevents warm Lush
    // orange-gold light from carrying over at 29.0 s while uFront sits hundreds of units away, #7661540336).
    if (plateActive && plateRes.look === LOOK.STORM) {
      STYLE.uFrom.value = LOOK.STORM;
      STYLE.uTo.value = LOOK.STORM;
      STYLE.uLookFrom.value = LOOK.STORM;
      STYLE.uLookTo.value = LOOK.STORM;
      STYLE.uWipe.value = 1;
      STYLE.uRadius.value = 1e6;
      STYLE.uStorm.value = tl.emptyWorlds?.[LOOK.STORM]?.empty ? 0.15 : 1.0;
      STYLE.uStormWet.value = clamp01(STYLE.uStorm.value * (1 - calmAmt * 0.75) * Math.min(1.15, Math.max(0.25, sprintMetrics.storm.rainIntensity))) * stormRainFade;
    } else if (inFinalePlate || inRetroBackdrop) {
      STYLE.uStorm.value = 0;
      STYLE.uStormWet.value = 0;
    }

    const hideFarForLush = Boolean(lushDiorama?.isActive) || (plateActive && Boolean(plateRes.hideSet?.has('cathedral')));
    const activeCathedral = cathedral ? cathedral.object : world.cathedral;
    if (activeCathedral) activeCathedral.visible = !hideFarForLush;
    if (world.ocean) world.ocean.visible = !hideFarForLush;
    if (awakening?.object) awakening.object.visible = !hideFarForLush;
    if (world.grass) world.grass.visible = !hideFarForLush;
    if (props?.object && (debugCam || PLATE_MODE)) props.object.visible = !hideFarForLush;

    if (plateManager) {
      if (hideSet) {
        if (hideSet.has('sky')) world.sky.visible = false;
        if (hideSet.has('ground')) world.ground.visible = false;
        if (hideSet.has('fish')) world.fish.visible = false;
        if (hideSet.has('dust')) world.dust.visible = false;
        if (hideSet.has('front')) world.front.visible = false;
        if (hideSet.has('footPuffs')) footPuffs.visible = false;
        if (hideSet.has('hands')) {
          if (handsRef.current?.object) handsRef.current.object.visible = false;
          videoHands.update({ rw: 0, lookId: look.to });
        }
        // Rider view: the live tortoise stays, seated under the plate camera (head/shell in the right periphery).
        // Under ?walk=heavy (#7877585250), move shell/house/rail/hands together via a derived _walkCam so the
        // real plate camera stays untouched and the plate crop never exposes an edge.
        const wc = walkCamRef.current;
        wc.active = false;
        const heavy = (WALK_HEAVY && inLushTrack && !hideSet.has('giant'))
          ? sampleHeavyWalk(gaitGx, footTrackerRef.current.stride, { playing: Boolean(clock.playing && !inPlateHold), fovDeg: camera.fov || 44 })
          : null;
        let riderCam = camera;
        let riderRoll = 0;
        if (heavy?.active) {
          wc.cam.copy(camera);
          wc.cam.position.copy(camera.position);
          wc.cam.quaternion.copy(camera.quaternion);
          wc.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
          wc.fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
          wc.cam.position.addScaledVector(wc.up, -heavy.dipM);
          wc.rollQ.setFromAxisAngle(wc.fwd, heavy.rollRad);
          wc.cam.quaternion.premultiply(wc.rollQ);
          wc.cam.updateMatrixWorld(true);
          riderCam = wc.cam;
          riderRoll = heavy.rollRad;
          wc.active = true;
        }
        // Opening hands scene: the rider leans on the rail (balcony and tortoise come closer) and straightens as the eyes rise.
        const ld = lookDownRef.current;
        ld.k = mode === 'film' && !openSnap.isLive && openSnap.pitchOffset ? Math.min(1, openSnap.pitchOffset / FLOOD_TIMING.handsPitch) : 0;
        if (ld.k > 0) {
          ld.cam.copy(camera); camera.getWorldDirection(ld.fwd).setY(0).normalize();
          ld.cam.position.addScaledVector(ld.fwd, -RAIL_LEAN * ld.k); ld.cam.updateMatrixWorld(true);
          riderCam = ld.cam;
        }
        const riderGiant = !hideSet.has('giant') && seatGiantUnderCamera(giant.object, giant.rig, riderCam, RIDER_VIEW_YAW, riderRoll);
        if (typeof window !== 'undefined' && WALK_HEAVY) {
          window.__sfWalkHeavy = {
            flag: WALK_HEAVY,
            inLushTrack,
            active: Boolean(heavy?.active),
            t: +t.toFixed(3),
            gaitGx: +gaitGx.toFixed(3),
            stride: +(footTrackerRef.current.stride || 0).toFixed(3),
            rollRad: +(heavy?.rollRad || 0).toFixed(6),
            dipM: +(heavy?.dipM || 0).toFixed(6),
            neckYawRad: +(heavy?.neckYawRad || 0).toFixed(6),
            neckPitchRad: +(heavy?.neckPitchRad || 0).toFixed(6),
          };
        }
        if (riderGiant && heavy?.active && giant.rig?.head) {
          giant.rig.head.rotation.y += heavy.neckYawRad;
          giant.rig.head.rotation.x += heavy.neckPitchRad;
          giant.rig.head.updateMatrixWorld(true);
        }
        if (riderGiant && inFinalePlate && finaleSample) {
          giant.object.position.y += FINALE_HEAD_LIFT_M;
          if (finaleSample.head_drop_px > 0) {
            const dHead = giant.rig?.head
              ? giant.rig.head.getWorldPosition(headPosVec).distanceTo(riderCam.position)
              : 34.8;
            giant.object.position.y += headDropWorldOffset(
              finaleSample.head_drop_px,
              dHead || 34.8,
              camera.fov || 54.849,
              1080,
              resolveFinaleCal().s,
            );
          }
          giant.object.updateMatrixWorld(true);
        }
        giant.object.visible = riderGiant;
        if (balconyRef.current?.object) {
          if (hideSet.has('balcony')) {
            balconyRef.current.object.visible = false;
          } else {
            // Beams stay hidden: the tortoise is turned RIDER_VIEW_YAW under the square balcony, so they'd miss the shell.
            balconyRef.current.syncToCamera(riderCam, false, riderRoll);
            balconyRef.current.update(dt, 1);
            if (inFinalePlate && finaleSample) balconyRef.current.setBurn?.(finaleSample.lamp);
            balconyRef.current.object.visible = true;
          }
        }
        // Keep giant head/neck clear of the balcony rider deck/rail/posts
        const giantClear = enforceGiantClearOfBalcony(giant, balconyRef.current);
        if (typeof window !== 'undefined') {
          window.__sfCollision = {
            ...(window.__sfCollision || {}),
            giantHeadVsBalcony: giantClear,
          };
        }
        const plate = plateManager.getLayer?.(LOOK.LUSH);
        if (ld.k > 0) {
          camera.rotateX(openSnap.pitchOffset);
          camera.near = 0.08; camera.updateProjectionMatrix();
          plate?.setTilt?.(camera, openSnap.pitchOffset, Math.min(1, ld.k * 12), ld.still);
        } else plate?.setTilt?.(camera, 0, 0, null);
        if (hideSet.has('scaleCues')) scaleCues.object.visible = false;
        if (hideSet.has('stormLightning')) stormLightning.object.visible = false;
        if (hideSet.has('looneySky')) looneySky?.setVisible(false, gx);
        if (hideSet.has('worldAir')) worldAir.setVisible(false, gl.domElement.height || 720);
        if (plateRes.wipingOut) {
          // Keep live 3D Looney crates/props hidden behind the outgoing plate + paint smear until the wipe finishes (#7661540336).
          canyonCrates.object.visible = false;
          if (props?.object) props.object.visible = false;
        }
        if (plateRes.plateStep?.resumed && Number.isFinite(plateRes.plateStep.mediaTime)) {
          clock.seek(plateRes.t0 + plateRes.plateStep.mediaTime);
        }
      } else if (!plateActive) {
        if (lushDiorama?.object) lushDiorama.object.visible = false;
        // Restore camera.far = 4000 (plate tracks may set far = 2000, which clips the 3200-radius world.sky to black, #7218306064)
        if (camera.far < 3900) {
          camera.far = 4000;
          camera.updateProjectionMatrix();
        }
        world.sky.visible = !inGallery;
        world.ground.visible = true;
        world.front.visible = true;
        footPuffs.visible = true;
        giant.object.visible = !debugCam;
        if (balconyRef.current?.object) balconyRef.current.object.visible = !inRetroBackdrop;
        scaleCues.object.visible = !inRetroBackdrop;
        stormLightning.object.visible = !inRetroBackdrop;
      }
    }

    if (inRetroBackdrop) {
      SMEAR.uSmearAmt.value = 0;
      finaleFadeMesh.visible = false;
      applyFinaleViewOffset(camera, null);
      applyStormRiderViewOffset(camera, false);
      finaleViewActiveRef.current = false;
      stormViewActiveRef.current = false;
      STYLE.uFrom.value = LOOK.DAWN;
      STYLE.uTo.value = LOOK.DAWN;
      STYLE.uLookFrom.value = LOOK.DAWN;
      STYLE.uLookTo.value = LOOK.DAWN;
      STYLE.uWipe.value = 1;
      STYLE.uRadius.value = 1e6;
      STYLE.uStorm.value = 0;
      STYLE.uStormWet.value = 0;
      giant.update({
        gx: 44,
        gait: 0,
        kneel: 0,
        lookAngles: { yaw: 0, pitch: 0 },
        lookFrozen: true,
        dt: stepDt,
        drink: 1,
        drinkT: state.clock.elapsedTime % 12,
      });
      giant.object.visible = true;
      world.sky.visible = true;
      world.ground.visible = true;
      if (world.ocean) world.ocean.visible = true;
      if (activeCathedral) activeCathedral.visible = true;
      awakening?.update(tl.duration - 2, ARRIVE, tl.duration, state.clock.elapsedTime, gl.domElement.height || 720, false);
      if (awakening?.object) awakening.object.visible = true;
      if (world.grass) world.grass.visible = false;
      if (lushDiorama?.object) lushDiorama.object.visible = false;
      if (balconyRef.current?.object) balconyRef.current.object.visible = false;
      if (handsRef.current?.object) handsRef.current.object.visible = false;
      camera.up.set(0, 1, 0);
      camera.position.set(14, 46, -156);
      camera.lookAt(108, 26, 0);
      camera.fov = 44;
      camera.near = 1;
      camera.far = 4000;
      camera.updateProjectionMatrix();
    }

    // Update Lush live pods & tapered vines AFTER plateManager.update(camera) sets the exact
    // lush.track.json camera pose & plateRes.localT (#7680318364).
    camera.updateMatrixWorld();
    const lushWin = getWorldTimeWindow(tl, LOOK.LUSH);
    const lushPlated = Boolean(!debugCam && plateManager?.hasWorld?.(LOOK.LUSH));
    const lushPlateActive = Boolean(plateActive && plateRes.look === LOOK.LUSH);
    const lushActive = resolveLushBudActive({
      inGallery: openSnap.inGallery || endSnap.inGallery,
      lushPlated,
      plateActive,
      plateLook: plateRes.look,
      lushLook: LOOK.LUSH,
      dioramaActive: Boolean(lushDiorama?.isActive),
      lookFrom: look.from,
      lookTo: look.to,
      lookWipe: look.wipe,
    });
    // Sample pendulums & auto-bloom/glow on the EXACT presented video mediaTime that drove the
    // camera (plateRes.mediaTime), never the wall clock (plateRes.localT), so pods & camera stay
    // locked on slow GPUs with zero drift (#7718778630).
    {
      // Owner 2026-12-22: the thuds follow the tortoise's footfalls = the plate's walk-bob dips, on the presented mediaTime.
      const lt = lushPlateActive && Number.isFinite(plateRes.mediaTime) ? plateRes.mediaTime : null;
      const prev = lushStepPrevRef.current;
      if (lt !== null && clock.playing && mode === 'film') {
        for (const at of plateFootfalls(plateManager?.getTrack?.(LOOK.LUSH))) if (cueCrossed(at, prev, lt)) sound.playFootstep(LOOK.LUSH);
      }
      lushStepPrevRef.current = lt;
    }
    const lushLocalT = (lushPlateActive && Number.isFinite(plateRes.mediaTime))
      ? plateRes.mediaTime
      : ((lushPlateActive && Number.isFinite(plateRes.localT)) ? plateRes.localT : Math.max(0, t - lushWin.t0));
    budBloom.update({
      dt: stepDt,
      t: state.clock.elapsedTime,
      gx: PLATE_MODE ? camera.position.x : gx,
      cameraPos: camera.position,
      camera,
      lushLocalT,
      handPoints: handsRef.current?.getContactPoints?.() || null,
      active: lushActive,
    });
    {
      const on = Boolean(plateActive && plateRes.layer && !inGallery && mode === 'film' && openSnap.isLive && !endSnap.active);
      forest.object.visible = on;
      if (on) {
        if (lushPlateActive) { // winding the film back gives the flowers their light again
          if (lushLocalT < 0.5 && forest.lit) forest.reset();
          if (lushLocalT < (forest.lastT ?? 0) - 0.65) budBloom.resetWild();
          forest.lastT = lushLocalT;
        }
        const lampW = balconyRef.current?.getLamp?.(lampPos.current) || null;
        const f = forest.update(clock.playing ? stepDt : Math.min(stepDt, 0.05), { camera, lampW, plates: [plateRes.layer.plateQuad?.material.uniforms], aspect: (STYLE.uRes.value.x || 16) / (STYLE.uRes.value.y || 9) });
        balconyRef.current?.setBurn?.(f.burn);
        if (typeof window !== 'undefined') window.__sfForest = [forest.lit, +f.burn.toFixed(2)];
      }
    }
    if (pendingLushFocusRef.current && lushActive) {
      const req = pendingLushFocusRef.current;
      pendingLushFocusRef.current = null;
      const pf = budBloom.getPodFocusData?.(req.podIndex);
      if (pf) {
        const dprFocus = gl.getPixelRatio() || 1;
        const fw = STYLE.uRes.value.x / dprFocus;
        const fh = STYLE.uRes.value.y / dprFocus;
        budBloom.triggerAt(req.podIndex, STYLE.uTime.value);
        camera.updateMatrixWorld();
        const proj = projectToScreen(pf.worldPos, camera, fw || 1280, fh || 720);
        const primary = req.issueEntry;
        const related = nextIssue.related ? nextIssue.related(LOOK.LUSH, primary.issue.key, 3) : [];
        const relatedSpots = pickRelatedSpots(pf.worldPos, related, propsRef.current?.object?.userData?.anchors, tl.candles);
        activeAnnRef.current = { at: req.at, worldPos: pf.worldPos.clone(), bboxCorners: [], relatedSpots, look: LOOK.LUSH };
        onTouch?.({
          ...primary,
          extraIssues: req.extraIssues || [],
          glow: pf.glow,
          podName: pf.name,
          look: LOOK.LUSH,
          x: proj.visible ? proj.x : (fw || 1280) * 0.5,
          y: proj.visible ? proj.y : (fh || 720) * 0.45,
          at: req.at,
          related,
          isSample: tl.sprint?.source === 'demo',
          forcePause: true,
        });
        sound.playBrushChime?.(LOOK.LUSH, 1.2, 0);
        voiceRef.current?.playTouch({ issue: primary.issue, why: primary.why, look: LOOK.LUSH, empty: false });
      }
    }
    // Stage Lush v12 passing-touch hands against the EXACT same presented mediaTime (lushLocalT)
    // and plate camera that drove budBloom.update (#7728535268).
    // On the first balcony the hands are seen only in the opening; they let go of the rail as the eyes come up.
    const handsK = lookDownRef.current.k, rail = balconyRef.current?.object?.userData?.frontRail;
    if (!inGallery && !debugCam && (hideSet || lushActive) && !hideSet?.has('hands')) {
      handsRef.current?.update(dt, {
        camera: walkCamRef.current.active ? walkCamRef.current.cam : camera,
        rw: hideSet ? 1 : rwRef.current,
        t: inPlateHold ? holdIdleTRef.current : state.clock.elapsedTime,
        holdFrozen: inPlateHold,
        railCollider: balconyRef.current?.object?.visible ? balconyRef.current?.getRailCollider?.() : null,
        anchorLift: balconyRef.current?.object?.visible ? (balconyRef.current.anchorLift || 0) : 0,
        calibrateFlex: openSnap.handsFlex,
        isCalibrating: openSnap.phase === OPENING_PHASE.HANDS,
        headPitch: openSnap.pitchOffset || 0,
        openingPhase: openSnap.phase,
        openingElapsed: openSnap.elapsed || 0,
        lushChoreo: lushActive ? { active: true, lushLocalT, pods: budBloom.getInReachPods() } : null,
        livePods: lushActive ? budBloom.getInReachPods() : null,
        // opening HANDS (flood): the live rail rig, so builder's palm-face-up look can play as the eyes open
        railOffset: (rail && handsK > 0 && !(PLATE_MODE && (openSnap.phase === OPENING_PHASE.HANDS || openSnap.phase === OPENING_PHASE.REVEAL))) ? handsOffRail(rail, handsK) : null,
        frontRail: rail || null,
        stormBrace: STYLE.uStorm.value,
        stormFlinch: cueFlinch.flinch * STYLE.uStorm.value,
        stormFlinchTremor: cueFlinch.tremor * STYLE.uStorm.value,
      });
      if (lushActive) {
        budBloom.applyPodYields?.(handsRef.current?.getPodYields?.(), clock.playing ? stepDt : 0, {
          camera: walkCamRef.current.active ? walkCamRef.current.cam : camera,
          handPoints: handsRef.current?.getContactPoints?.() || null,
        });
      }
      if (typeof window !== 'undefined') {
        const hCol = handsRef.current?.getCollisionTelemetry?.() || null;
        window.__sfCollision = {
          ...(window.__sfCollision || {}),
          t: +t.toFixed(3),
          look: plateActive ? plateRes.look : look.to,
          handsVsRail: hCol?.rail || null,
          handsVsLantern: hCol?.lantern || null,
          handsVsPosts: hCol?.posts || null,
          handsVsPod: hCol?.pod || null,
          handsVsMirage: hCol?.mirage || null,
          handsVsPainting: hCol?.painting || null,
          handsVsTap: hCol?.tap || null,
          cameraVsWorld: collider.getStats?.() || null,
        };
      }
    }
    if (inFinalePlate && finaleSample) {
      applyFinaleViewOffset(camera, finaleSample);
      finaleViewActiveRef.current = true;
    } else if (finaleViewActiveRef.current) {
      applyFinaleViewOffset(camera, null);
      balconyRef.current?.setBurn?.(1);
      finaleViewActiveRef.current = false;
    }
    if (inFinalePlate) {
      const finaleTr = plateManager?.getTrack?.(LOOK.DAWN);
      const fadeStart = Number(finaleTr?.cues?.fade_t);
      const fadeEnd = Number(finaleTr?.cues?.end_t) || 27.5;
      if (Number.isFinite(fadeStart) && plateRes.mediaTime >= fadeStart) {
        const op = clamp01((plateRes.mediaTime - fadeStart) / Math.max(0.05, fadeEnd - fadeStart));
        finaleFadeMesh.material.uniforms.uOpacity.value = op;
        finaleFadeMesh.visible = op > 0.002;
      } else {
        finaleFadeMesh.visible = false;
      }
    } else if (finaleFadeMesh.visible) {
      finaleFadeMesh.visible = false;
    }
    if (hideSet && BLOOM_TEST && !bloomTestFiredRef.current && plateRes.look === LOOK.LUSH && plateRes.localT >= 8.5 && lushColliderBuiltRef.current) {
      bloomTestFiredRef.current = true;
      const res = budBloom.triggerNearestInView(camera, state.clock.elapsedTime, {
        maxNdcX: 0.5,
        maxNdcY: 0.65,
        maxDist: 360,
        occluders: plateColMeshesRef.current,
      });
      console.info('[bloomtest]', JSON.stringify(res));
    }

    const fogStormWin = getWorldTimeWindow(tl, LOOK.STORM);
    const fogWallState = lushFogWall.update({
      t,
      lushT0: lushWin.t0,
      lushDuration: Math.max(1.0, lushWin.t1 - lushWin.t0),
      stormT0: Number.isFinite(fogStormWin?.t0) ? fogStormWin.t0 : lushWin.t1,
      lushLocalT: lushPlateActive ? lushLocalT : null,
      mode: FOG_MODE,
      flashT: PLATE_MODE ? Number(plateManager?.getTrack?.(LOOK.LUSH)?.cues?.flash_t) : NaN,
      camera,
      time: state.clock.elapsedTime,
      inGallery: inGallery || mode !== 'film' || !openSnap.isLive || endSnap.active,
    });
    if (typeof window !== 'undefined') window.__sfFogWall = fogWallState;

    // Painted Looney Ride Video Integration (#7621698708):
    // Preloads during Storm, holds frame 0 during wipe-in, plays synced to film clock during Looney,
    // holds last frame during wipe-out, hides all replaced 3D objects, and keeps live hands + UI + sound active.
    const viewAspect = (STYLE.uRes.value.x || gl.domElement.width || 1280) / Math.max(1, STYLE.uRes.value.y || gl.domElement.height || 720);
    const looneyUpd = looneyRide.update(looneyState, {
      viewAspect,
      panX: looneyPanRef.current.panX,
      panY: looneyPanRef.current.panY,
      zoom: looneyPanRef.current.zoom,
      dt,
    });
    {
      const showSpots = Boolean(looneyState.phase === 'active' && looneyUpd?.visible && (looneyState.opacity ?? 1) > 0.9 && mode === 'film' && !inGallery);
      if (showSpots) {
        const dprL = gl.getPixelRatio() || 1;
        const vEl = looneyRide.videoEl;
        const vt = (looneyUpd.usingVideo && vEl && Number.isFinite(vEl.currentTime)) ? vEl.currentTime : (Number(looneyState.videoTime) || 0);
        looneySpotsRef.current = computeLooneyAnchorSpots(looneyAnchorDataRef.current, sprintPartition[LOOK.LOONEY] || [], {
          videoTime: vt,
          uv: looneyUpd.uv,
          width: STYLE.uRes.value.x / dprL,
          height: STYLE.uRes.value.y / dprL,
        });
      } else if (looneySpotsRef.current.length) {
        looneySpotsRef.current = [];
      }
    }
    if (looneyState.hideLooneyFront && look.to === LOOK.LOONEY) {
      world.front.visible = false;
    }
    if (looneyState.hide3D && ready.current && !inGallery && mode === 'film' && !debugCam) {
      looneyWasHiddenRef.current = true;
      giant.object.visible = false;
      if (balconyRef.current?.object) balconyRef.current.object.visible = false;
      if (props?.object) props.object.visible = false;
      if (activeCathedral) activeCathedral.visible = false;
      if (world.ocean) world.ocean.visible = false;
      if (awakening?.object) awakening.object.visible = false;
      world.sky.visible = false;
      world.ground.visible = false;
      world.front.visible = false;
      world.dust.visible = false;
      world.fish.visible = false;
      world.grass.visible = false;
      footPuffs.visible = false;
      scaleCues.object.visible = false;
      stormLightning.object.visible = false;
      looneySky?.setVisible(false, gx);
      worldAir.setVisible(false, gl.domElement.height || 720);
    } else if (looneyWasHiddenRef.current && !plateActive) {
      looneyWasHiddenRef.current = false;
      world.sky.visible = !inGallery;
      world.ground.visible = true;
      if (!looneyState.hideLooneyFront || look.to !== LOOK.LOONEY) world.front.visible = true;
      footPuffs.visible = true;
      giant.object.visible = !debugCam;
      if (balconyRef.current?.object) balconyRef.current.object.visible = true;
      if (props?.object && !debugCam && !PLATE_MODE) props.object.visible = true;
      scaleCues.object.visible = true;
      stormLightning.object.visible = true;
    }

    // The gallery room hides the outdoor world. Drawing it there built its shaders on the first frame after the walk-in
    // (8.7 s freeze on an HD 520), since the plated film never draws it and so never warms it.
    if (PLATE_MODE && inGallery) {
      const hid = galleryHidRef.current;
      for (const o of [world.ocean, scaleCues.object, world.ground, world.front, world.dust, world.fish]) {
        if (o?.visible) { o.visible = false; hid.add(o); }
      }
    }
    const noFinaleRain = inFinalePlate || inRetroBackdrop || look.to === LOOK.DAWN;
    stormRain.update(stepDt, {
      camera,
      stormWeight: noFinaleRain ? 0 : Math.max(STYLE.uStorm.value * stormRainFade, fogWallState.rainBoost || 0),
      calm: calmAmt,
      intensityScale: sprintMetrics.storm.rainIntensity,
      flash: Math.max(STYLE.uStormFlash.value, (fogWallState.flash || 0) * 0.65),
      time: state.clock.elapsedTime,
      railBox: balconyRef.current?.railBox,
      railTopY: balconyRef.current?.railTopY,
      balconyActive: Boolean(balconyRef.current?.object?.visible),
      inGallery: inGallery || mode !== 'film' || !openSnap.isLive || endSnap.active,
    });

    // In-world micro-annotations: throttled (~8 Hz) hover raycast against touchRoots only + per-frame 3D projection.
    const annCb = annotationBridge?.current?.onFrame;
    const hp = hoverPtrRef.current;
    const hs = hoverStateRef.current;
    const needsHoverRay = mode === 'film' && ready.current && openSnap.isLive && !endSnap.active && hp.inside && !looneyState.blockTouch;
    const nowMs = performance.now();
    if (needsHoverRay) {
      if (nowMs - hs.lastRay >= HOVER_INTERVAL_MS) {
        hs.lastRay = nowMs;
        const rect = gl.domElement.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          // Generous 60px@1080p screen-space hover for Lush pods, Cartoon Canyon crates, and Drowned Cathedral panes
          const hx = hp.x - rect.left;
          const hy = hp.y - rect.top;
          const podHover = !INTERACT_OFF
            ? (
              budBloom.enabled && lushActive
                ? budBloom.pickNearestInScreenSpace(hx, hy, rect.width, rect.height, camera, { radiusPx1080: 60, occluders: plateColMeshesRef.current })
                : canyonCrates.enabled && look.to === LOOK.LOONEY
                  ? canyonCrates.pickNearestInScreenSpace(hx, hy, rect.width, rect.height, camera, { radiusPx1080: 60 })
                  : cathedralPanes.enabled && look.to === LOOK.DAWN
                    ? cathedralPanes.pickNearestInScreenSpace(hx, hy, rect.width, rect.height, camera, { radiusPx1080: 60 })
                    : null
            )
            : null;
          if (podHover) {
            hs.streak = Math.min(4, (hs.streak || 0) + 1);
            hs.worldPos = (podHover.worldPos || podHover.bud?.pos || podHover.slot?.pos).clone();
            hs.look = look.to;
            hs.isJira = true;
            hs.podHover = podHover;
            if (STYLE.uBrushAmt.value < 0.05) {
              gl.domElement.style.cursor = 'pointer';
              setHint(
                podHover.kind === 'crate' ? 'Click crate to inspect added issue'
                  : podHover.kind === 'pane' ? 'Click pane to inspect sprint issue'
                    : (podHover.issues.length > 0 ? 'Click pod to inspect issue' : 'Click pod to bloom'),
              );
            }
          } else {
            hs.podHover = null;
            _hoverNdc.set(((hp.x - rect.left) / rect.width) * 2 - 1, -((hp.y - rect.top) / rect.height) * 2 + 1);
            _hoverRay.setFromCamera(_hoverNdc, camera);
            // Hover skips the skinned giant and hands: 8 Hz skinned raycast is costly and hands must not swallow rays.
            _hoverRoots.length = 0;
            const tr = touchRoots.current;
            for (let i = 0; i < tr.length; i++) {
              const o = tr[i];
              if (o !== giant.object && o !== handsRef.current?.object) _hoverRoots.push(o);
            }
            const hHit = touchHit(_hoverRay, _hoverRoots);
            if (!INTERACT_OFF) {
              const hInfo = classifyHoverTarget(hHit);
              if (STYLE.uBrushAmt.value < 0.05) {
                gl.domElement.style.cursor = hInfo.cursor;
                setHint(hInfo.hint);
              }
            }
            if (hHit) {
              hs.streak = Math.min(4, (hs.streak || 0) + 1);
              hs.worldPos = hHit.point.clone();
              hs.look = look.to;
              hs.isJira = isJiraLandmarkHit(hHit, world.ground);
              // 2-check (~250 ms) debounce before living-hand hover anticipation lifts off the rail.
              if (hs.streak >= 2 && rwRef.current > 0.25) {
                handsRef.current?.setHover?.(hs.worldPos, camera);
              }
            } else {
              hs.streak = 0;
              hs.worldPos = null;
              hs.isJira = false;
              handsRef.current?.setHover?.(null, null);
            }
          }
        }
      }
    } else if ((hs.worldPos || hs.streak || hs.podHover) && !(hs.anchorId && looneyState.blockTouch && hp.inside && looneySpotsRef.current.some((q) => q.id === hs.anchorId))) {
      hs.anchorId = null;
      hs.worldPos = null;
      hs.podHover = null;
      hs.streak = 0;
      hs.isJira = false;
      handsRef.current?.setHover?.(null, null);
    }

    const dpr = gl.getPixelRatio() || 1;
    _cssRect.width = STYLE.uRes.value.x / dpr;
    _cssRect.height = STYLE.uRes.value.y / dpr;
    // Ambient tags: every visible Jira-linked object (Lush pods, Canyon crates, Cathedral panes) carries its faint key.
    let tagSnap = null;
    if (annCb && mode === 'film' && ready.current && openSnap.isLive && !endSnap.active && _cssRect.width > 0) {
      const amb = ambientTagsRef.current;
      if (nowMs - amb.at >= 140) {
        amb.at = nowMs;
        const lk = look.to;
        amb.list = lk === LOOK.LOONEY
          ? (canyonCrates.enabled ? canyonCrates.getVisibleIssueSlots(camera, _cssRect.width, _cssRect.height) : [])
          : lk === LOOK.DAWN
            ? (cathedralPanes.enabled ? cathedralPanes.getVisibleIssueSlots(camera, _cssRect.width, _cssRect.height) : [])
            : lk === LOOK.LUSH && budBloom.enabled
              ? budBloom.getVisibleIssuePods(camera, _cssRect.width, _cssRect.height, { occluders: plateColMeshesRef.current })
              : [];
        amb.look = lk;
      }
      if (look.to === LOOK.LOONEY && looneySpotsRef.current.length) {
        tagSnap = looneySpotsRef.current.map((sp) => ({ key: sp.issueKeys[0], more: sp.issueKeys.length - 1, x: sp.x, y: sp.y, dist: 80, look: LOOK.LOONEY }));
      } else if (amb.list.length) {
        camera.updateMatrixWorld();
        const f = lushFilterRef.current;
        const lushFilterActive = amb.look === LOOK.LUSH && Boolean(f && f.kind && f.kind !== 'all');
        tagSnap = [];
        for (let i = 0; i < amb.list.length && tagSnap.length < 8; i++) {
          const it = amb.list[i];
          if (!it.wp || !it.issueKeys?.length) continue;
          _tagV.set(it.wp[0], it.wp[1], it.wp[2]);
          const p = projectToScreen(_tagV, camera, _cssRect.width, _cssRect.height);
          if (!p.visible) continue;
          const matched = !lushFilterActive || (Array.isArray(it.issues) && it.issues.some((e) => matchesLushFilter(e?.issue, f)));
          tagSnap.push({
            key: it.issueKeys[0],
            more: it.issueKeys.length - 1,
            x: p.x,
            y: p.y,
            dist: it.dist,
            look: amb.look,
            filterActive: lushFilterActive,
            matched,
          });
        }
      }
    }
    if (annCb && _cssRect.width > 0 && _cssRect.height > 0) {
      const act = activeAnnRef.current;
      const bRipples = brushRipplesRef.current;
      while (bRipples.length && nowMs - bRipples[0].at > 520) bRipples.shift();
      const wantsHoldPulses = Boolean(inPlateHold && budBloom.enabled);
      const wantsFrame = Boolean(act || tagSnap || hs.worldPos || hs.dirty || bRipples.length || needsHoverRay || wantsHoldPulses || openSnap.showCalibration || (SHOW_HANDS && handsRef.current));
      if (wantsFrame) {
        hs.dirty = false;
        const tips = SHOW_HANDS ? handsRef.current?.fingertipScreenPoints?.(camera, _cssRect, { forceAll: openSnap.showCalibration }) : null;
        const holdPodPulses = wantsHoldPulses
          ? (
            look.to === LOOK.LOONEY
              ? canyonCrates.getVisibleIssueSlots(camera, _cssRect.width, _cssRect.height)
              : look.to === LOOK.DAWN
                ? cathedralPanes.getVisibleIssueSlots(camera, _cssRect.width, _cssRect.height)
                : budBloom.getVisibleIssuePods(camera, _cssRect.width, _cssRect.height, { occluders: plateColMeshesRef.current })
          )
          : null;
        if (act || tagSnap || hs.worldPos || tips || bRipples.length || (holdPodPulses && holdPodPulses.length) || openSnap.showCalibration) {
          camera.updateMatrixWorld();
          let activeSnap = null;
          if (act) {
            const p = projectToScreen(act.worldPos, camera, _cssRect.width, _cssRect.height);
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (let i = 0; i < act.bboxCorners.length; i++) {
              const cp = projectToScreen(act.bboxCorners[i], camera, _cssRect.width, _cssRect.height);
              if (cp.x < minX) minX = cp.x;
              if (cp.x > maxX) maxX = cp.x;
              if (cp.y < minY) minY = cp.y;
              if (cp.y > maxY) maxY = cp.y;
            }
            const bbox = Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
            const related = act.relatedSpots.map((s) => ({
              key: s.key,
              ...projectToScreen(s.worldPos, camera, _cssRect.width, _cssRect.height),
            }));
            activeSnap = { at: act.at, x: p.x, y: p.y, visible: p.visible, bbox, related, wp: [act.worldPos.x, act.worldPos.y, act.worldPos.z] };
            if (act.anchorId) {
              const sp = looneySpotsRef.current.find((q) => q.id === act.anchorId);
              if (sp) { activeSnap.x = sp.x; activeSnap.y = sp.y; }
              activeSnap.visible = Boolean(sp);
            }
          }
          // Hover feedback: soft diegetic glow + readable key/summary/status preview on Lush pods, Canyon crates & Cathedral panes.
          const hoverPrimary = hs.podHover?.issues?.[0] || null;
          const hoverPreview = hoverPrimary?.issue
            ? {
                key: String(hoverPrimary.issue.key || 'ISSUE'),
                summary: String(hoverPrimary.issue.summary || ''),
                status: formatCardStatus(hoverPrimary.issue, hoverPrimary.why),
                overflowCount: Math.max(0, (hs.podHover.issues?.length || 1) - 1),
              }
            : null;
          const hoverSnap = hs.worldPos && hs.isJira
            ? {
                ...projectToScreen(hs.worldPos, camera, _cssRect.width, _cssRect.height),
                look: hs.look,
                isJira: true,
                isBud: Boolean(hs.podHover),
                glow: hs.podHover?.glow || null,
                r: hs.podHover?.r || 28,
                preview: hoverPreview,
              }
            : null;
          if (hoverSnap && hs.anchorId) {
            const sp = looneySpotsRef.current.find((q) => q.id === hs.anchorId);
            hoverSnap.isBud = false;
            if (sp) { hoverSnap.x = sp.x; hoverSnap.y = sp.y; } else hoverSnap.visible = false;
          }
          const brushSnap = bRipples.length
            ? bRipples.map((r) => ({ at: r.at, look: r.look, ...projectToScreen(r.worldPos, camera, _cssRect.width, _cssRect.height) }))
            : null;
          annCb({ now: nowMs, filmTime: t, width: _cssRect.width, height: _cssRect.height, active: activeSnap, hover: hoverSnap, holdPodPulses, fingertips: tips, brushRipples: brushSnap, tags: tagSnap, duration: tl.duration });
        } else {
          annCb({ now: nowMs, filmTime: t, width: _cssRect.width, height: _cssRect.height, active: null, hover: null, holdPodPulses: null, fingertips: null, brushRipples: null, tags: null, duration: tl.duration });
        }
      }
    }

    // Quick Win 5 (#7137638690): Adaptive 30 fps frame pacing on tier <= 1 GPUs (disable via ?pace=off).
    if (ready.current && pacer.enabled && !pacer.locked30 && pacer.recordFrame(performance.now())) {
      setFrameloop('never');
      report('pace', true, 'adaptive 30 fps pacing active (sustained >20 ms frames)');
      const loop = (ts) => {
        if (!alive.current) return;
        paceRafRef.current = requestAnimationFrame(loop);
        if (pacer.shouldRender(ts)) {
          try { advance(ts); } catch (e) { /* keep loop alive */ }
        }
      };
      paceRafRef.current = requestAnimationFrame(loop);
    }

    // Frame-rate report after 6 s, plus a watchdog that drops resolution if we fall behind.
    const f = perf.current, now = state.clock.elapsedTime;
    if (!f.t0) f.t0 = f.win = now;
    f.n++; f.winN++;
    if (!f.sent && now - f.t0 > 6) {
      f.sent = true;
      const v = Math.round(f.n / (now - f.t0)), sz = STYLE.uRes.value;
      report('fps', v >= 30, `${v} fps at ${sz.x}x${sz.y}, ${gl.info.render.calls} draw calls, tier ${quality.label}, off=[${offList.join(',')}]`);
    }
    if (ready.current && openSnap.isLive && !endSnap.active && (clock.playing || inPlateHold) && mode === 'film') {
      const nextDpr = scaleWatchdog.record(performance.now(), gl.getPixelRatio());
      if (nextDpr !== null) {
        onAutoDpr?.(nextDpr);
        report('scale', true, `auto-dropped dpr to ${nextDpr} (median frame > 45 ms for 3 s)`);
      }
    } else {
      scaleWatchdog.reset();
    }
  });

  return (
    <>
      <primitive object={world.hemi} />
      <primitive object={world.sun} />
      {plateManager && <primitive object={plateManager.object} />}
      <primitive object={looneyRide.object} />
      <primitive object={world.sky} />
      {looneySky && <primitive object={looneySky.object} />}
      <primitive object={gallery.object} />
      {flood && <primitive object={flood.object} />}
      <primitive object={burst} />
      <primitive object={footPuffs} />
      {balcony && <primitive object={balcony.object} />}
      {hands && <primitive object={hands.object} />}
      {SHOW_HANDS && <primitive object={videoHands.object} />}
      <primitive object={world.ground} />
      {on('ocean') && <primitive object={world.ocean} />}
      <primitive object={giant.object} />
      <primitive object={cathedral ? cathedral.object : world.cathedral} />
      <primitive object={world.front} />
      {props && on('props') && <primitive object={props.object} />}
      {lushDiorama && on('props') && <primitive object={lushDiorama.object} />}
      {budBloom.enabled && on('props') && <primitive object={budBloom.object} />}
      <primitive object={forest.object} />
      {canyonCrates.enabled && <primitive object={canyonCrates.object} />}
      {cathedralPanes.enabled && <primitive object={cathedralPanes.object} />}
      {on('props') && <primitive object={scaleCues.object} />}
      {on('dust') && <primitive object={world.dust} />}
      {on('dust') && <primitive object={worldAir.object} />}
      {on('fish') && <primitive object={world.fish} />}
      {on('grass') && <primitive object={world.grass} />}
      <primitive object={stormLightning.object} />
      {lushFogWall.enabled && <primitive object={lushFogWall.object} />}
      {stormRain.enabled && <primitive object={stormRain.object} />}
      {awakening && <primitive object={awakening.object} />}
      <primitive object={finaleFadeMesh} />
    </>
  );
}
