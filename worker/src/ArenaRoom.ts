import {
  MP_HEARTBEAT_TIMEOUT_MS,
  MP_SIM_DT,
  MP_SIM_TICK_HZ,
} from '../../src/game/constants.ts';
import type { ClientMessage, ServerMessage } from '../../src/game/net/protocol.ts';
import { MatchSimulation } from '../../src/game/sim/MatchSimulation.ts';
import type { CfWebSocket, DurableObjectState, WorkerEnv } from './env.d.ts';

interface SocketAttachment {
  playerId: string;
}

export class ArenaRoom {
  private readonly ctx: DurableObjectState;
  private readonly env: WorkerEnv;
  private readonly sim = new MatchSimulation();
  private readonly sockets = new Map<string, CfWebSocket>();

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private lastTickMs = 0;
  private simAccumulator = 0;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    this.ctx = ctx;
    this.env = env;

    // Defensive cleanup if DO ever woke from hibernation with orphaned sockets
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1012, 'Room restarted');
      } catch {
        // Ignore already-closed sockets
      }
    }
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return new Response(JSON.stringify(this.sim.getHealth()), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }

    if (url.pathname === '/ws') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      const rawName = url.searchParams.get('name');
      const playerId = `p-${crypto.randomUUID().slice(0, 8)}`;
      const result = this.sim.addHuman(playerId, rawName, Date.now());

      if (!result.ok) {
        server.accept();
        this.send(server, {
          t: 'error',
          code: result.code,
          message: result.message,
        });
        server.close(4001, result.message);
        return new Response(null, { status: 101, webSocket: client });
      }

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ playerId } satisfies SocketAttachment);
      this.sockets.set(playerId, server);

      this.send(server, { t: 'welcome', data: result.welcome });
      this.broadcastMessages(result.broadcasts, playerId);
      this.ensureTickLoop();

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not Found', { status: 404 });
  }

  public webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): void {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !att.playerId) return;
    if (!this.sockets.has(att.playerId)) {
      try {
        ws.close(1012, 'Session expired');
      } catch {
        // Ignore
      }
      return;
    }

    if (typeof message !== 'string') return;
    let parsed: ClientMessage;
    try {
      parsed = JSON.parse(message) as ClientMessage;
    } catch {
      return;
    }

    const now = Date.now();
    switch (parsed.t) {
      case 'in': {
        this.sim.setHumanInput(att.playerId, parsed.s, Boolean(parsed.b), now);
        break;
      }
      case 'skip': {
        this.sim.touchHuman(att.playerId, now);
        const msgs = this.sim.requestForceNextRound(att.playerId);
        this.broadcastMessages(msgs);
        break;
      }
      case 'ping': {
        this.sim.touchHuman(att.playerId, now);
        this.send(ws, { t: 'pong', ts: parsed.ts });
        break;
      }
    }
  }

  public webSocketClose(ws: CfWebSocket): void {
    this.handleDisconnect(ws);
  }

  public webSocketError(ws: CfWebSocket): void {
    this.handleDisconnect(ws);
  }

  private handleDisconnect(ws: CfWebSocket): void {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att || !att.playerId) return;

    const tracked = this.sockets.get(att.playerId);
    if (tracked !== ws) return;

    this.sockets.delete(att.playerId);
    const msgs = this.sim.removeHuman(att.playerId);
    this.broadcastMessages(msgs);

    if (!this.sim.isActive()) {
      this.stopTickLoop();
    }
  }

  private ensureTickLoop(): void {
    if (this.tickTimer !== null || !this.sim.isActive()) return;
    this.lastTickMs = Date.now();
    this.simAccumulator = 0;

    const intervalMs = Math.round(1000 / MP_SIM_TICK_HZ);
    this.tickTimer = setInterval(() => {
      this.onTick();
    }, intervalMs);
  }

  private stopTickLoop(): void {
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.simAccumulator = 0;
  }

  private onTick(): void {
    if (!this.sim.isActive()) {
      this.stopTickLoop();
      return;
    }

    const now = Date.now();

    // Evict clients whose network silently dropped without a clean WS close
    const staleIds = this.sim.getStaleHumanIds(now, MP_HEARTBEAT_TIMEOUT_MS);
    for (const staleId of staleIds) {
      const ws = this.sockets.get(staleId);
      this.sockets.delete(staleId);
      if (ws) {
        try {
          ws.close(4002, 'Heartbeat timeout');
        } catch {
          // Ignore
        }
      }
      const msgs = this.sim.removeHuman(staleId);
      this.broadcastMessages(msgs);
    }

    if (!this.sim.isActive()) {
      this.stopTickLoop();
      return;
    }

    const elapsedSec = Math.min(0.12, Math.max(0.005, (now - this.lastTickMs) / 1000));
    this.lastTickMs = now;
    this.simAccumulator += elapsedSec;

    // Cap steps per interval to avoid spiral of death
    let steps = 0;
    while (this.simAccumulator >= MP_SIM_DT * 0.85 && steps < 2) {
      this.simAccumulator = Math.max(0, this.simAccumulator - MP_SIM_DT);
      const msgs = this.sim.step(MP_SIM_DT);
      this.broadcastMessages(msgs);
      steps += 1;
    }
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Closed sockets are cleaned up by close/error handlers
    }
  }

  private broadcastMessages(msgs: readonly ServerMessage[], excludePlayerId?: string): void {
    if (msgs.length === 0 || this.sockets.size === 0) return;

    for (const msg of msgs) {
      const payload = JSON.stringify(msg);
      for (const [playerId, ws] of this.sockets.entries()) {
        if (excludePlayerId && playerId === excludePlayerId) continue;
        try {
          ws.send(payload);
        } catch {
          // Ignore dead socket; close/error handler or heartbeat cleans it up
        }
      }
    }
  }

  public getAllowedOrigin(): string {
    return this.env.ALLOWED_ORIGIN || '*';
  }
}
