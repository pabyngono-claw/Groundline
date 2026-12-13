// Connections to other software: read-only API keys, webhooks, and CSV exports (reports, timesheets, photos, orders).
import { HttpError, json, str, readJson, route, now, sha256Hex, randomToken, SECURITY_HEADERS } from './http.js';
import { EVENTS, deliver } from './events.js';

// ---------- API keys ----------
export async function keyUser(env, ctx, key) {
  if (!/^gl_[A-Za-z0-9_-]{20,80}$/.test(key)) return null;
  const k = await env.DB.prepare(`SELECT k.id, k.name, k.last_used_at, u.id AS uid FROM api_keys k JOIN users u ON u.id = k.created_by
    WHERE k.key_hash = ? AND k.revoked_at IS NULL AND u.disabled = 0`).bind(await sha256Hex(key)).first();
  if (!k) return null;
  if (!k.last_used_at || Date.now() - Date.parse(k.last_used_at) > 3600e3) ctx.waitUntil(env.DB.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(now(), k.id).run());
  // A key acts as a read-only admin, in the name of the admin who created it.
  return { id: k.uid, name: `API key "${k.name}"`, role: 'admin', apiKey: k.id };
}

route('GET', '/api/admin/api-keys', async (req, env) => {
  const { results } = await env.DB.prepare(`SELECT k.id, k.name, k.prefix, k.created_at, k.last_used_at, u.name AS created_by FROM api_keys k JOIN users u ON u.id = k.created_by
    WHERE k.revoked_at IS NULL ORDER BY k.id DESC`).all();
  return json({ keys: results });
}, { admin: true });

route('POST', '/api/admin/api-keys', async (req, env, ctx, { user }) => {
  const name = str((await readJson(req)).name, 80);
  if (!name) throw new HttpError(400, 'Name the key after the app that will use it, for example "QuickBooks".');
  const key = `gl_${randomToken(30)}`;
  const k = await env.DB.prepare('INSERT INTO api_keys (name, key_hash, prefix, created_by) VALUES (?, ?, ?, ?) RETURNING id, name, prefix, created_at')
    .bind(name, await sha256Hex(key), key.slice(0, 10), user.id).first();
  return json({ key: { ...k, secret: key } }, 201);
}, { admin: true });

route('DELETE', '/api/admin/api-keys/(\\d+)', async (req, env, ctx, { params }) => {
  const r = await env.DB.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now(), Number(params[0])).run();
  if (!r.meta.changes) throw new HttpError(404, 'Key not found.');
  return json({ ok: true });
}, { admin: true });

// ---------- webhooks ----------
const hookShape = (h) => ({ id: h.id, url: h.url, events: JSON.parse(h.events), active: !!h.active, createdAt: h.created_at, lastAt: h.last_at, lastStatus: h.last_status, lastError: h.last_error, secret: h.secret });
function hookUrl(v) {
  const u = str(v, 500);
  let p; try { p = new URL(u); } catch { throw new HttpError(400, 'Paste the full webhook address, starting with https://'); }
  if (p.protocol !== 'https:' || p.username || p.password) throw new HttpError(400, 'Webhook addresses must start with https://');
  return p.toString();
}
const hookEvents = (v) => {
  const ev = (Array.isArray(v) ? v : ['*']).filter((e) => e === '*' || EVENTS.includes(e));
  if (!ev.length) throw new HttpError(400, 'Choose at least one event.');
  return ev.includes('*') ? ['*'] : [...new Set(ev)];
};

route('GET', '/api/admin/webhooks', async (req, env) => {
  const { results } = await env.DB.prepare('SELECT * FROM webhooks ORDER BY id DESC').all();
  return json({ webhooks: results.map(hookShape), events: EVENTS });
}, { admin: true });

route('POST', '/api/admin/webhooks', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  const h = await env.DB.prepare('INSERT INTO webhooks (url, events, secret, created_by) VALUES (?, ?, ?, ?) RETURNING *')
    .bind(hookUrl(b.url), JSON.stringify(hookEvents(b.events)), `whsec_${randomToken(24)}`, user.id).first();
  return json({ webhook: hookShape(h) }, 201);
}, { admin: true });

