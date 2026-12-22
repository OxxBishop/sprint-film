import * as THREE from 'three';
import { STYLE, STYLE_GLSL } from './style';
import { SHORE_X } from './ocean';

// Stylised Water & Wet Ground Shader (#7155683849, docs/RESEARCH-stylised-water.md):
// - Single custom ShaderMaterial (NO Reflector, NO SSR, NO refraction FBO, <= 2 draws total).
// - Two scrolling samples of one 256x256 tileable normal map at different scales with anisotropic UV stretch
//   (breaks reflections into horizontal glitter streaks rather than a glass mirror).
// - Schlick Fresnel (F0 = 0.02) mixing dark tinted water body against sky gradient (never uniform mirror).
// - Unclamped HDR pow(max(dot(R, L), 0.0), 280.0) sun/cathedral glitter into bloom.
// - Mask channel contract (COLOR_0 vertex colour OR optional UV2 mask texture — zero depth-texture reads):
//     R = puddleMask (0 = stone, 1 = puddle/water)
//     G = wetRimMask (0..1 wet-edge darkening halo)
//     B = foamMask   (0..1 contact/shore/cathedral-base foam)
//     A = depthMask  (0 = shallow/edge, 1 = deep dark water body)
// - Storm mode: procedural 2-layer rain-ripple rings (~15 ALU, per-cell random phase + outer-radius fade).
// - Finale mode: ONE additive vertical streak billboard under the cathedral glow (1 draw, stretched noise scrolling in V).
// - Behind ?water=old A/B flag in Stage.jsx.

export const WATER_MASK_CHANNELS = Object.freeze({
  puddle: 'R',
  wetRim: 'G',
  foam: 'B',
  depth: 'A',
  source: 'COLOR_0 (or optional UV2 mask texture)',
});

// Generate one deterministic tileable 256x256 tangent-space water ripple normal map (zero external files, mipmaps + aniso 4).
let _sharedNormalTex = null;
export function getSharedWaterNormalMap() {
  if (_sharedNormalTex) return _sharedNormalTex;
  const size = 256;
  const h = new Float32Array(size * size);
  const tau = Math.PI * 2;
  // Sum of periodic multi-frequency wave harmonics -> seamlessly tileable height field
  const waves = [
    [1, 3, 0.34, 0.4],
    [-2, 5, 0.24, 1.7],
    [3, 7, 0.16, 2.9],
    [-4, 9, 0.11, 4.1],
    [5, -3, 0.09, 0.8],
    [7, 11, 0.06, 5.2],
  ];
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let val = 0;
      for (let i = 0; i < waves.length; i++) {
        const [fx, fy, amp, ph] = waves[i];
        val += Math.sin(tau * (u * fx + v * fy) + ph) * amp;
      }
      h[y * size + x] = val;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const strength = 1.8;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) & (size - 1);
    const yp = (y + 1) & (size - 1);
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) & (size - 1);
      const xp = (x + 1) & (size - 1);
      const dx = (h[y * size + xp] - h[y * size + xm]) * strength;
      const dy = (h[yp * size + x] - h[ym * size + x]) * strength;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  _sharedNormalTex = tex;
  return tex;
}

