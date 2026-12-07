import { CYLINDER_LEVEL } from './CylinderLevel.ts';
import { HYPERCUBE_LEVEL } from './HypercubeLevel.ts';
import { NEXUS_LEVEL } from './NexusLevel.ts';
import { SPHERE_LEVEL } from './SphereLevel.ts';
import { TORUS_LEVEL } from './TorusLevel.ts';
import { TREFOIL_LEVEL } from './TrefoilLevel.ts';
import type { ArenaLevel, LevelId } from './types.ts';

export const LEVELS: readonly ArenaLevel[] = [
  SPHERE_LEVEL,
  CYLINDER_LEVEL,
  TORUS_LEVEL,
  HYPERCUBE_LEVEL,
  TREFOIL_LEVEL,
  NEXUS_LEVEL,
] as const;

export function getLevelForRound(round: number, startOffset = 0): ArenaLevel {
  const safeRound = Math.max(1, Math.floor(round));
  const idx = (((safeRound - 1 + startOffset) % LEVELS.length) + LEVELS.length) % LEVELS.length;
  return LEVELS[idx];
}

export function getLevelById(id: LevelId): ArenaLevel {
  return LEVELS.find((lvl) => lvl.id === id) ?? LEVELS[0];
}

export * from './types.ts';
export * from './surfaceMath.ts';
export { SPHERE_LEVEL } from './SphereLevel.ts';
export { CYLINDER_LEVEL, CYLINDER_RADIUS, CYLINDER_HALF_LEN } from './CylinderLevel.ts';
export { TORUS_LEVEL, TORUS_MAJOR_R, TORUS_MINOR_R } from './TorusLevel.ts';
export { HYPERCUBE_LEVEL, CUBE_INNER_HALF, CUBE_BEVEL_R, CUBE_FACE_EXTENT } from './HypercubeLevel.ts';
export { TREFOIL_LEVEL, TREFOIL_SCALE, TREFOIL_Y_MULT, TREFOIL_TUBE_R } from './TrefoilLevel.ts';
export { NEXUS_LEVEL, nexusSdf, nexusInwardNormal } from './NexusLevel.ts';
