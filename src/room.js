// One Durable Object per job. It holds the job's open WebSockets and fans out new messages.
// Uses the WebSocket Hibernation API, so idle connections cost nothing.
import { DurableObject } from 'cloudflare:workers';

export class JobRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Answer keep-alive pings without waking the object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/connect') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const user = JSON.parse(request.headers.get('X-Groundline-User'));
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, [`u:${user.id}`]);
      server.serializeAttachment(user);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/broadcast' && request.method === 'POST') {
      this.send(await request.text());
      return new Response('ok');
    }
    if (url.pathname === '/kick' && request.method === 'POST') {
      const { userId } = await request.json();
      for (const ws of this.ctx.getWebSockets(`u:${userId}`)) ws.close(4403, 'Removed from job');
      return new Response('ok');
    }
    return new Response('Not found', { status: 404 });
  }

  send(text, except) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(text); } catch { /* socket already closing */ }
    }
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > 200) return;
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg.type === 'typing') {
      const user = ws.deserializeAttachment();
      this.send(JSON.stringify({ type: 'typing', name: user.name, userId: user.id }), ws);
    }
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, 'closing'); } catch { /* already closed */ }
  }
}
