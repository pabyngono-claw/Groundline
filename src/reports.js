// Daily site reports. Field staff speak their report (Whisper turns it into text, the text model sorts it into
// the report's sections), or let the AI draft it from the day's chat, photos and orders, then edit and submit.
import { HttpError, json, str, num, readJson, route, now } from './http.js';
import { postMessage } from './core.js';
import { transcribe, askJson, needAi } from './ai.js';
import { emit } from './events.js';

export const FIELDS = ['weather', 'crew_count', 'crew', 'work_done', 'issues', 'safety', 'deliveries', 'next_steps', 'notes'];
const TEXT_MAX = 4000;
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d));

const SELECT = `SELECT r.*, u.name AS user_name, j.name AS job_name FROM daily_reports r JOIN users u ON u.id = r.user_id JOIN jobs j ON j.id = r.job_id`;
export const shapeReport = (r) => ({
  id: r.id, jobId: r.job_id, jobName: r.job_name, date: r.report_date, status: r.status, user: { id: r.user_id, name: r.user_name },
  weather: r.weather, crewCount: r.crew_count, crew: r.crew, workDone: r.work_done, issues: r.issues, safety: r.safety,
  deliveries: r.deliveries, nextSteps: r.next_steps, notes: r.notes, transcript: r.transcript,
  createdAt: r.created_at, updatedAt: r.updated_at, submittedAt: r.submitted_at,
});
const API_KEYS = { weather: 'weather', crewCount: 'crew_count', crew: 'crew', workDone: 'work_done', issues: 'issues', safety: 'safety', deliveries: 'deliveries', nextSteps: 'next_steps', notes: 'notes' };

function cleanFields(b) {
  const f = {};
  for (const [k, col] of Object.entries(API_KEYS)) {
    if (k === 'crewCount') { const n = Number(b.crewCount); f[col] = b.crewCount === '' || b.crewCount == null || !Number.isInteger(n) || n < 0 || n > 10000 ? null : n; }
    else f[col] = str(b[k], TEXT_MAX);
  }
  return f;
}

