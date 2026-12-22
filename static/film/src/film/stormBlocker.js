import * as THREE from 'three';
import { STYLE, STYLE_GLSL } from './style';

// Storm R1.1 Blocker Ink-Blot Mesh, Polar Log-Spiral Eyes & Instanced Lurkers (#7146936456, docs/RESEARCH-stylised-silhouettes.md):
// - FX_BLOCKER_BODY: sculpted low-poly mesh (2-5k tris, UV0, no lightmap), shaded with an unlit ShaderMaterial:
//   - fog:true (UniformsLib.fog + fog chunks) + stronger fog multiplier toward head (colossal scale).
//   - Dark indigo (never pure black), mirrored large-scale mask + slight asymmetry eroded by 2-octave domain-warped fbm,
//     distance-scaled smoothstep edge width, fresnel soft edge, alpha-hash dither (opaque pass, depthWrite: true).
//   - Hand-made feel: 10 fps stepped noise time (edge boil), slow threshold breath, faint bleed halo + darker wet edge,
//     downward-biased drips, world paper grain.
//   - Lightning: body value stays constant (silhouette against lit haze); ONLY a thin Fresnel rim flashes.
// - FX_BLOCKER_EYE_L/R: additive quads (fog:false, depthWrite:false) with polar log-spiral shader (2 counter-flowing arms),
//   HDR cyan-white, noise flicker, cheap fake exponential halo, pre-flash eye glow.
// - FX_LURKER_n empties: instanced from FX_BLOCKER_BODY with per-instance scale/seed; body mostly hidden until flash,
//   while lurker eyes glow in the mist.

export const INK_BOIL_FPS = 10.0;

function eyeDirection(name, index) {
  if (/(?:^|_)L(?:_|\d|$)/i.test(name) || /left/i.test(name)) return 1.0;
  if (/(?:^|_)R(?:_|\d|$)/i.test(name) || /right/i.test(name)) return -1.0;
  return index % 2 === 0 ? 1.0 : -1.0;
}