export function createStylisedWaterMaterial({
  mode = 'finale', // 'finale' | 'storm'
  normalMap = null,
  maskMap = null,
  useVertexMask = false,
  shoreClip = true,
  anisoStretch = [0.008, 0.065], // ~8-12x horizontal stretch breaks reflections into horizontal glitter streaks
} = {}) {
  const nMap = normalMap || getSharedWaterNormalMap();
  return new THREE.ShaderMaterial({
    uniforms: {
      ...STYLE,
      uWaterNormal: { value: nMap },
      uMaskMap: { value: maskMap },
      uHasMaskMap: { value: maskMap ? 1.0 : 0.0 },
      uUseVertexMask: { value: useVertexMask ? 1.0 : 0.0 },
      uIsStorm: { value: mode === 'storm' ? 1.0 : 0.0 },
      uShoreClip: { value: shoreClip ? 1.0 : 0.0 },
      uAnisoScale: { value: new THREE.Vector2(anisoStretch[0], anisoStretch[1]) },
    },
    transparent: true,
    depthWrite: mode === 'storm',
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      #ifdef USE_COLOR_ALPHA
        varying vec4 vWaterMask;
      #elif defined(USE_COLOR)
        varying vec4 vWaterMask;
      #else
        varying vec4 vWaterMask;
      #endif
      varying vec3 vW;
      varying float vDist;
      varying vec2 vMaskUv;
      void main() {
        #ifdef USE_COLOR_ALPHA
          vWaterMask = color;
        #elif defined(USE_COLOR)
          vWaterMask = vec4(color, 1.0);
        #else
          vWaterMask = vec4(1.0, 0.0, 0.0, 0.8);
        #endif
        vMaskUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      uniform sampler2D uWaterNormal, uMaskMap;
      uniform float uHasMaskMap, uUseVertexMask, uIsStorm, uShoreClip;
      uniform vec2 uAnisoScale;
      varying vec4 vWaterMask;
      varying vec3 vW;
      varying float vDist;
      varying vec2 vMaskUv;

      float shoreX(float z) {
        return ${SHORE_X.toFixed(1)} + 10.0 * sin(z * 0.02) + 6.0 * sin(z * 0.05 + 1.0);
      }

      // Cheap procedural rain-ripple ring (~15 ALU, zero texture fetches, per-cell random phase + outer fade)
      vec2 rainRingLayer(vec2 p, float t) {
        vec2 cell = floor(p);
        vec2 f = fract(p) - 0.5;
        float ph = sfHash(cell);
        float life = fract(t * 0.85 + ph);
        vec2 center = (vec2(sfHash(cell + 13.7), sfHash(cell + 29.3)) - 0.5) * 0.42;
        vec2 dVec = f - center;
        float r = length(dVec);
        float rad = life * 0.44;
        float ring = sin((r - rad) * 32.0) * smoothstep(0.14, 0.0, abs(r - rad)) * (1.0 - life) * smoothstep(0.46, 0.12, r);
        vec2 dir = dVec / max(r, 0.001);
        return dir * ring;
      }

      void main() {
        sfWorld = vW;
        float rim;
        float m = styleMask(rim);

        // Optional coastline alpha mask for the open Finale ocean plane
        float shoreAlpha = 1.0;
        float shoreFoam = 0.0;
        if (uShoreClip > 0.5) {
          float sx = shoreX(vW.z) + (sfNoise(vW.xz * 0.12) - 0.5) * 5.0;
          shoreAlpha = smoothstep(sx - 1.5, sx + 1.5, vW.x);
          if (shoreAlpha <= 0.004) discard;
          shoreFoam = smoothstep(sx + 6.0, sx + 1.8, vW.x - sin(uTime * 1.2 + vW.z * 0.15) * 1.6) * shoreAlpha;
        }

        // Mask channels: R = puddle, G = wetRim, B = foam, A = depth
        vec4 mask = vec4(1.0, 0.0, 0.0, 0.85);
        if (uHasMaskMap > 0.5) {
          mask = texture2D(uMaskMap, vMaskUv);
        } else if (uUseVertexMask > 0.5) {
          mask = vWaterMask;
        }
        float puddle = mask.r;
        float wetRim = mask.g;
        float maskFoam = mask.b;
        float depth = mask.a;

        // Distance attenuation kills horizon moire while keeping close ripples crisp
        float farAtten = 1.0 - smoothstep(220.0, 720.0, vDist);

        // Two scrolling anisotropic samples of ONE tileable normal map at different scales/directions
        vec2 uvA = vW.xz * uAnisoScale + vec2(uTime * 0.022, uTime * 0.014);
        vec2 uvB = vW.xz * (uAnisoScale * 1.68) + vec2(-uTime * 0.017, uTime * 0.029);
        vec3 nA = texture2D(uWaterNormal, uvA).rgb * 2.0 - 1.0;
        vec3 nB = texture2D(uWaterNormal, uvB).rgb * 2.0 - 1.0;
        vec2 slope = (nA.xy * 0.6 + nB.xy * 0.4) * (0.24 + 0.52 * farAtten);

        // Storm rain-ripple rings in puddles (2 staggered layers)
        float stormW = max(uIsStorm, (uFrom == 2 ? 1.0 - m : 0.0) + (uTo == 2 ? m : 0.0));
        float ringHighlight = 0.0;
        if (stormW > 0.05 && puddle > 0.05) {
          vec2 r1 = rainRingLayer(vW.xz * 0.22, uTime);
          vec2 r2 = rainRingLayer(vW.xz * 0.34 + 7.3, uTime * 1.15 + 0.4);
          vec2 rSum = (r1 + r2 * 0.75) * stormW * puddle * farAtten;
          slope += rSum * 0.42;
          ringHighlight = clamp(length(rSum) * 0.55, 0.0, 0.35);
        }

        vec3 N = normalize(vec3(slope.x, 1.0, slope.y));
        vec3 V = normalize(cameraPosition - vW);
        float nv = clamp(dot(N, V), 0.0, 1.0);

        // Physically grounded Schlick Fresnel (F0 = 0.02 for water IOR 1.333 — never uniform mirror!)
        float fresnel = 0.02 + 0.98 * pow(1.0 - nv, 5.0);

        // Dark tinted water body by depth (deep navy/teal — never pure black or glass)
        vec3 shallowCol = mix(vec3(0.04, 0.14, 0.20), vec3(0.03, 0.06, 0.11), stormW);
        vec3 deepCol = mix(vec3(0.015, 0.045, 0.105), vec3(0.012, 0.022, 0.045), stormW);
        vec3 bodyCol = mix(shallowCol, deepCol, clamp(depth, 0.0, 1.0));

        // Sky reflection gradient (no Reflector/SSR/FBO)
        vec3 R = reflect(-V, N);
        float skyH = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
        vec3 skyReflA = mix(fogCol(uFrom), skyTop(uFrom), smoothstep(0.15, 0.85, skyH));
        vec3 skyReflB = (uFrom == uTo) ? skyReflA : mix(fogCol(uTo), skyTop(uTo), smoothstep(0.15, 0.85, skyH));
        vec3 skyRefl = mix(skyReflA, skyReflB, m);
        // Darken reflection slightly so Finale sea stays rich & moody
        skyRefl *= mix(0.76, 0.62, stormW);

        vec3 waterCol = mix(bodyCol, skyRefl, fresnel * (0.45 + 0.55 * puddle));

        // High-exponent HDR sun/cathedral glitter into bloom (broken horizontally by anisotropic normals)
        vec3 L = normalize(mix(sunW(uFrom), sunW(uTo), m));
        vec3 lCol = mix(sunCol(uFrom), sunCol(uTo), m);
        float specBase = pow(max(dot(R, L), 0.0), 280.0);
        float sparkleMask = smoothstep(0.28, 0.78, abs(nA.x + nB.x) * 0.8 + 0.25);
        vec3 glitter = lCol * specBase * (2.4 + 2.8 * sparkleMask) * farAtten * puddle;
        waterCol += glitter + vec3(0.55, 0.68, 0.84) * ringHighlight;

        // Contact shadow & broken white wave-break foam around cathedral base (310, -12) + baked maskFoam
        vec2 cRel = (vW.xz - vec2(310.0, -12.0)) / vec2(128.0, 56.0);
        float cDist = length(cRel);
        float cathShadow = 1.0 - smoothstep(0.65, 1.38, cDist);
        waterCol *= 1.0 - cathShadow * 0.42;

        float foamNoise = sfNoise(vec2(vW.x * 0.11, vW.z * 0.32) + vec2(uTime * 0.06, -uTime * 0.04));
        float cathSurf = exp(-pow((cDist - 0.96 + (foamNoise - 0.5) * 0.16) * 7.5, 2.0)) * (0.5 + 0.5 * sin(uTime * 1.5 + vW.z * 0.08));
        float foam = clamp(max(max(maskFoam, cathSurf * 0.85), shoreFoam * 0.8) * smoothstep(0.25, 0.72, foamNoise + 0.28), 0.0, 1.0);
        vec3 foamCol = mix(vec3(0.92, 0.94, 0.96), vec3(0.76, 0.84, 0.92), stormW);
        waterCol = mix(waterCol, foamCol, foam * (0.45 + 0.55 * farAtten));

        // Wet-rim darkening around puddle/stone transitions
        waterCol *= 1.0 - wetRim * 0.32;

        // Atmospheric distance blend
        vec2 fr = (uFrom == 3 || uTo == 3) ? vec2(260.0, 820.0) : fogRange(uTo);
        vec3 fCol = mix(fogCol(uFrom), fogCol(uTo), m);
        float fAmt = smoothstep(fr.x, fr.y, vDist) * 0.88;
        vec3 gradedCol = mix(waterCol, fCol, fAmt);
        gradedCol = applyRim(gradedCol, rim);

        gl_FragColor = vec4(toLin(max(gradedCol, 0.0)), shoreAlpha);
      }
    `,
  });
}

// Finale: ONE additive vertical streak quad under the cathedral glow (stretched broken noise scrolling in V, 1 draw).
export function buildCathedralStreakBillboard({
  xStart = 112,
  xEnd = 355,
  zCenter = -12,
  width = 86,
  y = 0.35,
} = {}) {
  const length = Math.max(20, xEnd - xStart);
  const geo = new THREE.PlaneGeometry(length, width, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...STYLE,
      uStreakColor: { value: new THREE.Color(1.0, 0.78, 0.36) },
      uStreakGain: { value: 1.45 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vW;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      uniform vec3 uStreakColor;
      uniform float uStreakGain;
      varying vec2 vUv;
      varying vec3 vW;
      void main() {
        sfWorld = vW;
        float rim;
        float m = styleMask(rim);
        float dawnW = (uFrom == 3 ? 1.0 - m : 0.0) + (uTo == 3 ? m : 0.0);
        if (dawnW <= 0.005) discard;

        // Horizontal sliver breakup scrolling along the water column (V = along X toward cathedral, U = lateral Z)
        float distFade = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.72, vUv.x);
        float sway = sin(vUv.x * 26.0 + uTime * 1.4) * 0.035;
        float lat = abs((vUv.y - 0.5 + sway) * 2.0);
        float core = exp(-lat * lat * 12.0);
        float wide = exp(-lat * lat * 2.8) * 0.42;
        float slivers = smoothstep(0.32, 0.78, sfNoise(vec2(vUv.x * 42.0 - uTime * 0.45, vUv.y * 5.5 + sway * 4.0)));
        float fine = smoothstep(0.40, 0.85, sfNoise(vec2(vUv.x * 84.0 + uTime * 0.30, vUv.y * 11.0)));
        float intensity = (core * (0.55 + 0.75 * slivers) + wide * fine) * distFade * dawnW;
        if (intensity <= 0.005) discard;
        vec3 col = mix(uStreakColor, vec3(1.0, 0.94, 0.78), clamp(core * slivers, 0.0, 1.0));
        gl_FragColor = vec4(toLin(col) * intensity * uStreakGain, clamp(intensity, 0.0, 1.0));
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'FX_WATER_STREAK';
  mesh.position.set(xStart + length * 0.5, y, zCenter);
  mesh.frustumCulled = false;
  mesh.userData.noTouch = true;
  mesh.raycast = () => {};
  return mesh;
}

// Drop-in replacement for buildOcean() when ?water=old is NOT set (2 draws total: sea plane + 1 cathedral streak quad).
export function buildStylisedOcean({ size = 2400 } = {}) {
  const group = new THREE.Group();
  group.name = 'stylised-water-ocean';

  const seaGeo = new THREE.PlaneGeometry(size, size, 1, 1);
  seaGeo.rotateX(-Math.PI / 2);
  seaGeo.translate(SHORE_X - 40 + size / 2, 0, -6);
  const seaMat = createStylisedWaterMaterial({ mode: 'finale', shoreClip: true });
  const seaMesh = new THREE.Mesh(seaGeo, seaMat);
  seaMesh.name = 'ENV_FINALE_SEA';
  seaMesh.frustumCulled = false;
  seaMesh.userData.noTouch = true;
  seaMesh.raycast = () => {};

  const streakMesh = buildCathedralStreakBillboard();
  group.add(seaMesh, streakMesh);
  group.userData.drawCalls = 2;
  group.userData.dispose = () => {
    seaGeo.dispose();
    seaMat.dispose();
    streakMesh.geometry.dispose();
    streakMesh.material.dispose();
  };
  return group;
}

// Wire baked Storm or Finale diorama water meshes (ENV_STORM_WATER / ENV_FINALE_SEA / MAT_*_WATER)
// exported by hands with COLOR_0 (R=puddle, G=wetRim, B=foam, A=depth) or UV2 waterMask texture.
export function prepareDioramaWater(root, { mode = 'storm', maskMap = null } = {}) {
  const wired = [];
  const ownedMats = [];
  if (root) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      const name = o.name || '';
      const matName = (Array.isArray(o.material) ? o.material[0]?.name : o.material?.name) || '';
      const isWater = /^ENV_(STORM|FINALE)_(WATER|SEA)/i.test(name) || /^MAT_(STORM|FINALE)_(WATER|SEA)/i.test(matName);
      if (!isWater) return;
      const useVertexMask = Boolean(o.geometry?.attributes?.color);
      const mat = createStylisedWaterMaterial({
        mode: /finale/i.test(name + matName) ? 'finale' : mode,
        maskMap,
        useVertexMask,
        shoreClip: false,
      });
      o.material = mat;
      o.userData.noTouch = true;
      o.raycast = () => {};
      ownedMats.push(mat);
      wired.push(o);
    });
  }
  return {
    meshes: wired,
    dispose() {
      for (const m of ownedMats) m.dispose();
      ownedMats.length = 0;
    },
  };
}
