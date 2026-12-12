// Supplies catalog: admins add, edit and import supplies with images; project members search them.
import { HttpError, json, str, num, readJson, readImage, route, now, parseCsv, IMAGE_TYPES } from './http.js';
import { canSeeSupplies, serveObject } from './core.js';
import { supplierIdFor } from './suppliers.js';

const MAX_IMAGES = 8;
const STOP = new Set('a an and are as at be by for from has in is it its of on or that the this to with image photo picture shows showing shown there which some appears close up view white background object item'.split(' '));

const words = (text) => [...new Set(String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .split(/[^a-z0-9#.\-/]+/).map((w) => w.replace(/^[.\-/]+|[.\-/]+$/g, '')).filter((w) => w.length > 1 && !STOP.has(w)))].slice(0, 12);

const SUPPLY_COLS = `s.id, s.name, s.reference, s.description, s.category, s.unit, s.supplier, s.supplier_id, s.price_cents, s.active, s.created_at, s.updated_at,
  (SELECT json_group_array(id) FROM (SELECT id FROM supply_images WHERE supply_id = s.id ORDER BY id)) AS image_ids`;
const shape = (s, admin) => {
  const ids = JSON.parse(s.image_ids || '[]');
  const out = {
    id: s.id, name: s.name, reference: s.reference, description: s.description, category: s.category, unit: s.unit,
    supplier: s.supplier, supplierId: s.supplier_id, price: s.price_cents === null ? null : s.price_cents / 100, active: !!s.active,
    images: ids.map((id) => ({ id, url: `/api/supply-images/${id}` })),
  };
  if (admin) { out.createdAt = s.created_at; out.updatedAt = s.updated_at; }
  if (s.score !== undefined) out.score = s.score;
  return out;
};

function fields(b, partial) {
  const f = {};
  const set = (k, v) => { if (!partial || b[k] !== undefined) f[k] = v; };
  set('name', str(b.name, 160));
  set('reference', str(b.reference, 80));
  set('description', str(b.description, 2000));
  set('category', str(b.category, 80));
  set('unit', str(b.unit, 30) || 'each');
  set('supplier', str(b.supplier, 120));
  if (!partial || b.price !== undefined) {
    const p = b.price === null || b.price === '' ? null : num(String(b.price).replace(/[^0-9.\-]/g, ''), 0, 1e9);
    if (b.price !== null && b.price !== '' && b.price !== undefined && p === null) throw new HttpError(400, 'Price must be a number.');
    f.price_cents = p === null ? null : Math.round(p * 100);
  }
  if (!partial && !f.name) throw new HttpError(400, 'Give the supply a name.');
  if (!partial && !f.reference) throw new HttpError(400, 'Give the supply a reference.');
  if (partial && f.name === '') throw new HttpError(400, 'Give the supply a name.');
  if (partial && f.reference === '') throw new HttpError(400, 'Give the supply a reference.');
  return f;
}

// Link a supply to a supplier record: by supplierId when the form picked one, else by the typed supplier name.
async function withSupplier(env, f, b) {
  if (b.supplierId !== undefined && b.supplierId !== null && b.supplierId !== '') {
    const s = await env.DB.prepare('SELECT id, name FROM suppliers WHERE id = ?').bind(Number(b.supplierId)).first();
    if (!s) throw new HttpError(400, 'Supplier not found.');
    f.supplier = s.name; f.supplier_id = s.id;
  } else if (f.supplier !== undefined) f.supplier_id = await supplierIdFor(env, f.supplier);
  return f;
}

// Ranked search. mode "all": every word must match (typed search). mode "any": rank by how many words match (photo search).
async function search(env, terms, { mode = 'all', limit = 50, includeInactive = false } = {}) {
  const hay = "lower(s.name || ' ' || s.reference || ' ' || s.description || ' ' || s.category || ' ' || s.supplier || ' ' || s.image_tags)";
  const binds = [], conds = [];
  let score = '0';
  for (const w of terms) {
    const like = `%${w.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
    conds.push(`${hay} LIKE ? ESCAPE '\\'`); binds.push(like);
    score += ` + (CASE WHEN lower(s.reference) = ? THEN 100 WHEN lower(s.reference) LIKE ? ESCAPE '\\' THEN 30 ELSE 0 END)
      + (CASE WHEN lower(s.name) LIKE ? ESCAPE '\\' THEN 10 ELSE 0 END)
      + (CASE WHEN lower(s.category || ' ' || s.description) LIKE ? ESCAPE '\\' THEN 3 ELSE 0 END)
      + (CASE WHEN lower(s.image_tags) LIKE ? ESCAPE '\\' THEN 2 ELSE 0 END)`;
  }
  const scoreBinds = terms.flatMap((w) => { const like = `%${w.replace(/[%_\\]/g, (c) => '\\' + c)}%`; return [w, like, like, like, like]; });
  const where = [includeInactive ? '1' : 's.active = 1'];
  if (conds.length) where.push(`(${conds.join(mode === 'all' ? ' AND ' : ' OR ')})`);
  const sql = `SELECT ${SUPPLY_COLS}, (${score}) AS score FROM supplies s WHERE ${where.join(' AND ')}
    ORDER BY ${terms.length ? 'score DESC,' : ''} s.name LIMIT ?`;
  const { results } = await env.DB.prepare(sql).bind(...scoreBinds, ...binds, limit).all();
  return results;
}

// Describe an image in words with Workers AI, for search by photo. Returns '' when AI isn't available.
async function describe(env, buf) {
  if (!env.AI) return '';
  const model = env.VISION_MODEL || '@cf/llava-hf/llava-1.5-7b-hf';
  const r = await env.AI.run(model, {
    image: [...new Uint8Array(buf)],
    prompt: 'This is a photo of a construction supply or material. In under 25 words, name the item and describe its material, shape, colour and any size or label you can read.',
    max_tokens: 80,
  });
  return String(r?.description || r?.response || '').slice(0, 600);
}

// ---------- search (project members) ----------
route('GET', '/api/jobs/(\\d+)/supplies', async (req, env, ctx, { url, user }) => {
  const q = str(url.searchParams.get('q') || '', 200);
  const rows = await search(env, words(q), { mode: 'all', limit: 60 });
  return json({ supplies: rows.map((s) => shape(s, user.role === 'admin')) });
}, { member: true });

route('POST', '/api/jobs/(\\d+)/supplies/photo-search', async (req, env, ctx, { user }) => {
  const { buf } = await readImage(req);
  if (!env.AI) throw new HttpError(503, 'Search by photo is not switched on for this server yet.');
  let text;
  try { text = await describe(env, buf); } catch (e) { console.error(e); throw new HttpError(502, "Couldn't read the photo. Try again, or search by name."); }
  const terms = words(text);
  const rows = terms.length ? await search(env, terms, { mode: 'any', limit: 20 }) : [];
  return json({ description: text, terms, supplies: rows.filter((r) => r.score > 0).map((s) => shape(s, user.role === 'admin')) });
}, { member: true });

route('GET', '/api/supplies/(\\d+)', async (req, env, ctx, { user, params }) => {
  if (!(await canSeeSupplies(env, user))) throw new HttpError(404, 'Supply not found.');
  const s = await env.DB.prepare(`SELECT ${SUPPLY_COLS} FROM supplies s WHERE s.id = ?`).bind(Number(params[0])).first();
  if (!s || (!s.active && user.role !== 'admin')) throw new HttpError(404, 'Supply not found.');
  return json({ supply: shape(s, user.role === 'admin') });
});

route('GET', '/api/supply-images/(\\d+)', async (req, env, ctx, { user, params }) => {
  if (!(await canSeeSupplies(env, user))) throw new HttpError(404, 'Image not found.');
  const i = await env.DB.prepare('SELECT r2_key, mime FROM supply_images WHERE id = ?').bind(Number(params[0])).first();
  if (!i) throw new HttpError(404, 'Image not found.');
  return serveObject(env, i.r2_key, i.mime);
});

// ---------- catalog management (admins) ----------
route('GET', '/api/admin/supplies', async (req, env, ctx, { url }) => {
  const q = str(url.searchParams.get('q') || '', 200);
  const rows = await search(env, words(q), { mode: 'all', limit: 500, includeInactive: url.searchParams.get('all') === '1' });
  return json({ supplies: rows.map((s) => shape(s, true)) });
}, { admin: true });

route('POST', '/api/admin/supplies', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  const f = await withSupplier(env, fields(b, false), b);
  try {
    const s = await env.DB.prepare(`INSERT INTO supplies (name, reference, description, category, unit, supplier, supplier_id, price_cents, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`).bind(f.name, f.reference, f.description, f.category, f.unit, f.supplier, f.supplier_id, f.price_cents, user.id).first();
    return json({ supply: shape(await env.DB.prepare(`SELECT ${SUPPLY_COLS} FROM supplies s WHERE s.id = ?`).bind(s.id).first(), true) }, 201);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, `A supply with reference ${f.reference} already exists.`);
    throw e;
  }
}, { admin: true });

route('PATCH', '/api/admin/supplies/(\\d+)', async (req, env, ctx, { params }) => {
  const id = Number(params[0]);
  const b = await readJson(req);
  const f = await withSupplier(env, fields(b, true), b);
  if (typeof b.active === 'boolean') f.active = b.active ? 1 : 0;
  const keys = Object.keys(f);
  if (!keys.length) throw new HttpError(400, 'Nothing to change.');
  try {
    const r = await env.DB.prepare(`UPDATE supplies SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .bind(...keys.map((k) => f[k]), now(), id).run();
    if (!r.meta.changes) throw new HttpError(404, 'Supply not found.');
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, `A supply with reference ${f.reference} already exists.`);
    throw e;
  }
  return json({ supply: shape(await env.DB.prepare(`SELECT ${SUPPLY_COLS} FROM supplies s WHERE s.id = ?`).bind(id).first(), true) });
}, { admin: true });

route('POST', '/api/admin/supplies/(\\d+)/images', async (req, env, ctx, { params }) => {
  const id = Number(params[0]);
  if (!(await env.DB.prepare('SELECT 1 FROM supplies WHERE id = ?').bind(id).first())) throw new HttpError(404, 'Supply not found.');
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM supply_images WHERE supply_id = ?').bind(id).first();
  if (n.n >= MAX_IMAGES) throw new HttpError(400, `A supply can have up to ${MAX_IMAGES} images.`);
  const { file, buf } = await readImage(req, 'image');
  const key = `supplies/${id}/${crypto.randomUUID()}.${IMAGE_TYPES[file.type]}`;
  await env.PHOTOS.put(key, buf, { httpMetadata: { contentType: file.type } });
  const img = await env.DB.prepare('INSERT INTO supply_images (supply_id, r2_key, mime) VALUES (?, ?, ?) RETURNING id').bind(id, key, file.type).first();
  // Describe the image in the background so search by photo can match it.
  if (env.AI) {
    ctx.waitUntil(describe(env, buf).then((text) => text && env.DB.prepare(
      "UPDATE supplies SET image_tags = trim(substr(image_tags || ' ' || ?, 1, 2000)) WHERE id = ?").bind(text, id).run()).catch((e) => console.error('describe failed', e)));
  }
  return json({ image: { id: img.id, url: `/api/supply-images/${img.id}` } }, 201);
}, { admin: true });

route('DELETE', '/api/admin/supply-images/(\\d+)', async (req, env, ctx, { params }) => {
  const i = await env.DB.prepare('DELETE FROM supply_images WHERE id = ? RETURNING r2_key').bind(Number(params[0])).first();
  if (!i) throw new HttpError(404, 'Image not found.');
  ctx.waitUntil(env.PHOTOS.delete(i.r2_key));
  return json({ ok: true });
}, { admin: true });

// CSV import. Columns (any order, case-insensitive): name, reference, description, category, unit, supplier, price.
// Rows are matched on reference: new references are added, existing ones are updated.
const HEADER = { name: 'name', nom: 'name', reference: 'reference', ref: 'reference', référence: 'reference', sku: 'reference', code: 'reference',
  description: 'description', details: 'description', category: 'category', catégorie: 'category', categorie: 'category',
  unit: 'unit', unité: 'unit', unite: 'unit', supplier: 'supplier', fournisseur: 'supplier', vendor: 'supplier', price: 'price', prix: 'price', 'unit price': 'price' };

route('POST', '/api/admin/supplies/import', async (req, env, ctx, { user }) => {
  const b = await readJson(req, 2_000_000);
  const rows = parseCsv(b.csv || '');
  if (rows.length < 2) throw new HttpError(400, 'The file needs a header row and at least one supply.');
  if (rows.length > 2001) throw new HttpError(400, 'Import up to 2,000 supplies at a time.');
  const cols = rows[0].map((h) => HEADER[h.trim().toLowerCase()] || null);
  if (!cols.includes('name') || !cols.includes('reference')) throw new HttpError(400, 'The header row needs at least "name" and "reference" columns.');
  const errors = [], stmts = [];
  let created = 0, updated = 0;
  const seen = new Set();
  for (let i = 1; i < rows.length; i++) {
    const rec = {};
    cols.forEach((c, j) => { if (c) rec[c] = (rows[i][j] || '').trim(); });
    let f;
    try { f = fields(rec, false); } catch (e) { errors.push({ row: i + 1, error: e.message }); continue; }
    const key = f.reference.toLowerCase();
    if (seen.has(key)) { errors.push({ row: i + 1, error: `Reference ${f.reference} appears twice in the file.` }); continue; }
    seen.add(key);
    const exists = await env.DB.prepare('SELECT id FROM supplies WHERE reference = ?').bind(f.reference).first();
    if (exists) updated++; else created++;
    const sid = await supplierIdFor(env, f.supplier);
    stmts.push(env.DB.prepare(`INSERT INTO supplies (name, reference, description, category, unit, supplier, supplier_id, price_cents, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(reference) DO UPDATE SET name = excluded.name, description = excluded.description, category = excluded.category,
        unit = excluded.unit, supplier = excluded.supplier, supplier_id = excluded.supplier_id, price_cents = excluded.price_cents, active = 1, updated_at = ?`)
      .bind(f.name, f.reference, f.description, f.category, f.unit, f.supplier, sid, f.price_cents, user.id, now()));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  return json({ created, updated, errors });
}, { admin: true });
