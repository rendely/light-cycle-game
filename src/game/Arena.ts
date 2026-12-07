import * as THREE from 'three';
import {
  SPHERE_LEVEL,
  type ArenaCycleRenderData,
  type ArenaLevel,
  type LevelVisuals,
} from './levels/index.ts';

export class Arena {
  public readonly group = new THREE.Group();
  private activeLevel: ArenaLevel | null = null;
  private visuals: LevelVisuals | null = null;

  constructor(initialLevel: ArenaLevel = SPHERE_LEVEL) {
    this.setLevel(initialLevel);
  }

  public setLevel(level: ArenaLevel): void {
    if (this.activeLevel?.id === level.id && this.visuals) {
      return;
    }

    if (this.visuals) {
      this.group.remove(this.visuals.group);
      this.visuals.dispose();
      this.visuals = null;
    }

    this.activeLevel = level;
    this.visuals = level.buildVisuals();
    this.group.add(this.visuals.group);
  }

  public getLevel(): ArenaLevel {
    return this.activeLevel ?? SPHERE_LEVEL;
  }

  public update(
    time: number,
    beatPulse: number,
    cycles: ReadonlyArray<ArenaCycleRenderData>
  ): void {
    this.visuals?.update(time, beatPulse, cycles);
  }

  public dispose(): void {
    if (this.visuals) {
      this.group.remove(this.visuals.group);
      this.visuals.dispose();
      this.visuals = null;
    }
  }
}
