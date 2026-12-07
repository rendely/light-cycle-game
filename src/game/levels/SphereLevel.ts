import * as THREE from 'three';
import { ARENA_RADIUS } from '../constants.ts';
import { anyOrthogonalUnit, stepGroundedOnSphere } from '../math.ts';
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

const SPHERE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uRadius;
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
    vec3 dir = normalize(vWorldPos);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 inwardN = -dir;

    float phi = atan(dir.z, dir.x);
    float theta = acos(clamp(dir.y, -1.0, 1.0));

    float sinTheta = max(sin(theta), 0.06);
    float lonFreq = 18.0 / (2.0 * PI);
    float latFreq = 12.0 / PI;

    float lonMask = smoothstep(0.06, 0.24, sinTheta);
    float gLon = gridLine(phi * lonFreq, 1.15) * lonMask;
    float gLat = gridLine(theta * latFreq, 1.15);

    float subLon = gridLine(phi * lonFreq * 2.0, 0.8) * smoothstep(0.18, 0.4, sinTheta) * 0.16;
    float subLat = gridLine(theta * latFreq * 2.0, 0.8) * 0.16;

    float baseGrid = clamp(max(gLon, gLat) + max(subLon, subLat), 0.0, 1.0);

    float cellId = hash13(vec3(floor(phi * lonFreq), floor(theta * latFreq), 1.0));
    float bevel = max(tileEdgeHighlight(phi * lonFreq) * lonMask, tileEdgeHighlight(theta * latFreq));

    // Steady subtle architectural horizon rings (no blinking neon strips)
    float eqRing = 1.0 - smoothstep(0.0, 0.008, abs(dir.y));
    float upperRing = 1.0 - smoothstep(0.0, 0.006, abs(dir.y - 0.68));
    float lowerRing = 1.0 - smoothstep(0.0, 0.006, abs(dir.y + 0.68));

    float camDist = length(cameraPosition - vWorldPos);
    float distFade = mix(1.0, 0.44, smoothstep(uRadius * 0.37, uRadius * 1.95, camDist));

    float elev = dir.y * 0.5 + 0.5;
    vec3 obsidianBase = mix(vec3(0.004, 0.009, 0.020), vec3(0.009, 0.019, 0.042), elev);
    obsidianBase *= (0.85 + 0.3 * cellId);

    float fresnel = pow(1.0 - max(dot(viewDir, inwardN), 0.0), 3.4);
    obsidianBase += vec3(0.0, 0.045, 0.095) * fresnel;
    obsidianBase += vec3(0.01, 0.03, 0.06) * bevel * (0.25 + 0.75 * fresnel);

    vec3 slateGrid = vec3(0.08, 0.66, 0.84);
    vec3 ringAccent = vec3(0.18, 0.54, 0.76);
    vec3 gridContrib = slateGrid * baseGrid * (0.31 * distFade);
    gridContrib += ringAccent * (eqRing * 0.14 + (upperRing + lowerRing) * 0.10);

    vec3 reflectionContrib = bikeReflections(vWorldPos, fresnel);
    vec3 color = obsidianBase + gridContrib + reflectionContrib;

    gl_FragColor = vec4(color, 1.0);
  }
