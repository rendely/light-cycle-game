import { ArenaRoom } from './ArenaRoom.ts';
import type { WorkerEnv } from './env.d.ts';

export { ArenaRoom };

const GLOBAL_ROOM_NAME = 'global-sphere-cycle-room';

function buildCorsHeaders(request: Request, env: WorkerEnv): Headers {
  const headers = new Headers();
  const allowed = env.ALLOWED_ORIGIN || '*';
  const reqOrigin = request.headers.get('Origin');

  if (allowed === '*') {
    headers.set('Access-Control-Allow-Origin', '*');
  } else if (reqOrigin) {
    const allowedList = allowed.split(',').map((s) => s.trim());
    if (allowedList.includes(reqOrigin)) {
      headers.set('Access-Control-Allow-Origin', reqOrigin);
      headers.set('Vary', 'Origin');
    }
  }

  headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type');
  return headers;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const cors = buildCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === '/health' || url.pathname === '/ws') {
      const roomId = env.ARENA_ROOM.idFromName(GLOBAL_ROOM_NAME);
      const stub = env.ARENA_ROOM.get(roomId);
      const res = await stub.fetch(request);

      // WebSocket 101 upgrades must return the raw Response untouched
      if (res.status === 101) {
        return res;
      }

      const wrappedHeaders = new Headers(res.headers);
      cors.forEach((value, key) => wrappedHeaders.set(key, value));
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: wrappedHeaders,
      });
    }

    return new Response(
      JSON.stringify({ service: 'sphere-cycle-multiplayer', endpoints: ['/health', '/ws'] }),
      {
        status: 200,
        headers: {
          ...Object.fromEntries(cors.entries()),
          'content-type': 'application/json; charset=utf-8',
        },
      }
    );
  },
};
