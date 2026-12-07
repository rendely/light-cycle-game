import * as THREE from 'three';

export type LevelId = 'sphere' | 'cylinder' | 'torus' | 'cube' | 'trefoil' | 'nexus';

export interface ZoneModifier {
  speedMultiplier: number;
  boostRechargeMultiplier: number;
  surgeDuration: number;
  zoneLabel: string | null;
}

export const DEFAULT_ZONE_MODIFIER: ZoneModifier = {
  speedMultiplier: 1,
  boostRechargeMultiplier: 1,
  surgeDuration: 0,
  zoneLabel: null,
};

export interface SpawnPoint {
  pos: THREE.Vector3;
  fwd: THREE.Vector3;
}

export interface ArenaCycleRenderData {
  pos: THREE.Vector3;
  fwd: THREE.Vector3;
  colorHex: number;
  alive: boolean;
}

export interface LevelVisuals {
  group: THREE.Group;
  update(time: number, beatPulse: number, cycles: ReadonlyArray<ArenaCycleRenderData>): void;
  dispose(): void;
}

export interface GroundedStepResult {
  pos: THREE.Vector3;
  fwd: THREE.Vector3;
  up: THREE.Vector3;
  right: THREE.Vector3;
}

export interface AttractCameraPose {
  pos: THREE.Vector3;
  lookAt: THREE.Vector3;
  up?: THREE.Vector3;
}

export interface ArenaLevel {
  readonly id: LevelId;
  readonly index: number;
  readonly name: string;
  readonly shortName: string;
  readonly subtitle: string;
  readonly mechanicTag: string;
  readonly accentHex: number;
  readonly accentCss: string;
  readonly radarRadius: number;
  readonly broadphaseRadius: number;

  signedDistance(p: THREE.Vector3): number;
  inwardNormal(p: THREE.Vector3, out?: THREE.Vector3): THREE.Vector3;
  projectToSurface(p: THREE.Vector3, out?: THREE.Vector3): THREE.Vector3;

  stepGrounded?(
    pos: THREE.Vector3,
    fwd: THREE.Vector3,
    steerInput: number,
    speed: number,
    maxTurnRate: number,
    dt: number
  ): GroundedStepResult;

  clampCameraPosition(
    camPos: THREE.Vector3,
    focusPos: THREE.Vector3,
    focusUp: THREE.Vector3,
    margin?: number
  ): THREE.Vector3;

  getAttractCamera(time: number): AttractCameraPose;
  getSpawns(count?: number): SpawnPoint[];
  getZoneModifier(pos: THREE.Vector3, fwd: THREE.Vector3): ZoneModifier;
  getRadarWireframes(): THREE.Vector3[][];
  buildVisuals(): LevelVisuals;
}
