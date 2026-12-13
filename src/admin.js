// Admin features: invitations, people, project members and reports.
import { HttpError, json, str, readJson, route, now, sha256Hex, randomToken } from './http.js';
import { postMessage, kick } from './core.js';

const INVITE_DAYS = 14;

function inviteStatus(i) {
  if (i.used_at) return 'used';
  if (i.revoked_at) return 'revoked';
  if (Date.parse(i.expires_at) < Date.now()) return 'expired';
  return 'pending';
}

async function validJobIds(env, ids) {
  if (!Array.isArray(ids)) return [];
  const clean = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
  if (!clean.length) return [];
  const { results } = await env.DB.prepare(`SELECT id FROM jobs WHERE id IN (${clean.map(() => '?').join(',')})`).bind(...clean).all();
  return results.map((r) => r.id);
}

// ---------- invitations ----------
// Creates a one-time sign-up link. Also used to approve a request to join and to invite a supplier's contact.
export async function createInvite(env, user, origin, b) {
  const email = str(b.email, 200), name = str(b.name, 80);
  const role = b.role === 'admin' ? 'admin' : 'member';
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address, or leave it empty.');
  if (email && await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) {
    throw new HttpError(409, 'This person already has an account. Add them to projects from People.');
  }
  const jobIds = await validJobIds(env, b.jobIds);
  const supplierId = b.supplierId ? Number(b.supplierId) : null;
  if (supplierId && !(await env.DB.prepare('SELECT 1 FROM suppliers WHERE id = ?').bind(supplierId).first())) throw new HttpError(400, 'Supplier not found.');
  const token = randomToken();
  const expires = new Date(Date.now() + INVITE_DAYS * 86400e3).toISOString();
  const inv = await env.DB.prepare(`INSERT INTO invites (token_hash, email, name, role, job_ids, invited_by, expires_at, supplier_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, email, name, role, job_ids, created_at, expires_at, supplier_id`)
    .bind(await sha256Hex(token), email, name, supplierId ? 'member' : role, JSON.stringify(jobIds), user.id, expires, supplierId).first();
  return { invite: { ...inv, job_ids: jobIds, status: 'pending' }, link: `${origin}/#/invite/${token}` };
}

route('POST', '/api/admin/invites', async (req, env, ctx, { user, url }) => {
  return json(await createInvite(env, user, url.origin, await readJson(req)), 201);
}, { admin: true });

route('GET', '/api/admin/invites', async (req, env) => {
  const { results } = await env.DB.prepare(`SELECT i.id, i.email, i.name, i.role, i.job_ids, i.created_at, i.expires_at, i.used_at, i.revoked_at,
      inv.name AS invited_by_name, used.name AS used_by_name
    FROM invites i JOIN users inv ON inv.id = i.invited_by LEFT JOIN users used ON used.id = i.used_by
    ORDER BY i.id DESC LIMIT 200`).all();
  return json({ invites: results.map((i) => ({ ...i, job_ids: JSON.parse(i.job_ids), status: inviteStatus(i) })) });
}, { admin: true });

route('DELETE', '/api/admin/invites/(\\d+)', async (req, env, ctx, { params }) => {
  const r = await env.DB.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL').bind(now(), Number(params[0])).run();
  if (!r.meta.changes) throw new HttpError(404, 'This invitation is already used or cancelled.');
  return json({ ok: true });
}, { admin: true });

route('GET', '/api/invites/([A-Za-z0-9_-]{20,64})', async (req, env, ctx, { params }) => {
  const i = await env.DB.prepare(`SELECT i.*, u.name AS invited_by_name, s.name AS supplier_name FROM invites i JOIN users u ON u.id = i.invited_by LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE token_hash = ?`)
    .bind(await sha256Hex(params[0])).first();
  if (!i) throw new HttpError(404, 'This invitation link is not valid.');
  const status = inviteStatus(i);
  if (status !== 'pending') throw new HttpError(410, status === 'used' ? 'This invitation was already used. Sign in instead.' : 'This invitation has expired or was cancelled. Ask your admin for a new one.');
  return json({ invite: { email: i.email, name: i.name, role: i.role, invitedBy: i.invited_by_name, supplier: i.supplier_name || null } });
}, { public: true });

