import * as THREE from 'three';
import {
  BIKE_SPEED,
  BOOST_COOLDOWN_SEC,
  BOOST_DURATION_SEC,
  BOOST_SPEED_MULTIPLIER,
  BOOST_START_LOCK_SEC,
  HIT_RADIUS,
  MAX_MULTIPLAYER_PLAYERS,
  MAX_TURN_RATE,
  MIN_MATCH_PLAYERS,
  MP_INTERMISSION_SEC,
  PLAYER_PALETTE,
  ROUND_COUNTDOWN_SEC,
  SELF_COLLISION_GRACE_TIME,
  TRAIL_EMITTER_OFFSET,
  getBotNameForColor,
  type ColorSlot,
} from '../constants.ts';
import { cyclesCollide, segmentHitsTrailQuad, type TrailSegment } from '../collision.ts';
import {
  canActivateBoost,
  createInitialBoostState,
  stepBoostState,
  tryActivateBoost,
  type BoostState,
} from '../math.ts';
import {
  LEVELS,
  getLevelForRound,
  stepGroundedOnSurface,
  type ArenaLevel,
} from '../levels/index.ts';
import { AiController, type AiCycleView } from '../AiController.ts';
import { RoundManager } from '../RoundManager.ts';
import type {
  ParticipantSummary,
  RoomPhase,
  RoomRosterEntry,
} from '../types.ts';
import {
  round2,
  round3,
  sanitizeNickname,
  type CompactCycleTick,
  type HealthResponse,
  type NetCycleMeta,
  type RoomWelcomePayload,
  type ServerMessage,
  type ServerRoundOutcome,
  type SimEvent,
} from '../net/protocol.ts';
import { SimTrail } from './SimTrail.ts';
import { TrailSpatialIndex, type IndexedSegment } from './TrailSpatialIndex.ts';

export interface HumanSession {
  id: string;
  name: string;
  colorIndex: number;
  color: ColorSlot;
  waitingForNextRound: boolean;
  steerInput: number;
  boostRequested: boolean;
  lastActiveAt: number;
}

interface SimCycle {
  id: string;
  name: string;
  controlType: 'remote' | 'ai';
  color: ColorSlot;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  fwd: THREE.Vector3;
  up: THREE.Vector3;
  alive: boolean;
  disconnected: boolean;
  boost: BoostState;
  boostsUsed: number;
  steerInput: number;
  zoneSurgeTimer: number;
  speedMultiplier: number;
  activeZoneLabel: string | null;
  trail: SimTrail;
}

export interface AddHumanResult {
  ok: true;
  welcome: RoomWelcomePayload;
  broadcasts: ServerMessage[];
}

export interface AddHumanError {
  ok: false;
  code: 'ROOM_FULL';
  message: string;
}

/**
 * Pure, DOM-free authoritative multiplayer room & match simulation.
 * Runs inside the Cloudflare Durable Object (and unit tests).
 */
export class MatchSimulation {
  private readonly ai = new AiController();
  private readonly roundManager = new RoundManager({ canClientForceNextRound: true });
  private readonly spatialIndex = new TrailSpatialIndex(4.0);

  private readonly humans = new Map<string, HumanSession>();
  private readonly cycles: SimCycle[] = [];
  private readonly cycleById = new Map<string, SimCycle>();

  private readonly _tailPos = new THREE.Vector3();
  private readonly _queryBuf: IndexedSegment[] = [];
  private readonly _querySeen = new Set<TrailSegment>();

  private phase: RoomPhase = 'idle';
  private round = 1;
  private currentLevel: ArenaLevel = LEVELS[0];
  private countdownRemaining = 0;
  private intermissionRemaining = 0;
  private lastOutcome: ServerRoundOutcome | null = null;
  private riderCounter = 1;

  private readonly statsById = new Map<
    string,
    { survivalTime: number; boostsUsed: number; placement: number | null }
  >();
  private eliminatedCount = 0;

  public getPhase(): RoomPhase {
    return this.phase;
  }

  public getHumanCount(): number {
    return this.humans.size;
  }

  public isActive(): boolean {
    return this.humans.size > 0 && this.phase !== 'idle';
  }

