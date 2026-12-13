// Groundline API on Cloudflare Workers.
// D1 holds the data, R2 holds photos and supply images, a JobRoom Durable Object per project pushes live updates,
// and Workers AI (optional) describes images for search by photo.
import exifr from 'exifr/dist/lite.esm.mjs';
import { hashPassword, verifyPassword, DUMMY_HASH, signToken, verifyToken, readCookie } from './auth.js';
import { HttpError, json, str, num, readJson, readImage, routes, route, IMAGE_TYPES, now } from './http.js';
import { roleIn, room, MSG_SELECT, shapeMessage, postMessage, serveObject, clientIdOf, sentBefore } from './core.js';
import { signupWithInvite } from './admin.js';
import './supplies.js';
import './orders.js';
import './tasks.js';
import './map.js';
import './reports.js';
import './schedule.js';
import './translate.js';
import './suppliers.js';
import './locations.js';
import './direct.js';
import { keyUser } from './integrations.js';
export { JobRoom } from './room.js';

const COOKIE = 'gl_session';
const JOB_COLS = 'id, name, address, lat, lng, location_note, created_at';
// A project's exact location: both coordinates or neither, plus a free note (gate code, where to park).
function location(b) {
  const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
  if ((b.lat != null && b.lat !== '' && lat === null) || (b.lng != null && b.lng !== '' && lng === null) || (lat === null) !== (lng === null)) throw new HttpError(400, 'Pick the location on the map again.');
  return { lat, lng, note: str(b.locationNote, 300) };
}
const SESSION_TTL = 30 * 24 * 3600;

function secretOf(env) {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) throw new HttpError(500, 'Server is missing its JWT_SECRET setting.');
  return env.JWT_SECRET;
}
async function sessionCookie(env, url, user) {
  const tok = await signToken({ uid: user.id }, secretOf(env), SESSION_TTL);
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}${secure}`;
}
async function currentUser(req, env, ctx) {
  const p = await verifyToken(readCookie(req.headers.get('Cookie'), COOKIE), secretOf(env));
  if (!p) return null;
  const u = await env.DB.prepare('SELECT id, email, name, role, disabled, last_seen_at, language, auto_translate, supplier_id FROM users WHERE id = ?').bind(p.uid).first();
  if (!u || u.disabled) return null;
  if (!u.last_seen_at || Date.now() - Date.parse(u.last_seen_at) > 3600e3) {
    ctx.waitUntil(env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(now(), u.id).run());
  }
  return { id: u.id, email: u.email, name: u.name, role: u.role, language: u.language, autoTranslate: !!u.auto_translate, supplierId: u.supplier_id || null };
}

// ---------- sign-in ----------
route('GET', '/api/setup', async (req, env) => {
  const any = await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first();
  return json({ needsAdmin: !any });
}, { public: true });

route('POST', '/api/auth/signup', async (req, env, ctx, { url }) => {
  const b = await readJson(req);
  const email = str(b.email, 200), name = str(b.name, 80), pw = typeof b.password === 'string' ? b.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (!name) throw new HttpError(400, 'Enter your name.');
  if (pw.length < 8 || pw.length > 200) throw new HttpError(400, 'Use a password of at least 8 characters.');
  const pwHash = await hashPassword(pw);
  let user;
  if (b.invite) {
    user = await signupWithInvite(env, ctx, str(b.invite, 100), { email, name, pwHash });
  } else {
    // Without an invitation, only the very first account can be created, and it becomes the admin.
    user = await env.DB.prepare(`INSERT INTO users (email, name, pw_hash, role)
      SELECT ?, ?, ?, 'admin' WHERE NOT EXISTS (SELECT 1 FROM users) RETURNING id, email, name, role`).bind(email, name, pwHash).first();
    if (!user) throw new HttpError(403, 'You need an invitation to join. Ask your admin for an invite link.');
  }
  return json({ user }, 201, { 'Set-Cookie': await sessionCookie(env, url, user) });
}, { public: true });

route('POST', '/api/auth/login', async (req, env, ctx, { url }) => {
  const b = await readJson(req);
  const email = str(b.email, 200), pw = typeof b.password === 'string' ? b.password : '';
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const key = `${ip}|${email.toLowerCase()}`, t = Date.now(), WINDOW = 15 * 60e3;
  const f = await env.DB.prepare('SELECT n, first_at FROM login_failures WHERE key = ?').bind(key).first();
  if (f && f.n >= 10 && t - f.first_at < WINDOW) throw new HttpError(429, 'Too many tries. Wait 15 minutes and try again.');
  const u = await env.DB.prepare('SELECT id, email, name, role, disabled, pw_hash, language, auto_translate, supplier_id FROM users WHERE email = ?').bind(email).first();
  const ok = await verifyPassword(pw, u ? u.pw_hash : DUMMY_HASH);
  if (!u || !ok) {
    await env.DB.prepare(`INSERT INTO login_failures (key, n, first_at) VALUES (?1, 1, ?2)
      ON CONFLICT(key) DO UPDATE SET n = CASE WHEN ?2 - first_at > ?3 THEN 1 ELSE n + 1 END,
                                     first_at = CASE WHEN ?2 - first_at > ?3 THEN ?2 ELSE first_at END`).bind(key, t, WINDOW).run();
    throw new HttpError(401, 'Email or password is wrong.');
  }
  if (u.disabled) throw new HttpError(403, 'This account has been turned off. Contact your admin.');
  await env.DB.prepare('DELETE FROM login_failures WHERE key = ?').bind(key).run();
  const user = { id: u.id, email: u.email, name: u.name, role: u.role, language: u.language, autoTranslate: !!u.auto_translate, supplierId: u.supplier_id || null };
  return json({ user }, 200, { 'Set-Cookie': await sessionCookie(env, url, user) });
}, { public: true });

route('POST', '/api/auth/logout', async () => json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` }), { public: true });
route('GET', '/api/me', async (req, env, ctx, { user }) => json({ user }));

