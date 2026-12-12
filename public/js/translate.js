// Translation: pick your language once; tap Translate under a message, or turn on automatic translation.
// Also holds the personal settings sheet (name, language).
(() => {
'use strict';
const { $, esc, api, toast, sheet, hooks } = window.GL;

const NAMES = { en: 'English', es: 'Español', fr: 'Français', pt: 'Português', it: 'Italiano', de: 'Deutsch', nl: 'Nederlands', pl: 'Polski', ro: 'Română',
  uk: 'Українська', ru: 'Русский', tr: 'Türkçe', ar: 'العربية', hi: 'हिन्दी', ur: 'اردو', bn: 'বাংলা', zh: '中文', vi: 'Tiếng Việt', tl: 'Tagalog',
  ko: '한국어', ja: '日本語', el: 'Ελληνικά', sq: 'Shqip', sr: 'Srpski', hr: 'Hrvatski', bg: 'Български', ht: 'Kreyòl ayisyen' };
const myLang = () => { const me = GL.me(); const l = (me && me.language) || (navigator.language || 'en').slice(0, 2).toLowerCase(); return NAMES[l] ? l : 'en'; };
GL.myLang = myLang; GL.languageName = (l) => NAMES[l] || l;

// ---------- chat ----------
let queue = new Map(), timer = null;
function show(el, t) {
  const b = el.querySelector('.b'); if (!b) return;
  el.querySelector('.tr')?.remove(); el.querySelector('.trl')?.remove();
  if (!t || t.source === myLang()) return;
  b.insertAdjacentHTML('beforeend', `<div class="tr"><span>${esc(t.source && NAMES[t.source] ? `Translated from ${NAMES[t.source]}` : 'Translated')}</span>${esc(t.text)}</div>`);
}
async function run() {
  timer = null;
  const batch = queue; queue = new Map();
  const byJob = new Map();
  for (const [id, x] of batch) { if (!byJob.has(x.jobId)) byJob.set(x.jobId, []); byJob.get(x.jobId).push(id); }
  for (const [jobId, ids] of byJob) {
    for (let i = 0; i < ids.length; i += 40) {
      try {
        const { translations } = await api(`/api/jobs/${jobId}/translate`, { method: 'POST', body: { ids: ids.slice(i, i + 40), to: myLang() } });
        for (const id of ids.slice(i, i + 40)) { const el = document.querySelector(`#msgs [data-id="${id}"]`); if (el) show(el, translations[id]); batch.get(id).done?.(translations[id]); }
      } catch (e) { for (const id of ids.slice(i, i + 40)) batch.get(id).done?.(null, e); }
    }
  }
}
function request(id, jobId, done) { queue.set(id, { jobId, done }); if (!timer) timer = setTimeout(run, 250); }

hooks.messageEl.push((el, m) => {
  if (m.kind !== 'text' && !(m.kind === 'photo' && m.body)) return;
  const me = GL.me(); if (!me) return;
  if (me.autoTranslate) { request(m.id, m.jobId); return; }
  const t = el.querySelector('.t');
  const a = document.createElement('button'); a.className = 'trl'; a.type = 'button'; a.textContent = 'Translate';
  a.onclick = () => { a.disabled = true; a.textContent = 'Translating'; request(m.id, m.jobId, (tr, err) => {
    if (err) { toast(err.message); a.disabled = false; a.textContent = 'Translate'; return; }
    if (!tr || tr.source === myLang()) { a.textContent = `Already in ${NAMES[myLang()]}`; }
  }); };
  t.append(' · ', a);
});

// ---------- settings ----------
function settings() {
  const me = GL.me();
  const s = sheet(`<h2>Your settings</h2><form class="sf">
    <label class="f" for="stn">Your name</label><input class="in" id="stn" maxlength="80" value="${esc(me.name)}" required>
    <label class="f" for="stl">Your language</label><select class="in" id="stl">${Object.entries(NAMES).map(([k, v]) => `<option value="${k}" ${k === myLang() ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
    <label class="check"><input type="checkbox" id="sta" ${me.autoTranslate ? 'checked' : ''}> Translate chat messages into my language automatically</label>
    <p class="muted">Without this, tap "Translate" under any message.</p>
    <div class="err" role="alert"></div><button class="btn" type="submit">Save</button></form>
    <button class="btn ghost" type="button" id="sto">Sign out</button>`,
    async (x) => {
      const { user } = await api('/api/me', { method: 'PATCH', body: { name: $('#stn', x).value, language: $('#stl', x).value, autoTranslate: $('#sta', x).checked } });
      GL.setMe(user); toast('Saved');
    });
  $('#sto', s).onclick = async () => {
    s.close();
    if ($('#out')) return $('#out').click();
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); localStorage.removeItem('gl-me'); GL.hooks.signout.forEach((f) => f()); location.hash = '#/signin'; location.reload();
  };
}
GL.settings = settings;
hooks.projects.push(() => {
  const out = $('#out'); if (!out || $('#set')) return;
  const b = document.createElement('button'); b.className = 'chip'; b.id = 'set'; b.textContent = 'Settings';
  b.onclick = settings; out.before(b); out.hidden = true;
});
})();
