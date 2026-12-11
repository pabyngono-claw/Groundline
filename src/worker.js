// Groundline API on Cloudflare Workers: sign-in, jobs, job chat, photos with locations.
// D1 holds the data, R2 holds the photos, and a JobRoom Durable Object per job pushes live updates.
import exifr from 'exifr/dist/lite.esm.mjs';
import { hashPassword, verifyPassword, DUMMY_HASH, signToken, verifyToken, readCookie } from './auth.js';
export { JobRoom } from './room.js';

const COOKIE = 'gl_session';
const SESSION_TTL = 30 * 24 * 3600;
const MAX_PHOTO = 15 * 1024 * 1024;
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers },
});
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v, lo, hi) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

function secretOf(env) {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) throw new HttpError(500, 'Server is missing its JWT_SECRET setting.');
  return env.JWT_SECRET;
}
async function sessionCookie(env, url, user) {
  const tok = await signToken({ uid: user.id }, secretOf(env), SESSION_TTL);
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}${secure}`;
}
async function currentUser(req, env) {
  const p = await verifyToken(readCookie(req.headers.get('Cookie'), COOKIE), secretOf(env));
  if (!p) return null;
  return env.DB.prepare('SELECT id, email, name FROM users WHERE id = ?').bind(p.uid).first();
}
async function readJson(req) {
  if (!(req.headers.get('Content-Type') || '').includes('application/json')) throw new HttpError(415, 'Send JSON.');
  const text = await req.text();
  if (text.length > 50000) throw new HttpError(413, 'Request too large.');
  try { return JSON.parse(text) || {}; } catch { throw new HttpError(400, 'Bad request.'); }
}
async function roleIn(env, jobId, userId) {
  const r = await env.DB.prepare('SELECT role FROM members WHERE job_id = ? AND user_id = ?').bind(jobId, userId).first();
  return r ? r.role : null;
}
const room = (env, jobId) => env.JOB_ROOM.get(env.JOB_ROOM.idFromName(`job:${jobId}`));

const MSG_SELECT = `SELECT m.id, m.job_id, m.kind, m.body, m.created_at, m.user_id, u.name AS user_name,
  p.id AS photo_id, p.lat, p.lng, p.location_source
  FROM messages m JOIN users u ON u.id = m.user_id LEFT JOIN photos p ON p.id = m.photo_id`;
const shape = (m) => ({
  id: m.id, jobId: m.job_id, kind: m.kind, body: m.body, createdAt: m.created_at,
  user: { id: m.user_id, name: m.user_name },
  photo: m.photo_id ? { id: m.photo_id, url: `/api/photos/${m.photo_id}`, lat: m.lat, lng: m.lng, source: m.location_source } : null,
});

async function postMessage(env, ctx, jobId, userId, kind, body, photoId = null) {
  const row = await env.DB.prepare('INSERT INTO messages (job_id, user_id, kind, body, photo_id) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .bind(jobId, userId, kind, body, photoId).first();
  const m = shape(await env.DB.prepare(`${MSG_SELECT} WHERE m.id = ?`).bind(row.id).first());
  ctx.waitUntil(room(env, jobId).fetch('https://room/broadcast', { method: 'POST', body: JSON.stringify({ type: 'message', message: m }) }));
  return m;
}

function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => abc[b % abc.length]).join('');
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler, ...opts });

route('POST', '/api/auth/signup', async (req, env, ctx, { url }) => {
  const b = await readJson(req);
  const email = str(b.email, 200), name = str(b.name, 80), pw = typeof b.password === 'string' ? b.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (!name) throw new HttpError(400, 'Enter your name.');
  if (pw.length < 8 || pw.length > 200) throw new HttpError(400, 'Use a password of at least 8 characters.');
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
  const user = await env.DB.prepare('INSERT INTO users (email, name, pw_hash) VALUES (?, ?, ?) RETURNING id, email, name')
    .bind(email, name, await hashPassword(pw)).first();
  return json({ user }, 201, { 'Set-Cookie': await sessionCookie(env, url, user) });
}, { public: true });

route('POST', '/api/auth/login', async (req, env, ctx, { url }) => {
  const b = await readJson(req);
  const email = str(b.email, 200), pw = typeof b.password === 'string' ? b.password : '';
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const key = `${ip}|${email.toLowerCase()}`, now = Date.now(), WINDOW = 15 * 60e3;
  const f = await env.DB.prepare('SELECT n, first_at FROM login_failures WHERE key = ?').bind(key).first();
  if (f && f.n >= 10 && now - f.first_at < WINDOW) throw new HttpError(429, 'Too many tries. Wait 15 minutes and try again.');
  const u = await env.DB.prepare('SELECT id, email, name, pw_hash FROM users WHERE email = ?').bind(email).first();
  const ok = await verifyPassword(pw, u ? u.pw_hash : DUMMY_HASH);
  if (!u || !ok) {
    await env.DB.prepare(`INSERT INTO login_failures (key, n, first_at) VALUES (?1, 1, ?2)
      ON CONFLICT(key) DO UPDATE SET n = CASE WHEN ?2 - first_at > ?3 THEN 1 ELSE n + 1 END,
                                     first_at = CASE WHEN ?2 - first_at > ?3 THEN ?2 ELSE first_at END`).bind(key, now, WINDOW).run();
    throw new HttpError(401, 'Email or password is wrong.');
  }
  await env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(key).run();
  const user = { id: u.id, email: u.email, name: u.name };
  return json({ user }, 200, { 'Set-Cookie': await sessionCookie(env, url, user) });
}, { public: true });

route('POST', '/api/auth/logout', async () => json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` }), { public: true });
route('GET', '/api/me', async (req, env, ctx, { user }) => json({ user }));

