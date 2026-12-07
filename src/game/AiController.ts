import * as THREE from 'three';
import {
  BIKE_COLLISION_RADIUS,
  BIKE_SPEED,
  BOOST_SPEED_MULTIPLIER,
  MAX_TURN_RATE,
  SELF_COLLISION_GRACE_TIME,
  WALL_HEIGHT,
} from './constants.ts';
import type { TrailSegment } from './collision.ts';
import {
  SPHERE_LEVEL,
  stepGroundedOnSurface,
  type ArenaLevel,
} from './levels/index.ts';

export interface AiCycleView {
  id: string;
  alive: boolean;
  boostActive: boolean;
  boostReady: boolean;
  boostRemaining: number;
  speedMultiplier: number;
  pos: THREE.Vector3;
  fwd: THREE.Vector3;
  up: THREE.Vector3;
  segments: readonly TrailSegment[];
}

export interface AiDecision {
  steer: number;
  boost: boolean;
}

interface AiPersonality {
  interceptWeight: number;
  escapeWeight: number;
  boostAggression: number;
  flankAngle: number;
}

interface LocalHazardSeg {
  b0: THREE.Vector3;
  b1: THREE.Vector3;
  center: THREE.Vector3;
  broadphaseR: number;
  surfaceAlt: number;
}

interface RivalThreat {
  pos: THREE.Vector3;
  fwd: THREE.Vector3;
  pred1: THREE.Vector3;
  pred2: THREE.Vector3;
}

const PERSONALITY_POOL: readonly AiPersonality[] = [
  {
    interceptWeight: 1.35,
    escapeWeight: 0.9,
    boostAggression: 1.2,
    flankAngle: 0,
  },
  {
    interceptWeight: 1.1,
    escapeWeight: 1.05,
    boostAggression: 1.1,
    flankAngle: 0.32,
  },
  {
    interceptWeight: 0.85,
    escapeWeight: 1.35,
    boostAggression: 0.9,
    flankAngle: -0.22,
  },
];

const PROFILES: Record<string, AiPersonality> = {
  'ai-orange': PERSONALITY_POOL[0],
  'ai-magenta': PERSONALITY_POOL[1],
  'ai-yellow': PERSONALITY_POOL[2],
};

function getAiPersonality(id: string): AiPersonality {
  if (PROFILES[id]) return PROFILES[id];
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return PERSONALITY_POOL[Math.abs(hash) % PERSONALITY_POOL.length];
}

const STEER_CANDIDATES = [-1.0, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1.0];
const ESCAPE_CANDIDATES = [-0.65, 0, 0.65];

const ROLLOUT_STEPS = 8;
const ROLLOUT_STEP_DT = 0.16;

const ESCAPE_STEPS = 3;
const ESCAPE_STEP_DT = 0.16;

const HAZARD_RADIUS = 2.85;
const RIVAL_AVOID_RADIUS_SQ = (BIKE_COLLISION_RADIUS * 2.5) * (BIKE_COLLISION_RADIUS * 2.5);

export class AiController {
  private readonly steerState = new Map<string, number>();
  private readonly decisionTimers = new Map<string, number>();
  private readonly cachedDecisions = new Map<string, AiDecision>();

  private readonly _tmpVec = new THREE.Vector3();
  private readonly _ab = new THREE.Vector3();
  private readonly _ap = new THREE.Vector3();
  private readonly _closest = new THREE.Vector3();

  public reset(): void {
    this.steerState.clear();
    this.decisionTimers.clear();
    this.cachedDecisions.clear();
  }

