// Supply orders: project members order, admins approve or reject. Each step is posted in the project chat.
import { HttpError, json, str, readJson, route, now } from './http.js';
import { postMessage } from './core.js';
import { emit } from './events.js';

const ORDER_SELECT = `SELECT o.id, o.job_id, j.name AS job_name, o.user_id, u.name AS user_name, o.status, o.note, o.needed_by,
    o.decided_at, o.decision_note, d.name AS decided_by_name, o.created_at,
    (SELECT json_group_array(json_object('supplyId', s.id, 'name', s.name, 'reference', s.reference, 'unit', s.unit, 'quantity', oi.quantity,
        'imageId', (SELECT MIN(id) FROM supply_images WHERE supply_id = s.id)))
      FROM order_items oi JOIN supplies s ON s.id = oi.supply_id WHERE oi.order_id = o.id) AS items
  FROM orders o JOIN jobs j ON j.id = o.job_id JOIN users u ON u.id = o.user_id LEFT JOIN users d ON d.id = o.decided_by`;

const shape = (o) => ({
  id: o.id, job: { id: o.job_id, name: o.job_name }, user: { id: o.user_id, name: o.user_name }, status: o.status, note: o.note,
  neededBy: o.needed_by, createdAt: o.created_at, decidedAt: o.decided_at, decidedBy: o.decided_by_name, decisionNote: o.decision_note,
  items: JSON.parse(o.items || '[]').map((i) => ({ ...i, imageUrl: i.imageId ? `/api/supply-images/${i.imageId}` : null })),
});
const getOrder = async (env, id) => { const o = await env.DB.prepare(`${ORDER_SELECT} WHERE o.id = ?`).bind(id).first(); return o && shape(o); };
const summary = (o) => o.items.map((i) => `${i.quantity} ${i.unit} ${i.name}`).join(', ');

route('POST', '/api/jobs/(\\d+)/orders', async (req, env, ctx, { user, jobId }) => {
  const b = await readJson(req);
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) throw new HttpError(400, 'Add at least one supply to the order.');
  if (items.length > 50) throw new HttpError(400, 'An order can have up to 50 supplies.');
  const clean = new Map();
  for (const it of items) {
    const sid = Number(it && it.supplyId), qty = Number(it && it.quantity);
    if (!Number.isInteger(sid) || !Number.isFinite(qty) || qty <= 0 || qty > 1e6) throw new HttpError(400, 'Each supply needs a quantity above zero.');
    clean.set(sid, (clean.get(sid) || 0) + qty);
  }
  const ids = [...clean.keys()];
  const { results } = await env.DB.prepare(`SELECT id FROM supplies WHERE active = 1 AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  if (results.length !== ids.length) throw new HttpError(400, 'One of the supplies is no longer available. Refresh and try again.');
  const neededBy = /^\d{4}-\d{2}-\d{2}$/.test(String(b.neededBy || '')) ? b.neededBy : null;
  const o = await env.DB.prepare('INSERT INTO orders (job_id, user_id, note, needed_by) VALUES (?, ?, ?, ?) RETURNING id')
    .bind(jobId, user.id, str(b.note, 1000), neededBy).first();
  await env.DB.batch(ids.map((sid) => env.DB.prepare('INSERT INTO order_items (order_id, supply_id, quantity) VALUES (?, ?, ?)').bind(o.id, sid, clean.get(sid))));
  const order = await getOrder(env, o.id);
  await postMessage(env, ctx, jobId, user.id, 'system', `${user.name} ordered ${summary(order)} (order ${order.id}). Waiting for admin approval.`);
  emit(env, ctx, 'order.created', order);
  return json({ order }, 201);
}, { member: true });

route('GET', '/api/jobs/(\\d+)/orders', async (req, env, ctx, { jobId }) => {
  const { results } = await env.DB.prepare(`${ORDER_SELECT} WHERE o.job_id = ? ORDER BY o.id DESC LIMIT 200`).bind(jobId).all();
  return json({ orders: results.map(shape) });
}, { member: true, key: true });

route('GET', '/api/orders', async (req, env, ctx, { user, url }) => {
  const status = url.searchParams.get('status');
  const conds = [], binds = [];
  if (user.role !== 'admin') { conds.push('o.user_id = ?'); binds.push(user.id); }
  if (['pending', 'approved', 'rejected', 'cancelled'].includes(status)) { conds.push('o.status = ?'); binds.push(status); }
  const { results } = await env.DB.prepare(`${ORDER_SELECT} ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}
    ORDER BY (o.status = 'pending') DESC, o.id DESC LIMIT 300`).bind(...binds).all();
  return json({ orders: results.map(shape) });
}, { key: true });

route('POST', '/api/orders/(\\d+)/decision', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  const b = await readJson(req);
  const status = b.decision === 'approve' ? 'approved' : b.decision === 'reject' ? 'rejected' : null;
  if (!status) throw new HttpError(400, 'Choose approve or reject.');
  const note = str(b.note, 1000);
  if (status === 'rejected' && !note) throw new HttpError(400, 'Say why the order is rejected, so the crew knows what to change.');
  const r = await env.DB.prepare("UPDATE orders SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'")
    .bind(status, user.id, now(), note, id).run();
  if (!r.meta.changes) throw new HttpError(409, 'This order was already decided or cancelled.');
  const order = await getOrder(env, id);
  await postMessage(env, ctx, order.job.id, user.id, 'system',
    `${user.name} ${status} order ${id} (${summary(order)})${note ? `: ${note}` : '.'}`);
  emit(env, ctx, 'order.decided', order);
  return json({ order });
}, { admin: true });

route('POST', '/api/orders/(\\d+)/cancel', async (req, env, ctx, { user, params }) => {
  const id = Number(params[0]);
  const cond = user.role === 'admin' ? '' : ' AND user_id = ?';
  const r = await env.DB.prepare(`UPDATE orders SET status = 'cancelled' WHERE id = ? AND status = 'pending'${cond}`)
    .bind(...(user.role === 'admin' ? [id] : [id, user.id])).run();
  if (!r.meta.changes) throw new HttpError(409, 'Only a pending order you placed can be cancelled.');
  const order = await getOrder(env, id);
  await postMessage(env, ctx, order.job.id, user.id, 'system', `${user.name} cancelled order ${id}.`);
  return json({ order });
});
