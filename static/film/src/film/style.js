import * as THREE from 'three';
import { AMBIENT_OFF, OLD_TONEMAP, LIGHTMAP_OFF, LUSH_GRADE_OLD } from './flags';

// Single-pass style system. Every material reads the same shared uniforms and computes the
// "from" and "to" looks itself, mixed by a screen-space noise wipe with an ember edge.
// No second scene render, no composite pass.
//
export const LOOK = { DAY: 0, NIGHT: 1, STORM: 2, DAWN: 3, LUSH: 4, PENCIL: 5, LOONEY: 6 };

// Noise comes from a small random texture instead of arithmetic: one texture read per noise call
// instead of dozens of instructions. That keeps every shader small enough for Direct3D (Chrome on
// Windows) to compile quickly.
const NOISE_TEX = (() => {
  const n = 256, d = new Uint8Array(n * n * 4);
  let s = 1234567;
  for (let i = 0; i < n * n; i++) { s = (s * 16807) % 2147483647; d[i * 4] = s & 255; d[i * 4 + 1] = (s >> 8) & 255; d[i * 4 + 3] = 255; }
  const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true;
  return t;
})();

export const STYLE = {
  uNoise: { value: NOISE_TEX },
  uFrom: { value: 0 },
  uTo: { value: 0 },
  uWipe: { value: 1 },
  uTime: { value: 0 },
  uRes: { value: new THREE.Vector2(1280, 720) },
  uSunUv: { value: new THREE.Vector2(0.8, 0.6) },
  // Worlds are PLACES along the path (owner: "stepping foot in one world to another"). Each beat is a
  // border fixed in the world; the land beyond it is already in the next style. Every shader finds its
  // own world from the full list of borders (styleMask), wherever the camera is.
  uBX: { value: new Array(12).fill(1e6) },  // border positions along x, in order
  uBL: { value: new Array(13).fill(0) },    // the world (look id) of each region: before border 0, after 0, ...
  uNB: { value: 0 },
  uCamK: { value: 0 },                      // which region the camera is in: only it and the next one are shown
  uBound1: { value: 1e6 },                  // the next border ahead of the camera (for the particle veil)
  uWidth: { value: 18 },
  uLookFrom: { value: 0 }, uLookTo: { value: 0 },  // the world before / after the current transformation
  uFront: { value: new THREE.Vector3() },          // where it erupts: the giant's front foot at the border
  uRadius: { value: 1e6 },                         // how far it has spread (1e6 = done)
  uStorm: { value: 0 }, // how much of the blocker look is on screen: drives the boiling outline (vertex side)
  uStormFlash: { value: 0 }, // Storm R1.1 lightning flash (lifts sky, fog colour, hemi & thin Blocker rim; ?lightning=off disables)
  uStormEyeGlow: { value: 0 }, // Storm R1.1 pre-flash eye glow (~0.3 s before strike)
  uStormWet: { value: 0 }, // Storm foreground wetness (darkening, beads/run-off streaks & flash rim on hands + balcony; 0 in Lush)
  uCalm: { value: 0 },  // 1 when passing through an empty world (calm short visual variation, softer storm/swirl)
  uGiant: { value: new THREE.Vector3(-180, 0, 0) }, // world position of the tortoise
  uTouchAt: { value: new THREE.Vector3(0, -999, 0) }, // world position of the most recent touch
  uTouchAge: { value: 9 }, // seconds since most recent touch (>= 2 means idle)
  uBrushAmt: { value: 0 }, // 0..1 active foliage brush parting intensity (#7163058828)
  uAmbient: { value: AMBIENT_OFF ? 0 : 1 }, // 1 by default, 0 when ?ambient=off (#7163058828)
  uOldTonemap: { value: OLD_TONEMAP ? 1 : 0 }, // 1 when ?tonemap=old A/B switch is active
  uLightmapOff: { value: LIGHTMAP_OFF ? 1 : 0 }, // 1 when ?lightmap=off A/B switch is active
  uLushGradeOld: { value: LUSH_GRADE_OLD ? 1 : 0 }, // 1 when ?lushgrade=old A/B switch is active (#7148016429)
  uLushDioramaActive: { value: 0 }, // 1 while baked Lush Gate 2 diorama is active
  // Rider props (balcony) on the viewmodel-skin path: albedo gain + shadow-side fill, so dark timber reads as wood
  // next to the hands under the plates (#7773552396). Tunable on the PC: window.__sfRiderProp({ gain, fill }).
  uRiderGain: { value: 1.8 },
  uRiderFill: { value: 0.5 },
  uGiantFill: { value: 0.55 }, uGiantGain: { value: 1.5 },
  // Shadow-side fill for the viewmodel hands (not Storm): the left hand sits on the Lush sun's shadow side and read
  // paler/greyer than the right under the bare cool shadow key (atelier #7775696273). 0 = the old look.
  uSkinFill: { value: 0.3 },
  uEstHaze: { value: 0 }, // Colossal 6c: 0..1 establishing-shot body haze (far end of tortoise hazier than near end)
};

export const NOISE = /* glsl */ `
  uniform sampler2D uNoise;
  // sin-free hash (Hoskins), only for per-cell randomness (stars, glitter).
  float sfHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  // Value noise from the shared texture (bilinear between random texels), explicit LOD: no derivatives.
  float sfNoise(vec2 p){ return textureLod(uNoise, (p + 0.5) * (1.0 / 256.0), 0.0).r; }
  float sfFbm(vec2 p){ // rotated per octave: no grid-aligned blocks
    float v = 0.5 * sfNoise(p);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + 17.1; v += 0.25 * sfNoise(p);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + 17.1; v += 0.125 * sfNoise(p);
    p = mat2(1.6, -1.2, 1.2, 1.6) * p + 17.1; v += 0.0625 * sfNoise(p);
    return v / 0.9375;
  }
`;