  public getHealth(): HealthResponse {
    const botCount = this.cycles.filter((c) => c.controlType === 'ai').length;
    return {
      ok: true,
      humans: this.humans.size,
      bots: botCount,
      maxPlayers: MAX_MULTIPLAYER_PLAYERS,
      phase: this.phase,
      round: this.round,
      levelId: this.currentLevel.id,
      levelName: this.currentLevel.name,
      full: this.humans.size >= MAX_MULTIPLAYER_PLAYERS,
    };
  }

  public getRoster(): RoomRosterEntry[] {
    const entries: RoomRosterEntry[] = [];
    const seenIds = new Set<string>();

    // Active round participants (excluding humans who already disconnected)
    for (const c of this.cycles) {
      if (c.disconnected) continue;
      if (c.controlType === 'remote' && !this.humans.has(c.id)) continue;
      seenIds.add(c.id);
      entries.push({
        id: c.id,
        name: c.name,
        isBot: c.controlType === 'ai',
        colorName: c.color.colorName,
        colorHex: c.color.colorHex,
        cssColor: c.color.cssColor,
        status: c.alive ? 'alive' : 'derezzed',
      });
    }

    // Connected humans waiting as mid-round spectators
    for (const h of this.humans.values()) {
      if (seenIds.has(h.id)) continue;
      entries.push({
        id: h.id,
        name: h.name,
        isBot: false,
        colorName: h.color.colorName,
        colorHex: h.color.colorHex,
        cssColor: h.color.cssColor,
        status: 'spectating',
      });
    }

    // Sort: alive humans -> alive bots -> derezzed humans -> derezzed bots -> waiting spectators
    const rank = (e: RoomRosterEntry): number => {
      if (e.status === 'alive') return e.isBot ? 1 : 0;
      if (e.status === 'derezzed') return e.isBot ? 3 : 2;
      return 4;
    };
    entries.sort((a, b) => rank(a) - rank(b));
    return entries;
  }

  public addHuman(
    id: string,
    rawName: string | null | undefined,
    nowMs = Date.now()
  ): AddHumanResult | AddHumanError {
    if (this.humans.size >= MAX_MULTIPLAYER_PLAYERS) {
      return {
        ok: false,
        code: 'ROOM_FULL',
        message: `Room is full (${MAX_MULTIPLAYER_PLAYERS}/${MAX_MULTIPLAYER_PLAYERS} players).`,
      };
    }

    const colorIndex = this.allocateColorIndex();
    const color = PLAYER_PALETTE[colorIndex];
    const fallbackName = `Rider-${String(this.riderCounter++).padStart(2, '0')}`;
    const name = this.dedupeName(sanitizeNickname(rawName, fallbackName));

    const wasIdle = this.phase === 'idle';
    const session: HumanSession = {
      id,
      name,
      colorIndex,
      color,
      waitingForNextRound: !wasIdle,
      steerInput: 0,
      boostRequested: false,
      lastActiveAt: nowMs,
    };
    this.humans.set(id, session);

    const broadcasts: ServerMessage[] = [];
    if (wasIdle) {
      const startMsg = this.startRound(1);
      broadcasts.push(startMsg);
    } else {
      broadcasts.push(this.buildRosterMessage());
    }

    return {
      ok: true,
      welcome: this.buildWelcomePayload(id),
      broadcasts,
    };
  }

  public removeHuman(id: string): ServerMessage[] {
    const human = this.humans.get(id);
    if (!human) return [];
    this.humans.delete(id);

    const broadcasts: ServerMessage[] = [];
    const events: SimEvent[] = [];

    const cycle = this.cycleById.get(id);
    if (cycle) {
      cycle.disconnected = true;
      if (cycle.alive && (this.phase === 'playing' || this.phase === 'countdown')) {
        this.derezCycle(cycle, null, 'disconnect', events);
      } else {
        cycle.alive = false;
      }
    }

    if (this.humans.size === 0) {
      this.resetToIdle();
      return [];
    }

    if (events.length > 0) {
      broadcasts.push(this.buildSnapshotMessage(events));
    }
    broadcasts.push(this.buildRosterMessage());
    return broadcasts;
  }

