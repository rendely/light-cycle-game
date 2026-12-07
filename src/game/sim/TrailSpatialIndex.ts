import * as THREE from 'three';
import type { TrailSegment } from '../collision.ts';

export interface IndexedSegment {
  ownerId: string;
  seg: TrailSegment;
}

/**
 * Lightweight 3D uniform spatial hash grid for fast trail-wall collision broadphase
 * with up to 20 simultaneous cycles and thousands of permanent light-wall segments.
 */
export class TrailSpatialIndex {
  private readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<string, IndexedSegment[]>();

  constructor(cellSize = 4.0) {
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
  }

  public clear(): void {
    this.cells.clear();
  }

  public insert(ownerId: string, seg: TrailSegment): void {
    const pad = 0.25;
    const minX = Math.floor((Math.min(seg.b0.x, seg.b1.x, seg.t0.x, seg.t1.x) - pad) * this.invCellSize);
    const maxX = Math.floor((Math.max(seg.b0.x, seg.b1.x, seg.t0.x, seg.t1.x) + pad) * this.invCellSize);
    const minY = Math.floor((Math.min(seg.b0.y, seg.b1.y, seg.t0.y, seg.t1.y) - pad) * this.invCellSize);
    const maxY = Math.floor((Math.max(seg.b0.y, seg.b1.y, seg.t0.y, seg.t1.y) + pad) * this.invCellSize);
    const minZ = Math.floor((Math.min(seg.b0.z, seg.b1.z, seg.t0.z, seg.t1.z) - pad) * this.invCellSize);
    const maxZ = Math.floor((Math.max(seg.b0.z, seg.b1.z, seg.t0.z, seg.t1.z) + pad) * this.invCellSize);

    const entry: IndexedSegment = { ownerId, seg };
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const key = `${x},${y},${z}`;
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = [];
            this.cells.set(key, bucket);
          }
          bucket.push(entry);
        }
      }
    }
  }

  public querySwept(
    prevPos: THREE.Vector3,
    currPos: THREE.Vector3,
    margin: number,
    out: IndexedSegment[],
    seen: Set<TrailSegment>
  ): void {
    out.length = 0;
    seen.clear();

    const minX = Math.floor((Math.min(prevPos.x, currPos.x) - margin) * this.invCellSize);
    const maxX = Math.floor((Math.max(prevPos.x, currPos.x) + margin) * this.invCellSize);
    const minY = Math.floor((Math.min(prevPos.y, currPos.y) - margin) * this.invCellSize);
    const maxY = Math.floor((Math.max(prevPos.y, currPos.y) + margin) * this.invCellSize);
    const minZ = Math.floor((Math.min(prevPos.z, currPos.z) - margin) * this.invCellSize);
    const maxZ = Math.floor((Math.max(prevPos.z, currPos.z) + margin) * this.invCellSize);

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const bucket = this.cells.get(`${x},${y},${z}`);
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const item = bucket[i];
            if (!seen.has(item.seg)) {
              seen.add(item.seg);
              out.push(item);
            }
          }
        }
      }
    }
  }

  public getCellSize(): number {
    return this.cellSize;
  }
}
