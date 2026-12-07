export type ControlType = 'local' | 'remote' | 'ai';

export type GameMode = 'title' | 'playing' | 'paused' | 'gameover';

export function isHumanControl(controlType: ControlType): boolean {
  return controlType === 'local' || controlType === 'remote';
}

export function isLocalControl(controlType: ControlType): boolean {
  return controlType === 'local';
}

export interface ParticipantSummary {
  id: string;
  name: string;
  controlType: ControlType;
  alive: boolean;
  colorHex: number;
  cssColor: string;
}

export interface CycleInputCommand {
  steer: number;
  boost?: boolean;
}

export interface ParticipantRoundStats {
  survivalTime: number;
  boostsUsed: number;
  placement: number | null;
  eliminatedById: string | null;
}

export interface RoundOutcome {
  round: number;
  winnerId: string | null;
  winnerName: string | null;
  winnerControlType: ControlType | null;
  winnerColor: string | null;
  localWon: boolean;
  localPlacement: number | null;
  totalParticipants: number;
  localSurvivalTime: number;
  localBoostsUsed: number;
  roundDuration: number;
}

export interface SpectatorHudState {
  active: boolean;
  isHoldingDerez: boolean;
  targetName: string | null;
  targetColor: string | null;
  targetControlType: ControlType | null;
  index: number;
  total: number;
  canForceNextRound: boolean;
  aliveHumansCount: number;
}
