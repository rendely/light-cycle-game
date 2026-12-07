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

export const TORUS_MAJOR_R = 44;
export const TORUS_MINOR_R = 16;

const TORUS_FRAGMENT_SHADER = /* glsl */ `
  uniform float uMajorR;
  uniform float uMinorR;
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
    float rho = length(vWorldPos.xz);
    vec2 majDir = rho > 0.001 ? vWorldPos.xz / rho : vec2(1.0, 0.0);
    vec3 majorPt = vec3(majDir.x * uMajorR, 0.0, majDir.y * uMajorR);
    vec3 tubeVec = vWorldPos - majorPt;
    vec3 inwardN = normalize(-tubeVec);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    float phi = atan(vWorldPos.z, vWorldPos.x);
    float radialOffset = dot(vec2(vWorldPos.x, vWorldPos.z), majDir) - uMajorR;
    float psi = atan(vWorldPos.y, radialOffset);

    float majFreq = 36.0 / (2.0 * PI);
    float minFreq = 16.0 / (2.0 * PI);

    float gMaj = gridLine(phi * majFreq, 1.15);
    float gMin = gridLine(psi * minFreq, 1.15);
    float subMaj = gridLine(phi * majFreq * 2.0, 0.8) * 0.16;
    float subMin = gridLine(psi * minFreq * 2.0, 0.8) * 0.16;

    float baseGrid = clamp(max(gMaj, gMin) + max(subMaj, subMin), 0.0, 1.0);
    float cellId = hash13(vec3(floor(phi * majFreq), floor(psi * minFreq), 3.0));
    float bevel = max(tileEdgeHighlight(phi * majFreq), tileEdgeHighlight(psi * minFreq));

    // Steady subtle dark-indigo inlay along the inner-apex conduit (no blinking floor lines)
    float innerMask = smoothstep(uMajorR - uMinorR * 0.48, uMajorR - uMinorR * 0.90, rho);

    float camDist = length(cameraPosition - vWorldPos);
    float distFade = mix(1.0, 0.42, smoothstep(18.0, 110.0, camDist));

    float elev = clamp((vWorldPos.y / uMinorR) * 0.5 + 0.5, 0.0, 1.0);
    vec3 obsidianBase = mix(vec3(0.006, 0.007, 0.022), vec3(0.015, 0.012, 0.038), elev);
    obsidianBase *= (0.85 + 0.3 * cellId);

    float fresnel = pow(1.0 - max(dot(viewDir, inwardN), 0.0), 3.4);
    obsidianBase += vec3(0.035, 0.02, 0.09) * fresnel;
    obsidianBase += vec3(0.02, 0.02, 0.06) * bevel * (0.25 + 0.75 * fresnel);

    vec3 indigoGrid = vec3(0.32, 0.42, 0.78);
    vec3 apexSlate = vec3(0.24, 0.36, 0.68);

    vec3 gridContrib = indigoGrid * baseGrid * (0.31 * distFade);
    gridContrib += apexSlate * innerMask * 0.14;

    vec3 reflectionContrib = bikeReflections(vWorldPos, fresnel);
    vec3 color = obsidianBase + gridContrib + reflectionContrib;

    gl_FragColor = vec4(color, 1.0);
  }
`;