// The looks (art direction in assets/LOOKS.md):
//   DAY    kickoff. Low golden key, flat Moebius colour in soft painted value steps, violet shadows,
//          short brush grain. (Journey, Sable, Lawrence of Arabia)
//   NIGHT  crunch. Deep teal, three toon bands, ink hatching in shadow, bioluminescent edges; the
//          amber windows stay the one rare warm accent. (Ori, Moebius, Acerola's grading)
//   STORM  blocker. Colour drains to one ochre key; silhouettes inside a wall of dust. (Fury Road)
//   DAWN   arrival. Gold rim light, rose shadows, ground stays green-brown, never fantasy. (Nostalghia, Stalker)
// Wipes, chosen by the look being entered:
//   into STORM  sand front sweeps in from the right, streaked edge, ochre dust rim
//   STORM->DAY  the wind clears it left to right
//   into NIGHT  ink blooms outward like ink dropped in water: dark edge with a thin cyan core
//   into DAWN   light burns outward from the sun, gold rim
//   otherwise   the original noise sweep with an ember rim
export const STYLE_GLSL = /* glsl */ `
  uniform float uBX[12]; uniform int uBL[13]; uniform int uNB; uniform int uCamK; uniform float uBound1;
  uniform int uLookFrom, uLookTo; uniform vec3 uFront; uniform float uRadius;
  float sfBand = 0.0; // 1 inside the transforming wave
  uniform float uWipe, uTime, uWidth, uCalm, uOldTonemap, uLightmapOff, uLushGradeOld, uLushDioramaActive, uEstHaze, uStormFlash, uStormEyeGlow, uStormWet, uRiderGain, uRiderFill, uSkinFill, uGiantFill, uGiantGain; uniform vec2 uRes, uSunUv;
  vec3 sfWorld = vec3(0.0); // each shader sets its fragment's world position before calling styleMask
  int uFrom = 0, uTo = 0;   // per fragment: the two worlds either side of the nearest border (set by styleMask)
  ${NOISE}
  int wipeKind(){ return uTo == 2 ? 1 : (uFrom == 2 && uTo == 0) ? 2 : uTo == 1 ? 3 : uTo == 3 ? 4 : uTo == 4 ? 5 : (uFrom == 5 && uTo == 0) ? 6 : 0; }
  float styleMask(out float rim){
    uFrom = uLookFrom; uTo = uLookTo;
    if (uLookFrom == uLookTo) { rim = 0.0; sfBand = 0.0; return 0.0; }
    vec2 px = gl_FragCoord.xy, uv = px / max(uRes, vec2(1.0));
    float asp = uRes.x / max(uRes.y, 1.0);
    float fbmW = sfFbm(sfWorld.xz * 0.045 + uTime * 0.14) - 0.5;
    float d = length(sfWorld.xz - uFront.xz) + fbmW * 28.0 + max(sfWorld.y, 0.0) * 0.12;
    float x = (uRadius - d) / max(uWidth, 8.0);
    if (uTo == 2) {
      float diag = ((1.0 - uv.x) * 0.85 + (1.0 - uv.y) * 0.32) * 320.0 + (sfNoise(vec2(uv.x * 6.0 - uTime * 2.2, uv.y * 28.0)) - 0.5) * 42.0;
      float xSlash = (uRadius * 0.82 - diag) / 26.0;
      x = mix(x, xSlash, 0.62);
    } else if (uTo == 6) {
      x = (uRadius - (length(sfWorld.xz - uFront.xz) + fbmW * 16.0)) / 18.0;
    } else if (uTo == 1) {
      float ang = atan(sfWorld.z - uFront.z, sfWorld.x - uFront.x);
      float curl = sin(ang * 3.0 + length(sfWorld.xz - uFront.xz) * 0.05 - uTime * 1.4) * 18.0;
      x = (uRadius - (length(sfWorld.xz - uFront.xz) + fbmW * 26.0 + curl)) / 34.0;
    } else if (uTo == 3) {
      float sunD = length((uv - uSunUv) * vec2(asp, 1.0)) * 340.0 + (sfFbm(uv * 4.5 + uTime * 0.08) - 0.5) * 36.0;
      x = mix(x, (uRadius * 0.88 - sunD) / 34.0, 0.58);
    }
    sfBand = (1.0 - smoothstep(0.0, 1.0, abs(x))) * float(uFrom != uTo);
    rim = sfBand;
    float edgeSoft = uTo == 6 ? 0.14 : uTo == 2 ? 0.24 : 0.42;
    return smoothstep(-edgeSoft, edgeSoft, x);
  }
  vec3 applyRim(vec3 c, float rim){
    int k = wipeKind();
    if (k == 3) return mix(c, vec3(0.03, 0.05, 0.11), rim * 0.85) + vec3(0.14, 0.86, 0.78) * pow(rim, 4.5) * 0.85;
    vec3 g = (k == 1 || k == 2) ? vec3(0.92, 0.66, 0.34) * 0.95
           : k == 4 ? vec3(1.0, 0.84, 0.54) * 1.35
           : k == 5 ? vec3(0.58, 0.92, 0.48) * 1.15
           : k == 6 ? vec3(0.92, 0.56, 0.32) * 0.95
           : vec3(0.98, 0.52, 0.22) * 1.35;
    // Living pigment chapter wash swell across the travelling world-border wave
    float washWave = smoothstep(0.0, 0.85, rim);
    vec3 washed = mix(c, mix(c, g, 0.32), washWave * 0.45);
    return washed + rim * g * 0.18;
  }
  // Colour pipeline: looks are graded in display space; every material outputs linear,
  // and the post stack does the one conversion to the screen.
  vec3 toLin(vec3 c){ return pow(max(c, 0.0), vec3(2.2)); }
  vec3 toDisp(vec3 c){ return pow(max(c, 0.0), vec3(1.0 / 2.2)); }
  float sfLum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
  // Per-world near & far cool-shifted atmospheric haze palettes (Journey / Firewatch / Ghibli depth).
  vec3 fogCol(int id){
    return id==6 ? vec3(0.56, 0.30, 0.20) // Looney: deep terracotta-amber near canyon haze
         : id==5 ? vec3(0.93, 0.89, 0.80) // Pencil: warm cold-press paper wash
         : id==4 ? vec3(0.22, 0.36, 0.38) // Lush: dark cool-teal near haze (prevents mid-field milkiness; gold comes from in-scatter)
         : id==1 ? vec3(0.10, 0.18, 0.36) // Night/Ruin: deep twilight indigo
         : id==2 ? vec3(0.18, 0.25, 0.33) // Storm: dark slate near mist
         : id==3 ? vec3(0.76, 0.50, 0.42) // Dawn: warm rose-amber near mist
         : vec3(0.78, 0.70, 0.56);
  }
  vec3 fogColFar(int id){
    return id==6 ? vec3(0.26, 0.34, 0.58) // Looney: cool cobalt-violet distant mesa haze
         : id==5 ? vec3(0.62, 0.74, 0.84) // Pencil: cerulean wash far horizon (#8FB0C4)
         : id==4 ? vec3(0.56, 0.69, 0.75) // Lush: cool misty blue-teal far canopy haze (#8FB0C0)
         : id==1 ? vec3(0.20, 0.27, 0.36) // Night/Ruin: cool slate-blue ruin mist (#3E4A52)
         : id==2 ? vec3(0.12, 0.17, 0.24) // Storm: deep abyssal storm wall (#1F2A38)
         : id==3 ? vec3(0.24, 0.28, 0.46) // Dawn: cool twilight violet-navy far distance (#2F3E6B)
         : vec3(0.58, 0.68, 0.78);
  }
  vec3 skyTop(int id){
    return id==6 ? vec3(0.12, 0.23, 0.45) // Graphic desert canyon: rich 1950s theatrical cartoon cobalt twilight (#1F3B73)
         : id==5 ? vec3(0.22, 0.42, 0.70) // Pencil: cerulean sketchbook wash
         : id==1 ? vec3(0.05, 0.11, 0.32) // Night/Ruin: deep starry cobalt
         : id==4 ? vec3(0.24, 0.46, 0.68) // Lush: soft painterly Ghibli sky (never neon cerulean)
         : id==2 ? vec3(0.10, 0.14, 0.21) // Storm: heavy overcast slate-navy (#1F2A38)
         : id==3 ? vec3(0.18, 0.23, 0.39) // Dawn/Finale: twilight cathedral navy (#2E3B63)
         : vec3(0.48, 0.62, 0.76);
  }
  vec2 fogRange(int id){ return id==6 ? vec2(190.0, 600.0) : id==5 ? vec2(165.0, 540.0) : id==4 ? vec2(145.0, 420.0) : id==2 ? vec2(140.0, 460.0) : id==1 ? vec2(155.0, 500.0) : vec2(125.0, 450.0); }
  float emissiveGain(int id){ return id==6 ? 0.35 : id==5 ? 0.05 : id==4 ? 0.32 : id==1 ? 0.75 : id==2 ? 0.55 : id==3 ? 0.62 : 0.1; }
  float outlineOn(int id){ return id==5 ? 1.0 : 0.0; } // inverted hull only on Pencil; Looney & other worlds use edges.js tapered tinted ink
  float sfGiant = 0.0; // 1 for the ridden tortoise
  float sfEnv = 0.0; // 1 while shading the environment (ground, grass), 0 for objects
  float sfFoliage = 0.0; // 1 for tree canopies/trunks: wrap lighting + warm backlight translucency + AO floor
  float sfViewmodel = 0.0; // 1 for first-person viewmodel hands: excludes fake ground AO and canopy/cloud cookie
  float sfRiderProp = 0.0; // 1 for rider props (balcony) on the skin path: uRiderGain albedo, uRiderFill shadow fill, no SSS
  float sfViewmodelSkin = 0.0; // 1 for baked photoreal skin hands (hands_v3): preserves albedo + normalMap + roughnessMap specular
  float sfSkinRough = 0.58; // roughness sampled from uSkinRoughMap.g (glTF metallicRoughness green channel)
  float sfHasLightmap = 0.0; // 1 when a baked UV1 irradiance lightmap replaces procedural LOOK 4 lighting
  float sfDiorama = 0.0; // 1 for baked diorama meshes (prevents double-atmosphere fog washout)
  vec3 sfLmLight = vec3(1.0); // linear irradiance = texture(uLightmap, uv1).rgb * lightmapScale
  // Per-world backlit sun directions (ahead of the +X path, low elevation 10-18 deg) & atmospheric parameters.
  vec3 sunW(int id){
    return id==4 ? normalize(vec3(0.72, 0.19, -0.66)) // Lush: backlit canopy opening ahead
         : id==3 ? normalize(vec3(0.54, 0.18, -0.82)) // Dawn: low sunrise ahead
         : id==2 ? normalize(vec3(0.78, 0.24, -0.58)) // Storm: low backlit cloud break ahead
         : id==6 ? normalize(vec3(0.76, 0.22, -0.61)) // Looney: low desert canyon sun ahead
         : id==1 ? normalize(vec3(0.66, 0.28, -0.70)) // Night: low moon ahead
         : id==5 ? normalize(vec3(0.70, 0.30, -0.65)) // Pencil: low studio key ahead
         : normalize(vec3(0.72, 0.26, -0.64));
  }
  vec3 sunCol(int id){
    return id==4 ? vec3(0.95, 0.84, 0.54) // Lush: warm gold
         : id==6 ? vec3(1.00, 0.68, 0.34) // Looney: desert amber-gold
         : id==2 ? vec3(0.76, 0.84, 0.94) // Storm: cold silver-slate break
         : id==3 ? vec3(1.00, 0.81, 0.48) // Dawn: rose-gold sunrise
         : id==1 ? vec3(0.42, 0.78, 0.82) // Night: moonlit seafoam-cyan
         : id==5 ? vec3(0.96, 0.88, 0.72) // Pencil: warm parchment sun
         : vec3(1.00, 0.86, 0.60);
  }
  float scatterGain(int id){ return id==4 ? 0.48 : id==3 ? 0.52 : id==6 ? 0.38 : id==2 ? 0.34 : id==1 ? 0.30 : id==5 ? 0.16 : 0.32; }
  float mistGain(int id){ return id==4 ? 0.24 : id==2 ? 0.28 : id==3 ? 0.22 : id==1 ? 0.20 : id==6 ? 0.14 : id==5 ? 0.06 : 0.12; }
  float cookieGain(int id){ return id==4 ? 1.00 : id==2 ? 0.72 : id==6 ? 0.55 : id==3 ? 0.45 : id==1 ? 0.40 : id==5 ? 0.20 : 0.35; }
  float sfCookie(int id){
    if (sfViewmodel > 0.5) return 1.0;
    float g = cookieGain(id);
    if (g <= 0.01) return 1.0;
    vec3 sd = sunW(id);
    vec2 ckUv = (sfWorld.xz - sd.xz / max(sd.y, 0.15) * sfWorld.y) * 0.016 + vec2(uTime * 0.012, -uTime * 0.008);
    float raw = smoothstep(0.44, 0.60, 0.7 * sfFbm(ckUv) + 0.3 * sfNoise(ckUv * 3.7 + 2.1));
    return mix(1.0, raw, g);
  }
  // Per-world display-space exposure compensation for post-Bloom AgX tone mapping
  // (keeps non-Lush worlds within ~10% of their legacy display values while leaving HDR emissives unclamped).
  float worldExposure(int id){
    return id == 4 ? 1.00
         : id == 5 ? 1.18
         : (id == 1 || id == 2) ? 1.12
         : 1.14;
  }
  vec3 sfFogAndGrade(int id, vec3 c, float dist){
    vec2 fr = mix(fogRange(id), vec2(310.0, 880.0), sfEnv);
    // Colossal 6c: during low ground-level establishing shots, bring atmospheric depth forward across
    // the 105 u tortoise body so its far end reads visibly hazier than its near flank.
    if (uEstHaze > 0.01 && sfEnv < 0.5) {
      fr = mix(fr, vec2(65.0, 260.0), clamp(uEstHaze, 0.0, 1.0) * 0.85);
    }
    float dNorm = clamp((dist - fr.x) / max(fr.y - fr.x, 1.0), 0.0, 1.0);
    float sCurve = dNorm * dNorm * (3.0 - 2.0 * dNorm);
    float hFall = exp(-max(sfWorld.y - 18.0, 0.0) * (id == 2 ? 0.012 : 0.0065));
    float envReduce = 1.0 - sfEnv * 0.16;
    float fAmt = clamp(sCurve * (0.64 + 0.36 * hFall) * envReduce, 0.0, 0.94);
    vec3 fCol = mix(fogCol(id), fogColFar(id), smoothstep(0.20, 0.95, dNorm));
    if (id == 2 && uStormFlash > 0.001) {
      // Crisp deep electric-blue storm-break tint only (never wash/grey out the scene, #7155600904)
      fCol = mix(fCol, vec3(0.24, 0.38, 0.62), uStormFlash * 0.22);
    }
    bool lushNewGrade = (id == 4 && uLushGradeOld < 0.5 && uLushDioramaActive > 0.5);
    if (lushNewGrade) {
      // Lush look-match (#7148016429): warm teal-gold R3.2 haze (not grey-blue) & 0.30x fog on diorama meshes
      fCol = mix(vec3(0.18, 0.34, 0.28), vec3(0.46, 0.62, 0.44), smoothstep(0.20, 0.95, dNorm));
      if (sfDiorama > 0.5) fAmt *= 0.30;
    }
    // Per-world directional aerial in-scatter + capped ground mist (LOOK-BIBLE 2.3 + LOOK-NOTES-orchestrator fix:
    // near haze stays dark away from sun, mist starts at 75u and is capped so mid-field never washes out).
    vec3 vd = normalize(sfWorld - cameraPosition);
    float toSun = dot(vd, sunW(id));
    float sc = pow(max(toSun, 0.0), 6.0);
    float sg = lushNewGrade ? 0.32 : scatterGain(id);
    fCol = fCol * mix(0.52, 1.0, smoothstep(-0.3, 0.8, toSun)) + sunCol(id) * (sc * sg + pow(max(toSun, 0.0), 24.0) * sg * 0.85);
    // Disable procedural Lush mist floor while baked Lush diorama is active (FX_MIST_* cards provide mist)
    float mg = lushNewGrade ? 0.0 : mistGain(id);
    float mist = (1.0 - smoothstep(1.0, 6.5, sfWorld.y)) * smoothstep(75.0, 260.0, dist) * (0.75 + 0.25 * sfNoise(sfWorld.xz * 0.02 + uTime * 0.03));
    fAmt = clamp(max(fAmt, mist * mg), 0.0, 0.94);
    vec3 fogged = mix(c, fCol, fAmt);
    // Filmic split-toning (warm highlights, cool teal/indigo shadows, saturation <= 1.06)
    float lum = sfLum(fogged);
    vec3 toned;
    vec3 satClamped;
    if (lushNewGrade && sfDiorama > 0.5) {
      // Lush look-match 3/4 (#7148016429, #7149180656): skip old pass-1 cool-grey split-tone;
      // preserve baked green-gold vibrancy (~1.25x G-dom) at 0.93x exposure (target mean luma ~0.28-0.32).
      vec3 lushHi = vec3(1.03, 1.07, 0.90);
      vec3 lushSh = vec3(0.86, 1.00, 0.93);
      toned = fogged * mix(lushSh, lushHi, smoothstep(0.10, 0.72, lum));
      satClamped = mix(vec3(sfLum(toned)), toned, 1.16) * 0.93;
    } else {
      vec3 shTint = id == 6 ? vec3(0.11, 0.31, 0.34) : id == 4 ? vec3(0.12, 0.23, 0.25) : id == 3 ? vec3(0.32, 0.28, 0.44) : vec3(0.16, 0.22, 0.32);
      vec3 hiTint = id == 2 ? vec3(0.88, 0.93, 1.02) : vec3(1.03, 0.98, 0.90);
      toned = mix(fogged, mix(shTint * max(lum * 1.7, 0.08), fogged * hiTint, smoothstep(0.08, 0.78, lum)), 0.14);
      satClamped = mix(vec3(lum), toned, id == 5 ? 1.02 : 1.06);
    }
    if (uOldTonemap > 0.5) {
      // Legacy A/B path (?tonemap=old): per-material Narkowicz ACES clamp
      return clamp((satClamped * (2.51 * satClamped + 0.03)) / (satClamped * (2.43 * satClamped + 0.59) + 0.14), 0.0, 1.0);
    }
    // Unclamped HDR display-space output (converted to linear HDR by toLin(); one AgX tone map runs after Bloom in Post.jsx)
    return max(satClamped * worldExposure(id), 0.0);
  }
  // Each look's key light, in world space.
  

  // Per-look shading from the surface itself. a = albedo, l = three's lit colour, e = emissive,
  // all display space; N, V = view-space normal and direction to the camera.
  // Van Gogh: brush strokes laid along a slowly turning flow field, long along the flow, thin across.
  vec3 vanGogh(vec3 c, vec2 px){
    vec2 q = px / uRes.y;
    float ang = sfFbm(q * 2.5 + uTime * 0.03) * 7.5;
    vec2 d = vec2(cos(ang), sin(ang));
    vec2 r = vec2(dot(px, d), dot(px, vec2(-d.y, d.x)));
    float stroke = sfNoise(vec2(r.x * 0.012, r.y * 0.12));
    float tint = sfNoise(vec2(r.x * 0.01, r.y * 0.08));
    c *= 0.76 + 0.48 * stroke;
    return mix(c, c * vec3(0.88, 1.0, 1.22), tint * 0.42);
  }
  vec3 shade(int id, vec3 a, vec3 l, vec3 e, vec3 N, vec3 V, float dist){
    vec2 px = gl_FragCoord.xy, uv = px / uRes;
    vec3 S = normalize((viewMatrix * vec4(sunW(id), 0.0)).xyz);
    float ndl = dot(N, S), nv = clamp(dot(N, V), 0.0, 1.0);
    float rimF = pow(1.0 - nv, 3.0);
    float sunBack = clamp(dot(-V, S) * 0.5 + 0.5, 0.0, 1.0);
    if (sfFoliage > 0.5) {
      // Lift dark baked canopy undersides so foliage reads as rich deep botanical teal-green (#1E3B3F..#2F5D3A), never black.
      a = max(a, vec3(0.12, 0.24, 0.16));
      ndl = 0.52 + 0.48 * ndl;
    }
    float cookie = sfCookie(id);
    vec3 c = vec3(0.0);
    if (sfViewmodelSkin > 0.5) {
      // Baked photoreal viewmodel skin (hands_v3.glb): keep baked albedo + normalMap + roughnessMap specular
      // intact across all 4 worlds while matching each world's key colour & exposure (#7661540336).
      float wrap = smoothstep(-0.32, 0.78, ndl);
      vec3 skinAlb = id == 2 ? mix(vec3(sfLum(a)), a, 0.52) : a;
      if (sfRiderProp > 0.5) { wrap = mix(uRiderFill, 1.0, wrap); skinAlb = min(skinAlb * uRiderGain, vec3(1.0)); }
      else if (id != 2) wrap = mix(uSkinFill, 1.0, wrap);
      vec3 shKey = id == 2 ? vec3(0.09, 0.12, 0.17)
                 : id == 4 ? vec3(0.34, 0.44, 0.42)
                 : id == 6 ? vec3(0.34, 0.42, 0.48)
                 : id == 3 ? vec3(0.42, 0.38, 0.54)
                 : vec3(0.38, 0.40, 0.48);
      vec3 hiKey = id == 2 ? vec3(0.28, 0.34, 0.42)
                 : id == 4 ? vec3(1.04, 0.98, 0.88)
                 : id == 6 ? vec3(1.06, 0.95, 0.82)
                 : id == 3 ? vec3(1.08, 0.94, 0.80)
                 : vec3(1.02, 0.98, 0.92);
      vec3 sss = vec3(0.16, 0.05, 0.025) * (id == 2 ? 0.08 : 1.0) * smoothstep(-0.30, 0.28, ndl) * (1.0 - smoothstep(0.08, 0.68, ndl));
      c = skinAlb * (mix(shKey, hiKey, wrap) + sss * (1.0 - sfRiderProp));
      vec3 H = normalize(S + V);
      float rgh = clamp(sfSkinRough, 0.25, 0.95);
      float specPow = mix(52.0, 9.0, rgh);
      float specStr = mix(0.26, 0.04, rgh) * (id == 2 ? 0.65 : 1.0);
      float skinSpec = pow(max(dot(N, H), 0.0), specPow) * specStr * smoothstep(-0.1, 0.4, ndl);
      c += hiKey * skinSpec;
      c += hiKey * rimF * (id == 2 ? 0.12 : (0.08 + 0.18 * sunBack));
      if (id == 2 && uStormFlash > 0.001) {
        // Directional cold lightning key & rim from the bolt direction (preserves knuckle/finger form, zero blowout, #7661540336)
        vec3 boltDir = normalize((viewMatrix * vec4(0.76, 0.42, -0.49, 0.0)).xyz);
        float boltNdl = max(dot(N, boltDir), 0.0);
        float boltRim = rimF * smoothstep(-0.15, 0.65, dot(N, boltDir));
        c += (skinAlb * vec3(0.52, 0.66, 0.86) * (0.42 * boltNdl) + vec3(0.40, 0.56, 0.78) * (0.20 * boltRim)) * uStormFlash;
      }
      c += e;
    } else if (id == 0) {
      float w = smoothstep(-0.25, 0.75, ndl) * cookie;
      c = a * mix(vec3(0.46, 0.50, 0.64), vec3(1.12, 0.98, 0.78), w);   // cool violet-blue shadow + warm golden key
      c = mix(vec3(sfLum(c)), c, 1.08);
      c += vec3(0.98, 0.84, 0.58) * rimF * (0.2 + 0.5 * sunBack) * 0.35;
      c *= 0.96 + 0.08 * sfNoise(vec2(px.x * 0.08 + px.y * 0.03, px.y * 0.25));
    } else if (id == 1) {
      // CRUNCH / RUIN: Painterly Van Gogh / Gris nocturnal ruin. Soft painted value ramp (no harsh step bands).
      float b = smoothstep(-0.28, 0.68, ndl) * cookie;
      float Lb = sfLum(a) * (0.38 + 0.62 * b);
      vec3 pal = mix(
        mix(vec3(0.08, 0.15, 0.36), vec3(0.20, 0.36, 0.62), smoothstep(0.12, 0.34, Lb)),
        mix(vec3(0.42, 0.56, 0.74), vec3(0.88, 0.78, 0.52), smoothstep(0.45, 0.78, Lb)),
        smoothstep(0.28, 0.58, Lb)
      );
      c = mix(pal, a * mix(vec3(0.24, 0.32, 0.46), vec3(0.85, 0.76, 0.58), b), 0.38);
      if (sfEnv > 0.5) {
        float f = sfFbm(sfWorld.xz * 0.015);
        float texL = 0.74 + 0.48 * sfLum(a);
        c = mix(vec3(0.11, 0.21, 0.46), vec3(0.16, 0.38, 0.38), smoothstep(0.32, 0.68, f)) * (0.68 + 0.48 * b) * texL;
        c = mix(c, vec3(0.90, 0.80, 0.44), smoothstep(0.84, 0.94, sfNoise(sfWorld.xz * 0.35)) * 0.42);
      }
      c = vanGogh(c, px);
      c += vec3(0.18, 0.68, 0.58) * rimF * 0.42;                         // seafoam-teal moonlight Fresnel rim
      c += e;
    } else if (id == 5) {
      // KICKOFF / PENCIL: Da Vinci / Moebius sketchbook (#F1EAD8 paper, #4A4540 graphite cross-hatch, #8FB0C4 wash).
      float L = sfLum(a);
      float w = smoothstep(-0.22, 0.72, ndl) * cookie;
      vec3 pig = clamp(mix(vec3(L), a, 1.32) * 0.95, 0.0, 1.0);
      float v = mix(0.58, 1.0, w);
      if (sfEnv > 0.5) { pig = clamp(mix(vec3(L), a, 1.24) * 0.96, 0.0, 1.0); v = mix(0.76, 1.0, w); }
      vec3 paper = vec3(0.945, 0.918, 0.847);                            // #F1EAD8 archival paper
      vec3 graphite = vec3(0.29, 0.27, 0.25);                            // #4A4540 warm graphite
      float gran = sfNoise(px * 0.35) * 0.5 + sfNoise(px * 1.3) * 0.5;
      float bleed = sfFbm(sfWorld.xz * 0.15 + sfWorld.y * 0.1);
      float wash = clamp(0.90 + 0.06 * (1.0 - v) - 0.10 * bleed, 0.74, 0.96);
      c = mix(paper, pig * mix(0.76, 1.0, v), wash);
      // Light-driven diagonal graphite hatching in shadow areas
      float h1 = smoothstep(0.45, 0.65, fract((px.x + px.y) * 0.16 + bleed * 0.6));
      float h2 = smoothstep(0.48, 0.68, fract((px.x - px.y * 0.8) * 0.14 + bleed * 0.4));
      float hatchMask = (1.0 - smoothstep(0.15, 0.65, w)) * (1.0 - sfEnv * 0.65);
      c = mix(c, graphite, hatchMask * (1.0 - h1 * (0.65 + 0.35 * h2)) * 0.26);
      c *= 0.92 + 0.08 * gran;
      c *= 1.0 - 0.20 * smoothstep(0.60, 0.68, bleed) * (1.0 - smoothstep(0.68, 0.80, bleed));
    } else if (id == 4) {
      // LUSH / FLOW: Painterly Journey / Ghibli / Abzu botanical valley.
      // When a baked UV1 irradiance lightmap is bound (and ?lightmap=off is not set), use albedo * irradiance directly.
      if (sfHasLightmap > 0.5) {
        c = toDisp(toLin(a) * sfLmLight) + e * 0.85;
      } else if (sfDiorama > 0.5 && sfFoliage > 0.5 && uLushGradeOld < 0.5) {
        // Lush look-match 2/4 (#7148016429, #7149180656): R3.2 warm green-gold LEAF_* translucency
        // (trimmed ~25% backlit gain + deeper emerald shadows so leaves sit with lightmapped trunks, not pastel lime).
        float w = smoothstep(-0.18, 0.68, ndl);
        float mv = sfFbm(sfWorld.xz * 0.045 + sfWorld.y * 0.06);
        float hGold = smoothstep(55.0, 145.0, sfWorld.y); // upper sunlit canopy glows warmer green-gold
        vec3 leafSh = vec3(0.11, 0.25, 0.17);
        vec3 leafLit = mix(vec3(0.76, 0.88, 0.40), vec3(0.96, 0.92, 0.38), hGold);
        vec3 leafA = a * (0.88 + 0.22 * mv);
        c = leafA * mix(leafSh, leafLit, w);
        // Back-lit green-gold translucency when facing away from sun + warm sunlit Fresnel rim
        float back = pow(clamp(dot(-V, S) * 0.5 + 0.5, 0.0, 1.0), 2.4);
        c += vec3(0.82, 0.92, 0.34) * back * (0.24 + 0.26 * hGold);
        c += vec3(0.98, 0.88, 0.40) * pow(1.0 - nv, 3.2) * (0.14 + 0.52 * back) * 0.36;
        c = mix(vec3(sfLum(c)), c, 1.22); // rich botanical chroma matching baked flora
        c += e * 0.85;
      } else {
        // Smooth out gritty baked texture noise on the tortoise/surfaces, deep teal shadow (#183A3A),
        // emerald-gold dappled canopy sunlight, and warm golden-hour Fresnel rim light.
        // LOOK-BIBLE 2.1-2.5: backlit, low key. Canopy cookie leaves ~55% in shade; the shadow side sits at
        // ~0.22 of the lit side and goes cool/desaturated; a narrow gold rim swells when looking into the sun.
        float w = smoothstep(-0.10, 0.62, ndl) * cookie;
        float L = sfLum(a);
        if (sfGiant > 0.5 && uGiantFill > 0.0) {
          vec3 up = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          float sky = 0.5 + 0.5 * dot(N, up);
          float key = smoothstep(-0.35, 0.75, dot(N, normalize(vec3(-0.55, 0.55, 0.62))));
          vec3 al = min(mix(vec3(L), a, 1.12) * uGiantGain, vec3(1.0));
          vec3 g = al * uGiantFill * (mix(vec3(0.16, 0.24, 0.22), vec3(0.52, 0.62, 0.56), sky) + vec3(0.97, 0.89, 0.70) * key);
          g += vec3(0.95, 0.84, 0.54) * pow(1.0 - nv, 4.0) * 0.28;
          return g + e * 0.85;
        }
        vec3 aSmooth = sfEnv > 0.5 ? a : mix(mix(vec3(0.12, 0.26, 0.20), vec3(0.42, 0.56, 0.28), smoothstep(0.08, 0.65, L)), a, 0.55);
        // triplanar-ish macro variation: +-15% value, moss drifts olive/gold, bark drifts umber
        float mv = sfFbm(sfWorld.xz * 0.07 + sfWorld.y * 0.11);
        aSmooth *= 0.85 + 0.30 * mv;
        aSmooth = mix(aSmooth, aSmooth * vec3(1.10, 1.02, 0.70), smoothstep(0.55, 0.85, mv) * 0.5);
        vec3 shCol = vec3(0.13, 0.22, 0.24);                               // #0f2a2c..#1f3d3a teal shade
        vec3 litCol = vec3(1.05, 0.96, 0.74);                              // warm gold sun pool
        c = aSmooth * mix(shCol, litCol, w);
        c = mix(vec3(sfLum(c)) * vec3(0.86, 0.98, 1.04), c, mix(0.55, 1.10, w)); // shade loses saturation, goes cool
        float back = pow(clamp(dot(-V, S), 0.0, 1.0), 2.0);
        c += vec3(0.95, 0.84, 0.54) * pow(1.0 - nv, 4.0) * (0.10 + 1.25 * back) * 0.55; // narrow gold rim, strongest backlit
        if (sfEnv < 0.5 && sfViewmodel < 0.5) c *= mix(0.58, 1.0, smoothstep(0.0, 4.0, sfWorld.y)); // fake AO toward the ground (excluded on viewmodel hands)
        c *= 0.70;                                                         // exposure down; the pool comes from fog + shafts
        c += e * 0.85;
      }
    } else if (id == 6) {
      // SCOPE CREEP / GRAPHIC DESERT CANYON: 1950s theatrical cartoon gouache short.
      // Buttery-smooth painted gouache color blocks (zero gritty photo-texture scuffs on the tortoise!),
      // terracotta #C84B28, deep teal shadows #143A45, warm cream highlights #F5E1B8, & theatrical spotlighting.
      vec3 hh = a / max(max(a.r, max(a.g, a.b)), 1e-3);
      float L = sfLum(a);
      vec3 col = vec3(0.0);
      vec2 stUv = vec2(sfWorld.z * 0.035, sfWorld.x * 0.008 + sfWorld.y * 0.04);
      float strata = smoothstep(0.36, 0.64, 0.65 * sfNoise(stUv) + 0.35 * sfNoise(stUv * 2.2 + 5.1));
      float scuteBand = smoothstep(0.22, 0.58, L);
      if (sfEnv > 0.5) {
        col = a; // world.js already paints the terracotta canyon strata & winding slate-teal desert road
      } else if (hh.g > hh.r * 1.02 && hh.g >= hh.b * 0.95) {
        // Stylized 1950s cartoon gouache olive-jade tortoise shell, head & spiral cacti (smooth gouache bands, zero UV scuffs)
        col = mix(vec3(0.24, 0.46, 0.26), vec3(0.46, 0.68, 0.32), scuteBand);
      } else if (L > 0.70) {
        col = vec3(0.96, 0.88, 0.72);                                      // warm cream gouache highlight (#F5E1B8)
      } else if (hh.r > hh.b * 1.08) {
        // Painted red-ochre & terracotta canyon arches/mesas & hands
        col = mix(vec3(0.76, 0.32, 0.18), vec3(0.94, 0.58, 0.30), scuteBand);
      } else {
        // Tortoise skin/shell & distant mesas: clean 2-tone olive-sage & twilight mauve gouache
        col = mix(vec3(0.28, 0.44, 0.30), vec3(0.52, 0.64, 0.38), scuteBand);
      }
      // Expressive 2-stop painted gouache ramp with deep teal shadow (#143A45) + theatrical spotlight vignette
      float gRamp = smoothstep(-0.06, 0.16, ndl) * cookie;
      vec3 tealShadow = vec3(0.16, 0.35, 0.42);
      vec3 warmStageKey = vec3(1.08, 0.96, 0.80);
      float spot = 0.84 + 0.24 * smoothstep(0.78, 0.14, length((uv - vec2(0.52, 0.46)) * vec2(1.25, 1.0)));
      float dryBrush = 0.94 + 0.09 * sfNoise(vec2(px.x * 0.045, px.y * 0.22));
      c = col * mix(tealShadow, warmStageKey, gRamp) * spot * dryBrush;
      c += vec3(0.98, 0.78, 0.42) * rimF * (0.32 + 0.58 * sunBack) * 0.52; // crisp theatrical golden rim
      c += e * 0.85;
    } else if (id == 2) {
      // BLOCKER / STORM: Inside / Gris chiaroscuro (#1F2A38 slate-indigo, wet specular basalt, cyan-silver Fresnel rim, warm amber beacon).
      float L = sfLum(a);
      float w = smoothstep(-0.22, 0.78, ndl) * cookie;
      float flash = pow(smoothstep(0.89, 0.99, sfNoise(vec2(uTime * 0.42, 3.7))), 2.0) * (1.0 - 0.8 * uCalm);
      if (sfEnv > 0.5) {
        float Lr = clamp(L * (0.65 + 0.45 * w), 0.0, 1.0);
        c = mix(vec3(0.12, 0.17, 0.24), vec3(0.38, 0.48, 0.60), smoothstep(0.12, 0.86, Lr));
        // Wet basalt rain specular sheen
        float wetSpec = pow(max(dot(reflect(-S, N), V), 0.0), 10.0) * (0.25 + 0.55 * sfNoise(sfWorld.xz * 0.22));
        c += vec3(0.58, 0.74, 0.90) * wetSpec * 0.38;
      } else {
        vec3 darkSlate = mix(vec3(0.08, 0.11, 0.16), vec3(0.22, 0.29, 0.38), w);
        c = mix(darkSlate, a * mix(vec3(0.20, 0.26, 0.35), vec3(0.52, 0.62, 0.74), w), 0.42);
        c += vec3(0.46, 0.78, 0.98) * pow(1.0 - nv, 3.2) * (0.58 + 0.35 * flash); // cold cyan-silver wet rim
        c += e * 0.95;                                                             // warm amber beacon cuts through storm
      }
      c += vec3(0.78, 0.86, 0.96) * flash * 0.18;
      float streak = smoothstep(0.79, 0.97, sfNoise(vec2((uv.x + uv.y * 0.55) * 5.0 - uTime * (3.5 - 2.3 * uCalm), (uv.y - uv.x * 0.55) * 70.0)));
      c = mix(c, vec3(0.84, 0.90, 0.98), streak * 0.28 * (1.0 - 0.75 * uCalm));
      // Low volumetric height-fog slabs hugging distant drowned ruins (on ground sfEnv, starts beyond 260u so wet basalt ground stays crisp)
      vec2 slR = mix(vec2(105.0, 270.0), vec2(260.0, 580.0), sfEnv);
      float slabDist = smoothstep(slR.x, slR.y, dist);
      float slab = slabDist * exp(-max(sfWorld.y - 8.0, 0.0) * 0.045) * (0.45 + 0.55 * sfNoise(sfWorld.xz * 0.018 + vec2(uTime * 0.08, 0.0)));
      float mist = max(slab * 0.56, smoothstep(0.42, 0.0, uv.y) * slabDist * 0.38);
      c = mix(c, vec3(0.28, 0.36, 0.46) + flash * 0.15, mist * (0.60 - 0.30 * uCalm));
    } else {
      // SHIP / DAWN & CATHEDRAL FINALE: Journey / Firewatch soft painted ramp, violet shadow (#7D6FA8), rose-gold key (#FFD9A8).
      float b = smoothstep(-0.16, 0.58, ndl) * cookie;
      if (sfGiant > 0.5) {
        // Sit the live tortoise inside the twilight Finale painting (deep indigo shadow, muted moss, warm cathedral amber + teal rim)
        vec3 muted = mix(vec3(sfLum(a)), a, 0.50);
        float topLit = smoothstep(-0.15, 0.65, N.y) * 0.45 + b * 0.55;
        c = muted * mix(vec3(0.14, 0.16, 0.25), vec3(0.46, 0.41, 0.44), topLit);
        c += vec3(1.0, 0.74, 0.36) * pow(1.0 - nv, 2.4) * (0.36 + 0.44 * smoothstep(-0.1, 0.8, N.y));
        c += vec3(0.42, 0.78, 0.68) * pow(1.0 - nv, 3.8) * 0.14;
        c += e;
      } else {
        c = a * mix(vec3(0.49, 0.44, 0.66), vec3(1.16, 0.96, 0.78), b);
        c = mix(vec3(sfLum(c)), c, 1.08);
        c += vec3(1.0, 0.76, 0.44) * pow(1.0 - nv, 2.6) * (0.28 + 0.72 * sunBack) * 0.65; // golden Fresnel rim
        c += e;
      }
    }
    if (sfFoliage > 0.5 && id != 2) {
      // Subsurface leaf backlight translucency (#E8F08A) + skylight bounce so canopies glow when backlit.
      float fBack = pow(clamp(dot(V, -S) * 0.5 + 0.5, 0.0, 1.0), 3.2);
      vec3 backCol = id == 4 ? vec3(0.91, 0.94, 0.54) : vec3(0.78, 0.84, 0.46);
      c += (vec3(0.05, 0.12, 0.08) + backCol * fBack * 0.46) * (id == 1 ? 0.28 : 0.72);
    }
    if (uStormWet > 0.01 && (sfViewmodel > 0.5 || dist < 4.5)) {
      // UV-agnostic Storm wetness on foreground hands & balcony (#7244466620, #7246219660):
      // wet darkening, pinned micro-beads, wind-slanted run-off streaks, and flash-reactive Fresnel sheen.
      float wet = clamp(uStormWet, 0.0, 1.0) * (sfViewmodel > 0.5 ? 1.0 : (1.0 - smoothstep(2.2, 4.5, dist)));
      c *= mix(1.0, 0.78, wet * 0.85);
      vec2 wCoord = vec2((sfWorld.x + sfWorld.z) * 14.0, sfWorld.y * 14.0);
      float beads = smoothstep(0.68, 0.90, sfNoise(wCoord * 1.9 + vec2(0.0, uTime * 0.25)));
      float tracks = smoothstep(0.66, 0.88, sfNoise(vec2(wCoord.x * 1.6 - wCoord.y * 0.35 - uTime * 1.4, wCoord.y * 0.45 + uTime * 2.2)));
      float wetMask = clamp(0.35 + beads * 0.45 + tracks * 0.55, 0.0, 1.2);
      float wetSpec = pow(max(dot(reflect(-S, N), V), 0.0), 14.0) * (0.45 + 0.55 * wetMask);
      float wetFres = pow(1.0 - nv, 2.8) * (0.38 + 0.62 * wetMask);
      vec3 wetCol = mix(vec3(0.32, 0.44, 0.58), vec3(0.62, 0.76, 0.92), clamp(uStormFlash * 0.75, 0.0, 1.0));
      float wetFlashRim = sfViewmodel > 0.5 ? (0.10 + 0.14 * uStormFlash) : (0.16 + 0.22 * uStormFlash);
      c += wetCol * (wetSpec * 0.24 + wetFres * wetFlashRim) * wet;
    }
    return sfFogAndGrade(id, c, dist);
  }
  vec3 styledLit(vec3 a, vec3 l, vec3 e, vec3 N, vec3 V, float dist, float m, float rim){
    vec3 sa = shade(uFrom, a, l, e, N, V, dist);
    vec3 sb = sa;
    if (uFrom != uTo) sb = shade(uTo, a, l, e, N, V, dist); // second look only on a border
    return applyRim(mix(sa, sb, m), rim);
  }
  // Unlit shaders (grass, fish): shaded as if facing up toward the camera.
  vec3 styled(vec3 c, float dist, float m, float rim){
    vec3 up = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    sfEnv = 1.0;
    vec3 r = styledLit(c, c, vec3(0.0), up, vec3(0.0, 0.0, 1.0), dist, m, rim);
    sfEnv = 0.0;
    return r;
  }
  // Normal-mapped environment ground: passes real world-space normal & view vector into each look's shading.
  vec3 styledEnv(vec3 a, vec3 l, vec3 N, vec3 V, float dist, float m, float rim){
    sfEnv = 1.0;
    vec3 r = styledLit(a, l, vec3(0.0), N, V, dist, m, rim);
    sfEnv = 0.0;
    return r;
  }
  // Grade only, no re-shading: for surfaces that are mostly reflection or light (lake, water).
  vec3 grade(int id, vec3 c, float dist){
    if (id == 1) c *= vec3(0.32, 0.46, 0.64);
    else if (id == 2) c = mix(vec3(sfLum(c)) * vec3(0.68, 0.78, 0.96), c, 0.28);
    else if (id == 3) c *= vec3(1.06, 0.92, 0.86);
    else if (id == 4) c *= vec3(0.96, 1.04, 0.98);
    else if (id == 5) c = mix(vec3(0.58, 0.72, 0.84), c, 0.42);
    else if (id == 6) c = mix(vec3(0.24, 0.52, 0.62), c, 0.36);
    else c *= vec3(1.04, 1.0, 0.92);
    return sfFogAndGrade(id, c, dist);
  }
  vec3 graded(vec3 c, float dist, float m, float rim){
    return applyRim(mix(grade(uFrom, c, dist), grade(uTo, c, dist), m), rim);
  }
`;