export function makeBlockerBodyMaterial(baseMat = null, { isLurker = false, fogMult = 1.65 } = {}) {
  const maskMap = baseMat?.map || null;
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uMaskMap: { value: maskMap },
      uHasMaskMap: { value: maskMap ? 1.0 : 0.0 },
      // Deep indigo ink (never pure black #000)
      uInkColor: { value: new THREE.Color(0.032, 0.052, 0.115) },
      uWetEdgeColor: { value: new THREE.Color(0.018, 0.030, 0.072) },
      uBleedColor: { value: new THREE.Color(0.055, 0.088, 0.165) },
      uRimColor: { value: new THREE.Color(0.68, 0.88, 1.0) },
      uFogMult: { value: fogMult },
      uBoilFps: { value: INK_BOIL_FPS },
      uFlash: { value: 0.0 },
      uSeed: { value: 1.0 },
      uIsLurker: { value: isLurker ? 1.0 : 0.0 },
    },
  ]);
  Object.assign(uniforms, STYLE);

  return new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    transparent: false, // alpha-hash dither in opaque pass (depthWrite on, zero sorting, minimal overdraw)
    depthWrite: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      #include <common>
      #include <fog_pars_vertex>
      #ifdef USE_INSTANCING
        attribute float aSeed;
        varying float vSeed;
      #endif
      varying vec2 vUv;
      varying vec3 vSfW;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying float vDist;
      void main() {
        vUv = uv;
        #ifdef USE_INSTANCING
          vSeed = aSeed;
        #endif
        vec4 localPos = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          localPos = instanceMatrix * localPos;
        #endif
        vec4 worldPosition = modelMatrix * localPos;
        vSfW = worldPosition.xyz;
        vec4 mvPosition = viewMatrix * worldPosition;
        vViewPos = -mvPosition.xyz;
        vDist = length(mvPosition.xyz);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          n = mat3(instanceMatrix) * n;
        #endif
        vNormalV = normalize(normalMatrix * n);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <fog_pars_fragment>
      ${STYLE_GLSL}
      uniform sampler2D uMaskMap;
      uniform float uHasMaskMap, uFogMult, uBoilFps, uFlash, uSeed, uIsLurker;
      uniform vec3 uInkColor, uWetEdgeColor, uBleedColor, uRimColor;
      #ifdef USE_INSTANCING
        varying float vSeed;
      #endif
      varying vec2 vUv;
      varying vec3 vSfW;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying float vDist;

      // 2-octave fbm (HD 520 cheap)
      float inkFbm2(vec2 p) {
        float v = 0.65 * sfNoise(p);
        p = mat2(1.6, -1.2, 1.2, 1.6) * p + 11.3;
        v += 0.35 * sfNoise(p);
        return v;
      }

      void main() {
        sfWorld = vSfW;
        float rim;
        float m = styleMask(rim);
        float stormW = (uFrom == 2 ? 1.0 - m : 0.0) + (uTo == 2 ? m : 0.0);
        if (stormW <= 0.001) discard;

        float seed = uSeed;
        #ifdef USE_INSTANCING
          seed = vSeed;
        #endif

        // Hand-made 8-12 fps stepped boil time + slow threshold breath
        float tStep = floor(uTime * uBoilFps) / uBoilFps;
        float breath = sin(uTime * 0.55 + seed * 3.1) * 0.045;
        float effFlash = max(uFlash, uStormFlash);

        // Mirrored large-scale mask with deliberate asymmetry (never perfect pixel symmetry)
        vec2 symUv = vec2(abs(vUv.x - 0.5) * 2.0, vUv.y);
        float asym = (vUv.x - 0.5) * 0.14;
        float baseMask = uHasMaskMap > 0.5
          ? texture2D(uMaskMap, vUv).r
          : smoothstep(0.95, 0.28, symUv.x + asym * 0.5) * smoothstep(0.0, 0.10, vUv.y);

        // 2-octave domain-warped fbm (1 warp pass) + downward-biased ink drips
        vec2 p = vec2(symUv.x * 2.8 + seed * 4.3, vUv.y * 2.4 + tStep * 0.04);
        vec2 warp = vec2(inkFbm2(p + vec2(1.7, 3.2)), inkFbm2(p + vec2(5.1, 2.4)));
        float erosion = inkFbm2(p + (warp - 0.5) * 1.15);
        float drips = inkFbm2(vec2((vUv.x + seed) * 6.5, vUv.y * 1.35 + tStep * 0.18));
        float dripBias = smoothstep(0.52, 0.18, vUv.y) * (drips - 0.45) * 0.32;

        // Distance-scaled smoothstep edge width (soft in fog, never crisp at distance)
        float edgeW = mix(0.08, 0.34, clamp(vDist / 450.0, 0.0, 1.0));
        float thresh = 0.42 + breath - dripBias;
        float inkField = baseMask - (erosion - 0.5) * 0.55;
        float coreAlpha = smoothstep(thresh - edgeW, thresh + edgeW, inkField);
        float bleedAlpha = smoothstep(thresh - edgeW * 1.65, thresh - edgeW * 0.15, inkField) * 0.42;

        // Fresnel soft edge (fades silhouette grazing normals like sumi-e two-pass outline)
        vec3 N = normalize(vNormalV);
        vec3 V = normalize(vViewPos);
        float nv = clamp(abs(dot(N, V)), 0.0, 1.0);
        float fresnelSoft = smoothstep(0.04, 0.42, nv);

        float alpha = clamp(max(coreAlpha, bleedAlpha) * fresnelSoft * stormW, 0.0, 1.0);

        // Lurkers: mostly invisible in the mist (only eyes visible) until a lightning flash reveals them
        if (uIsLurker > 0.5) {
          float lurkerVis = mix(0.14, 0.92, smoothstep(0.05, 0.65, effFlash));
          alpha *= lurkerVis;
        }

        // Alpha-hash dither (opaque pass, writes depth)
        float dither = sfHash(gl_FragCoord.xy + vec2(tStep * 37.0, seed * 19.0));
        if (alpha < dither) discard;

        // Constant dark indigo ink + darker wet edge + faint bleed halo + world paper grain
        float wetEdge = smoothstep(0.25, 0.72, coreAlpha) * (1.0 - smoothstep(0.72, 0.96, coreAlpha));
        vec3 col = mix(uBleedColor, uInkColor, coreAlpha);
        col = mix(col, uWetEdgeColor, wetEdge * 0.65);
        float paperGrain = 0.94 + 0.08 * sfNoise(gl_FragCoord.xy * 0.32);
        col *= paperGrain;

        // Lightning: body value stays CONSTANT (silhouette against lit haze); ONLY a thin Fresnel rim flashes
        float thinRim = pow(1.0 - nv, 4.5) * effFlash * 0.95;
        col += uRimColor * thinRim;

        // Extra-strong fog multiplier toward the head (sells colossal 300-400 u height)
        vec3 litFogCol = mix(fogColFar(2), vec3(0.54, 0.68, 0.86), effFlash * 0.62);
        float headHaze = clamp((vDist / 480.0) * uFogMult * (0.68 + 0.52 * vUv.y), 0.0, 0.86);
        col = mix(col, litFogCol, headHaze);

        gl_FragColor = vec4(toLin(col), 1.0);
        #include <fog_fragment>
      }
    `,
  });
}

export function makeBlockerEyeMaterial(baseMat = null, { dir = 1.0, phase = 0.0 } = {}) {
  const col = (baseMat?.emissive && (baseMat.emissive.r > 0.01 || baseMat.emissive.g > 0.01 || baseMat.emissive.b > 0.01))
    ? baseMat.emissive.clone()
    : new THREE.Color(0.55, 0.96, 1.0);

  return new THREE.ShaderMaterial({
    uniforms: {
      ...STYLE,
      uColor: { value: col },
      uDir: { value: dir },
      uPhase: { value: phase },
      uFlash: { value: 0.0 },
      uPreFlash: { value: 0.0 },
    },
    fog: false, // eyes are NEVER dimmed by fog
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vSfW;
      void main() {
        vUv = uv;
        vSfW = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      uniform float uDir, uPhase, uFlash, uPreFlash;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying vec3 vSfW;
      void main() {
        sfWorld = vSfW;
        float rim;
        float m = styleMask(rim);
        float stormW = (uFrom == 2 ? 1.0 - m : 0.0) + (uTo == 2 ? m : 0.0);
        if (stormW <= 0.001) discard;

        vec2 p = (vUv - vec2(0.5)) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;

        // Polar log-spiral shader with two counter-flowing arms (phase flow, never a rigid sticker)
        float theta = atan(p.y, p.x);
        float logR = log(max(r, 0.004));
        float armA = 0.5 + 0.5 * sin(theta * 2.0 + logR * 5.6 - uTime * 2.2 * uDir + uPhase);
        float armB = 0.5 + 0.5 * sin(theta * 3.0 - logR * 4.2 + uTime * 1.6 * uDir + uPhase * 1.7);
        float spiral = smoothstep(0.32, 0.88, max(armA, armB * 0.85));
        float iris = smoothstep(0.86, 0.22, r) * smoothstep(0.03, 0.14, r);
        float core = exp(-r * 7.5) * 0.9;

        // Cheap fake exponential halo (no bloom pass needed)
        float halo = exp(-r * 3.2) * 0.65;

        // Subtle organic noise flicker + pre-flash eye glow + lightning flash peak
        float flicker = 0.86 + 0.14 * sfNoise(vec2(uTime * 14.0, uPhase * 3.7));
        float effPre = max(uPreFlash, uStormEyeGlow);
        float effFlash = max(uFlash, uStormFlash);
        float boost = 1.0 + effPre * 0.85 + effFlash * 1.35;

        float mask = clamp((spiral * iris + core) * 1.15 + halo, 0.0, 1.8);
        vec3 hdrCol = mix(uColor, vec3(1.0, 1.0, 1.0), clamp(core * 0.75 + effFlash * 0.35, 0.0, 1.0));
        vec3 outCol = hdrCol * mask * flicker * boost * 2.2 * stormW;
        gl_FragColor = vec4(outCol, clamp(mask * stormW, 0.0, 1.0));
      }
    `,
  });
}