  public setHumanInput(
    id: string,
    steer: number,
    boost: boolean,
    nowMs = Date.now()
  ): void {
    const human = this.humans.get(id);
    if (!human) return;
    human.lastActiveAt = nowMs;
    if (Number.isFinite(steer)) {
      human.steerInput = Math.max(-1, Math.min(1, steer));
    }
    if (boost) {
      human.boostRequested = true;
    }
  }

  public touchHuman(id: string, nowMs = Date.now()): void {
    const human = this.humans.get(id);
    if (human) {
      human.lastActiveAt = nowMs;
    }
  }

  public getStaleHumanIds(nowMs: number, timeoutMs: number): string[] {
    const stale: string[] = [];
    for (const h of this.humans.values()) {
      if (nowMs - h.lastActiveAt > timeoutMs) {
        stale.push(h.id);
      }
    }
    return stale;
  }

  public canForceNextRound(): boolean {
    if (this.phase !== 'playing') return false;
    return this.roundManager.canForceNextRound(this.getParticipantSummaries());
  }

  public requestForceNextRound(requesterId: string): ServerMessage[] {
    if (!this.humans.has(requesterId)) return [];
    if (!this.canForceNextRound()) return [];

    // Immediately start the next round for everyone (matching Solo's instant NEXT ROUND behavior)
    return [this.startRound(this.round + 1)];
  }

