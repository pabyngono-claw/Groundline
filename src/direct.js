// Direct messages between two people: crew, admins and supplier contacts. Live updates use the same
// Durable Object class as project chats, one per conversation.
import { HttpError, json, str, readJson, route, now } from './http.js';
import { clientIdOf } from './core.js';

const dmRoom = (env, id) => env.JOB_ROOM.get(env.JOB_ROOM.idFromName(`dm:${id}`));

// People this person may message. Admins: everyone. Supplier contacts: everyone except other suppliers' contacts.
// Everyone else: admins, people on a shared project, and supplier contacts.
async function contacts(env, user) {
  const me = await env.DB.prepare('SELECT supplier_id FROM users WHERE id = ?').bind(user.id).first();
  let where;
  if (user.role === 'admin') where = '1';
  else if (me.supplier_id) where = 'u.supplier_id IS NULL';
  else where = `(u.role = 'admin' OR u.supplier_id IS NOT NULL OR u.id IN (SELECT m2.user_id FROM members m1 JOIN members m2 ON m2.job_id = m1.job_id WHERE m1.user_id = ?1))`;
  const { results } = await env.DB.prepare(`SELECT u.id, u.name, u.role, u.supplier_id, s.name AS supplier_name FROM users u LEFT JOIN suppliers s ON s.id = u.supplier_id
    WHERE u.disabled = 0 AND u.id != ?1 AND ${where} ORDER BY u.name`).bind(user.id).all();
  return results.map((u) => ({ id: u.id, name: u.name, admin: u.role === 'admin', supplier: u.supplier_id ? { id: u.supplier_id, name: u.supplier_name } : null }));
}