export function prepareStormBlocker(root, opts = {}) {
  let bodyMesh = null;
  let bodyMaterial = null;
  const eyes = [];
  const lurkerEmpties = [];
  const ownedMats = [];
  const ownedGeos = [];
  let lurkerInstanced = null;
  let lurkerEyeGroup = null;

  if (root) {
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      const name = o.name || '';
      if (/^FX_LURKER_/i.test(name) && !o.isMesh) {
        lurkerEmpties.push(o);
        return;
      }
      if (!o.isMesh) return;

      if (/^FX_BLOCKER_EYE_/i.test(name)) {
        const baseMat = Array.isArray(o.material) ? o.material[0] : o.material;
        const dir = eyeDirection(name, eyes.length);
        const phase = eyes.length * 1.9;
        const mat = makeBlockerEyeMaterial(baseMat, { dir, phase });
        o.material = mat;
        o.userData.noTouch = true;
        o.raycast = () => {};
        ownedMats.push(mat);
        eyes.push({ mesh: o, material: mat, dir, phase });
        return;
      }

      if (/^FX_BLOCKER_BODY/i.test(name) || /^FX_BLOCKER_/i.test(name)) {
        const baseMat = Array.isArray(o.material) ? o.material[0] : o.material;
        const mat = makeBlockerBodyMaterial(baseMat, {
          isLurker: false,
          fogMult: Number.isFinite(opts?.fogMult) ? opts.fogMult : 1.65,
        });
        o.material = mat;
        o.userData.noTouch = true;
        o.raycast = () => {};
        ownedMats.push(mat);
        if (!bodyMesh || /^FX_BLOCKER_BODY/i.test(name)) {
          bodyMesh = o;
          bodyMaterial = mat;
        }
      }
    });

    // Instance lurkers from FX_BLOCKER_BODY mesh using FX_LURKER_n placement empties
    if (bodyMesh && lurkerEmpties.length > 0) {
      const lurkerGeo = bodyMesh.geometry.clone();
      const seeds = new Float32Array(lurkerEmpties.length);
      for (let i = 0; i < lurkerEmpties.length; i++) {
        const s = Number(lurkerEmpties[i].userData?.seed);
        seeds[i] = Number.isFinite(s) ? s : (i + 1) * 3.7;
      }
      lurkerGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
      ownedGeos.push(lurkerGeo);

      const lurkerMat = makeBlockerBodyMaterial(null, {
        isLurker: true,
        fogMult: Number.isFinite(opts?.fogMult) ? opts.fogMult * 1.15 : 1.9,
      });
      ownedMats.push(lurkerMat);

      lurkerInstanced = new THREE.InstancedMesh(lurkerGeo, lurkerMat, lurkerEmpties.length);
      lurkerInstanced.name = 'FX_BLOCKER_LURKERS_INSTANCED';
      lurkerInstanced.userData.noTouch = true;
      lurkerInstanced.raycast = () => {};

      lurkerEyeGroup = new THREE.Group();
      lurkerEyeGroup.name = 'FX_BLOCKER_LURKER_EYES';
      const eyeQuadGeo = new THREE.PlaneGeometry(1, 1);
      ownedGeos.push(eyeQuadGeo);

      const dummy = new THREE.Object3D();
      const tmpPos = new THREE.Vector3();
      const bb = new THREE.Box3().setFromBufferAttribute(bodyMesh.geometry.attributes.position);
      const bodyH = Math.max(1, bb.max.y - bb.min.y);

      for (let i = 0; i < lurkerEmpties.length; i++) {
        const emp = lurkerEmpties[i];
        emp.getWorldPosition(tmpPos);
        const sc = Number(emp.userData?.scale) || emp.scale.x || 0.35;
        dummy.position.copy(tmpPos);
        dummy.quaternion.copy(emp.quaternion);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        lurkerInstanced.setMatrixAt(i, dummy.matrix);

        // Spawn paired polar log-spiral eyes near each lurker's head region
        const eyeY = tmpPos.y + bodyH * sc * 0.72;
        const eyeSep = Math.max(1.8, bodyH * sc * 0.08);
        const eyeSize = Math.max(2.0, bodyH * sc * 0.07);
        for (const side of [-1, 1]) {
          const eMat = makeBlockerEyeMaterial(null, { dir: side, phase: (i + 1) * 2.3 + side });
          ownedMats.push(eMat);
          const eMesh = new THREE.Mesh(eyeQuadGeo, eMat);
          eMesh.name = `FX_LURKER_${i}_EYE_${side < 0 ? 'L' : 'R'}`;
          eMesh.position.set(tmpPos.x, eyeY, tmpPos.z + side * eyeSep);
          eMesh.rotation.y = -Math.PI / 2;
          eMesh.scale.setScalar(eyeSize);
          eMesh.userData.noTouch = true;
          eMesh.raycast = () => {};
          lurkerEyeGroup.add(eMesh);
          eyes.push({ mesh: eMesh, material: eMat, dir: side, phase: (i + 1) * 2.3 + side });
        }
      }
      lurkerInstanced.instanceMatrix.needsUpdate = true;
      root.add(lurkerInstanced, lurkerEyeGroup);
    }
  }

  return {
    bodyMesh,
    bodyMaterial,
    eyes,
    lurkerInstanced,
    lurkerCount: lurkerEmpties.length,
    update(dt, t = 0, { flash = 0, preFlash = 0 } = {}) {
      const f = Math.min(1, Math.max(0, flash));
      const pf = Math.min(1, Math.max(0, preFlash));
      if (bodyMaterial) bodyMaterial.uniforms.uFlash.value = f;
      if (lurkerInstanced?.material) lurkerInstanced.material.uniforms.uFlash.value = f;
      for (let i = 0; i < eyes.length; i++) {
        eyes[i].material.uniforms.uFlash.value = f;
        eyes[i].material.uniforms.uPreFlash.value = pf;
      }
    },
    dispose() {
      for (const m of ownedMats) m.dispose();
      for (const g of ownedGeos) g.dispose();
      ownedMats.length = 0;
      ownedGeos.length = 0;
    },
  };
}