  public step(dt: number): ServerMessage[] {
    if (this.phase === 'idle' || this.humans.size === 0) {
      return [];
    }

    const broadcasts: ServerMessage[] = [];
    const events: SimEvent[] = [];

    if (this.phase === 'countdown') {
      this.countdownRemaining = Math.max(0, this.countdownRemaining - dt);
      if (this.countdownRemaining <= 0) {
        this.countdownRemaining = 0;
        this.phase = 'playing';
        events.push({ kind: 'countdown_go' });
      }
      broadcasts.push(this.buildSnapshotMessage(events));
      return broadcasts;
    }

    if (this.phase === 'intermission') {
      this.intermissionRemaining = Math.max(0, this.intermissionRemaining - dt);
      if (this.intermissionRemaining <= 0) {
        broadcasts.push(this.startRound(this.round + 1));
      } else {
        broadcasts.push(this.buildSnapshotMessage(events));
      }
      return broadcasts;
    }

    // phase === 'playing'
    const substeps = dt > 0.022 ? 2 : 1;
    const subDt = dt / substeps;

    const aiViews: AiCycleView[] = this.cycles.map((c) => ({
      id: c.id,
      alive: c.alive,
      boostActive: c.boost.active,
      boostReady: canActivateBoost(c.boost, this.roundManager.getElapsed(), BOOST_START_LOCK_SEC),
      boostRemaining: c.boost.remainingSec,
      speedMultiplier: c.speedMultiplier,
      pos: c.pos,
      fwd: c.fwd,
      up: c.up,
      segments: c.trail.segments,
    }));

    let rosterDirty = false;

    for (let s = 0; s < substeps; s++) {
      const elapsed = this.roundManager.getElapsed();
      for (let i = 0; i < this.cycles.length; i++) {
        const cycle = this.cycles[i];
        const view = aiViews[i];
        view.alive = cycle.alive;
        view.boostActive = cycle.boost.active;
        view.boostReady = canActivateBoost(cycle.boost, elapsed, BOOST_START_LOCK_SEC);
        view.boostRemaining = cycle.boost.remainingSec;
        view.speedMultiplier = cycle.speedMultiplier;
      }

      for (let i = 0; i < this.cycles.length; i++) {
        const cycle = this.cycles[i];
        if (!cycle.alive) continue;

        cycle.prevPos.copy(cycle.pos);

        if (cycle.controlType === 'ai') {
          const decision = this.ai.decide(aiViews[i], aiViews, elapsed, subDt, this.currentLevel);
          cycle.steerInput = decision.steer;
          if (decision.boost) {
            this.executeBoost(cycle, events);
          }
        } else {
          const human = this.humans.get(cycle.id);
          cycle.steerInput = human?.steerInput ?? 0;
          if (human?.boostRequested) {
            human.boostRequested = false;
            this.executeBoost(cycle, events);
          }
        }

        const zone = this.currentLevel.getZoneModifier(cycle.pos, cycle.fwd);
        stepBoostState(cycle.boost, subDt, BOOST_COOLDOWN_SEC, zone.boostRechargeMultiplier);

        if (zone.surgeDuration > 0) {
          cycle.zoneSurgeTimer = Math.max(cycle.zoneSurgeTimer, zone.surgeDuration);
        } else {
          cycle.zoneSurgeTimer = Math.max(0, cycle.zoneSurgeTimer - subDt);
        }

        const zoneMult = Math.max(zone.speedMultiplier, cycle.zoneSurgeTimer > 0 ? 1.2 : 1.0);
        const effectiveSpeedMult =
          (cycle.boost.active ? BOOST_SPEED_MULTIPLIER : 1.0) * zoneMult;
        cycle.speedMultiplier = effectiveSpeedMult;
        cycle.activeZoneLabel = cycle.boost.active
          ? 'BOOST ×1.5'
          : zone.zoneLabel ?? (cycle.zoneSurgeTimer > 0 ? 'SLIPSTREAM' : null);

        const res = stepGroundedOnSurface(
          this.currentLevel,
          cycle.pos,
          cycle.fwd,
          cycle.steerInput,
          BIKE_SPEED * effectiveSpeedMult,
          MAX_TURN_RATE,
          subDt
        );
        cycle.pos.copy(res.pos);
        cycle.fwd.copy(res.fwd);
        cycle.up.copy(res.up);

        this.computeTailPos(cycle, this._tailPos);
        const newSeg = cycle.trail.appendPoint(this._tailPos, cycle.up, elapsed);
        if (newSeg) {
          this.spatialIndex.insert(cycle.id, newSeg);
        }
      }

      const derezzedThisSubstep = this.checkCollisions(events);
      if (derezzedThisSubstep > 0) {
        rosterDirty = true;
      }
    }

    const summaries = this.getParticipantSummaries();
    const roundStep = this.roundManager.step(dt, summaries);

    broadcasts.push(this.buildSnapshotMessage(events));
    if (rosterDirty) {
      broadcasts.push(this.buildRosterMessage());
    }

    if (roundStep.outcome) {
      const finalWinner = roundStep.outcome.winnerId
        ? this.cycleById.get(roundStep.outcome.winnerId) ?? null
        : null;

      if (finalWinner) {
        this.statsById.set(finalWinner.id, {
          survivalTime: this.roundManager.getElapsed(),
          boostsUsed: finalWinner.boostsUsed,
          placement: 1,
        });
      }

      const statsRecord: ServerRoundOutcome['statsById'] = {};
      for (const [cid, st] of this.statsById.entries()) {
        statsRecord[cid] = { ...st };
      }

      const serverOutcome: ServerRoundOutcome = {
        round: this.round,
        winnerId: finalWinner?.id ?? null,
        winnerName: finalWinner?.name ?? null,
        winnerIsBot: finalWinner ? finalWinner.controlType === 'ai' : false,
        winnerColor: finalWinner?.color.cssColor ?? null,
        totalParticipants: this.cycles.length,
        roundDuration: this.roundManager.getElapsed(),
        forcedBySkip: false,
        statsById: statsRecord,
      };

      this.lastOutcome = serverOutcome;
      this.phase = 'intermission';
      this.intermissionRemaining = MP_INTERMISSION_SEC;

      const nextLevel = getLevelForRound(this.round + 1, 0);
      broadcasts.push({
        t: 'round_end',
        outcome: serverOutcome,
        nextLevelId: nextLevel.id,
        intermission: this.intermissionRemaining,
        roster: this.getRoster(),
      });
    }

    return broadcasts;
  }