// ---------- projects ----------
route('GET', '/api/jobs', async (req, env, ctx, { user }) => {
  const admin = user.role === 'admin';
  const { results } = await env.DB.prepare(`
    SELECT j.id, j.name, j.address, j.lat, j.lng, j.location_note, ${admin ? "'admin'" : 'm.role'} AS role, lm.kind AS last_kind, lm.body AS last_body, lm.created_at AS last_at,
      (SELECT COUNT(*) FROM members WHERE job_id = j.id) AS member_count,
      (SELECT COUNT(*) FROM orders WHERE job_id = j.id AND status = 'pending') AS pending_orders
    FROM jobs j ${admin ? '' : 'JOIN members m ON m.job_id = j.id AND m.user_id = ?1'}
    LEFT JOIN messages lm ON lm.id = (SELECT MAX(id) FROM messages WHERE job_id = j.id)
    ORDER BY COALESCE(lm.created_at, j.created_at) DESC`).bind(...(admin ? [] : [user.id])).all();
  return json({ jobs: results });
}, { key: true });

route('POST', '/api/jobs', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  const name = str(b.name, 120), address = str(b.address, 200), loc = location(b);
  if (!name) throw new HttpError(400, 'Give the project a name.');
  const code = Array.from(crypto.getRandomValues(new Uint8Array(9)), (x) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join('');
  const job = await env.DB.prepare(`INSERT INTO jobs (name, address, invite_code, created_by, lat, lng, location_note) VALUES (?, ?, ?, ?, ?, ?, ?)
    RETURNING ${JOB_COLS}`).bind(name, address, code, user.id, loc.lat, loc.lng, loc.note).first();
  await env.DB.prepare("INSERT INTO members (job_id, user_id, role) VALUES (?, ?, 'owner')").bind(job.id, user.id).run();
  return json({ job }, 201);
}, { admin: true });

route('GET', '/api/jobs/(\\d+)', async (req, env, ctx, { jobId, role }) => {
  const job = await env.DB.prepare(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`).bind(jobId).first();
  const { results } = await env.DB.prepare(`SELECT u.id, u.name, u.email, u.role AS account_role, m.role
    FROM members m JOIN users u ON u.id = m.user_id WHERE m.job_id = ? AND u.disabled = 0 ORDER BY u.name`).bind(jobId).all();
  return json({ job, members: results, role });
}, { member: true, key: true });

// Admins change a project's name, address and exact location (shown on the map).
route('PATCH', '/api/jobs/(\\d+)', async (req, env, ctx, { jobId }) => {
  const b = await readJson(req);
  const cur = await env.DB.prepare(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`).bind(jobId).first();
  const name = b.name !== undefined ? str(b.name, 120) : cur.name;
  if (!name) throw new HttpError(400, 'Give the project a name.');
  const address = b.address !== undefined ? str(b.address, 200) : cur.address;
  const loc = b.lat !== undefined || b.lng !== undefined || b.locationNote !== undefined ? location({ lat: b.lat, lng: b.lng, locationNote: b.locationNote ?? cur.location_note }) : { lat: cur.lat, lng: cur.lng, note: cur.location_note };
  const job = await env.DB.prepare(`UPDATE jobs SET name = ?, address = ?, lat = ?, lng = ?, location_note = ? WHERE id = ? RETURNING ${JOB_COLS}`)
    .bind(name, address, loc.lat, loc.lng, loc.note, jobId).first();
  return json({ job });
}, { admin: true, member: true });

