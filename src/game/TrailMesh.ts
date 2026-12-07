import * as THREE from 'three';
import { MAX_TRAIL_POINTS, TRAIL_SAMPLE_DIST, WALL_HEIGHT } from './constants.ts';
import { buildTrailSegment, type TrailSegment } from './collision.ts';
import { anyOrthogonalUnit } from './math.ts';

// 3D volumetric light-wall cross-section: sleek beveled plasma prism so the wall
// has crisp physical thickness and a glowing top spine clearly visible even when
// viewed dead-on while driving straight.
export const WALL_TOP_HALF_WIDTH = 0.085;
export const WALL_BASE_HALF_WIDTH = 0.24;
const WALL_BASE_LIFT = 0.02;

const VERTS_PER_SLICE = 4; // 0: baseLeft, 1: topLeft, 2: topRight, 3: baseRight
const INDICES_PER_SEG = 18; // 3 quads (left, top cap, right) * 6 indices

const TRAIL_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const TRAIL_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  varying vec2 vUv;

  void main() {
    // vUv.y spans [0..1] up left flank, [1..2] across top plasma cap, [2..3] down right flank
    float h = clamp(min(vUv.y, 3.0 - vUv.y), 0.0, 1.0);
    float onTop = smoothstep(0.98, 1.02, vUv.y) * (1.0 - smoothstep(1.98, 2.02, vUv.y));
    float topCore = clamp(1.0 - abs(vUv.y - 1.5) * 2.0, 0.0, 1.0);

    // Crisp top & bottom plasma rails on flanks
    float topEdge = smoothstep(0.84, 1.0, h);
    float bottomEdge = 1.0 - smoothstep(0.0, 0.16, h);
    float edgeBoost = max(topEdge, bottomEdge);

    // Holographic vertical energy ribs + subtle horizontal scan bands
    float rib = 0.80 + 0.20 * sin(vUv.x * 2.8 - uTime * 9.0);
    float hBand = 0.90 + 0.10 * sin(h * 28.0 + uTime * 4.0);
    float lattice = smoothstep(0.84, 0.98, abs(sin(vUv.x * 1.4))) * 0.30;

    float flankAlpha = mix(0.38, 0.92, clamp(edgeBoost + lattice * 0.45, 0.0, 1.0));
    float topAlpha = mix(0.86, 1.0, topCore);
    float bodyAlpha = mix(flankAlpha, topAlpha, onTop) * uOpacity;

    // Saturated neon body + white-hot core along top rail, top spine, and bottom edges
    vec3 railColor = mix(uColor, vec3(1.0), 0.58);
    vec3 topSpineColor = mix(uColor * 1.1, vec3(1.0), 0.45 + 0.35 * topCore);
    vec3 flankColor = mix(uColor * 0.96 + uColor * lattice * 0.55, railColor, edgeBoost);
    vec3 coreColor = mix(flankColor, topSpineColor, onTop);

    // Streaming energy pulse along the top spine makes extrusion unmistakable when going straight
    float topPulse = 0.88 + 0.16 * sin(vUv.x * 3.4 - uTime * 11.0);
    float energyMod = mix(rib * hBand, topPulse, onTop);

    gl_FragColor = vec4(coreColor * energyMod, bodyAlpha);
  }