route('PATCH', '/api/admin/webhooks/(\\d+)', async (req, env, ctx, { params }) => {
  const id = Number(params[0]);
  const h = await env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(id).first();
  if (!h) throw new HttpError(404, 'Webhook not found.');
  const b = await readJson(req);
  await env.DB.prepare('UPDATE webhooks SET url = ?, events = ?, active = ? WHERE id = ?')
    .bind(b.url !== undefined ? hookUrl(b.url) : h.url, b.events !== undefined ? JSON.stringify(hookEvents(b.events)) : h.events, b.active !== undefined ? (b.active ? 1 : 0) : h.active, id).run();
  return json({ webhook: hookShape(await env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(id).first()) });
}, { admin: true });

route('DELETE', '/api/admin/webhooks/(\\d+)', async (req, env, ctx, { params }) => {
  const r = await env.DB.prepare('DELETE FROM webhooks WHERE id = ?').bind(Number(params[0])).run();
  if (!r.meta.changes) throw new HttpError(404, 'Webhook not found.');
  return json({ ok: true });
}, { admin: true });

route('POST', '/api/admin/webhooks/(\\d+)/test', async (req, env, ctx, { params, user }) => {
  const h = await env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(Number(params[0])).first();
  if (!h) throw new HttpError(404, 'Webhook not found.');
  return json(await deliver(env, h, 'ping', { message: `Test from Groundline, sent by ${user.name}.` }));
}, { admin: true });

// ---------- CSV exports ----------
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
function range(url) {
  const to = isDate(url.searchParams.get('to')) ? url.searchParams.get('to') : new Date().toISOString().slice(0, 10);
  const from = isDate(url.searchParams.get('from')) ? url.searchParams.get('from') : new Date(Date.parse(to) - 30 * 864e5).toISOString().slice(0, 10);
  if (to < from) throw new HttpError(400, 'The start date must be before the end date.');
  return { from, to, toNext: new Date(Date.parse(to) + 864e5).toISOString().slice(0, 10) };
}
const cell = (v) => { const t = v == null ? '' : String(v); return /[",\n\r;]/.test(t) || /^[=+\-@]/.test(t) ? `"${(/^[=+\-@]/.test(t) ? "'" : '') + t.replace(/"/g, '""')}"` : t; };
function csv(name, header, rows, url) {
  const text = '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  const { from, to } = range(url);
  return new Response(text, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="groundline-${name}-${from}-to-${to}.csv"`, 'Cache-Control': 'no-store', ...SECURITY_HEADERS } });
}
const minutes = (a, b) => { if (!a || !b) return null; const [h1, m1] = a.split(':').map(Number), [h2, m2] = b.split(':').map(Number); return h2 * 60 + m2 - (h1 * 60 + m1); };

route('GET', '/api/export/reports.csv', async (req, env, ctx, { url }) => {
  const { from, to } = range(url);
  const { results } = await env.DB.prepare(`SELECT r.*, u.name AS user_name, j.name AS job_name FROM daily_reports r JOIN users u ON u.id = r.user_id JOIN jobs j ON j.id = r.job_id
    WHERE r.status = 'submitted' AND r.report_date BETWEEN ? AND ? ORDER BY r.report_date, j.name`).bind(from, to).all();
  return csv('daily-reports', ['Date', 'Project', 'By', 'Weather', 'Workers', 'Crew', 'Work done', 'Problems or delays', 'Safety', 'Deliveries', 'Plan for tomorrow', 'Notes', 'Submitted at'],
    results.map((r) => [r.report_date, r.job_name, r.user_name, r.weather, r.crew_count, r.crew, r.work_done, r.issues, r.safety, r.deliveries, r.next_steps, r.notes, r.submitted_at]), url);
}, { admin: true, key: true });

// Timesheet from the crew schedule: one row per person, project and day, with planned hours (for payroll and job costing).
route('GET', '/api/export/timesheet.csv', async (req, env, ctx, { url }) => {
  const { from, to } = range(url);
  const { results } = await env.DB.prepare(`SELECT s.work_date, u.name AS user_name, u.email, j.name AS job_name, s.start_time, s.end_time, s.note FROM shifts s
    JOIN users u ON u.id = s.user_id JOIN jobs j ON j.id = s.job_id WHERE s.work_date BETWEEN ? AND ? ORDER BY s.work_date, u.name`).bind(from, to).all();
  return csv('timesheet', ['Date', 'Person', 'Email', 'Project', 'Start', 'End', 'Planned hours', 'Note'],
    results.map((s) => { const m = minutes(s.start_time, s.end_time); return [s.work_date, s.user_name, s.email, s.job_name, s.start_time, s.end_time, m == null ? '' : (m / 60).toFixed(2), s.note]; }), url);
}, { admin: true, key: true });