// Our looks do their own lighting, so the full PBR shader underneath is wasted compile time. Swap it for
// Lambert, which keeps maps, normal maps, AO, emissive and skinning at a fraction of the shader size.
function toLambert(m) {
  const l = new THREE.MeshLambertMaterial({
    color: m.color, map: m.map, normalMap: m.normalMap, aoMap: m.aoMap, aoMapIntensity: m.aoMapIntensity ?? 1,
    emissive: m.emissive, emissiveMap: m.emissiveMap, emissiveIntensity: m.emissiveIntensity ?? 1,
    transparent: m.transparent, opacity: m.opacity, side: m.side, alphaTest: m.alphaTest, flatShading: m.flatShading,
    vertexColors: Boolean(m.vertexColors),
  });
  if (m.normalScale) l.normalScale.copy(m.normalScale);
  l.name = m.name;
  return l;
}

// Patch any material (including ones from GLB files) into the style system.
// styleMaps: { [lookId]: THREE.Texture } hand-painted base colour per world, in the model's own UVs.
export function stylize(mat, styleMaps = null, opts = null) {
  const viewmodel = Boolean(opts?.viewmodel);
  const riderProp = Boolean(opts?.riderProp);
  const viewmodelSkin = opts?.viewmodelSkin != null
    ? Boolean(opts.viewmodelSkin)
    : Boolean(viewmodel && (mat.roughnessMap || mat.normalMap || /hands_skin/i.test(mat.name || '')));
  const skinRoughMap = viewmodelSkin ? (mat.roughnessMap || null) : null;
  if (mat.isMeshStandardMaterial) mat = toLambert(mat);
  const ids = styleMaps ? Object.keys(styleMaps).map(Number) : [];
  const bend = Boolean(opts?.bend);
  const foliage = Boolean(opts?.foliage);
  const diorama = Boolean(opts?.diorama);
  const lightmap = opts?.lightmap || null;
  const lightmapScale = Number.isFinite(opts?.lightmapScale) ? opts.lightmapScale : 4.0;
  const hasLightmap = Boolean(lightmap);
  const worldId = Number.isInteger(opts?.worldId) ? opts.worldId : -1;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, STYLE);
    sh.uniforms.uOwnerWorld = { value: worldId };
    if (skinRoughMap) {
      sh.uniforms.uSkinRoughMap = { value: skinRoughMap };
    }
    if (hasLightmap) {
      sh.uniforms.uLightmap = { value: lightmap };
      sh.uniforms.uLightmapScale = { value: lightmapScale };
    }
    ids.forEach((id) => { sh.uniforms[`uSM${id}`] = { value: styleMaps[id] }; });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSfW;\n${hasLightmap ? '#ifndef USE_UV1\nattribute vec2 uv1;\n#endif\nvarying vec2 vSfLmUv;\n' : ''}uniform vec3 uFront, uGiant, uTouchAt; uniform float uRadius, uWidth, uTime, uTouchAge, uBrushAmt, uAmbient, uStorm; uniform int uLookFrom, uLookTo, uOwnerWorld;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        ${hasLightmap ? 'vSfLmUv = uv1;' : ''}
        {
          mat3 sfM3 = mat3(modelMatrix);
          vec3 sfPivotW = modelMatrix[3].xyz;
          #ifdef USE_INSTANCING
            sfM3 = sfM3 * mat3(instanceMatrix);
            sfPivotW = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
          #endif
          if (uOwnerWorld >= 0) {
            float sfEm = 1.0;
            if (uLookFrom != uLookTo) {
              float sfWd = length(sfPivotW.xz - uFront.xz);
              float sfWave = smoothstep(sfWd - 22.0, sfWd + 32.0, uRadius);
              if (uOwnerWorld == uLookTo) {
                sfEm = sfWave;
              } else if (uOwnerWorld == uLookFrom) {
                sfEm = 1.0 - sfWave;
              } else {
                sfEm = 0.0;
              }
            } else if (uOwnerWorld != uLookTo) {
              sfEm = 0.0;
            }
            if (sfEm < 0.999) {
              float sfSy = sfEm;
              float sfSxz = mix(0.20, 1.0, sfEm);
              if (uOwnerWorld == 2) {
                sfSy = pow(max(sfEm, 0.0), 0.55);
                sfSxz = mix(0.12, 1.0, sfEm);
              } else if (uOwnerWorld == 6) {
                float sfPop = sin(clamp(sfEm, 0.0, 1.0) * 3.14159265) * 0.16;
                sfSy = clamp(sfEm, 0.0, 1.0) * (1.0 + sfPop);
                sfSxz = mix(0.25, 1.0, sfEm) * (1.0 - sfPop * 0.35);
              } else if (uOwnerWorld == 4) {
                sfSy = sfEm * sfEm * (3.0 - 2.0 * sfEm);
                sfSxz = mix(0.35, 1.0, sfSy);
              }
              transformed.y *= sfSy;
              transformed.xz *= sfSxz * step(0.004, sfEm);
            }
          }
          float sfSc = length(sfM3[0]);
          vec4 sfP = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            sfP = instanceMatrix * sfP;
          #endif
          vec3 sfWv = (modelMatrix * sfP).xyz;
          ${foliage ? `
          // Foliage & vine wind sway with world-space noise phase so nothing moves in sync (0 extra draws, ?ambient=off)
          float sfWindDist = (1.0 - smoothstep(140.0, 220.0, length(sfPivotW - cameraPosition))) * uAmbient;
          if (sfWindDist > 0.001) {
            float sfPhase = fract(sin(dot(floor(sfWv.xz * 0.22), vec2(12.9898, 78.233))) * 43758.5453) * 6.28318;
            float sfWh = clamp(sfWv.y / 24.0, 0.0, 1.25);
            float sfWh2 = sfWh * sfWh;
            float sfWamp = (1.0 + uStorm * 0.95) * 0.36 * sfWindDist;
            float sfWx = (sin(uTime * 1.15 + sfPhase + sfWv.x * 0.045 + sfWv.z * 0.038) * 0.95 + sin(uTime * 2.35 + sfPhase * 1.7 + sfWv.x * 0.16 - sfWv.z * 0.14) * 0.28) * sfWh2 * sfWamp;
            float sfWz = (cos(uTime * 0.95 + sfPhase * 1.3 + sfWv.z * 0.052 - sfWv.x * 0.032) * 0.80 + cos(uTime * 2.05 + sfPhase * 0.9 + sfWv.z * 0.18 + sfWv.x * 0.12) * 0.24) * sfWh2 * sfWamp;
            float sfWy = sin(uTime * 1.65 + sfPhase * 0.7 + sfWv.x * 0.11 + sfWv.z * 0.09) * sfWh * 0.14 * sfWamp;
            vec3 sfWindV = vec3(sfWx, sfWy, sfWz);
            transformed += vec3(dot(sfM3[0], sfWindV), dot(sfM3[1], sfWindV), dot(sfM3[2], sfWindV)) / max(sfSc * sfSc, 1e-6);
          }
          if (uTouchAge < 1.8) {
            float sfCamSafe = smoothstep(6.0, 16.0, length(sfWv - cameraPosition));
            vec3 sfTv = sfWv - uTouchAt;
            float sfTl = length(sfTv);
            float sfTd = max(0.0, 1.0 - sfTl / 28.0);
            float sfEnvT = exp(-uTouchAge * 2.0) * (1.0 - smoothstep(1.4, 1.8, uTouchAge));
            // Directional outward parting push when brushing foliage + damped elastic settle
            float sfPart = (1.0 + uBrushAmt * 1.45) * sfEnvT * sfTd * sfTd * clamp(sfWv.y / 18.0, 0.2, 1.5) * (1.35 + 0.45 * sin(uTouchAge * 6.0)) * sfCamSafe;
            vec2 sfTdir = sfTv.xz / max(length(sfTv.xz), 1e-4);
            vec3 sfSwV = vec3(sfTdir.x * sfPart, -abs(sfPart) * 0.16, sfTdir.y * sfPart);
            transformed += vec3(dot(sfM3[0], sfSwV), dot(sfM3[1], sfSwV), dot(sfM3[2], sfSwV)) / max(sfSc * sfSc, 1e-6);
          }
          ` : ''}
          ${bend ? `
          vec2 sfGd = sfWv.xz - uGiant.xz;
          float sfGdLen = length(sfGd);
          if (sfGdLen < 56.0) {
            float sfLean = 1.0 - sfGdLen / 56.0;
            sfLean *= sfLean;
            float sfH = clamp(sfWv.y, 0.0, 24.0) / 24.0;
            vec2 sfOff = (sfGd / max(sfGdLen, 1e-4)) * (sfLean * sfH * 5.2);
            vec3 sfOffV = vec3(sfOff.x, 0.0, sfOff.y);
            transformed += vec3(dot(sfM3[0], sfOffV), dot(sfM3[1], sfOffV), dot(sfM3[2], sfOffV)) / max(sfSc * sfSc, 1e-6);
          }` : ''}
        }`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 sfWp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          sfWp = instanceMatrix * sfWp;
        #endif
        vSfW = (modelMatrix * sfWp).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${STYLE_GLSL}\nvarying vec3 vSfW;\n${hasLightmap ? 'uniform sampler2D uLightmap; uniform float uLightmapScale; varying vec2 vSfLmUv;\n' : ''}${skinRoughMap ? 'uniform sampler2D uSkinRoughMap;\n' : ''}uniform vec3 uTouchAt; uniform float uTouchAge;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        sfWorld = vSfW; float sfRim; float sfM = styleMask(sfRim);
        totalEmissiveRadiance *= mix(emissiveGain(uFrom), emissiveGain(uTo), sfM);
        if (uTouchAge < 1.4) {
          float sfTg = max(0.0, 1.0 - length(vSfW - uTouchAt) / 22.0);
          float sfTp = sfTg * sfTg * exp(-uTouchAge * 2.4) * (0.65 + 0.35 * sin(uTouchAge * 20.0));
          totalEmissiveRadiance += vec3(1.0, 0.84, 0.48) * (sfTp * 0.52);
        }`)
      .replace('#include <opaque_fragment>', `
        #ifdef USE_AOMAP
          float sfAO = pow(ambientOcclusion, 1.6);
        #else
          float sfAO = 1.0;
        #endif
        ${foliage ? 'sfFoliage = 1.0;' : ''}
        ${viewmodel ? 'sfViewmodel = 1.0;' : ''}
        ${viewmodelSkin ? 'sfViewmodelSkin = 1.0;' : ''}
        ${riderProp ? 'sfRiderProp = 1.0;' : ''}
        ${skinRoughMap ? '#ifdef USE_MAP\n  sfSkinRough = texture2D(uSkinRoughMap, vMapUv).g;\n#else\n  sfSkinRough = 0.58;\n#endif' : ''}
        ${diorama ? 'sfDiorama = 1.0;' : ''}
        ${opts?.giant ? 'sfGiant = 1.0;' : ''}
        ${hasLightmap ? 'vec4 sfLmTex = texture2D(uLightmap, vSfLmUv); sfHasLightmap = 1.0 - uLightmapOff; sfLmLight = sfLmTex.rgb * uLightmapScale * sfLmTex.a;' : ''}
        outgoingLight = toLin(styledLit(toDisp(diffuseColor.rgb) * sfAO, toDisp(outgoingLight), toDisp(totalEmissiveRadiance), normalize(normal), normalize(vViewPosition), length(vViewPosition), sfM, sfRim));
        ${hasLightmap ? 'sfHasLightmap = 0.0; sfLmLight = vec3(1.0);' : ''}
        ${diorama ? 'sfDiorama = 0.0;' : ''}
        ${viewmodelSkin ? 'sfViewmodelSkin = 0.0; sfSkinRough = 0.58;' : ''}
        ${riderProp ? 'sfRiderProp = 0.0;' : ''}
        ${viewmodel ? 'sfViewmodel = 0.0;' : ''}
        ${foliage ? 'sfFoliage = 0.0;' : ''}
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => `sf-style${bend ? '-b' : ''}${foliage ? '-f' : ''}${viewmodel ? '-v' : ''}${viewmodelSkin ? '-vs' : ''}${riderProp ? '-rp' : ''}${skinRoughMap ? '-sr' : ''}${diorama ? '-d' : ''}${opts?.giant ? '-g' : ''}${hasLightmap ? '-lm' : ''}`;
  return mat;
}

// Inverted-hull ink outline, only drawn where the current look wants outlines (warm sepia-indigo in Looney, graphite in Pencil).
export const hullMaterial = new THREE.ShaderMaterial({
  uniforms: STYLE,
  side: THREE.BackSide,
  vertexShader: `varying vec3 vSfW; void main(){ vSfW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `${STYLE_GLSL} varying vec3 vSfW;
    void main(){ sfWorld = vSfW; float r; float m = styleMask(r);
      if (mix(outlineOn(uFrom), outlineOn(uTo), m) < 0.5) discard;
      vec3 cA = uFrom == 5 ? vec3(0.29, 0.27, 0.25) : vec3(0.16, 0.11, 0.18);
      vec3 cB = uTo == 5 ? vec3(0.29, 0.27, 0.25) : vec3(0.16, 0.11, 0.18);
      gl_FragColor = vec4(toLin(mix(cA, cB, m)), 1.0); }`,
});

