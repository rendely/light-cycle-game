import { MP_HEALTH_TIMEOUT_MS, MP_INPUT_MIN_INTERVAL_MS } from '../constants.ts';
import {
  round2,
  type ClientMessage,
  type HealthResponse,
  type ServerMessage,
} from './protocol.ts';

export type BackendHealthStatus =
  | {
      reachable: true;
      pingMs: number;
      health: HealthResponse;
    }
  | {
      reachable: false;
    };

export interface MultiplayerClientCallbacks {
  onMessage: (msg: ServerMessage) => void;
  onPingUpdate: (pingMs: number) => void;
  onDisconnect: (reason: string, intentional: boolean) => void;
}

const NICKNAME_STORAGE_KEY = 'light_cycle_nickname';

export function getSavedNickname(): string {
  try {
    return (
      window.localStorage.getItem(NICKNAME_STORAGE_KEY) ??
      window.localStorage.getItem('sphere_cycle_nickname') ??
      ''
    );
  } catch {
    return '';
  }
}

export function saveNickname(name: string): void {
  try {
    window.localStorage.setItem(NICKNAME_STORAGE_KEY, name);
  } catch {
    // Ignore storage errors (private mode, etc.)
  }
}

export function resolveBackendBaseUrl(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const override = params.get('mp')?.trim();
    if (override) {
      return override.replace(/\/+$/, '');
    }
  } catch {
    // Ignore
  }

  const envUrl = (import.meta.env.VITE_MULTIPLAYER_URL as string | undefined)?.trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }

  return null;
}

function toWebSocketUrl(httpBaseUrl: string): string {
  if (httpBaseUrl.startsWith('https://')) {
    return `wss://${httpBaseUrl.slice('https://'.length)}`;
  }
  if (httpBaseUrl.startsWith('http://')) {
    return `ws://${httpBaseUrl.slice('http://'.length)}`;
  }
  return httpBaseUrl;
}

export class MultiplayerClient {
  private readonly baseUrl: string | null;
  private readonly callbacks: MultiplayerClientCallbacks;

  private ws: WebSocket | null = null;
  private intentionalClose = false;
  private pingTimer: number | null = null;
  private lastInputSentAt = 0;
  private lastSentSteer = 0;
  private livePingMs: number | null = null;
  private readonly handlePageHide: () => void;

  constructor(callbacks: MultiplayerClientCallbacks, baseUrlOverride?: string | null) {
    this.callbacks = callbacks;
    this.baseUrl =
      baseUrlOverride !== undefined ? baseUrlOverride : resolveBackendBaseUrl();

    this.handlePageHide = () => {
      if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
        this.intentionalClose = true;
        try {
          this.ws.close(1000, 'Tab closed');
        } catch {
          // Ignore
        }
      }
    };
    window.addEventListener('pagehide', this.handlePageHide);
    window.addEventListener('beforeunload', this.handlePageHide);
  }

  public isConfigured(): boolean {
    return Boolean(this.baseUrl);
  }

  public isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public getLivePingMs(): number | null {
    return this.livePingMs;
  }

  public async checkHealth(): Promise<BackendHealthStatus> {
    if (!this.baseUrl) {
      return { reachable: false };
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), MP_HEALTH_TIMEOUT_MS);
    const t0 = performance.now();

    try {
      const res = await fetch(`${this.baseUrl}/health`, {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        return { reachable: false };
      }
      const health = (await res.json()) as HealthResponse;
      if (!health || health.ok !== true) {
        return { reachable: false };
      }
      const pingMs = Math.max(1, Math.round(performance.now() - t0));
      this.livePingMs = pingMs;
      return { reachable: true, pingMs, health };
    } catch {
      return { reachable: false };
    } finally {
      window.clearTimeout(timer);
    }
  }

  public connect(nickname: string): boolean {
    if (!this.baseUrl) return false;
    this.disconnect();

    this.intentionalClose = false;
    this.lastInputSentAt = 0;
    this.lastSentSteer = 0;

    const wsBase = toWebSocketUrl(this.baseUrl);
    const url = `${wsBase}/ws?name=${encodeURIComponent(nickname)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.startHeartbeat();
      this.send({ t: 'ping', ts: Date.now() });
    });

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws || typeof ev.data !== 'string') return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(ev.data) as ServerMessage;
      } catch {
        return;
      }

      if (msg.t === 'pong') {
        const rtt = Math.max(1, Date.now() - msg.ts);
        this.livePingMs = rtt;
        this.callbacks.onPingUpdate(rtt);
        return;
      }

      this.callbacks.onMessage(msg);
    });

    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      this.stopHeartbeat();
      this.ws = null;
      const wasIntentional = this.intentionalClose;
      this.intentionalClose = false;
      const reason = ev.reason || (ev.code === 4001 ? 'Room full' : 'Connection closed');
      this.callbacks.onDisconnect(reason, wasIntentional);
    });

    ws.addEventListener('error', () => {
      // Browser fires close immediately after error; handled there
    });

    return true;
  }

  public disconnect(): void {
    this.stopHeartbeat();
    if (this.ws) {
      this.intentionalClose = true;
      const old = this.ws;
      this.ws = null;
      try {
        old.close(1000, 'Left room');
      } catch {
        // Ignore
      }
    }
  }

  public sendInput(rawSteer: number, boost = false): void {
    if (!this.isConnected()) return;
    const steer = round2(Math.max(-1, Math.min(1, rawSteer)));
    const now = performance.now();
    const dt = now - this.lastInputSentAt;

    const returnedToZero = steer === 0 && this.lastSentSteer !== 0;
    const flippedSign = steer * this.lastSentSteer < 0;
    const deltaEnough = Math.abs(steer - this.lastSentSteer) >= 0.03;

    if (!boost && !returnedToZero && !flippedSign) {
      if (!deltaEnough || dt < MP_INPUT_MIN_INTERVAL_MS) {
        return;
      }
    }

    this.lastInputSentAt = now;
    this.lastSentSteer = steer;
    const msg: ClientMessage = boost ? { t: 'in', s: steer, b: 1 } : { t: 'in', s: steer };
    this.send(msg);
  }

  public sendSkipRound(): void {
    if (!this.isConnected()) return;
    this.send({ t: 'skip' });
  }

  public dispose(): void {
    this.disconnect();
    window.removeEventListener('pagehide', this.handlePageHide);
    window.removeEventListener('beforeunload', this.handlePageHide);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = window.setInterval(() => {
      if (this.isConnected()) {
        this.send({ t: 'ping', ts: Date.now() });
      }
    }, 4500);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private send(msg: ClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      // Ignore send errors on closing sockets
    }
  }
}
