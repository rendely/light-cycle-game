import * as THREE from 'three';
import { anyOrthogonalUnit } from '../math.ts';
import {
  COMMON_VERTEX_SHADER,
  createArenaUniforms,
  createDustPoints,
  GLSL_COMMON_HELPERS,
  updateArenaUniforms,
} from './arenaShaders.ts';
import { clampCameraInsideSurface } from './surfaceMath.ts';
import {
  DEFAULT_ZONE_MODIFIER,
  type ArenaLevel,
  type LevelVisuals,
  type SpawnPoint,
} from './types.ts';

export const TREFOIL_SCALE = 15.5;
export const TREFOIL_Y_MULT = 1.45;
export const TREFOIL_TUBE_R = 10;
const CURVE_SAMPLES = 240;
const RADIAL_SEGMENTS = 32;

const TWO_PI = Math.PI * 2;

export function evalTrefoilPoint(t: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(
    TREFOIL_SCALE * (Math.sin(t) + 2 * Math.sin(2 * t)),
    TREFOIL_SCALE * (TREFOIL_Y_MULT * Math.sin(3 * t)),
    TREFOIL_SCALE * (Math.cos(t) - 2 * Math.cos(2 * t))
  );
}

export function evalTrefoilTangentRaw(t: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(
    TREFOIL_SCALE * (Math.cos(t) + 4 * Math.cos(2 * t)),
    TREFOIL_SCALE * (3 * TREFOIL_Y_MULT * Math.cos(3 * t)),
    TREFOIL_SCALE * (-Math.sin(t) + 4 * Math.sin(2 * t))
  );
}

function evalTrefoilSecondDeriv(t: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(
    TREFOIL_SCALE * (-Math.sin(t) - 8 * Math.sin(2 * t)),
    TREFOIL_SCALE * (-9 * TREFOIL_Y_MULT * Math.sin(3 * t)),
    TREFOIL_SCALE * (-Math.cos(t) + 8 * Math.cos(2 * t))
  );
}

interface CurveSample {
  t: number;
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
}

const PRECOMPUTED_SAMPLES: CurveSample[] = (() => {
  const arr: CurveSample[] = [];
  for (let i = 0; i < CURVE_SAMPLES; i++) {
    const t = (i / CURVE_SAMPLES) * TWO_PI;
    arr.push({
      t,
      pos: evalTrefoilPoint(t),
      tangent: evalTrefoilTangentRaw(t).normalize(),
    });
  }
  return arr;
})();

const CUMULATIVE_ARC: Float64Array = (() => {
  const arc = new Float64Array(CURVE_SAMPLES + 1);
  let total = 0;
  for (let i = 1; i <= CURVE_SAMPLES; i++) {
    const prev = PRECOMPUTED_SAMPLES[i - 1].pos;
    const curr = PRECOMPUTED_SAMPLES[i % CURVE_SAMPLES].pos;
    total += prev.distanceTo(curr);
    arc[i] = total;
  }
  return arc;
})();

function paramAtArcFraction(frac: number): number {
  const total = CUMULATIVE_ARC[CURVE_SAMPLES];
  const target = (((frac % 1) + 1) % 1) * total;
  let lo = 0;
  let hi = CURVE_SAMPLES;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (CUMULATIVE_ARC[mid] <= target) lo = mid;
    else hi = mid;
  }
  const segLen = CUMULATIVE_ARC[hi] - CUMULATIVE_ARC[lo];
  const alpha = segLen > 1e-8 ? (target - CUMULATIVE_ARC[lo]) / segLen : 0;
  return ((lo + alpha) / CURVE_SAMPLES) * TWO_PI;
}

const _cPt = new THREE.Vector3();
const _cTan = new THREE.Vector3();
const _cSec = new THREE.Vector3();
const _diff = new THREE.Vector3();

