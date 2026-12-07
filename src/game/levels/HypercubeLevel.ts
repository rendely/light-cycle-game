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

export const CUBE_INNER_HALF = 24;
export const CUBE_BEVEL_R = 9;
export const CUBE_FACE_EXTENT = CUBE_INNER_HALF + CUBE_BEVEL_R; // 33
const PAD_RADIUS = 8.2;

const CUBE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uInnerHalf;
  uniform float uBevelR;
  uniform float uFaceExtent;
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
    vec3 inwardN = normalize(-vNormalWorld);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    vec3 absN = abs(inwardN);
    vec3 blend = pow(absN, vec3(6.0));
    blend /= max(blend.x + blend.y + blend.z, 0.0001);

    float freq = 0.16;
    float gx = max(gridLine(vWorldPos.y * freq, 1.15), gridLine(vWorldPos.z * freq, 1.15));
    float gy = max(gridLine(vWorldPos.x * freq, 1.15), gridLine(vWorldPos.z * freq, 1.15));
    float gz = max(gridLine(vWorldPos.x * freq, 1.15), gridLine(vWorldPos.y * freq, 1.15));
    float baseGrid = gx * blend.x + gy * blend.y + gz * blend.z;

    float sx = max(gridLine(vWorldPos.y * freq * 2.0, 0.8), gridLine(vWorldPos.z * freq * 2.0, 0.8));
    float sy = max(gridLine(vWorldPos.x * freq * 2.0, 0.8), gridLine(vWorldPos.z * freq * 2.0, 0.8));
    float sz = max(gridLine(vWorldPos.x * freq * 2.0, 0.8), gridLine(vWorldPos.y * freq * 2.0, 0.8));
    float subGrid = (sx * blend.x + sy * blend.y + sz * blend.z) * 0.16;

    vec3 cellCoord = floor(vWorldPos * freq);
    float cellId = hash13(cellCoord);

    vec3 q = max(abs(vWorldPos) - vec3(uInnerHalf), 0.0);
    float onBevel = smoothstep(0.5, 4.5, length(q));

    // Steady dark-slate circular floor inlays on face pads (no blinking floor rings)
    float padMask = 0.0;
    vec3 ap = abs(vWorldPos);
    if (ap.x > uFaceExtent - 3.5) {
      float r = length(vWorldPos.yz);
      padMask = max(padMask, 1.0 - smoothstep(6.2, 8.2, r));
    }
    if (ap.y > uFaceExtent - 3.5) {
      float r = length(vWorldPos.xz);
      padMask = max(padMask, 1.0 - smoothstep(6.2, 8.2, r));
    }
    if (ap.z > uFaceExtent - 3.5) {
      float r = length(vWorldPos.xy);
      padMask = max(padMask, 1.0 - smoothstep(6.2, 8.2, r));
    }

    float camDist = length(cameraPosition - vWorldPos);
    float distFade = mix(1.0, 0.42, smoothstep(18.0, 105.0, camDist));

    float elev = clamp((vWorldPos.y / uFaceExtent) * 0.5 + 0.5, 0.0, 1.0);
    vec3 obsidianBase = mix(vec3(0.004, 0.012, 0.018), vec3(0.008, 0.022, 0.030), elev);
    obsidianBase *= (0.85 + 0.3 * cellId);

    float fresnel = pow(1.0 - max(dot(viewDir, inwardN), 0.0), 3.2);
    obsidianBase += vec3(0.0, 0.055, 0.068) * fresnel;

    vec3 steelTealGrid = vec3(0.18, 0.58, 0.60);
    vec3 bevelTint = vec3(0.12, 0.44, 0.56);
    vec3 padSlate = vec3(0.22, 0.48, 0.52);

    vec3 gridContrib = steelTealGrid * clamp(baseGrid + subGrid, 0.0, 1.0) * (0.30 * distFade);
    gridContrib += bevelTint * onBevel * 0.055;
    gridContrib += padSlate * padMask * 0.13;

    vec3 reflectionContrib = bikeReflections(vWorldPos, fresnel);
    vec3 color = obsidianBase + gridContrib + reflectionContrib;

    gl_FragColor = vec4(color, 1.0);
  }
