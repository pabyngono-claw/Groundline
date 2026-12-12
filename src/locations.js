// Everything on the map: projects at their exact location, site photos, people's check-ins and daily reports
// (admins only), and suppliers. Plus check-in / check-out on a project.
import { HttpError, json, num, readJson, route } from './http.js';
import { postMessage, canSeeSupplies } from './core.js';
import { shapeSupplier } from './suppliers.js';
import { emit } from './events.js';

const ON_SITE_M = 300;
export function metres(aLat, aLng, bLat, bLng) {
  const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLng = (bLng - aLng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
}
const far = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);

route('POST', '/api/jobs/(\\d+)/checkins', async (req, env, ctx, { user, jobId }) => {
  const b = await readJson(req);
  const kind = b.kind === 'out' ? 'out' : 'in';
  const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180), acc = num(b.accuracy, 0, 100000);
  const job = await env.DB.prepare('SELECT lat, lng FROM jobs WHERE id = ?').bind(jobId).first();
  const dist = lat !== null && lng !== null && job.lat != null ? metres(lat, lng, job.lat, job.lng) : null;
  const c = await env.DB.prepare('INSERT INTO checkins (job_id, user_id, kind, lat, lng, accuracy, distance_m) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *')
    .bind(jobId, user.id, kind, lat, lng, acc, dist).first();
  const where = lat === null ? ' (location off)' : dist === null ? '' : dist <= ON_SITE_M ? ' on site' : ` ${far(dist)} from the site`;
  await postMessage(env, ctx, jobId, user.id, 'system', `${user.name} checked ${kind}${where}.`);
  emit(env, ctx, 'checkin.created', { id: c.id, kind, jobId, user: { id: user.id, name: user.name }, lat, lng, distance: dist, createdAt: c.created_at });
  return json({ checkin: { id: c.id, kind, lat, lng, distance: dist, createdAt: c.created_at } }, 201);
}, { member: true });

// The person's latest check-in on this project in the last 16 hours, so the button shows "Check in" or "Check out".
route('GET', '/api/jobs/(\\d+)/checkins/me', async (req, env, ctx, { user, jobId }) => {
  const c = await env.DB.prepare('SELECT kind, created_at FROM checkins WHERE job_id = ? AND user_id = ? AND created_at > ? ORDER BY id DESC LIMIT 1')
    .bind(jobId, user.id, new Date(Date.now() - 16 * 3600e3).toISOString()).first();
  return json({ last: c ? { kind: c.kind, createdAt: c.created_at } : null });
}, { member: true });

route('GET', '/api/map', async (req, env, ctx, { user, url }) => {
  const admin = user.role === 'admin';
  const jobId = Number(url.searchParams.get('jobId')) || 0;
  const userId = Number(url.searchParams.get('userId')) || 0;
  const days = Number(url.searchParams.get('days')) || 0;
  const since = days > 0 && days <= 3650 ? new Date(Date.now() - days * 864e5).toISOString() : '0';
  const mine = admin ? '' : ' AND {j} IN (SELECT job_id FROM members WHERE user_id = ?)';
  const scope = (col) => ({ sql: `${jobId ? ` AND ${col} = ${jobId}` : ''}${mine.replace('{j}', col)}`, args: admin ? [] : [user.id] });

  const pj = scope('j.id');
  const projects = (await env.DB.prepare(`SELECT j.id, j.name, j.address, j.lat, j.lng, j.location_note,
      (SELECT COUNT(*) FROM members WHERE job_id = j.id) AS people,
      (SELECT COUNT(DISTINCT user_id) FROM checkins c WHERE c.job_id = j.id AND c.kind = 'in' AND c.created_at > ?) AS checked_in_today
    FROM jobs j WHERE 1 ${pj.sql} ORDER BY j.name`).bind(new Date(Date.now() - 16 * 3600e3).toISOString(), ...pj.args).all()).results;

  const ph = scope('p.job_id');
  const photos = (await env.DB.prepare(`SELECT p.id, p.job_id, j.name AS job_name, p.user_id, u.name AS user_name, p.lat, p.lng, p.location_source, p.taken_at, p.created_at,
      (SELECT body FROM messages WHERE photo_id = p.id LIMIT 1) AS caption
    FROM photos p JOIN jobs j ON j.id = p.job_id JOIN users u ON u.id = p.user_id
    WHERE p.lat IS NOT NULL AND p.created_at >= ? ${userId ? `AND p.user_id = ${userId}` : ''} ${ph.sql} ORDER BY p.id DESC LIMIT 1500`).bind(since, ...ph.args).all()).results
    .map((p) => ({ ...p, url: `/api/photos/${p.id}` }));

  let checkins = [], reports = [];
  if (admin) {
    const u = userId ? `AND x.user_id = ${userId}` : '', j = jobId ? `AND x.job_id = ${jobId}` : '';
    checkins = (await env.DB.prepare(`SELECT x.id, x.kind, x.job_id, j.name AS job_name, x.user_id, u.name AS user_name, x.lat, x.lng, x.distance_m, x.created_at
      FROM checkins x JOIN jobs j ON j.id = x.job_id JOIN users u ON u.id = x.user_id WHERE x.lat IS NOT NULL AND x.created_at >= ? ${u} ${j} ORDER BY x.id DESC LIMIT 1500`).bind(since).all()).results;
    reports = (await env.DB.prepare(`SELECT x.id, x.job_id, j.name AS job_name, x.user_id, u.name AS user_name, x.lat, x.lng, x.report_date, x.work_done, x.submitted_at
      FROM daily_reports x JOIN jobs j ON j.id = x.job_id JOIN users u ON u.id = x.user_id
      WHERE x.status = 'submitted' AND x.lat IS NOT NULL AND x.submitted_at >= ? ${u} ${j} ORDER BY x.id DESC LIMIT 500`).bind(since).all()).results;
  }
  let suppliers = [];
  if (await canSeeSupplies(env, user)) {
    suppliers = (await env.DB.prepare(`SELECT s.id, s.name, s.contact_name, s.phone, s.email, s.website, s.address, s.lat, s.lng, s.notes, s.active, s.created_at,
        (SELECT COUNT(*) FROM supplies WHERE supplier_id = s.id AND active = 1) AS supplies,
        (SELECT json_group_array(json_object('id', u.id, 'name', u.name)) FROM users u WHERE u.supplier_id = s.id AND u.disabled = 0) AS contacts
      FROM suppliers s WHERE s.active = 1 AND s.lat IS NOT NULL ORDER BY s.name`).all()).results.map(shapeSupplier);
  }
  return json({ projects, photos, checkins, reports, suppliers });
}, { key: true });
