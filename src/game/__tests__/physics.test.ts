import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ARENA_RADIUS,
  BIKE_SPEED,
  BOOST_COOLDOWN_SEC,
  BOOST_DURATION_SEC,
  BOOST_SPEED_MULTIPLIER,
  BOOST_START_LOCK_SEC,
  HIT_RADIUS,
  MAX_TURN_RATE,
  ROUND_COUNTDOWN_SEC,
  WALL_HEIGHT,
} from '../constants.ts';
import { buildTrailSegment, cyclesCollide, segmentHitsTrailQuad } from '../collision.ts';
import {
  canActivateBoost,
  createInitialBoostState,
  stepBoostState,
  stepGroundedOnSphere,
  tryActivateBoost,
} from '../math.ts';
import { TrailMesh, WALL_BASE_HALF_WIDTH, WALL_TOP_HALF_WIDTH } from '../TrailMesh.ts';
import { AiController, type AiCycleView } from '../AiController.ts';

describe('Spherical Light Cycle Physics', () => {
  it('maintains sphere radius and tangent orthogonality across poles', () => {
    let pos = new THREE.Vector3(0, -ARENA_RADIUS, 0);
    let fwd = new THREE.Vector3(0, 0, -1);

    const totalTime = (2 * Math.PI * ARENA_RADIUS) / BIKE_SPEED + 0.5;
    const dt = 1 / 120;
    const steps = Math.ceil(totalTime / dt);
    let sawPositiveY = false;

    for (let i = 0; i < steps; i++) {
      const res = stepGroundedOnSphere(pos, fwd, 0, BIKE_SPEED, MAX_TURN_RATE, ARENA_RADIUS, dt);
      pos = res.pos;
      fwd = res.fwd;
      if (pos.y > ARENA_RADIUS * 0.95) sawPositiveY = true;
      expect(pos.length()).toBeCloseTo(ARENA_RADIUS, 4);
      expect(Math.abs(fwd.dot(res.up))).toBeLessThan(1e-5);
      expect(fwd.length()).toBeCloseTo(1, 5);
    }

    expect(sawPositiveY).toBe(true);
  });

  it('steers right with +1 and left with -1 in local tangent space', () => {
    const startPos = new THREE.Vector3(0, -ARENA_RADIUS, 0);
    const startFwd = new THREE.Vector3(0, 0, -1);

    const rightTurn = stepGroundedOnSphere(
      startPos,
      startFwd,
      1,
      BIKE_SPEED,
      MAX_TURN_RATE,
      ARENA_RADIUS,
      0.2
    );
    expect(rightTurn.fwd.x).toBeGreaterThan(0.2);

    const leftTurn = stepGroundedOnSphere(
      startPos,
      startFwd,
      -1,
      BIKE_SPEED,
      MAX_TURN_RATE,
      ARENA_RADIUS,
      0.2
    );
    expect(leftTurn.fwd.x).toBeLessThan(-0.2);
  });
});