export function skyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: STYLE,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `${STYLE_GLSL} varying vec3 vDir;
      // Starry Night: three great spirals, strokes along them, yellow stars with halos.
      // Written without arrays, loops or early returns: Direct3D's shader compiler (Chrome on Windows)
      // takes tens of seconds on those.
      float spiral(vec2 q, vec2 c){ vec2 d = q - c; float r = length(d); return sin(atan(d.y, d.x) * 2.0 + r * 9.0 - uTime * (0.3 - 0.22 * uCalm)) * exp(-r * 1.6); }
      vec3 starry(vec3 c, vec3 dir){
        vec2 q = vec2(atan(dir.z, dir.x) * 1.6, dir.y * 3.0);
        float sw = spiral(q, vec2(-0.6, 1.2)) + spiral(q, vec2(1.4, 1.6)) + spiral(q, vec2(3.0, 1.0));
        c += vec3(0.35, 0.60, 0.95) * smoothstep(0.1, 0.9, sw) * 0.9 * smoothstep(0.0, 0.25, dir.y);
        c = vanGogh(c, gl_FragCoord.xy);
        vec2 f = fract(q * 2.2) - 0.5;
        float star = step(0.82, sfHash(floor(q * 2.2))), rr = length(f);
        c += vec3(1.0, 0.86, 0.35) * star * (smoothstep(0.12, 0.0, rr) * 1.6 + smoothstep(0.32, 0.18, rr) * smoothstep(0.14, 0.2, rr) * 0.5) * smoothstep(0.05, 0.3, dir.y);
        return c;
      }
      vec3 paintSky(int id, vec3 c, vec3 dir){
        vec3 o = c;
        vec2 q = vec2(atan(dir.z, dir.x) * 3.0, dir.y * 6.0);
        if (id == 1) {
          o = starry(c, dir);
        } else if (id == 5) {   // watercolour: cerulean sky wash, warm paper horizon band, and painted cumulus
          float wVar = sfFbm(q * 0.45 + vec2(3.1, 1.7));
          vec3 skyWash = mix(c * vec3(0.88, 0.94, 1.04), c * vec3(1.04, 1.01, 0.94), wVar);
          skyWash = mix(skyWash, vec3(0.82, 0.72, 0.52), smoothstep(0.18, 0.0, dir.y) * 0.38);
          float cl = sfFbm(q * 0.85 + vec2(uTime * 0.01, 0.0));
          float body = smoothstep(0.56, 0.68, cl) * smoothstep(0.05, 0.28, dir.y);
          vec3 cloud = mix(vec3(0.56, 0.70, 0.84), vec3(0.945, 0.918, 0.847), smoothstep(0.60, 0.76, cl));
          o = mix(skyWash, cloud, body * 0.82) * (0.94 + 0.06 * sfNoise(gl_FragCoord.xy * 0.4));
        } else if (id == 6) {   // 1950s theatrical cartoon gouache deep cobalt twilight sky with stylized graphic periwinkle cloud swirls
          vec3 deepCobalt = mix(vec3(0.24, 0.38, 0.68), vec3(0.09, 0.17, 0.40), smoothstep(0.0, 0.55, dir.y));
          vec3 horizonGlow = mix(vec3(0.84, 0.48, 0.26), deepCobalt, smoothstep(-0.02, 0.18, dir.y));
          float swirl = sin(q.x * 0.55 + dir.y * 8.5 + sfNoise(q * 0.35 + vec2(uTime * 0.015, 0.0)) * 3.8);
          float clRibbon = smoothstep(0.35, 0.72, swirl) * smoothstep(0.06, 0.24, dir.y) * (1.0 - smoothstep(0.48, 0.72, dir.y));
          vec3 ribbonCol = mix(vec3(0.34, 0.48, 0.76), vec3(0.56, 0.70, 0.92), smoothstep(0.45, 0.85, swirl));
          o = mix(horizonGlow, ribbonCol, clRibbon * 0.72);
        } else if (id == 4) {   // Lush: Ghibli soft painted sky clouds & warm sun horizon haze
          float cl = sfFbm(q * 0.55 + vec2(uTime * 0.006, 0.0));
          float body = smoothstep(0.56, 0.74, cl) * smoothstep(0.06, 0.30, dir.y);
          vec3 cloud = mix(vec3(0.74, 0.84, 0.82), vec3(0.98, 0.96, 0.88), smoothstep(0.60, 0.78, cl));
          o = mix(c, cloud, body * 0.48);
          float ts = dot(dir, sunW(4));                                   // the bright pool sits around the sun
          o = o * mix(0.70, 1.0, smoothstep(-0.3, 0.8, ts)) + sunCol(4) * (pow(max(ts, 0.0), 8.0) * 0.45 + pow(max(ts, 0.0), 90.0) * 0.8);
        } else if (id == 2) {   // Storm: Turner / Inside brooding storm cloud banks
          float cl = sfFbm(vec2(q.x * 0.5 + uTime * 0.025, q.y * 1.1));
          o = mix(c * 0.78, vec3(0.32, 0.40, 0.50), smoothstep(0.38, 0.75, cl) * smoothstep(0.0, 0.35, dir.y));
          o += vec3(0.36, 0.56, 0.92) * uStormFlash * 0.38 * smoothstep(0.08, 0.58, dir.y);
        }
        return o;
      }
      void main(){ sfWorld = cameraPosition + normalize(vDir) * 45.0; /* the sky is the camera's world's; it turns near a border */ float r; float m = styleMask(r); float h = smoothstep(-0.05, 0.58, vDir.y);
        vec3 a = mix(fogCol(uFrom), skyTop(uFrom), h), b = mix(fogCol(uTo), skyTop(uTo), h);
        a = paintSky(uFrom, a, vDir);
        if (uFrom == uTo) b = a; else b = paintSky(uTo, b, vDir); // paint twice only on a border
        gl_FragColor = vec4(toLin(mix(a, b, m)), 1.0); } // no seam glow in the sky`,
  });
}