route('GET', '/api/jobs', async (req, env, ctx, { user }) => {
  const { results } = await env.DB.prepare(`
    SELECT j.id, j.name, j.address, m.role, lm.kind AS last_kind, lm.body AS last_body, lm.created_at AS last_at
    FROM jobs j JOIN members m ON m.job_id = j.id
    LEFT JOIN messages lm ON lm.id = (SELECT MAX(id) FROM messages WHERE job_id = j.id)
    WHERE m.user_id = ? ORDER BY COALESCE(lm.created_at, j.created_at) DESC`).bind(user.id).all();
  return json({ jobs: results });
});

route('POST', '/api/jobs', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  const name = str(b.name, 120), address = str(b.address, 200);
  if (!name) throw new HttpError(400, 'Give the job a name.');
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const job = await env.DB.prepare('INSERT INTO jobs (name, address, invite_code, created_by) VALUES (?, ?, ?, ?) RETURNING id, name, address, invite_code, created_at')
        .bind(name, address, newCode(), user.id).first();
      await env.DB.prepare("INSERT INTO members (job_id, user_id, role) VALUES (?, ?, 'owner')").bind(job.id, user.id).run();
      return json({ job }, 201);
    } catch (e) { if (!String(e.message).includes('UNIQUE')) throw e; }
  }
  throw new HttpError(500, 'Could not create the job. Try again.');
});

route('POST', '/api/jobs/join', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  const code = str(b.code, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const job = code && await env.DB.prepare('SELECT id, name, address, invite_code, created_at FROM jobs WHERE invite_code = ?').bind(code).first();
  if (!job) throw new HttpError(404, 'No job has that invite code.');
  const r = await env.DB.prepare("INSERT OR IGNORE INTO members (job_id, user_id, role) VALUES (?, ?, 'member')").bind(job.id, user.id).run();
  if (r.meta.changes) await postMessage(env, ctx, job.id, user.id, 'system', `${user.name} joined the job.`);
  return json({ job });
});

route('GET', '/api/jobs/(\\d+)', async (req, env, ctx, { user, jobId, role }) => {
  const job = await env.DB.prepare('SELECT id, name, address, invite_code, created_at FROM jobs WHERE id = ?').bind(jobId).first();
  const { results } = await env.DB.prepare('SELECT u.id, u.name, m.role FROM members m JOIN users u ON u.id = m.user_id WHERE m.job_id = ? ORDER BY u.name').bind(jobId).all();
  return json({ job, members: results, role });
}, { member: true });

route('GET', '/api/jobs/(\\d+)/messages', async (req, env, ctx, { jobId, url }) => {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 100);
  const after = Number(url.searchParams.get('after')) || 0;
  if (after) {
    const { results } = await env.DB.prepare(`${MSG_SELECT} WHERE m.job_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT ?`).bind(jobId, after, limit).all();
    return json({ messages: results.map(shape) });
  }
  const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
  const { results } = await env.DB.prepare(`${MSG_SELECT} WHERE m.job_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`).bind(jobId, before, limit).all();
  return json({ messages: results.reverse().map(shape) });
}, { member: true });

route('POST', '/api/jobs/(\\d+)/messages', async (req, env, ctx, { user, jobId }) => {
  const body = str((await readJson(req)).body, 4000);
  if (!body) throw new HttpError(400, 'Message is empty.');
  return json({ message: await postMessage(env, ctx, jobId, user.id, 'text', body) }, 201);
}, { member: true });