// Called by sign-up when an invite token is given.
export async function signupWithInvite(env, ctx, token, { email, name, pwHash }) {
  const hash = await sha256Hex(token);
  const i = await env.DB.prepare('SELECT * FROM invites WHERE token_hash = ?').bind(hash).first();
  if (!i || inviteStatus(i) !== 'pending') throw new HttpError(410, 'This invitation has expired or was already used. Ask your admin for a new one.');
  if (i.email && i.email.toLowerCase() !== email.toLowerCase()) throw new HttpError(400, `This invitation is for ${i.email}. Use that email address.`);
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
  // Claim the invite first, so the same link can't create two accounts.
  const claim = await env.DB.prepare('UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL').bind(now(), i.id).run();
  if (!claim.meta.changes) throw new HttpError(410, 'This invitation was already used.');
  let user;
  try {
    user = await env.DB.prepare('INSERT INTO users (email, name, pw_hash, role, supplier_id) VALUES (?, ?, ?, ?, ?) RETURNING id, email, name, role, supplier_id')
      .bind(email, name, pwHash, i.role, i.supplier_id).first();
  } catch (e) {
    await env.DB.prepare('UPDATE invites SET used_at = NULL WHERE id = ?').bind(i.id).run();
    throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
  }
  await env.DB.prepare('UPDATE invites SET used_by = ? WHERE id = ?').bind(user.id, i.id).run();
  const jobIds = await validJobIds(env, JSON.parse(i.job_ids));
  for (const jid of jobIds) {
    await env.DB.prepare("INSERT OR IGNORE INTO members (job_id, user_id, role) VALUES (?, ?, 'member')").bind(jid, user.id).run();
    await postMessage(env, ctx, jid, user.id, 'system', `${user.name} joined the project.`);
  }
  return user;
}

// ---------- people ----------
route('GET', '/api/admin/users', async (req, env) => {
  const { results } = await env.DB.prepare(`SELECT u.id, u.name, u.email, u.role, u.disabled, u.created_at, u.last_seen_at, u.supplier_id, s.name AS supplier_name,
      (SELECT json_group_array(job_id) FROM members WHERE user_id = u.id) AS job_ids
    FROM users u LEFT JOIN suppliers s ON s.id = u.supplier_id ORDER BY u.disabled, u.name`).all();
  return json({ users: results.map((u) => ({ ...u, disabled: !!u.disabled, job_ids: JSON.parse(u.job_ids || '[]') })) });
}, { admin: true });

route('PATCH', '/api/admin/users/(\\d+)', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  const b = await readJson(req);
  if (id === user.id && (b.role === 'member' || b.disabled === true)) throw new HttpError(400, "You can't remove your own admin access or turn off your own account.");
  const target = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(id).first();
  if (!target) throw new HttpError(404, 'Person not found.');
  if (b.role === 'admin' || b.role === 'member') await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role, id).run();
  if (typeof b.disabled === 'boolean') {
    await env.DB.prepare('UPDATE users SET disabled = ? WHERE id = ?').bind(b.disabled ? 1 : 0, id).run();
    if (b.disabled) {
      const { results } = await env.DB.prepare('SELECT job_id FROM members WHERE user_id = ?').bind(id).all();
      results.forEach((r) => kick(env, ctx, r.job_id, id));
    }
  }
  const u = await env.DB.prepare('SELECT id, name, email, role, disabled FROM users WHERE id = ?').bind(id).first();
  return json({ user: { ...u, disabled: !!u.disabled } });
}, { admin: true });

// ---------- project members ----------
route('POST', '/api/jobs/(\\d+)/members', async (req, env, ctx, { jobId }) => {
  const b = await readJson(req);
  const ids = [...new Set((Array.isArray(b.userIds) ? b.userIds : [b.userId]).map(Number).filter(Number.isInteger))].slice(0, 200);
  if (!ids.length) throw new HttpError(400, 'Choose at least one person.');
  const added = [];
  for (const id of ids) {
    const u = await env.DB.prepare('SELECT id, name FROM users WHERE id = ? AND disabled = 0').bind(id).first();
    if (!u) continue;
    const r = await env.DB.prepare("INSERT OR IGNORE INTO members (job_id, user_id, role) VALUES (?, ?, 'member')").bind(jobId, id).run();
    if (r.meta.changes) { added.push(u); await postMessage(env, ctx, jobId, id, 'system', `${u.name} was added to the project.`); }
  }
  return json({ added });
}, { admin: true, member: true });