  private startRound(roundNumber: number): ServerMessage {
    this.round = roundNumber;
    this.ai.reset();
    this.spatialIndex.clear();
    this.cycles.length = 0;
    this.cycleById.clear();
    this.statsById.clear();
    this.eliminatedCount = 0;
    this.lastOutcome = null;

    this.currentLevel = getLevelForRound(this.round, 0);

    const participants: Array<{
      id: string;
      name: string;
      controlType: 'remote' | 'ai';
      color: ColorSlot;
    }> = [];

    const usedColors = new Set<number>();

    for (const h of this.humans.values()) {
      h.waitingForNextRound = false;
      h.steerInput = 0;
      h.boostRequested = false;
      usedColors.add(h.colorIndex);
      participants.push({
        id: h.id,
        name: h.name,
        controlType: 'remote',
        color: h.color,
      });
    }

    const botsNeeded = Math.max(0, MIN_MATCH_PLAYERS - participants.length);
    for (let b = 0; b < botsNeeded; b++) {
      let colorIdx = -1;
      for (let i = 0; i < PLAYER_PALETTE.length; i++) {
        if (!usedColors.has(i)) {
          colorIdx = i;
          break;
        }
      }
      if (colorIdx === -1) {
        colorIdx = (participants.length + b) % PLAYER_PALETTE.length;
      }
      usedColors.add(colorIdx);
      const color = PLAYER_PALETTE[colorIdx];
      participants.push({
        id: `bot-${color.colorName.toLowerCase()}`,
        name: getBotNameForColor(color.colorName),
        controlType: 'ai',
        color,
      });
    }

    const spawns = this.currentLevel.getSpawns(participants.length);

    participants.forEach((p, i) => {
      const sp = spawns[i % spawns.length];
      const pos = this.currentLevel.projectToSurface(sp.pos.clone());
      const up = this.currentLevel.inwardNormal(pos);
      const fwd = sp.fwd.clone();
      fwd.addScaledVector(up, -fwd.dot(up));
      if (fwd.lengthSq() < 1e-4) {
        fwd.set(0, 0, -1).addScaledVector(up, up.z).normalize();
      } else {
        fwd.normalize();
      }

      const trail = new SimTrail();
      const cycle: SimCycle = {
        id: p.id,
        name: p.name,
        controlType: p.controlType,
        color: p.color,
        pos,
        prevPos: pos.clone(),
        fwd,
        up,
        alive: true,
        disconnected: false,
        boost: createInitialBoostState(),
        boostsUsed: 0,
        steerInput: 0,
        zoneSurgeTimer: 0,
        speedMultiplier: 1,
        activeZoneLabel: null,
        trail,
      };

      this.computeTailPos(cycle, this._tailPos);
      cycle.trail.beginRibbon(this._tailPos, cycle.up);
      // Flush initial ribbon point so first snapshot only sends incremental movement
      cycle.trail.flushDelta();

      this.cycles.push(cycle);
      this.cycleById.set(cycle.id, cycle);
      this.statsById.set(cycle.id, {
        survivalTime: 0,
        boostsUsed: 0,
        placement: null,
      });
    });

    this.roundManager.startRound(this.round, this.getParticipantSummaries(), null);
    this.phase = 'countdown';
    this.countdownRemaining = ROUND_COUNTDOWN_SEC;
    this.intermissionRemaining = 0;

    return {
      t: 'round_start',
      round: this.round,
      levelId: this.currentLevel.id,
      countdown: this.countdownRemaining,
      cycles: this.cycles.map((c) => this.serializeCycleMeta(c)),
      roster: this.getRoster(),
    };
  }

  private resetToIdle(): void {
    this.phase = 'idle';
    this.round = 1;
    this.currentLevel = LEVELS[0];
    this.countdownRemaining = 0;
    this.intermissionRemaining = 0;
    this.lastOutcome = null;
    this.cycles.length = 0;
    this.cycleById.clear();
    this.statsById.clear();
    this.eliminatedCount = 0;
    this.spatialIndex.clear();
    this.ai.reset();
  }

  private executeBoost(cycle: SimCycle, events: SimEvent[]): boolean {
    if (this.phase !== 'playing') return false;
    const elapsed = this.roundManager.getElapsed();
    if (!tryActivateBoost(cycle.boost, BOOST_DURATION_SEC, elapsed, BOOST_START_LOCK_SEC)) {
      return false;
    }
    cycle.boostsUsed += 1;
    events.push({
      kind: 'boost',
      cycleId: cycle.id,
      pos: [round3(cycle.pos.x), round3(cycle.pos.y), round3(cycle.pos.z)],
      up: [round3(cycle.up.x), round3(cycle.up.y), round3(cycle.up.z)],
      fwd: [round3(cycle.fwd.x), round3(cycle.fwd.y), round3(cycle.fwd.z)],
      colorHex: cycle.color.colorHex,
    });
    return true;
  }