route('POST', '/api/jobs/(\\d+)/photos', async (req, env, ctx, { user, jobId }) => {
  if (Number(req.headers.get('Content-Length') || 0) > MAX_PHOTO + 64 * 1024) throw new HttpError(413, 'Photos can be up to 15 MB.');
  let form; try { form = await req.formData(); } catch { throw new HttpError(400, 'Choose a JPEG, PNG or WebP photo up to 15 MB.'); }
  const file = form.get('photo');
  if (!file || typeof file === 'string' || !TYPES[file.type]) throw new HttpError(400, 'Choose a JPEG, PNG or WebP photo up to 15 MB.');
  if (file.size > MAX_PHOTO) throw new HttpError(413, 'Photos can be up to 15 MB.');
  const buf = await file.arrayBuffer();
  let lat = null, lng = null, source = null, takenAt = null;
  try {
    const gps = await exifr.gps(buf);
    if (gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude)) { lat = gps.latitude; lng = gps.longitude; source = 'exif'; }
  } catch { /* no GPS in the photo: fall back to the phone's location */ }
  try {
    const meta = await exifr.parse(buf, { pick: ['DateTimeOriginal'] });
    if (meta && meta.DateTimeOriginal instanceof Date && !isNaN(meta.DateTimeOriginal)) takenAt = meta.DateTimeOriginal.toISOString();
  } catch { /* no capture time in the photo */ }
  if (lat === null) {
    const dlat = num(form.get('lat'), -90, 90), dlng = num(form.get('lng'), -180, 180);
    if (dlat !== null && dlng !== null) { lat = dlat; lng = dlng; source = 'device'; }
  }
  const key = `jobs/${jobId}/${crypto.randomUUID()}.${TYPES[file.type]}`;
  await env.PHOTOS.put(key, buf, { httpMetadata: { contentType: file.type } });
  const p = await env.DB.prepare('INSERT INTO photos (job_id, user_id, r2_key, mime, lat, lng, location_source, taken_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(jobId, user.id, key, file.type, lat, lng, source, takenAt).first();
  const message = await postMessage(env, ctx, jobId, user.id, 'photo', str(form.get('caption'), 1000), p.id);
  return json({ message }, 201);
}, { member: true });

route('GET', '/api/jobs/(\\d+)/photos', async (req, env, ctx, { jobId }) => {
  const { results } = await env.DB.prepare(`SELECT p.id, p.lat, p.lng, p.location_source, p.taken_at, p.created_at, u.name AS user_name,
      (SELECT body FROM messages WHERE photo_id = p.id LIMIT 1) AS caption
    FROM photos p JOIN users u ON u.id = p.user_id WHERE p.job_id = ? ORDER BY p.id DESC`).bind(jobId).all();
  return json({ photos: results.map((p) => ({ ...p, url: `/api/photos/${p.id}` })) });
}, { member: true });

route('GET', '/api/photos/(\\d+)', async (req, env, ctx, { user, params }) => {
  const p = await env.DB.prepare('SELECT job_id, r2_key, mime FROM photos WHERE id = ?').bind(Number(params[0])).first();
  if (!p || !(await roleIn(env, p.job_id, user.id))) throw new HttpError(404, 'Photo not found.');
  const obj = await env.PHOTOS.get(p.r2_key);
  if (!obj) throw new HttpError(404, 'Photo not found.');
  return new Response(obj.body, { headers: { 'Content-Type': p.mime, 'Cache-Control': 'private, max-age=86400', ...SECURITY_HEADERS } });
});

route('GET', '/api/jobs/(\\d+)/live', async (req, env, ctx, { user, jobId }) => {
  if (req.headers.get('Upgrade') !== 'websocket') throw new HttpError(426, 'Expected a WebSocket.');
  const origin = req.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) throw new HttpError(403, 'Wrong origin.');
  const headers = new Headers(req.headers);
  headers.set('X-Groundline-User', JSON.stringify({ id: user.id, name: user.name }));
  return room(env, jobId).fetch(new Request('https://room/connect', { headers }));
}, { member: true });

// ---------- entry ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'Not found.');
      const params = url.pathname.match(r.re).slice(1);
      const c = { url, params };
      if (!r.public) {
        c.user = await currentUser(req, env);
        if (!c.user) throw new HttpError(401, 'Please sign in.');
      }
      if (r.member) {
        c.jobId = Number(params[0]);
        c.role = await roleIn(env, c.jobId, c.user.id);
        if (!c.role) throw new HttpError(404, 'Job not found.');
      }
      return await r.handler(req, env, ctx, c);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong. Try again.' }, 500);
    }
  },
};