describe('3D Ribbon Collision & Permanent TrailMesh', () => {
  it('detects grounded collisions and matches visual bike silhouette', () => {
    const up = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3(0, 0, -1);

    const parallelWall = buildTrailSegment(
      new THREE.Vector3(0, -ARENA_RADIUS, 0),
      new THREE.Vector3(0, -ARENA_RADIUS, -12),
      new THREE.Vector3(0, -ARENA_RADIUS + WALL_HEIGHT, 0),
      new THREE.Vector3(0, -ARENA_RADIUS + WALL_HEIGHT, -12)
    );

    expect(
      segmentHitsTrailQuad(
        new THREE.Vector3(0.45, -ARENA_RADIUS, -4),
        new THREE.Vector3(0.45, -ARENA_RADIUS, -6),
        up,
        parallelWall,
        HIT_RADIUS,
        fwd
      )
    ).toBe(false);

    expect(
      segmentHitsTrailQuad(
        new THREE.Vector3(0.25, -ARENA_RADIUS, -4),
        new THREE.Vector3(0.25, -ARENA_RADIUS, -6),
        up,
        parallelWall,
        HIT_RADIUS,
        fwd
      )
    ).toBe(true);

    const noseWall = buildTrailSegment(
      new THREE.Vector3(-4, -ARENA_RADIUS, -1.0),
      new THREE.Vector3(4, -ARENA_RADIUS, -1.0),
      new THREE.Vector3(-4, -ARENA_RADIUS + WALL_HEIGHT, -1.0),
      new THREE.Vector3(4, -ARENA_RADIUS + WALL_HEIGHT, -1.0)
    );
    expect(
      segmentHitsTrailQuad(
        new THREE.Vector3(0, -ARENA_RADIUS, 0),
        new THREE.Vector3(0, -ARENA_RADIUS, 0),
        up,
        noseWall,
        HIT_RADIUS,
        fwd
      )
    ).toBe(true);

    const tailWall = buildTrailSegment(
      new THREE.Vector3(-4, -ARENA_RADIUS, 1.0),
      new THREE.Vector3(4, -ARENA_RADIUS, 1.0),
      new THREE.Vector3(-4, -ARENA_RADIUS + WALL_HEIGHT, 1.0),
      new THREE.Vector3(4, -ARENA_RADIUS + WALL_HEIGHT, 1.0)
    );
    expect(
      segmentHitsTrailQuad(
        new THREE.Vector3(0, -ARENA_RADIUS, 0),
        new THREE.Vector3(0, -ARENA_RADIUS, 0),
        up,
        tailWall,
        HIT_RADIUS,
        fwd
      )
    ).toBe(false);
  });

  it('continuously extrudes a permanent ribbon when active and clears on derez', () => {
    const trail = new TrailMesh(0x00f0ff);
    trail.reset();
    const up = new THREE.Vector3(0, 1, 0);
    const fwdEast = new THREE.Vector3(1, 0, 0);

    trail.beginRibbon(new THREE.Vector3(0, -ARENA_RADIUS, 0), up);
    trail.appendPoint(new THREE.Vector3(0, -ARENA_RADIUS, -3), up, 0.1);
    trail.appendPoint(new THREE.Vector3(0, -ARENA_RADIUS, -6), up, 0.2);
    expect(trail.isRibbonActive()).toBe(true);
    expect(trail.segments.length).toBeGreaterThan(0);

    trail.startDerezFade();
    expect(trail.segments.length).toBe(0);
    const hitAfterDerez = trail.segments.some((seg) =>
      segmentHitsTrailQuad(
        new THREE.Vector3(-1, -ARENA_RADIUS, -3),
        new THREE.Vector3(1, -ARENA_RADIUS, -3),
        up,
        seg,
        HIT_RADIUS,
        fwdEast
      )
    );
    expect(hitAfterDerez).toBe(false);
    trail.dispose();
  });

  it('extrudes a 3D volumetric wall with top cap and outward-facing flanks visible straight-on', () => {
    const trail = new TrailMesh(0x00f0ff);
    trail.reset();
    const up = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3(0, 0, -1);

    trail.beginRibbon(new THREE.Vector3(0, -ARENA_RADIUS, 0), up, fwd);
    trail.appendPoint(new THREE.Vector3(0, -ARENA_RADIUS, -2), up, 0.1, fwd);

    const posAttr = trail.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const indexAttr = trail.mesh.geometry.getIndex() as THREE.BufferAttribute;

    // Slice 0 has 4 vertices: baseLeft, topLeft, topRight, baseRight
    const bL = new THREE.Vector3().fromBufferAttribute(posAttr, 0);
    const tL = new THREE.Vector3().fromBufferAttribute(posAttr, 1);
    const tR = new THREE.Vector3().fromBufferAttribute(posAttr, 2);
    const bR = new THREE.Vector3().fromBufferAttribute(posAttr, 3);

    expect(bR.x - bL.x).toBeCloseTo(WALL_BASE_HALF_WIDTH * 2, 4);
    expect(tR.x - tL.x).toBeCloseTo(WALL_TOP_HALF_WIDTH * 2, 4);
    expect(tL.y - (-ARENA_RADIUS)).toBeCloseTo(WALL_HEIGHT, 4);
    expect(tR.y - (-ARENA_RADIUS)).toBeCloseTo(WALL_HEIGHT, 4);

    // Verify all 3 quads (left flank, top cap, right flank) face a straight-behind chase camera
    const camPos = new THREE.Vector3(0, -ARENA_RADIUS + 4.1, 10.6);
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const normal = new THREE.Vector3();
    const toCam = new THREE.Vector3();

    expect(trail.mesh.geometry.drawRange.count).toBeGreaterThanOrEqual(18);
    for (let t = 0; t < 6; t++) {
      vA.fromBufferAttribute(posAttr, indexAttr.getX(t * 3));
      vB.fromBufferAttribute(posAttr, indexAttr.getX(t * 3 + 1));
      vC.fromBufferAttribute(posAttr, indexAttr.getX(t * 3 + 2));
      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      normal.crossVectors(e1, e2);
      toCam.subVectors(camPos, vA);
      expect(normal.dot(toCam)).toBeGreaterThan(0);
    }

    trail.dispose();
  });

  it('uses tight OBBs for bike-to-bike collisions', () => {
    const up = new THREE.Vector3(0, 1, 0);
    const fwdNorth = new THREE.Vector3(0, 0, -1);
    const fwdSouth = new THREE.Vector3(0, 0, 1);
    const fwdEast = new THREE.Vector3(1, 0, 0);

    expect(
      cyclesCollide(
        new THREE.Vector3(-0.5, -ARENA_RADIUS, 2),
        new THREE.Vector3(-0.5, -ARENA_RADIUS, 0),
        fwdNorth,
        up,
        new THREE.Vector3(0.5, -ARENA_RADIUS, 2),
        new THREE.Vector3(0.5, -ARENA_RADIUS, 0),
        fwdNorth,
        up
      )
    ).toBe(false);

    expect(
      cyclesCollide(
        new THREE.Vector3(-0.25, -ARENA_RADIUS, 2),
        new THREE.Vector3(-0.25, -ARENA_RADIUS, 0),
        fwdNorth,
        up,
        new THREE.Vector3(0.25, -ARENA_RADIUS, 2),
        new THREE.Vector3(0.25, -ARENA_RADIUS, 0),
        fwdNorth,
        up
      )
    ).toBe(true);

    expect(
      cyclesCollide(
        new THREE.Vector3(0, -ARENA_RADIUS, 1.2),
        new THREE.Vector3(0, -ARENA_RADIUS, 1.2),
        fwdNorth,
        up,
        new THREE.Vector3(0, -ARENA_RADIUS, -1.2),
        new THREE.Vector3(0, -ARENA_RADIUS, -1.2),
        fwdSouth,
        up
      )
    ).toBe(true);

    expect(
      cyclesCollide(
        new THREE.Vector3(-1.5, -ARENA_RADIUS, 0),
        new THREE.Vector3(-1.5, -ARENA_RADIUS, 0),
        fwdEast,
        up,
        new THREE.Vector3(0, -ARENA_RADIUS, 0),
        new THREE.Vector3(0, -ARENA_RADIUS, 0),
        fwdNorth,
        up
      )
    ).toBe(true);
  });
});

