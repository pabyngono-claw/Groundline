// Groundline mobile web app. Plain JavaScript, no build step.
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
// For writes after an await: the person may have moved to another screen, so the element can be gone.
const $h = s => $(s) || document.createElement('div');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view'), top = $('#top'), compose = $('#compose'), nav = $('#nav'), msgInput = $('#msg'), photoInput = $('#photo');
const COLORS = ['#2f5d7c', '#8a5a2b', '#4b5563', '#7a3e65', '#2e6b5e', '#a3471f'];
const color = id => COLORS[id % COLORS.length];
const initials = n => esc(String(n).split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase());
const time = iso => { if (!iso) return ''; const d = new Date(iso); const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const day = iso => iso ? new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const money = n => n == null ? '' : n.toLocaleString([], { style: 'currency', currency: 'USD' });
const qty = n => Number(n).toLocaleString([], { maximumFractionDigits: 3 });
const STATUS = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled', used: 'Used', expired: 'Expired', revoked: 'Cancelled' };

let me = null, live = null, jobs = [], cur = null, map = null, typingTimer = null, lastTyping = 0;
const carts = {}; // project id -> Map(supplyId -> { supply, quantity })
const isAdmin = () => me && me.role === 'admin';

function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2800); }

async function api(path, opts = {}) {
  const o = { credentials: 'same-origin', ...opts, headers: { ...(opts.headers || {}) } };
  if (o.body && !(o.body instanceof FormData)) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(o.body); }
  let res;
  try { res = await fetch(path, o); } catch { throw new Error('No connection. Check your signal and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth')) { me = null; localStorage.removeItem('gl-me'); closeLive(); go('#/signin'); throw new Error(data.error || 'Please sign in.'); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
function go(h) { if (location.hash === h) route(); else location.hash = h; }

// ---------- live updates for the open project ----------
function closeLive() { if (live) { live.closed = true; clearInterval(live.ping); clearTimeout(live.retry); try { live.ws.close(1000); } catch {} live = null; } }
function openLive(jobId, attempt = 0) {
  closeLive();
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/jobs/${jobId}/live`);
  const L = live = { ws, jobId, closed: false };
  ws.onopen = () => { L.ping = setInterval(() => { try { ws.send('{"type":"ping"}'); } catch {} }, 30000); if (attempt > 0) catchUp(jobId); };
  ws.onmessage = e => {
    let d; try { d = JSON.parse(e.data); } catch { return; }
    if (!cur || cur.id !== jobId) return;
    if (d.type === 'message') {
      addMessage(d.message, true);
      if (map && d.message.photo && d.message.photo.lat != null) addMarker(d.message.photo, d.message.body, d.message.user.name, true);
      if (d.message.kind === 'system' && /order \d+/.test(d.message.body) && cur.tab === 'orders') renderOrdersTab();
      if (d.message.kind === 'system' && /task "/.test(d.message.body) && cur.tab === 'tasks' && extraTabs.tasks) extraTabs.tasks(cur);
    }
    if (d.type === 'typing') { const el = $('#typing'); if (!el) return; el.textContent = `${d.name} is typing`; clearTimeout(typingTimer); typingTimer = setTimeout(() => { el.textContent = ''; }, 3000); }
  };
  ws.onclose = e => {
    clearInterval(L.ping);
    if (L.closed || live !== L) return;
    if (e.code === 4403) { toast('You were removed from this project.'); go('#/projects'); return; }
    L.retry = setTimeout(() => { if (cur && cur.id === jobId) openLive(jobId, attempt + 1); }, Math.min(30000, 1000 * 2 ** attempt));
  };
}
async function catchUp(jobId) {
  const ids = $$('#msgs [data-id]').map(x => Number(x.dataset.id));
  try { const { messages } = await api(`/api/jobs/${jobId}/messages?after=${ids.length ? Math.max(...ids) : 0}&limit=100`); messages.forEach(m => addMessage(m, true)); } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && cur && (!live || live.ws.readyState > 1)) openLive(cur.id, 1); });

// ---------- layout helpers ----------
const ICON = {
  projects: '<path d="M3 21h18v-2H3zM5 17h3V9H5zm5.5 0h3V5h-3zm5.5 0h3v-6h-3z"/>',
  orders: '<path d="M7 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm10 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM5.2 4H2v2h2l3.6 7.6-1.4 2.4c-.6 1.1.2 2 1.2 2H19v-2H7.4l1.1-2h7.4c.8 0 1.4-.4 1.7-1L21 6H6.2z"/>',
  supplies: '<path d="M20 7 12 3 4 7v10l8 4 8-4zm-8 11.8L6 16V9.2l6 3zm1-8.4L7.2 7.5 12 5.1l4.8 2.4z"/>',
  people: '<path d="M16 11a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm-8 0a3 3 0 1 0-3-3 3 3 0 0 0 3 3zm0 2c-2.3 0-7 1.2-7 3.5V19h14v-2.5C15 14.2 10.3 13 8 13zm8 0c-.3 0-.6 0-1 .1 1.2.8 2 2 2 3.4V19h6v-2.5c0-2.3-4.7-3.5-7-3.5z"/>',
  reports: '<path d="M5 9h3v10H5zm5.5-4h3v14h-3zM16 13h3v6h-3z"/>',
  more: '<path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z"/>',
};
// Bottom bar. Feature scripts (public/js/*.js) add their screens through GL.addNav.
const extraNav = [];
const badges = {}; // nav key -> number shown on the icon
const navKind = () => (isAdmin() ? 'admin' : me && me.supplierId ? 'supplier' : 'member');
const NAV_ORDER = { admin: ['projects', 'messages', 'map', 'schedule', 'orders', 'more'], member: ['projects', 'messages', 'map', 'schedule', 'orders'], supplier: ['messages', 'orders'] };
let navActive = '';
function showNav(active, pending) {
  if (pending !== undefined) badges.orders = pending;
  if (['supplies', 'people', 'reports', 'suppliers'].includes(active)) active = 'more';
  navActive = active;
  const items = { projects: ['Projects', '#/projects'], orders: [isAdmin() ? 'Approvals' : 'Orders', '#/orders'], more: ['More', '#/admin'] };
  for (const n of extraNav) items[n.key] = [(isAdmin() && n.adminLabel) || n.label, n.href];
  nav.innerHTML = NAV_ORDER[navKind()].filter(k => items[k]).map(k => `<a href="${items[k][1]}" ${k === active ? 'aria-current="page"' : ''}><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICON[k]}</svg>${items[k][0]}<span class="dot" data-badge="${k}" ${badges[k] ? '' : 'hidden'}>${badges[k] || ''}</span></a>`).join('');
  nav.hidden = false;
}
function setBadge(key, n) {
  badges[key] = n;
  const el = nav.querySelector(`[data-badge="${key}"]`); if (el) { el.textContent = n || ''; el.hidden = !n; }
}
const brandTop = (title, right = '') => { top.innerHTML = `<img class="logo" src="/icon.svg" alt=""><h1>${esc(title)}</h1>${right}`; };
function screen(navKey, title, right) { cur = null; map = null; closeLive(); compose.hidden = true; brandTop(title, right); if (navKey) showNav(navKey); else nav.hidden = true; }

function sheet(html, onSubmit) {
  const s = document.createElement('div'); s.className = 'sheet'; s.setAttribute('role', 'dialog'); s.setAttribute('aria-modal', 'true');
  s.innerHTML = `<div>${html}<button class="btn ghost" data-x type="button">Close</button></div>`;
  document.body.append(s);
  const close = () => { s.remove(); document.removeEventListener('keydown', k); };
  const k = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', k);
  s.addEventListener('click', e => { if (e.target === s || e.target.closest('[data-x]')) close(); });
  s.close = close;
  const f = $('form.sf', s);
  if (f && onSubmit) f.onsubmit = async e => {
    e.preventDefault(); const b = $('button[type=submit]', f); b.disabled = true; const err = $('.err', f); if (err) err.textContent = '';
    try { if ((await onSubmit(s)) !== false) close(); } catch (er) { if (err) err.textContent = er.message; else toast(er.message); } finally { b.disabled = false; }
  };
  ($('input:not([type=hidden]):not([readonly]), select, textarea', s) || $('button', s)).focus();
  return s;
}
function downloadCsv(name, rows) {
  const cell = v => { const t = v == null ? '' : String(v); return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const blob = new Blob(['﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const copy = text => navigator.clipboard?.writeText(text).then(() => toast('Copied'), () => toast('Copy failed. Select the text instead.'));

// ---------- sign-in, first admin, invitations ----------
async function renderAuth(mode, token) {
  screen(null, 'Groundline');
  let setup = { needsAdmin: false }, inv = null, err = '';
  try { setup = await api('/api/setup'); } catch {}
  if (mode === 'invite') { try { inv = (await api(`/api/invites/${encodeURIComponent(token)}`)).invite; } catch (e) { err = e.message; } }
  if (mode === 'signup' && !setup.needsAdmin) mode = 'signin';
  if (mode === 'signin' && setup.needsAdmin) mode = 'signup';
  const up = mode !== 'signin';
  const title = mode === 'invite' ? (inv ? 'Join Groundline' : 'Invitation not valid') : up ? 'Create the admin account' : 'Sign in';
  const lede = mode === 'invite' ? (inv ? `${esc(inv.invitedBy)} invited you${inv.role === 'admin' ? ' as an admin' : ''}. Create your account to get started.` : esc(err))
    : up ? 'This is the first account, so it will be the admin. You can invite everyone else afterwards.' : 'Welcome back to the job site.';
  view.innerHTML = `<div class="auth"><h2>${title}</h2><p>${lede}</p>
    ${mode === 'invite' && !inv ? '<a class="btn alt" href="#/signin">Go to sign in</a>' : `<form id="af" novalidate>
      ${up ? `<label class="f" for="nm">Your name</label><input class="in" id="nm" autocomplete="name" required maxlength="80" value="${esc(inv?.name)}">` : ''}
      <label class="f" for="em">Email</label><input class="in" id="em" type="email" autocomplete="email" required inputmode="email" value="${esc(inv?.email)}" ${inv?.email ? 'readonly' : ''}>
      <label class="f" for="pw">Password</label><input class="in" id="pw" type="password" autocomplete="${up ? 'new-password' : 'current-password'}" required minlength="8">
      ${up ? '<p class="muted" style="margin:6px 0 0">At least 8 characters.</p>' : ''}
      <div class="err" id="ae" role="alert"></div>
      <button class="btn" type="submit">${up ? 'Create account' : 'Sign in'}</button>
    </form>
    ${mode === 'signin' ? '<p class="muted" style="margin-top:16px">New here? <a class="link" href="#/request">Ask for access</a> or get an invitation link from your admin.</p>' : mode === 'invite' ? '<a class="link" href="#/signin">I already have an account</a>' : ''}`}</div>`;
  const f = $('#af'); if (!f) return;
  f.onsubmit = async e => {
    e.preventDefault(); const b = $('#af .btn'); b.disabled = true; $('#ae').textContent = '';
    try {
      const body = { email: $('#em').value, password: $('#pw').value };
      if (up) body.name = $('#nm').value;
      if (mode === 'invite') body.invite = token;
      me = (await api(up ? '/api/auth/signup' : '/api/auth/login', { method: 'POST', body })).user;
      localStorage.setItem('gl-me', JSON.stringify(me)); flushOutbox(); go('#/projects');
    } catch (er) { $('#ae').textContent = er.message; } finally { b.disabled = false; }
  };
  (up && !inv?.name ? $('#nm') : inv?.email ? $('#pw') : $('#em')).focus();
}

// ---------- projects list ----------
async function renderProjects() {
  screen('projects', 'Projects', `<button class="chip" id="out">Sign out</button>`);
  $('#out').onclick = async () => { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); me = null; localStorage.removeItem('gl-me'); GL.hooks.signout.forEach(f => f()); go('#/signin'); };
  view.innerHTML = '<div class="pad"><p class="empty">Loading projects</p></div>';
  try { jobs = (await api('/api/jobs')).jobs; } catch (e) { view.innerHTML = `<div class="pad err">${esc(e.message)}</div>`; return; }
  const pending = jobs.reduce((a, j) => a + j.pending_orders, 0);
  if (isAdmin()) setBadge('orders', pending);
  view.innerHTML = `<div class="pad">
    ${isAdmin() ? '<button class="btn" id="nj" style="margin:0 0 14px">New project</button>' : ''}
    ${jobs.length ? jobs.map(j => `<a class="card job" href="#/project/${j.id}/chat" style="text-decoration:none"><div class="av" style="background:${color(j.id)}">${initials(j.name)}</div>
      <div><h3>${esc(j.name)}</h3><p>${j.last_at ? esc(j.last_kind === 'photo' && !j.last_body ? 'Photo' : j.last_body) : esc(j.address || 'No messages yet')}</p>
      <p>${j.member_count} ${j.member_count === 1 ? 'person' : 'people'}${j.pending_orders ? ` · <b style="color:var(--ort)">${j.pending_orders} order${j.pending_orders > 1 ? 's' : ''} waiting</b>` : ''}</p></div></a>`).join('')
      : `<div class="empty"><h2 style="font-size:28px;color:var(--ink)">No projects yet</h2><p>${isAdmin() ? 'Create your first project, then invite your crew from People.' : 'Your admin will add you to a project. It will show up here.'}</p></div>`}</div>`;
  GL.hooks.projects.forEach(f => f(view.firstElementChild));
  if (isAdmin()) $('#nj').onclick = () => GL.editProject(null);
}

// ---------- one project ----------
const TABS = [['chat', 'Chat'], ['photos', 'Photo map'], ['supplies', 'Supplies'], ['orders', 'Orders']];
const extraTabs = {}; // tab key -> render function, from feature scripts
async function renderProject(id, tab) {
  if (!cur || cur.id !== id) {
    try { const d = await api(`/api/jobs/${id}`); cur = { ...d.job, members: d.members, role: d.role }; }
    catch (e) { toast(e.message); go('#/projects'); return; }
    openLive(id);
  }
  cur.tab = tab; map = null; nav.hidden = true;
  top.innerHTML = `<a class="ib" href="#/projects" aria-label="Back to projects" style="display:grid;place-items:center;text-decoration:none">&#8592;</a><h1>${esc(cur.name)}<span class="sub">${cur.members.length} ${cur.members.length === 1 ? 'person' : 'people'}${cur.address ? ' · ' + esc(cur.address) : ''}</span></h1><button class="chip" id="ppl">Info</button>`;
  $('#ppl').onclick = projectPeople;
  GL.hooks.projectTop.forEach(f => f(top, cur));
  view.innerHTML = `<div class="tabs" role="tablist">${TABS.map(([t, l]) => `<button role="tab" aria-selected="${t === tab}" data-tab="${t}">${l}</button>`).join('')}</div><div id="pane" style="flex:1;display:flex;flex-direction:column;min-height:0;overflow-y:auto"></div>`;
  $$('[data-tab]').forEach(b => b.onclick = () => go(`#/project/${id}/${b.dataset.tab}`));
  compose.hidden = tab !== 'chat';
  if (tab === 'photos') return renderMap();
  if (tab === 'supplies') return renderSuppliesTab();
  if (tab === 'orders') return renderOrdersTab();
  if (extraTabs[tab]) return extraTabs[tab](cur);
  return renderChat();
}

