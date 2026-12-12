import { HttpError } from './http.js';
import { emit } from './events.js';
// Shared data helpers: who can open a project, and posting chat messages that reach everyone live.
export async function roleIn(env, jobId, user) {
  if (user.role === 'admin') {
    return (await env.DB.prepare('SELECT 1 FROM jobs WHERE id = ?').bind(jobId).first()) ? 'admin' : null;
  }
  const r = await env.DB.prepare('SELECT role FROM members WHERE job_id = ? AND user_id = ?').bind(jobId, user.id).first();
  return r ? r.role : null;
}

// True when the user may see the supplies catalog at all: admins, and anyone assigned to at least one project.
export async function canSeeSupplies(env, user) {
  if (user.role === 'admin') return true;
  return !!(await env.DB.prepare('SELECT 1 FROM members WHERE user_id = ? LIMIT 1').bind(user.id).first());
}

export const room = (env, jobId) => env.JOB_ROOM.get(env.JOB_ROOM.idFromName(`job:${jobId}`));

export const MSG_SELECT = `SELECT m.id, m.job_id, m.kind, m.body, m.created_at, m.user_id, m.client_id, u.name AS user_name,
  p.id AS photo_id, p.lat, p.lng, p.location_source
  FROM messages m JOIN users u ON u.id = m.user_id LEFT JOIN photos p ON p.id = m.photo_id`;

export const shapeMessage = (m) => ({
  id: m.id, jobId: m.job_id, kind: m.kind, body: m.body, createdAt: m.created_at, clientId: m.client_id || undefined,
  user: { id: m.user_id, name: m.user_name },
  photo: m.photo_id ? { id: m.photo_id, url: `/api/photos/${m.photo_id}`, lat: m.lat, lng: m.lng, source: m.location_source } : null,
});

// A clientId comes from the phone's offline queue. Letters, digits and dashes only.
export const clientIdOf = (v) => (typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null);

// The message this phone already sent with this clientId, if any (so a retried send isn't stored twice).
export async function sentBefore(env, jobId, clientId) {
  if (!clientId) return null;
  const m = await env.DB.prepare(`${MSG_SELECT} WHERE m.job_id = ? AND m.client_id = ?`).bind(jobId, clientId).first();
  return m ? shapeMessage(m) : null;
}

export async function postMessage(env, ctx, jobId, userId, kind, body, photoId = null, clientId = null) {
  const row = await env.DB.prepare('INSERT INTO messages (job_id, user_id, kind, body, photo_id, client_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(jobId, userId, kind, body, photoId, clientId).first();
  const m = shapeMessage(await env.DB.prepare(`${MSG_SELECT} WHERE m.id = ?`).bind(row.id).first());
  ctx.waitUntil(room(env, jobId).fetch('https://room/broadcast', { method: 'POST', body: JSON.stringify({ type: 'message', message: m }) }));
  if (kind !== 'system') emit(env, ctx, kind === 'photo' ? 'photo.created' : 'message.created', m);
  return m;
}

export function kick(env, ctx, jobId, userId) {
  ctx.waitUntil(room(env, jobId).fetch('https://room/kick', { method: 'POST', body: JSON.stringify({ userId }) }));
}

export async function serveObject(env, key, mime) {
  const obj = await env.PHOTOS.get(key);
  if (!obj) throw new HttpError(404, 'Image not found.');
  return new Response(obj.body, { headers: { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
}

