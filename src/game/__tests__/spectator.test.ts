import { describe, expect, it } from 'vitest';
import { SpectatorController } from '../SpectatorController.ts';
import { RoundManager } from '../RoundManager.ts';
import type { ControlType, ParticipantSummary } from '../types.ts';

function makeParticipant(
  id: string,
  controlType: ControlType,
  alive = true,
  name = id.toUpperCase()
): ParticipantSummary {
  return {
    id,
    name,
    controlType,
    alive,
    colorHex: 0x00f0ff,
    cssColor: '#00f0ff',
  };
}

describe('SpectatorController', () => {
  it('holds during derez delay after local elimination, then locks onto alive killer or first remaining cycle', () => {
    const spectator = new SpectatorController({ derezHoldSec: 0.75, targetDerezHoldSec: 0.65 });
    const roster = [
      makeParticipant('player', 'local', false, 'YOU'),
      makeParticipant('ai-1', 'ai', true, 'CLU-01'),
      makeParticipant('ai-2', 'ai', true, 'VEX-02'),
      makeParticipant('ai-3', 'ai', true, 'SOL-03'),
    ];

    spectator.onLocalEliminated('ai-2', roster, 'player');

    // Still inside derez hold window
    const holdStep = spectator.update(0.4, roster, 'player');
    expect(holdStep.isSpectating).toBe(true);
    expect(holdStep.isHoldingDerez).toBe(true);
    expect(holdStep.target).toBeNull();
    expect(holdStep.total).toBe(3);

    // Hold finishes -> auto-locks onto killer (ai-2)
    const lockStep = spectator.update(0.4, roster, 'player');
    expect(lockStep.isSpectating).toBe(true);
    expect(lockStep.isHoldingDerez).toBe(false);
    expect(lockStep.targetChanged).toBe(true);
    expect(lockStep.target?.id).toBe('ai-2');
    expect(lockStep.index).toBe(1);
    expect(lockStep.total).toBe(3);

    // Subsequent ticks stay locked on same target
    const steadyStep = spectator.update(0.016, roster, 'player');
    expect(steadyStep.targetChanged).toBe(false);
    expect(steadyStep.target?.id).toBe('ai-2');
  });

  it('falls back to first remaining cycle when killer is also eliminated', () => {
    const spectator = new SpectatorController({ derezHoldSec: 0.5 });
    const roster = [
      makeParticipant('player', 'local', false),
      makeParticipant('ai-1', 'ai', true),
      makeParticipant('ai-2', 'ai', false), // killer also died in mutual crash
      makeParticipant('ai-3', 'ai', true),
    ];

    spectator.onLocalEliminated('ai-2', roster, 'player');
    const res = spectator.update(0.6, roster, 'player');
    expect(res.target?.id).toBe('ai-1');
    expect(res.index).toBe(0);
    expect(res.total).toBe(2);
  });

  it('prioritizes human players over AI when auto-selecting in multiplayer setups', () => {
    const spectator = new SpectatorController({ derezHoldSec: 0.5 });
    const roster = [
      makeParticipant('local-1', 'local', false),
      makeParticipant('ai-1', 'ai', true),
      makeParticipant('remote-1', 'remote', true),
      makeParticipant('remote-2', 'remote', true),
    ];

    // Even if an AI eliminated the local player, auto-spectate prioritizes alive humans
    spectator.onLocalEliminated('ai-1', roster, 'local-1');
    const res = spectator.update(0.6, roster, 'local-1');
    expect(res.target?.id).toBe('remote-1');
    expect(res.index).toBe(0);

    // Targets list places remote humans before AI
    const targets = spectator.getSpectatableTargets(roster, 'local-1');
    expect(targets.map((t) => t.id)).toEqual(['remote-1', 'remote-2', 'ai-1']);

    // If a specific remote human killed local player, prefer that human
    const specKiller = new SpectatorController({ derezHoldSec: 0.5 });
    specKiller.onLocalEliminated('remote-2', roster, 'local-1');
    const killerRes = specKiller.update(0.6, roster, 'local-1');
    expect(killerRes.target?.id).toBe('remote-2');
    expect(killerRes.index).toBe(1);
  });

  it('cycles forward and backward with wrap-around and cancels active derez hold immediately', () => {
    const spectator = new SpectatorController({ derezHoldSec: 0.75 });
    const roster = [
      makeParticipant('player', 'local', false),
      makeParticipant('ai-1', 'ai', true),
      makeParticipant('ai-2', 'ai', true),
      makeParticipant('ai-3', 'ai', true),
    ];

    spectator.onLocalEliminated(null, roster, 'player');
    const duringHold = spectator.update(0.1, roster, 'player');
    expect(duringHold.isHoldingDerez).toBe(true);

    // Manual cycle immediately skips derez hold
    const c1 = spectator.cycle(1, roster, 'player');
    expect(c1.target?.id).toBe('ai-1');
    expect(c1.targetChanged).toBe(true);
    expect(c1.index).toBe(0);

    const c2 = spectator.cycle(1, roster, 'player');
    expect(c2.target?.id).toBe('ai-2');
    expect(c2.index).toBe(1);

    const c3 = spectator.cycle(1, roster, 'player');
    expect(c3.target?.id).toBe('ai-3');
    expect(c3.index).toBe(2);

    // Wrap forward
    const wrapFwd = spectator.cycle(1, roster, 'player');
    expect(wrapFwd.target?.id).toBe('ai-1');
    expect(wrapFwd.index).toBe(0);

    // Wrap backward
    const wrapBack = spectator.cycle(-1, roster, 'player');
    expect(wrapBack.target?.id).toBe('ai-3');
    expect(wrapBack.index).toBe(2);
  });

  it('auto-advances after brief hold when the currently spectated cycle dies', () => {
    const spectator = new SpectatorController({ derezHoldSec: 0.5, targetDerezHoldSec: 0.65 });
    const roster = [
      makeParticipant('player', 'local', false),
      makeParticipant('ai-1', 'ai', true),
      makeParticipant('ai-2', 'ai', true),
      makeParticipant('ai-3', 'ai', true),
    ];

    spectator.onLocalEliminated('ai-1', roster, 'player');
    const locked = spectator.update(0.6, roster, 'player');
    expect(locked.target?.id).toBe('ai-1');

    // ai-1 gets derezzed
    roster[1].alive = false;
    const hold = spectator.update(0.2, roster, 'player');
    expect(hold.isSpectating).toBe(true);
    expect(hold.isHoldingDerez).toBe(true);
    expect(hold.target).toBeNull();

    // After target derez hold expires, moves to next alive target
    const next = spectator.update(0.5, roster, 'player');
    expect(next.isHoldingDerez).toBe(false);
    expect(next.targetChanged).toBe(true);
    expect(next.target?.id).toBe('ai-2');
  });

  it('auto-spectates alive participants in pure spectator mode (localPlayerId = null)', () => {
    const spectator = new SpectatorController({ derezHoldSec: 0.75 });
    const roster = [
      makeParticipant('remote-1', 'remote', true),
      makeParticipant('ai-1', 'ai', true),
    ];

    const step = spectator.update(0.016, roster, null);
    expect(step.isSpectating).toBe(true);
    expect(step.isHoldingDerez).toBe(false);
    expect(step.targetChanged).toBe(true);
    expect(step.target?.id).toBe('remote-1');
    expect(step.total).toBe(2);
  });
});