route('GET', '/api/jobs/(\\d+)/reports', async (req, env, ctx, { jobId, url, user }) => {
  const date = url.searchParams.get('date');
  // Everyone on the project sees submitted reports; drafts only by their author.
  const where = ['r.job_id = ?', "(r.status = 'submitted' OR r.user_id = ?)"], args = [jobId, user.id];
  if (isDate(date)) { where.push('r.report_date = ?'); args.push(date); }
  const { results } = await env.DB.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY r.report_date DESC, r.id DESC LIMIT 200`).bind(...args).all();
  return json({ reports: results.map(shapeReport) });
}, { member: true, key: true });

route('GET', '/api/jobs/(\\d+)/reports/(\\d{4}-\\d{2}-\\d{2})/mine', async (req, env, ctx, { jobId, user, params }) => {
  const r = await env.DB.prepare(`${SELECT} WHERE r.job_id = ? AND r.user_id = ? AND r.report_date = ?`).bind(jobId, user.id, params[1]).first();
  return json({ report: r ? shapeReport(r) : null });
}, { member: true });

route('PUT', '/api/jobs/(\\d+)/reports/(\\d{4}-\\d{2}-\\d{2})/mine', async (req, env, ctx, { jobId, user, params }) => {
  const date = params[1];
  if (!isDate(date)) throw new HttpError(400, 'Pick a valid date.');
  const b = await readJson(req, 100000);
  const f = cleanFields(b);
  const transcript = str(b.transcript, 20000);
  const submit = b.submit === true;
  const before = await env.DB.prepare('SELECT status FROM daily_reports WHERE job_id = ? AND user_id = ? AND report_date = ?').bind(jobId, user.id, date).first();
  if (submit && !f.work_done && !f.issues && !f.notes) throw new HttpError(400, 'Say or write what was done today before submitting.');
  const cols = FIELDS.concat('transcript');
  const vals = FIELDS.map((c) => f[c]).concat(transcript);
  const status = submit || before?.status === 'submitted' ? 'submitted' : 'draft';
  const t = now();
  // Where the phone was when the report was saved, for the admin's map.
  let lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
  if (lat === null || lng === null) lat = lng = null;
  await env.DB.prepare(`INSERT INTO daily_reports (job_id, user_id, report_date, status, ${cols.join(', ')}, updated_at, submitted_at, lat, lng)
      VALUES (?, ?, ?, ?, ${cols.map(() => '?').join(', ')}, ?, ?, ?, ?)
      ON CONFLICT(job_id, user_id, report_date) DO UPDATE SET status = excluded.status, ${cols.map((c) => `${c} = excluded.${c}`).join(', ')},
        updated_at = excluded.updated_at, submitted_at = COALESCE(daily_reports.submitted_at, excluded.submitted_at),
        lat = COALESCE(excluded.lat, daily_reports.lat), lng = COALESCE(excluded.lng, daily_reports.lng)`)
    .bind(jobId, user.id, date, status, ...vals, t, status === 'submitted' ? t : null, lat, lng).run();
  const r = shapeReport(await env.DB.prepare(`${SELECT} WHERE r.job_id = ? AND r.user_id = ? AND r.report_date = ?`).bind(jobId, user.id, date).first());
  if (status === 'submitted' && before?.status !== 'submitted') {
    const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    await postMessage(env, ctx, jobId, user.id, 'system', `${user.name} submitted the daily report for ${day}.`);
    emit(env, ctx, 'report.submitted', r);
  }
  return json({ report: r });
}, { member: true });

route('DELETE', '/api/jobs/(\\d+)/reports/(\\d{4}-\\d{2}-\\d{2})/mine', async (req, env, ctx, { jobId, user, params }) => {
  const r = await env.DB.prepare("DELETE FROM daily_reports WHERE job_id = ? AND user_id = ? AND report_date = ? AND status = 'draft'").bind(jobId, user.id, params[1]).run();
  if (!r.meta.changes) throw new HttpError(409, 'Only a draft can be deleted.');
  return json({ ok: true });
}, { member: true });

// ---------- voice ----------
const AUDIO_MAX = 25 * 1024 * 1024;
route('POST', '/api/jobs/(\\d+)/reports/transcribe', async (req, env) => {
  needAi(env, 'Voice reports');
  if (Number(req.headers.get('Content-Length') || 0) > AUDIO_MAX + 64 * 1024) throw new HttpError(413, 'Recordings can be up to about 20 minutes.');
  let form; try { form = await req.formData(); } catch { throw new HttpError(400, 'Send a recording.'); }
  const file = form.get('audio');
  if (!file || typeof file === 'string' || !/^(audio|video)\//.test(file.type || 'audio/')) throw new HttpError(400, 'Send a recording.');
  if (file.size > AUDIO_MAX) throw new HttpError(413, 'Recordings can be up to about 20 minutes.');
  if (file.size < 800) throw new HttpError(400, 'The recording is empty. Hold the phone closer and try again.');
  const text = await transcribe(env, await file.arrayBuffer());
  if (!text) throw new HttpError(422, "We didn't catch any words. Try again a little closer to the phone.");
  return json({ text });
}, { member: true });

const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    weather: { type: 'string' }, crew_count: { type: ['integer', 'null'] }, crew: { type: 'string' }, work_done: { type: 'string' },
    issues: { type: 'string' }, safety: { type: 'string' }, deliveries: { type: 'string' }, next_steps: { type: 'string' }, notes: { type: 'string' },
  },
  required: FIELDS,
};
const SECTIONS = `Sections:
- weather: conditions on site (short).
- crew_count: number of workers on site, or null if not said.
- crew: who was on site, trades and subcontractors.
- work_done: work completed or in progress today.
- issues: problems, delays, defects, things blocking work.
- safety: incidents, near misses, safety observations.
- deliveries: materials and equipment delivered or used.
- next_steps: plan for tomorrow, what is needed.
- notes: anything else worth keeping.
Write short factual lines, one per item, each starting with "- " (except weather and crew_count). Never invent facts: leave a section as "" when nothing was said about it. Write in the same language as the source.`;

function currentText(cur) {
  if (!cur || typeof cur !== 'object') return '';
  const f = cleanFields(cur);
  const filled = FIELDS.filter((k) => f[k] !== '' && f[k] != null);
  return filled.length ? `\n\nThe report already contains this. Keep it, and add or correct with the new information:\n${JSON.stringify(Object.fromEntries(filled.map((k) => [k, f[k]])))}` : '';
}
const fromAi = (o) => {
  if (o.fake) o = { weather: '', crew_count: 5, crew: '', work_done: `- ${o.user.slice(0, 300)}`, issues: '', safety: '', deliveries: '', next_steps: '', notes: '' };
  const f = cleanFields({ weather: o.weather, crewCount: o.crew_count, crew: o.crew, workDone: o.work_done, issues: o.issues, safety: o.safety, deliveries: o.deliveries, nextSteps: o.next_steps, notes: o.notes });
  return Object.fromEntries(Object.entries(API_KEYS).map(([k, col]) => [k, f[col]]));
};

route('POST', '/api/jobs/(\\d+)/reports/structure', async (req, env) => {
  const b = await readJson(req, 100000);
  const transcript = str(b.transcript, 20000);
  if (!transcript) throw new HttpError(400, 'There is nothing to sort yet. Record or type what happened today.');
  const o = await askJson(env, `You turn a construction worker's spoken end-of-day account into a daily site report. ${SECTIONS}`,
    `Spoken account:\n"""${transcript}"""${currentText(b.current)}`, REPORT_SCHEMA);
  return json({ fields: fromAi(o) });
}, { member: true });

