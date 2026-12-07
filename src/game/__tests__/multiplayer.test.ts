import { describe, expect, it } from 'vitest';
import {
  CYCLE_CONFIGS,
  MAX_MULTIPLAYER_PLAYERS,
  MIN_MATCH_PLAYERS,
  MP_SIM_DT,
  PLAYER_PALETTE,
  ROUND_COUNTDOWN_SEC,
  getBotNameForColor,
} from '../constants.ts';
import { LEVELS } from '../levels/index.ts';
import { MatchSimulation } from '../sim/MatchSimulation.ts';

describe('20-Player Palette, Bot Naming & Multi-Arena Spawns', () => {
  it('provides 20 distinct color slots and clear Bot-<Color> naming in Solo and Multiplayer', () => {
    expect(PLAYER_PALETTE.length).toBe(MAX_MULTIPLAYER_PLAYERS);
    const names = new Set(PLAYER_PALETTE.map((c) => c.colorName));
    expect(names.size).toBe(MAX_MULTIPLAYER_PLAYERS);

    const soloBots = CYCLE_CONFIGS.filter((c) => c.controlType === 'ai');
    expect(soloBots.length).toBe(3);
    for (const bot of soloBots) {
      expect(bot.name).toBe(`Bot-${bot.colorName}`);
    }
    expect(getBotNameForColor('Yellow')).toBe('Bot-Yellow');
  });

  for (const level of LEVELS) {
    it(`generates 20 valid, well-spaced on-surface spawns for ${level.name} (${level.id})`, () => {
      const spawns = level.getSpawns(MAX_MULTIPLAYER_PLAYERS);
      expect(spawns.length).toBe(MAX_MULTIPLAYER_PLAYERS);

      for (let i = 0; i < spawns.length; i++) {
        const sp = spawns[i];
        expect(Math.abs(level.signedDistance(sp.pos))).toBeLessThan(0.15);
        const up = level.inwardNormal(sp.pos);
        expect(Math.abs(sp.fwd.dot(up))).toBeLessThan(1e-2);
        expect(sp.fwd.length()).toBeCloseTo(1, 3);

        for (let j = i + 1; j < spawns.length; j++) {
          expect(sp.pos.distanceTo(spawns[j].pos)).toBeGreaterThan(5.0);
        }
      }
    });
  }
});

