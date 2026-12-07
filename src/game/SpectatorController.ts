import { DEREZ_HOLD_SEC, SPECTATE_TARGET_DEREZ_HOLD_SEC } from './constants.ts';
import { isHumanControl, type ParticipantSummary } from './types.ts';

export interface SpectatorOptions {
  derezHoldSec?: number;
  targetDerezHoldSec?: number;
}

export interface SpectatorUpdateResult {
  target: ParticipantSummary | null;
  targetChanged: boolean;
  isSpectating: boolean;
  isHoldingDerez: boolean;
  index: number;
  total: number;
}

export interface SpectatorCycleResult {
  target: ParticipantSummary | null;
  targetChanged: boolean;
  index: number;
  total: number;
}

/**
 * Pure, DOM-free spectator state machine.
 * Handles auto-spectate after elimination (with a short derez hold),
 * human-first target prioritization for multiplayer, and manual cycling.
 */
export class SpectatorController {
  private readonly derezHoldSec: number;
  private readonly targetDerezHoldSec: number;

  private active = false;
  private targetId: string | null = null;
  private switchHoldTimer = 0;
  private preferredKillerId: string | null = null;
  private lastTargetIndex = 0;

  constructor(options: SpectatorOptions = {}) {
    this.derezHoldSec = options.derezHoldSec ?? DEREZ_HOLD_SEC;
    this.targetDerezHoldSec = options.targetDerezHoldSec ?? SPECTATE_TARGET_DEREZ_HOLD_SEC;
  }

  public reset(): void {
    this.active = false;
    this.targetId = null;
    this.switchHoldTimer = 0;
    this.preferredKillerId = null;
    this.lastTargetIndex = 0;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getTargetId(): string | null {
    return this.targetId;
  }

  /**
   * Returns alive participants other than localPlayerId, sorted with human players
   * first and AI players second while preserving roster order within each group.
   */
  public getSpectatableTargets(
    participants: readonly ParticipantSummary[],
    localPlayerId: string | null
  ): ParticipantSummary[] {
    const humans: ParticipantSummary[] = [];
    const ais: ParticipantSummary[] = [];

    for (const p of participants) {
      if (!p.alive || p.id === localPlayerId) continue;
      if (isHumanControl(p.controlType)) {
        humans.push(p);
      } else {
        ais.push(p);
      }
    }

    return [...humans, ...ais];
  }

  public onLocalEliminated(
    killerId: string | null,
    _participants: readonly ParticipantSummary[],
    _localPlayerId: string | null
  ): void {
    this.active = true;
    this.targetId = null;
    this.preferredKillerId = killerId;
    this.switchHoldTimer = this.derezHoldSec;
    this.lastTargetIndex = 0;
  }

  public update(
    dt: number,
    participants: readonly ParticipantSummary[],
    localPlayerId: string | null
  ): SpectatorUpdateResult {
    const localPlayer =
      localPlayerId !== null ? participants.find((p) => p.id === localPlayerId) ?? null : null;

    if (localPlayer && localPlayer.alive) {
      this.reset();
      return {
        target: localPlayer,
        targetChanged: false,
        isSpectating: false,
        isHoldingDerez: false,
        index: -1,
        total: 0,
      };
    }

    this.active = true;
    const targets = this.getSpectatableTargets(participants, localPlayerId);

    if (targets.length === 0) {
      this.targetId = null;
      return {
        target: null,
        targetChanged: false,
        isSpectating: true,
        isHoldingDerez: false,
        index: -1,
        total: 0,
      };
    }

    if (this.targetId !== null) {
      const existingIdx = targets.findIndex((t) => t.id === this.targetId);
      if (existingIdx !== -1) {
        this.lastTargetIndex = existingIdx;
        return {
          target: targets[existingIdx],
          targetChanged: false,
          isSpectating: true,
          isHoldingDerez: false,
          index: existingIdx,
          total: targets.length,
        };
      }

      // Previously spectated cycle just derezzed
      this.targetId = null;
      this.switchHoldTimer = this.targetDerezHoldSec;
      this.preferredKillerId = null;
    }

    if (this.switchHoldTimer > 0) {
      this.switchHoldTimer = Math.max(0, this.switchHoldTimer - dt);
      if (this.switchHoldTimer > 0) {
        return {
          target: null,
          targetChanged: false,
          isSpectating: true,
          isHoldingDerez: true,
          index: -1,
          total: targets.length,
        };
      }
    }

    const chosenIdx = this.pickTargetIndex(targets);
    const chosen = targets[chosenIdx];
    this.targetId = chosen.id;
    this.lastTargetIndex = chosenIdx;
    this.preferredKillerId = null;

    return {
      target: chosen,
      targetChanged: true,
      isSpectating: true,
      isHoldingDerez: false,
      index: chosenIdx,
      total: targets.length,
    };
  }

  public cycle(
    direction: 1 | -1,
    participants: readonly ParticipantSummary[],
    localPlayerId: string | null
  ): SpectatorCycleResult {
    this.switchHoldTimer = 0;
    this.preferredKillerId = null;

    const localPlayer =
      localPlayerId !== null ? participants.find((p) => p.id === localPlayerId) ?? null : null;

    if (localPlayer && localPlayer.alive) {
      return {
        target: localPlayer,
        targetChanged: false,
        index: -1,
        total: 0,
      };
    }

    const targets = this.getSpectatableTargets(participants, localPlayerId);
    if (targets.length === 0) {
      this.targetId = null;
      return {
        target: null,
        targetChanged: false,
        index: -1,
        total: 0,
      };
    }

    const currentIdx =
      this.targetId !== null ? targets.findIndex((t) => t.id === this.targetId) : -1;
    const nextIdx =
      currentIdx !== -1
        ? (currentIdx + direction + targets.length) % targets.length
        : direction > 0
          ? 0
          : targets.length - 1;

    const prevId = this.targetId;
    const chosen = targets[nextIdx];
    this.targetId = chosen.id;
    this.lastTargetIndex = nextIdx;

    return {
      target: chosen,
      targetChanged: prevId !== chosen.id,
      index: nextIdx,
      total: targets.length,
    };
  }

  private pickTargetIndex(targets: readonly ParticipantSummary[]): number {
    const humanCount = targets.filter((t) => isHumanControl(t.controlType)).length;

    if (this.preferredKillerId !== null) {
      const killerHumanIdx = targets.findIndex(
        (t) => t.id === this.preferredKillerId && isHumanControl(t.controlType)
      );
      if (killerHumanIdx !== -1) return killerHumanIdx;
    }

    if (humanCount > 0) {
      return this.lastTargetIndex % humanCount;
    }

    if (this.preferredKillerId !== null) {
      const killerAiIdx = targets.findIndex((t) => t.id === this.preferredKillerId);
      if (killerAiIdx !== -1) return killerAiIdx;
    }

    return this.lastTargetIndex % targets.length;
  }
}