function closestCurveInfo(
  p: THREE.Vector3,
  outCenter: THREE.Vector3,
  outTangent: THREE.Vector3
): number {
  let bestCoarseIdx = 0;
  let bestDistSq = Infinity;

  for (let i = 0; i < CURVE_SAMPLES; i += 6) {
    const dSq = p.distanceToSquared(PRECOMPUTED_SAMPLES[i].pos);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestCoarseIdx = i;
    }
  }

  let bestIdx = bestCoarseIdx;
  for (let offset = -6; offset <= 6; offset++) {
    const idx = (bestCoarseIdx + offset + CURVE_SAMPLES) % CURVE_SAMPLES;
    const dSq = p.distanceToSquared(PRECOMPUTED_SAMPLES[idx].pos);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = idx;
    }
  }

  let t = PRECOMPUTED_SAMPLES[bestIdx].t;
  for (let iter = 0; iter < 4; iter++) {
    evalTrefoilPoint(t, _cPt);
    evalTrefoilTangentRaw(t, _cTan);
    evalTrefoilSecondDeriv(t, _cSec);
    _diff.subVectors(p, _cPt);
    const f = _diff.dot(_cTan);
    const df = _diff.dot(_cSec) - _cTan.lengthSq();
    if (Math.abs(df) < 1e-6) break;
    const step = Math.max(-0.08, Math.min(0.08, f / df));
    t -= step;
  }

  evalTrefoilPoint(t, outCenter);
  evalTrefoilTangentRaw(t, outTangent).normalize();
  return t;
}

const TREFOIL_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uBeatPulse;
  uniform vec3 uBikePos[4];
  uniform vec3 uBikeFwd[4];
  uniform vec3 uBikeColor[4];
  uniform float uBikeAlive[4];

  varying vec3 vWorldPos;
  varying vec3 vNormalWorld;
  varying vec2 vUv;

  ${GLSL_COMMON_HELPERS}

  void main() {
    vec3 inwardN = normalize(vNormalWorld);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    float loopCoord = vUv.x * 56.0;
    float ringCoord = vUv.y * 14.0;

    float gLoop = gridLine(loopCoord, 1.15);
    float gRing = gridLine(ringCoord, 1.15);
    float subLoop = gridLine(loopCoord * 2.0, 0.8) * 0.16;
    float subRing = gridLine(ringCoord * 2.0, 0.8) * 0.16;
    float baseGrid = clamp(max(gLoop, gRing) + max(subLoop, subRing), 0.0, 1.0);

    float cellId = hash13(vec3(floor(loopCoord), floor(ringCoord), 4.0));
    float bevel = max(tileEdgeHighlight(loopCoord), tileEdgeHighlight(ringCoord));

    // Subtle cool ice-blue directional drift (no bright orange/yellow floor lights)
    float flowWave = smoothstep(0.65, 0.98, sin((loopCoord * 0.45 - uTime * 2.4) * PI)) * 0.06;

    float camDist = length(cameraPosition - vWorldPos);
    float distFade = mix(1.0, 0.42, smoothstep(14.0, 90.0, camDist));

    float elev = clamp((vWorldPos.y / 22.0) * 0.5 + 0.5, 0.0, 1.0);
    vec3 obsidianBase = mix(vec3(0.005, 0.009, 0.020), vec3(0.011, 0.018, 0.036), elev);
    obsidianBase *= (0.85 + 0.3 * cellId);

    float fresnel = pow(1.0 - max(dot(viewDir, inwardN), 0.0), 3.2);
    obsidianBase += vec3(0.015, 0.045, 0.085) * fresnel;
    obsidianBase += vec3(0.01, 0.03, 0.05) * bevel * (0.25 + 0.75 * fresnel);

    vec3 slateBlueGrid = vec3(0.20, 0.50, 0.72);
    vec3 iceFlow = vec3(0.28, 0.62, 0.84);

    vec3 gridContrib = slateBlueGrid * baseGrid * (0.30 * distFade);
    gridContrib += iceFlow * flowWave * distFade;

    vec3 reflectionContrib = bikeReflections(vWorldPos, fresnel);
    vec3 color = obsidianBase + gridContrib + reflectionContrib;

    gl_FragColor = vec4(color, 1.0);
  }