route('DELETE', '/api/jobs/(\\d+)/members/(\\d+)', async (req, env, ctx, { jobId, params }) => {
  const id = Number(params[1]);
  const u = await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(id).first();
  const r = await env.DB.prepare('DELETE FROM members WHERE job_id = ? AND user_id = ?').bind(jobId, id).run();
  if (!r.meta.changes) throw new HttpError(404, 'This person is not on the project.');
  kick(env, ctx, jobId, id);
  await postMessage(env, ctx, jobId, id, 'system', `${u.name} was removed from the project.`);
  return json({ ok: true });
}, { admin: true, member: true });

// ---------- reports ----------
route('GET', '/api/admin/reports', async (req, env) => {
  const q = (sql) => env.DB.prepare(sql).all().then((r) => r.results);
  const [totals] = await q(`SELECT
      (SELECT COUNT(*) FROM users WHERE disabled = 0) AS users_active,
      (SELECT COUNT(*) FROM users WHERE disabled = 1) AS users_disabled,
      (SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled = 0) AS admins,
      (SELECT COUNT(*) FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS invites_pending,
      (SELECT COUNT(*) FROM jobs) AS projects,
      (SELECT COUNT(*) FROM supplies WHERE active = 1) AS supplies,
      (SELECT COUNT(*) FROM orders) AS orders,
      (SELECT COUNT(*) FROM orders WHERE status = 'pending') AS orders_pending,
      (SELECT COUNT(*) FROM orders WHERE status = 'approved') AS orders_approved,
      (SELECT COUNT(*) FROM orders WHERE status = 'rejected') AS orders_rejected,
      (SELECT COUNT(*) FROM messages WHERE kind != 'system') AS messages,
      (SELECT COUNT(*) FROM photos) AS photos,
      (SELECT COUNT(*) FROM tasks) AS tasks,
      (SELECT COUNT(*) FROM tasks WHERE status = 'todo') AS tasks_todo,
      (SELECT COUNT(*) FROM tasks WHERE status = 'in_progress') AS tasks_in_progress,
      (SELECT COUNT(*) FROM tasks WHERE status = 'done') AS tasks_done,
      (SELECT COUNT(*) FROM tasks WHERE status != 'done' AND due_date IS NOT NULL AND due_date < date('now')) AS tasks_overdue`);
  const users = await q(`SELECT u.id, u.name, u.email, u.role, u.disabled, u.created_at, u.last_seen_at,
      (SELECT COUNT(*) FROM members WHERE user_id = u.id) AS projects,
      (SELECT COUNT(*) FROM messages WHERE user_id = u.id AND kind != 'system') AS messages,
      (SELECT COUNT(*) FROM photos WHERE user_id = u.id) AS photos,
      (SELECT COUNT(*) FROM orders WHERE user_id = u.id) AS orders
    FROM users u ORDER BY u.name`);
  const projects = await q(`SELECT j.id, j.name, j.address, j.created_at,
      (SELECT COUNT(*) FROM members WHERE job_id = j.id) AS members,
      (SELECT COUNT(*) FROM messages WHERE job_id = j.id AND kind != 'system') AS messages,
      (SELECT COUNT(*) FROM photos WHERE job_id = j.id) AS photos,
      (SELECT COUNT(*) FROM orders WHERE job_id = j.id) AS orders,
      (SELECT COUNT(*) FROM orders WHERE job_id = j.id AND status = 'pending') AS orders_pending,
      (SELECT MAX(created_at) FROM messages WHERE job_id = j.id) AS last_activity
    FROM jobs j ORDER BY j.name`);
  const supplies = await q(`SELECT s.id, s.name, s.reference, s.category, s.unit, s.supplier, s.price_cents, s.active,
      (SELECT COUNT(*) FROM supply_images WHERE supply_id = s.id) AS images,
      COUNT(DISTINCT o.id) AS orders,
      COALESCE(SUM(CASE WHEN o.id IS NOT NULL THEN oi.quantity END), 0) AS qty_ordered,
      COALESCE(SUM(CASE WHEN o.status = 'approved' THEN oi.quantity END), 0) AS qty_approved
    FROM supplies s LEFT JOIN order_items oi ON oi.supply_id = s.id LEFT JOIN orders o ON o.id = oi.order_id AND o.status != 'cancelled'
    GROUP BY s.id ORDER BY qty_ordered DESC, s.name`);
  const months = await q(`SELECT substr(created_at, 1, 7) AS month, COUNT(*) AS orders,
      SUM(status = 'approved') AS approved, SUM(status = 'rejected') AS rejected, SUM(status = 'pending') AS pending
    FROM orders GROUP BY month ORDER BY month DESC LIMIT 12`);
  // Tasks: status and delay, per project and per person. Overdue = the due date has passed and the task isn't done.
  const LATE = "t.status != 'done' AND t.due_date IS NOT NULL AND t.due_date < date('now')";
  const tasks_by_project = await q(`SELECT j.id, j.name, COUNT(t.id) AS total,
      COALESCE(SUM(t.status = 'todo'), 0) AS todo, COALESCE(SUM(t.status = 'in_progress'), 0) AS in_progress,
      COALESCE(SUM(t.status = 'done'), 0) AS done, COALESCE(SUM(CASE WHEN ${LATE} THEN 1 END), 0) AS overdue
    FROM jobs j LEFT JOIN tasks t ON t.job_id = j.id GROUP BY j.id ORDER BY overdue DESC, total DESC, j.name`);
  const tasks_people = await q(`SELECT u.id, u.name, COUNT(t.id) AS assigned,
      COALESCE(SUM(t.status = 'in_progress'), 0) AS in_progress, COALESCE(SUM(t.status = 'done'), 0) AS done,
      COALESCE(SUM(CASE WHEN ${LATE} THEN 1 END), 0) AS overdue, MAX(CASE WHEN t.status != 'done' THEN t.due_date END) AS next_due
    FROM users u JOIN tasks t ON t.assignee_id = u.id GROUP BY u.id ORDER BY overdue DESC, assigned DESC, u.name`);
  return json({ totals, users: users.map((u) => ({ ...u, disabled: !!u.disabled })), projects, supplies, months, tasks_by_project, tasks_people });
}, { admin: true });