`;

function roundedBoxSdf(p: THREE.Vector3): number {
  const qx = Math.abs(p.x) - CUBE_INNER_HALF;
  const qy = Math.abs(p.y) - CUBE_INNER_HALF;
  const qz = Math.abs(p.z) - CUBE_INNER_HALF;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  const oz = Math.max(qz, 0);
  const outside = Math.hypot(ox, oy, oz);
  const inside = Math.min(Math.max(qx, qy, qz), 0);
  return outside + inside - CUBE_BEVEL_R;
}

function roundedBoxOutwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
  const qx = Math.abs(p.x) - CUBE_INNER_HALF;
  const qy = Math.abs(p.y) - CUBE_INNER_HALF;
  const qz = Math.abs(p.z) - CUBE_INNER_HALF;

  if (Math.max(qx, qy, qz) > 0) {
    out.set(
      (p.x >= 0 ? 1 : -1) * Math.max(qx, 0),
      (p.y >= 0 ? 1 : -1) * Math.max(qy, 0),
      (p.z >= 0 ? 1 : -1) * Math.max(qz, 0)
    );
    if (out.lengthSq() > 1e-10) {
      return out.normalize();
    }
  }

  const ax = Math.abs(p.x);
  const ay = Math.abs(p.y);
  const az = Math.abs(p.z);
  if (ax >= ay && ax >= az) {
    return out.set(p.x >= 0 ? 1 : -1, 0, 0);
  }
  if (ay >= ax && ay >= az) {
    return out.set(0, p.y >= 0 ? 1 : -1, 0);
  }
  return out.set(0, 0, p.z >= 0 ? 1 : -1);
}

function buildRoundedCubeGeometry(): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(2, 2, 2, 36, 36, 36);
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute;

  const dir = new THREE.Vector3();
  const probe = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    dir.fromBufferAttribute(posAttr, i).normalize();
    let lo = 20;
    let hi = 64;
    for (let k = 0; k < 16; k++) {
      const mid = 0.5 * (lo + hi);
      probe.copy(dir).multiplyScalar(mid);
      if (roundedBoxSdf(probe) > 0) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    const r = 0.5 * (lo + hi) + 0.14;
    probe.copy(dir).multiplyScalar(r);
    posAttr.setXYZ(i, probe.x, probe.y, probe.z);

    roundedBoxOutwardNormal(probe, n);
    normAttr.setXYZ(i, n.x, n.y, n.z);
  }

  posAttr.needsUpdate = true;
  normAttr.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

export const HYPERCUBE_LEVEL: ArenaLevel = {
  id: 'cube',
  index: 3,
  name: 'HYPERCUBE CHAMBER',
  shortName: 'HYPERCUBE',
  subtitle: 'Quarter-pipe beveled chamber with 6 Overdrive face pads that surge speed & boost recharge',
  mechanicTag: 'FACE OVERDRIVE PADS',
  accentHex: 0x10b981,
  accentCss: '#10b981',
  radarRadius: 46,
  broadphaseRadius: 62,

  signedDistance(p: THREE.Vector3): number {
    return roundedBoxSdf(p);
  },

  inwardNormal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    return roundedBoxOutwardNormal(p, out).negate();
  },

  projectToSurface(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(p);
    if (out.lengthSq() < 1e-6) {
      return out.set(0, -CUBE_FACE_EXTENT, 0);
    }
    const inward = new THREE.Vector3();
    for (let i = 0; i < 5; i++) {
      const d = roundedBoxSdf(out);
      if (Math.abs(d) < 1e-4) break;
      this.inwardNormal(out, inward);
      out.addScaledVector(inward, d);
    }
    return out;
  },

  clampCameraPosition(camPos, focusPos, focusUp, margin = 1.25): THREE.Vector3 {
    return clampCameraInsideSurface(this, camPos, focusPos, focusUp, margin);
  },

  getAttractCamera(time: number) {
    const a = time * 0.2;
    const pos = new THREE.Vector3(
      Math.cos(a) * 19,
      Math.sin(time * 0.27) * 16,
      Math.sin(a) * 19
    );
    const lookAt = new THREE.Vector3(
      Math.cos(a + 1.1) * 14,
      Math.cos(time * 0.22) * 10,
      Math.sin(a + 1.1) * 14
    );
    return { pos, lookAt };
  },

  getSpawns(count = 4): SpawnPoint[] {
    const n = Math.max(1, Math.floor(count));
    if (n <= 4) {
      // Exact 4-fold rotational symmetry on the 4 vertical side walls (all 16.1u from face pads)
      const raw: Array<{ pos: [number, number, number]; heading: [number, number, number] }> = [
        { pos: [14, -8, CUBE_FACE_EXTENT], heading: [-0.92, 0.39, 0] },
        { pos: [CUBE_FACE_EXTENT, -8, -14], heading: [0, 0.39, 0.92] },
        { pos: [-14, -8, -CUBE_FACE_EXTENT], heading: [0.92, 0.39, 0] },
        { pos: [-CUBE_FACE_EXTENT, -8, 14], heading: [0, 0.39, -0.92] },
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

    // 24 symmetric perimeter slots distributed round-robin across all 6 interior faces (4 per face)
    const E = CUBE_FACE_EXTENT;
    const d = 15;
    const faceSlots: Array<
      Array<{ pos: [number, number, number]; heading: [number, number, number] }>
    > = [
      // +Z face
      [
        { pos: [d, -d, E], heading: [-1, 0, 0] },
        { pos: [-d, -d, E], heading: [0, 1, 0] },
        { pos: [-d, d, E], heading: [1, 0, 0] },
        { pos: [d, d, E], heading: [0, -1, 0] },
      ],
      // +X face
      [
        { pos: [E, -d, -d], heading: [0, 0, 1] },
        { pos: [E, -d, d], heading: [0, 1, 0] },
        { pos: [E, d, d], heading: [0, 0, -1] },
        { pos: [E, d, -d], heading: [0, -1, 0] },
      ],
      // -Z face
      [
        { pos: [-d, -d, -E], heading: [1, 0, 0] },
        { pos: [d, -d, -E], heading: [0, 1, 0] },
        { pos: [d, d, -E], heading: [-1, 0, 0] },
        { pos: [-d, d, -E], heading: [0, -1, 0] },
      ],
      // -X face
      [
        { pos: [-E, -d, d], heading: [0, 0, -1] },
        { pos: [-E, -d, -d], heading: [0, 1, 0] },
        { pos: [-E, d, -d], heading: [0, 0, 1] },
        { pos: [-E, d, d], heading: [0, -1, 0] },
      ],
      // -Y floor
      [
        { pos: [d, -E, d], heading: [-1, 0, 0] },
        { pos: [-d, -E, d], heading: [0, 0, -1] },
        { pos: [-d, -E, -d], heading: [1, 0, 0] },
        { pos: [d, -E, -d], heading: [0, 0, 1] },
      ],
      // +Y ceiling
      [
        { pos: [d, E, -d], heading: [-1, 0, 0] },
        { pos: [-d, E, -d], heading: [0, 0, 1] },
        { pos: [-d, E, d], heading: [1, 0, 0] },
        { pos: [d, E, d], heading: [0, 0, -1] },
      ],
    ];

    const spawns: SpawnPoint[] = [];
    for (let i = 0; i < n; i++) {
      const face = faceSlots[i % faceSlots.length];
      const sp = face[Math.floor(i / faceSlots.length) % face.length];
      const pos = this.projectToSurface(new THREE.Vector3(...sp.pos));
      const up = this.inwardNormal(pos);
      const fwd = new THREE.Vector3(...sp.heading);
      fwd.addScaledVector(up, -fwd.dot(up));
      if (fwd.lengthSq() < 1e-4) anyOrthogonalUnit(up, fwd);
      else fwd.normalize();
      spawns.push({ pos, fwd });
    }
    return spawns;
  },

  getZoneModifier(pos: THREE.Vector3) {
    const ax = Math.abs(pos.x);
    const ay = Math.abs(pos.y);
    const az = Math.abs(pos.z);

    const onPad =
      (ax > CUBE_FACE_EXTENT - 3.5 && Math.hypot(pos.y, pos.z) < PAD_RADIUS) ||
      (ay > CUBE_FACE_EXTENT - 3.5 && Math.hypot(pos.x, pos.z) < PAD_RADIUS) ||
      (az > CUBE_FACE_EXTENT - 3.5 && Math.hypot(pos.x, pos.y) < PAD_RADIUS);

    if (onPad) {
      return {
        ...DEFAULT_ZONE_MODIFIER,
        speedMultiplier: 1.22,
        boostRechargeMultiplier: 2.5,
        surgeDuration: 0.8,
        zoneLabel: 'OVERDRIVE PAD',
      };
    }

    return DEFAULT_ZONE_MODIFIER;
  },

  getRadarWireframes(): THREE.Vector3[][] {
    const lines: THREE.Vector3[][] = [];
    const e = CUBE_FACE_EXTENT - 2;

    const topLoop = [
      new THREE.Vector3(-e, e, -e),
      new THREE.Vector3(e, e, -e),
      new THREE.Vector3(e, e, e),
      new THREE.Vector3(-e, e, e),
      new THREE.Vector3(-e, e, -e),
    ];
    const botLoop = [
      new THREE.Vector3(-e, -e, -e),
      new THREE.Vector3(e, -e, -e),
      new THREE.Vector3(e, -e, e),
      new THREE.Vector3(-e, -e, e),
      new THREE.Vector3(-e, -e, -e),
    ];
    lines.push(topLoop, botLoop);

    for (const [cx, cz] of [
      [-e, -e],
      [e, -e],
      [e, e],
      [-e, e],
    ]) {
      lines.push([new THREE.Vector3(cx, -e, cz), new THREE.Vector3(cx, e, cz)]);
    }

    const pr = PAD_RADIUS;
    lines.push(
      [
        new THREE.Vector3(-pr, -CUBE_FACE_EXTENT, 0),
        new THREE.Vector3(0, -CUBE_FACE_EXTENT, -pr),
        new THREE.Vector3(pr, -CUBE_FACE_EXTENT, 0),
        new THREE.Vector3(0, -CUBE_FACE_EXTENT, pr),
        new THREE.Vector3(-pr, -CUBE_FACE_EXTENT, 0),
      ],
      [
        new THREE.Vector3(-pr, CUBE_FACE_EXTENT, 0),
        new THREE.Vector3(0, CUBE_FACE_EXTENT, -pr),
        new THREE.Vector3(pr, CUBE_FACE_EXTENT, 0),
        new THREE.Vector3(0, CUBE_FACE_EXTENT, pr),
        new THREE.Vector3(-pr, CUBE_FACE_EXTENT, 0),
      ]
    );

    return lines;
  },

  buildVisuals(): LevelVisuals {
    const group = new THREE.Group();
    const geometry = buildRoundedCubeGeometry();
    const material = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERTEX_SHADER,
      fragmentShader: CUBE_FRAGMENT_SHADER,
      side: THREE.BackSide,
      uniforms: createArenaUniforms({
        uInnerHalf: { value: CUBE_INNER_HALF },
        uBevelR: { value: CUBE_BEVEL_R },
        uFaceExtent: { value: CUBE_FACE_EXTENT },
      }),
    });

    const cubeMesh = new THREE.Mesh(geometry, material);
    cubeMesh.frustumCulled = false;
    group.add(cubeMesh);

    const disposables: Array<{ dispose: () => void }> = [geometry, material];

    // Dark metallic pad border frames (no bright neon floor rings)
    const padMat = new THREE.MeshStandardMaterial({
      color: 0x152532,
      metalness: 0.85,
      roughness: 0.35,
    });
    disposables.push(padMat);

    const padGeo = new THREE.TorusGeometry(PAD_RADIUS, 0.09, 8, 48);
    disposables.push(padGeo);

    const padPlacements: Array<{ pos: [number, number, number]; rot: [number, number, number] }> = [
      { pos: [0, -CUBE_FACE_EXTENT - 0.02, 0], rot: [Math.PI * 0.5, 0, 0] },
      { pos: [0, CUBE_FACE_EXTENT + 0.02, 0], rot: [Math.PI * 0.5, 0, 0] },
      { pos: [CUBE_FACE_EXTENT + 0.02, 0, 0], rot: [0, Math.PI * 0.5, 0] },
      { pos: [-CUBE_FACE_EXTENT - 0.02, 0, 0], rot: [0, Math.PI * 0.5, 0] },
      { pos: [0, 0, CUBE_FACE_EXTENT + 0.02], rot: [0, 0, 0] },
      { pos: [0, 0, -CUBE_FACE_EXTENT - 0.02], rot: [0, 0, 0] },
    ];
    for (const pp of padPlacements) {
      const ring = new THREE.Mesh(padGeo, padMat);
      ring.position.set(...pp.pos);
      ring.rotation.set(...pp.rot);
      group.add(ring);
    }

    const dustCount = 160;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3] = (Math.random() * 2 - 1) * (CUBE_FACE_EXTENT - 4);
      dustPos[i * 3 + 1] = (Math.random() * 2 - 1) * (CUBE_FACE_EXTENT - 4);
      dustPos[i * 3 + 2] = (Math.random() * 2 - 1) * (CUBE_FACE_EXTENT - 4);
    }
    const dust = createDustPoints(dustPos, 0x34f5c5, 0.34, 0.30);
    group.add(dust.points);
    disposables.push(dust.points.geometry, dust.material);

    return {
      group,
      update(time, beatPulse, cycles) {
        updateArenaUniforms(material.uniforms, time, beatPulse, cycles);
        dust.points.rotation.y = time * 0.015;
      },
      dispose() {
        for (const d of disposables) d.dispose();
      },
    };
  },
};
