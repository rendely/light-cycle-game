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

export const CYLINDER_RADIUS = 14;
export const CYLINDER_HALF_LEN = 64;
const TURBO_RING_ZS = [-36, 0, 36] as const;

const CYLINDER_FRAGMENT_SHADER = /* glsl */ `
  uniform float uRadius;
  uniform float uHalfLen;
  uniform float uTime;
  uniform float uBeatPulse;
  uniform vec3 uBikePos[4];
  uniform vec3 uBikeFwd[4];
  uniform vec3 uBikeColor[4];
  uniform float uBikeAlive[4];

  varying vec3 vWorldPos;
  varying vec3 vNormalWorld;

  ${GLSL_COMMON_HELPERS}

  void main() {
    float zc = clamp(vWorldPos.z, -uHalfLen, uHalfLen);
    vec3 axisPt = vec3(0.0, 0.0, zc);
    vec3 radial = vWorldPos - axisPt;
    vec3 inwardN = normalize(-radial);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    float theta = atan(radial.y, radial.x);
    float ringCoord = theta * (16.0 / (2.0 * PI));

    float axialCoord = vWorldPos.z;
    if (abs(vWorldPos.z) > uHalfLen) {
      float capAngle = asin(clamp((abs(vWorldPos.z) - uHalfLen) / max(uRadius, 1.0), 0.0, 1.0));
      axialCoord = sign(vWorldPos.z) * (uHalfLen + capAngle * uRadius);
    }
    float axialFreq = 0.14;
    float capMask = smoothstep(0.18, 0.45, length(radial.xy) / uRadius);

    float gRing = gridLine(ringCoord, 1.1) * capMask;
    float gAxial = gridLine(axialCoord * axialFreq, 1.15);
    float subRing = gridLine(ringCoord * 2.0, 0.8) * capMask * 0.16;
    float subAxial = gridLine(axialCoord * axialFreq * 2.0, 0.8) * 0.16;

    float baseGrid = clamp(max(gRing, gAxial) + max(subRing, subAxial), 0.0, 1.0);
    float cellId = hash13(vec3(floor(ringCoord), floor(axialCoord * axialFreq), 2.0));
    float bevel = max(tileEdgeHighlight(ringCoord) * capMask, tileEdgeHighlight(axialCoord * axialFreq));

    // Steady subtle recessed steel-slate slipstream ring marker (never blinks or looks like a wall)
    float slipZone = 0.0;
    for (int r = 0; r < 3; r++) {
      float rz = (r == 0) ? -36.0 : ((r == 1) ? 0.0 : 36.0);
      float dz = abs(vWorldPos.z - rz);
      slipZone = max(slipZone, 1.0 - smoothstep(0.8, 3.6, dz));
    }

    float camDist = length(cameraPosition - vWorldPos);
    float distFade = mix(1.0, 0.42, smoothstep(14.0, 96.0, camDist));

    float elev = clamp((vWorldPos.y / uRadius) * 0.5 + 0.5, 0.0, 1.0);
    vec3 obsidianBase = mix(vec3(0.004, 0.011, 0.024), vec3(0.010, 0.022, 0.048), elev);
    obsidianBase *= (0.86 + 0.28 * cellId);

    float fresnel = pow(1.0 - max(dot(viewDir, inwardN), 0.0), 3.3);
    obsidianBase += vec3(0.0, 0.05, 0.11) * fresnel;
    obsidianBase += vec3(0.01, 0.03, 0.06) * bevel * (0.25 + 0.75 * fresnel);

    vec3 slateGrid = vec3(0.14, 0.62, 0.84);
    vec3 iceInlay = vec3(0.30, 0.56, 0.74);

    vec3 gridContrib = slateGrid * baseGrid * (0.31 * distFade);
    gridContrib += iceInlay * slipZone * 0.14;

    vec3 reflectionContrib = bikeReflections(vWorldPos, fresnel);
    vec3 color = obsidianBase + gridContrib + reflectionContrib;

    gl_FragColor = vec4(color, 1.0);
  }
`;

