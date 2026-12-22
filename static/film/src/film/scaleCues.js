import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { STYLE, STYLE_GLSL, stylize } from './style';
import { PLATE_MODE } from './flags';
import { X0, X1 } from './timeline';
import { createCreatureSystem } from './creatureBehaviours';
import { DEFAULT_CREATURE_SPECIES } from './creatures.config.js';

// Colossal 6b (#7130803703) + Item 13.5 (#7135949863): Lightweight, HD-520-safe scale cues:
// 1. Generic model-agnostic creature system (replaces the old 4-tri chevron birds; includes
//    the below-balcony flock at y = 10..24 u, shell perch-flush flock, orbiters, grazers, skimmers).
// 2. Drifting cloud/mist banks under shell height (y = 14..30 u) in the open worlds.
// 3. Human-scale roadside props (huts ~4.2 u, carts ~2.2 u, tiny figures ~1.8 u) near the tortoise's feet.

function buildLowCloudBanks(count = 18) {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);

  const seeds = new Float32Array(count * 4); // [xNorm, yHeight, zOffset, scale]
  for (let i = 0; i < count; i++) {
    const y = 14 + (i % 4) * 4.2; // 14..27 u — under shell height (~52-73 u)!
    const z = (i % 2 === 0 ? -1 : 1) * (58 + ((i * 29.3) % 150));
    const sc = 48 + (i % 5) * 16;
    seeds.set([(i / count), y, z, sc], i * 4);
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...STYLE },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime, uAmbient;
      uniform vec3 uGiant;
      attribute vec4 aSeed;
      varying vec2 vUv;
      varying vec3 vSfW;
      void main() {
        vUv = uv;
        float span = 520.0;
        float relX = mod(aSeed.x * span - uTime * uAmbient * 3.2, span) - 180.0;
        vec3 wp = vec3(uGiant.x + relX + position.x * aSeed.w * 1.4, aSeed.y, aSeed.z + position.z * aSeed.w);
        vSfW = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      varying vec2 vUv;
      varying vec3 vSfW;
      void main() {
        sfWorld = vSfW;
        float rim;
        float m = styleMask(rim);
        // Hide cloud banks inside enclosed Lush tunnel (id == 4)
        float openW = 1.0 - ((uFrom == 4 ? 1.0 - m : 0.0) + (uTo == 4 ? m : 0.0));
        if (openW <= 0.01) discard;
        vec2 q = vUv - 0.5;
        float radial = smoothstep(0.5, 0.08, length(q));
        float n = sfNoise(vUv * 3.5 + vec2(uTime * 0.02, 0.0));
        float a = radial * (0.55 + 0.45 * n) * 0.24 * openW;
        if (a <= 0.005) discard;
        vec3 col = mix(fogCol(uFrom), fogCol(uTo), m);
        gl_FragColor = vec4(toLin(col), a);
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'colossal-low-clouds';
  mesh.frustumCulled = false;
  const idMat = new THREE.Matrix4();
  for (let i = 0; i < count; i++) mesh.setMatrixAt(i, idMat);
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

function buildHumanScaleProps() {
  // 1) Tiny pitched-roof hut (~4.2 u tall)
  const hutBase = new THREE.BoxGeometry(3.2, 2.4, 2.6);
  hutBase.translate(0, 1.2, 0);
  const hutRoof = new THREE.ConeGeometry(2.55, 1.9, 4);
  hutRoof.rotateY(Math.PI / 4);
  hutRoof.translate(0, 3.3, 0);
  const hutGeo = mergeGeometries([hutBase, hutRoof], false);
  hutBase.dispose(); hutRoof.dispose();

  // 2) Wooden roadside cart (~2.1 u tall)
  const cartBed = new THREE.BoxGeometry(2.8, 0.9, 1.5);
  cartBed.translate(0, 1.15, 0);
  const wL = new THREE.CylinderGeometry(0.65, 0.65, 0.18, 8);
  wL.rotateX(Math.PI / 2); wL.translate(0, 0.65, -0.82);
  const wR = new THREE.CylinderGeometry(0.65, 0.65, 0.18, 8);
  wR.rotateX(Math.PI / 2); wR.translate(0, 0.65, 0.82);
  const cartGeo = mergeGeometries([cartBed, wL, wR], false);
  cartBed.dispose(); wL.dispose(); wR.dispose();

  // 3) Tiny human figure (~1.8 u tall)
  const figBody = new THREE.CylinderGeometry(0.18, 0.34, 1.35, 6);
  figBody.translate(0, 0.68, 0);
  const figHead = new THREE.SphereGeometry(0.22, 6, 5);
  figHead.translate(0, 1.58, 0);
  const figGeo = mergeGeometries([figBody, figHead], false);
  figBody.dispose(); figHead.dispose();

  const hutMat = stylize(new THREE.MeshLambertMaterial({ color: '#8a725a' }));
  const cartMat = stylize(new THREE.MeshLambertMaterial({ color: '#6b4d34' }));
  const figMat = stylize(new THREE.MeshLambertMaterial({ color: '#3b4a5e' }));

  // Place small roadside clusters (huts + carts + figures) near the feet (|z| = 48..66, clear of tortoise body)
  const huts = [], carts = [], figs = [];
  let s = 4242;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const startX = Math.max(-880, X0 + 40);
  const endX = X1 - 20;
  for (let cx = startX; cx <= endX; cx += 115) {
    const side = rnd() < 0.62 ? -1 : 1;
    const cz = side * (50 + rnd() * 14);
    huts.push([cx, cz, rnd() * Math.PI * 2, 0.85 + rnd() * 0.35]);
    carts.push([cx + (rnd() - 0.5) * 9, cz + side * (3 + rnd() * 4), rnd() * Math.PI * 2, 0.9 + rnd() * 0.2]);
    for (let f = 0; f < 3; f++) {
      figs.push([cx + (rnd() - 0.5) * 11, cz - side * (2 + rnd() * 4), rnd() * Math.PI * 2, 0.92 + rnd() * 0.16]);
    }
  }

  const makeInst = (geo, mat, items, name) => {
    const m = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
    m.name = name;
    const dummy = new THREE.Object3D();
    items.forEach(([x, z, ry, sc], i) => {
      dummy.position.set(x, 0, z);
      dummy.rotation.set(0, ry, 0);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
    return m;
  };

  const group = new THREE.Group();
  group.name = 'colossal-human-scale-props';
  group.add(
    makeInst(hutGeo, hutMat, huts, 'colossal-huts'),
    makeInst(cartGeo, cartMat, carts, 'colossal-carts'),
    makeInst(figGeo, figMat, figs, 'colossal-figures'),
  );
  return { group, counts: { huts: huts.length, carts: carts.length, figures: figs.length } };
}

export function buildColossalScaleCues({ autoloadModels = !PLATE_MODE } = {}) {
  const root = new THREE.Group();
  root.name = 'colossal-scale-cues';
  const creatures = createCreatureSystem(DEFAULT_CREATURE_SPECIES, { autoloadModels });
  const clouds = buildLowCloudBanks(18);
  const human = buildHumanScaleProps();
  root.add(creatures.object, clouds, human.group);
  const birdEntry = creatures.entries.find((e) => e.species.id === 'colossal-birds-below');
  return {
    object: root,
    creatures,
    counts: { birds: birdEntry?.species.count ?? 0, clouds: 18, ...human.counts },
    update(frameState) {
      creatures.update(frameState);
    },
    dispose() {
      creatures.dispose();
      clouds.geometry.dispose();
      clouds.material.dispose();
      human.group.traverse((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.dispose?.();
        }
      });
    },
  };
}
