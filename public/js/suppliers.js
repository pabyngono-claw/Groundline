// Suppliers: admins keep each supplier's contact details and location; everyone on a project can look them up,
// call, WhatsApp, email, get directions, or message the supplier's people who have an account.
(() => {
'use strict';
const { $, $$, $h, esc, api, toast, sheet, screen } = window.GL;
const digits = (p) => String(p || '').replace(/[^0-9]/g, '');

GL.supplierCard = async (id) => {
  let s;
  try { s = (await api(`/api/suppliers/${id}`)).supplier; } catch (e) { return toast(e.message); }
  const sh = sheet(`<h2>${esc(s.name)}</h2>${s.contactName ? `<p class="muted" style="margin:0">Contact: ${esc(s.contactName)}</p>` : ''}
    ${s.address ? `<p style="margin:8px 0">${esc(s.address)}</p>` : ''}${s.notes ? `<p class="muted pre">${esc(s.notes)}</p>` : ''}
    <div class="acts" style="margin-top:10px">
      ${s.contacts.map((c) => `<button class="btn" type="button" data-dm="${c.id}">Message ${esc(c.name)} in Groundline</button>`).join('')}
      ${s.phone ? `<a class="btn alt" href="tel:${esc(s.phone)}">Call ${esc(s.phone)}</a>${digits(s.phone).length >= 8 ? `<a class="btn ghost" href="https://wa.me/${digits(s.phone)}" target="_blank" rel="noopener">WhatsApp</a>` : ''}` : ''}
      ${s.email ? `<a class="btn ghost" href="mailto:${esc(s.email)}">Email ${esc(s.email)}</a>` : ''}
      ${s.website ? `<a class="btn ghost" href="${esc(s.website)}" target="_blank" rel="noopener">Website</a>` : ''}
      ${s.lat != null ? `<a class="btn ghost" href="${GL.directions(s.lat, s.lng)}" target="_blank" rel="noopener">Directions</a>` : ''}
    </div>${GL.isAdmin() ? '<button class="btn ghost" type="button" id="sed">Edit supplier</button>' : ''}`);
  $$('[data-dm]', sh).forEach((b) => { b.onclick = () => { sh.close(); GL.messageUser(Number(b.dataset.dm)); }; });
  const e = $('#sed', sh); if (e) e.onclick = () => { sh.close(); editSupplier(s, () => {}); };
};
document.addEventListener('click', (e) => { const b = e.target.closest('[data-supcard]'); if (b) { e.preventDefault(); GL.supplierCard(Number(b.dataset.supcard)); } });

async function renderSuppliers() {
  screen('supplies', 'Supplies');
  const view = $('#view');
  view.innerHTML = `<div class="tabs" role="tablist"><a role="tab" class="tablink" href="#/admin/supplies">Catalog</a><button role="tab" aria-selected="true">Suppliers</button></div>
    <div class="pad"><div class="row2" style="margin-bottom:12px"><button class="btn sm" id="sadd">Add supplier</button><button class="btn sm alt" id="simp">Import a list</button></div>
      <button class="btn ghost sm" id="stpl" style="margin:0 0 12px">Download the suppliers template</button>
      <div id="slist"><p class="empty">Loading</p></div></div>`;
  $('#sadd').onclick = () => editSupplier(null, renderSuppliers);
  $('#simp').onclick = () => importSuppliers(renderSuppliers);
  $('#stpl').onclick = () => GL.downloadCsv('groundline-suppliers-template.csv', [['name', 'contact', 'phone', 'email', 'website', 'address', 'notes'], ['Valley Supply', 'Jane Doe', '+1 555 0100', 'sales@valley.test', 'valleysupply.test', '9 Mill Rd, Springfield', 'Delivers Tuesdays and Fridays'], ['Acme Steel', 'John Roe', '+1 555 0111', 'orders@acme.test', 'acmesteel.test', '4 Foundry Ln, Dover', 'Account 40231, 30 days']]);
  try {
    const { suppliers } = await api('/api/suppliers?all=1');
    $h('#slist').innerHTML = suppliers.length ? suppliers.map((s) => `<button class="card rep" data-s="${s.id}" style="${s.active ? '' : 'opacity:.55'}"><div class="row"><b>${esc(s.name)}</b>${s.lat != null ? '<span class="pill approved">On the map</span>' : '<span class="pill pending">No location</span>'}</div>
      <div class="muted">${esc([s.contactName, s.phone, s.email].filter(Boolean).join(' · ') || 'No contact details yet')}</div>
      <div class="muted">${s.supplies} suppl${s.supplies === 1 ? 'y' : 'ies'}${s.contacts.length ? ` · ${s.contacts.length} on Groundline` : ''}</div></button>`).join('')
      : '<div class="empty"><p>No suppliers yet. Add one, import a list, or type a supplier name on a supply.</p></div>';
    $h('#slist').onclick = (e) => { const c = e.target.closest('[data-s]'); if (c) editSupplier(suppliers.find((x) => x.id === Number(c.dataset.s)), renderSuppliers); };
  } catch (e) { $h('#slist').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
GL.addRoute(/^#\/admin\/suppliers$/, renderSuppliers, { admin: true });

// Import suppliers from a spreadsheet saved as CSV. Rows are matched on name: existing ones are updated.
function importSuppliers(done) {
  const sh = sheet(`<h2>Import suppliers</h2>
    <p>Save your spreadsheet as CSV. The header row needs at least a <b>name</b> column. It can also have <b>contact</b>, <b>phone</b>, <b>email</b>, <b>website</b>, <b>address</b> and <b>notes</b>.</p>
    <p class="muted">A row whose name already exists updates that supplier. Set each supplier's map location afterwards.</p>
    <button class="btn ghost" type="button" id="stpl2">Download a template</button>
    <form class="sf"><label class="f" for="scsv">CSV file</label><input class="in" id="scsv" type="file" accept=".csv,text/csv" required>
    <div class="err" role="alert"></div><div id="sres"></div><button class="btn" type="submit">Import</button></form>`,
    async (x) => {
      const f = $('#scsv', x).files[0]; if (!f) throw new Error('Choose a CSV file.');
      if (f.size > 1900000) throw new Error('The file is too big. Split it into parts of 2,000 rows or fewer.');
      const r = await api('/api/admin/suppliers/import', { method: 'POST', body: { csv: await f.text() } });
      $('#sres', x).innerHTML = `<div class="card"><b>${r.created} added, ${r.updated} updated</b>${r.errors.length ? `<p class="err" style="margin:6px 0 0">${r.errors.length} row${r.errors.length > 1 ? 's' : ''} skipped:</p><ul class="items">${r.errors.slice(0, 30).map((e) => `<li><span>Row ${e.row}</span><span>${esc(e.error)}</span></li>`).join('')}</ul>` : ''}</div>`;
      done(); return false;
    });
  $('#stpl2', sh).onclick = () => GL.downloadCsv('groundline-suppliers-template.csv', [['name', 'contact', 'phone', 'email', 'website', 'address', 'notes'], ['Valley Supply', 'Jane Doe', '+1 555 0100', 'sales@valley.test', 'valleysupply.test', '9 Mill Rd, Springfield', 'Delivers Tuesdays and Fridays'], ['Acme Steel', 'John Roe', '+1 555 0111', 'orders@acme.test', 'acmesteel.test', '4 Foundry Ln, Dover', 'Account 40231, 30 days']]);
}

function editSupplier(s, done) {
  const v = (k) => esc(s ? s[k] ?? '' : '');
  const loc = { lat: s ? s.lat : null, lng: s ? s.lng : null };
  const sh = sheet(`<h2>${s ? 'Edit supplier' : 'Add supplier'}</h2><form class="sf">
    <label class="f" for="un">Name</label><input class="in" id="un" required maxlength="120" value="${v('name')}" placeholder="Valley Supply">
    <div class="row2"><div><label class="f" for="uc">Contact person</label><input class="in" id="uc" maxlength="120" value="${v('contactName')}"></div>
    <div><label class="f" for="up">Phone</label><input class="in" id="up" type="tel" maxlength="40" value="${v('phone')}" placeholder="+1 555 0100"></div></div>
    <label class="f" for="ue">Email</label><input class="in" id="ue" type="email" maxlength="200" value="${v('email')}">
    <label class="f" for="uw">Website</label><input class="in" id="uw" maxlength="300" value="${v('website')}">
    <label class="f" for="ua">Address</label><input class="in" id="ua" maxlength="300" value="${v('address')}">
    <label class="f">Location on the map</label><div class="row" style="justify-content:flex-start;gap:8px"><span id="ul">${loc.lat != null ? '<span class="pill approved">Location set</span>' : '<span class="pill pending">Not set</span>'}</span><button class="btn sm ghost" type="button" id="upick">${loc.lat != null ? 'Move the pin' : 'Set on the map'}</button></div>
    <label class="f" for="uno">Notes</label><textarea class="in" id="uno" maxlength="2000" placeholder="Opening hours, account number, delivery days">${v('notes')}</textarea>
    ${s ? `<label class="check"><input type="checkbox" id="uact" ${s.active ? 'checked' : ''}> Show to the crews</label>` : ''}
    <div class="err" role="alert"></div><button class="btn" type="submit">Save</button></form>
    ${s ? `<div class="sec">People from ${esc(s.name)} on Groundline</div>${s.contacts.length ? `<ul class="people">${s.contacts.map((c) => `<li><span>${esc(c.name)}</span><button class="link" data-dm="${c.id}" style="padding:0;min-height:0">Message</button></li>`).join('')}</ul>` : '<p class="muted">Nobody yet. Invite their salesperson so your crews can chat with them and they can see approved orders for their supplies.</p>'}
      <button class="btn alt" type="button" id="uinv">Invite someone from ${esc(s.name)}</button>` : ''}`,
    async (x) => {
      const body = { name: $('#un', x).value, contactName: $('#uc', x).value, phone: $('#up', x).value, email: $('#ue', x).value, website: $('#uw', x).value, address: $('#ua', x).value, notes: $('#uno', x).value, lat: loc.lat, lng: loc.lng };
      if (s) body.active = $('#uact', x).checked;
      if (s) await api(`/api/admin/suppliers/${s.id}`, { method: 'PATCH', body }); else await api('/api/admin/suppliers', { method: 'POST', body });
      toast('Supplier saved'); done();
    });
  $('#upick', sh).onclick = async () => {
    const p = await GL.pickLocation({ ...loc, address: $('#ua', sh).value }); if (!p) return;
    loc.lat = p.lat; loc.lng = p.lng; if (p.address && !$('#ua', sh).value.trim()) $('#ua', sh).value = p.address.slice(0, 300);
    $('#ul', sh).innerHTML = '<span class="pill approved">Location set</span>'; $('#upick', sh).textContent = 'Move the pin';
  };
  $$('[data-dm]', sh).forEach((b) => { b.onclick = () => { sh.close(); GL.messageUser(Number(b.dataset.dm)); }; });
  const inv = $('#uinv', sh);
  if (inv) inv.onclick = () => {
    sh.close();
    sheet(`<h2>Invite someone from ${esc(s.name)}</h2><p class="muted">They'll get an account linked to ${esc(s.name)}: they can chat with your team and see approved orders for their supplies, nothing else.</p><form class="sf">
      <label class="f" for="in2">Their name</label><input class="in" id="in2" maxlength="80" value="${esc(s.contactName)}">
      <label class="f" for="ie2">Their email (optional)</label><input class="in" id="ie2" type="email" maxlength="200" value="${esc(s.email)}">
      <div class="err" role="alert"></div><button class="btn" type="submit">Create invitation link</button></form>`,
      async (x) => {
        const name = $('#in2', x).value.trim(), email = $('#ie2', x).value.trim();
        const r = await api('/api/admin/invites', { method: 'POST', body: { name, email, supplierId: s.id } });
        x.close(); GL.shareInvite(r.link, name, email, s.phone); return false;
      });
  };
}
})();