function buildCapsuleLatheGeometry(radius: number, halfLen: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  const capSegs = 24;

  for (let i = 0; i <= capSegs; i++) {
    const a = -Math.PI * 0.5 + (i / capSegs) * (Math.PI * 0.5);
    pts.push(new THREE.Vector2(Math.max(0.001, Math.cos(a) * radius), -halfLen + Math.sin(a) * radius));
  }
  const barrelSegs = 40;
  for (let i = 1; i < barrelSegs; i++) {
    const y = -halfLen + (i / barrelSegs) * (halfLen * 2);
    pts.push(new THREE.Vector2(radius, y));
  }
  for (let i = 0; i <= capSegs; i++) {
    const a = (i / capSegs) * (Math.PI * 0.5);
    pts.push(new THREE.Vector2(Math.max(0.001, Math.cos(a) * radius), halfLen + Math.sin(a) * radius));
  }

  const geo = new THREE.LatheGeometry(pts, 72);
  geo.rotateX(Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

export const CYLINDER_LEVEL: ArenaLevel = {
  id: 'cylinder',
  index: 1,
  name: 'HYPER CYLINDER',
  shortName: 'CYLINDER',
  subtitle: 'Ultra-long narrow barrel with slipstream rings that surge speed & recharge boost',
  mechanicTag: 'SLIPSTREAM RINGS',
  accentHex: 0x38bdf8,
  accentCss: '#38bdf8',
  radarRadius: 82,
  broadphaseRadius: 68,

  signedDistance(p: THREE.Vector3): number {
    const zc = Math.max(-CYLINDER_HALF_LEN, Math.min(CYLINDER_HALF_LEN, p.z));
    const dz = p.z - zc;
    return Math.hypot(p.x, p.y, dz) - CYLINDER_RADIUS;
  },

  inwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    const zc = Math.max(-CYLINDER_HALF_LEN, Math.min(CYLINDER_HALF_LEN, p.z));
    out.set(-p.x, -p.y, zc - p.z);
    if (out.lengthSq() < 1e-8) {
      return out.set(0, 1, 0);
    }
    return out.normalize();
  },

  projectToSurface(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    const zc = Math.max(-CYLINDER_HALF_LEN, Math.min(CYLINDER_HALF_LEN, p.z));
    const vx = p.x;
    const vy = p.y;
    const vz = p.z - zc;
    const len = Math.hypot(vx, vy, vz);
    if (len < 1e-6) {
      return out.set(0, -CYLINDER_RADIUS, zc);
    }
    const scale = CYLINDER_RADIUS / len;
    return out.set(vx * scale, vy * scale, zc + vz * scale);
  },

  clampCameraPosition(camPos, focusPos, focusUp, margin = 1.25): THREE.Vector3 {
    return clampCameraInsideSurface(this, camPos, focusPos, focusUp, margin);
  },

  getAttractCamera(time: number) {
    const z = Math.sin(time * 0.28) * 38;
    const dir = Math.cos(time * 0.28) >= 0 ? 1 : -1;
    const pos = new THREE.Vector3(Math.cos(time * 0.45) * 4.5, Math.sin(time * 0.35) * 3.5, z);
    const lookAt = new THREE.Vector3(0, 0, z + dir * 24);
    return { pos, lookAt };
  },

  getSpawns(count = 4): SpawnPoint[] {
    const n = Math.max(1, Math.floor(count));
    if (n <= 4) {
      // 2x2 dihedral symmetry equidistant (18u) from slipstream rings (-36, 0, +36); perpendicular lanes
      const raw: Array<{ pos: [number, number, number]; heading: [number, number, number] }> = [
        { pos: [0, -CYLINDER_RADIUS, -18], heading: [0.22, 0, 0.975] },
        { pos: [0, CYLINDER_RADIUS, -18], heading: [-0.22, 0, 0.975] },
        { pos: [CYLINDER_RADIUS, 0, 18], heading: [0, 0.22, -0.975] },
        { pos: [-CYLINDER_RADIUS, 0, 18], heading: [0, -0.22, -0.975] },
      ];
      return raw.slice(0, n).map((sp) => {
        const pos = this.projectToSurface(new THREE.Vector3(...sp.pos));
        const up = this.inwardNormal(pos);
        const fwd = new THREE.Vector3(...sp.heading);
        fwd.addScaledVector(up, -fwd.dot(up));
        if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
        else fwd.normalize();
        return { pos, fwd };
      });
    }

    // Multi-ring helical grid along the barrel for 5..20+ players (all launching +Z with slight twist)
    const perRing = 4;
    const rings = Math.ceil(n / perRing);
    const zSpan = (CYLINDER_HALF_LEN - 12) * 2;
    const spawns: SpawnPoint[] = [];

    for (let i = 0; i < n; i++) {
      const ring = Math.floor(i / perRing);
      const slot = i % perRing;
      const z =
        rings === 1
          ? 0
          : -(CYLINDER_HALF_LEN - 12) + (ring / (rings - 1)) * zSpan;
      const theta = ((slot / perRing) + ring * 0.125) * Math.PI * 2;
      const pos = this.projectToSurface(
        new THREE.Vector3(Math.cos(theta) * CYLINDER_RADIUS, Math.sin(theta) * CYLINDER_RADIUS, z)
      );
      const up = this.inwardNormal(pos);
      const fwd = new THREE.Vector3(-Math.sin(theta) * 0.28, Math.cos(theta) * 0.28, 0.96);
      fwd.addScaledVector(up, -fwd.dot(up));
      if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
      else fwd.normalize();
      spawns.push({ pos, fwd });
    }
    return spawns;
  },

  getZoneModifier(pos: THREE.Vector3) {
    for (const rz of TURBO_RING_ZS) {
      if (Math.abs(pos.z - rz) < 4.5) {
        return {
          ...DEFAULT_ZONE_MODIFIER,
          speedMultiplier: 1.22,
          boostRechargeMultiplier: 2.0,
          surgeDuration: 1.0,
          zoneLabel: 'SLIPSTREAM',
        };
      }
    }
    return DEFAULT_ZONE_MODIFIER;
  },

  getRadarWireframes(): THREE.Vector3[][] {
    const lines: THREE.Vector3[][] = [];
    const ringZs = [-CYLINDER_HALF_LEN, -32, 0, 32, CYLINDER_HALF_LEN];
    for (const z of ringZs) {
      const loop: THREE.Vector3[] = [];
      for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        loop.push(new THREE.Vector3(Math.cos(a) * CYLINDER_RADIUS, Math.sin(a) * CYLINDER_RADIUS, z));
      }
      lines.push(loop);
    }

    for (let m = 0; m < 4; m++) {
      const phi = (m / 4) * Math.PI;
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi);
      const loop: THREE.Vector3[] = [];
      for (let i = 0; i <= 12; i++) {
        const a = (i / 12) * Math.PI;
        const r = Math.sin(a) * CYLINDER_RADIUS;
        const z = CYLINDER_HALF_LEN + Math.cos(a) * CYLINDER_RADIUS;
        loop.push(new THREE.Vector3(r * cosP, r * sinP, z));
      }
      for (let i = 0; i <= 12; i++) {
        const a = (i / 12) * Math.PI;
        const r = Math.sin(a) * CYLINDER_RADIUS;
        const z = -CYLINDER_HALF_LEN - Math.cos(a) * CYLINDER_RADIUS;
        loop.push(new THREE.Vector3(-r * cosP, -r * sinP, z));
      }
      loop.push(loop[0].clone());
      lines.push(loop);
    }
    return lines;
  },

  buildVisuals(): LevelVisuals {
    const group = new THREE.Group();
    const geometry = buildCapsuleLatheGeometry(CYLINDER_RADIUS + 0.14, CYLINDER_HALF_LEN);
    const material = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERTEX_SHADER,
      fragmentShader: CYLINDER_FRAGMENT_SHADER,
      side: THREE.BackSide,
      uniforms: createArenaUniforms({
        uRadius: { value: CYLINDER_RADIUS },
        uHalfLen: { value: CYLINDER_HALF_LEN },
      }),
    });

    const barrelMesh = new THREE.Mesh(geometry, material);
    barrelMesh.frustumCulled = false;
    group.add(barrelMesh);

    const disposables: Array<{ dispose: () => void }> = [geometry, material];

    // Dark metallic structural ring trusses (no bright yellow floor rings)
    const ringHousingMat = new THREE.MeshStandardMaterial({
      color: 0x0d182b,
      metalness: 0.9,
      roughness: 0.25,
    });
    const stripRimMat = new THREE.MeshBasicMaterial({
      color: 0x1e4e6e,
      transparent: true,
      opacity: 0.22,
    });
    disposables.push(ringHousingMat, stripRimMat);

    for (const rz of TURBO_RING_ZS) {
      const housingGeo = new THREE.TorusGeometry(CYLINDER_RADIUS + 0.08, 0.14, 10, 72);
      const housing = new THREE.Mesh(housingGeo, ringHousingMat);
      housing.position.z = rz;
      group.add(housing);
      disposables.push(housingGeo);
    }

    // Subtle recessed longitudinal guide seams
    const railGeo = new THREE.CylinderGeometry(0.04, 0.04, CYLINDER_HALF_LEN * 2, 6);
    railGeo.rotateX(Math.PI * 0.5);
    disposables.push(railGeo);

    const railDirs: Array<[number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const [rx, ry] of railDirs) {
      const rail = new THREE.Mesh(railGeo, stripRimMat);
      rail.position.set(rx * (CYLINDER_RADIUS + 0.02), ry * (CYLINDER_RADIUS + 0.02), 0);
      group.add(rail);
    }

    const dustCount = 160;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const rad = CYLINDER_RADIUS * (0.2 + 0.72 * Math.sqrt(Math.random()));
      dustPos[i * 3] = Math.cos(a) * rad;
      dustPos[i * 3 + 1] = Math.sin(a) * rad;
      dustPos[i * 3 + 2] = (Math.random() * 2 - 1) * (CYLINDER_HALF_LEN + CYLINDER_RADIUS * 0.5);
    }
    const dust = createDustPoints(dustPos, 0x7ce8ff, 0.34, 0.34);
    group.add(dust.points);
    disposables.push(dust.points.geometry, dust.material);

    return {
      group,
      update(time, beatPulse, cycles) {
        updateArenaUniforms(material.uniforms, time, beatPulse, cycles);
        dust.points.rotation.z = time * 0.03;
      },
      dispose() {
        for (const d of disposables) d.dispose();
      },
    };
  },
};