// ---------- messages ----------
route('GET', '/api/jobs/(\\d+)/messages', async (req, env, ctx, { jobId, url }) => {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 100);
  const after = Number(url.searchParams.get('after')) || 0;
  if (after) {
    const { results } = await env.DB.prepare(`${MSG_SELECT} WHERE m.job_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT ?`).bind(jobId, after, limit).all();
    return json({ messages: results.map(shapeMessage) });
  }
  const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
  const { results } = await env.DB.prepare(`${MSG_SELECT} WHERE m.job_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`).bind(jobId, before, limit).all();
  return json({ messages: results.reverse().map(shapeMessage) });
}, { member: true, key: true });

route('POST', '/api/jobs/(\\d+)/messages', async (req, env, ctx, { user, jobId }) => {
  const b = await readJson(req);
  const body = str(b.body, 4000), clientId = clientIdOf(b.clientId);
  if (!body) throw new HttpError(400, 'Message is empty.');
  const again = await sentBefore(env, jobId, clientId);
  if (again) return json({ message: again });
  return json({ message: await postMessage(env, ctx, jobId, user.id, 'text', body, null, clientId) }, 201);
}, { member: true });

// ---------- site photos ----------
route('POST', '/api/jobs/(\\d+)/photos', async (req, env, ctx, { user, jobId }) => {
  const { form, file, buf } = await readImage(req);
  const clientId = clientIdOf(form.get('clientId'));
  const again = await sentBefore(env, jobId, clientId);
  if (again) return json({ message: again });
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
  const key = `jobs/${jobId}/${crypto.randomUUID()}.${IMAGE_TYPES[file.type]}`;
  await env.PHOTOS.put(key, buf, { httpMetadata: { contentType: file.type } });
  const p = await env.DB.prepare('INSERT INTO photos (job_id, user_id, r2_key, mime, lat, lng, location_source, taken_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(jobId, user.id, key, file.type, lat, lng, source, takenAt).first();
  const message = await postMessage(env, ctx, jobId, user.id, 'photo', str(form.get('caption'), 1000), p.id, clientId);
  return json({ message }, 201);
}, { member: true });

route('GET', '/api/jobs/(\\d+)/photos', async (req, env, ctx, { jobId }) => {
  const { results } = await env.DB.prepare(`SELECT p.id, p.lat, p.lng, p.location_source, p.taken_at, p.created_at, u.name AS user_name,
      (SELECT body FROM messages WHERE photo_id = p.id LIMIT 1) AS caption
    FROM photos p JOIN users u ON u.id = p.user_id WHERE p.job_id = ? ORDER BY p.id DESC`).bind(jobId).all();
  return json({ photos: results.map((p) => ({ ...p, url: `/api/photos/${p.id}` })) });
}, { member: true, key: true });

route('GET', '/api/photos/(\\d+)', async (req, env, ctx, { user, params }) => {
  const p = await env.DB.prepare('SELECT job_id, r2_key, mime FROM photos WHERE id = ?').bind(Number(params[0])).first();
  if (!p || !(await roleIn(env, p.job_id, user))) throw new HttpError(404, 'Photo not found.');
  return serveObject(env, p.r2_key, p.mime);
}, { key: true });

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
      const bearer = (req.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)$/i);
      if (bearer && !r.public) {
        // Other software reads Groundline with an API key. Keys are read-only and only work on routes marked key.
        if (!r.key || req.method !== 'GET') throw new HttpError(403, 'API keys can only read. This request needs a signed-in person.');
        c.user = await keyUser(env, ctx, bearer[1]);
        if (!c.user) throw new HttpError(401, 'That API key is not valid. Create a new one under Reports > Exports and connections.');
      } else if (!r.public) {
        c.user = await currentUser(req, env, ctx);
        if (!c.user) throw new HttpError(401, 'Please sign in.');
        if (r.admin && c.user.role !== 'admin') throw new HttpError(403, 'Only an admin can do this.');
      }
      if (r.member) {
        c.jobId = Number(params[0]);
        c.role = await roleIn(env, c.jobId, c.user);
        if (!c.role) throw new HttpError(404, 'Project not found.');
      }
      return await r.handler(req, env, ctx, c);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong. Try again.' }, 500);
    }
  },
};
