// Admin: exports (CSV for Excel, Google Sheets, payroll, accounting) and connections to other apps (webhooks, API keys).
(() => {
'use strict';
const { $, $$, $h, esc, api, toast, sheet, screen, time, copy } = window.GL;
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const EVENT_LABELS = { 'message.created': 'New chat message', 'photo.created': 'New site photo', 'report.submitted': 'Daily report submitted', 'order.created': 'New supply order', 'order.decided': 'Order approved or rejected', 'task.created': 'New task created', 'task.updated': 'Task updated or completed', 'shift.created': 'Crew planned on the schedule', 'checkin.created': 'Someone checked in or out' };

async function render() {
  screen('reports', 'Exports and connections', '<a class="chip" href="#/admin/reports" style="text-decoration:none">Reports</a>');
  const view = $('#view');
  const to = iso(new Date()), from = iso(new Date(Date.now() - 30 * 864e5));
  view.innerHTML = `<div class="pad">
    <h2 class="h2">Download for Excel or Google Sheets</h2>
    <div class="row2"><div><label class="f" for="xf">From</label><input class="in" type="date" id="xf" value="${from}"></div><div><label class="f" for="xt">To</label><input class="in" type="date" id="xt" value="${to}"></div></div>
    <div class="acts" style="margin-top:12px">${[['reports', 'Daily reports'], ['timesheet', 'Timesheet from the schedule (for payroll)'], ['photos', 'Site photos with locations'], ['orders', 'Supply orders with prices (for accounting)'], ['tasks', 'Tasks with status and delay']]
      .map(([k, l]) => `<a class="btn ghost" data-x="${k}" href="#">${l}</a>`).join('')}</div>

    <h2 class="h2" style="margin-top:28px">Send updates to other apps</h2>
    <p class="muted">Groundline can tell another app the moment something happens, so nobody types it in twice. In <b>Zapier</b>, start a Zap with <b>Webhooks by Zapier &gt; Catch Hook</b>; in <b>Make</b>, use <b>Webhooks &gt; Custom webhook</b>. Copy the address they give you and add it here.</p>
    <button class="btn" id="hadd" style="margin:4px 0 10px">Add a webhook</button><div id="hooks"><p class="muted">Loading</p></div>

    <h2 class="h2" style="margin-top:28px">Let other apps read Groundline</h2>
    <p class="muted">An API key lets another app (or a developer) read projects, chats, photos, daily reports, the schedule and orders, and download the files above. Keys can only read, never change anything.</p>
    <button class="btn" id="kadd" style="margin:4px 0 10px">Create an API key</button><div id="keys"><p class="muted">Loading</p></div>
    <details class="said"><summary>Instructions for a developer</summary><div class="pre muted" style="font-size:13px">${esc(apiDocs())}</div></details>
  </div>`;
  $$('[data-x]').forEach((a) => a.onclick = (e) => {
    e.preventDefault();
    const f = $('#xf').value, t = $('#xt').value;
    if (f && t && t < f) return toast('The start date must be before the end date.');
    location.href = `/api/export/${a.dataset.x}.csv?from=${f}&to=${t}`;
  });
  $('#hadd').onclick = () => hookSheet(null, loadHooks);
  $('#kadd').onclick = () => sheet(`<h2>Create an API key</h2><form class="sf"><label class="f" for="kn">Which app is it for?</label><input class="in" id="kn" maxlength="80" required placeholder="QuickBooks"><div class="err" role="alert"></div><button class="btn" type="submit">Create key</button></form>`,
    async (s) => { const { key } = await api('/api/admin/api-keys', { method: 'POST', body: { name: $('#kn', s).value } }); s.close(); showKey(key); loadKeys(); return false; });
  loadHooks(); loadKeys();
}
function apiDocs() {
  const o = location.origin;
  return `Send the key in a header:  Authorization: Bearer gl_...
All answers are JSON. Keys can only make GET requests.

${o}/api/jobs                                  projects
${o}/api/jobs/{id}                             one project and its people
${o}/api/jobs/{id}/messages?after={messageId}   chat, oldest first after an id
${o}/api/jobs/{id}/photos                      photos with locations
${o}/api/photos/{photoId}                      the photo file
${o}/api/photos/map?days=30                    located photos of every project
${o}/api/jobs/{id}/reports?date=YYYY-MM-DD     daily reports
${o}/api/schedule?from=YYYY-MM-DD&to=YYYY-MM-DD  crew schedule (up to 2 months)
${o}/api/orders?status=approved                supply orders
${o}/api/jobs/{id}/tasks                       the project's tasks
${o}/api/export/{reports|timesheet|photos|orders|tasks}.csv?from=YYYY-MM-DD&to=YYYY-MM-DD

Webhooks POST JSON { event, sentAt, data } with the header
X-Groundline-Signature: sha256=<HMAC-SHA256 of the raw body, keyed with the webhook's signing secret>.
Events: ${Object.keys(EVENT_LABELS).join(', ')}, and ping for tests.`;
}
function showKey(key) {
  const s = sheet(`<h2>Your new API key</h2><p><b>Copy it now.</b> For safety, Groundline won't show it again. Paste it into the other app where it asks for an API key or token.</p>
    <div class="linkbox">${esc(key.secret)}</div><button class="btn" type="button" id="kc">Copy key</button>`);
  $('#kc', s).onclick = () => copy(key.secret);
}
async function loadKeys() {
  try {
    const { keys } = await api('/api/admin/api-keys');
    $h('#keys').innerHTML = keys.length ? keys.map((k) => `<div class="card"><div class="row"><b>${esc(k.name)}</b><button class="link" data-krm="${k.id}" style="padding:0">Delete</button></div>
      <div class="muted">${esc(k.prefix)}… · made by ${esc(k.created_by)} ${esc(time(k.created_at))} · ${k.last_used_at ? `last used ${esc(time(k.last_used_at))}` : 'never used'}</div></div>`).join('') : '<p class="muted">No API keys yet.</p>';
    $$('[data-krm]').forEach((b) => b.onclick = async () => { try { await api(`/api/admin/api-keys/${b.dataset.krm}`, { method: 'DELETE' }); toast('Key deleted. Apps using it stop working.'); loadKeys(); } catch (e) { toast(e.message); } });
  } catch (e) { $h('#keys').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
let hooks = [];
async function loadHooks() {
  try {
    hooks = (await api('/api/admin/webhooks')).webhooks;
    $h('#hooks').innerHTML = hooks.length ? hooks.map((h) => `<div class="card" style="${h.active ? '' : 'opacity:.6'}"><div style="overflow-wrap:anywhere;font-weight:600">${esc(h.url)}</div>
      <div class="muted">${h.events.includes('*') ? 'Everything' : esc(h.events.map((e) => EVENT_LABELS[e] || e).join(', '))}${h.active ? '' : ' · turned off'}</div>
      <div class="muted">${h.lastAt ? `Last sent ${esc(time(h.lastAt))}: ${h.lastError ? `<span class="err">${esc(h.lastError)}</span>` : 'delivered'}` : 'Nothing sent yet'}</div>
      <div class="row2" style="margin-top:8px"><button class="btn sm alt" data-htest="${h.id}">Send a test</button><button class="btn sm ghost" data-hedit="${h.id}">Change</button></div></div>`).join('') : '<p class="muted">No webhooks yet.</p>';
    $$('[data-htest]').forEach((b) => b.onclick = async () => { b.disabled = true; try { const r = await api(`/api/admin/webhooks/${b.dataset.htest}/test`, { method: 'POST' }); toast(r.error || 'Test delivered'); loadHooks(); } catch (e) { toast(e.message); b.disabled = false; } });
    $$('[data-hedit]').forEach((b) => b.onclick = () => hookSheet(hooks.find((h) => h.id === Number(b.dataset.hedit)), loadHooks));
  } catch (e) { $h('#hooks').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
function hookSheet(h, done) {
  const all = !h || h.events.includes('*');
  const s = sheet(`<h2>${h ? 'Change webhook' : 'Add a webhook'}</h2><form class="sf">
    <label class="f" for="hu">Webhook address from the other app</label><input class="in" id="hu" type="url" required placeholder="https://hooks.zapier.com/hooks/catch/..." value="${esc(h?.url || '')}">
    <div class="sec">Send when</div><label class="check"><input type="checkbox" id="hall" ${all ? 'checked' : ''}> Anything happens</label>
    <div id="hev">${Object.entries(EVENT_LABELS).map(([k, l]) => `<label class="check"><input type="checkbox" value="${k}" ${all || h.events.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
    ${h ? `<label class="check"><input type="checkbox" id="hon" ${h.active ? 'checked' : ''}> Turned on</label>
    <details class="said"><summary>Signing secret (for developers)</summary><div class="linkbox">${esc(h.secret)}</div></details>` : ''}
    <div class="err" role="alert"></div><button class="btn" type="submit">Save</button></form>${h ? '<button class="btn ghost" type="button" id="hrm">Delete this webhook</button>' : ''}`,
    async (x) => {
      const events = $('#hall', x).checked ? ['*'] : $$('#hev input:checked', x).map((i) => i.value);
      const body = { url: $('#hu', x).value, events };
      if (h) { body.active = $('#hon', x).checked; await api(`/api/admin/webhooks/${h.id}`, { method: 'PATCH', body }); }
      else await api('/api/admin/webhooks', { method: 'POST', body });
      toast('Saved'); done();
    });
  $('#hall', s).onchange = (e) => { $$('#hev input', s).forEach((i) => { i.checked = e.target.checked; }); };
  $('#hev', s).onchange = () => { $('#hall', s).checked = $$('#hev input', s).every((i) => i.checked); };
  const rm = $('#hrm', s); if (rm) rm.onclick = async () => { try { await api(`/api/admin/webhooks/${h.id}`, { method: 'DELETE' }); s.close(); toast('Webhook deleted'); done(); } catch (e) { toast(e.message); } };
}
GL.addRoute(/^#\/admin\/integrations$/, render, { admin: true });
})();
