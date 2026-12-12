// Crew schedule: admins put people on projects by day, from the phone. Everyone sees their own week
// and who else is on their projects.
import { HttpError, json, str, readJson, route, now } from './http.js';
import { postMessage } from './core.js';
import { emit } from './events.js';

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d));
const isTime = (t) => t === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

const SELECT = `SELECT s.id, s.job_id, j.name AS job_name, j.address AS job_address, s.user_id, u.name AS user_name, s.work_date, s.start_time, s.end_time, s.note
  FROM shifts s JOIN jobs j ON j.id = s.job_id JOIN users u ON u.id = s.user_id`;
export const shapeShift = (s) => ({
  id: s.id, date: s.work_date, start: s.start_time, end: s.end_time, note: s.note,
  job: { id: s.job_id, name: s.job_name, address: s.job_address }, user: { id: s.user_id, name: s.user_name },
});

function times(b) {
  const start = str(b.start, 5), end = str(b.end, 5);
  if (!isTime(start) || !isTime(end)) throw new HttpError(400, 'Use times like 07:00.');
  if (start && end && end <= start) throw new HttpError(400, 'The end time must be after the start time.');
  return { start, end, note: str(b.note, 300) };
}

route('GET', '/api/schedule', async (req, env, ctx, { user, url }) => {
  const from = url.searchParams.get('from'), to = url.searchParams.get('to');
  if (!isDate(from) || !isDate(to) || to < from || daysBetween(from, to) > 62) throw new HttpError(400, 'Pick a range of up to two months.');
  const admin = user.role === 'admin';
  // Members see their own days, plus everyone booked on their projects (to know who they work with).
  const { results } = await env.DB.prepare(`${SELECT} WHERE s.work_date BETWEEN ? AND ?
      ${admin ? '' : 'AND s.job_id IN (SELECT job_id FROM members WHERE user_id = ?)'} ORDER BY s.work_date, j.name, s.start_time, u.name`)
    .bind(from, to, ...(admin ? [] : [user.id])).all();
  return json({ shifts: results.map(shapeShift) });
}, { key: true });

route('POST', '/api/schedule', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  const jobId = Number(b.jobId);
  const job = await env.DB.prepare('SELECT id, name FROM jobs WHERE id = ?').bind(jobId).first();
  if (!job) throw new HttpError(400, 'Choose a project.');
  const userIds = [...new Set((Array.isArray(b.userIds) ? b.userIds : []).map(Number).filter(Number.isInteger))].slice(0, 100);
  const dates = [...new Set((Array.isArray(b.dates) ? b.dates : []).filter(isDate))].slice(0, 62);
  if (!userIds.length) throw new HttpError(400, 'Choose at least one person.');
  if (!dates.length) throw new HttpError(400, 'Choose at least one day.');
  const t = times(b);
  const { results: people } = await env.DB.prepare(`SELECT id, name FROM users WHERE disabled = 0 AND id IN (${userIds.map(() => '?').join(',')})`).bind(...userIds).all();
  if (people.length !== userIds.length) throw new HttpError(400, 'One of these people has no active account.');
  const stamp = now();
  await env.DB.batch(people.flatMap((p) => dates.map((d) => env.DB.prepare(`INSERT INTO shifts (job_id, user_id, work_date, start_time, end_time, note, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(job_id, user_id, work_date) DO UPDATE SET start_time = excluded.start_time, end_time = excluded.end_time,
      note = excluded.note, updated_at = ?`).bind(jobId, p.id, d, t.start, t.end, t.note, user.id, stamp))));
  // Scheduling someone on a project gives them access to it.
  for (const p of people) {
    const r = await env.DB.prepare("INSERT OR IGNORE INTO members (job_id, user_id, role) VALUES (?, ?, 'member')").bind(jobId, p.id).run();
    if (r.meta.changes) await postMessage(env, ctx, jobId, p.id, 'system', `${p.name} was added to the project.`);
  }
  const { results } = await env.DB.prepare(`${SELECT} WHERE s.job_id = ? AND s.user_id IN (${people.map(() => '?').join(',')}) AND s.work_date IN (${dates.map(() => '?').join(',')})`)
    .bind(jobId, ...people.map((p) => p.id), ...dates).all();
  const shifts = results.map(shapeShift);
  emit(env, ctx, 'shift.created', { shifts });
  return json({ shifts }, 201);
}, { admin: true });

route('PATCH', '/api/schedule/(\\d+)', async (req, env, ctx, { params }) => {
  const id = Number(params[0]);
  const s = await env.DB.prepare('SELECT * FROM shifts WHERE id = ?').bind(id).first();
  if (!s) throw new HttpError(404, 'This day is no longer on the schedule.');
  const b = await readJson(req);
  const t = times({ start: b.start ?? s.start_time, end: b.end ?? s.end_time, note: b.note ?? s.note });
  const jobId = b.jobId ? Number(b.jobId) : s.job_id;
  if (jobId !== s.job_id) {
    if (!(await env.DB.prepare('SELECT 1 FROM jobs WHERE id = ?').bind(jobId).first())) throw new HttpError(400, 'Choose a project.');
    if (await env.DB.prepare('SELECT 1 FROM shifts WHERE job_id = ? AND user_id = ? AND work_date = ?').bind(jobId, s.user_id, s.work_date).first()) throw new HttpError(409, 'This person is already on that project that day.');
    const r = await env.DB.prepare("INSERT OR IGNORE INTO members (job_id, user_id, role) VALUES (?, ?, 'member')").bind(jobId, s.user_id).run();
    if (r.meta.changes) { const u = await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(s.user_id).first(); await postMessage(env, ctx, jobId, s.user_id, 'system', `${u.name} was added to the project.`); }
  }
  await env.DB.prepare('UPDATE shifts SET job_id = ?, start_time = ?, end_time = ?, note = ?, updated_at = ? WHERE id = ?').bind(jobId, t.start, t.end, t.note, now(), id).run();
  return json({ shift: shapeShift(await env.DB.prepare(`${SELECT} WHERE s.id = ?`).bind(id).first()) });
}, { admin: true });

route('DELETE', '/api/schedule/(\\d+)', async (req, env, ctx, { params }) => {
  const r = await env.DB.prepare('DELETE FROM shifts WHERE id = ?').bind(Number(params[0])).run();
  if (!r.meta.changes) throw new HttpError(404, 'This day is no longer on the schedule.');
  return json({ ok: true });
}, { admin: true });

// Copy one week's schedule onto another week. Days already planned in the target week are kept.
route('POST', '/api/schedule/copy-week', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  if (!isDate(b.from) || !isDate(b.to) || b.from === b.to) throw new HttpError(400, 'Pick the week to copy and the week to fill.');
  const shift = daysBetween(b.from, b.to);
  const r = await env.DB.prepare(`INSERT OR IGNORE INTO shifts (job_id, user_id, work_date, start_time, end_time, note, created_by)
      SELECT s.job_id, s.user_id, date(s.work_date, ? || ' days'), s.start_time, s.end_time, s.note, ?
      FROM shifts s JOIN users u ON u.id = s.user_id WHERE u.disabled = 0 AND s.work_date BETWEEN ? AND ?`)
    .bind(String(shift), user.id, b.from, addDays(b.from, 6)).run();
  return json({ copied: r.meta.changes });
}, { admin: true });
