// Realm Rush rooms: a tiny relay so friends can play together on any network.
// Each 4-letter room code gets its own Durable Object. The host's game state goes to
// every guest, and each guest's input goes to the host. Nothing is stored.
const MAX_GUESTS = 3;
const ALLOWED_ORIGINS = ['https://thomasmun.github.io'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/room\/([A-Z]{4})$/);
    if (!m) return new Response('Realm Rush rooms are running.', { status: 200 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    const origin = req.headers.get('Origin') || '';
    if (env.ALLOW_ANY_ORIGIN !== '1' && !ALLOWED_ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

export class Room {
  constructor(ctx) { this.ctx = ctx; }

  info(ws) { try { return ws.deserializeAttachment() || {}; } catch (e) { return {}; } }
  others(ws) { return this.ctx.getWebSockets().filter(s => s !== ws); }
  send(ws, msg) { try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch (e) {} }

  async fetch(req) {
    const url = new URL(req.url);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'guest';
    const id = String(url.searchParams.get('id') || '').slice(0, 40) || crypto.randomUUID();
    const open = this.ctx.getWebSockets();
    const hostOn = open.some(s => this.info(s).role === 'host');
    const guests = open.filter(s => this.info(s).role === 'guest').length;

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    const refuse = code => { this.send(server, { t: 'err', e: code }); server.close(4000, code); return new Response(null, { status: 101, webSocket: client }); };
    if (role === 'host' && hostOn) return refuse('unavailable-id');
    if (role === 'guest' && !hostOn) return refuse('no-room');
    if (role === 'guest' && guests >= MAX_GUESTS) return refuse('full');

    server.serializeAttachment({ role, id });
    this.send(server, { t: 'hello', id });
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 8000) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.t !== 'pres' || typeof m.p !== 'object') return;
    const me = this.info(ws);
    const out = JSON.stringify({ t: 'pres', from: me.id, p: m.p });
    // host -> every guest; guest -> host only
    for (const s of this.others(ws)) {
      const r = this.info(s).role;
      if (me.role === 'host' ? r === 'guest' : r === 'host') this.send(s, out);
    }
  }

  webSocketClose(ws) { this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    const me = this.info(ws);
    if (!me.id) return;
    for (const s of this.others(ws)) this.send(s, { t: 'leave', from: me.id });
    try { ws.close(1000, 'bye'); } catch (e) {}
  }
}
