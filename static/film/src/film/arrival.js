import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { STYLE, STYLE_GLSL } from './style';
import { shoreX } from './ocean';

// Atmosphere for the arrival: the drowned cathedral's air behaves like water.
// Everything here is one draw call per layer and animates on the GPU from uTime.

const CATHEDRAL = new THREE.Vector3(310, 0, -12);
const rand = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();

// Low dawn sun behind the cathedral, the source for the god rays.
export function buildSun() {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(24, 24, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.95, 0.72, 0.5), transparent: true, depthWrite: false, fog: false }),
  );
  m.position.set(520, 62, -480); // low, between the towers, behind the nave
  return m;
}

// Dust motes drifting in the light. Additive points; brightness follows the look.
export function buildDust(count = 900) {
  const pos = new Float32Array(count * 3), seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = 40 + rand() * 230; pos[i * 3 + 1] = 1 + rand() * 55; pos[i * 3 + 2] = -70 + rand() * 120;
    seed[i] = rand() * 100;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE, uAmt: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime; attribute float seed; varying float vTw; varying vec3 vSfW;
      void main(){
        vec3 p = position;
        p += vec3(sin(uTime * 0.11 + seed) * 3.0, sin(uTime * 0.07 + seed * 1.7) * 2.0, cos(uTime * 0.09 + seed * 0.6) * 3.0);
        vSfW = (modelMatrix * vec4(p, 1.0)).xyz;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vTw = 0.6 + 0.4 * sin(uTime * 1.3 + seed * 5.0);
        gl_PointSize = clamp(260.0 / -mv.z, 1.0, 6.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL} uniform float uAmt; varying float vTw; varying vec3 vSfW;
      void main(){
        float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
        sfWorld = vSfW; float rim; float m = styleMask(rim);
        float glow = mix(emissiveGain(uFrom), emissiveGain(uTo), m);
        vec3 c = mix(vec3(1.0, 0.86, 0.66), vec3(0.4, 1.0, 0.9), step(0.6, glow));
        gl_FragColor = vec4(toLin(c) * (1.0 - d * 2.0) * vTw * uAmt, 1.0);
      }`,
  });
  const pts = new THREE.Points(g, mat);
  pts.frustumCulled = false;
  return pts;
}

// Fish swimming through the air around the cathedral. Paths are computed per frame on the CPU
// (cheap: a few dozen instances); the tail wag is in the vertex shader.
function fishGeometry() {
  // A koi: lathed spindle body (smooth, 24 sides), a forked curved tail, dorsal and side fins.
  const prof = [];
  for (let i = 0; i <= 20; i++) {
    const u = i / 20, x = -1.8 + u * 3.6;                       // tail (x=-1.8) to nose (x=1.8)
    const r = 0.55 * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.8)), 0.9) * (u > 0.85 ? 1 - (u - 0.85) * 2.2 : 1);
    prof.push(new THREE.Vector2(Math.max(0.02, r), x));
  }
  const body = new THREE.LatheGeometry(prof, 24); body.rotateZ(-Math.PI / 2); body.scale(1, 0.85, 0.62);
  const tailShape = new THREE.Shape();
  tailShape.moveTo(0, 0); tailShape.quadraticCurveTo(-0.6, 0.55, -1.3, 0.9); tailShape.quadraticCurveTo(-0.95, 0.0, -1.3, -0.9);
  tailShape.quadraticCurveTo(-0.6, -0.55, 0, 0);
  const tail = new THREE.ShapeGeometry(tailShape, 12); tail.translate(-1.65, 0, 0);
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0); finShape.quadraticCurveTo(-0.3, 0.6, -0.9, 0.55); finShape.quadraticCurveTo(-0.6, 0.15, -0.8, 0); finShape.lineTo(0, 0);
  const dorsal = new THREE.ShapeGeometry(finShape, 8); dorsal.translate(0.5, 0.42, 0);
  const side1 = new THREE.ShapeGeometry(finShape, 8); side1.scale(0.6, 0.6, 1); side1.rotateX(Math.PI / 2.4); side1.translate(0.9, -0.25, 0.3);
  const side2 = side1.clone(); side2.scale(1, 1, -1);
  return mergeGeometries([body, tail, dorsal, side1, side2].map((g) => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; }));
}

export function buildFish(count = 36) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime; varying vec3 vN; varying float vDist; varying float vSide; varying vec3 vSfW; varying vec3 vObjP; varying float vSeed;
      void main(){
        vec3 p = position;
        float ph = float(gl_InstanceID) * 1.7; vSeed = fract(float(gl_InstanceID) * 0.618); vObjP = position;
        p.z += sin(uTime * 4.0 + ph - p.x * 1.4) * 0.22 * smoothstep(0.8, -2.2, p.x);
        vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0); vSfW = w.xyz;
        vN = normalize(mat3(modelMatrix * instanceMatrix) * normal);
        vec4 mv = viewMatrix * w; vDist = length(mv.xyz); vSide = p.y;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL} varying vec3 vN; varying float vDist; varying float vSide; varying vec3 vSfW; varying vec3 vObjP; varying float vSeed;
      void main(){
        sfWorld = vSfW; float rim; float m = styleMask(rim);
        float l = 0.45 + 0.55 * max(0.0, dot(normalize(vN), normalize(vec3(0.6, 0.8, 0.2))));
        // Koi markings: white body with orange and black patches (per fish, from its instance id).
        float pat = sfNoise(vObjP.xy * 1.6 + vec2(vSeed * 13.0, 0.0));
        vec3 koi = pat > 0.62 ? vec3(0.95, 0.42, 0.12) : pat < 0.2 ? vec3(0.08, 0.07, 0.07) : vec3(0.96, 0.93, 0.88);
        vec3 c = koi * l;
        c += vec3(0.1, 0.7, 0.6) * mix(emissiveGain(uFrom), emissiveGain(uTo), m) * 0.5;
        gl_FragColor = vec4(toLin(styled(c, vDist, m, rim)), 1.0);
      }`,
  });
  const mesh = new THREE.InstancedMesh(fishGeometry(), mat, count);
  mesh.frustumCulled = false;
  const paths = Array.from({ length: count }, () => ({
    r: 55 + rand() * 80, y: 14 + rand() * 70, speed: (0.05 + rand() * 0.07) * (rand() > 0.5 ? 1 : -1),
    a0: rand() * Math.PI * 2, bob: rand() * 6, size: 0.8 + rand() * 1.4,
  }));
  const o = new THREE.Object3D();
  mesh.userData.update = (time) => {
    paths.forEach((f, i) => {
      const a = f.a0 + time * f.speed;
      o.position.set(CATHEDRAL.x + Math.cos(a) * f.r, f.y + Math.sin(time * 0.4 + f.bob) * 1.5, CATHEDRAL.z + Math.sin(a) * f.r * 0.8);
      o.rotation.set(0, -a - (f.speed > 0 ? Math.PI / 2 : -Math.PI / 2), Math.sin(time * 0.4 + f.bob) * 0.1);
      o.scale.setScalar(f.size); o.updateMatrix(); mesh.setMatrixAt(i, o.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  return mesh;
}

// Grass, reeds, and lush 3-crossed-blade botanical meadow tufts: animates continuously on the GPU from uTime.
export function buildShoreGrass(count = 8000, place = null) {
  let tuftGeo;
  if (place) {
    // Lush valley meadow tuft: 3 intersecting wide curved botanical blades at 0, 60, 120 deg
    // so tufts never collapse into invisible sub-pixel slivers when viewed from the y=34 balcony.
    const parts = [];
    for (let k = 0; k < 3; k++) {
      const b = new THREE.PlaneGeometry(0.95, 1, 1, 3);
      b.translate(0, 0.5, 0);
      const bp = b.attributes.position;
      for (let i = 0; i < bp.count; i++) {
        const y = bp.getY(i);
        bp.setX(i, bp.getX(i) * (1 - 0.68 * y));
        bp.setZ(i, bp.getZ(i) + y * y * 0.18 * (k % 2 === 0 ? 1 : -1));
      }
      b.rotateY((k * Math.PI) / 3);
      parts.push(b);
    }
    tuftGeo = mergeGeometries(parts);
  } else {
    const blade = new THREE.PlaneGeometry(0.35, 1, 1, 3); blade.translate(0, 0.5, 0);
    const bp = blade.attributes.position;
    for (let i = 0; i < bp.count; i++) bp.setX(i, bp.getX(i) * (1 - 0.92 * bp.getY(i)));
    tuftGeo = blade;
  }
  const ownerWorld = place ? 4 : -1;
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE, uGiant: STYLE.uGiant, uTouchAt: STYLE.uTouchAt, uTouchAge: STYLE.uTouchAge, uOwnerWorld: { value: ownerWorld } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime, uTouchAge, uRadius; uniform vec3 uGiant, uTouchAt, uFront; uniform int uLookFrom, uLookTo, uOwnerWorld;
      varying float vH; varying float vDist; varying float vTint; varying vec3 vSfW;
      void main(){
        vec3 baseP = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        float sfEm = 1.0;
        if (uOwnerWorld >= 0) {
          if (uLookFrom != uLookTo) {
            float sfWd = length(baseP.xz - uFront.xz);
            float sfWave = smoothstep(sfWd - 20.0, sfWd + 30.0, uRadius);
            sfEm = uOwnerWorld == uLookTo ? sfWave : (uOwnerWorld == uLookFrom ? (1.0 - sfWave) : 0.0);
          } else if (uOwnerWorld != uLookTo) {
            sfEm = 0.0;
          }
        }
        vec3 pLocal = position;
        pLocal.y *= sfEm * sfEm * (3.0 - 2.0 * sfEm);
        pLocal.xz *= mix(0.25, 1.0, sfEm) * step(0.005, sfEm);
        vec4 w = modelMatrix * instanceMatrix * vec4(pLocal, 1.0);
        float h = clamp(position.y, 0.0, 1.2); vH = h;
        // Continuous travelling wind waves across the meadow (clearly visible sway & ripple).
        float gust = sin(uTime * 1.65 + w.x * 0.065 + w.z * 0.045) * 0.85
                   + sin(uTime * 3.10 + w.x * 0.22 - w.z * 0.18) * 0.38;
        w.x += gust * h * h * 1.45;
        w.z += gust * h * h * 0.65;
        vec2 dG = (modelMatrix * instanceMatrix[3]).xz - uGiant.xz;
        float distG = length(dG);
        if (distG < 26.0) {
          float push = 1.0 - distG / 26.0;
          push *= push;
          w.xz += (dG / max(distG, 1e-4)) * (push * h * 2.6);
          w.y *= 1.0 - 0.65 * max(0.0, 1.0 - distG / 15.0);
        }
        if (uTouchAge < 1.5) {
          float tFall = max(0.0, 1.0 - length(w.xyz - uTouchAt) / 22.0);
          float tRip = sin(uTime * 34.0 + w.x * 2.3 + w.z * 2.1) * exp(-uTouchAge * 2.6) * (1.0 - smoothstep(1.2, 1.5, uTouchAge));
          float amp = tFall * tRip * h * 0.55;
          w.x += amp;
          w.z += amp * 0.7;
        }
        vTint = fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5); vSfW = w.xyz;
        vec4 mv = viewMatrix * w; vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL} varying float vH; varying float vDist; varying float vTint; varying vec3 vSfW;
      void main(){
        sfWorld = vSfW; float rim; float m = styleMask(rim);
        // Deep botanical emerald-teal roots -> vibrant sunlit jade & chartreuse tips
        vec3 rootCol = mix(vec3(0.06, 0.22, 0.16), vec3(0.11, 0.30, 0.18), vTint);
        vec3 tipCol  = mix(vec3(0.24, 0.62, 0.30), vec3(0.54, 0.78, 0.32), vTint);
        vec3 c = mix(rootCol, tipCol, smoothstep(0.05, 0.95, vH));
        c += vec3(0.08, 0.48, 0.38) * vH * vH * (0.35 + 0.65 * mix(emissiveGain(uFrom), emissiveGain(uTo), m));
        gl_FragColor = vec4(toLin(styled(c, vDist, m, rim)), 1.0);
      }`,
  });
  const mesh = new THREE.InstancedMesh(tuftGeo, mat, count);
  const o = new THREE.Object3D();
  let n = 0;
  while (n < count) {
    if (place) { // a custom field (the lush world's meadow): place() returns [x, z, height]
      const [x, z, hgt] = place(rand);
      const wScale = Math.max(1.35, hgt * 0.42);
      o.position.set(x, -0.15, z);
      o.rotation.set((rand() - 0.5) * 0.32, rand() * Math.PI, (rand() - 0.5) * 0.32);
      o.scale.set(wScale, hgt, wScale);
      o.updateMatrix();
      mesh.setMatrixAt(n++, o.matrix);
      continue;
    }
    const z = -260 + rand() * 520, inland = Math.pow(rand(), 0.7) * 34;
    const x = shoreX(z) + 1 - inland, k = inland < 4 ? 1.0 : 1.2; // a band along the coastline
    if (Math.sin(x * 0.11) * Math.cos(z * 0.13) + rand() * 0.9 < 0.1) continue; // clumps, not a lawn
    const reed = k < 1.03;
    o.position.set(x, 0, z); o.rotation.set((rand() - 0.5) * 0.3, rand() * Math.PI, (rand() - 0.5) * 0.3);
    o.scale.set(reed ? 0.6 : 1, (reed ? 3.5 : 1.4) * (0.6 + rand() * 0.8), 1); o.updateMatrix();
    mesh.setMatrixAt(n++, o.matrix);
  }
  return mesh;
}

// Lush valley meadow with 2-tier distance LOD (near 3-blade curved tufts <=135u, far 2-card crossed impostors 135..330u),
// sharing 2 geometries and 2 ShaderMaterials across all chunks with wind capped to the near field.
export function buildLushMeadow(totalCount, [xa, xb], place, chunkWidth = 90) {
  const nearParts = [];
  for (let k = 0; k < 3; k++) {
    const b = new THREE.PlaneGeometry(0.98, 1, 1, 2);
    b.translate(0, 0.5, 0);
    const bp = b.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const y = bp.getY(i);
      bp.setX(i, bp.getX(i) * (1 - 0.68 * y));
      bp.setZ(i, bp.getZ(i) + y * y * 0.18 * (k % 2 === 0 ? 1 : -1));
    }
    b.rotateY((k * Math.PI) / 3);
    nearParts.push(b);
  }
  const nearGeo = mergeGeometries(nearParts);

  const farParts = [];
  for (let k = 0; k < 2; k++) {
    const b = new THREE.PlaneGeometry(1.15, 1, 1, 1);
    b.translate(0, 0.5, 0);
    const bp = b.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const y = bp.getY(i);
      bp.setX(i, bp.getX(i) * (1 - 0.55 * y));
    }
    b.rotateY((k * Math.PI) / 2);
    farParts.push(b);
  }
  const farGeo = mergeGeometries(farParts);

  const fragShader = /* glsl */ `
    ${STYLE_GLSL} varying float vH; varying float vDist; varying float vTint; varying vec3 vSfW;
    void main(){
      sfWorld = vSfW; float rim; float m = styleMask(rim);
      vec3 rootCol = mix(vec3(0.06, 0.22, 0.16), vec3(0.11, 0.30, 0.18), vTint);
      vec3 tipCol  = mix(vec3(0.24, 0.62, 0.30), vec3(0.54, 0.78, 0.32), vTint);
      vec3 c = mix(rootCol, tipCol, smoothstep(0.05, 0.95, vH));
      c += vec3(0.08, 0.48, 0.38) * vH * vH * (0.35 + 0.65 * mix(emissiveGain(uFrom), emissiveGain(uTo), m));
      gl_FragColor = vec4(toLin(styled(c, vDist, m, rim)), 1.0);
    }`;

  const nearMat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE, uGiant: STYLE.uGiant, uTouchAt: STYLE.uTouchAt, uTouchAge: STYLE.uTouchAge, uOwnerWorld: { value: 4 } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime, uTouchAge, uRadius; uniform vec3 uGiant, uTouchAt, uFront; uniform int uLookFrom, uLookTo, uOwnerWorld;
      varying float vH; varying float vDist; varying float vTint; varying vec3 vSfW;
      void main(){
        vec3 baseP = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        float sfEm = 1.0;
        if (uLookFrom != uLookTo) {
          float sfWd = length(baseP.xz - uFront.xz);
          float sfWave = smoothstep(sfWd - 20.0, sfWd + 30.0, uRadius);
          sfEm = uOwnerWorld == uLookTo ? sfWave : (uOwnerWorld == uLookFrom ? (1.0 - sfWave) : 0.0);
        } else if (uOwnerWorld != uLookTo) {
          sfEm = 0.0;
        }
        vec3 pLocal = position;
        pLocal.y *= sfEm * sfEm * (3.0 - 2.0 * sfEm);
        pLocal.xz *= mix(0.25, 1.0, sfEm) * step(0.005, sfEm);
        vec4 w = modelMatrix * instanceMatrix * vec4(pLocal, 1.0);
        float h = clamp(position.y, 0.0, 1.2); vH = h;
        float windFade = 1.0 - smoothstep(105.0, 155.0, length(baseP - cameraPosition));
        if (windFade > 0.001) {
          float gust = sin(uTime * 1.65 + w.x * 0.065 + w.z * 0.045) * 0.85
                     + sin(uTime * 3.10 + w.x * 0.22 - w.z * 0.18) * 0.38;
          w.x += gust * h * h * 1.45 * windFade;
          w.z += gust * h * h * 0.65 * windFade;
        }
        vec2 dG = baseP.xz - uGiant.xz;
        float distG = length(dG);
        if (distG < 26.0) {
          float push = 1.0 - distG / 26.0;
          push *= push;
          w.xz += (dG / max(distG, 1e-4)) * (push * h * 2.6);
          w.y *= 1.0 - 0.65 * max(0.0, 1.0 - distG / 15.0);
        }
        if (uTouchAge < 1.5) {
          float tFall = max(0.0, 1.0 - length(w.xyz - uTouchAt) / 22.0);
          float tRip = sin(uTime * 34.0 + w.x * 2.3 + w.z * 2.1) * exp(-uTouchAge * 2.6) * (1.0 - smoothstep(1.2, 1.5, uTouchAge));
          float amp = tFall * tRip * h * 0.55;
          w.x += amp;
          w.z += amp * 0.7;
        }
        vTint = fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5); vSfW = w.xyz;
        vec4 mv = viewMatrix * w; vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: fragShader,
  });

  // Far impostor shader: zero wind trig, zero giant-push, zero touch ripple.
  const farMat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE, uOwnerWorld: { value: 4 } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uRadius; uniform vec3 uFront; uniform int uLookFrom, uLookTo, uOwnerWorld;
      varying float vH; varying float vDist; varying float vTint; varying vec3 vSfW;
      void main(){
        vec3 baseP = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        float sfEm = 1.0;
        if (uLookFrom != uLookTo) {
          float sfWd = length(baseP.xz - uFront.xz);
          float sfWave = smoothstep(sfWd - 20.0, sfWd + 30.0, uRadius);
          sfEm = uOwnerWorld == uLookTo ? sfWave : (uOwnerWorld == uLookFrom ? (1.0 - sfWave) : 0.0);
        } else if (uOwnerWorld != uLookTo) {
          sfEm = 0.0;
        }
        vec3 pLocal = position;
        pLocal.y *= sfEm * sfEm * (3.0 - 2.0 * sfEm);
        pLocal.xz *= mix(0.25, 1.0, sfEm) * step(0.005, sfEm);
        vec4 w = modelMatrix * instanceMatrix * vec4(pLocal, 1.0);
        vH = clamp(position.y, 0.0, 1.2);
        vTint = fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5); vSfW = w.xyz;
        vec4 mv = viewMatrix * w; vDist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: fragShader,
  });

  const nChunks = Math.max(1, Math.ceil((xb - xa) / chunkWidth));
  const step = (xb - xa) / nChunks;
  const perChunk = Math.max(240, Math.round(totalCount / nChunks));
  const group = new THREE.Group();
  const lodChunks = [];
  const o = new THREE.Object3D();

  for (let c = 0; c < nChunks; c++) {
    const cxa = xa + c * step, cxb = cxa + step;
    const nearMesh = new THREE.InstancedMesh(nearGeo, nearMat, perChunk);
    const farMesh = new THREE.InstancedMesh(farGeo, farMat, perChunk);
    for (let i = 0; i < perChunk; i++) {
      const [x, z, hgt] = place(rand, cxa, cxb);
      const wScale = Math.max(1.35, hgt * 0.42);
      o.position.set(x, -0.15, z);
      o.rotation.set((rand() - 0.5) * 0.32, rand() * Math.PI, (rand() - 0.5) * 0.32);
      o.scale.set(wScale, hgt, wScale);
      o.updateMatrix();
      nearMesh.setMatrixAt(i, o.matrix);
      farMesh.setMatrixAt(i, o.matrix);
    }
    nearMesh.userData.isFoliage = true;
    nearMesh.userData.noTouch = true;
    nearMesh.raycast = () => {};
    farMesh.userData.isFoliage = true;
    farMesh.userData.noTouch = true;
    farMesh.raycast = () => {};
    farMesh.visible = false;
    group.add(nearMesh, farMesh);
    lodChunks.push({ near: nearMesh, far: farMesh, cx: (cxa + cxb) * 0.5 });
  }
  return { group, lodChunks };
}

// Living world "air": single D3D-safe GPU Points draw call following uGiant with per-world particle motion & palette.
// Pencil: graphite dust | Lush: rising bioluminescent spores | Storm: driving icy sleet |
// Looney: warm desert dust | Night: swirling golden star-embers | Dawn: warm rising sea-mist sparks.
export function buildWorldAir(count = 260) {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    seed[i * 4] = (rand() - 0.5) * 220;      // local X around giant
    seed[i * 4 + 1] = 4 + rand() * 78;       // height above ground
    seed[i * 4 + 2] = -140 + rand() * 190;   // Z span covering balcony & vista
    seed[i * 4 + 3] = rand();                // phase
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE, uAirRes: { value: 720 }, uAirFade: { value: 1 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime, uAmbient, uAirRes, uAirFade, uStorm;
      uniform vec3 uGiant;
      attribute vec4 aSeed;
      varying float vAlpha;
      varying float vPhase;
      varying vec3 vSfW;
      void main() {
        float tA = uTime * uAmbient;
        float ph = aSeed.w * 6.28318;
        // Wrap around giant X so pollen, fireflies, and storm rain continuously stream past the balcony
        float lx = mod(aSeed.x - tA * (4.0 + uStorm * 42.0) + 110.0, 220.0) - 110.0;
        float rise = mod(aSeed.y + tA * (1.8 - uStorm * 28.0) + 84.0, 84.0) + 2.0;
        float sway = sin(tA * 0.7 + ph) * 3.5;
        vec3 wp = vec3(uGiant.x + lx, rise + sin(tA * 0.9 + ph) * 1.4, aSeed.z + sway);
        vSfW = wp;
        vec4 mv = modelViewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;
        float distFade = 1.0 - smoothstep(120.0, 220.0, length(mv.xyz));
        float tw = 0.55 + 0.45 * sin(tA * 2.6 + ph * 3.0);
        float sz = mix(0.65, 1.35, aSeed.w) * (1.0 + uStorm * 0.65);
        gl_PointSize = clamp((sz * projectionMatrix[1][1] * uAirRes) / max(8.0, -mv.z), 1.5, 14.0) * uAirFade;
        vAlpha = distFade * tw * uAirFade;
        vPhase = aSeed.w;
      }
    `,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      uniform float uStorm;
      varying float vAlpha;
      varying float vPhase;
      varying vec3 vSfW;
      vec3 airColor(int id, float ph) {
        if (id == 4) return mix(vec3(0.32, 0.96, 0.78), vec3(1.0, 0.78, 0.36), step(0.74, ph)); // Lush spores
        if (id == 2) return vec3(0.66, 0.84, 1.0);                                             // Storm sleet
        if (id == 6) return vec3(0.98, 0.76, 0.42);                                            // Looney dust
        if (id == 1) return mix(vec3(1.0, 0.84, 0.34), vec3(0.45, 0.72, 1.0), step(0.65, ph)); // Night embers
        if (id == 3) return vec3(1.0, 0.88, 0.64);                                             // Dawn sparks
        return vec3(0.72, 0.68, 0.62);                                                         // Pencil motes
      }
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float mote = smoothstep(0.5, 0.08, length(q));
        // Slanted wind-driven rain streaks in Storm (0 extra draws)
        float rainStreak = smoothstep(0.11, 0.02, abs(q.x + q.y * 0.34)) * smoothstep(0.5, 0.08, abs(q.y));
        float mask = mix(mote, rainStreak, smoothstep(0.25, 0.75, uStorm));
        sfWorld = vSfW;
        float rim;
        float m = styleMask(rim);
        vec3 col = mix(airColor(uFrom, vPhase), airColor(uTo, vPhase), m);
        float gain = mix(0.38, 0.82, max(uStorm, mix(emissiveGain(uFrom), emissiveGain(uTo), m)));
        gl_FragColor = vec4(toLin(col) * mask * gain, vAlpha * mask * 0.78);
      }
    `,
  });

  const pts = new THREE.Points(geo, mat);
  pts.name = 'world-air';
  pts.frustumCulled = false;
  pts.raycast = () => {};
  return {
    object: pts,
    setVisible: (vis, resY = 720) => {
      pts.visible = Boolean(vis);
      mat.uniforms.uAirFade.value = vis ? 1 : 0;
      mat.uniforms.uAirRes.value = resY;
    },
    dispose: () => { geo.dispose(); mat.dispose(); },
  };
}

// Option 1 Finale — Cathedral Awakening (replaces scrapped candles):
//   - Shipped issues lift off the tortoise's town as ascending luminous gold/teal light streams
//     spiraling upward around the drowned cathedral spire into the dawn sky.
//   - Open / left-behind issues linger softly as pale silver-blue mist wisps along the waterline.
//   - When the streams crown the spire (uAwaken >= 0.42, synced with cathedral bell), a golden
//     concentric halo shockwave ripples outward across the dawn sea.
export function buildCathedralAwakening(doneCount = 6, openCount = 2) {
  const root = new THREE.Group();
  root.name = 'cathedral-awakening';

  const shippedWisps = Math.min(200, Math.max(doneCount > 0 ? 36 : 0, doneCount * 16));
  const openWisps = Math.min(60, Math.max(openCount > 0 ? 14 : 0, openCount * 8));
  const total = Math.max(1, shippedWisps + openWisps);

  const pos = new Float32Array(total * 3);
  const seed = new Float32Array(total * 4); // [delay, angle, radius/kind, colorPick]
  for (let i = 0; i < total; i++) {
    const isShipped = i < shippedWisps;
    seed[i * 4] = isShipped ? (i / Math.max(1, shippedWisps)) * 0.44 : rand();
    seed[i * 4 + 1] = rand() * Math.PI * 2;
    seed[i * 4 + 2] = isShipped ? (12 + rand() * 44) : -(10 + rand() * 42); // positive = shipped stream, negative = waterline mist
    seed[i * 4 + 3] = rand();
  }

  const wGeo = new THREE.BufferGeometry();
  wGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  wGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));

  const wMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAmbient: STYLE.uAmbient,
      uAwaken: { value: 0 },
      uRes: { value: 720 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime, uAmbient, uAwaken, uRes;
      attribute vec4 aSeed;
      varying float vAlpha;
      varying float vKind;
      varying float vPick;
      void main() {
        float tA = uTime * uAmbient;
        float isShipped = step(0.0, aSeed.z);
        float rad = abs(aSeed.z);
        // Shipped stream: lifts from tortoise town (44, 48, 0) -> arcs across bay -> spirals up cathedral spire (310, 185, -12)
        float age = clamp((uAwaken - aSeed.x) / 0.56, 0.0, 1.0);
        float easeAge = age * age * (3.0 - 2.0 * age);
        float spiralAng = aSeed.y + easeAge * 7.2 + tA * 0.55;
        float spireR = rad * (1.0 - easeAge * 0.62) * smoothstep(0.0, 0.25, easeAge);
        vec3 townStart = vec3(44.0 + cos(aSeed.y) * 18.0, 44.0 + aSeed.w * 14.0, sin(aSeed.y) * 16.0);
        vec3 bayMid = vec3(195.0, 34.0 + rad * 0.8, -10.0 + sin(aSeed.y) * 32.0);
        vec3 spireTop = vec3(310.0 + cos(spiralAng) * spireR, 28.0 + easeAge * 172.0, -12.0 + sin(spiralAng) * spireR);
        vec3 pA = mix(townStart, bayMid, smoothstep(0.0, 0.45, easeAge));
        vec3 shipPos = mix(pA, spireTop, smoothstep(0.28, 1.0, easeAge));

        // Left-behind mist: lingers quietly over the shoreline water
        float mistAng = aSeed.y + tA * 0.14;
        vec3 mistPos = vec3(
          152.0 + cos(mistAng) * (rad * 1.15),
          2.5 + aSeed.w * 7.0 + sin(tA * 0.9 + aSeed.y) * 1.2,
          -10.0 + sin(mistAng) * (rad * 0.95)
        );

        vec3 wp = mix(mistPos, shipPos, isShipped);
        vec4 mv = modelViewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;

        float tw = 0.62 + 0.38 * sin(tA * 4.2 + aSeed.w * 19.0);
        float shipAlpha = smoothstep(0.0, 0.10, age) * (1.0 - smoothstep(0.88, 1.0, age)) * smoothstep(0.0, 0.06, uAwaken);
        float mistAlpha = smoothstep(0.05, 0.25, uAwaken) * 0.52;
        vAlpha = mix(mistAlpha, shipAlpha, isShipped) * tw;
        vKind = isShipped;
        vPick = aSeed.w;
        float sz = mix(1.4, 2.4, isShipped);
        gl_PointSize = clamp((sz * projectionMatrix[1][1] * uRes) / max(14.0, -mv.z), 1.5, 15.0) * step(0.005, vAlpha);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      varying float vKind;
      varying float vPick;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float core = pow(smoothstep(0.5, 0.02, d), 1.65);
        vec3 shipCol = mix(vec3(1.0, 0.86, 0.48), vec3(0.42, 0.96, 0.84), smoothstep(0.58, 0.95, vPick));
        vec3 mistCol = vec3(0.62, 0.78, 0.94);
        vec3 col = mix(mistCol, shipCol, vKind);
        gl_FragColor = vec4(col * core, vAlpha * core * 0.88);
      }
    `,
  });

  const wisps = new THREE.Points(wGeo, wMat);
  wisps.name = 'awakening-wisps';
  wisps.frustumCulled = false;
  wisps.raycast = () => {};
  root.add(wisps);

  // Expanding golden concentric sea halo centered on the drowned cathedral (triggered at bell toll uAwaken >= 0.42).
  const hGeo = new THREE.PlaneGeometry(760, 760);
  hGeo.rotateX(-Math.PI / 2);
  const hMat = new THREE.ShaderMaterial({
    uniforms: {
      uRipple: { value: 0 },
      uTime: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uRipple, uTime;
      varying vec2 vUv;
      void main() {
        float r = length(vUv);
        float front = uRipple * 0.96;
        float ring1 = exp(-pow((r - front) * 26.0, 2.0));
        float ring2 = exp(-pow((r - max(0.0, front - 0.14)) * 20.0, 2.0)) * 0.55;
        float glow = exp(-r * 4.2) * smoothstep(0.0, 0.15, uRipple) * (1.0 - smoothstep(0.65, 1.0, uRipple)) * 0.45;
        float fade = smoothstep(0.0, 0.08, uRipple) * (1.0 - smoothstep(0.75, 1.0, uRipple));
        float amt = (ring1 + ring2 + glow) * fade;
        vec3 col = mix(vec3(1.0, 0.80, 0.36), vec3(0.42, 0.94, 0.80), clamp(ring2, 0.0, 1.0));
        gl_FragColor = vec4(col * amt * 0.85, amt * 0.85);
      }
    `,
  });
  const halo = new THREE.Mesh(hGeo, hMat);
  halo.name = 'cathedral-halo';
  halo.position.set(CATHEDRAL.x, 1.8, CATHEDRAL.z);
  halo.frustumCulled = false;
  halo.raycast = () => {};
  root.add(halo);

  root.visible = false;

  const update = (t, arrive, duration, elapsed, resY = 720, hidden = false) => {
    const span = Math.max(1, duration - arrive);
    const u = Math.min(1, Math.max(0, (t - (arrive + 1.0)) / Math.max(1, span - 1.0)));
    const active = !hidden && t >= arrive - 1 && u > 0.001;
    root.visible = active;
    if (!active) return { awaken: 0, bellDue: false, paintPull: 0 };
    wMat.uniforms.uTime.value = elapsed;
    wMat.uniforms.uAwaken.value = u;
    wMat.uniforms.uRes.value = resY;
    const ripple = Math.min(1, Math.max(0, (u - 0.40) / 0.56));
    hMat.uniforms.uRipple.value = ripple;
    hMat.uniforms.uTime.value = elapsed;
    const paintPull = Math.min(1, Math.max(0, (t - (duration - 1.25)) / 1.25));
    return { awaken: u, bellDue: u >= 0.41, paintPull };
  };

  return {
    object: root,
    update,
    dispose: () => { wGeo.dispose(); wMat.dispose(); hGeo.dispose(); hMat.dispose(); },
  };
}