async function memberOf(env, convId, user) {
  return !!(await env.DB.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').bind(convId, user.id).first());
}
const SELECT = `SELECT d.id, d.conversation_id, d.user_id, u.name AS user_name, d.body, d.client_id, d.created_at FROM direct_messages d JOIN users u ON u.id = d.user_id`;
const shape = (d) => ({ id: d.id, conversationId: d.conversation_id, kind: 'text', body: d.body, createdAt: d.created_at, clientId: d.client_id || undefined, user: { id: d.user_id, name: d.user_name }, photo: null });

route('GET', '/api/contacts', async (req, env, ctx, { user }) => json({ contacts: await contacts(env, user) }));

route('GET', '/api/conversations', async (req, env, ctx, { user }) => {
  // The projects this conversation is about: for crews, the projects both people are on; for admins, the other person's projects.
  const projects = user.role === 'admin'
    ? `(SELECT json_group_array(json_object('id', j.id, 'name', j.name)) FROM members m JOIN jobs j ON j.id = m.job_id WHERE m.user_id = o.id)`
    : `(SELECT json_group_array(json_object('id', j.id, 'name', j.name)) FROM members m1 JOIN members m2 ON m2.job_id = m1.job_id AND m2.user_id = o.id JOIN jobs j ON j.id = m1.job_id WHERE m1.user_id = ?1)`;
  const { results } = await env.DB.prepare(`SELECT c.id, o.id AS other_id, o.name AS other_name, o.supplier_id, s.name AS supplier_name, me.last_read_id,
      lm.body AS last_body, lm.created_at AS last_at, lm.user_id AS last_user, ${projects} AS projects,
      (SELECT COUNT(*) FROM direct_messages d WHERE d.conversation_id = c.id AND d.id > me.last_read_id AND d.user_id != ?1) AS unread
    FROM conversation_members me JOIN conversations c ON c.id = me.conversation_id
    JOIN conversation_members om ON om.conversation_id = c.id AND om.user_id != ?1 JOIN users o ON o.id = om.user_id LEFT JOIN suppliers s ON s.id = o.supplier_id
    LEFT JOIN direct_messages lm ON lm.id = (SELECT MAX(id) FROM direct_messages WHERE conversation_id = c.id)
    WHERE me.user_id = ?1 ORDER BY COALESCE(lm.created_at, c.created_at) DESC`).bind(user.id).all();
  return json({ conversations: results.map((r) => ({ id: r.id, other: { id: r.other_id, name: r.other_name, supplier: r.supplier_id ? { id: r.supplier_id, name: r.supplier_name } : null },
    projects: JSON.parse(r.projects || '[]'), last: r.last_at ? { body: r.last_body, createdAt: r.last_at, mine: r.last_user === user.id } : null, unread: r.unread })) });
});

route('GET', '/api/conversations/unread', async (req, env, ctx, { user }) => {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM conversation_members me JOIN direct_messages d ON d.conversation_id = me.conversation_id
    WHERE me.user_id = ? AND d.id > me.last_read_id AND d.user_id != ?`).bind(user.id, user.id).first();
  return json({ unread: r.n });
});

// Open (or reuse) the conversation with one person.
route('POST', '/api/conversations', async (req, env, ctx, { user }) => {
  const other = Number((await readJson(req)).userId);
  const pair = [user.id, other].sort((a, b) => a - b).join(':');
  let c = await env.DB.prepare('SELECT id FROM conversations WHERE pair = ?').bind(pair).first();
  if (!c) {
    if (!(await contacts(env, user)).some((x) => x.id === other)) throw new HttpError(403, "You can't message this person.");
    c = await env.DB.prepare('INSERT INTO conversations (pair) VALUES (?) ON CONFLICT(pair) DO UPDATE SET pair = excluded.pair RETURNING id').bind(pair).first();
    await env.DB.batch([user.id, other].map((u) => env.DB.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id) VALUES (?, ?)').bind(c.id, u)));
  }
  return json({ conversation: { id: c.id } }, 201);
});

route('GET', '/api/conversations/(\\d+)', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  if (!(await memberOf(env, id, user))) throw new HttpError(404, 'Conversation not found.');
  const o = await env.DB.prepare(`SELECT u.id, u.name, u.email, u.supplier_id, s.name AS supplier_name, s.phone AS supplier_phone FROM conversation_members m JOIN users u ON u.id = m.user_id
    LEFT JOIN suppliers s ON s.id = u.supplier_id WHERE m.conversation_id = ? AND m.user_id != ?`).bind(id, user.id).first();
  return json({ conversation: { id, other: { id: o.id, name: o.name, supplier: o.supplier_id ? { id: o.supplier_id, name: o.supplier_name, phone: o.supplier_phone } : null } } });
});

route('GET', '/api/conversations/(\\d+)/messages', async (req, env, ctx, { user, params, url }) => {
  const id = Number(params[0]);
  if (!(await memberOf(env, id, user))) throw new HttpError(404, 'Conversation not found.');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 100);
  const after = Number(url.searchParams.get('after')) || 0;
  if (after) {
    const { results } = await env.DB.prepare(`${SELECT} WHERE d.conversation_id = ? AND d.id > ? ORDER BY d.id ASC LIMIT ?`).bind(id, after, limit).all();
    return json({ messages: results.map(shape) });
  }
  const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
  const { results } = await env.DB.prepare(`${SELECT} WHERE d.conversation_id = ? AND d.id < ? ORDER BY d.id DESC LIMIT ?`).bind(id, before, limit).all();
  return json({ messages: results.reverse().map(shape) });
});

route('POST', '/api/conversations/(\\d+)/messages', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  if (!(await memberOf(env, id, user))) throw new HttpError(404, 'Conversation not found.');
  const b = await readJson(req);
  const body = str(b.body, 4000), clientId = clientIdOf(b.clientId);
  if (!body) throw new HttpError(400, 'Message is empty.');
  if (clientId) {
    const again = await env.DB.prepare(`${SELECT} WHERE d.conversation_id = ? AND d.client_id = ?`).bind(id, clientId).first();
    if (again) return json({ message: shape(again) });
  }
  const r = await env.DB.prepare('INSERT INTO direct_messages (conversation_id, user_id, body, client_id) VALUES (?, ?, ?, ?) RETURNING id').bind(id, user.id, body, clientId).first();
  await env.DB.prepare('UPDATE conversation_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ?').bind(r.id, id, user.id).run();
  const m = shape(await env.DB.prepare(`${SELECT} WHERE d.id = ?`).bind(r.id).first());
  ctx.waitUntil(dmRoom(env, id).fetch('https://room/broadcast', { method: 'POST', body: JSON.stringify({ type: 'message', message: m }) }));
  return json({ message: m }, 201);
});

route('POST', '/api/conversations/(\\d+)/read', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  const last = Number((await readJson(req)).lastId) || 0;
  await env.DB.prepare('UPDATE conversation_members SET last_read_id = MAX(last_read_id, ?) WHERE conversation_id = ? AND user_id = ?').bind(last, id, user.id).run();
  return json({ ok: true, at: now() });
});

route('GET', '/api/conversations/(\\d+)/live', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  if (req.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'Expected a WebSocket.');
  const origin = req.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) throw new HttpError(403, 'Wrong origin.');
  if (!(await memberOf(env, id, user))) throw new HttpError(404, 'Conversation not found.');
  const headers = new Headers(req.headers);
  headers.set('X-Groundline-User', JSON.stringify({ id: user.id, name: user.name }));
  return dmRoom(env, id).fetch(new Request('https://room/connect', { headers }));
});