// ---------- AI agent: draft the report from the day's activity ----------
route('POST', '/api/jobs/(\\d+)/reports/draft', async (req, env, ctx, { jobId }) => {
  needAi(env, 'AI drafting');
  const b = await readJson(req, 100000);
  const from = Date.parse(b.from), to = Date.parse(b.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 36 * 3600e3) throw new HttpError(400, 'Pick a valid day.');
  const [fromIso, toIso] = [new Date(from).toISOString(), new Date(to).toISOString()];
  const [msgs, photos, orders] = await Promise.all([
    env.DB.prepare(`SELECT m.kind, m.body, m.created_at, u.name FROM messages m JOIN users u ON u.id = m.user_id
      WHERE m.job_id = ? AND m.created_at >= ? AND m.created_at < ? AND m.photo_id IS NULL ORDER BY m.id LIMIT 400`).bind(jobId, fromIso, toIso).all(),
    env.DB.prepare(`SELECT p.created_at, u.name, (SELECT body FROM messages WHERE photo_id = p.id LIMIT 1) AS caption FROM photos p JOIN users u ON u.id = p.user_id
      WHERE p.job_id = ? AND p.created_at >= ? AND p.created_at < ? ORDER BY p.id LIMIT 200`).bind(jobId, fromIso, toIso).all(),
    env.DB.prepare(`SELECT o.id, o.status, (SELECT group_concat(oi.quantity || ' ' || s.unit || ' ' || s.name, ', ') FROM order_items oi JOIN supplies s ON s.id = oi.supply_id WHERE oi.order_id = o.id) AS items
      FROM orders o WHERE o.job_id = ? AND o.created_at >= ? AND o.created_at < ?`).bind(jobId, fromIso, toIso).all(),
  ]);
  const lines = [];
  for (const m of msgs.results) lines.push(`${m.created_at.slice(11, 16)} ${m.kind === 'system' ? '[app]' : m.name + ':'} ${m.body}`);
  for (const p of photos.results) lines.push(`${p.created_at.slice(11, 16)} ${p.name} posted a photo${p.caption ? `: ${p.caption}` : ''}`);
  for (const o of orders.results) lines.push(`Supply order ${o.id} (${o.status}): ${o.items}`);
  const sources = { messages: msgs.results.length, photos: photos.results.length, orders: orders.results.length };
  if (!lines.length) throw new HttpError(422, 'Nothing was posted in this project that day, so there is nothing to draft from. Speak or type the report instead.');
  lines.sort();
  const transcript = str(b.transcript, 20000);
  const o = await askJson(env, `You are the site secretary of a construction project. From the project's chat for one day, write that day's site report. ${SECTIONS}`,
    `Project chat for the day (times are UTC):\n${lines.join('\n').slice(0, 24000)}${transcript ? `\n\nWhat the foreman said:\n"""${transcript}"""` : ''}${currentText(b.current)}`, REPORT_SCHEMA);
  return json({ fields: fromAi(o), sources });
}, { member: true });
