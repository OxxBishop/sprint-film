import * as THREE from 'three';
import { STYLE, STYLE_GLSL } from './style';

// Water running off the giant's shell. Applied to the rigger's `waterfall` object, so the
// water sits exactly where the sheet was modelled and rides the shell bone.
// Flow is computed in the model's own space (down = -Y), not from UVs: Tripo's atlas UVs
// aren't flow-aligned. Works on skinned and static meshes alike.
export function waterfallMaterial({ unit = 1, yMin = -1, yMax = 1 } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...STYLE,
      uScale: { value: 1 / unit }, // noise frequencies are authored per model unit
      uY: { value: new THREE.Vector2(yMin, yMax) }, // the sheet's own height range, for edge fades
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      varying vec3 vObj; varying vec3 vN; varying vec3 vView; varying float vDist; varying vec3 vSfW;
      void main(){
        #include <skinbase_vertex>
        #include <begin_vertex>
        #include <beginnormal_vertex>
        #include <skinnormal_vertex>
        #include <skinning_vertex>
        vObj = position; vSfW = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
        vView = -mv.xyz; vDist = length(mv.xyz);
        vN = normalize(normalMatrix * objectNormal);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${STYLE_GLSL}
      uniform float uScale; uniform vec2 uY;
      varying vec3 vObj; varying vec3 vN; varying vec3 vView; varying float vDist; varying vec3 vSfW;
      void main(){
        sfWorld = vSfW; float rim; float m = styleMask(rim);
        vec3 p = vObj * uScale;
        float across = (p.x + p.z) * 140.0;
        float down = p.y * 38.0;
        // Fast thin streaks over a slower, wider body of water.
        float streak = sfNoise(vec2(across, down + uTime * 3.2));
        float body = sfFbm(vec2(across * 0.25, down * 0.4 + uTime * 1.4));
        float foam = smoothstep(0.55, 0.85, streak) + smoothstep(0.5, 0.8, body) * 0.6;
        float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vView))), 2.0);
        vec3 deep = vec3(0.36, 0.50, 0.56), lit = vec3(0.92, 0.97, 1.0);
        vec3 col = mix(deep, lit, clamp(foam + fres * 0.4, 0.0, 1.0));
        // Night looks: the water carries the bioluminescence of the trail.
        float glow = mix(emissiveGain(uFrom), emissiveGain(uTo), m);
        col += vec3(0.05, 0.55, 0.48) * glow * (0.4 + foam);
        // Emerges at the lip, thins and breaks into spray near the bottom.
        float h = clamp((vObj.y - uY.x) / max(1e-5, uY.y - uY.x), 0.0, 1.0);
        float lip = smoothstep(1.0, 0.9, h);
        float spray = smoothstep(0.0, 0.3, h) + (1.0 - smoothstep(0.0, 0.3, h)) * step(0.55, sfNoise(vec2(across * 2.0, down * 3.0 + uTime * 6.0)));
        col = mix(col, lit, (1.0 - smoothstep(0.0, 0.3, h)) * 0.6);
        float alpha = clamp(0.35 + foam * 0.6 + fres * 0.2, 0.0, 0.95) * lip * clamp(spray, 0.0, 1.0);
        if (alpha < 0.02) discard;
        gl_FragColor = vec4(toLin(graded(col, vDist, m, rim)), alpha);
      }`,
  });
}
