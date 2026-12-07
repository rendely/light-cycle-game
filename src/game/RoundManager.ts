import { ROUND_END_DELAY_SEC } from './constants.ts';
import {
  isHumanControl,
  type ParticipantRoundStats,
  type ParticipantSummary,
  type RoundOutcome,
} from './types.ts';

export interface RoundPolicy {
  roundEndDelaySec: number;
  canClientForceNextRound: boolean;
}

export interface RoundStepResult {
  roundJustTriggeredEnd: boolean;
  winner: ParticipantSummary | null;
  outcome: RoundOutcome | null;
}

/**
 * Pure, DOM-free round lifecycle and placement tracker.
 * Decouples round progression from single-player assumptions so multiplayer
 * matches only force-advance when all human players are derezzed.
 */
export class RoundManager {
  private policy: RoundPolicy;

  private round = 1;
  private roundElapsed = 0;
  private roundEndDelay = -1;
  private roundWinnerId: string | null = null;
  private localPlayerId: string | null = null;
  private totalParticipants = 0;
  private eliminatedCount = 0;
  private readonly statsById = new Map<string, ParticipantRoundStats>();

  constructor(policy: Partial<RoundPolicy> = {}) {
    this.policy = {
      roundEndDelaySec: policy.roundEndDelaySec ?? ROUND_END_DELAY_SEC,
      canClientForceNextRound: policy.canClientForceNextRound ?? true,
    };
  }

  public setPolicy(policy: Partial<RoundPolicy>): void {
    this.policy = {
      ...this.policy,
      ...policy,
    };
  }

  public startRound(
    roundNumber: number,
    participants: readonly ParticipantSummary[],
    localPlayerId: string | null
  ): void {
    this.round = roundNumber;
    this.roundElapsed = 0;
    this.roundEndDelay = -1;
    this.roundWinnerId = null;
    this.localPlayerId = localPlayerId;
    this.totalParticipants = participants.length;
    this.eliminatedCount = 0;
    this.statsById.clear();

    for (const p of participants) {
      this.statsById.set(p.id, {
        survivalTime: 0,
        boostsUsed: 0,
        placement: null,
        eliminatedById: null,
      });
    }
  }

  public recordElimination(
    cycleId: string,
    eliminatedById: string | null,
    boostsUsed: number
  ): void {
    const existing = this.statsById.get(cycleId);
    if (existing && existing.placement !== null) return;

    const placement = Math.max(1, this.totalParticipants - this.eliminatedCount);
    this.eliminatedCount += 1;

    this.statsById.set(cycleId, {
      survivalTime: this.roundElapsed,
      boostsUsed,
      placement,
      eliminatedById,
    });
  }

  public getRound(): number {
    return this.round;
  }

  public getElapsed(): number {
    return this.roundElapsed;
  }

  public getAliveHumansCount(participants: readonly ParticipantSummary[]): number {
    let count = 0;
    for (const p of participants) {
      if (p.alive && isHumanControl(p.controlType)) count += 1;
    }
    return count;
  }

  public getAliveAiCount(participants: readonly ParticipantSummary[]): number {
    let count = 0;
    for (const p of participants) {
      if (p.alive && p.controlType === 'ai') count += 1;
    }
    return count;
  }

  public isOnlyAiRemaining(participants: readonly ParticipantSummary[]): boolean {
    return (
      this.getAliveHumansCount(participants) === 0 &&
      this.getAliveAiCount(participants) > 0
    );
  }

  public isEnding(): boolean {
    return this.roundEndDelay >= 0;
  }

  public canForceNextRound(participants: readonly ParticipantSummary[]): boolean {
    return (
      !this.isEnding() &&
      this.policy.canClientForceNextRound &&
      this.isOnlyAiRemaining(participants)
    );
  }

  public step(
    dt: number,
    participants: readonly ParticipantSummary[],
    liveLocalStats?: { boostsUsed: number }
  ): RoundStepResult {
    this.roundElapsed += dt;

    const alive = participants.filter((p) => p.alive);
    let roundJustTriggeredEnd = false;
    let winner: ParticipantSummary | null = null;

    if (alive.length <= 1 && this.roundEndDelay < 0) {
      this.roundEndDelay = this.policy.roundEndDelaySec;
      roundJustTriggeredEnd = true;
      winner = alive[0] ?? null;
      this.roundWinnerId = winner?.id ?? null;
      if (winner) {
        const prev = this.statsById.get(winner.id);
        this.statsById.set(winner.id, {
          survivalTime: this.roundElapsed,
          boostsUsed: prev?.boostsUsed ?? 0,
          placement: 1,
          eliminatedById: null,
        });
      }
    }

    let outcome: RoundOutcome | null = null;
    if (this.roundEndDelay >= 0) {
      this.roundEndDelay -= dt;
      if (this.roundEndDelay <= 0) {
        const finalWinner =
          alive[0] ??
          (this.roundWinnerId !== null
            ? participants.find((p) => p.id === this.roundWinnerId) ?? null
            : null);
        const localParticipant =
          this.localPlayerId !== null
            ? participants.find((p) => p.id === this.localPlayerId) ?? null
            : null;
        const localStats =
          this.localPlayerId !== null ? this.statsById.get(this.localPlayerId) : undefined;

        const localAlive = Boolean(localParticipant?.alive);
        const localWon = Boolean(
          this.localPlayerId !== null && finalWinner && finalWinner.id === this.localPlayerId
        );

        const localSurvivalTime = localAlive
          ? this.roundElapsed
          : localStats?.survivalTime ?? this.roundElapsed;
        const localBoostsUsed = localAlive
          ? liveLocalStats?.boostsUsed ?? localStats?.boostsUsed ?? 0
          : localStats?.boostsUsed ?? 0;
        const localPlacement = localWon ? 1 : localStats?.placement ?? null;

        outcome = {
          round: this.round,
          winnerId: finalWinner?.id ?? null,
          winnerName: finalWinner?.name ?? null,
          winnerControlType: finalWinner?.controlType ?? null,
          winnerColor: finalWinner?.cssColor ?? null,
          localWon,
          localPlacement,
          totalParticipants: this.totalParticipants || participants.length,
          localSurvivalTime,
          localBoostsUsed,
          roundDuration: this.roundElapsed,
        };
      }
    }

    return {
      roundJustTriggeredEnd,
      winner,
      outcome,
    };
  }
}