route('GET', '/api/export/photos.csv', async (req, env, ctx, { url }) => {
  const { from, toNext } = range(url);
  const { results } = await env.DB.prepare(`SELECT p.id, p.created_at, p.taken_at, j.name AS job_name, u.name AS user_name, p.lat, p.lng, p.location_source,
      (SELECT body FROM messages WHERE photo_id = p.id LIMIT 1) AS caption FROM photos p JOIN jobs j ON j.id = p.job_id JOIN users u ON u.id = p.user_id
    WHERE p.created_at >= ? AND p.created_at < ? ORDER BY p.id`).bind(from, toNext).all();
  return csv('photos', ['Photo', 'Posted at', 'Taken at', 'Project', 'By', 'Latitude', 'Longitude', 'Location from', 'Caption', 'Link'],
    results.map((p) => [p.id, p.created_at, p.taken_at, p.job_name, p.user_name, p.lat, p.lng, p.location_source === 'exif' ? 'photo' : p.location_source === 'device' ? 'phone' : '', p.caption, `${url.origin}/api/photos/${p.id}`]), url);
}, { admin: true, key: true });

route('GET', '/api/export/orders.csv', async (req, env, ctx, { url }) => {
  const { from, toNext } = range(url);
  const { results } = await env.DB.prepare(`SELECT o.id, o.created_at, j.name AS job_name, u.name AS user_name, o.status, o.needed_by, o.note, o.decided_at, d.name AS decided_by, o.decision_note,
      s.reference, s.name AS supply, s.unit, s.supplier, s.price_cents, oi.quantity
    FROM orders o JOIN jobs j ON j.id = o.job_id JOIN users u ON u.id = o.user_id LEFT JOIN users d ON d.id = o.decided_by
    JOIN order_items oi ON oi.order_id = o.id JOIN supplies s ON s.id = oi.supply_id
    WHERE o.created_at >= ? AND o.created_at < ? ORDER BY o.id, s.name`).bind(from, toNext).all();
  return csv('orders', ['Order', 'Ordered at', 'Project', 'By', 'Status', 'Needed by', 'Note', 'Decided at', 'Decided by', 'Decision note', 'Reference', 'Supply', 'Unit', 'Supplier', 'Unit price', 'Quantity', 'Line total'],
    results.map((o) => [o.id, o.created_at, o.job_name, o.user_name, o.status, o.needed_by, o.note, o.decided_at, o.decided_by, o.decision_note, o.reference, o.supply, o.unit, o.supplier,
      o.price_cents == null ? '' : (o.price_cents / 100).toFixed(2), o.quantity, o.price_cents == null ? '' : ((o.price_cents * o.quantity) / 100).toFixed(2)]), url);
}, { admin: true, key: true });

// Tasks with their status and delay, for job costing and follow-up. The whole list, whichever dates are asked.
route('GET', '/api/export/tasks.csv', async (req, env, ctx, { url }) => {
  const { results } = await env.DB.prepare(`SELECT t.*, j.name AS job_name, u.name AS assignee_name, c.name AS created_by_name
    FROM tasks t JOIN jobs j ON j.id = t.job_id LEFT JOIN users u ON u.id = t.assignee_id LEFT JOIN users c ON c.id = t.created_by
    ORDER BY j.name, (t.status != 'done') DESC, t.due_date IS NULL, t.due_date`).all();
  const today = new Date().toISOString().slice(0, 10);
  const late = (t) => t.status !== 'done' && t.due_date && t.due_date < today ? Math.round((Date.parse(today) - Date.parse(t.due_date)) / 864e5) : null;
  const text = '﻿' + [['Project', 'Task', 'Description', 'Location', 'Assigned to', 'Status', 'Due date', 'Days late', 'Completed at', 'Created by', 'Created at'],
    ...results.map((t) => [t.job_name, t.title, t.details, t.location, t.assignee_name, t.status, t.due_date, late(t), t.completed_at, t.created_by_name, t.created_at]
      .map(cell))].map((r) => r.join(',')).join('\r\n') + '\r\n';
  return new Response(text, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="groundline-tasks-${today}.csv"`, 'Cache-Control': 'no-store', ...SECURITY_HEADERS } });
}, { admin: true, key: true });