  private checkCollisions(events: SimEvent[]): number {
    const derezQueue: Array<{ cycle: SimCycle; killerId: string | null }> = [];
    const elapsed = this.roundManager.getElapsed();

    for (let cIdx = 0; cIdx < this.cycles.length; cIdx++) {
      const cycle = this.cycles[cIdx];
      if (!cycle.alive) continue;

      let crashed = false;
      let killerId: string | null = null;

      this.spatialIndex.querySwept(cycle.prevPos, cycle.pos, 3.2, this._queryBuf, this._querySeen);

      for (let i = 0; i < this._queryBuf.length; i++) {
        const { ownerId, seg } = this._queryBuf[i];
        const owner = this.cycleById.get(ownerId);
        if (!owner || !owner.alive) continue;

        const isSelf = ownerId === cycle.id;
        if (isSelf && elapsed - seg.createdAt < SELF_COLLISION_GRACE_TIME) {
          continue;
        }
        if (
          segmentHitsTrailQuad(cycle.prevPos, cycle.pos, cycle.up, seg, HIT_RADIUS, cycle.fwd)
        ) {
          crashed = true;
          killerId = isSelf ? null : ownerId;
          break;
        }
      }

      if (!crashed && elapsed > 1.4) {
        for (let j = 0; j < this.cycles.length; j++) {
          const other = this.cycles[j];
          if (other === cycle || !other.alive) continue;
          if (
            cyclesCollide(
              cycle.prevPos,
              cycle.pos,
              cycle.fwd,
              cycle.up,
              other.prevPos,
              other.pos,
              other.fwd,
              other.up
            )
          ) {
            crashed = true;
            killerId = other.id;
            break;
          }
        }
      }

      if (crashed) {
        derezQueue.push({ cycle, killerId });
      }
    }

    for (const item of derezQueue) {
      this.derezCycle(item.cycle, item.killerId, 'crash', events);
    }

    return derezQueue.length;
  }

  private derezCycle(
    cycle: SimCycle,
    killerId: string | null,
    reason: 'crash' | 'disconnect',
    events: SimEvent[]
  ): void {
    if (!cycle.alive) return;
    cycle.alive = false;
    cycle.boost.active = false;
    cycle.boost.remainingSec = 0;

    const placement = Math.max(1, this.cycles.length - this.eliminatedCount);
    this.eliminatedCount += 1;
    this.statsById.set(cycle.id, {
      survivalTime: this.roundManager.getElapsed(),
      boostsUsed: cycle.boostsUsed,
      placement,
    });
    this.roundManager.recordElimination(cycle.id, killerId, cycle.boostsUsed);

    events.push({
      kind: 'derez',
      cycleId: cycle.id,
      killerId,
      reason,
      pos: [round3(cycle.pos.x), round3(cycle.pos.y), round3(cycle.pos.z)],
      up: [round3(cycle.up.x), round3(cycle.up.y), round3(cycle.up.z)],
      colorHex: cycle.color.colorHex,
    });
  }

  private computeTailPos(cycle: SimCycle, out: THREE.Vector3): THREE.Vector3 {
    out.copy(cycle.pos).addScaledVector(cycle.fwd, -TRAIL_EMITTER_OFFSET);
    this.currentLevel.projectToSurface(out, out);
    return out;
  }

  private getParticipantSummaries(): ParticipantSummary[] {
    return this.cycles.map((c) => ({
      id: c.id,
      name: c.name,
      controlType: c.controlType,
      alive: c.alive,
      colorHex: c.color.colorHex,
      cssColor: c.color.cssColor,
    }));
  }

  private allocateColorIndex(): number {
    const used = new Set<number>();
    for (const h of this.humans.values()) {
      used.add(h.colorIndex);
    }
    for (let i = 0; i < PLAYER_PALETTE.length; i++) {
      if (!used.has(i)) return i;
    }
    return this.humans.size % PLAYER_PALETTE.length;
  }