  public decide(
    self: AiCycleView,
    allCycles: readonly AiCycleView[],
    roundElapsed: number,
    dt: number,
    level: ArenaLevel = SPHERE_LEVEL
  ): AiDecision {
    if (!self.alive) {
      return { steer: 0, boost: false };
    }

    const currentSpeed = BIKE_SPEED * Math.max(1, self.speedMultiplier);
    const localSegs = this.collectLocalHazards(self, allCycles, roundElapsed, level);
    const rivalThreats = this.collectRivalThreats(self, allCycles, level);

    const immediateDanger = this.checkImmediateFront(self, currentSpeed, localSegs, rivalThreats, level);
    const timer = (this.decisionTimers.get(self.id) ?? 0) - dt;
    if (!immediateDanger && timer > 0 && this.cachedDecisions.has(self.id)) {
      this.decisionTimers.set(self.id, timer);
      const prev = this.cachedDecisions.get(self.id)!;
      return {
        steer: prev.steer,
        boost: false,
      };
    }
    this.decisionTimers.set(self.id, 0.05 + Math.random() * 0.015);

    const profile = getAiPersonality(self.id);
    const interceptTarget = this.computeInterceptTarget(self, allCycles, profile, level);

    let bestSteer = 0;
    let bestScore = -Infinity;
    let bestSafeTime = 0;

    for (const steer of STEER_CANDIDATES) {
      const sim = this.simulateTrajectory(self, steer, currentSpeed, localSegs, rivalThreats, level);

      let escapeScore = 0;
      if (sim.safeTime >= 0.65) {
        escapeScore = this.measureEscapeSpace(
          sim.endPos,
          sim.endFwd,
          currentSpeed,
          localSegs,
          rivalThreats,
          level
        );
      }

      let interceptScore = 0;
      if (interceptTarget && sim.safeTime >= 0.72) {
        const endDist = sim.endPos.distanceTo(interceptTarget);
        const midDist = sim.midPos.distanceTo(interceptTarget);
        const bestTargetDist = Math.min(endDist, midDist);
        interceptScore = Math.max(0, (55 - bestTargetDist) * 0.14) * profile.interceptWeight;
      }

      const prevSteer = this.steerState.get(self.id) ?? 0;
      const straightBonus = (1 - Math.abs(steer)) * 1.1;
      const continuityBonus = -Math.abs(steer - prevSteer) * 0.55;
      const safetyScore = sim.safeTime * 22.0 + Math.min(8, sim.minDist) * 0.8;

      const totalScore =
        safetyScore +
        escapeScore * profile.escapeWeight +
        interceptScore +
        straightBonus +
        continuityBonus;

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestSteer = steer;
        bestSafeTime = sim.safeTime;
      }
    }

    const prevSteer = this.steerState.get(self.id) ?? 0;
    const smoothAlpha = immediateDanger || bestSafeTime < 0.45 ? 0.85 : 0.62;
    const smoothedSteer = prevSteer + (bestSteer - prevSteer) * smoothAlpha;
    this.steerState.set(self.id, smoothedSteer);

    const shouldBoost = this.evaluateBoost(
      self,
      allCycles,
      profile,
      bestSteer,
      bestSafeTime,
      localSegs,
      rivalThreats,
      level
    );

