import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// GLTFLoader decodes embedded textures through blob: URLs. In Chrome it fetches them with
// ImageBitmapLoader (fetch), which Forge's CSP blocks (connect-src), so models load untextured.
// Firefox uses an <img> element, which Forge allows. Force the <img> path everywhere.
// Walk-in start: parsing GLBs while walkin.mp4 starts dropped its first ~1.2 s of frames on the HD 520 (atelier
// #7775556698). The walk holds parsing (downloads continue) until it is 1.5 s in; the hold always times out.
let parseGate = null, releaseGate = null;
export function holdGltfParse(maxMs = 4000) {
  if (parseGate) return;
  parseGate = new Promise((r) => { releaseGate = r; });
  setTimeout(releaseGltfParse, maxMs);
}
export function releaseGltfParse() {
  const r = releaseGate;
  parseGate = null;
  releaseGate = null;
  r?.();
}

export function makeGLTFLoader() {
  const loader = new GLTFLoader();
  const parse = loader.parse.bind(loader);
  loader.parse = (...args) => (parseGate ? parseGate.then(() => parse(...args)) : parse(...args));
  loader.register((parser) => {
    parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
    parser.textureLoader.setCrossOrigin(parser.options.crossOrigin || 'anonymous');
    return { name: 'sf_img_textures' };
  });
  return loader;
}

// Sharp textures at grazing angles (walls, roofs, the salt): anisotropic filtering, nearly free.
export function sharpenTextures(root, gl) {
  const max = Math.min(8, gl.capabilities.getMaxAnisotropy());
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
      const t = o.material?.[k];
      if (t && t.anisotropy !== max) { t.anisotropy = max; if (t.image) t.needsUpdate = true; }
    }
  });
}
