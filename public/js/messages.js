// Direct messages: one-to-one chat with anyone on your projects, the admins, and suppliers' people.
(() => {
'use strict';
const { $, $h, esc, api, toast, sheet, screen, go, time, color, initials } = window.GL;

GL.addNav({ key: 'messages', label: 'Messages', href: '#/messages', icon: '<path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2zm2 5v2h12V9zm0 4v2h8v-2z"/>' });

// Unread count on the Messages icon.
async function refreshUnread() { if (!GL.me() || document.visibilityState !== 'visible') return; try { GL.setBadge('messages', (await api('/api/conversations/unread')).unread); } catch { /* offline */ } }
setInterval(refreshUnread, 60000);
document.addEventListener('visibilitychange', refreshUnread);
addEventListener('hashchange', () => setTimeout(refreshUnread, 300));
setTimeout(refreshUnread, 1500);

GL.messageUser = async (userId) => {
  try { const { conversation } = await api('/api/conversations', { method: 'POST', body: { userId } }); go(`#/messages/${conversation.id}`); }
  catch (e) { toast(e.message); }
};
const tag = (o) => (o.supplier ? `<span class="pill">${esc(o.supplier.name)}</span>` : o.admin ? '<span class="pill admin">Admin</span>' : '');

async function renderList() {
  const sup = GL.navKind() === 'supplier';
  screen('messages', 'Messages', `${sup ? '<button class="chip" id="dmset">Settings</button>' : ''}<button class="chip" id="newdm">New message</button>`);
  $('#newdm').onclick = pickContact;
  if (sup) $('#dmset').onclick = () => GL.settings();
  const view = $('#view');
  view.innerHTML = '<div class="pad" id="clist"><p class="empty">Loading messages</p></div>';
  try {
    const { conversations } = await api('/api/conversations');
    $h('#clist').innerHTML = conversations.length ? conversations.map((c) => `<a class="card job" href="#/messages/${c.id}" style="text-decoration:none"><div class="av" style="background:${color(c.other.id)}">${initials(c.other.name)}</div>
      <div><div class="row"><h3>${esc(c.other.name)} ${tag(c.other)}</h3>${c.unread ? `<span class="dot inline">${c.unread}</span>` : ''}</div>
      <p>${c.last ? `${c.last.mine ? 'You: ' : ''}${esc(c.last.body)}` : 'No messages yet'}</p>${c.last ? `<p>${esc(time(c.last.createdAt))}</p>` : ''}</div></a>`).join('')
      : `<div class="empty"><h2 style="font-size:28px;color:var(--ink)">No messages yet</h2><p>Message someone on your projects${GL.navKind() === 'supplier' ? '' : ', an admin, or a supplier'} directly.</p><button class="btn" id="first">New message</button></div>`;
    const f = $('#first'); if (f) f.onclick = pickContact;
  } catch (e) { $h('#clist').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

async function pickContact() {
  let list = [];
  try { list = (await api('/api/contacts')).contacts; } catch (e) { return toast(e.message); }
  const s = sheet(`<h2>New message</h2><input class="in" id="cq" type="search" placeholder="Search by name or supplier" aria-label="Search people">
    <ul class="people" id="cl"></ul>`);
  const draw = () => {
    const q = $('#cq', s).value.trim().toLowerCase();
    const hits = list.filter((c) => !q || c.name.toLowerCase().includes(q) || (c.supplier && c.supplier.name.toLowerCase().includes(q)));
    $('#cl', s).innerHTML = hits.length ? hits.map((c) => `<li><button class="link" data-u="${c.id}" style="padding:4px 0;text-align:left;color:var(--ink)">${esc(c.name)}</button>${tag(c)}</li>`).join('') : '<li class="muted">Nobody found.</li>';
  };
  $('#cq', s).oninput = draw; draw();
  $('#cl', s).onclick = (e) => { const b = e.target.closest('[data-u]'); if (b) { s.close(); GL.messageUser(Number(b.dataset.u)); } };
}

let live = null;
function closeLive() { if (live) { live.closed = true; clearInterval(live.ping); clearTimeout(live.retry); try { live.ws.close(1000); } catch { /* closed */ } live = null; } }
addEventListener('hashchange', () => { if (!/^#\/messages\/\d+$/.test(location.hash)) closeLive(); });

function bubble(m) {
  const mine = GL.me() && m.user.id === GL.me().id;
  const el = document.createElement('div');
  el.className = `msg${mine ? ' me' : ''}`; el.dataset.id = m.id;
  el.innerHTML = `<div class="b">${esc(m.body)}</div><div class="t">${esc(time(m.createdAt))}</div>`;
  return el;
}

async function renderConversation(id) {
  id = Number(id);
  let c;
  screen(null, 'Messages');
  try { c = (await api(`/api/conversations/${id}`)).conversation; } catch (e) { toast(e.message); go('#/messages'); return; }
  const o = c.other;
  $('#top').innerHTML = `<a class="ib" href="#/messages" aria-label="Back to messages" style="display:grid;place-items:center;text-decoration:none">&#8592;</a><h1>${esc(o.name)}<span class="sub">${o.supplier ? esc(o.supplier.name) : 'Direct message'}</span></h1>${o.supplier && o.supplier.phone ? `<a class="chip" href="tel:${esc(o.supplier.phone)}" style="text-decoration:none">Call</a>` : ''}`;
  const view = $('#view');
  view.innerHTML = `<div id="pane" style="flex:1;display:flex;flex-direction:column;min-height:0;overflow-y:auto"><div class="msgs" id="dms"><p class="empty">Loading</p></div></div>
    <form class="compose" id="dmf" autocomplete="off"><input id="dmi" placeholder="Message ${esc(o.name)}" aria-label="Message" maxlength="4000" enterkeyhint="send"><button class="round send" type="submit" aria-label="Send"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 20 21 12 3 4v6l12 2-12 2z"/></svg></button></form>`;
  let lastId = 0;
  const pane = $('#pane'), box = $('#dms');
  const add = (m) => {
    if (!$('#dms') || box.querySelector(`[data-id="${m.id}"]`)) return;
    box.querySelector('.empty')?.remove();
    const near = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 120;
    box.append(bubble(m)); lastId = Math.max(lastId, m.id);
    if (near || m.user.id === GL.me().id) pane.scrollTop = pane.scrollHeight;
  };
  const markRead = () => { if (lastId) api(`/api/conversations/${id}/read`, { method: 'POST', body: { lastId } }).then(refreshUnread).catch(() => {}); };
  try {
    const { messages } = await api(`/api/conversations/${id}/messages?limit=100`);
    box.innerHTML = messages.length ? '' : `<p class="empty">Say hello to ${esc(o.name)}.</p>`;
    messages.forEach(add); pane.scrollTop = pane.scrollHeight; markRead();
  } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }

  const open = (attempt = 0) => {
    closeLive();
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/conversations/${id}/live`);
    const L = live = { ws, closed: false };
    ws.onopen = () => {
      L.ping = setInterval(() => { try { ws.send('{"type":"ping"}'); } catch { /* closing */ } }, 30000);
      if (attempt) api(`/api/conversations/${id}/messages?after=${lastId}&limit=100`).then((r) => { r.messages.forEach(add); markRead(); }).catch(() => {});
    };
    ws.onmessage = (e) => { let d; try { d = JSON.parse(e.data); } catch { return; } if (d.type === 'message') { add(d.message); markRead(); } };
    ws.onclose = () => { clearInterval(L.ping); if (L.closed || live !== L) return; L.retry = setTimeout(() => { if (location.hash === `#/messages/${id}`) open(attempt + 1); }, Math.min(30000, 1000 * 2 ** attempt)); };
  };
  open();

  $('#dmf').onsubmit = async (e) => {
    e.preventDefault(); const i = $('#dmi'), body = i.value.trim(); if (!body) return;
    i.value = '';
    const clientId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try { add((await api(`/api/conversations/${id}/messages`, { method: 'POST', body: { body, clientId } })).message); }
    catch (er) { toast(er.message); if (!i.value) i.value = body; }
  };
  $('#dmi').focus();
}

GL.addRoute(/^#\/messages$/, renderList);
GL.addRoute(/^#\/messages\/(\d+)$/, renderConversation);
})();