describe('Tactical AI Controller (Permanent Walls & Boost)', () => {
  function makeCycleView(overrides: Partial<AiCycleView>): AiCycleView {
    const pos = overrides.pos ?? new THREE.Vector3(0, -ARENA_RADIUS, 0);
    const up = overrides.up ?? pos.clone().normalize().negate();
    const fwd = overrides.fwd ?? new THREE.Vector3(0, 0, -1);
    return {
      id: 'ai-orange',
      alive: true,
      boostActive: false,
      boostReady: true,
      boostRemaining: 0,
      speedMultiplier: 1,
      pos,
      fwd,
      up,
      segments: [],
      ...overrides,
    };
  }

  it('steers away from a wall blocking straight ahead', () => {
    const ai = new AiController();
    const self = makeCycleView({});
    const blockingSegs = [
      buildSurfaceWallSegment(
        new THREE.Vector3(-8, -ARENA_RADIUS, -16),
        new THREE.Vector3(8, -ARENA_RADIUS, -16)
      ),
    ];
    const obstacleOwner = makeCycleView({
      id: 'player',
      pos: new THREE.Vector3(0, ARENA_RADIUS, 0),
      segments: blockingSegs,
    });

    const decision = ai.decide(self, [self, obstacleOwner], 2.0, 0.016);
    expect(Math.abs(decision.steer)).toBeGreaterThan(0.2);
  });

  it('activates boost for open-lane rival cut-off and blocks boost when boxed in or on cooldown', () => {
    const aiCut = new AiController();
    const self = makeCycleView({
      pos: new THREE.Vector3(0, -ARENA_RADIUS, 0),
      fwd: new THREE.Vector3(1, 0, 0),
      boostReady: true,
    });
    const closeRival = makeCycleView({
      id: 'player',
      pos: new THREE.Vector3(0, -ARENA_RADIUS, 18),
      fwd: new THREE.Vector3(0, 0, -1),
    });

    const dCut = aiCut.decide(self, [self, closeRival], 2.0, 0.016);
    expect(dCut.boost).toBe(true);

    // Not ready -> cannot boost
    const aiCooldown = new AiController();
    const dCooldown = aiCooldown.decide(
      makeCycleView({ ...self, boostReady: false }),
      [self, closeRival],
      2.0,
      0.016
    );
    expect(dCooldown.boost).toBe(false);

    // Boxed in close to a wall -> refuses unsafe boost
    const boxSegs = [];
    for (let x = -12; x <= 10; x += 2) {
      boxSegs.push(
        buildSurfaceWallSegment(
          new THREE.Vector3(x, -ARENA_RADIUS, -6),
          new THREE.Vector3(x + 2, -ARENA_RADIUS, -6)
        )
      );
    }
    for (let z = -6; z <= 4; z += 2) {
      for (const sideX of [-6, 6]) {
        boxSegs.push(
          buildSurfaceWallSegment(
            new THREE.Vector3(sideX, -ARENA_RADIUS, z),
            new THREE.Vector3(sideX, -ARENA_RADIUS, z - 2)
          )
        );
      }
    }
    const aiBoxed = new AiController();
    const dBoxed = aiBoxed.decide(
      makeCycleView({ boostReady: true }),
      [
        makeCycleView({ boostReady: true }),
        makeCycleView({ id: 'player', pos: new THREE.Vector3(0, -ARENA_RADIUS, 16), segments: boxSegs }),
      ],
      3.0,
      0.016
    );
    expect(dBoxed.boost).toBe(false);
  });
});

