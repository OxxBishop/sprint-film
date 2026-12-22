import * as THREE from 'three';
import { LOOK, STYLE, STYLE_GLSL, stylize, hullMaterial, skyMaterial } from './style';
import { PLATE_MODE } from './flags';
import { X0, X1 } from './timeline';

// PLACEHOLDER GEOMETRY. These primitives stand in for the real giant and cathedral models
// so the film system can be built and timed. None of this is the art.

const mats = new Map();
function mat(color, emissive, intensity = 0.35) {
  const key = `${color}|${emissive}|${intensity}`;
  if (!mats.has(key)) {
    mats.set(key, stylize(new THREE.MeshStandardMaterial({
      color, roughness: 0.9, flatShading: true,
      emissive: emissive || '#000000', emissiveIntensity: emissive ? intensity : 0,
    })));
  }
  return mats.get(key);
}

export function part(geo, color, { emissive, outline = true } = {}) {
  const mesh = new THREE.Mesh(geo, mat(color, emissive));
  if (outline) {
    const hull = new THREE.Mesh(geo, hullMaterial);
    hull.scale.setScalar(1.045); hull.userData.hull = true; mesh.add(hull);
  }
  return mesh;
}

function lumpy(geo, amt, seed) {
  const p = geo.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = Math.sin(v.x * 2.1 + seed) * Math.cos(v.y * 1.7 + seed * 2) * Math.sin(v.z * 2.3 + seed * 3);
    v.multiplyScalar(1 + n * amt); p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals(); return geo;
}

export function buildGiant() {
  const g = new THREE.Group();
  const body = new THREE.Group(); g.add(body); g.userData.body = body;
  const shell = part(lumpy(new THREE.IcosahedronGeometry(3, 3), 0.12, 1), '#7d8462', { emissive: '#7a3a10' });
  shell.scale.set(1.25, 0.72, 1); shell.position.y = 2.6; body.add(shell);
  const belly = part(new THREE.CylinderGeometry(3.3, 3.5, 0.8, 18), '#4a4a3c');
  belly.position.y = 1.5; body.add(belly);
  const head = part(lumpy(new THREE.SphereGeometry(0.95, 14, 10), 0.08, 4), '#6b6a55');
  head.position.set(4.3, 2.3, 0); head.scale.set(1.3, 0.9, 0.9); body.add(head); g.userData.head = head;
  g.userData.legs = [[2.2, 1.6], [2.2, -1.6], [-2.2, 1.6], [-2.2, -1.6]].map(([x, z], i) => {
    const pivot = new THREE.Group(); pivot.position.set(x, 1.6, z);
    const leg = part(lumpy(new THREE.CylinderGeometry(0.7, 0.9, 1.8, 10), 0.1, i), '#5a5a48');
    leg.position.y = -0.9; pivot.add(leg); g.add(pivot);
    pivot.userData.phase = i % 3 === 0 ? 0 : Math.PI; pivot.userData.front = x > 0; return pivot;
  });
  [[-0.6, 0.8], [0.9, -0.5], [-1.4, -0.9], [1.6, 0.9]].forEach(([x, z]) => {
    const h = part(new THREE.BoxGeometry(0.9, 0.9, 0.9), '#8a6a48', { emissive: '#ffb35c' });
    h.position.set(x, 4.55, z); body.add(h);
    const roof = part(new THREE.ConeGeometry(0.75, 0.7, 4), '#4a3428');
    roof.position.set(x, 5.35, z); roof.rotation.y = Math.PI / 4; body.add(roof);
  });
  const tower = part(new THREE.BoxGeometry(0.7, 2.2, 0.7), '#7a6a5a', { emissive: '#ffb35c' });
  tower.position.set(0.2, 5.4, 0.2); body.add(tower);
  const spire = part(new THREE.ConeGeometry(0.6, 1.2, 4), '#3e2f26');
  spire.position.set(0.2, 7.1, 0.2); spire.rotation.y = Math.PI / 4; body.add(spire);
  return g;
}

export function buildCathedral() {
  const g = new THREE.Group();
  const nave = part(new THREE.BoxGeometry(6, 7, 12), '#8d8b86', { emissive: '#ffcf7a' });
  nave.position.y = 3.5; g.add(nave);
  [-3, 3].forEach((z) => {
    const t = part(new THREE.BoxGeometry(2.4, 13, 2.4), '#8a8884'); t.position.set(4, 6.5, z); g.add(t);
    const s = part(new THREE.ConeGeometry(1.6, 6, 6), '#6f6d69'); s.position.set(4, 16, z); g.add(s);
  });
  g.scale.setScalar(4.8); g.position.set(178, -11, -6); // placeholder until models/cathedral.glb loads
  g.traverse((o) => { if (o.isMesh) o.userData.isJiraLandmark = true; });
  return g;
}

