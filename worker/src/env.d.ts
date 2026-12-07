// Minimal Cloudflare Workers & Durable Objects runtime ambient types
// (keeps worker typecheck self-contained without requiring network installs)

export interface CfWebSocket extends WebSocket {
  accept(): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface DurableObjectState {
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): CfWebSocket[];
}

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface WorkerEnv {
  ARENA_ROOM: DurableObjectNamespace;
  ALLOWED_ORIGIN?: string;
}

declare global {
  class WebSocketPair {
    0: CfWebSocket;
    1: CfWebSocket;
  }

  interface ResponseInit {
    webSocket?: WebSocket;
  }
}
