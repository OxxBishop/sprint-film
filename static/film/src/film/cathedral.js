import * as THREE from 'three';
import { makeGLTFLoader } from './gltf';
import { stylize } from './style';
import { glowPoints } from './glow';
import LIGHTS from './lights.json';

// The drowned cathedral (Tripo model from concept/cathedral-34.jpg). Its twin-tower facade is at the
// model's +X end (measured with tools/glb-orient.mjs), so it is turned to face the giant's approach (-X).
// It is sunk so the lake reaches the tops of the tall window arches.
export const CATHEDRAL = {
  url: 'models/cathedral.glb',
  length: 260, // monumental scale matching the 105-unit behemoth (about 100 stands above water)
  center: new THREE.Vector3(310, 0, -12), // facade at x ~ 180, out at sea beyond giant nose (~102)
  sink: 0.4, // fraction of its height below the waterline
};

export function loadCathedral(url = CATHEDRAL.url) {
  return new Promise((resolve, reject) => {
    makeGLTFLoader().load(url, (gltf) => {
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const scale = CATHEDRAL.length / Math.max(size.x, size.z);
      model.scale.setScalar(scale);
      let tris = 0;
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.userData.isJiraLandmark = true;
        tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
        o.material = stylize(o.material.clone());
      });
      // Candlelight in the arches (positions are in the loaded scene's space, node scale included).
      model.add(glowPoints(LIGHTS.cathedral, { color: [3.4, 1.9, 0.7], size: 8.5, gain: 1.2, base: 0.25, pulse: 0.3 }));
      const root = new THREE.Group();
      const turn = new THREE.Group(); turn.rotation.y = Math.PI; turn.add(model);
      root.add(turn);
      const h = size.y * scale;
      root.position.set(CATHEDRAL.center.x, -box.min.y * scale - h * CATHEDRAL.sink, CATHEDRAL.center.z);
      resolve({ object: root, info: { tris: Math.round(tris), height: +h.toFixed(1) } });
    }, undefined, reject);
  });
}
