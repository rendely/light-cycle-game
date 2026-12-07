import * as THREE from 'three';
import { MAX_TRAIL_POINTS, TRAIL_SAMPLE_DIST, WALL_HEIGHT } from '../constants.ts';
import { buildTrailSegment, type TrailSegment } from '../collision.ts';
import { round3 } from '../net/protocol.ts';

/**
 * DOM-free headless light-wall trail tracker for the authoritative server simulation.
 * Generates identical collision quads to TrailMesh and buffers compact point deltas
 * for network streaming and late-joining spectator sync.
 */
export class SimTrail {
  public readonly segments: TrailSegment[] = [];

  private readonly lastBase = new THREE.Vector3();
  private readonly lastTop = new THREE.Vector3();
  private readonly _top = new THREE.Vector3();
  private active = false;
  private pointCount = 0;

  /** Full flat history: [bx, by, bz, ux, uy, uz, ...] for late-joining spectators */
  private readonly history: number[] = [];
  /** Unsent flat delta points appended since last flushDelta() */
  private readonly pendingDelta: number[] = [];

  public reset(): void {
    this.segments.length = 0;
    this.history.length = 0;
    this.pendingDelta.length = 0;
    this.active = false;
    this.pointCount = 0;
  }

  public beginRibbon(basePos: THREE.Vector3, up: THREE.Vector3): void {
    this.lastBase.copy(basePos);
    this.lastTop.copy(basePos).addScaledVector(up, WALL_HEIGHT);
    this.active = true;
    this.pointCount = 1;
    this.pushNetPoint(basePos, up);
  }

  public appendPoint(
    basePos: THREE.Vector3,
    up: THREE.Vector3,
    createdAt: number
  ): TrailSegment | null {
    if (!this.active) {
      this.beginRibbon(basePos, up);
      return null;
    }

    if (this.pointCount >= MAX_TRAIL_POINTS - 1) {
      return null;
    }

    const dist = basePos.distanceTo(this.lastBase);
    if (dist < TRAIL_SAMPLE_DIST) {
      return null;
    }

    this._top.copy(basePos).addScaledVector(up, WALL_HEIGHT);
    const seg = buildTrailSegment(this.lastBase, basePos, this.lastTop, this._top, createdAt);
    this.segments.push(seg);

    this.lastBase.copy(basePos);
    this.lastTop.copy(this._top);
    this.pointCount += 1;
    this.pushNetPoint(basePos, up);

    return seg;
  }

  public flushDelta(): number[] | null {
    if (this.pendingDelta.length === 0) return null;
    const out = this.pendingDelta.slice();
    this.pendingDelta.length = 0;
    return out;
  }

  public getFullHistory(): number[] {
    return this.history.slice();
  }

  private pushNetPoint(basePos: THREE.Vector3, up: THREE.Vector3): void {
    const bx = round3(basePos.x);
    const by = round3(basePos.y);
    const bz = round3(basePos.z);
    const ux = round3(up.x);
    const uy = round3(up.y);
    const uz = round3(up.z);
    this.history.push(bx, by, bz, ux, uy, uz);
    this.pendingDelta.push(bx, by, bz, ux, uy, uz);
  }
}