// ---------- requests to join ----------
// Anyone can ask for an account from the sign-in screen. Admins approve (which makes an invitation link to send) or decline.
route('POST', '/api/access-requests', async (req, env) => {
  const b = await readJson(req);
  const name = str(b.name, 80), email = str(b.email, 200), phone = str(b.phone, 40), company = str(b.company, 120), message = str(b.message, 1000);
  if (!name) throw new HttpError(400, 'Enter your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM access_requests WHERE ip = ? AND created_at > ?').bind(ip, new Date(Date.now() - 3600e3).toISOString()).first();
  if (recent.n >= 5) throw new HttpError(429, 'Too many requests. Try again in an hour.');
  // Same answer whether or not the email exists, so the form can't be used to find out who has an account.
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  const open = await env.DB.prepare("SELECT 1 FROM access_requests WHERE email = ? AND status = 'pending'").bind(email).first();
  if (!exists && !open) {
    await env.DB.prepare('INSERT INTO access_requests (name, email, phone, company, message, ip) VALUES (?, ?, ?, ?, ?, ?)').bind(name, email, phone, company, message, ip).run();
  }
  return json({ ok: true }, 201);
}, { public: true });

route('GET', '/api/admin/access-requests', async (req, env, ctx, { url }) => {
  const status = ['pending', 'approved', 'declined'].includes(url.searchParams.get('status')) ? url.searchParams.get('status') : 'pending';
  const { results } = await env.DB.prepare(`SELECT r.id, r.name, r.email, r.phone, r.company, r.message, r.status, r.created_at, r.decided_at, u.name AS decided_by
    FROM access_requests r LEFT JOIN users u ON u.id = r.decided_by WHERE r.status = ? ORDER BY r.id DESC LIMIT 200`).bind(status).all();
  return json({ requests: results });
}, { admin: true });

route('POST', '/api/admin/access-requests/(\\d+)/(approve|decline)', async (req, env, ctx, { user, params, url }) => {
  const id = Number(params[0]);
  const r = await env.DB.prepare("SELECT * FROM access_requests WHERE id = ? AND status = 'pending'").bind(id).first();
  if (!r) throw new HttpError(409, 'This request was already handled.');
  if (params[1] === 'decline') {
    await env.DB.prepare("UPDATE access_requests SET status = 'declined', decided_by = ?, decided_at = ? WHERE id = ?").bind(user.id, now(), id).run();
    return json({ ok: true });
  }
  const b = await readJson(req);
  const out = await createInvite(env, user, url.origin, { email: r.email, name: r.name, role: b.role, jobIds: b.jobIds, supplierId: b.supplierId });
  await env.DB.prepare("UPDATE access_requests SET status = 'approved', decided_by = ?, decided_at = ?, invite_id = ? WHERE id = ?").bind(user.id, now(), out.invite.id, id).run();
  return json({ ...out, request: { name: r.name, email: r.email, phone: r.phone } }, 201);
}, { admin: true });
