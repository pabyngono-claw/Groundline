// Suppliers: contact details and an exact location, shown on the map to admins and crews.
// A supplier's people can get their own account (linked to the supplier) to chat and see the orders for their supplies.
import { HttpError, json, str, num, readJson, route, parseCsv } from './http.js';
import { canSeeSupplies } from './core.js';

const COLS = `s.id, s.name, s.contact_name, s.phone, s.email, s.website, s.address, s.lat, s.lng, s.notes, s.active, s.created_at,
  (SELECT COUNT(*) FROM supplies WHERE supplier_id = s.id AND active = 1) AS supplies,
  (SELECT json_group_array(json_object('id', u.id, 'name', u.name)) FROM users u WHERE u.supplier_id = s.id AND u.disabled = 0) AS contacts`;
export const shapeSupplier = (s) => ({
  id: s.id, name: s.name, contactName: s.contact_name, phone: s.phone, email: s.email, website: s.website, address: s.address,
  lat: s.lat, lng: s.lng, notes: s.notes, active: !!s.active, supplies: s.supplies, contacts: JSON.parse(s.contacts || '[]'),
});

function fields(b) {
  const f = {
    name: str(b.name, 120), contact_name: str(b.contactName, 120), phone: str(b.phone, 40), email: str(b.email, 200), website: str(b.website, 300),
    address: str(b.address, 300), notes: str(b.notes, 2000),
  };
  if (!f.name) throw new HttpError(400, 'Give the supplier a name.');
  if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw new HttpError(400, 'Enter a valid email address, or leave it empty.');
  if (f.website && !/^https?:\/\//i.test(f.website)) f.website = `https://${f.website}`;
  const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
  if ((lat === null) !== (lng === null)) throw new HttpError(400, 'Pick the location on the map again.');
  f.lat = lat; f.lng = lng;
  if (typeof b.active === 'boolean') f.active = b.active ? 1 : 0;
  return f;
}
const one = async (env, id) => { const s = await env.DB.prepare(`SELECT ${COLS} FROM suppliers s WHERE s.id = ?`).bind(id).first(); return s && shapeSupplier(s); };

// Find a supplier by name, creating it if needed. Used when a supply names its supplier.
export async function supplierIdFor(env, name) {
  name = str(name, 120);
  if (!name) return null;
  await env.DB.prepare('INSERT OR IGNORE INTO suppliers (name) VALUES (?)').bind(name).run();
  return (await env.DB.prepare('SELECT id FROM suppliers WHERE name = ?').bind(name).first()).id;
}

route('GET', '/api/suppliers', async (req, env, ctx, { user, url }) => {
  if (!(await canSeeSupplies(env, user))) return json({ suppliers: [] });
  const all = user.role === 'admin' && url.searchParams.get('all') === '1';
  const { results } = await env.DB.prepare(`SELECT ${COLS} FROM suppliers s ${all ? '' : 'WHERE s.active = 1'} ORDER BY s.name`).all();
  return json({ suppliers: results.map(shapeSupplier) });
}, { key: true });

route('GET', '/api/suppliers/(\\d+)', async (req, env, ctx, { user, params }) => {
  const s = await one(env, Number(params[0]));
  if (!s || !(await canSeeSupplies(env, user)) || (!s.active && user.role !== 'admin')) throw new HttpError(404, 'Supplier not found.');
  return json({ supplier: s });
});

route('POST', '/api/admin/suppliers', async (req, env) => {
  const f = fields(await readJson(req));
  try {
    const r = await env.DB.prepare(`INSERT INTO suppliers (name, contact_name, phone, email, website, address, lat, lng, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
      .bind(f.name, f.contact_name, f.phone, f.email, f.website, f.address, f.lat, f.lng, f.notes).first();
    return json({ supplier: await one(env, r.id) }, 201);
  } catch (e) { if (String(e.message).includes('UNIQUE')) throw new HttpError(409, `A supplier called ${f.name} already exists.`); throw e; }
}, { admin: true });

route('PATCH', '/api/admin/suppliers/(\\d+)', async (req, env, ctx, { params }) => {
  const id = Number(params[0]);
  const f = fields(await readJson(req));
  const keys = Object.keys(f);
  try {
    const r = await env.DB.prepare(`UPDATE suppliers SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...keys.map((k) => f[k]), id).run();
    if (!r.meta.changes) throw new HttpError(404, 'Supplier not found.');
  } catch (e) { if (String(e.message).includes('UNIQUE')) throw new HttpError(409, `A supplier called ${f.name} already exists.`); throw e; }
  // Keep the supplier name shown on its supplies in step.
  await env.DB.prepare('UPDATE supplies SET supplier = ? WHERE supplier_id = ?').bind(f.name, id).run();
  return json({ supplier: await one(env, id) });
}, { admin: true });

// CSV import. Columns (any order, case-insensitive): name, contact, phone, email, website, address, notes.
// Rows are matched on name: new names are added, existing ones are updated. An empty or missing column keeps what the
// supplier already has, so a short file never wipes contact details. Location comes from the map afterwards.
const SUPPLIER_HEADER = { name: 'name', nom: 'name', supplier: 'name', fournisseur: 'name',
  contact: 'contact', 'contact name': 'contact', contact_name: 'contact', 'contact person': 'contact',
  phone: 'phone', telephone: 'phone', 'téléphone': 'phone', tel: 'phone', mobile: 'phone',
  email: 'email', courriel: 'email', 'e-mail': 'email', mail: 'email',
  website: 'website', web: 'website', site: 'website', 'site web': 'website', url: 'website',
  address: 'address', adresse: 'address', location: 'address',
  notes: 'notes', note: 'notes', remarks: 'notes', remarques: 'notes' };

route('POST', '/api/admin/suppliers/import', async (req, env) => {
  const rows = parseCsv((await readJson(req, 2_000_000)).csv || '');
  if (rows.length < 2) throw new HttpError(400, 'The file needs a header row and at least one supplier.');
  if (rows.length > 2001) throw new HttpError(400, 'Import up to 2,000 suppliers at a time.');
  const cols = rows[0].map((h) => SUPPLIER_HEADER[h.trim().toLowerCase()] || null);
  if (!cols.includes('name')) throw new HttpError(400, 'The header row needs at least a "name" column.');
  const errors = [], stmts = [];
  let created = 0, updated = 0;
  const seen = new Set();
  for (let i = 1; i < rows.length; i++) {
    const rec = {};
    cols.forEach((c, j) => { if (c) rec[c] = (rows[i][j] || '').trim(); });
    // Columns may be missing from the header, so every optional field is read safely.
    const field = (k, max) => String(rec[k] ?? '').slice(0, max);
    const name = field('name', 120);
    if (!name) { errors.push({ row: i + 1, error: 'Give the supplier a name.' }); continue; }
    const key = name.toLowerCase();
    if (seen.has(key)) { errors.push({ row: i + 1, error: `${name} appears twice in the file.` }); continue; }
    seen.add(key);
    let website = field('website', 300);
    if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
    const email = field('email', 200);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { errors.push({ row: i + 1, error: `${email} is not a valid email address.` }); continue; }
    const exists = await env.DB.prepare('SELECT id FROM suppliers WHERE name = ?').bind(name).first();
    if (exists) updated++; else created++;
    stmts.push(env.DB.prepare(`INSERT INTO suppliers (name, contact_name, phone, email, website, address, notes) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET ${['contact_name', 'phone', 'email', 'website', 'address', 'notes']
        .map((c) => `${c} = CASE WHEN excluded.${c} != '' THEN excluded.${c} ELSE suppliers.${c} END`).join(', ')}`)
      .bind(name, field('contact', 120), field('phone', 40), email, website, field('address', 300), field('notes', 2000)));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return json({ created, updated, errors });
}, { admin: true });