export const TORUS_LEVEL: ArenaLevel = {
  id: 'torus',
  index: 2,
  name: 'NEON TORUS',
  shortName: 'TORUS',
  subtitle: 'Endless closed-loop ring with a fast inner-apex boost conduit',
  mechanicTag: 'INNER APEX CONDUIT',
  accentHex: 0xa855f7,
  accentCss: '#a855f7',
  radarRadius: 62,
  broadphaseRadius: 64,

  signedDistance(p: THREE.Vector3): number {
    const rho = Math.hypot(p.x, p.z);
    return Math.hypot(rho - TORUS_MAJOR_R, p.y) - TORUS_MINOR_R;
  },

  inwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    const rho = Math.hypot(p.x, p.z);
    const majX = rho > 1e-6 ? (p.x / rho) * TORUS_MAJOR_R : TORUS_MAJOR_R;
    const majZ = rho > 1e-6 ? (p.z / rho) * TORUS_MAJOR_R : 0;
    out.set(majX - p.x, -p.y, majZ - p.z);
    if (out.lengthSq() < 1e-8) {
      return out.set(0, 1, 0);
    }
    return out.normalize();
  },

  projectToSurface(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    const rho = Math.hypot(p.x, p.z);
    const majX = rho > 1e-6 ? (p.x / rho) * TORUS_MAJOR_R : TORUS_MAJOR_R;
    const majZ = rho > 1e-6 ? (p.z / rho) * TORUS_MAJOR_R : 0;
    const vx = p.x - majX;
    const vy = p.y;
    const vz = p.z - majZ;
    const len = Math.hypot(vx, vy, vz);
    if (len < 1e-6) {
      return out.set(majX, -TORUS_MINOR_R, majZ);
    }
    const scale = TORUS_MINOR_R / len;
    return out.set(majX + vx * scale, vy * scale, majZ + vz * scale);
  },

  clampCameraPosition(camPos, focusPos, focusUp, margin = 1.25): THREE.Vector3 {
    return clampCameraInsideSurface(this, camPos, focusPos, focusUp, margin);
  },

  getAttractCamera(time: number) {
    const angle = time * 0.24;
    const rCam = TORUS_MAJOR_R + Math.sin(time * 0.4) * 3.5;
    const pos = new THREE.Vector3(
      Math.cos(angle) * rCam,
      Math.cos(time * 0.35) * 3.0,
      Math.sin(angle) * rCam
    );
    const lookAngle = angle + 0.45;
    const lookAt = new THREE.Vector3(
      Math.cos(lookAngle) * TORUS_MAJOR_R,
      Math.sin(time * 0.3) * 2.0,
      Math.sin(lookAngle) * TORUS_MAJOR_R
    );
    return { pos, lookAt };
  },

  getSpawns(count = 4): SpawnPoint[] {
    const n = Math.max(1, Math.floor(count));
    if (n <= 4) {
      // Exact 4-fold rotational symmetry on lower-outer bowl, all heading around +phi
      const spawns: SpawnPoint[] = [];
      const psi = -Math.PI * 0.42;
      const r = TORUS_MAJOR_R + Math.cos(psi) * TORUS_MINOR_R;
      const y = Math.sin(psi) * TORUS_MINOR_R;

      for (let i = 0; i < n; i++) {
        const phi = (i / 4) * Math.PI * 2;
        const pos = new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
        this.projectToSurface(pos, pos);
        const up = this.inwardNormal(pos);
        const fwd = new THREE.Vector3(-Math.sin(phi), 0, Math.cos(phi));
        fwd.addScaledVector(up, -fwd.dot(up));
        if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
        else fwd.normalize();
        spawns.push({ pos, fwd });
      }
      return spawns;
    }

    // Staggered lanes around the torus tube cross-section, all launching parallel around +phi
    const psiBands = [-Math.PI * 0.48, -Math.PI * 0.12, Math.PI * 0.25, Math.PI * 0.62];
    const spawns: SpawnPoint[] = [];
    for (let i = 0; i < n; i++) {
      const phi = (i / n) * Math.PI * 2;
      const psi = psiBands[i % psiBands.length];
      const r = TORUS_MAJOR_R + Math.cos(psi) * TORUS_MINOR_R;
      const y = Math.sin(psi) * TORUS_MINOR_R;
      const pos = new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
      this.projectToSurface(pos, pos);
      const up = this.inwardNormal(pos);
      const fwd = new THREE.Vector3(-Math.sin(phi), 0, Math.cos(phi));
      fwd.addScaledVector(up, -fwd.dot(up));
      if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
      else fwd.normalize();
      spawns.push({ pos, fwd });
    }
    return spawns;
  },

  getZoneModifier(pos: THREE.Vector3) {
    const rho = Math.hypot(pos.x, pos.z);
    if (rho < TORUS_MAJOR_R - TORUS_MINOR_R * 0.62) {
      return {
        ...DEFAULT_ZONE_MODIFIER,
        speedMultiplier: 1.16,
        boostRechargeMultiplier: 2.0,
        surgeDuration: 0,
        zoneLabel: 'APEX CONDUIT',
      };
    }
    return DEFAULT_ZONE_MODIFIER;
  },

  getRadarWireframes(): THREE.Vector3[][] {
    const lines: THREE.Vector3[][] = [];

    const rings: Array<{ r: number; y: number }> = [
      { r: TORUS_MAJOR_R + TORUS_MINOR_R, y: 0 },
      { r: TORUS_MAJOR_R - TORUS_MINOR_R, y: 0 },
      { r: TORUS_MAJOR_R, y: TORUS_MINOR_R },
      { r: TORUS_MAJOR_R, y: -TORUS_MINOR_R },
    ];
    for (const ring of rings) {
      const loop: THREE.Vector3[] = [];
      for (let i = 0; i <= 40; i++) {
        const a = (i / 40) * Math.PI * 2;
        loop.push(new THREE.Vector3(Math.cos(a) * ring.r, ring.y, Math.sin(a) * ring.r));
      }
      lines.push(loop);
    }

    for (let m = 0; m < 8; m++) {
      const phi = (m / 8) * Math.PI * 2;
      const cosP = Math.cos(phi);
      const sinP = Math.sin(phi);
      const loop: THREE.Vector3[] = [];
      for (let i = 0; i <= 20; i++) {
        const psi = (i / 20) * Math.PI * 2;
        const r = TORUS_MAJOR_R + Math.cos(psi) * TORUS_MINOR_R;
        loop.push(new THREE.Vector3(cosP * r, Math.sin(psi) * TORUS_MINOR_R, sinP * r));
      }
      lines.push(loop);
    }

    return lines;
  },

  buildVisuals(): LevelVisuals {
    const group = new THREE.Group();
    const geometry = new THREE.TorusGeometry(TORUS_MAJOR_R, TORUS_MINOR_R + 0.14, 48, 128);
    geometry.rotateX(Math.PI * 0.5);

    const material = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERTEX_SHADER,
      fragmentShader: TORUS_FRAGMENT_SHADER,
      side: THREE.BackSide,
      uniforms: createArenaUniforms({
        uMajorR: { value: TORUS_MAJOR_R },
        uMinorR: { value: TORUS_MINOR_R },
      }),
    });

    const torusMesh = new THREE.Mesh(geometry, material);
    torusMesh.frustumCulled = false;
    group.add(torusMesh);

    const disposables: Array<{ dispose: () => void }> = [geometry, material];

    // Dark metallic structural ribs with subtle dim accent
    const ribMat = new THREE.MeshStandardMaterial({
      color: 0x0d1322,
      metalness: 0.9,
      roughness: 0.25,
    });
    const ribRimMat = new THREE.MeshBasicMaterial({
      color: 0x2e3f6e,
      transparent: true,
      opacity: 0.16,
    });
    disposables.push(ribMat, ribRimMat);

    const ribGeo = new THREE.TorusGeometry(TORUS_MINOR_R + 0.08, 0.08, 8, 40);
    disposables.push(ribGeo);

    for (let i = 0; i < 12; i++) {
      const phi = (i / 12) * Math.PI * 2;
      const rib = new THREE.Mesh(ribGeo, i % 3 === 0 ? ribRimMat : ribMat);
      rib.position.set(Math.cos(phi) * TORUS_MAJOR_R, 0, Math.sin(phi) * TORUS_MAJOR_R);
      rib.rotation.y = -phi;
      group.add(rib);
    }

    const dustCount = 180;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      const phi = Math.random() * Math.PI * 2;
      const psi = Math.random() * Math.PI * 2;
      const rad = TORUS_MINOR_R * (0.15 + 0.72 * Math.sqrt(Math.random()));
      const r = TORUS_MAJOR_R + Math.cos(psi) * rad;
      dustPos[i * 3] = Math.cos(phi) * r;
      dustPos[i * 3 + 1] = Math.sin(psi) * rad;
      dustPos[i * 3 + 2] = Math.sin(phi) * r;
    }
    const dust = createDustPoints(dustPos, 0x94a3f8, 0.34, 0.32);
    group.add(dust.points);
    disposables.push(dust.points.geometry, dust.material);

    return {
      group,
      update(time, beatPulse, cycles) {
        updateArenaUniforms(material.uniforms, time, beatPulse, cycles);
        dust.points.rotation.y = time * 0.025;
      },
      dispose() {
        for (const d of disposables) d.dispose();
      },
    };
  },
};