function buildSurfaceWallSegment(p0: THREE.Vector3, p1: THREE.Vector3) {
  const b0 = p0.clone().setLength(ARENA_RADIUS);
  const b1 = p1.clone().setLength(ARENA_RADIUS);
  const n0 = b0.clone().normalize().negate();
  const n1 = b1.clone().normalize().negate();
  return buildTrailSegment(
    b0,
    b1,
    b0.clone().addScaledVector(n0, WALL_HEIGHT),
    b1.clone().addScaledVector(n1, WALL_HEIGHT)
  );
}

describe('Speed Scale & 1s/10s Boost Lifecycle (with 5s Start Lock)', () => {
  it('sets base bike speed +25% (22.5), 1s boost, 5s start lock, 10s recharge, and 3s count-in', () => {
    expect(ARENA_RADIUS).toBe(34);
    expect(BIKE_SPEED).toBe(22.5);
    expect(BOOST_SPEED_MULTIPLIER).toBe(1.5);
    expect(BOOST_DURATION_SEC).toBe(1.0);
    expect(BOOST_COOLDOWN_SEC).toBe(10.0);
    expect(BOOST_START_LOCK_SEC).toBe(5.0);
    expect(ROUND_COUNTDOWN_SEC).toBe(3.0);
  });

  it('blocks boost during first 5s of round, activates for 1s after 5s, and recharges in 10s', () => {
    const boost = createInitialBoostState();
    expect(boost.active).toBe(false);
    expect(boost.charge).toBe(1);

    // Blocked during the first 5 seconds
    expect(canActivateBoost(boost, 0)).toBe(false);
    expect(canActivateBoost(boost, 4.99)).toBe(false);
    expect(tryActivateBoost(boost, BOOST_DURATION_SEC, 2.5)).toBe(false);
    expect(boost.active).toBe(false);
    expect(boost.charge).toBe(1);

    // Unlocks at 5.0 seconds
    expect(canActivateBoost(boost, 5.0)).toBe(true);
    expect(tryActivateBoost(boost, BOOST_DURATION_SEC, 5.0)).toBe(true);
    expect(boost.active).toBe(true);
    expect(boost.remainingSec).toBe(1.0);
    expect(boost.charge).toBe(0);

    // Cannot double-activate while active
    expect(tryActivateBoost(boost, BOOST_DURATION_SEC, 5.2)).toBe(false);

    // Step 0.5s -> still active
    stepBoostState(boost, 0.5);
    expect(boost.active).toBe(true);
    expect(boost.remainingSec).toBeCloseTo(0.5, 5);
    expect(boost.charge).toBe(0);

    // Finish remaining 0.5s -> boost ends and recharge begins
    stepBoostState(boost, 0.5);
    expect(boost.active).toBe(false);
    expect(boost.remainingSec).toBe(0);
    expect(boost.charge).toBe(0);
    expect(tryActivateBoost(boost, BOOST_DURATION_SEC, 6.0)).toBe(false);

    // 5s of 10s recharge -> 50% charged
    stepBoostState(boost, 5.0);
    expect(boost.charge).toBeCloseTo(0.5, 5);
    expect(tryActivateBoost(boost, BOOST_DURATION_SEC, 11.0)).toBe(false);

    // Remaining 2.5s at 2x zone recharge multiplier -> 100% charged
    stepBoostState(boost, 2.5, BOOST_COOLDOWN_SEC, 2.0);
    expect(boost.charge).toBe(1);
    expect(tryActivateBoost(boost, BOOST_DURATION_SEC, 13.5)).toBe(true);
  });
});
