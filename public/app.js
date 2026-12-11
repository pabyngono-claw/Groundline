// Groundline mobile web app. Plain JavaScript, no build step.
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view'), top = $('#top'), compose = $('#compose'), msgInput = $('#msg'), photoInput = $('#photo');
const COLORS = ['#2f5d7c', '#8a5a2b', '#4b5563', '#7a3e65', '#2e6b5e', '#a3471f'];
const color = id => COLORS[id % COLORS.length];
const initials = n => esc(String(n).split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase());
const time = iso => { const d = new Date(iso); const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

let me = null, live = null, jobs = [], cur = null, map = null, typingTimer = null, lastTyping = 0;

function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); }

async function api(path, opts = {}) {
  const o = { credentials: 'same-origin', ...opts, headers: { ...(opts.headers || {}) } };
  if (o.body && !(o.body instanceof FormData)) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(o.body); }
  let res;
  try { res = await fetch(path, o); } catch { throw new Error('No connection. Check your signal and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth')) { me = null; go('#/signin'); throw new Error(data.error || 'Please sign in.'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

function go(h) { if (location.hash === h) route(); else location.hash = h; }

// Live updates: one WebSocket for the open job. Messages are sent over HTTP and arrive here for everyone.
function closeLive() { if (live) { live.closed = true; clearInterval(live.ping); clearTimeout(live.retry); try { live.ws.close(1000); } catch {} live = null; } }
function openLive(jobId, attempt = 0) {
  closeLive();
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/jobs/${jobId}/live`);
  const me_ = live = { ws, jobId, closed: false };
  ws.onopen = () => {
    me_.ping = setInterval(() => { try { ws.send('{"type":"ping"}'); } catch {} }, 30000);
    if (attempt > 0) catchUp(jobId);
  };
  ws.onmessage = (e) => {
    let d; try { d = JSON.parse(e.data); } catch { return; }
    if (!cur || cur.id !== jobId) return;
    if (d.type === 'message') { addMessage(d.message, true); if (map && d.message.photo && d.message.photo.lat != null) addMarker(d.message.photo, d.message.body, d.message.user.name, true); }
    if (d.type === 'typing') {
      const el = $('#typing'); if (!el) return;
      el.textContent = `${d.name} is typing`; clearTimeout(typingTimer); typingTimer = setTimeout(() => { el.textContent = ''; }, 3000);
    }
  };
  ws.onclose = (e) => {
    clearInterval(me_.ping);
    if (me_.closed || live !== me_) return;
    if (e.code === 4403) { toast('You were removed from this job.'); go('#/jobs'); return; }
    me_.retry = setTimeout(() => { if (cur && cur.id === jobId) openLive(jobId, attempt + 1); }, Math.min(30000, 1000 * 2 ** attempt));
  };
}
async function catchUp(jobId) {
  const ids = [...document.querySelectorAll('#msgs [data-id]')].map(x => Number(x.dataset.id));
  const after = ids.length ? Math.max(...ids) : 0;
  try { const { messages } = await api(`/api/jobs/${jobId}/messages?after=${after}&limit=100`); messages.forEach(m => addMessage(m, true)); } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && cur && (!live || live.ws.readyState > 1)) openLive(cur.id, 1); });

// ---------- screens ----------
function setTop(html) { top.innerHTML = html; }
const brandTop = (title, right = '') => setTop(`<img class="logo" src="/icon.svg" alt=""><h1>${esc(title)}</h1>${right}`);

function renderAuth(mode) {
  cur = null; compose.hidden = true; closeLive(); brandTop('Groundline');
  const up = mode === 'signup';
  view.innerHTML = `<div class="auth"><h2>${up ? 'Create your account' : 'Sign in'}</h2>
    <p>${up ? 'Free for your first job. Invite your whole crew.' : 'Welcome back to the job site.'}</p>
    <form id="af" novalidate>
      ${up ? '<label class="f" for="nm">Your name</label><input class="in" id="nm" autocomplete="name" required maxlength="80">' : ''}
      <label class="f" for="em">Email</label><input class="in" id="em" type="email" autocomplete="email" required inputmode="email">
      <label class="f" for="pw">Password</label><input class="in" id="pw" type="password" autocomplete="${up ? 'new-password' : 'current-password'}" required minlength="8">
      <div class="err" id="ae" role="alert"></div>
      <button class="btn" type="submit">${up ? 'Create account' : 'Sign in'}</button>
    </form>
    <button class="link" id="sw">${up ? 'I already have an account' : 'New here? Create an account'}</button></div>`;
  $('#sw').onclick = () => go(up ? '#/signin' : '#/signup');
  $('#af').onsubmit = async e => {
    e.preventDefault(); const b = e.submitter || $('#af .btn'); b.disabled = true; $('#ae').textContent = '';
    try {
      const body = { email: $('#em').value, password: $('#pw').value }; if (up) body.name = $('#nm').value;
      me = (await api(up ? '/api/auth/signup' : '/api/auth/login', { method: 'POST', body })).user;
      go('#/jobs');
    } catch (err) { $('#ae').textContent = err.message; } finally { b.disabled = false; }
  };
  (up ? $('#nm') : $('#em')).focus();
}

async function renderJobs() {
  cur = null; map = null; compose.hidden = true; closeLive();
  brandTop('Your jobs', `<button class="chip" id="out">Sign out</button>`);
  $('#out').onclick = async () => { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); me = null; closeLive(); go('#/signin'); };
  view.innerHTML = '<div class="pad"><p class="empty">Loading jobs</p></div>';
  try { jobs = (await api('/api/jobs')).jobs; } catch (e) { view.innerHTML = `<div class="pad err">${esc(e.message)}</div>`; return; }
  view.innerHTML = `<div class="pad">
    ${jobs.length ? jobs.map(j => `<button class="card job" data-job="${j.id}"><div class="av" style="background:${color(j.id)}">${initials(j.name)}</div>
      <div><h3>${esc(j.name)}</h3><p>${j.last_at ? esc(j.last_kind === 'photo' && !j.last_body ? 'Photo' : j.last_body) : esc(j.address || 'No messages yet')}</p></div></button>`).join('')
      : `<div class="empty"><h2 style="font-size:28px;color:var(--ink)">No jobs yet</h2><p>Create your first job, or join one with the invite code your foreman sent you.</p></div>`}
    <div class="row2"><button class="btn" id="nj">New job</button><button class="btn alt" id="jj">Join with code</button></div></div>`;
  view.querySelectorAll('[data-job]').forEach(b => b.onclick = () => go(`#/job/${b.dataset.job}/chat`));
  $('#nj').onclick = () => sheet(`<h2>New job</h2><form id="sf"><label class="f" for="jn">Job name</label><input class="in" id="jn" required maxlength="120" placeholder="Riverside Medical, level 3">
    <label class="f" for="ja">Address (optional)</label><input class="in" id="ja" maxlength="200"><div class="err" id="se" role="alert"></div><button class="btn" type="submit">Create job</button></form>`,
    async () => { const { job } = await api('/api/jobs', { method: 'POST', body: { name: $('#jn').value, address: $('#ja').value } }); go(`#/job/${job.id}/chat`); });
  $('#jj').onclick = () => sheet(`<h2>Join a job</h2><form id="sf"><label class="f" for="jc">Invite code</label><input class="in" id="jc" required maxlength="12" autocapitalize="characters" autocomplete="off" placeholder="6 letters and numbers">
    <div class="err" id="se" role="alert"></div><button class="btn" type="submit">Join</button></form>`,
    async () => { const { job } = await api('/api/jobs/join', { method: 'POST', body: { code: $('#jc').value } }); go(`#/job/${job.id}/chat`); });
}

function sheet(html, onSubmit) {
  const s = document.createElement('div'); s.className = 'sheet'; s.setAttribute('role', 'dialog'); s.setAttribute('aria-modal', 'true');
  s.innerHTML = `<div>${html}<button class="btn ghost" data-x type="button">Close</button></div>`;
  document.body.append(s);
  const close = () => { s.remove(); document.removeEventListener('keydown', k); };
  const k = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  s.addEventListener('click', e => { if (e.target === s || e.target.closest('[data-x]')) close(); });
  const f = $('#sf', s);
  if (f) f.onsubmit = async e => { e.preventDefault(); const b = $('button[type=submit]', f); b.disabled = true;
    try { await onSubmit(); close(); } catch (err) { $('#se', s).textContent = err.message; } finally { b.disabled = false; } };
  ($('input', s) || $('button', s)).focus();
  return s;
}

async function renderJob(id, tab) {
  if (!cur || cur.id !== id) {
    try { const d = await api(`/api/jobs/${id}`); cur = { ...d.job, members: d.members, role: d.role, oldest: null }; }
    catch (e) { toast(e.message); go('#/jobs'); return; }
    openLive(id);
  }
  setTop(`<button class="ib" id="bk" aria-label="Back to jobs">&#8592;</button><h1>${esc(cur.name)}<span class="sub">${cur.members.length} ${cur.members.length === 1 ? 'person' : 'people'}${cur.address ? ' · ' + esc(cur.address) : ''}</span></h1><button class="chip" id="inv">Invite</button>`);
  $('#bk').onclick = () => go('#/jobs');
  $('#inv').onclick = () => {
    const s = sheet(`<h2>Invite people</h2><p>Send this code. They sign up, tap Join with code and enter it. Guests are always free.</p><div class="code">${esc(cur.invite_code)}</div>
      <button class="btn alt" id="cp" type="button">Copy code</button><h3 style="margin-top:20px;font-size:20px">On this job</h3>
      <ul class="people">${cur.members.map(m => `<li><span>${esc(m.name)}</span><span style="color:var(--mute)">${m.role === 'owner' ? 'Owner' : 'Member'}</span></li>`).join('')}</ul>`);
    $('#cp', s).onclick = () => navigator.clipboard?.writeText(cur.invite_code).then(() => toast('Code copied'), () => toast('Copy failed. Select the code instead.'));
  };
  view.innerHTML = `<div class="tabs" role="tablist">${['chat', 'map'].map(t => `<button role="tab" aria-selected="${t === tab}" data-tab="${t}">${t === 'chat' ? 'Chat' : 'Photo map'}</button>`).join('')}</div><div id="pane" style="flex:1;display:flex;flex-direction:column;min-height:0"></div>`;
  view.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => go(`#/job/${id}/${b.dataset.tab}`));
  map = null;
  if (tab === 'map') return renderMap();
  compose.hidden = false;
  const pane = $('#pane');
  pane.innerHTML = `<div class="msgs" id="msgs"><p class="empty">Loading messages</p></div><div class="typing" id="typing" aria-live="polite"></div>`;
  pane.style.overflowY = 'auto';
  try {
    const { messages } = await api(`/api/jobs/${id}/messages?limit=50`);
    const box = $('#msgs'); box.innerHTML = '';
    if (messages.length === 50) addMoreButton(box, messages[0].id);
    if (!messages.length) box.innerHTML = '<p class="empty" id="none">No messages yet. Say hello to the crew or post a photo.</p>';
    messages.forEach(m => addMessage(m, false));
    pane.scrollTop = pane.scrollHeight;
  } catch (e) { $('#msgs').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

function addMoreButton(box, beforeId) {
  const b = document.createElement('button'); b.className = 'link more'; b.textContent = 'Load earlier messages';
  b.onclick = async () => {
    b.disabled = true;
    try {
      const { messages } = await api(`/api/jobs/${cur.id}/messages?before=${beforeId}&limit=50`);
      b.remove(); const pane = $('#pane'), h = pane.scrollHeight;
      messages.slice().reverse().forEach(m => box.prepend(msgEl(m)));
      if (messages.length === 50) addMoreButton(box, messages[0].id);
      pane.scrollTop += pane.scrollHeight - h;
    } catch (e) { toast(e.message); b.disabled = false; }
  };
  box.prepend(b);
}

function msgEl(m) {
  const el = document.createElement('div');
  const mine = me && m.user.id === me.id;
  const sys = m.kind === 'system';
  el.className = 'msg' + (sys ? ' sys' : mine ? ' me' : ''); el.dataset.id = m.id;
  if (sys) { el.textContent = m.body; return el; }
  el.innerHTML = `${mine ? '' : `<div class="who">${esc(m.user.name)}</div>`}<div class="b">${m.photo ? `<img src="${esc(m.photo.url)}" alt="Photo from ${esc(m.user.name)}" loading="lazy" data-full="${esc(m.photo.url)}">` : ''}${esc(m.body)}${m.photo ? `<div class="loc">${m.photo.lat != null ? `Located ${m.photo.source === 'exif' ? 'from photo' : 'from phone'}` : 'No location'}</div>` : ''}</div><div class="t">${time(m.createdAt)}</div>`;
  return el;
}

function addMessage(m, live) {
  const box = $('#msgs'); if (!box || box.querySelector(`[data-id="${m.id}"]`)) return;
  $('#none')?.remove();
  const pane = $('#pane'); const atBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
  box.append(msgEl(m));
  if (live && (atBottom || (me && m.user.id === me.id))) pane.scrollTop = pane.scrollHeight;
}

function renderMap() {
  compose.hidden = true;
  const pane = $('#pane');
  pane.innerHTML = `<div id="map" role="region" aria-label="Map of job photos"></div><div class="mapnote" id="mn">Loading photos</div>`;
  if (!window.L) { $('#mn').textContent = 'The map could not load. Check your connection.'; return; }
  map = L.map('map', { zoomControl: true }).setView([39.5, -98.35], 4);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  map.markers = [];
  api(`/api/jobs/${cur.id}/photos`).then(({ photos }) => {
    const placed = photos.filter(p => p.lat != null);
    placed.forEach(p => addMarker(p, p.caption, p.user_name, false));
    if (placed.length) map.fitBounds(L.latLngBounds(placed.map(p => [p.lat, p.lng])).pad(0.3), { maxZoom: 18 });
    $('#mn').textContent = photos.length ? `${placed.length} of ${photos.length} photos have a location.` : 'No photos yet. Photos posted in the chat appear here.';
  }).catch(e => { $('#mn').textContent = e.message; });
}

function addMarker(p, caption, who, live) {
  if (!map) return;
  const div = document.createElement('div'); div.className = 'pop';
  div.innerHTML = `<img src="${esc(p.url)}" alt="Photo from ${esc(who)}"><b>${esc(who)}</b>${caption ? `<div>${esc(caption)}</div>` : ''}`;
  const mk = L.circleMarker([p.lat, p.lng], { radius: 9, color: '#fff', weight: 2, fillColor: '#ff5f1f', fillOpacity: 1 }).addTo(map).bindPopup(div);
  map.markers.push(mk);
  if (live) map.panTo([p.lat, p.lng]);
}

// ---------- compose ----------
compose.onsubmit = async e => {
  e.preventDefault(); const body = msgInput.value.trim(); if (!body || !cur) return;
  const jobId = cur.id; msgInput.value = '';
  try { const r = await api(`/api/jobs/${jobId}/messages`, { method: 'POST', body: { body } }); if (cur?.id === jobId) addMessage(r.message, true); }
  catch (err) { toast(err.message); if (!msgInput.value) msgInput.value = body; }
};
msgInput.addEventListener('input', () => { if (live && live.ws.readyState === 1 && Date.now() - lastTyping > 2000) { lastTyping = Date.now(); live.ws.send('{"type":"typing"}'); } });

function devicePosition() {
  return new Promise(res => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition(p => res(p.coords), () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  });
}
photoInput.onchange = async () => {
  const f = photoInput.files[0]; photoInput.value = ''; if (!f || !cur) return;
  if (f.size > 15 * 1024 * 1024) return toast('Photos can be up to 15 MB.');
  const jobId = cur.id, caption = msgInput.value.trim();
  toast('Uploading photo');
  const pos = await devicePosition();
  const fd = new FormData(); fd.append('photo', f); if (caption) fd.append('caption', caption);
  if (pos) { fd.append('lat', pos.latitude); fd.append('lng', pos.longitude); }
  try { const { message } = await api(`/api/jobs/${jobId}/photos`, { method: 'POST', body: fd }); msgInput.value = ''; if (cur?.id === jobId) addMessage(message, true);
    toast(message.photo.lat != null ? 'Photo posted with its location' : 'Photo posted. Turn on location to place it on the map.'); }
  catch (e) { toast(e.message); }
};

view.addEventListener('click', e => {
  const img = e.target.closest('img[data-full]'); if (!img) return;
  const v = document.createElement('div'); v.className = 'viewer'; v.innerHTML = `<img src="${esc(img.dataset.full)}" alt="${esc(img.alt)}">`;
  v.onclick = () => v.remove(); document.body.append(v);
});

// ---------- router ----------
async function route() {
  const h = location.hash || '#/jobs';
  if (h === '#/signin' || h === '#/signup') return renderAuth(h === '#/signup' ? 'signup' : 'signin');
  if (!me) { try { me = (await api('/api/me')).user; } catch { return; } }
  const m = h.match(/^#\/job\/(\d+)\/(chat|map)$/);
  if (m) return renderJob(Number(m[1]), m[2]);
  return renderJobs();
}
addEventListener('hashchange', route);
route();
})();