describe('MatchSimulation (Single Room, 20 Players, Min-4 Bots, Mid-Round Spectate & Disconnect)', () => {
  it('starts immediately with 1 human + 3 color-named bots and idles when empty', () => {
    const sim = new MatchSimulation();
    expect(sim.getPhase()).toBe('idle');
    expect(sim.isActive()).toBe(false);

    const join = sim.addHuman('h1', 'Alice');
    expect(join.ok).toBe(true);
    if (!join.ok) return;

    expect(sim.getPhase()).toBe('countdown');
    expect(join.welcome.waitingForNextRound).toBe(false);
    expect(join.welcome.cycles.length).toBe(MIN_MATCH_PLAYERS);

    const bots = join.welcome.cycles.filter((c) => c.controlType === 'ai');
    expect(bots.length).toBe(3);
    for (const bot of bots) {
      expect(bot.name).toBe(`Bot-${bot.colorName}`);
      expect(bot.colorName).not.toBe(
        join.welcome.cycles.find((c) => c.id === 'h1')!.colorName
      );
    }

    // Last human leaves -> room returns to idle so DO can hibernate
    sim.removeHuman('h1');
    expect(sim.getHumanCount()).toBe(0);
    expect(sim.getPhase()).toBe('idle');
    expect(sim.isActive()).toBe(false);
  });

  it('places mid-round joiners into spectator mode with trail history until the next round', () => {
    const sim = new MatchSimulation();
    const h1 = sim.addHuman('h1', 'Alice');
    expect(h1.ok).toBe(true);

    // Advance past 3s countdown + 0.5s of active play so trails accumulate
    const totalTicks = Math.ceil((ROUND_COUNTDOWN_SEC + 0.5) / MP_SIM_DT);
    for (let i = 0; i < totalTicks; i++) {
      sim.step(MP_SIM_DT);
    }
    expect(sim.getPhase()).toBe('playing');

    // Second human joins mid-round
    const h2 = sim.addHuman('h2', 'Bob');
    expect(h2.ok).toBe(true);
    if (!h2.ok) return;

    expect(h2.welcome.waitingForNextRound).toBe(true);
    expect(h2.welcome.cycles.some((c) => c.id === 'h2')).toBe(false);
    // Mid-round joiner receives synced trail history of alive riders
    expect(Object.keys(h2.welcome.trails).length).toBeGreaterThan(0);

    // Appears in roster as 'spectating'
    const bobRoster = h2.welcome.roster.find((r) => r.id === 'h2');
    expect(bobRoster?.status).toBe('spectating');
    expect(bobRoster?.name).toBe('Bob');
  });

  it('derezzes immediately and removes player from roster when they close their tab', () => {
    const sim = new MatchSimulation();
    sim.addHuman('h1', 'Alice');

    // Advance into playing phase
    const ticks = Math.ceil((ROUND_COUNTDOWN_SEC + 0.2) / MP_SIM_DT);
    for (let i = 0; i < ticks; i++) {
      sim.step(MP_SIM_DT);
    }

    // Add second human (spectating) so room stays active when Alice leaves
    sim.addHuman('h2', 'Bob');

    expect(sim.getRoster().some((r) => r.id === 'h1')).toBe(true);

    const msgs = sim.removeHuman('h1');
    const snap = msgs.find((m) => m.t === 'snap');
    expect(snap).toBeDefined();
    if (snap && snap.t === 'snap') {
      const derezEv = snap.events.find((e) => e.kind === 'derez' && e.cycleId === 'h1');
      expect(derezEv).toBeDefined();
      if (derezEv && derezEv.kind === 'derez') {
        expect(derezEv.reason).toBe('disconnect');
      }
      const aliceTick = snap.cycles.find((c) => c[0] === 'h1');
      expect(aliceTick?.[1]).toBe(0); // dead immediately
    }

    // Alice is completely removed from the live player list
    expect(sim.getRoster().some((r) => r.id === 'h1')).toBe(false);
    expect(sim.getHumanCount()).toBe(1);

    // Since Alice (only active human) died and 3 bots remain, Bob can click Next Round!
    expect(sim.canForceNextRound()).toBe(true);
    const skipMsgs = sim.requestForceNextRound('h2');
    expect(skipMsgs.length).toBe(1);
    expect(skipMsgs[0].t).toBe('round_start');
    if (skipMsgs[0].t === 'round_start') {
      expect(skipMsgs[0].round).toBe(2);
      expect(skipMsgs[0].levelId).toBe('cylinder');
      // Bob is now an active rider with 3 bots = 4 total
      expect(skipMsgs[0].cycles.some((c) => c.id === 'h2')).toBe(true);
      expect(skipMsgs[0].cycles.length).toBe(4);
    }
  });

  it('scales bot backfill down to 0 at 4+ humans and rejects the 21st human as ROOM_FULL', () => {
    const sim = new MatchSimulation();
    // Join 20 humans during Round 1
    for (let i = 1; i <= MAX_MULTIPLAYER_PLAYERS; i++) {
      const res = sim.addHuman(`h-${i}`, `Player${i}`);
      expect(res.ok).toBe(true);
    }

    expect(sim.getHealth().full).toBe(true);
    expect(sim.getHealth().humans).toBe(MAX_MULTIPLAYER_PLAYERS);

    const overflow = sim.addHuman('h-21', 'Overflow');
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) {
      expect(overflow.code).toBe('ROOM_FULL');
    }

    // Advance past countdown, remove h-1 (only active human in Round 1) so bots remain,
    // then have h-2 skip to Round 2 with all 19 remaining humans and 0 bots!
    const ticks = Math.ceil((ROUND_COUNTDOWN_SEC + 0.2) / MP_SIM_DT);
    for (let i = 0; i < ticks; i++) {
      sim.step(MP_SIM_DT);
    }
    sim.removeHuman('h-1');
    expect(sim.canForceNextRound()).toBe(true);

    // Add 20th human back before skipping so Round 2 starts with 20 humans and 0 bots
    const join20 = sim.addHuman('h-20b', 'Player20B');
    expect(join20.ok).toBe(true);

    const nextRoundMsgs = sim.requestForceNextRound('h-2');
    expect(nextRoundMsgs.length).toBe(1);
    const rs = nextRoundMsgs[0];
    expect(rs.t).toBe('round_start');
    if (rs.t === 'round_start') {
      expect(rs.cycles.length).toBe(MAX_MULTIPLAYER_PLAYERS);
      expect(rs.cycles.filter((c) => c.controlType === 'ai').length).toBe(0);
    }

    // Step 20-player match through countdown + 1s of live simulation without errors
    const playTicks = Math.ceil((ROUND_COUNTDOWN_SEC + 1.0) / MP_SIM_DT);
    for (let i = 0; i < playTicks; i++) {
      const out = sim.step(MP_SIM_DT);
      expect(out.length).toBeGreaterThan(0);
    }
  });
});