async function projectPeople() {
  const admin = isAdmin();
  let users = [];
  if (admin) { try { users = (await api('/api/admin/users')).users.filter(u => !u.disabled); } catch (e) { toast(e.message); } }
  const inIds = new Set(cur.members.map(m => m.id));
  const others = users.filter(u => !inIds.has(u.id));
  const s = sheet(`<h2>${esc(cur.name)}</h2><div id="pinfo"></div><div class="sec">People on this project (${cur.members.length})</div>
    <ul class="people">${cur.members.map(m => `<li><span>${esc(m.name)}${m.account_role === 'admin' ? ' <span class="pill admin">Admin</span>' : ''}</span>${admin && m.id !== me.id ? `<button class="link" data-rm="${m.id}">Remove</button>` : ''}</li>`).join('')}</ul>
    ${admin ? `<form class="sf" style="margin-top:16px">${others.length ? `<label class="f" for="addu">Add someone who already has an account</label>
      <select class="in" id="addu">${others.map(u => `<option value="${u.id}">${esc(u.name)} (${esc(u.email)})</option>`).join('')}</select>
      <div class="err" role="alert"></div><button class="btn" type="submit">Add to project</button>` : '<p class="muted">Everyone with an account is already on this project.</p>'}</form>
      <button class="btn alt" type="button" id="invnew">Invite someone new</button>` : '<p class="muted" style="margin-top:12px">Only an admin can add or remove people.</p>'}`,
    others.length ? async () => { await api(`/api/jobs/${cur.id}/members`, { method: 'POST', body: { userId: Number($('#addu').value) } }); await refreshProject(); toast('Added to the project'); } : null);
  $$('[data-rm]', s).forEach(b => b.onclick = async () => {
    try { await api(`/api/jobs/${cur.id}/members/${b.dataset.rm}`, { method: 'DELETE' }); s.close(); await refreshProject(); toast('Removed from the project'); } catch (e) { toast(e.message); }
  });
  const inv = $('#invnew', s); if (inv) inv.onclick = () => { s.close(); inviteSheet([cur.id]); };
  GL.hooks.projectInfo.forEach(f => f($('#pinfo', s), cur, s));
}
async function refreshProject() { const d = await api(`/api/jobs/${cur.id}`); Object.assign(cur, d.job); cur.members = d.members; const sub = $('.top .sub'); if (sub) sub.textContent = `${cur.members.length} ${cur.members.length === 1 ? 'person' : 'people'}${cur.address ? ' · ' + cur.address : ''}`; }

