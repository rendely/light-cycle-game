import * as THREE from 'three';
import { getProceduralTextures } from '../Textures.ts';
import type { ArenaCycleRenderData } from './types.ts';

export const COMMON_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vNormalWorld;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vNormalWorld = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

export const GLSL_COMMON_HELPERS = /* glsl */ `
  const float PI = 3.14159265359;

  float gridLine(float coord, float widthScale) {
    float fw = max(fwidth(coord), 0.0004);
    float d = abs(fract(coord - 0.5) - 0.5) / (fw * widthScale);
    return 1.0 - smoothstep(0.0, 1.25, d);
  }

  float tileEdgeHighlight(float coord) {
    float f = fract(coord - 0.5);
    return smoothstep(0.45, 0.49, abs(f - 0.5));
  }

  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }

  vec3 bikeReflections(vec3 worldPos, float fresnel) {
    vec3 reflectionContrib = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      if (uBikeAlive[i] > 0.5) {
        vec3 toBike = worldPos - uBikePos[i];
        float along = dot(toBike, uBikeFwd[i]);
        vec3 perpVec = toBike - uBikeFwd[i] * along;
        float streakD2 = dot(perpVec, perpVec) * 1.65 + along * along * 0.38;
        float pool = exp(-streakD2 * 0.095) * 0.24 + exp(-dot(toBike, toBike) * 0.014) * 0.04;
        float glossBoost = 0.48 + 0.82 * fresnel;
        reflectionContrib += uBikeColor[i] * pool * glossBoost;
      }
    }
    return reflectionContrib;
  }
`;

export function createArenaUniforms(
  extra: Record<string, THREE.IUniform> = {}
): Record<string, THREE.IUniform> {
  return {
    uTime: { value: 0 },
    uBeatPulse: { value: 0 },
    uBikePos: {
      value: [
        new THREE.Vector3(),
        new THREE.Vector3(),
        new THREE.Vector3(),
        new THREE.Vector3(),
      ],
    },
    uBikeFwd: {
      value: [
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(0, 0, -1),
      ],
    },
    uBikeColor: {
      value: [
        new THREE.Color(0x00f0ff),
        new THREE.Color(0xff7b00),
        new THREE.Color(0xff00cc),
        new THREE.Color(0xffe600),
      ],
    },
    uBikeAlive: { value: [0, 0, 0, 0] },
    ...extra,
  };
}

export function updateArenaUniforms(
  uniforms: Record<string, THREE.IUniform>,
  time: number,
  beatPulse: number,
  cycles: ReadonlyArray<ArenaCycleRenderData>
): void {
  uniforms.uTime.value = time;
  uniforms.uBeatPulse.value = beatPulse;

  const posArr = uniforms.uBikePos.value as THREE.Vector3[];
  const fwdArr = uniforms.uBikeFwd.value as THREE.Vector3[];
  const colArr = uniforms.uBikeColor.value as THREE.Color[];
  const aliveArr = uniforms.uBikeAlive.value as number[];

  let slot = 0;
  for (let i = 0; i < cycles.length && slot < 4; i++) {
    const c = cycles[i];
    if (c && c.alive) {
      posArr[slot].copy(c.pos);
      fwdArr[slot].copy(c.fwd);
      colArr[slot].setHex(c.colorHex);
      aliveArr[slot] = 1;
      slot += 1;
    }
  }
  for (let i = slot; i < 4; i++) {
    aliveArr[i] = 0;
  }
}

export function createDustPoints(
  positions: Float32Array,
  colorHex: number,
  size = 0.38,
  opacity = 0.44
): { points: THREE.Points; material: THREE.PointsMaterial } {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const material = new THREE.PointsMaterial({
    color: colorHex,
    map: getProceduralTextures().particleGlowMap,
    size,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const points = new THREE.Points(geo, material);
  return { points, material };
}