// Real CC0 2k ground texture sets per world (Poly Haven & ambientCG; see assets/CREDITS.md).
export const GROUND_SETS = {
  [LOOK.PENCIL]: 'pencil',
  [LOOK.LUSH]: 'meadow',
  [LOOK.STORM]: 'blocker',
  [LOOK.LOONEY]: 'looney',
  [LOOK.NIGHT]: 'crunch',
  [LOOK.DAWN]: 'dawn',
  [LOOK.DAY]: 'dawn',
};

function makeSolidTex(r, g, b, srgb = false) {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

// Textured ground with per-world CC0 2k PBR sets (albedo + OpenGL normal + roughness), lazy-loaded per world
// with mipmaps and anisotropy 8, tiled at 8 m with rotated macro-variation blend to hide repetition,
// crossfaded across the eruption front, and run through every world's painterly look.
export function buildGround(trail, { loadGroundTextures = !PLATE_MODE } = {}) {
  const tex = new THREE.DataTexture(new Uint8Array(trail.length * 4), trail.length, 1, THREE.RGBAFormat);
  trail.forEach((v, i) => { tex.image.data[i * 4] = Math.round(v * 255); });
  tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;

  const fbAlb = makeSolidTex(168, 168, 168, true);
  const fbNor = makeSolidTex(128, 128, 255, false);
  const fbRgh = makeSolidTex(210, 210, 210, false);

  const uniforms = {
    ...STYLE,
    uTrail: { value: X0 },
    tTrail: { value: tex },
    uX0: { value: X0 },
    uX1: { value: X1 },
    uAlbA: { value: fbAlb },
    uNorA: { value: fbNor },
    uRghA: { value: fbRgh },
    uHasA: { value: 0 },
    uAlbB: { value: fbAlb },
    uNorB: { value: fbNor },
    uRghB: { value: fbRgh },
    uHasB: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `varying vec2 vW; varying float vDist; varying vec3 vViewPos;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xz;
        vec4 v = viewMatrix * w;
        vViewPos = v.xyz;
        vDist = length(v.xyz);
        gl_Position = projectionMatrix * v;
      }`,
    fragmentShader: `${STYLE_GLSL}
      uniform float uTrail, uX0, uX1, uHasA, uHasB;
      uniform sampler2D tTrail, uAlbA, uNorA, uRghA, uAlbB, uNorB, uRghB;
      varying vec2 vW; varying float vDist; varying vec3 vViewPos;

      // Dual-scale rotated macro-variation sampling (base 8 m tile + rotated 14.5 m tile) hides repetition across the plain.
      void sampleGroundSet(sampler2D tA, sampler2D tN, sampler2D tR, vec2 uv1, vec2 uv2, float macro, out vec3 alb, out vec3 nor, out float rgh){
        vec3 a1 = texture2D(tA, uv1).rgb, a2 = texture2D(tA, uv2).rgb;
        vec3 n1 = texture2D(tN, uv1).rgb * 2.0 - 1.0;
        vec3 n2 = texture2D(tN, uv2).rgb * 2.0 - 1.0;
        // Rotate tangent normal of tap 2 back into world tangent frame (inverse of 37 deg UV rotation).
        vec2 n2r = mat2(0.8, 0.6, -0.6, 0.8) * n2.xy;
        float r1 = texture2D(tR, uv1).r, r2 = texture2D(tR, uv2).r;
        alb = mix(a1, a2, macro);
        nor = normalize(mix(n1, vec3(n2r, n2.z), macro));
        rgh = mix(r1, r2, macro);
      }

      // Stylized procedural tint blended gently with real CC0 albedo (single return for fast Direct3D shader compile).
      vec3 worldGroundBase(int id, vec3 texAlb, float hasTex, vec3 salt, float macroL, float macroOchre, float canopyShade){
        vec3 res = salt;
        if (id == 5) {
          // Saturated watercolour ground washes: sap green meadow + sunlit olive + warm raw ochre pools.
          vec3 sap = mix(vec3(0.22, 0.46, 0.18), vec3(0.40, 0.58, 0.21), macroL);
          vec3 proc = mix(sap, vec3(0.76, 0.56, 0.22), smoothstep(0.48, 0.76, macroOchre) * 0.65);
          vec3 washTex = clamp(texAlb * mix(vec3(0.72, 0.92, 0.56), vec3(1.02, 0.88, 0.54), smoothstep(0.48, 0.76, macroOchre)), 0.0, 1.0);
          res = mix(proc, washTex, 0.52 * hasTex);
        } else if (id == 4) {
          // Lush valley floor: rich deep botanical emerald-jade moss & sunlit clover meadow (never yellowish-brown dirt).
          float sunMix = clamp(macroL * (1.0 - 0.45 * canopyShade), 0.0, 1.0);
          vec3 deepMoss = vec3(0.07, 0.26, 0.17);
          vec3 sunlitClover = vec3(0.18, 0.50, 0.24);
          vec3 proc = mix(deepMoss, sunlitClover, sunMix);
          proc = mix(proc, vec3(0.12, 0.36, 0.26), smoothstep(0.45, 0.78, macroOchre) * 0.45);
          vec3 richTex = clamp(texAlb * mix(vec3(0.32, 0.68, 0.42), vec3(0.62, 0.96, 0.54), sunMix), 0.0, 1.0);
          res = mix(proc, richTex, 0.62 * hasTex);
        } else if (id == 2) {
          // Blocker: crisp wet dark slate-basalt & icy blue-silver storm ground.
          vec3 proc = mix(vec3(0.16, 0.22, 0.32), vec3(0.42, 0.52, 0.66), macroL);
          res = mix(proc, clamp(texAlb * vec3(0.56, 0.66, 0.82), 0.0, 1.0), 0.68 * hasTex);
        } else if (id == 6) {
          // Graphic desert canyon (1950s theatrical cartoon gouache): rich painted terracotta-ochre canyon floor with a winding slate-teal desert road.
          float roadCenter = -38.0 + sin(vW.x * 0.022) * 16.0;
          float onRoad = smoothstep(26.0, 17.0, abs(vW.y - roadCenter));
          float roadEdge = smoothstep(29.0, 24.0, abs(vW.y - roadCenter)) - onRoad;
          vec3 canyonRock = mix(vec3(0.74, 0.32, 0.18), vec3(0.90, 0.54, 0.28), smoothstep(0.28, 0.72, macroL));
          canyonRock = mix(canyonRock, vec3(0.22, 0.34, 0.42), smoothstep(0.55, 0.82, macroOchre) * 0.38); // painted teal mesa shadow pools
          vec3 paintedFloor = mix(canyonRock, clamp(texAlb * vec3(0.95, 0.62, 0.38), 0.0, 1.0), 0.45 * hasTex);
          vec3 roadCol = mix(vec3(0.18, 0.26, 0.36), vec3(0.28, 0.36, 0.48), macroL);
          res = mix(paintedFloor, vec3(0.96, 0.72, 0.40), roadEdge * 0.65);
          res = mix(res, roadCol, onRoad * 0.88);
        } else if (id == 1) {
          vec3 proc = mix(vec3(0.16, 0.30, 0.42), vec3(0.28, 0.46, 0.42), macroL);
          res = mix(proc, clamp(texAlb * vec3(0.75, 0.90, 0.95), 0.0, 1.0), 0.68 * hasTex);
        } else {
          res = mix(salt, clamp(texAlb * vec3(1.04, 1.0, 0.94), 0.0, 1.0), 0.75 * hasTex);
        }
        return res;
      }

      void main(){
        if (vW.x > 104.0 + 10.0 * sin(vW.y * 0.02) + 6.0 * sin(vW.y * 0.05 + 1.0) + 3.0) discard; // the sea takes over (ocean.js shoreX)
        sfWorld = vec3(vW.x, 0.0, vW.y);
        float rim;
        float m = styleMask(rim);

        vec2 uv1 = vW / 8.0; // ~8 m tile scale
        vec2 uv2 = (mat2(0.8, -0.6, 0.6, 0.8) * vW) / 14.5 + vec2(0.37, 0.71);
        float macro = smoothstep(0.22, 0.78, sfFbm(vW * 0.018));
        float macroL = sfFbm(vW * 0.028);
        float macroOchre = sfFbm(vW * 0.015 + vec2(9.3, 4.7));
        float canopyShade = smoothstep(32.0, 110.0, abs(vW.y));

        vec3 albA = vec3(0.65), norA = vec3(0.0, 0.0, 1.0); float rghA = 0.82;
        vec3 albB = vec3(0.65), norB = vec3(0.0, 0.0, 1.0); float rghB = 0.82;
        if (uHasA > 0.5) sampleGroundSet(uAlbA, uNorA, uRghA, uv1, uv2, macro, albA, norA, rghA);
        if (uHasB > 0.5) {
          if (uFrom == uTo && uHasA > 0.5) { albB = albA; norB = norA; rghB = rghA; }
          else sampleGroundSet(uAlbB, uNorB, uRghB, uv1, uv2, macro, albB, norB, rghB);
        }

        float c = abs(fract(sfFbm(vW * 0.35) * 5.0) - 0.5);
        vec3 salt = mix(vec3(0.62, 0.44, 0.26), vec3(0.94, 0.91, 0.85), smoothstep(0.0, 0.06, c));

        vec3 colA = worldGroundBase(uFrom, albA, uHasA, salt, macroL, macroOchre, canopyShade);
        vec3 colB = (uFrom == uTo) ? colA : worldGroundBase(uTo, albB, uHasB, salt, macroL, macroOchre, canopyShade);
        vec3 col = mix(colA, colB, m);
        vec3 tn = normalize(mix(norA, norB, m));
        float rgh = mix(rghA, rghB, m);

        // Giant's living green & bioluminescent trail along the path (subtle ground path behind the giant;
        // fades out smoothly near the shoreline x > 22 so it never forms a green triangle behind the kneeling tortoise).
        float amt = texture2D(tTrail, vec2(clamp((vW.x - uX0) / (uX1 - uX0), 0.0, 1.0), 0.5)).r;
        float w = amt * (18.0 + sfFbm(vec2(vW.x * 0.04, 3.0)) * 8.0);
        float dawnW = (uFrom == 3 ? 1.0 - m : 0.0) + (uTo == 3 ? m : 0.0);
        float shoreFade = (1.0 - smoothstep(-25.0, 18.0, vW.x)) * (1.0 - dawnW);
        float edgeNoise = (sfFbm(vW * 0.14) - 0.5) * 6.0;
        float inTrail = smoothstep(w, w - 7.5, abs(vW.y) + edgeNoise) * smoothstep(uTrail + 0.5, uTrail - 8.0, vW.x) * step(uX0 - 1.0, vW.x) * shoreFade;
        vec3 green = mix(vec3(0.20, 0.46, 0.14), vec3(0.42, 0.66, 0.22), sfFbm(vW * 0.65));
        green = mix(green, vec3(0.92, 0.55, 0.72), step(0.94, sfNoise(vW * 2.5)) * 0.7);
        float lushW = (uFrom == 4 ? 1.0 - m : 0.0) + (uTo == 4 ? m : 0.0);
        float stormW = (uFrom == 2 ? 1.0 - m : 0.0) + (uTo == 2 ? m : 0.0);
        vec3 frostTrail = mix(vec3(0.28, 0.38, 0.78), vec3(0.58, 0.72, 0.98), sfFbm(vW * 0.55));
        vec3 trailCol = mix(green, frostTrail, stormW);
        col = mix(col, trailCol, inTrail * 0.55 * (1.0 - 0.55 * lushW));

        // OpenGL (+Y) tangent-space normal mapped into world & view space; gentle relief modulated by roughness.
        // Compute exact per-fragment distance from linear vViewPos (1x1 quad vertex vDist interpolates 1900u corner distances!).
        float fDist = length(vViewPos);
        float nStr = 0.76 * (1.0 - 0.35 * smoothstep(200.0, 580.0, fDist));
        vec3 nW = normalize(vec3(tn.x * nStr, 1.0, -tn.y * nStr));
        vec3 Nv = normalize((viewMatrix * vec4(nW, 0.0)).xyz);
        vec3 Vv = normalize(-vViewPos);
        vec3 sW = normalize(mix(sunW(uFrom), sunW(uTo), m));
        float ndlW = clamp(dot(nW, sW), 0.0, 1.0);
        vec3 litCol = col * (0.52 + 0.62 * ndlW * (1.15 - 0.35 * rgh));

        // Subtle salt/sand sparkle on non-lush sunlit ground + bioluminescent trail at night/dawn (cold frost-blue in blocker).
        float glit = sfHash(floor(vW * 8.0));
        col += step(0.994, glit) * (0.5 + 0.5 * sin(uTime * 2.0 + glit * 60.0)) * 0.45 * (1.0 - rgh) * (1.0 - mix(emissiveGain(uFrom), emissiveGain(uTo), m)) * (1.0 - inTrail) * (1.0 - lushW);
        vec3 trailGlow = mix(vec3(0.03, 0.30, 0.26), vec3(0.14, 0.26, 0.55), stormW);
        col += inTrail * trailGlow * (0.7 + 0.3 * sin(uTime * 2.0 + vW.x)) * mix(emissiveGain(uFrom), emissiveGain(uTo), m) * (2.6 - 1.6 * stormW);

        gl_FragColor = vec4(toLin(styledEnv(col, litCol, Nv, Vv, fDist, m, rim)), 1.0);
      }`,
  });

  // Lazy per-world CC0 ground texture loader with mipmaps & anisotropy 8.
  const loader = new THREE.TextureLoader();
  const cache = new Map();
  let disposed = false;

  const configureTex = (t, srgb, maxAniso) => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = Math.min(8, Math.max(1, maxAniso || 8));
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };

  const ensureSet = (lookId, maxAniso = 8, gl = null) => {
    const folder = GROUND_SETS[lookId] || 'dawn';
    let entry = cache.get(folder);
    if (entry) {
      if (gl && typeof gl.initTexture === 'function') {
        entry.gl = gl;
        for (const t of entry.owned) {
          try { gl.initTexture(t); } catch (e) { /* ignore */ }
        }
      }
      return entry;
    }
    if (!loadGroundTextures) {
      // Plate mode (and retired textures/ground/* bundle trim): use procedural worldGroundBase shader with zero 404 fetches.
      entry = { folder, alb: fbAlb, nor: fbNor, rgh: fbRgh, ready: false, count: 0, settled: 3, owned: [], gl, readyPromise: Promise.resolve(null) };
      cache.set(folder, entry);
      return entry;
    }
    let resolveReady;
    const readyPromise = new Promise((res) => { resolveReady = res; });
    entry = { folder, alb: fbAlb, nor: fbNor, rgh: fbRgh, ready: false, count: 0, settled: 0, owned: [], gl, readyPromise };
    cache.set(folder, entry);
    const markSettled = () => {
      entry.settled++;
      if (entry.settled >= 3) resolveReady(entry);
    };
    const loadOne = (file, key, srgb) => {
      loader.load(
        `textures/ground/${folder}/${file}`,
        (loadedTex) => {
          if (disposed) { loadedTex.dispose(); markSettled(); return; }
          configureTex(loadedTex, srgb, maxAniso);
          entry[key] = loadedTex;
          entry.owned.push(loadedTex);
          if (entry.gl && typeof entry.gl.initTexture === 'function') {
            try { entry.gl.initTexture(loadedTex); } catch (e) { /* ignore */ }
          }
          entry.count++;
          if (entry.count >= 3) entry.ready = true;
          markSettled();
        },
        undefined,
        () => { markSettled(); /* keep solid fallback on load failure */ },
      );
    };
    loadOne('albedo.jpg', 'alb', true);
    loadOne('normal.jpg', 'nor', false);
    loadOne('roughness.jpg', 'rgh', false);
    return entry;
  };

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3400, 1800, 1, 1), material);
  mesh.position.x = -1100; // covers the 2.5x scaled path well past X0
  mesh.rotation.x = -Math.PI / 2;
  mesh.userData.preloadLooks = (lookIds = [], gl = null) => {
    if (disposed) return Promise.resolve();
    const maxAniso = gl?.capabilities?.getMaxAnisotropy?.() || 8;
    const waits = lookIds.map((id) => ensureSet(id, maxAniso, gl).readyPromise);
    return Promise.race([
      Promise.all(waits),
      new Promise((res) => setTimeout(res, 4000)),
    ]);
  };
  mesh.userData.updateLook = (look, maxAniso = 8) => {
    if (disposed || !look) return;
    const a = ensureSet(look.from, maxAniso);
    const b = look.to === look.from ? a : ensureSet(look.to, maxAniso);
    uniforms.uAlbA.value = a.alb;
    uniforms.uNorA.value = a.nor;
    uniforms.uRghA.value = a.rgh;
    uniforms.uHasA.value = a.ready ? 1 : 0;
    uniforms.uAlbB.value = b.alb;
    uniforms.uNorB.value = b.nor;
    uniforms.uRghB.value = b.rgh;
    uniforms.uHasB.value = b.ready ? 1 : 0;
  };
  mesh.userData.loadedFolders = () => [...cache.keys()];
  mesh.userData.dispose = () => {
    disposed = true;
    cache.forEach((e) => e.owned.forEach((t) => t.dispose()));
    cache.clear();
    tex.dispose();
    fbAlb.dispose();
    fbNor.dispose();
    fbRgh.dispose();
    mesh.geometry.dispose();
    material.dispose();
  };
  return mesh;
}

export function buildSky() {
  return new THREE.Mesh(new THREE.SphereGeometry(2400, 24, 12), skyMaterial());
}