// chat
async function renderChat() {
  const pane = $('#pane');
  pane.innerHTML = `<div class="msgs" id="msgs"><p class="empty">Loading messages</p></div><div class="typing" id="typing" aria-live="polite"></div>`;
  try {
    const { messages } = await api(`/api/jobs/${cur.id}/messages?limit=50`);
    const box = $('#msgs'); if (!box) return; box.innerHTML = '';
    if (messages.length === 50) addMoreButton(box, messages[0].id);
    if (!messages.length) box.innerHTML = '<p class="empty" id="none">No messages yet. Say hello to the crew or post a photo.</p>';
    messages.forEach(m => addMessage(m, false));
    await showWaiting(cur.id);
    pane.scrollTop = pane.scrollHeight;
  } catch (e) { $h('#msgs').innerHTML = `<p class="err">${esc(e.message)}</p>`; showWaiting(cur.id); }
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
  el.className = 'msg' + (m.kind === 'system' ? ' sys' : mine ? ' me' : ''); el.dataset.id = m.id;
  if (m.clientId) el.dataset.cid = m.clientId;
  if (m.kind === 'system') { el.textContent = m.body; return el; }
  el.innerHTML = `${mine ? '' : `<div class="who">${esc(m.user.name)}</div>`}<div class="b">${m.photo ? `<img src="${esc(m.photo.url)}" alt="Photo from ${esc(m.user.name)}" loading="lazy" data-full="${esc(m.photo.url)}">` : ''}${esc(m.body)}${m.photo ? `<div class="loc">${m.photo.lat != null ? `Located ${m.photo.source === 'exif' ? 'from photo' : 'from phone'}` : 'No location'}</div>` : ''}</div><div class="t">${time(m.createdAt)}</div>`;
  if (!mine && typeof m.id === 'number') GL.hooks.messageEl.forEach(f => f(el, m));
  return el;
}
function addMessage(m, isLive) {
  const box = $('#msgs'); if (!box) return;
  if (m.clientId) box.querySelector(`.msg.pending[data-cid="${CSS.escape(m.clientId)}"]`)?.remove();
  if (box.querySelector(`[data-id="${m.id}"]`)) return;
  $('#none')?.remove();
  const pane = $('#pane'); const atBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
  box.append(msgEl(m));
  if (isLive && (atBottom || (me && m.user.id === me.id))) pane.scrollTop = pane.scrollHeight;
}

// photo map
function renderMap() {
  const pane = $('#pane');
  pane.innerHTML = `<div id="map" role="region" aria-label="Map of project photos"></div><div class="mapnote" id="mn">Loading photos</div>`;
  if (!window.L) { $h('#mn').textContent = 'The map could not load. Check your connection.'; return; }
  if (!$('#map')) return;
  map = L.map('map').setView([39.5, -98.35], 4);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  api(`/api/jobs/${cur.id}/photos`).then(({ photos }) => {
    const placed = photos.filter(p => p.lat != null);
    placed.forEach(p => addMarker(p, p.caption, p.user_name, false));
    if (placed.length) map.fitBounds(L.latLngBounds(placed.map(p => [p.lat, p.lng])).pad(0.3), { maxZoom: 18 });
    $h('#mn').textContent = photos.length ? `${placed.length} of ${photos.length} photos have a location.` : 'No photos yet. Photos posted in the chat appear here.';
  }).catch(e => { $h('#mn').textContent = e.message; });
}
function addMarker(p, caption, who, isLive) {
  if (!map) return;
  const div = document.createElement('div'); div.className = 'pop';
  div.innerHTML = `<img src="${esc(p.url)}" alt="Photo from ${esc(who)}"><b>${esc(who)}</b>${caption ? `<div>${esc(caption)}</div>` : ''}`;
  L.circleMarker([p.lat, p.lng], { radius: 9, color: '#fff', weight: 2, fillColor: '#ff5f1f', fillOpacity: 1 }).addTo(map).bindPopup(div);
  if (isLive) map.panTo([p.lat, p.lng]);
}