`;

function buildTrefoilTubeGeometry(): THREE.BufferGeometry {
  const ringCount = CURVE_SAMPLES;
  const segs = RADIAL_SEGMENTS;
  const r = TREFOIL_TUBE_R + 0.14;

  const normals: THREE.Vector3[] = [];
  const binormals: THREE.Vector3[] = [];

  const t0 = PRECOMPUTED_SAMPLES[0].tangent;
  const n0 = anyOrthogonalUnit(t0, new THREE.Vector3());
  const b0 = new THREE.Vector3().crossVectors(t0, n0).normalize();
  normals.push(n0.clone());
  binormals.push(b0.clone());

  const q = new THREE.Quaternion();
  for (let i = 1; i <= ringCount; i++) {
    const prevT = PRECOMPUTED_SAMPLES[(i - 1) % ringCount].tangent;
    const currT = PRECOMPUTED_SAMPLES[i % ringCount].tangent;
    q.setFromUnitVectors(prevT, currT);
    const nextN = normals[i - 1].clone().applyQuaternion(q);
    nextN.addScaledVector(currT, -nextN.dot(currT)).normalize();
    const nextB = new THREE.Vector3().crossVectors(currT, nextN).normalize();
    normals.push(nextN);
    binormals.push(nextB);
  }

  const endN = normals[ringCount];
  const twistErr = Math.atan2(endN.dot(b0), endN.dot(n0));

  const cols = segs + 1;
  const rows = ringCount + 1;
  const positions = new Float32Array(rows * cols * 3);
  const vertNormals = new Float32Array(rows * cols * 3);
  const uvs = new Float32Array(rows * cols * 2);

  const posTmp = new THREE.Vector3();
  const radTmp = new THREE.Vector3();

  for (let i = 0; i < rows; i++) {
    const sampleIdx = i % ringCount;
    const sample = PRECOMPUTED_SAMPLES[sampleIdx];
    const baseN = normals[i];
    const baseB = binormals[i];
    const twist = -twistErr * (i / ringCount);
    const cosTw = Math.cos(twist);
    const sinTw = Math.sin(twist);

    const frameN = baseN.clone().multiplyScalar(cosTw).addScaledVector(baseB, sinTw);
    const frameB = new THREE.Vector3().crossVectors(sample.tangent, frameN).normalize();

    for (let j = 0; j < cols; j++) {
      const vFrac = j / segs;
      const theta = vFrac * TWO_PI;
      const cosA = Math.cos(theta);
      const sinA = Math.sin(theta);

      radTmp
        .copy(frameN)
        .multiplyScalar(cosA)
        .addScaledVector(frameB, sinA)
        .normalize();

      posTmp.copy(sample.pos).addScaledVector(radTmp, r);

      const idx = i * cols + j;
      positions[idx * 3] = posTmp.x;
      positions[idx * 3 + 1] = posTmp.y;
      positions[idx * 3 + 2] = posTmp.z;

      vertNormals[idx * 3] = -radTmp.x;
      vertNormals[idx * 3 + 1] = -radTmp.y;
      vertNormals[idx * 3 + 2] = -radTmp.z;

      uvs[idx * 2] = i / ringCount;
      uvs[idx * 2 + 1] = vFrac;
    }
  }

  const indices: number[] = [];
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const triN = new THREE.Vector3();
  const avgIn = new THREE.Vector3();

  const pushOrientedTri = (a: number, b: number, c: number) => {
    p0.set(positions[a * 3], positions[a * 3 + 1], positions[a * 3 + 2]);
    p1.set(positions[b * 3], positions[b * 3 + 1], positions[b * 3 + 2]);
    p2.set(positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]);
    e1.subVectors(p1, p0);
    e2.subVectors(p2, p0);
    triN.crossVectors(e1, e2);
    avgIn.set(
      vertNormals[a * 3] + vertNormals[b * 3] + vertNormals[c * 3],
      vertNormals[a * 3 + 1] + vertNormals[b * 3 + 1] + vertNormals[c * 3 + 1],
      vertNormals[a * 3 + 2] + vertNormals[b * 3 + 2] + vertNormals[c * 3 + 2]
    );
    if (triN.dot(avgIn) >= 0) {
      indices.push(a, b, c);
    } else {
      indices.push(a, c, b);
    }
  };

  for (let i = 0; i < ringCount; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * cols + j;
      const b = (i + 1) * cols + j;
      const c = (i + 1) * cols + (j + 1);
      const d = i * cols + (j + 1);
      pushOrientedTri(a, b, c);
      pushOrientedTri(a, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(vertNormals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

const _center = new THREE.Vector3();
const _tan = new THREE.Vector3();

export const TREFOIL_LEVEL: ArenaLevel = {
  id: 'trefoil',
  index: 4,
  name: 'TREFOIL COIL',
  shortName: 'TREFOIL',
  subtitle: 'Compact 3D trefoil knot tunnel with directional flux currents',
  mechanicTag: 'DIRECTIONAL FLUX CURRENT',
  accentHex: 0x38bdf8,
  accentCss: '#38bdf8',
  radarRadius: 57,
  broadphaseRadius: 52,

  signedDistance(p: THREE.Vector3): number {
    closestCurveInfo(p, _center, _tan);
    return p.distanceTo(_center) - TREFOIL_TUBE_R;
  },

  inwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    closestCurveInfo(p, _center, _tan);
    out.subVectors(_center, p);
    if (out.lengthSq() < 1e-8) {
      return anyOrthogonalUnit(_tan, out);
    }
    return out.normalize();
  },

  projectToSurface(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    closestCurveInfo(p, _center, _tan);
    out.subVectors(p, _center);
    if (out.lengthSq() < 1e-8) {
      anyOrthogonalUnit(_tan, out);
    } else {
      out.normalize();
    }
    return out.multiplyScalar(TREFOIL_TUBE_R).add(_center);
  },

  clampCameraPosition(camPos, focusPos, focusUp, margin = 1.25): THREE.Vector3 {
    return clampCameraInsideSurface(this, camPos, focusPos, focusUp, margin);
  },

  getAttractCamera(time: number) {
    const t = (time * 0.25) % TWO_PI;
    const pos = evalTrefoilPoint(t);
    const lookAt = evalTrefoilPoint(t + 0.38);
    return { pos, lookAt };
  },

  getSpawns(count = 4): SpawnPoint[] {
    const n = Math.max(1, Math.floor(count));
    if (n <= 4) {
      // Exact equal arc-length distribution (0%, 25%, 50%, 75%) around the closed knot
      const fracs = [0, 0.25, 0.5, 0.75].slice(0, n);
      return fracs.map((f) => {
        const t = paramAtArcFraction(f);
        const center = evalTrefoilPoint(t);
        const tan = evalTrefoilTangentRaw(t).normalize();
        const down = new THREE.Vector3(0, -1, 0);
        down.addScaledVector(tan, -down.dot(tan));
        if (down.lengthSq() < 1e-4) anyOrthogonalUnit(tan, down);
        else down.normalize();

        const pos = center.clone().addScaledVector(down, TREFOIL_TUBE_R);
        this.projectToSurface(pos, pos);
        const up = this.inwardNormal(pos);
        const fwd = tan.clone();
        fwd.addScaledVector(up, -fwd.dot(up));
        if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
        else fwd.normalize();
        return { pos, fwd };
      });
    }

    // Equal arc-length distribution with staggered tube wall angles so all bikes launch cleanly along flux
    const spawns: SpawnPoint[] = [];
    for (let i = 0; i < n; i++) {
      const t = paramAtArcFraction(i / n);
      const center = evalTrefoilPoint(t);
      const tan = evalTrefoilTangentRaw(t).normalize();
      const baseNormal = new THREE.Vector3(0, -1, 0);
      baseNormal.addScaledVector(tan, -baseNormal.dot(tan));
      if (baseNormal.lengthSq() < 1e-4) anyOrthogonalUnit(tan, baseNormal);
      else baseNormal.normalize();
      const binormal = new THREE.Vector3().crossVectors(tan, baseNormal).normalize();

      const wallAngle = (i % 4) * (Math.PI * 0.5);
      const radial = baseNormal
        .clone()
        .multiplyScalar(Math.cos(wallAngle))
        .addScaledVector(binormal, Math.sin(wallAngle));

      const pos = center.clone().addScaledVector(radial, TREFOIL_TUBE_R);
      this.projectToSurface(pos, pos);
      const up = this.inwardNormal(pos);
      const fwd = tan.clone();
      fwd.addScaledVector(up, -fwd.dot(up));
      if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
      else fwd.normalize();
      spawns.push({ pos, fwd });
    }
    return spawns;
  },

  getZoneModifier(pos: THREE.Vector3, fwd: THREE.Vector3) {
    closestCurveInfo(pos, _center, _tan);
    const align = fwd.dot(_tan);
    if (align > 0.35) {
      return {
        ...DEFAULT_ZONE_MODIFIER,
        speedMultiplier: 1.2,
        boostRechargeMultiplier: 1.6,
        surgeDuration: 0,
        zoneLabel: 'FLUX CURRENT',
      };
    }
    return DEFAULT_ZONE_MODIFIER;
  },

  getRadarWireframes(): THREE.Vector3[][] {
    const lines: THREE.Vector3[][] = [];
    const centerLoop: THREE.Vector3[] = [];
    const upperLoop: THREE.Vector3[] = [];
    const lowerLoop: THREE.Vector3[] = [];
    const steps = 64;

    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * TWO_PI;
      const c = evalTrefoilPoint(t);
      centerLoop.push(c);
      upperLoop.push(c.clone().add(new THREE.Vector3(0, TREFOIL_TUBE_R * 0.8, 0)));
      lowerLoop.push(c.clone().add(new THREE.Vector3(0, -TREFOIL_TUBE_R * 0.8, 0)));
    }
    lines.push(centerLoop, upperLoop, lowerLoop);
    return lines;
  },

  buildVisuals(): LevelVisuals {
    const group = new THREE.Group();
    const geometry = buildTrefoilTubeGeometry();
    const material = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERTEX_SHADER,
      fragmentShader: TREFOIL_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      uniforms: createArenaUniforms(),
    });

    const tubeMesh = new THREE.Mesh(geometry, material);
    tubeMesh.frustumCulled = false;
    group.add(tubeMesh);

    const disposables: Array<{ dispose: () => void }> = [geometry, material];

    // Subtle dark metallic structural hoops (no bright orange/yellow floor lights)
    const hoopGeo = new THREE.TorusGeometry(TREFOIL_TUBE_R + 0.08, 0.08, 8, 36);
    const hoopMat = new THREE.MeshStandardMaterial({
      color: 0x0f1928,
      metalness: 0.9,
      roughness: 0.28,
    });
    const hoopRimMat = new THREE.MeshBasicMaterial({
      color: 0x285272,
      transparent: true,
      opacity: 0.16,
    });
    disposables.push(hoopGeo, hoopMat, hoopRimMat);

    const zAxis = new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < 18; i++) {
      const t = (i / 18) * TWO_PI;
      const pos = evalTrefoilPoint(t);
      const tan = evalTrefoilTangentRaw(t).normalize();
      const hoop = new THREE.Mesh(hoopGeo, i % 3 === 0 ? hoopRimMat : hoopMat);
      hoop.position.copy(pos);
      hoop.quaternion.setFromUnitVectors(zAxis, tan);
      group.add(hoop);
    }

    const dustCount = 160;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      const t = Math.random() * TWO_PI;
      const c = evalTrefoilPoint(t);
      const tan = evalTrefoilTangentRaw(t).normalize();
      const n = anyOrthogonalUnit(tan, new THREE.Vector3());
      const b = new THREE.Vector3().crossVectors(tan, n).normalize();
      const ang = Math.random() * TWO_PI;
      const rad = TREFOIL_TUBE_R * (0.15 + 0.72 * Math.sqrt(Math.random()));
      c.addScaledVector(n, Math.cos(ang) * rad).addScaledVector(b, Math.sin(ang) * rad);
      dustPos[i * 3] = c.x;
      dustPos[i * 3 + 1] = c.y;
      dustPos[i * 3 + 2] = c.z;
    }
    const dust = createDustPoints(dustPos, 0x67d8ff, 0.32, 0.30);
    group.add(dust.points);
    disposables.push(dust.points.geometry, dust.material);

    return {
      group,
      update(time, beatPulse, cycles) {
        updateArenaUniforms(material.uniforms, time, beatPulse, cycles);
      },
      dispose() {
        for (const d of disposables) d.dispose();
      },
    };
  },
};