describe('RoundManager', () => {
  it('keeps round running while >= 2 cycles remain after local death and ends when <= 1 remain', () => {
    const rm = new RoundManager({ roundEndDelaySec: 0.75, canClientForceNextRound: true });
    const roster = [
      makeParticipant('player', 'local', true, 'YOU'),
      makeParticipant('ai-1', 'ai', true, 'CLU-01'),
      makeParticipant('ai-2', 'ai', true, 'VEX-02'),
    ];

    rm.startRound(1, roster, 'player');

    // Step 5 seconds with everyone alive
    let res = rm.step(5.0, roster, { boostsUsed: 2 });
    expect(res.roundJustTriggeredEnd).toBe(false);
    expect(res.outcome).toBeNull();
    expect(rm.isEnding()).toBe(false);

    // Local player dies at t=5.0 while 2 AIs remain alive
    roster[0].alive = false;
    rm.recordElimination('player', 'ai-1', 2);

    res = rm.step(1.0, roster);
    expect(res.roundJustTriggeredEnd).toBe(false);
    expect(res.outcome).toBeNull();
    expect(rm.isEnding()).toBe(false);

    // ai-2 dies at t=9.0 -> only ai-1 remains
    res = rm.step(3.0, roster);
    expect(res.roundJustTriggeredEnd).toBe(false);
    roster[2].alive = false;
    rm.recordElimination('ai-2', 'ai-1', 1);

    res = rm.step(0.2, roster);
    expect(res.roundJustTriggeredEnd).toBe(true);
    expect(res.winner?.id).toBe('ai-1');
    expect(res.outcome).toBeNull();
    expect(rm.isEnding()).toBe(true);

    // Round end delay finishes
    res = rm.step(0.6, roster);
    expect(res.outcome).not.toBeNull();
    expect(res.outcome!.localWon).toBe(false);
    expect(res.outcome!.winnerId).toBe('ai-1');
    expect(res.outcome!.winnerName).toBe('CLU-01');
    expect(res.outcome!.localPlacement).toBe(3);
    expect(res.outcome!.totalParticipants).toBe(3);
    // Personal survival stats frozen at elimination time (5.0s), while roundDuration kept advancing
    expect(res.outcome!.localSurvivalTime).toBeCloseTo(5.0, 4);
    expect(res.outcome!.localBoostsUsed).toBe(2);
    expect(res.outcome!.roundDuration).toBeCloseTo(9.8, 4);
  });

  it('reports local victory and mutual derez outcomes accurately', () => {
    // Victory
    const rmWin = new RoundManager({ roundEndDelaySec: 0.5 });
    const winRoster = [
      makeParticipant('player', 'local', true, 'YOU'),
      makeParticipant('ai-1', 'ai', true, 'CLU-01'),
    ];
    rmWin.startRound(2, winRoster, 'player');
    rmWin.step(3.0, winRoster, { boostsUsed: 1 });
    winRoster[1].alive = false;
    rmWin.recordElimination('ai-1', 'player', 0);

    const trig = rmWin.step(0.1, winRoster, { boostsUsed: 1 });
    expect(trig.roundJustTriggeredEnd).toBe(true);
    expect(trig.winner?.id).toBe('player');

    const fin = rmWin.step(0.5, winRoster, { boostsUsed: 1 });
    expect(fin.outcome?.localWon).toBe(true);
    expect(fin.outcome?.localPlacement).toBe(1);
    expect(fin.outcome?.winnerId).toBe('player');
    expect(fin.outcome?.localBoostsUsed).toBe(1);

    // Mutual derez (0 survivors)
    const rmDraw = new RoundManager({ roundEndDelaySec: 0.5 });
    const drawRoster = [
      makeParticipant('player', 'local', true, 'YOU'),
      makeParticipant('ai-1', 'ai', true, 'CLU-01'),
    ];
    rmDraw.startRound(3, drawRoster, 'player');
    rmDraw.step(4.0, drawRoster);
    drawRoster[0].alive = false;
    drawRoster[1].alive = false;
    rmDraw.recordElimination('player', 'ai-1', 1);
    rmDraw.recordElimination('ai-1', 'player', 1);

    const drawTrig = rmDraw.step(0.1, drawRoster);
    expect(drawTrig.roundJustTriggeredEnd).toBe(true);
    expect(drawTrig.winner).toBeNull();

    const drawFin = rmDraw.step(0.5, drawRoster);
    expect(drawFin.outcome?.localWon).toBe(false);
    expect(drawFin.outcome?.winnerId).toBeNull();
    expect(drawFin.outcome?.winnerName).toBeNull();
  });

  it('enforces canForceNextRound across single-player, multiplayer, host policy, and ending states', () => {
    const rm = new RoundManager({ roundEndDelaySec: 0.75, canClientForceNextRound: true });
    const roster = [
      makeParticipant('local-1', 'local', true),
      makeParticipant('remote-1', 'remote', true),
      makeParticipant('ai-1', 'ai', true),
      makeParticipant('ai-2', 'ai', true),
    ];
    rm.startRound(1, roster, 'local-1');

    // Local player alive -> false
    expect(rm.canForceNextRound(roster)).toBe(false);

    // Local player dies, but remote human player is still alive -> false
    roster[0].alive = false;
    expect(rm.canForceNextRound(roster)).toBe(false);

    // Remote human also dies while 2 AIs remain -> true!
    roster[1].alive = false;
    expect(rm.canForceNextRound(roster)).toBe(true);

    // Non-host multiplayer client policy -> false
    rm.setPolicy({ canClientForceNextRound: false });
    expect(rm.canForceNextRound(roster)).toBe(false);
    rm.setPolicy({ canClientForceNextRound: true });
    expect(rm.canForceNextRound(roster)).toBe(true);

    // Once round is already ending (<= 1 alive), canForceNextRound becomes false
    roster[2].alive = false;
    rm.step(0.016, roster);
    expect(rm.isEnding()).toBe(true);
    expect(rm.canForceNextRound(roster)).toBe(false);
  });
});
