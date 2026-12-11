// Small HTTP helpers shared by all route modules.
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

export const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };

export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...headers },
});

export const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const num = (v, lo, hi) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
export const now = () => new Date().toISOString();

export async function readJson(req, maxBytes = 50000) {
  if (!(req.headers.get('Content-Type') || '').includes('application/json')) throw new HttpError(415, 'Send JSON.');
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'Request too large.');
  try { return JSON.parse(text) || {}; } catch { throw new HttpError(400, 'Bad request.'); }
}

// Route table. Options: public (no sign-in), admin (admins only), member (path's first number is a project the user can open).
export const routes = [];
export const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler, ...opts });

export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const MAX_IMAGE = 15 * 1024 * 1024;

export async function readImage(req, field = 'photo') {
  if (Number(req.headers.get('Content-Length') || 0) > MAX_IMAGE + 64 * 1024) throw new HttpError(413, 'Images can be up to 15 MB.');
  let form; try { form = await req.formData(); } catch { throw new HttpError(400, 'Choose a JPEG, PNG or WebP image up to 15 MB.'); }
  const file = form.get(field);
  if (!file || typeof file === 'string' || !IMAGE_TYPES[file.type]) throw new HttpError(400, 'Choose a JPEG, PNG or WebP image up to 15 MB.');
  if (file.size > MAX_IMAGE) throw new HttpError(413, 'Images can be up to 15 MB.');
  return { form, file, buf: await file.arrayBuffer() };
}

export function sha256Hex(text) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then((b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''));
}

export function randomToken(bytes = 24) {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Minimal RFC 4180 CSV parser: quoted fields, escaped quotes, commas and newlines inside quotes.
// Uses ";" as the separator when the header row has more of them than commas (Excel in many European locales).
export function parseCsv(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}