`;

export const SPHERE_LEVEL: ArenaLevel = {
  id: 'sphere',
  index: 0,
  name: 'OBSIDIAN SPHERE',
  shortName: 'SPHERE',
  subtitle: 'Classic 360° spherical arena with seamless wrap-around combat',
  mechanicTag: '360° SPHERICAL ARENA',
  accentHex: 0x00f0ff,
  accentCss: '#00f0ff',
  radarRadius: ARENA_RADIUS,
  broadphaseRadius: 56,

  signedDistance(p: THREE.Vector3): number {
    return p.length() - ARENA_RADIUS;
  },

  inwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    if (p.lengthSq() < 1e-8) {
      return out.set(0, 1, 0);
    }
    return out.copy(p).normalize().negate();
  },

  projectToSurface(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    if (p.lengthSq() < 1e-8) {
      return out.set(0, -ARENA_RADIUS, 0);
    }
    return out.copy(p).setLength(ARENA_RADIUS);
  },

  stepGrounded(pos, fwd, steerInput, speed, maxTurnRate, dt) {
    return stepGroundedOnSphere(pos, fwd, steerInput, speed, maxTurnRate, ARENA_RADIUS, dt);
  },

  clampCameraPosition(camPos, focusPos, focusUp, margin = 1.3): THREE.Vector3 {
    if (camPos.length() > ARENA_RADIUS - margin) {
      return clampCameraInsideSurface(this, camPos, focusPos, focusUp, margin);
    }
    return camPos.clone();
  },

  getAttractCamera(time: number) {
    const orbitAngle = time * 0.22;
    const orbitR = ARENA_RADIUS * 0.5;
    const lookR = ARENA_RADIUS * 0.26;
    const pos = new THREE.Vector3(
      Math.cos(orbitAngle) * orbitR,
      Math.sin(time * 0.16) * (ARENA_RADIUS * 0.28) - ARENA_RADIUS * 0.12,
      Math.sin(orbitAngle) * orbitR
    );
    if (pos.length() > ARENA_RADIUS - 2) {
      pos.setLength(ARENA_RADIUS - 2);
    }
    const lookAt = new THREE.Vector3(
      Math.cos(orbitAngle + 0.9) * lookR,
      Math.cos(time * 0.14) * (ARENA_RADIUS * 0.15),
      Math.sin(orbitAngle + 0.9) * lookR
    );
    return { pos, lookAt };
  },

  getSpawns(count = 4): SpawnPoint[] {
    const n = Math.max(1, Math.floor(count));
    if (n <= 4) {
      // 4-fold rotational symmetry around Y-axis at identical elevation & tangent pitch
      const yNorm = -0.25;
      const horizR = Math.sqrt(1 - yNorm * yNorm);
      const spawns: SpawnPoint[] = [];

      for (let i = 0; i < n; i++) {
        const phi = (i / 4) * Math.PI * 2;
        const pos = new THREE.Vector3(
          Math.cos(phi) * horizR,
          yNorm,
          Math.sin(phi) * horizR
        ).setLength(ARENA_RADIUS);
        const up = pos.clone().normalize().negate();
        const fwd = new THREE.Vector3(-Math.sin(phi), 0.22, Math.cos(phi));
        fwd.addScaledVector(up, -fwd.dot(up));
        if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
        else fwd.normalize();
        spawns.push({ pos, fwd });
      }
      return spawns;
    }

    // Golden-angle Fibonacci distribution across the interior sphere for 5..20+ players
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const spawns: SpawnPoint[] = [];
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const yNorm = 0.78 - t * 1.56;
      const horizR = Math.sqrt(Math.max(0.01, 1 - yNorm * yNorm));
      const phi = i * goldenAngle;
      const pos = new THREE.Vector3(
        Math.cos(phi) * horizR,
        yNorm,
        Math.sin(phi) * horizR
      ).setLength(ARENA_RADIUS);
      const up = pos.clone().normalize().negate();
      const pitch = i % 2 === 0 ? 0.14 : -0.14;
      const fwd = new THREE.Vector3(-Math.sin(phi), pitch, Math.cos(phi));
      fwd.addScaledVector(up, -fwd.dot(up));
      if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
      else fwd.normalize();
      spawns.push({ pos, fwd });
    }
    return spawns;
  },

  getZoneModifier() {
    return DEFAULT_ZONE_MODIFIER;
  },

  getRadarWireframes(): THREE.Vector3[][] {
    const lines: THREE.Vector3[][] = [];
    const lats = [-0.65, 0, 0.65];
    for (const latY of lats) {
      const ringR = Math.sqrt(1 - latY * latY) * ARENA_RADIUS;
      const loop: THREE.Vector3[] = [];
      for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * Math.PI * 2;
        loop.push(new THREE.Vector3(Math.cos(a) * ringR, latY * ARENA_RADIUS, Math.sin(a) * ringR));
      }
      lines.push(loop);
    }

    for (let m = 0; m < 4; m++) {
      const az = (m / 4) * Math.PI;
      const loop: THREE.Vector3[] = [];
      for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * Math.PI * 2;
        loop.push(
          new THREE.Vector3(
            Math.cos(a) * Math.cos(az) * ARENA_RADIUS,
            Math.sin(a) * ARENA_RADIUS,
            Math.cos(a) * Math.sin(az) * ARENA_RADIUS
          )
        );
      }
      lines.push(loop);
    }
    return lines;
  },

  buildVisuals(): LevelVisuals {
    const group = new THREE.Group();
    const geometry = new THREE.SphereGeometry(ARENA_RADIUS + 0.14, 96, 64);
    const material = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERTEX_SHADER,
      fragmentShader: SPHERE_FRAGMENT_SHADER,
      side: THREE.BackSide,
      uniforms: createArenaUniforms({ uRadius: { value: ARENA_RADIUS } }),
    });

    const sphereMesh = new THREE.Mesh(geometry, material);
    sphereMesh.frustumCulled = false;
    group.add(sphereMesh);

    const trussMat = new THREE.MeshStandardMaterial({
      color: 0x091322,
      metalness: 0.9,
      roughness: 0.25,
    });
    const trussGlowMat = new THREE.MeshBasicMaterial({
      color: 0x1e4c68,
      transparent: true,
      opacity: 0.22,
    });

    const trussMeshes: THREE.Mesh[] = [];
    const ringHeights = [0, ARENA_RADIUS * 0.68, -ARENA_RADIUS * 0.68];
    for (const y of ringHeights) {
      const r = Math.sqrt(Math.max(1, ARENA_RADIUS * ARENA_RADIUS - y * y)) + 0.08;
      const band = new THREE.Mesh(new THREE.TorusGeometry(r, 0.06, 8, 96), trussMat);
      band.rotation.x = Math.PI / 2;
      band.position.y = y;
      group.add(band);
      trussMeshes.push(band);

      const glowStrip = new THREE.Mesh(
        new THREE.TorusGeometry(r - 0.07, 0.03, 6, 96),
        trussGlowMat
      );
      glowStrip.rotation.x = Math.PI / 2;
      glowStrip.position.y = y;
      group.add(glowStrip);
      trussMeshes.push(glowStrip);
    }

    const dustCount = 160;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * 2 * Math.PI;
      const phi = Math.acos(2 * v - 1);
      const rad = ARENA_RADIUS * (0.18 + 0.74 * Math.cbrt(Math.random()));
      dustPos[i * 3] = rad * Math.sin(phi) * Math.cos(theta);
      dustPos[i * 3 + 1] = rad * Math.cos(phi);
      dustPos[i * 3 + 2] = rad * Math.sin(phi) * Math.sin(theta);
    }
    const dust = createDustPoints(dustPos, 0x5beaff, 0.34, 0.32);
    group.add(dust.points);

    return {
      group,
      update(time, beatPulse, cycles) {
        updateArenaUniforms(material.uniforms, time, beatPulse, cycles);
        dust.points.rotation.y = time * 0.018;
      },
      dispose() {
        geometry.dispose();
        material.dispose();
        for (const m of trussMeshes) m.geometry.dispose();
        trussMat.dispose();
        trussGlowMat.dispose();
        dust.points.geometry.dispose();
        dust.material.dispose();
      },
    };
  },
};