`;

export class TrailMesh {
  public readonly mesh: THREE.Mesh;
  public readonly segments: TrailSegment[] = [];

  private readonly positions = new Float32Array(MAX_TRAIL_POINTS * VERTS_PER_SLICE * 3);
  private readonly uvs = new Float32Array(MAX_TRAIL_POINTS * VERTS_PER_SLICE * 2);
  private readonly indices = new Uint32Array((MAX_TRAIL_POINTS - 1) * INDICES_PER_SEG);
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;

  private sliceCount = 0;
  private indexCount = 0;
  private activeRibbon = false;
  private liveSliceIndex = -1;
  private ribbonStartSliceIndex = -1;
  private ribbonStartNeedsSide = false;
  private hasLiveSegment = false;
  private totalArcLength = 0;
  private lastSampleBase = new THREE.Vector3();
  private lastSampleTop = new THREE.Vector3();
  private lastSideDir = new THREE.Vector3(1, 0, 0);
  private readonly _tangent = new THREE.Vector3();
  private readonly _side = new THREE.Vector3();
  private fadeTimer = -1;

  constructor(colorHex: number) {
    this.geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const uvAttr = new THREE.BufferAttribute(this.uvs, 2);
    uvAttr.setUsage(THREE.DynamicDrawUsage);
    const indexAttr = new THREE.BufferAttribute(this.indices, 1);
    indexAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute('position', posAttr);
    this.geometry.setAttribute('uv', uvAttr);
    this.geometry.setIndex(indexAttr);
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.ShaderMaterial({
      vertexShader: TRAIL_VERTEX_SHADER,
      fragmentShader: TRAIL_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(colorHex) },
        uOpacity: { value: 1.0 },
        uTime: { value: 0 },
      },
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
  }

  public isRibbonActive(): boolean {
    return this.activeRibbon;
  }

  public reset(): void {
    this.sliceCount = 0;
    this.indexCount = 0;
    this.activeRibbon = false;
    this.liveSliceIndex = -1;
    this.ribbonStartSliceIndex = -1;
    this.ribbonStartNeedsSide = false;
    this.hasLiveSegment = false;
    this.totalArcLength = 0;
    this.segments.length = 0;
    this.fadeTimer = -1;
    this.material.uniforms.uOpacity.value = 1.0;
    this.mesh.visible = true;
    this.geometry.setDrawRange(0, 0);
  }

  /**
   * Starts a new disconnected light-wall ribbon at `basePos`.
   */
  public beginRibbon(
    basePos: THREE.Vector3,
    upDir: THREE.Vector3,
    forwardDir?: THREE.Vector3
  ): void {
    if (this.activeRibbon || this.sliceCount >= MAX_TRAIL_POINTS - 2) {
      return;
    }

    const hasExplicitSide = this.resolveSideDir(basePos, upDir, forwardDir, this._side);
    this.lastSideDir.copy(this._side);

    this.activeRibbon = true;
    const p0 = this.sliceCount++;
    this.ribbonStartSliceIndex = p0;
    this.ribbonStartNeedsSide = !hasExplicitSide;
    this.writeSlice(p0, basePos, upDir, this._side, this.totalArcLength);
    this.lastSampleBase.copy(basePos);
    this.lastSampleTop.copy(basePos).addScaledVector(upDir, WALL_HEIGHT);

    this.liveSliceIndex = this.sliceCount++;
    this.writeSlice(this.liveSliceIndex, basePos, upDir, this._side, this.totalArcLength);
    this.writeSegmentIndices(this.indexCount, p0, this.liveSliceIndex);
    this.hasLiveSegment = true;
    this.geometry.setDrawRange(0, this.indexCount + INDICES_PER_SEG);
  }

  /**
   * Moves only the live emitter cross-section flush to the bike's tail without
   * committing a new collision segment (used between authoritative multiplayer snapshots).
   */
  public updateLiveTip(
    basePos: THREE.Vector3,
    upDir: THREE.Vector3,
    forwardDir?: THREE.Vector3
  ): void {
    if (!this.activeRibbon || !this.hasLiveSegment || this.liveSliceIndex < 0) {
      return;
    }
    if (this.resolveSideDir(basePos, upDir, forwardDir, this._side)) {
      this.lastSideDir.copy(this._side);
    }
    const dist = this.lastSampleBase.distanceTo(basePos);
    this.writeSlice(
      this.liveSliceIndex,
      basePos,
      upDir,
      this.lastSideDir,
      this.totalArcLength + dist
    );
    this.geometry.setDrawRange(0, this.indexCount + INDICES_PER_SEG);
  }

  /**
   * Appends trail geometry continuously in both grounded AND airborne states,
   * keeping a dedicated live cross-section locked flush to the bike's rear emitter.
   */
  public appendPoint(
    basePos: THREE.Vector3,
    upDir: THREE.Vector3,
    createdAt = 0,
    forwardDir?: THREE.Vector3
  ): void {
    if (!this.activeRibbon) {
      this.beginRibbon(basePos, upDir, forwardDir);
      return;
    }

    const resolved = this.resolveSideDir(basePos, upDir, forwardDir, this._side);
    if (resolved) {
      this.lastSideDir.copy(this._side);
      if (this.ribbonStartNeedsSide && this.ribbonStartSliceIndex >= 0) {
        this.writeSlice(
          this.ribbonStartSliceIndex,
          this.lastSampleBase,
          upDir,
          this._side,
          this.totalArcLength
        );
        this.ribbonStartNeedsSide = false;
      }
    }

    const dist = this.lastSampleBase.distanceTo(basePos);
    if (dist >= TRAIL_SAMPLE_DIST && this.hasLiveSegment) {
      this.totalArcLength += dist;
      this.writeSlice(this.liveSliceIndex, basePos, upDir, this.lastSideDir, this.totalArcLength);

      const prevBase = this.lastSampleBase.clone();
      const prevTop = this.lastSampleTop.clone();
      const newTop = basePos.clone().addScaledVector(upDir, WALL_HEIGHT);

      this.segments.push(buildTrailSegment(prevBase, basePos, prevTop, newTop, createdAt));
      this.indexCount += INDICES_PER_SEG;
      this.lastSampleBase.copy(basePos);
      this.lastSampleTop.copy(newTop);
      this.ribbonStartNeedsSide = false;

      if (this.sliceCount < MAX_TRAIL_POINTS) {
        const prevSlice = this.liveSliceIndex;
        this.liveSliceIndex = this.sliceCount++;
        this.writeSlice(
          this.liveSliceIndex,
          basePos,
          upDir,
          this.lastSideDir,
          this.totalArcLength
        );
        this.writeSegmentIndices(this.indexCount, prevSlice, this.liveSliceIndex);
        this.hasLiveSegment = true;
      } else {
        this.activeRibbon = false;
        this.liveSliceIndex = -1;
        this.hasLiveSegment = false;
      }
    } else if (this.hasLiveSegment) {
      this.writeSlice(
        this.liveSliceIndex,
        basePos,
        upDir,
        this.lastSideDir,
        this.totalArcLength + dist
      );
    }

    this.geometry.setDrawRange(
      0,
      this.hasLiveSegment ? this.indexCount + INDICES_PER_SEG : this.indexCount
    );
  }

  /**
   * Terminates the active ribbon cleanly without connecting to any future ribbon.
   */
  public endRibbon(
    basePos?: THREE.Vector3,
    upDir?: THREE.Vector3,
    createdAt = 0,
    forwardDir?: THREE.Vector3
  ): void {
    if (!this.activeRibbon) return;

    if (this.hasLiveSegment && basePos && upDir) {
      const dist = this.lastSampleBase.distanceTo(basePos);
      if (dist >= 0.15) {
        if (this.resolveSideDir(basePos, upDir, forwardDir, this._side)) {
          this.lastSideDir.copy(this._side);
        }
        this.totalArcLength += dist;
        this.writeSlice(
          this.liveSliceIndex,
          basePos,
          upDir,
          this.lastSideDir,
          this.totalArcLength
        );
        const newTop = basePos.clone().addScaledVector(upDir, WALL_HEIGHT);
        this.segments.push(
          buildTrailSegment(
            this.lastSampleBase.clone(),
            basePos,
            this.lastSampleTop.clone(),
            newTop,
            createdAt
          )
        );
        this.indexCount += INDICES_PER_SEG;
      }
    }

    this.activeRibbon = false;
    this.liveSliceIndex = -1;
    this.ribbonStartSliceIndex = -1;
    this.ribbonStartNeedsSide = false;
    this.hasLiveSegment = false;
    this.geometry.setDrawRange(0, this.indexCount);
  }

  public startDerezFade(): void {
    this.fadeTimer = 0;
    this.segments.length = 0;
  }

  public update(time: number, dt: number): void {
    this.material.uniforms.uTime.value = time;
    if (this.fadeTimer >= 0) {
      this.fadeTimer += dt;
      const alpha = Math.max(0, 1 - this.fadeTimer / 0.75);
      this.material.uniforms.uOpacity.value = alpha;
      if (alpha <= 0.01) {
        this.mesh.visible = false;
      }
    }
  }

  private resolveSideDir(
    basePos: THREE.Vector3,
    upDir: THREE.Vector3,
    forwardDir: THREE.Vector3 | undefined,
    out: THREE.Vector3
  ): boolean {
    if (forwardDir && forwardDir.lengthSq() > 1e-6) {
      this._tangent.copy(forwardDir).addScaledVector(upDir, -forwardDir.dot(upDir));
      if (this._tangent.lengthSq() > 1e-6) {
        this._tangent.normalize();
        out.crossVectors(this._tangent, upDir).normalize();
        return true;
      }
    }

    if (this.activeRibbon) {
      this._tangent.subVectors(basePos, this.lastSampleBase);
      this._tangent.addScaledVector(upDir, -this._tangent.dot(upDir));
      if (this._tangent.lengthSq() > 1e-6) {
        this._tangent.normalize();
        out.crossVectors(this._tangent, upDir).normalize();
        return true;
      }
    }

    // Fallback orthogonal vector aligned to `upDir`
    out.copy(this.lastSideDir).addScaledVector(upDir, -this.lastSideDir.dot(upDir));
    if (out.lengthSq() > 1e-6) {
      out.normalize();
    } else {
      anyOrthogonalUnit(upDir, out);
    }
    return false;
  }

  private writeSegmentIndices(indexOffset: number, sliceA: number, sliceB: number): void {
    let ptr = indexOffset;
    const baseA = sliceA * VERTS_PER_SLICE;
    const baseB = sliceB * VERTS_PER_SLICE;

    // 3 outward-wound quads: left flank (0->1), top plasma cap (1->2), right flank (2->3)
    for (let k = 0; k < 3; k++) {
      const a0 = baseA + k;
      const a1 = baseA + k + 1;
      const b0 = baseB + k;
      const b1 = baseB + k + 1;

      this.indices[ptr++] = a0;
      this.indices[ptr++] = a1;
      this.indices[ptr++] = b1;
      this.indices[ptr++] = a0;
      this.indices[ptr++] = b1;
      this.indices[ptr++] = b0;
    }

    const indexAttr = this.geometry.getIndex() as THREE.BufferAttribute;
    indexAttr.needsUpdate = true;
  }

  private writeSlice(
    sliceIndex: number,
    basePos: THREE.Vector3,
    upDir: THREE.Vector3,
    sideDir: THREE.Vector3,
    uCoord: number
  ): void {
    const v0 = sliceIndex * VERTS_PER_SLICE;
    const bx = basePos.x + upDir.x * WALL_BASE_LIFT;
    const by = basePos.y + upDir.y * WALL_BASE_LIFT;
    const bz = basePos.z + upDir.z * WALL_BASE_LIFT;

    const tx = basePos.x + upDir.x * WALL_HEIGHT;
    const ty = basePos.y + upDir.y * WALL_HEIGHT;
    const tz = basePos.z + upDir.z * WALL_HEIGHT;

    const sbx = sideDir.x * WALL_BASE_HALF_WIDTH;
    const sby = sideDir.y * WALL_BASE_HALF_WIDTH;
    const sbz = sideDir.z * WALL_BASE_HALF_WIDTH;

    const stx = sideDir.x * WALL_TOP_HALF_WIDTH;
    const sty = sideDir.y * WALL_TOP_HALF_WIDTH;
    const stz = sideDir.z * WALL_TOP_HALF_WIDTH;

    // 0: baseLeft
    this.positions[v0 * 3] = bx - sbx;
    this.positions[v0 * 3 + 1] = by - sby;
    this.positions[v0 * 3 + 2] = bz - sbz;
    this.uvs[v0 * 2] = uCoord;
    this.uvs[v0 * 2 + 1] = 0;

    // 1: topLeft
    const v1 = v0 + 1;
    this.positions[v1 * 3] = tx - stx;
    this.positions[v1 * 3 + 1] = ty - sty;
    this.positions[v1 * 3 + 2] = tz - stz;
    this.uvs[v1 * 2] = uCoord;
    this.uvs[v1 * 2 + 1] = 1;

    // 2: topRight
    const v2 = v0 + 2;
    this.positions[v2 * 3] = tx + stx;
    this.positions[v2 * 3 + 1] = ty + sty;
    this.positions[v2 * 3 + 2] = tz + stz;
    this.uvs[v2 * 2] = uCoord;
    this.uvs[v2 * 2 + 1] = 2;

    // 3: baseRight
    const v3 = v0 + 3;
    this.positions[v3 * 3] = bx + sbx;
    this.positions[v3 * 3 + 1] = by + sby;
    this.positions[v3 * 3 + 2] = bz + sbz;
    this.uvs[v3 * 2] = uCoord;
    this.uvs[v3 * 2 + 1] = 3;

    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const uvAttr = this.geometry.getAttribute('uv') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
