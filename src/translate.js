// Translation of chat messages and reports with Workers AI. Each person picks their language; messages can be
// translated with a tap, or automatically. Translations are cached, so each message is translated once per language.
import { HttpError, json, str, readJson, route } from './http.js';
import { askJson } from './ai.js';

export const LANGUAGES = {
  en: 'English', es: 'Spanish', fr: 'French', pt: 'Portuguese', it: 'Italian', de: 'German', nl: 'Dutch', pl: 'Polish', ro: 'Romanian',
  uk: 'Ukrainian', ru: 'Russian', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', ur: 'Urdu', bn: 'Bengali', zh: 'Chinese', vi: 'Vietnamese',
  tl: 'Tagalog', ko: 'Korean', ja: 'Japanese', el: 'Greek', sq: 'Albanian', sr: 'Serbian', hr: 'Croatian', bg: 'Bulgarian', ht: 'Haitian Creole',
};
const lang = (v) => { const l = String(v || '').toLowerCase().slice(0, 2); if (!LANGUAGES[l]) throw new HttpError(400, 'Pick a language from the list.'); return l; };

const SCHEMA = {
  type: 'object',
  properties: { items: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, source_language: { type: 'string' }, translation: { type: 'string' } }, required: ['id', 'source_language', 'translation'] } } },
  required: ['items'],
};
// Translate several short texts in one call. Returns Map(id -> { source, text }).
async function translateMany(env, texts, to) {
  const o = await askJson(env,
    `You translate construction job site chat into ${LANGUAGES[to]}. Keep trade terms, measurements, numbers, names and references exact. Keep it short and natural, like a text message. For each item, give the two-letter ISO 639-1 code of its original language as source_language. If an item is already in ${LANGUAGES[to]}, return it unchanged.`,
    JSON.stringify({ items: texts.map(([id, text]) => ({ id, text })) }), SCHEMA, 3000);
  const out = new Map();
  if (o.fake) { for (const [id, text] of texts) out.set(id, { source: 'xx', text: `[${to}] ${text}` }); return out; }
  for (const it of Array.isArray(o.items) ? o.items : []) {
    if (Number.isInteger(it.id) && typeof it.translation === 'string') out.set(it.id, { source: String(it.source_language || '').toLowerCase().slice(0, 2), text: it.translation.slice(0, 8000) });
  }
  return out;
}

route('GET', '/api/languages', async () => json({ languages: LANGUAGES }));

route('PATCH', '/api/me', async (req, env, ctx, { user }) => {
  const b = await readJson(req);
  const sets = [], args = [];
  if (b.name !== undefined) { const n = str(b.name, 80); if (!n) throw new HttpError(400, 'Enter your name.'); sets.push('name = ?'); args.push(n); }
  if (b.language !== undefined) { sets.push('language = ?'); args.push(b.language === '' ? '' : lang(b.language)); }
  if (b.autoTranslate !== undefined) { sets.push('auto_translate = ?'); args.push(b.autoTranslate ? 1 : 0); }
  if (sets.length) await env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...args, user.id).run();
  const u = await env.DB.prepare('SELECT id, email, name, role, language, auto_translate, supplier_id FROM users WHERE id = ?').bind(user.id).first();
  return json({ user: { id: u.id, email: u.email, name: u.name, role: u.role, language: u.language, autoTranslate: !!u.auto_translate, supplierId: u.supplier_id || null } });
});

// Translate chat messages of one project. Body: { ids: [messageId...], to: 'es' }.
route('POST', '/api/jobs/(\\d+)/translate', async (req, env, ctx, { jobId }) => {
  const b = await readJson(req);
  const to = lang(b.to);
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isInteger))].slice(0, 40);
  if (!ids.length) return json({ translations: {} });
  const q = ids.map(() => '?').join(',');
  const { results: msgs } = await env.DB.prepare(`SELECT id, body FROM messages WHERE job_id = ? AND kind != 'system' AND body != '' AND id IN (${q})`).bind(jobId, ...ids).all();
  const { results: cached } = await env.DB.prepare(`SELECT message_id, source_lang, text FROM message_translations WHERE lang = ? AND message_id IN (${q})`).bind(to, ...ids).all();
  const out = {};
  for (const c of cached) out[c.message_id] = { source: c.source_lang, text: c.text };
  const todo = msgs.filter((m) => !out[m.id]).map((m) => [m.id, m.body]);
  for (let i = 0; i < todo.length; i += 20) {
    const got = await translateMany(env, todo.slice(i, i + 20), to);
    const rows = [];
    for (const [id, t] of got) {
      if (!todo.some(([x]) => x === id)) continue;
      out[id] = t;
      rows.push(env.DB.prepare('INSERT OR REPLACE INTO message_translations (message_id, lang, source_lang, text) VALUES (?, ?, ?, ?)').bind(id, to, t.source, t.text));
    }
    if (rows.length) await env.DB.batch(rows);
  }
  return json({ translations: out });
}, { member: true });

// Translate a longer text the person can already see (a daily report). Body: { text, to }.
route('POST', '/api/jobs/(\\d+)/translate-text', async (req, env) => {
  const b = await readJson(req, 60000);
  const to = lang(b.to), text = str(b.text, 12000);
  if (!text) throw new HttpError(400, 'There is nothing to translate.');
  const got = await translateMany(env, [[1, text]], to);
  const t = got.get(1);
  if (!t) throw new HttpError(502, "The translation didn't come through. Try again.");
  return json(t);
}, { member: true });
