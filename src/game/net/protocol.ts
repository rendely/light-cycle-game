import type { LevelId } from '../levels/types.ts';
import type { ControlType, RoomPhase, RoomRosterEntry } from '../types.ts';

export interface HealthResponse {
  ok: boolean;
  humans: number;
  bots: number;
  maxPlayers: number;
  phase: RoomPhase;
  round: number;
  levelId: LevelId;
  levelName: string;
  full: boolean;
}

export interface NetCycleMeta {
  id: string;
  name: string;
  controlType: Exclude<ControlType, 'local'>;
  colorName: string;
  colorHex: number;
  cssColor: string;
  emissiveHex: number;
  alive: boolean;
  /** [px, py, pz, fx, fy, fz, ux, uy, uz] */
  pose: number[];
  steer: number;
  speedMult: number;
  boostActive: boolean;
  boostRem: number;
  boostCharge: number;
  zoneLabel: string | null;
}

/**
 * Compact per-tick state for a single cycle:
 * [id, alive(0|1), px, py, pz, fx, fy, fz, ux, uy, uz, steer, speedMult, boostActive(0|1), boostRem, boostCharge, zoneLabel]
 */
export type CompactCycleTick = [
  id: string,
  alive: 0 | 1,
  px: number,
  py: number,
  pz: number,
  fx: number,
  fy: number,
  fz: number,
  ux: number,
  uy: number,
  uz: number,
  steer: number,
  speedMult: number,
  boostActive: 0 | 1,
  boostRem: number,
  boostCharge: number,
  zoneLabel: string | null,
];

export type SimEvent =
  | {
      kind: 'boost';
      cycleId: string;
      pos: [number, number, number];
      up: [number, number, number];
      fwd: [number, number, number];
      colorHex: number;
    }
  | {
      kind: 'derez';
      cycleId: string;
      killerId: string | null;
      reason: 'crash' | 'disconnect';
      pos: [number, number, number];
      up: [number, number, number];
      colorHex: number;
    }
  | {
      kind: 'countdown_go';
    };

export interface ServerRoundOutcome {
  round: number;
  winnerId: string | null;
  winnerName: string | null;
  winnerIsBot: boolean;
  winnerColor: string | null;
  totalParticipants: number;
  roundDuration: number;
  forcedBySkip: boolean;
  statsById: Record<
    string,
    {
      survivalTime: number;
      boostsUsed: number;
      placement: number | null;
    }
  >;
}

export interface RoomWelcomePayload {
  playerId: string;
  phase: RoomPhase;
  round: number;
  levelId: LevelId;
  elapsed: number;
  countdown: number;
  intermission: number;
  nextLevelId: LevelId;
  waitingForNextRound: boolean;
  canForceNextRound: boolean;
  cycles: NetCycleMeta[];
  /** Full trail point arrays per alive cycle: flat [x, y, z, ux, uy, uz, ...] */
  trails: Record<string, number[]>;
  roster: RoomRosterEntry[];
  lastOutcome: ServerRoundOutcome | null;
}

// Client -> Server messages
export type ClientMessage =
  | { t: 'in'; s: number; b?: 1 }
  | { t: 'skip' }
  | { t: 'ping'; ts: number };

// Server -> Client messages
export type ServerMessage =
  | { t: 'welcome'; data: RoomWelcomePayload }
  | {
      t: 'round_start';
      round: number;
      levelId: LevelId;
      countdown: number;
      cycles: NetCycleMeta[];
      roster: RoomRosterEntry[];
    }
  | {
      t: 'snap';
      phase: RoomPhase;
      elapsed: number;
      countdown: number;
      intermission: number;
      canForceNextRound: boolean;
      cycles: CompactCycleTick[];
      /** Incremental trail points appended since previous snapshot: flat [x, y, z, ux, uy, uz, ...] */
      trailDeltas: Record<string, number[]>;
      events: SimEvent[];
    }
  | {
      t: 'roster';
      roster: RoomRosterEntry[];
      humans: number;
      maxPlayers: number;
      canForceNextRound: boolean;
    }
  | {
      t: 'round_end';
      outcome: ServerRoundOutcome;
      nextLevelId: LevelId;
      intermission: number;
      roster: RoomRosterEntry[];
    }
  | { t: 'pong'; ts: number }
  | { t: 'error'; code: 'ROOM_FULL' | 'INVALID'; message: string };

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function sanitizeNickname(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw
    .replace(/[^\w\s\-_.]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
  return cleaned.length > 0 ? cleaned : fallback;
}