    const decision: AiDecision = {
      steer: smoothedSteer,
      boost: shouldBoost,
    };
    this.cachedDecisions.set(self.id, decision);
    return decision;
  }

  private collectLocalHazards(
    self: AiCycleView,
    allCycles: readonly AiCycleView[],
    roundElapsed: number,
    level: ArenaLevel
  ): LocalHazardSeg[] {
    const broadphaseSq = level.broadphaseRadius * level.broadphaseRadius;
    const hazards: LocalHazardSeg[] = [];
    const midBase = new THREE.Vector3();

    for (const cycle of allCycles) {
      if (!cycle.alive) continue;
      const segs = cycle.segments;
      const isSelf = cycle.id === self.id;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        if (isSelf && roundElapsed - seg.createdAt < SELF_COLLISION_GRACE_TIME) {
          continue;
        }
        if (seg.center.distanceToSquared(self.pos) <= broadphaseSq) {
          midBase.addVectors(seg.b0, seg.b1).multiplyScalar(0.5);
          hazards.push({
            b0: seg.b0,
            b1: seg.b1,
            center: seg.center,
            broadphaseR: HAZARD_RADIUS + Math.sqrt(seg.radiusSq) + 12,
            surfaceAlt: Math.abs(level.signedDistance(midBase)),
          });
        }
      }
    }
    return hazards;
  }

  private collectRivalThreats(
    self: AiCycleView,
    allCycles: readonly AiCycleView[],
    level: ArenaLevel
  ): RivalThreat[] {
    const broadphaseSq = level.broadphaseRadius * level.broadphaseRadius;
    const threats: RivalThreat[] = [];
    for (const cycle of allCycles) {
      if (cycle.id === self.id || !cycle.alive) continue;
      if (cycle.pos.distanceToSquared(self.pos) > broadphaseSq) continue;

      const rivalSpeed = BIKE_SPEED * Math.max(1, cycle.speedMultiplier);
      const s1 = stepGroundedOnSurface(level, cycle.pos, cycle.fwd, 0, rivalSpeed, MAX_TURN_RATE, 0.35);
      const s2 = stepGroundedOnSurface(level, s1.pos, s1.fwd, 0, rivalSpeed, MAX_TURN_RATE, 0.35);
      threats.push({
        pos: cycle.pos,
        fwd: cycle.fwd,
        pred1: s1.pos,
        pred2: s2.pos,
      });
    }
    return threats;
  }

  private checkImmediateFront(
    self: AiCycleView,
    speed: number,
    localSegs: readonly LocalHazardSeg[],
    rivals: readonly RivalThreat[],
    level: ArenaLevel
  ): boolean {
    let p = self.pos;
    let f = self.fwd;
    for (const dtStep of [0.16, 0.14]) {
      const res = stepGroundedOnSurface(level, p, f, 0, speed, MAX_TURN_RATE, dtStep);
      p = res.pos;
      f = res.fwd;
      if (this.pointHitMinDist(p, localSegs, rivals, level) <= 0) {
        return true;
      }
    }
    return false;
  }

  private simulateTrajectory(
    self: AiCycleView,
    steer: number,
    speed: number,
    localSegs: readonly LocalHazardSeg[],
    rivals: readonly RivalThreat[],
    level: ArenaLevel,
    steps = ROLLOUT_STEPS
  ): {
    safeTime: number;
    minDist: number;
    midPos: THREE.Vector3;
    endPos: THREE.Vector3;
    endFwd: THREE.Vector3;
  } {
    let p = self.pos.clone();
    let f = self.fwd.clone();
    let midPos = p.clone();
    let safeTime = steps * ROLLOUT_STEP_DT;
    let minDist = 12;

    for (let step = 1; step <= steps; step++) {
      const stepSteer = step <= 4 ? steer : 0;
      const res = stepGroundedOnSurface(
        level,
        p,
        f,
        stepSteer,
        speed,
        MAX_TURN_RATE,
        ROLLOUT_STEP_DT
      );
      p = res.pos;
      f = res.fwd;
      if (step === 4) midPos = p.clone();

      const margin = this.pointHitMinDist(p, localSegs, rivals, level);
      if (margin < minDist) minDist = margin;

      if (margin <= 0) {
        safeTime = (step - 1) * ROLLOUT_STEP_DT;
        break;
      }
    }

    return { safeTime, minDist: Math.max(0, minDist), midPos, endPos: p, endFwd: f };
  }

  private measureEscapeSpace(
    startPos: THREE.Vector3,
    startFwd: THREE.Vector3,
    speed: number,
    localSegs: readonly LocalHazardSeg[],
    rivals: readonly RivalThreat[],
    level: ArenaLevel
  ): number {
    let totalClear = 0;
    for (const escSteer of ESCAPE_CANDIDATES) {
      let p = startPos;
      let f = startFwd;
      let clearSteps = 0;
      for (let s = 0; s < ESCAPE_STEPS; s++) {
        const res = stepGroundedOnSurface(
          level,
          p,
          f,
          escSteer,
          speed,
          MAX_TURN_RATE,
          ESCAPE_STEP_DT
        );
        p = res.pos;
        f = res.fwd;
        if (this.pointHitMinDist(p, localSegs, rivals, level) <= 0) {
          break;
        }
        clearSteps++;
      }
      totalClear += clearSteps;
    }
    return totalClear * 1.1;
  }

  private pointHitMinDist(
    point: THREE.Vector3,
    localSegs: readonly LocalHazardSeg[],
    rivals: readonly RivalThreat[],
    level: ArenaLevel
  ): number {
    let minMargin = 12;
    const pointAlt = Math.abs(level.signedDistance(point));

    for (let i = 0; i < rivals.length; i++) {
      const r = rivals[i];
      if (
        r.pos.distanceToSquared(point) < RIVAL_AVOID_RADIUS_SQ ||
        r.pred1.distanceToSquared(point) < RIVAL_AVOID_RADIUS_SQ * 0.85 ||
        r.pred2.distanceToSquared(point) < RIVAL_AVOID_RADIUS_SQ * 0.7
      ) {
        return -1;
      }
    }

    for (let i = 0; i < localSegs.length; i++) {
      const seg = localSegs[i];
      if (Math.abs(pointAlt - seg.surfaceAlt) > WALL_HEIGHT + 1.4) {
        continue;
      }
      const centerDistSq = seg.center.distanceToSquared(point);
      if (centerDistSq > seg.broadphaseR * seg.broadphaseR) {
        continue;
      }

      this._ab.subVectors(seg.b1, seg.b0);
      this._ap.subVectors(point, seg.b0);
      const abLenSq = this._ab.lengthSq();
      const t = abLenSq > 1e-6 ? Math.max(0, Math.min(1, this._ap.dot(this._ab) / abLenSq)) : 0;
      this._closest.copy(seg.b0).addScaledVector(this._ab, t);

      const margin = point.distanceTo(this._closest) - HAZARD_RADIUS;
      if (margin < minMargin) {
        minMargin = margin;
        if (minMargin <= 0) return minMargin;
      }
    }

    return minMargin;
  }

  private computeInterceptTarget(
    self: AiCycleView,
    allCycles: readonly AiCycleView[],
    profile: AiPersonality,
    level: ArenaLevel
  ): THREE.Vector3 | null {
    let nearest: AiCycleView | null = null;
    let nearestDistSq = 95 * 95;

    for (const c of allCycles) {
      if (c.id === self.id || !c.alive) continue;
      const dSq = c.pos.distanceToSquared(self.pos);
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearest = c;
      }
    }

    if (!nearest) return null;

    const rivalSpeed = BIKE_SPEED * Math.max(1, nearest.speedMultiplier);
    const leadTime = Math.min(0.95, Math.max(0.4, Math.sqrt(nearestDistSq) / (rivalSpeed * 1.5)));
    const future = stepGroundedOnSurface(
      level,
      nearest.pos,
      nearest.fwd,
      profile.flankAngle,
      rivalSpeed,
      MAX_TURN_RATE,
      leadTime
    );
    return future.pos;
  }

  private evaluateBoost(
    self: AiCycleView,
    allCycles: readonly AiCycleView[],
    profile: AiPersonality,
    bestSteer: number,
    bestSafeTime: number,
    localSegs: readonly LocalHazardSeg[],
    rivals: readonly RivalThreat[],
    level: ArenaLevel
  ): boolean {
    if (self.boostActive || !self.boostReady) {
      return false;
    }

    // Never boost unless the boosted trajectory has clear runway ahead
    const boostedSpeed = BIKE_SPEED * Math.max(1, self.speedMultiplier) * BOOST_SPEED_MULTIPLIER;
    const boostSim = this.simulateTrajectory(
      self,
      bestSteer,
      boostedSpeed,
      localSegs,
      rivals,
      level,
      6
    );
    if (boostSim.safeTime < 0.68) {
      return false;
    }

    let nearestDist = Infinity;
    let cuttingAcrossRival = false;
    let rivalChasingClose = false;

    for (const rival of allCycles) {
      if (rival.id === self.id || !rival.alive) continue;
      this._tmpVec.subVectors(self.pos, rival.pos);
      const dist = this._tmpVec.length();
      if (dist < nearestDist) nearestDist = dist;

      if (dist < 44) {
        const dirFromRival = this._tmpVec.clone().divideScalar(Math.max(0.001, dist));
        const inRivalFrontCone = dirFromRival.dot(rival.fwd);
        const dirToRival = dirFromRival.clone().negate();
        const inSelfRear = dirToRival.dot(self.fwd);

        // Crossing or surging ahead of a rival's path -> cut them off with permanent wall
        if (dist >= 12 && dist < 42 * profile.boostAggression && inRivalFrontCone > 0.25) {
          cuttingAcrossRival = true;
        }
        // Rival pursuing closely behind -> burst away with boost
        if (dist < 26 && inSelfRear < 0.2 && bestSafeTime >= 0.85) {
          rivalChasingClose = true;
        }
      }
    }

    if (cuttingAcrossRival || rivalChasingClose) {
      return true;
    }

    // Aggressive racers also boost to close distance on wide-open corridors
    if (profile.interceptWeight >= 1.1 && nearestDist < 46 && boostSim.safeTime >= 0.96) {
      return true;
    }

    return false;
  }
}