  private dedupeName(desired: string): string {
    const existing = new Set<string>();
    for (const h of this.humans.values()) {
      existing.add(h.name.toLowerCase());
    }
    if (!existing.has(desired.toLowerCase())) return desired;
    for (let suffix = 2; suffix <= 99; suffix++) {
      const candidate = `${desired.slice(0, 13)}-${suffix}`;
      if (!existing.has(candidate.toLowerCase())) return candidate;
    }
    return desired;
  }

  private serializeCycleMeta(c: SimCycle): NetCycleMeta {
    return {
      id: c.id,
      name: c.name,
      controlType: c.controlType,
      colorName: c.color.colorName,
      colorHex: c.color.colorHex,
      cssColor: c.color.cssColor,
      emissiveHex: c.color.emissiveHex,
      alive: c.alive,
      pose: [
        round3(c.pos.x),
        round3(c.pos.y),
        round3(c.pos.z),
        round3(c.fwd.x),
        round3(c.fwd.y),
        round3(c.fwd.z),
        round3(c.up.x),
        round3(c.up.y),
        round3(c.up.z),
      ],
      steer: round2(c.steerInput),
      speedMult: round2(c.speedMultiplier),
      boostActive: c.boost.active,
      boostRem: round2(c.boost.remainingSec),
      boostCharge: round2(c.boost.charge),
      zoneLabel: c.activeZoneLabel,
    };
  }

  private serializeCompactTick(c: SimCycle): CompactCycleTick {
    return [
      c.id,
      c.alive ? 1 : 0,
      round3(c.pos.x),
      round3(c.pos.y),
      round3(c.pos.z),
      round3(c.fwd.x),
      round3(c.fwd.y),
      round3(c.fwd.z),
      round3(c.up.x),
      round3(c.up.y),
      round3(c.up.z),
      round2(c.steerInput),
      round2(c.speedMultiplier),
      c.boost.active ? 1 : 0,
      round2(c.boost.remainingSec),
      round2(c.boost.charge),
      c.activeZoneLabel,
    ];
  }

  private buildSnapshotMessage(events: SimEvent[]): ServerMessage {
    const trailDeltas: Record<string, number[]> = {};
    for (const c of this.cycles) {
      if (!c.alive) continue;
      const delta = c.trail.flushDelta();
      if (delta && delta.length > 0) {
        trailDeltas[c.id] = delta;
      }
    }

    return {
      t: 'snap',
      phase: this.phase,
      elapsed: round2(this.roundManager.getElapsed()),
      countdown: round2(this.countdownRemaining),
      intermission: round2(this.intermissionRemaining),
      canForceNextRound: this.canForceNextRound(),
      cycles: this.cycles.map((c) => this.serializeCompactTick(c)),
      trailDeltas,
      events,
    };
  }

  private buildRosterMessage(): ServerMessage {
    return {
      t: 'roster',
      roster: this.getRoster(),
      humans: this.humans.size,
      maxPlayers: MAX_MULTIPLAYER_PLAYERS,
      canForceNextRound: this.canForceNextRound(),
    };
  }

  private buildWelcomePayload(playerId: string): RoomWelcomePayload {
    const human = this.humans.get(playerId);
    const trails: Record<string, number[]> = {};
    for (const c of this.cycles) {
      if (!c.alive) continue;
      const hist = c.trail.getFullHistory();
      if (hist.length > 0) {
        trails[c.id] = hist;
      }
    }
    const nextLevel = getLevelForRound(this.round + 1, 0);

    return {
      playerId,
      phase: this.phase,
      round: this.round,
      levelId: this.currentLevel.id,
      elapsed: round2(this.roundManager.getElapsed()),
      countdown: round2(this.countdownRemaining),
      intermission: round2(this.intermissionRemaining),
      nextLevelId: nextLevel.id,
      waitingForNextRound: human?.waitingForNextRound ?? true,
      canForceNextRound: this.canForceNextRound(),
      cycles: this.cycles.map((c) => this.serializeCycleMeta(c)),
      trails,
      roster: this.getRoster(),
      lastOutcome: this.lastOutcome,
    };
  }
}