// supplies: search, photo search, cart
const cartOf = id => carts[id] || (carts[id] = new Map());
function supplyCard(s, withQty) {
  const img = s.images[0] ? `<img class="thumb" src="${esc(s.images[0].url)}" alt="" loading="lazy">` : '<div class="thumb ph">No image</div>';
  const inCart = withQty && cartOf(cur.id).get(s.id);
  return `<div class="card sup" data-sid="${s.id}"><button class="link" data-open="${s.id}" style="padding:0" aria-label="Details for ${esc(s.name)}">${img}</button>
    <div><h3>${esc(s.name)}</h3><div class="ref">${esc(s.reference)}</div><div class="muted">${esc([s.category, s.unit && `per ${s.unit}`, s.price != null && money(s.price)].filter(Boolean).join(' · '))}</div></div>
    ${withQty ? `<div class="qty"><button type="button" data-dec="${s.id}" aria-label="Less">−</button><input inputmode="decimal" aria-label="Quantity of ${esc(s.name)}" data-q="${s.id}" value="${inCart ? qty(inCart.quantity) : ''}" placeholder="0"><button type="button" data-inc="${s.id}" aria-label="More">+</button></div>` : '<span class="muted">›</span>'}</div>`;
}
async function renderSuppliesTab(q = '', results = null, note = '') {
  const pane = $('#pane');
  pane.innerHTML = `<div class="pad" style="flex:1"><form class="bar" id="sq" role="search"><input class="in" id="sqi" type="search" placeholder="Search by name or reference" aria-label="Search supplies" value="${esc(q)}"><button class="btn sm" type="submit">Search</button></form>
    <label class="btn alt" style="margin:0 0 12px;cursor:pointer"><input type="file" id="sph" accept="image/jpeg,image/png,image/webp" capture="environment" hidden>Search by photo</label>
    <p class="muted" id="snote">${esc(note)}</p><div id="slist"><p class="empty">Loading supplies</p></div><div id="cartbar"></div></div>`;
  $('#sq').onsubmit = e => { e.preventDefault(); renderSuppliesTab($('#sqi').value.trim()); };
  $('#sph').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    $h('#snote').textContent = 'Looking at your photo'; $h('#slist').innerHTML = '';
    const fd = new FormData(); fd.append('photo', f);
    try { const r = await api(`/api/jobs/${cur.id}/supplies/photo-search`, { method: 'POST', body: fd });
      renderSuppliesTab('', r.supplies, r.supplies.length ? `Matches for a photo of: ${r.description}` : `No supply matched a photo of: ${r.description || 'something we couldn’t name'}. Try searching by name.`); }
    catch (er) { $h('#snote').textContent = er.message; renderSupplyList([]); }
  };
  if (!results) { try { results = (await api(`/api/jobs/${cur.id}/supplies?q=${encodeURIComponent(q)}`)).supplies; } catch (e) { $h('#slist').innerHTML = `<p class="err">${esc(e.message)}</p>`; return; } }
  renderSupplyList(results, q);
}
function renderSupplyList(list, q) {
  const box = $('#slist'); if (!box) return;
  box.innerHTML = list.length ? list.map(s => supplyCard(s, true)).join('') : `<p class="empty">${q ? 'No supply matches that search.' : 'No supplies yet.'}${isAdmin() ? ' Add them under Supplies.' : ''}</p>`;
  box._list = list;
  box.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    const id = Number(b.dataset.inc || b.dataset.dec || b.dataset.open);
    const s = list.find(x => x.id === id); if (!s) return;
    if (b.dataset.open) return supplyDetail(s);
    const c = cartOf(cur.id), q0 = c.get(id)?.quantity || 0, q1 = Math.max(0, q0 + (b.dataset.inc ? 1 : -1));
    setQty(s, q1);
  };
  box.oninput = e => { const i = e.target.closest('[data-q]'); if (!i) return; const s = list.find(x => x.id === Number(i.dataset.q)); const v = parseFloat(i.value.replace(',', '.')); setQty(s, Number.isFinite(v) && v > 0 ? v : 0, true); };
  drawCart();
}
function setQty(s, n, typing) {
  const c = cartOf(cur.id);
  if (n > 0) c.set(s.id, { supply: s, quantity: n }); else c.delete(s.id);
  if (!typing) { const i = $(`[data-q="${s.id}"]`); if (i) i.value = n ? qty(n) : ''; }
  drawCart();
}
function drawCart() {
  const bar = $('#cartbar'); if (!bar) return;
  const c = cartOf(cur.id);
  bar.innerHTML = c.size ? `<div class="cart"><span><b>${c.size}</b> supply${c.size > 1 ? ' lines' : ' line'} in this order</span><button class="btn" id="rev">Review order</button></div>` : '';
  const r = $('#rev'); if (r) r.onclick = reviewOrder;
}
function supplyDetail(s) {
  sheet(`<h2>${esc(s.name)}</h2><div class="ref" style="font:600 14px ui-monospace,Menlo,monospace;color:var(--st)">${esc(s.reference)}</div>
    ${s.images.length ? `<div class="gallery">${s.images.map(i => `<img src="${esc(i.url)}" alt="${esc(s.name)}">`).join('')}</div>` : ''}
    ${s.description ? `<p style="white-space:pre-wrap">${esc(s.description)}</p>` : ''}
    <ul class="items">${[['Category', s.category], ['Unit', s.unit], ['Supplier', s.supplier], ['Price', s.price != null ? money(s.price) + ' per ' + s.unit : '']].filter(r => r[1]).map(r => `<li><span class="muted">${r[0]}</span><span>${r[0] === 'Supplier' && s.supplierId ? `<button class="link" type="button" data-supcard="${s.supplierId}" style="padding:0;min-height:0">${esc(r[1])}</button>` : esc(r[1])}</span></li>`).join('')}</ul>`);
}
function reviewOrder() {
  const c = cartOf(cur.id); const lines = [...c.values()];
  const s = sheet(`<h2>Review order</h2><p class="muted">For ${esc(cur.name)}. Your admin approves it before anything is bought.</p>
    <ul class="items">${lines.map(l => `<li><span>${esc(l.supply.name)} <span class="muted">${esc(l.supply.reference)}</span></span><span class="num">${qty(l.quantity)} ${esc(l.supply.unit)}</span></li>`).join('')}</ul>
    <form class="sf"><label class="f" for="onb">Needed by (optional)</label><input class="in" id="onb" type="date">
    <label class="f" for="ont">Note for the admin (optional)</label><textarea class="in" id="ont" maxlength="1000" placeholder="Where it's needed, delivery details"></textarea>
    <div class="err" role="alert"></div><button class="btn" type="submit">Send for approval</button></form>`,
    async () => {
      const { order } = await api(`/api/jobs/${cur.id}/orders`, { method: 'POST', body: { items: lines.map(l => ({ supplyId: l.supply.id, quantity: l.quantity })), neededBy: $('#onb').value, note: $('#ont').value } });
      c.clear(); toast(`Order ${order.id} sent for approval`); go(`#/project/${cur.id}/orders`);
    });
  const t = new Date(); t.setDate(t.getDate() + 1); $('#onb', s).min = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

// orders
function orderCard(o, { showProject } = {}) {
  const canDecide = isAdmin() && o.status === 'pending';
  const canCancel = o.status === 'pending' && me && (o.user.id === me.id || isAdmin());
  return `<div class="card" data-oid="${o.id}"><div class="row"><b>Order ${o.id}${showProject ? ` · ${esc(o.job.name)}` : ''}</b><span class="pill ${o.status}">${STATUS[o.status]}</span></div>
    <div class="muted">${esc(o.user.name)}, ${time(o.createdAt)}${o.neededBy ? ` · needed by ${day(o.neededBy)}` : ''}</div>
    <ul class="items">${o.items.map(i => `<li><span>${esc(i.name)} <span class="muted">${esc(i.reference)}${i.supplier ? ` · ${esc(i.supplier)}` : ''}</span></span><span class="num">${qty(i.quantity)} ${esc(i.unit)}</span></li>`).join('')}</ul>
    ${o.note ? `<p style="margin:6px 0">${esc(o.note)}</p>` : ''}
    ${o.decidedAt ? `<p class="muted" style="margin:6px 0">${STATUS[o.status]} by ${esc(o.decidedBy)}, ${time(o.decidedAt)}${o.decisionNote ? `: ${esc(o.decisionNote)}` : ''}</p>` : ''}
    ${canDecide || canCancel ? `<div class="row2" style="margin-top:8px">${canDecide ? `<button class="btn sm" data-approve="${o.id}">Approve</button><button class="btn sm alt" data-reject="${o.id}">Reject</button>` : ''}${canCancel && !canDecide ? `<button class="btn sm ghost" data-cancel="${o.id}">Cancel order</button>` : ''}</div>` : ''}</div>`;
}
function bindOrderActions(box, reload) {
  box.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.approve) decide(b.dataset.approve, 'approve', reload);
    if (b.dataset.reject) decide(b.dataset.reject, 'reject', reload);
    if (b.dataset.cancel) { b.disabled = true; try { await api(`/api/orders/${b.dataset.cancel}/cancel`, { method: 'POST' }); toast('Order cancelled'); reload(); } catch (er) { toast(er.message); b.disabled = false; } }
  };
}
function decide(id, decision, reload) {
  sheet(`<h2>${decision === 'approve' ? 'Approve' : 'Reject'} order ${esc(id)}</h2><form class="sf">
    <label class="f" for="dn">${decision === 'approve' ? 'Note for the crew (optional)' : 'Reason (the crew will see this)'}</label>
    <textarea class="in" id="dn" maxlength="1000" ${decision === 'reject' ? 'required' : ''} placeholder="${decision === 'approve' ? 'Delivery Tuesday morning' : 'Use the stock already on site'}"></textarea>
    <div class="err" role="alert"></div><button class="btn ${decision === 'reject' ? 'alt' : ''}" type="submit">${decision === 'approve' ? 'Approve order' : 'Reject order'}</button></form>`,
    async () => { await api(`/api/orders/${id}/decision`, { method: 'POST', body: { decision, note: $('#dn').value } }); toast(decision === 'approve' ? 'Order approved' : 'Order rejected'); reload(); });
}
async function renderOrdersTab() {
  const pane = $('#pane'); if (!pane) return;
  pane.innerHTML = `<div class="pad"><a class="btn" href="#/project/${cur.id}/supplies" style="margin:0 0 14px">New order</a><div id="olist"><p class="empty">Loading orders</p></div></div>`;
  try {
    const { orders } = await api(`/api/jobs/${cur.id}/orders`);
    const box = $('#olist'); if (!box) return;
    box.innerHTML = orders.length ? orders.map(o => orderCard(o)).join('') : '<p class="empty">No orders on this project yet. Pick supplies to start one.</p>';
    bindOrderActions(box, renderOrdersTab);
  } catch (e) { $h('#olist').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
// Orders: admins see everything and can narrow by person, project and supplier. Supplier contacts see approved orders for their supplies.
async function renderOrders(filter = isAdmin() ? 'pending' : '', f2 = {}) {
  const sup = navKind() === 'supplier';
  if (sup) filter = 'approved';
  screen('orders', isAdmin() ? 'Approvals' : sup ? 'Orders for you' : 'My orders');
  const f = ['pending', 'approved', 'rejected', ''];
  view.innerHTML = `${sup ? '' : `<div class="tabs" role="tablist">${f.map(k => `<button role="tab" aria-selected="${k === filter}" data-f="${k}">${k ? STATUS[k] : 'All'}</button>`).join('')}</div>`}
    ${isAdmin() ? '<div class="bar mapbar" id="ofil"><select class="in" id="ou" aria-label="Person"><option value="">Everyone</option></select><select class="in" id="oj" aria-label="Project"><option value="">All projects</option></select><select class="in" id="os" aria-label="Supplier"><option value="">All suppliers</option></select></div>' : ''}
    <div class="pad" id="olist"><p class="empty">Loading orders</p></div>`;
  $$('[data-f]').forEach(b => b.onclick = () => renderOrders(b.dataset.f, f2));
  if (isAdmin()) {
    Promise.all([api('/api/admin/users'), api('/api/jobs'), api('/api/suppliers?all=1')]).then(([u, j, sp]) => {
      const fill = (id, list, key) => { const el = $(id); if (!el) return; el.insertAdjacentHTML('beforeend', list.map(x => `<option value="${x.id}" ${String(f2[key] || '') === String(x.id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')); el.onchange = () => renderOrders(filter, { ...f2, [key]: el.value }); };
      fill('#ou', u.users.filter(x => !x.supplier_id), 'userId'); fill('#oj', j.jobs, 'jobId'); fill('#os', sp.suppliers, 'supplierId');
    }).catch(() => {});
  }
  const qs = new URLSearchParams(Object.entries({ status: filter, ...f2 }).filter(([, v]) => v)).toString();
  try {
    const { orders } = await api(`/api/orders${qs ? `?${qs}` : ''}`);
    const box = $('#olist'); if (!box) return;
    const narrowed = Object.values(f2).some(Boolean);
    box.innerHTML = (narrowed && orders.length ? `<p class="muted">${orders.length} order${orders.length === 1 ? '' : 's'}</p>` : '') + (orders.length ? orders.map(o => orderCard(o, { showProject: true })).join('')
      : `<p class="empty">${sup ? 'No approved orders for your supplies yet.' : filter === 'pending' && !narrowed ? 'Nothing waiting for approval.' : 'No orders here.'}</p>`);
    bindOrderActions(box, () => renderOrders(filter, f2));
    if (isAdmin() && filter === 'pending' && !narrowed) setBadge('orders', orders.length);
  } catch (e) { $h('#olist').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

// ---------- admin: everything else ----------
async function renderMore() {
  screen('more', 'More');
  const items = [['#/admin/supplies', 'Supplies and suppliers', 'Catalog, suppliers with their location and contacts'], ['#/admin/people', 'People', 'Invitations, requests to join, projects and access'],
    ['#/admin/reports', 'Reports', 'Totals, people, projects, supplies, orders and tasks'], ['#/admin/integrations', 'Exports and connections', 'Excel files, Zapier, Make, API keys']];
  view.innerHTML = `<div class="pad">${items.map(([h, t, d]) => `<a class="card morelink" href="${h}"><div><b>${t}</b>${h === '#/admin/people' ? '<span class="dot inline" id="reqdot" hidden></span>' : ''}<div class="muted">${d}</div></div><span class="muted">›</span></a>`).join('')}</div>`;
  try { const { requests } = await api('/api/admin/access-requests'); const d = $('#reqdot'); if (d && requests.length) { d.hidden = false; d.textContent = `${requests.length} waiting`; } } catch {}
}

// ---------- admin: supplies catalog ----------
async function renderCatalog(q = '', showOff = false) {
  screen('supplies', 'Supplies');
  view.innerHTML = `<div class="tabs" role="tablist"><button role="tab" aria-selected="true">Catalog</button><a role="tab" class="tablink" href="#/admin/suppliers">Suppliers</a></div><div class="pad"><div class="row2" style="margin-bottom:12px"><button class="btn sm" id="adds">Add supply</button><button class="btn sm alt" id="imp">Import a list</button></div>
    <button class="btn ghost sm" id="tpl" style="margin:0 0 12px">Download the catalog template</button>
    <form class="bar" id="cq" role="search"><input class="in" id="cqi" type="search" placeholder="Search name or reference" aria-label="Search supplies" value="${esc(q)}"><button class="btn sm" type="submit">Search</button></form>
    <label class="check" style="border:0;padding-top:0"><input type="checkbox" id="off" ${showOff ? 'checked' : ''}> Show supplies that are turned off</label>
    <div id="clist"><p class="empty">Loading</p></div></div>`;
  $('#cq').onsubmit = e => { e.preventDefault(); renderCatalog($('#cqi').value.trim(), $('#off').checked); };
  $('#off').onchange = () => renderCatalog($('#cqi').value.trim(), $('#off').checked);
  $('#adds').onclick = () => editSupply(null, () => renderCatalog(q, showOff));
  $('#imp').onclick = () => importSheet(() => renderCatalog(q, showOff));
  $('#tpl').onclick = () => catalogTemplate();
  try {
    const { supplies } = await api(`/api/admin/supplies?q=${encodeURIComponent(q)}${showOff ? '&all=1' : ''}`);
    const box = $('#clist'); if (!box) return;
    box.innerHTML = supplies.length ? `<p class="muted">${supplies.length} suppl${supplies.length === 1 ? 'y' : 'ies'}</p>` + supplies.map(s => supplyCard(s, false).replace('class="card sup"', `class="card sup" style="${s.active ? '' : 'opacity:.55'}"`)).join('')
      : `<div class="empty"><h2 style="font-size:26px;color:var(--ink)">${q ? 'No match' : 'No supplies yet'}</h2><p>${q ? 'Try another word.' : 'Add supplies one by one, or import a spreadsheet saved as CSV.'}</p></div>`;
    box.onclick = e => { const c = e.target.closest('[data-sid]'); if (!c) return; const s = supplies.find(x => x.id === Number(c.dataset.sid)); editSupply(s, () => renderCatalog(q, showOff)); };
  } catch (e) { $h('#clist').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
function editSupply(s, done) {
  const v = k => esc(s ? (s[k] ?? '') : '');
  const sh = sheet(`<h2>${s ? 'Edit supply' : 'Add supply'}</h2><form class="sf">
    <label class="f" for="sn">Name</label><input class="in" id="sn" required maxlength="160" value="${v('name')}" placeholder="Rebar #4, 20 ft">
    <label class="f" for="sr">Reference</label><input class="in" id="sr" required maxlength="80" value="${v('reference')}" placeholder="RB-04" autocapitalize="characters">
    <label class="f" for="sd">Details</label><textarea class="in" id="sd" maxlength="2000" placeholder="Grade, size, finish, anything the crew should know">${v('description')}</textarea>
    <div class="row2"><div><label class="f" for="sc">Category</label><input class="in" id="sc" maxlength="80" value="${v('category')}" placeholder="Steel"></div>
    <div><label class="f" for="su">Unit</label><input class="in" id="su" maxlength="30" value="${s ? v('unit') : 'each'}" placeholder="bag, bar, m²"></div></div>
    <div class="row2"><div><label class="f" for="ss">Supplier</label><input class="in" id="ss" maxlength="120" value="${v('supplier')}" list="ssl" autocomplete="off"><datalist id="ssl"></datalist></div>
    <div><label class="f" for="sp">Price per unit</label><input class="in" id="sp" inputmode="decimal" value="${s && s.price != null ? s.price : ''}" placeholder="12.50"></div></div>
    ${s ? `<label class="check"><input type="checkbox" id="sa" ${s.active ? 'checked' : ''}> Available to order</label>
    <div class="sec">Images</div><div class="imgs" id="simgs">${s.images.map(i => `<figure><img src="${esc(i.url)}" alt=""><button type="button" data-delimg="${i.id}" aria-label="Delete image">×</button></figure>`).join('')}</div>
    <label class="btn ghost" style="cursor:pointer;margin-top:0"><input type="file" id="simg" accept="image/jpeg,image/png,image/webp" multiple hidden>Add images</label>` : '<p class="muted">You can add images after saving.</p>'}
    <div class="err" role="alert"></div><button class="btn" type="submit">${s ? 'Save changes' : 'Save supply'}</button></form>`,
    async sh2 => {
      const body = { name: $('#sn', sh2).value, reference: $('#sr', sh2).value, description: $('#sd', sh2).value, category: $('#sc', sh2).value, unit: $('#su', sh2).value, supplier: $('#ss', sh2).value, price: $('#sp', sh2).value };
      if (s) body.active = $('#sa', sh2).checked;
      const r = s ? await api(`/api/admin/supplies/${s.id}`, { method: 'PATCH', body }) : await api('/api/admin/supplies', { method: 'POST', body });
      toast(s ? 'Saved' : 'Supply added'); done();
      if (!s) { editSupply(r.supply, done); }
    });
  api('/api/suppliers').then(({ suppliers }) => { const dl = $('#ssl', sh); if (dl) dl.innerHTML = suppliers.map(x => `<option value="${esc(x.name)}">`).join(''); }).catch(() => {});
  if (!s) return;
  $('#simg', sh).onchange = async e => {
    for (const f of e.target.files) {
      const fd = new FormData(); fd.append('image', f);
      try { const { image } = await api(`/api/admin/supplies/${s.id}/images`, { method: 'POST', body: fd }); s.images.push(image);
        $('#simgs', sh).insertAdjacentHTML('beforeend', `<figure><img src="${esc(image.url)}" alt=""><button type="button" data-delimg="${image.id}" aria-label="Delete image">×</button></figure>`); }
      catch (er) { toast(er.message); break; }
    }
    e.target.value = ''; done();
  };
  $('#simgs', sh).onclick = async e => {
    const b = e.target.closest('[data-delimg]'); if (!b) return;
    try { await api(`/api/admin/supply-images/${b.dataset.delimg}`, { method: 'DELETE' }); b.closest('figure').remove(); s.images = s.images.filter(i => i.id !== Number(b.dataset.delimg)); done(); } catch (er) { toast(er.message); }
  };
}
function catalogTemplate() {
  downloadCsv('groundline-supplies-template.csv', [['name', 'reference', 'description', 'category', 'unit', 'supplier', 'price'], ['Rebar #4, 20 ft', 'RB-04', 'Grade 60 deformed bar', 'Steel', 'bar', 'Acme Steel', '12.50'], ['Portland cement, 94 lb', 'CEM-94', 'Type I/II', 'Concrete', 'bag', 'Valley Supply', '14.20']]);
}
function importSheet(done) {
  const sh = sheet(`<h2>Import a list of supplies</h2>
    <p>Save your spreadsheet as CSV. It needs a header row with at least <b>name</b> and <b>reference</b>. It can also have <b>description</b>, <b>category</b>, <b>unit</b>, <b>supplier</b> and <b>price</b>.</p>
    <p class="muted">A row whose reference already exists updates that supply. Add images to each supply afterwards.</p>
    <button class="btn ghost" type="button" id="tpl">Download a template</button>
    <form class="sf"><label class="f" for="csvf">CSV file</label><input class="in" id="csvf" type="file" accept=".csv,text/csv" required>
    <div class="err" role="alert"></div><div id="impres"></div><button class="btn" type="submit">Import</button></form>`,
    async sh2 => {
      const f = $('#csvf', sh2).files[0]; if (!f) throw new Error('Choose a CSV file.');
      if (f.size > 1900000) throw new Error('The file is too big. Split it into parts of 2,000 rows or fewer.');
      const r = await api('/api/admin/supplies/import', { method: 'POST', body: { csv: await f.text() } });
      $('#impres', sh2).innerHTML = `<div class="card"><b>${r.created} added, ${r.updated} updated</b>${r.errors.length ? `<p class="err" style="margin:6px 0 0">${r.errors.length} row${r.errors.length > 1 ? 's' : ''} skipped:</p><ul class="items">${r.errors.slice(0, 30).map(e => `<li><span>Row ${e.row}</span><span>${esc(e.error)}</span></li>`).join('')}</ul>` : ''}</div>`;
      done(); return false;
    });
  $('#tpl', sh).onclick = () => catalogTemplate();
}

// ---------- admin: people and invitations ----------
async function renderPeople() {
  screen('people', 'People');
  view.innerHTML = `<div class="pad"><button class="btn" id="inv" style="margin:0 0 6px">Invite someone</button><div id="plist"><p class="empty">Loading</p></div></div>`;
  $('#inv').onclick = () => inviteSheet([]);
  try {
    const [{ users }, { invites }, j, { requests }] = await Promise.all([api('/api/admin/users'), api('/api/admin/invites'), api('/api/jobs'), api('/api/admin/access-requests')]);
    jobs = j.jobs; const jname = id => jobs.find(x => x.id === id)?.name || '';
    const pend = invites.filter(i => i.status === 'pending');
    $h('#plist').innerHTML = `${requests.length ? `<div class="sec">Asking to join (${requests.length})</div>${requests.map(r => `<div class="card"><div class="row"><b>${esc(r.name)}</b><span class="pill pending">Request</span></div>
      <div class="muted">${esc([r.email, r.phone, r.company].filter(Boolean).join(' · '))} · ${time(r.created_at)}</div>${r.message ? `<p style="margin:6px 0">${esc(r.message)}</p>` : ''}
      <div class="row2" style="margin-top:8px"><button class="btn sm" data-reqok="${r.id}">Approve</button><button class="btn sm ghost" data-reqno="${r.id}">Decline</button></div></div>`).join('')}` : ''}${pend.length ? `<div class="sec">Invitations waiting (${pend.length})</div>${pend.map(i => `<div class="card"><div class="row"><b>${esc(i.name || i.email || 'Anyone with the link')}</b><span class="pill pending">${i.role === 'admin' ? 'Admin invite' : 'Invite'}</span></div>
      <div class="muted">${esc(i.email)}${i.email ? ' · ' : ''}expires ${day(i.expires_at)}${i.job_ids.length ? ` · ${esc(i.job_ids.map(jname).filter(Boolean).join(', '))}` : ''}</div>
      <button class="link" data-revoke="${i.id}">Cancel invitation</button></div>`).join('')}` : ''}
      <div class="sec">Everyone (${users.length})</div>
      ${users.map(u => `<div class="card" style="${u.disabled ? 'opacity:.6' : ''}"><div class="row"><b>${esc(u.name)}</b><span>${u.role === 'admin' ? '<span class="pill admin">Admin</span>' : ''}${u.disabled ? ' <span class="pill">Turned off</span>' : ''}</span></div>
        <div class="muted">${esc(u.email)} · last seen ${u.last_seen_at ? time(u.last_seen_at) : 'never'}</div>
        <div class="muted">${u.supplier_name ? `Works for supplier ${esc(u.supplier_name)}` : u.job_ids.length ? esc(u.job_ids.map(jname).filter(Boolean).join(', ')) : 'Not on any project'}</div>
        ${u.id === me.id || u.supplier_name ? '' : `<div class="row" style="margin-top:8px"><label class="f" style="margin:0" for="role-${u.id}">Role</label>
          <select class="in" id="role-${u.id}" data-role="${u.id}" ${u.disabled ? 'disabled' : ''} style="max-width:170px;min-height:42px">
            <option value="member" ${u.role === 'member' ? 'selected' : ''}>Member</option>
            <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select></div>`}
        <button class="link" data-edit="${u.id}">Projects and access</button></div>`).join('')}`;
    $h('#plist').onclick = async e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.revoke) { try { await api(`/api/admin/invites/${b.dataset.revoke}`, { method: 'DELETE' }); toast('Invitation cancelled'); renderPeople(); } catch (er) { toast(er.message); } }
      if (b.dataset.edit) editPerson(users.find(u => u.id === Number(b.dataset.edit)));
      if (b.dataset.reqno) { try { await api(`/api/admin/access-requests/${b.dataset.reqno}/decline`, { method: 'POST' }); toast('Request declined'); renderPeople(); } catch (er) { toast(er.message); } }
      if (b.dataset.reqok) approveRequest(requests.find(r => r.id === Number(b.dataset.reqok)));
    };
    $h('#plist').onchange = async e => {
      const s = e.target.closest('[data-role]'); if (!s) return;
      try { await api(`/api/admin/users/${s.dataset.role}`, { method: 'PATCH', body: { role: s.value } });
        toast(s.value === 'admin' ? 'This person is now an admin' : 'This person is now a member'); renderPeople(); }
      catch (er) { toast(er.message); renderPeople(); }
    };
  } catch (e) { $h('#plist').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
function approveRequest(r) {
  sheet(`<h2>Approve ${esc(r.name)}</h2><p class="muted">Groundline makes an invitation link for ${esc(r.email)}. Send it to them on the next screen.</p><form class="sf">
    <div class="sec">Add them to these projects</div><div id="rj">${projectChecks([])}</div>
    <label class="check"><input type="checkbox" id="radm"> Make them an admin</label>
    <div class="err" role="alert"></div><button class="btn" type="submit">Approve and make the link</button></form>`,
    async s => {
      const out = await api(`/api/admin/access-requests/${r.id}/approve`, { method: 'POST', body: { jobIds: $$('#rj input:checked', s).map(i => Number(i.value)), role: $('#radm', s).checked ? 'admin' : 'member' } });
      s.close(); shareInvite(out.link, r.name, r.email, r.phone); renderPeople(); return false;
    });
}
function projectChecks(selected) {
  return jobs.length ? jobs.map(j => `<label class="check"><input type="checkbox" value="${j.id}" ${selected.includes(j.id) ? 'checked' : ''}> ${esc(j.name)}</label>`).join('') : '<p class="muted">No projects yet.</p>';
}
function editPerson(u) {
  const self = u.id === me.id;
  sheet(`<h2>${esc(u.name)}</h2><p class="muted">${esc(u.email)}</p><form class="sf">
    <div class="sec">Projects</div><div id="pj">${projectChecks(u.job_ids)}</div>
    <div class="sec">Access</div>
    <label class="f" for="prole">Role</label>
    <select class="in" id="prole" ${self || u.supplier_name ? 'disabled' : ''}>
      <option value="member" ${u.role !== 'admin' ? 'selected' : ''}>Member — sees their projects, orders and messages</option>
      <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin — manages people, supplies, orders and reports</option>
    </select>
    ${self ? '<p class="muted" style="margin:6px 0 0">You can\u2019t change your own role.</p>' : ''}
    <label class="check"><input type="checkbox" id="poff" ${u.disabled ? 'checked' : ''} ${self ? 'disabled' : ''}> Turn this account off</label>
    <div class="err" role="alert"></div><button class="btn" type="submit">Save</button></form>`,
    async s => {
      const want = $$('#pj input:checked', s).map(i => Number(i.value));
      for (const id of want.filter(id => !u.job_ids.includes(id))) await api(`/api/jobs/${id}/members`, { method: 'POST', body: { userId: u.id } });
      for (const id of u.job_ids.filter(id => !want.includes(id))) await api(`/api/jobs/${id}/members/${u.id}`, { method: 'DELETE' });
      if (!self && !u.supplier_name) await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { role: $('#prole', s).value, disabled: $('#poff', s).checked } });
      else if (!self && $('#poff', s).checked !== !!u.disabled) await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { disabled: $('#poff', s).checked } });
      toast('Saved'); renderPeople();
    });
}
async function inviteSheet(preselect) {
  if (!jobs.length) { try { jobs = (await api('/api/jobs')).jobs; } catch {} }
  sheet(`<h2>Invite someone</h2><p class="muted">You'll get a sign-up link to send by chat or email. It works once and expires in 14 days.</p><form class="sf">
    <label class="f" for="iname">Their name (optional)</label><input class="in" id="iname" maxlength="80">
    <label class="f" for="iemail">Their email (optional)</label><input class="in" id="iemail" type="email" inputmode="email" maxlength="200" placeholder="Leave empty to let them use any email">
    <div class="sec">Add them to these projects</div><div id="ij">${projectChecks(preselect)}</div>
    <label class="check"><input type="checkbox" id="iadm"> Make them an admin</label>
    <div class="err" role="alert"></div><button class="btn" type="submit">Create invitation link</button></form>`,
    async s => {
      const name = $('#iname', s).value.trim(), email = $('#iemail', s).value.trim();
      const r = await api('/api/admin/invites', { method: 'POST', body: { name, email, role: $('#iadm', s).checked ? 'admin' : 'member', jobIds: $$('#ij input:checked', s).map(i => Number(i.value)) } });
      s.close(); shareInvite(r.link, name, email);
      if (location.hash === '#/admin/people') renderPeople();
      return false;
    });
}
function shareInvite(link, name, email, phone) {
  const text = `Hi${name ? ' ' + name : ''}, you're invited to join our projects on Groundline. Create your account here: ${link}`;
  const wa = String(phone || '').replace(/[^0-9]/g, '');
  const s = sheet(`<h2>Invitation ready</h2><p>Send this link${name ? ` to ${esc(name)}` : ''}. Anyone who opens it can create one account.</p>
    <div class="linkbox">${esc(link)}</div>
    <div class="acts"><button class="btn" type="button" id="cpl">Copy link</button>
    <a class="btn alt" href="https://wa.me/${wa.length >= 8 ? wa : ''}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Send on WhatsApp</a>
    <a class="btn ghost" href="mailto:${encodeURIComponent(email || '')}?subject=${encodeURIComponent('Your Groundline invitation')}&body=${encodeURIComponent(text)}">Send by email</a></div>`);
  $('#cpl', s).onclick = () => copy(link);
}

// ---------- admin: reports ----------
async function renderReports() {
  screen('reports', 'Reports');
  view.innerHTML = '<div class="pad"><p class="empty">Loading reports</p></div>';
  let r; try { r = await api('/api/admin/reports'); } catch (e) { view.innerHTML = `<div class="pad err">${esc(e.message)}</div>`; return; }
  if (location.hash !== '#/admin/reports') return;
  const t = r.totals;
  const tiles = [['People', t.users_active, `${t.admins} admin${t.admins === 1 ? '' : 's'}${t.users_disabled ? `, ${t.users_disabled} turned off` : ''}`], ['Invites waiting', t.invites_pending, ''], ['Projects', t.projects, ''], ['Supplies', t.supplies, 'available'],
    ['Orders', t.orders, `${t.orders_approved} approved, ${t.orders_rejected} rejected`], ['Waiting for approval', t.orders_pending, ''], ['Messages', t.messages, ''], ['Site photos', t.photos, ''],
    ['Tasks', t.tasks, `${t.tasks_done} done${t.tasks_overdue ? `, ${t.tasks_overdue} late` : ''}`]];
  const tables = {
    users: { title: 'People', cols: [['Name', 'name'], ['Email', 'email'], ['Role', 'role'], ['Status', u => u.disabled ? 'Turned off' : 'Active'], ['Projects', 'projects', 1], ['Messages', 'messages', 1], ['Photos', 'photos', 1], ['Orders', 'orders', 1], ['Joined', u => day(u.created_at)], ['Last seen', u => u.last_seen_at ? day(u.last_seen_at) : 'Never']] },
    projects: { title: 'Projects', cols: [['Project', 'name'], ['Address', 'address'], ['People', 'members', 1], ['Messages', 'messages', 1], ['Photos', 'photos', 1], ['Orders', 'orders', 1], ['Waiting', 'orders_pending', 1], ['Last activity', p => p.last_activity ? day(p.last_activity) : '']] },
    supplies: { title: 'Supplies', cols: [['Supply', 'name'], ['Reference', 'reference'], ['Category', 'category'], ['Unit', 'unit'], ['Orders', 'orders', 1], ['Qty ordered', s => qty(s.qty_ordered), 1], ['Qty approved', s => qty(s.qty_approved), 1], ['Images', 'images', 1], ['Status', s => s.active ? 'Available' : 'Turned off']] },
    months: { title: 'Orders by month', cols: [['Month', m => new Date(m.month + '-15').toLocaleDateString([], { month: 'long', year: 'numeric' })], ['Orders', 'orders', 1], ['Approved', 'approved', 1], ['Rejected', 'rejected', 1], ['Waiting', 'pending', 1]] },
    tasks_by_project: { title: 'Tasks by project', cols: [['Project', 'name'], ['Total', 'total', 1], ['To do', 'todo', 1], ['In progress', 'in_progress', 1], ['Done', 'done', 1], ['Late', p => p.overdue ? `${p.overdue} late` : '0', 1]] },
    tasks_people: { title: 'Tasks by person', cols: [['Person', 'name'], ['Assigned', 'assigned', 1], ['In progress', 'in_progress', 1], ['Done', 'done', 1], ['Late', p => p.overdue ? `${p.overdue} late` : '0', 1], ['Next due', p => p.next_due ? day(p.next_due) : '']] },
  };
  const val = (row, c) => typeof c[1] === 'function' ? c[1](row) : row[c[1]];
  view.innerHTML = `<div class="pad"><a class="btn alt" href="#/admin/integrations" style="margin:0 0 14px">Exports and connections to other apps</a><div class="tiles">${tiles.map(x => `<div class="tile"><b>${esc(x[1])}</b><span>${esc(x[0])}${x[2] ? `<br>${esc(x[2])}` : ''}</span></div>`).join('')}</div>
    ${Object.entries(tables).map(([k, tb]) => `<div class="row" style="margin:22px 0 8px"><h2 style="font-size:24px">${tb.title}</h2><button class="btn sm ghost" data-csv="${k}">Download CSV</button></div>
      ${r[k].length ? `<div class="scroll"><table><thead><tr>${tb.cols.map(c => `<th${c[2] ? ' class="n"' : ''}>${c[0]}</th>`).join('')}</tr></thead>
      <tbody>${r[k].map(row => `<tr>${tb.cols.map(c => `<td${c[2] ? ' class="n"' : ''}>${esc(val(row, c))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nothing yet.</p>'}`).join('')}</div>`;
  $$('[data-csv]').forEach(b => b.onclick = () => { const tb = tables[b.dataset.csv]; downloadCsv(`groundline-${b.dataset.csv}-${new Date().toISOString().slice(0, 10)}.csv`, [tb.cols.map(c => c[0]), ...r[b.dataset.csv].map(row => tb.cols.map(c => val(row, c)))]); });
}

// ---------- outbox: messages and photos wait here until there is signal ----------
// Everything you send is saved on the phone first, then sent. With no signal it stays queued and goes out
// automatically when the phone is back online. The server ignores repeats of the same clientId.
const outbox = (() => {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('groundline', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('outbox', { keyPath: 'cid' });
    r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); };
  }));
  const tx = async (mode, fn) => { const d = await db(); return new Promise((res, rej) => {
    const t = d.transaction('outbox', mode), req = fn(t.objectStore('outbox'));
    t.oncomplete = () => res(req.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }); };
  return {
    put: it => tx('readwrite', st => st.put(it)),
    remove: cid => tx('readwrite', st => st.delete(cid)),
    all: async () => { try { return (await tx('readonly', st => st.getAll())).filter(it => me && it.userId === me.id).sort((a, b) => a.at - b.at); } catch { return []; } },
  };
})();
const newCid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const blobUrls = new Map();
function pendingEl(it, state) {
  let url = null;
  if (it.blob) { url = blobUrls.get(it.cid); if (!url) { url = URL.createObjectURL(it.blob); blobUrls.set(it.cid, url); } }
  const el = msgEl({ id: `p-${it.cid}`, clientId: it.cid, kind: it.kind, body: it.body, createdAt: new Date(it.at).toISOString(), user: { id: me.id, name: me.name }, photo: null });
  el.classList.add('pending');
  el.querySelector('.b').insertAdjacentHTML('afterbegin', url ? `<img src="${url}" alt="Your photo">` : '');
  el.querySelector('.t').textContent = state;
  return el;
}
function markPending(cid, state) { const el = $(`.msg.pending[data-cid="${CSS.escape(cid)}"] .t`); if (el) el.textContent = state; }
function dropPending(cid) { $(`.msg.pending[data-cid="${CSS.escape(cid)}"]`)?.remove(); const u = blobUrls.get(cid); if (u) { blobUrls.delete(cid); setTimeout(() => URL.revokeObjectURL(u), 1000); } }
async function showWaiting(jobId) {
  const box = $('#msgs'); if (!box) return;
  for (const it of await outbox.all()) {
    if (it.jobId !== jobId || box.querySelector(`[data-cid="${CSS.escape(it.cid)}"]`)) continue;
    $('#none')?.remove(); box.append(pendingEl(it, navigator.onLine ? 'Sending' : 'Waiting for signal'));
  }
}
async function sendItem(it) {
  let body, headers = {};
  if (it.kind === 'photo') {
    body = new FormData(); body.append('photo', it.blob, it.fileName || 'photo.jpg'); body.append('clientId', it.cid);
    if (it.body) body.append('caption', it.body);
    if (it.lat != null) { body.append('lat', it.lat); body.append('lng', it.lng); }
  } else { body = JSON.stringify({ body: it.body, clientId: it.cid }); headers['Content-Type'] = 'application/json'; }
  const res = await fetch(`/api/jobs/${it.jobId}/${it.kind === 'photo' ? 'photos' : 'messages'}`, { method: 'POST', body, headers, credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || 'Something went wrong.'); e.status = res.status; throw e; }
  return data.message;
}
// A missing connection, a timeout, a busy server or an expired sign-in are worth retrying. Anything else is final.
const retryable = e => !e.status || e.status === 401 || e.status === 408 || e.status === 429 || e.status >= 500;
let flushing = null;
function flushOutbox() {
  if (flushing || !me) return flushing;
  flushing = (async () => {
    for (const it of await outbox.all()) {
      markPending(it.cid, 'Sending');
      try {
        const m = await sendItem(it);
        await outbox.remove(it.cid); dropPending(it.cid);
        if (cur?.id === it.jobId) addMessage(m, true);
      } catch (e) {
        if (retryable(e)) { markPending(it.cid, 'Waiting for signal'); if (e.status === 401) { me = null; localStorage.removeItem('gl-me'); go('#/signin'); } break; }
        await outbox.remove(it.cid); dropPending(it.cid);
        toast(`Not sent: ${e.message}`);
        if (cur?.id === it.jobId && it.kind === 'text' && !msgInput.value) msgInput.value = it.body;
      }
    }
    GL.hooks.outbox.forEach(f => f());
  })().finally(() => { flushing = null; });
  return flushing;
}
async function queueAndSend(it) {
  it = { cid: newCid(), userId: me.id, at: Date.now(), ...it };
  if (cur?.id === it.jobId) { const box = $('#msgs'); if (box) { $('#none')?.remove(); box.append(pendingEl(it, 'Sending')); const pane = $('#pane'); pane.scrollTop = pane.scrollHeight; } }
  try { await outbox.put(it); }
  catch { // Private browsing or storage full: send directly without the safety net.
    try { const m = await sendItem(it); dropPending(it.cid); if (cur?.id === it.jobId) addMessage(m, true); return 'sent'; }
    catch (e) { dropPending(it.cid); throw e; }
  }
  await (flushing || Promise.resolve()); await flushOutbox();
  return (await outbox.all()).some(x => x.cid === it.cid) ? 'queued' : 'sent';
}
addEventListener('online', () => flushOutbox());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flushOutbox(); });
setInterval(() => { if (navigator.onLine) flushOutbox(); }, 30000);

// ---------- chat composer ----------
compose.onsubmit = async e => {
  e.preventDefault(); const body = msgInput.value.trim(); if (!body || !cur) return;
  msgInput.value = '';
  try { await queueAndSend({ jobId: cur.id, kind: 'text', body }); }
  catch (err) { toast(err.message); if (!msgInput.value) msgInput.value = body; }
};
msgInput.addEventListener('input', () => { if (live && live.ws.readyState === 1 && Date.now() - lastTyping > 2000) { lastTyping = Date.now(); live.ws.send('{"type":"typing"}'); } });
const devicePosition = () => new Promise(res => {
  if (!navigator.geolocation) return res(null);
  navigator.geolocation.getCurrentPosition(p => res(p.coords), () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
});
photoInput.onchange = async () => {
  const f = photoInput.files[0]; photoInput.value = ''; if (!f || !cur) return;
  if (f.size > 15 * 1024 * 1024) return toast('Photos can be up to 15 MB.');
  const jobId = cur.id, caption = msgInput.value.trim();
  msgInput.value = '';
  const pos = await devicePosition();
  try {
    const r = await queueAndSend({ jobId, kind: 'photo', body: caption, blob: f, fileName: f.name, lat: pos ? pos.latitude : null, lng: pos ? pos.longitude : null });
    if (r === 'queued') toast('No signal. The photo will send when you are back online.');
  } catch (e) { toast(e.message); }
};
view.addEventListener('click', e => {
  const img = e.target.closest('img[data-full]'); if (!img) return;
  const v = document.createElement('div'); v.className = 'viewer'; v.innerHTML = `<img src="${esc(img.dataset.full)}" alt="${esc(img.alt)}">`;
  v.onclick = () => v.remove(); document.body.append(v);
});

// ---------- router ----------
async function route() {
  const h = location.hash || '#/projects';
  let m;
  if ((m = h.match(/^#\/invite\/([A-Za-z0-9_-]+)$/))) return renderAuth('invite', m[1]);
  if (h === '#/signin' || h === '#/signup') return renderAuth(h.slice(2));
  for (const r of extraRoutes) if (r.public && (m = h.match(r.re))) return r.render(...m.slice(1));
  if (!me) {
    try { me = (await api('/api/me')).user; localStorage.setItem('gl-me', JSON.stringify(me)); }
    catch (e) {
      // No signal: carry on as the person who last used this phone, with what was saved.
      if (!/No connection/.test(e.message)) return;
      try { me = JSON.parse(localStorage.getItem('gl-me')); } catch { me = null; }
      if (!me) { screen(null, 'Groundline'); view.innerHTML = '<div class="empty"><h2 style="font-size:28px;color:var(--ink)">No signal</h2><p>Groundline needs a connection the first time you sign in.</p><button class="btn" onclick="location.reload()">Try again</button></div>'; return; }
    }
    flushOutbox();
  }
  if ((m = h.match(/^#\/project\/(\d+)\/([a-z]+)$/)) && TABS.some(t => t[0] === m[2])) return renderProject(Number(m[1]), m[2]);
  if (h === '#/orders') return renderOrders();
  for (const r of extraRoutes) if (!r.public && (!r.admin || isAdmin()) && (m = h.match(r.re))) return r.render(...m.slice(1));
  if (me.supplierId && !isAdmin() && (h === '#/projects' || h === '')) return go('#/messages');
  if (isAdmin()) {
    if (h === '#/admin') return renderMore();
    if (h === '#/admin/supplies') return renderCatalog();
    if (h === '#/admin/people') return renderPeople();
    if (h === '#/admin/reports') return renderReports();
  }
  return renderProjects();
}
const extraRoutes = [];

// ---------- feature scripts ----------
// Scripts in public/js/ load after this file and plug into the app through window.GL.
window.GL = {
  $, $$, $h, esc, toast, api, go, sheet, screen, showNav, brandTop, downloadCsv, copy, time, day, qty, color, initials, devicePosition,
  me: () => me, isAdmin, navKind, cur: () => cur, jobs: async () => (jobs.length ? jobs : (jobs = (await api('/api/jobs')).jobs)),
  addRoute(re, render, opts = {}) { extraRoutes.push({ re, render, ...opts }); },
  addNav(item) { ICON[item.key] = item.icon; extraNav.push(item); },
  addTab(key, label, render, at = TABS.length) { TABS.splice(at, 0, [key, label]); extraTabs[key] = render; },
  hooks: { signout: [], outbox: [], projects: [], messageEl: [], projectTop: [], projectInfo: [], login: [] },
  setBadge, shareInvite, projectChecks: sel => projectChecks(sel), refreshProject: () => refreshProject(),
  setMe(u) { me = { ...me, ...u }; localStorage.setItem('gl-me', JSON.stringify(me)); },
  outboxCount: async () => (await outbox.all()).length,
};

// A panel left open belongs to the screen it was opened on.
addEventListener('hashchange', () => { $$('.sheet').forEach(x => x.close && x.close()); route(); });
// Start once every feature script has registered (they run before DOMContentLoaded).
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', route); else setTimeout(route);
})();
