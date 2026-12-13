// Tasks on a project: admins create them, name an assignee, a location and a due date, and follow status
// and delay in the reports. Each step is posted in the project chat, like supply orders.
import { HttpError, json, str, readJson, route, now } from './http.js';
import { postMessage, roleIn } from './core.js';
import { emit } from './events.js';

const STATUSES = ['todo', 'in_progress', 'done'];
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d));

const SELECT = `SELECT t.id, t.job_id, t.title, t.details, t.location, t.assignee_id, u.name AS assignee_name,
    t.due_date, t.status, t.created_by, c.name AS created_by_name, t.created_at, t.updated_at, t.completed_at
  FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id LEFT JOIN users c ON c.id = t.created_by`;
const shape = (t) => ({
  id: t.id, jobId: t.job_id, title: t.title, details: t.details, location: t.location,
  assignee: t.assignee_id ? { id: t.assignee_id, name: t.assignee_name } : null,
  dueDate: t.due_date, status: t.status, createdBy: t.created_by_name, createdAt: t.created_at, updatedAt: t.updated_at, completedAt: t.completed_at,
});
const one = async (env, id) => { const t = await env.DB.prepare(`${SELECT} WHERE t.id = ?`).bind(id).first(); return t && shape(t); };
const when = (t) => (t.dueDate ? `, due ${t.dueDate}` : '');

function taskFields(b) {
  const title = str(b.title, 160);
  if (!title) throw new HttpError(400, 'Give the task a name.');
  const due = b.dueDate === undefined ? undefined : (b.dueDate ? (isDate(b.dueDate) ? b.dueDate : null) : '');
  if (due === null) throw new HttpError(400, 'Pick a valid due date, or leave it empty.');
  const status = b.status === undefined ? undefined : (STATUSES.includes(b.status) ? b.status : null);
  if (status === null) throw new HttpError(400, 'The status is to do, in progress or done.');
  return {
    title, details: str(b.details, 4000), location: str(b.location, 200),
    ...(due !== undefined ? { due_date: due || null } : {}),
    ...(status !== undefined ? { status } : {}),
  };
}

// Assign to someone on the project (or another admin): assignment gives no access by itself.
async function assigneeFor(env, jobId, id) {
  if (id === null || id === undefined || id === '') return null;
  const uid = Number(id);
  if (!Number.isInteger(uid)) throw new HttpError(400, 'Choose who the task is assigned to, or leave it empty.');
  const u = await env.DB.prepare(`SELECT u.id, u.name FROM users u WHERE u.id = ? AND u.disabled = 0
      AND (u.role = 'admin' OR u.id IN (SELECT user_id FROM members WHERE job_id = ?))`).bind(uid, jobId).first();
  if (!u) throw new HttpError(400, 'Assign the task to someone on the project.');
  return u;
}

route('GET', '/api/jobs/(\\d+)/tasks', async (req, env, ctx, { jobId, url, user }) => {
  const status = url.searchParams.get('status'), assigneeId = Number(url.searchParams.get('assigneeId')) || 0;
  const where = ['t.job_id = ?'], args = [jobId];
  if (STATUSES.includes(status)) { where.push('t.status = ?'); args.push(status); }
  // mine=1 shows the person's own tasks; assigneeId narrows to one person (admins use it in reports).
  if (assigneeId || url.searchParams.get('mine') === '1') { where.push('t.assignee_id = ?'); args.push(assigneeId || user.id); }
  const { results } = await env.DB.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY (t.status != 'done') DESC, t.due_date IS NULL, t.due_date, t.id DESC LIMIT 500`)
    .bind(...args).all();
  return json({ tasks: results.map(shape) });
}, { member: true, key: true });

route('POST', '/api/jobs/(\\d+)/tasks', async (req, env, ctx, { user, jobId }) => {
  const b = await readJson(req);
  const f = taskFields(b);
  const who = await assigneeFor(env, jobId, b.assigneeId);
  const t = await env.DB.prepare(`INSERT INTO tasks (job_id, title, details, location, assignee_id, due_date, status, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .bind(jobId, f.title, f.details, f.location, who ? who.id : null, f.due_date ?? null, f.status ?? 'todo', user.id).first();
  const task = await one(env, t.id);
  await postMessage(env, ctx, jobId, user.id, 'system',
    `${user.name} added the task "${task.title}"${task.assignee ? `, assigned to ${task.assignee.name}` : ''}${when(task)}.`);
  emit(env, ctx, 'task.created', task);
  return json({ task }, 201);
}, { admin: true, member: true });

route('PATCH', '/api/tasks/(\\d+)', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  const cur = await one(env, id);
  if (!cur || !(await roleIn(env, cur.jobId, user))) throw new HttpError(404, 'Task not found.');
  const b = await readJson(req);
  const admin = user.role === 'admin';
  // People on the project move a task along (its status). Only admins change what the task is.
  if (!admin && (b.title !== undefined || b.details !== undefined || b.location !== undefined || b.assigneeId !== undefined || b.dueDate !== undefined)) {
    throw new HttpError(403, 'Only an admin can change the task itself. You can update its status.');
  }
  const f = {};
  if (admin) {
    if (b.title !== undefined) {
      const title = str(b.title, 160);
      if (!title) throw new HttpError(400, 'Give the task a name.');
      f.title = title;
    }
    if (b.details !== undefined) f.details = str(b.details, 4000);
    if (b.location !== undefined) f.location = str(b.location, 200);
    if (b.dueDate !== undefined) f.due_date = b.dueDate ? (isDate(b.dueDate) ? b.dueDate : null) : null;
    if (b.assigneeId !== undefined) {
      const who = await assigneeFor(env, cur.jobId, b.assigneeId);
      f.assignee_id = who ? who.id : null;
    }
  }
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'The status is to do, in progress or done.');
    f.status = b.status;
    f.completed_at = b.status === 'done' ? now() : null;
  }
  const keys = Object.keys(f);
  if (!keys.length) throw new HttpError(400, 'Nothing to change.');
  await env.DB.prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...keys.map((k) => f[k]), now(), id).run();
  const task = await one(env, id);
  if (f.status && f.status !== cur.status) {
    const verb = f.status === 'done' ? 'completed' : f.status === 'in_progress' ? 'started' : 'reopened';
    await postMessage(env, ctx, cur.jobId, user.id, 'system', `${user.name} ${verb} the task "${task.title}".`);
  } else if (f.assignee_id !== undefined && f.assignee_id !== (cur.assignee ? cur.assignee.id : null)) {
    await postMessage(env, ctx, cur.jobId, user.id, 'system',
      `${user.name} assigned "${task.title}" to ${task.assignee ? task.assignee.name : 'nobody'}${when(task)}.`);
  }
  emit(env, ctx, 'task.updated', task);
  return json({ task });
});

route('DELETE', '/api/tasks/(\\d+)', async (req, env, ctx, { user, params }) => {
  const t = await env.DB.prepare('DELETE FROM tasks WHERE id = ? RETURNING job_id, title').bind(Number(params[0])).first();
  if (!t) throw new HttpError(404, 'Task not found.');
  await postMessage(env, ctx, t.job_id, user.id, 'system', `${user.name} deleted the task "${t.title}".`);
  return json({ ok: true });
}, { admin: true });
