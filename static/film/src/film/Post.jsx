import React, { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { StyleEdgesEffect } from './edges';
import { BrushSmearEffect } from './smear';
import { Bloom, DepthOfField, EffectComposer, GodRays, Noise, ToneMapping, Vignette } from '@react-three/postprocessing';
import { BlendFunction, ToneMappingMode } from 'postprocessing';
import * as THREE from 'three';
import { ARRIVE, lookWeight, sampleLook } from './timeline';
import { buildSun } from './arrival';
import { OLD_TONEMAP, PLATE_MODE, on } from './flags';

// Cinematic post stack. Strengths follow the film: god rays and depth of field build only for
// the dawn arrival, bloom is strongest at night. Avoids postprocessing's LUT upscaling and SMAA,
// which use Web Workers (blocked by Forge's CSP).
const FOCUS_GIANT = new THREE.Vector3(84, 34, 0), FOCUS_CATHEDRAL = new THREE.Vector3(200, 56, -12); // the facade
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const ease = (v) => v * v * (3 - 2 * v);

export default function Post({ tl, clock, quality }) {
  const [sun] = React.useState(buildSun);
  const { camera } = useThree();
  const edges = useMemo(() => new StyleEdgesEffect(camera), [camera]);
  const smear = useMemo(() => new BrushSmearEffect(), []);
  const bloom = useRef(), dof = useRef(), rays = useRef();
  const focus = useRef(new THREE.Vector3());
  const full = quality.tier >= 2;

  useFrame(() => {
    if (camera.position.y > 600) {
      if (bloom.current) bloom.current.intensity = 0.18;
      if (rays.current) {
        const u = rays.current.godRaysMaterial.uniforms;
        u.weight.value = 0; u.exposure.value = 0;
      }
      if (dof.current) dof.current.bokehScale = 0;
      return;
    }
    const t = clock.t, look = sampleLook(tl, t);
    const dawn = lookWeight(look, 3), night = lookWeight(look, 1), lush = lookWeight(look, 4), looney = lookWeight(look, 6);
    const borderPulse = (look.from !== look.to && look.wipe > 0 && look.wipe < 1) ? Math.sin(look.wipe * Math.PI) * 0.44 : 0;
    const awakenPeak = t > ARRIVE + 8 ? Math.sin(clamp01((t - (ARRIVE + 8)) / 14) * Math.PI) * 0.45 : 0;
    const paintPull = tl ? clamp01((t - (tl.duration - 1.25)) / 1.25) : 0;
    if (bloom.current) bloom.current.intensity = 0.28 + night * 0.85 + dawn * 0.42 + lush * 0.22 + looney * 0.18 + borderPulse + awakenPeak + paintPull * 0.55;
    if (rays.current) {
      const u = rays.current.godRaysMaterial.uniforms;
      u.weight.value = (0.34 + awakenPeak * 0.28) * dawn; u.exposure.value = (0.30 + awakenPeak * 0.22) * dawn;
    }
    if (dof.current) {
      // Rack focus: from the kneeling giant to the cathedral as the candles float out.
      const k = ease(clamp01((t - ARRIVE - 1) / 6));
      focus.current.lerpVectors(FOCUS_GIANT, FOCUS_CATHEDRAL, k);
      dof.current.target = focus.current;
      dof.current.bokehScale = 1.0 * dawn; // a hint of depth, not a blur
    }
  });

  // In PLATE_MODE the pre-rendered plate is already final-graded; skip Post so it isn't washed milky (#7217712455).
  if (PLATE_MODE) return null;
  if (!on('post')) return <primitive object={sun} />;
  return (
    <>
    <primitive object={sun} />
    <EffectComposer multisampling={quality.tier >= 2 ? 4 : 0} frameBufferType={THREE.HalfFloatType}>
      {on('edges') ? <primitive object={edges} /> : <></>}
      <primitive object={smear} />
      {full && on('rays') ? <GodRays ref={rays} sun={sun} samples={36} density={0.92} decay={0.94} weight={0} exposure={0} clampMax={1} blur /> : <></>}
      {on('bloom') ? <Bloom ref={bloom} mipmapBlur levels={quality.tier >= 2 ? 8 : 4} resolutionScale={quality.tier >= 2 ? 0.5 : 0.35} luminanceThreshold={OLD_TONEMAP ? 0.85 : 1.0} luminanceSmoothing={OLD_TONEMAP ? 0.14 : 0.18} intensity={0.38} radius={0.68} /> : <></>}
      {full && on('dof') ? <DepthOfField ref={dof} focusRange={70} bokehScale={0} resolutionScale={0.5} /> : <></>}
      {!OLD_TONEMAP ? <ToneMapping mode={ToneMappingMode.AGX} /> : <></>}
      <Vignette offset={0.36} darkness={0.42} />
      <Noise premultiply blendFunction={BlendFunction.SOFT_LIGHT} opacity={0.05} />
    </EffectComposer>
    </>
  );
}
