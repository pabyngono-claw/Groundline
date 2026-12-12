// Exact locations: a map picker (search an address, use the phone's location, or tap the map), project details
// with directions, and Check in / Check out on a project.
(() => {
'use strict';
const { $, esc, api, toast, sheet, go, hooks } = window.GL;
const TILES = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const directions = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
GL.directions = directions;

// Opens a sheet with a map. Resolves { lat, lng, address } or null when closed without choosing.
GL.pickLocation = (start = {}) => new Promise((resolve) => {
  let done = false, pin = null, found = start.address || '';
  const s = sheet(`<h2>Exact location</h2><p class="muted">Search for the address, use where you are now, or tap the map. Drag the pin to adjust.</p>
    <form class="bar" id="lq" role="search"><input class="in" id="lqi" type="search" placeholder="Street, city" value="${esc(start.address || '')}" aria-label="Search for an address"><button class="btn sm" type="submit">Find</button></form>
    <div id="lres"></div><button class="btn ghost" type="button" id="lme" style="margin:0 0 10px">Use where I am now</button>
    <div id="lmap" style="height:300px;border-radius:12px"></div><p class="muted" id="lnote" style="margin:8px 0 0"></p>
    <button class="btn" type="button" id="lok" disabled>Use this location</button>`);
  const close = s.close; s.close = () => { close(); if (!done) resolve(null); };
  if (!window.L) { $('#lnote', s).textContent = 'The map could not load. Check your connection.'; return; }
  const map = L.map($('#lmap', s)).setView(start.lat != null ? [start.lat, start.lng] : [39.5, -98.35], start.lat != null ? 17 : 4);
  L.tileLayer(TILES, { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  setTimeout(() => map.invalidateSize(), 50);
  const place = (lat, lng, zoom) => {
    if (!pin) { pin = L.marker([lat, lng], { draggable: true }).addTo(map); pin.on('dragend', () => note()); } else pin.setLatLng([lat, lng]);
    if (zoom) map.setView([lat, lng], zoom); note();
  };
  const note = () => { const p = pin.getLatLng(); $('#lnote', s).textContent = `Pin at ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`; $('#lok', s).disabled = false; };
  if (start.lat != null) place(start.lat, start.lng);
  map.on('click', (e) => place(e.latlng.lat, e.latlng.lng));
  $('#lme', s).onclick = async () => { const p = await GL.devicePosition(); if (p) place(p.latitude, p.longitude, 18); else toast('Turn on location for Groundline in your phone settings.'); };
  $('#lq', s).onsubmit = async (e) => {
    e.preventDefault(); const q = $('#lqi', s).value.trim(); if (!q) return;
    $('#lres', s).innerHTML = '<p class="muted">Searching</p>';
    try {
      // OpenStreetMap's free address search. One search per tap, as its usage policy asks.
      const r = await (await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': navigator.language || 'en' } })).json();
      $('#lres', s).innerHTML = r.length ? `<ul class="items">${r.map((x, i) => `<li><button class="link" type="button" data-i="${i}" style="text-align:left;padding:4px 0">${esc(x.display_name)}</button></li>`).join('')}</ul>` : '<p class="muted">No match. Try a simpler address, or tap the map.</p>';
      $('#lres', s).onclick = (ev) => { const b = ev.target.closest('[data-i]'); if (!b) return; const x = r[Number(b.dataset.i)]; found = x.display_name; place(Number(x.lat), Number(x.lon), 18); $('#lres', s).innerHTML = ''; };
    } catch { $('#lres', s).innerHTML = '<p class="muted">Address search is not available right now. Tap the map instead.</p>'; }
  };
  $('#lok', s).onclick = () => { const p = pin.getLatLng(); done = true; close(); resolve({ lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)), address: found }); };
});

const locLine = (o) => (o.lat != null ? `<span class="pill approved">Location set</span> <a class="link" href="${directions(o.lat, o.lng)}" target="_blank" rel="noopener" style="padding:0 0 0 6px">Directions</a>` : '<span class="pill pending">No exact location yet</span>');

// New project, or change one (admins).
GL.editProject = (job) => {
  const loc = job ? { lat: job.lat, lng: job.lng } : { lat: null, lng: null };
  const s = sheet(`<h2>${job ? 'Project details' : 'New project'}</h2><form class="sf"><label class="f" for="jn">Project name</label><input class="in" id="jn" required maxlength="120" placeholder="Riverside Medical, level 3" value="${esc(job?.name || '')}">
    <label class="f" for="ja">Address</label><input class="in" id="ja" maxlength="200" value="${esc(job?.address || '')}" placeholder="12 River Rd, Springfield">
    <label class="f">Exact location on the map</label><div class="row" style="justify-content:flex-start;gap:8px;flex-wrap:wrap"><span id="jl">${locLine(loc)}</span><button class="btn sm ghost" type="button" id="jpick">${loc.lat != null ? 'Move the pin' : 'Set on the map'}</button></div>
    <label class="f" for="jnote">Site access notes (optional)</label><input class="in" id="jnote" maxlength="300" value="${esc(job?.location_note || '')}" placeholder="Gate 3 on 34th St, park behind the crane">
    <div class="err" role="alert"></div><button class="btn" type="submit">${job ? 'Save' : 'Create project'}</button></form>`,
    async (x) => {
      const body = { name: $('#jn', x).value, address: $('#ja', x).value, lat: loc.lat, lng: loc.lng, locationNote: $('#jnote', x).value };
      if (job) { await api(`/api/jobs/${job.id}`, { method: 'PATCH', body }); toast('Saved'); if (GL.cur()?.id === job.id) { await GL.refreshProject(); go(location.hash); } }
      else { const r = await api('/api/jobs', { method: 'POST', body }); go(`#/project/${r.job.id}/chat`); }
    });
  $('#jpick', s).onclick = async () => {
    const p = await GL.pickLocation({ ...loc, address: $('#ja', s).value });
    if (!p) return;
    loc.lat = p.lat; loc.lng = p.lng;
    if (p.address && !$('#ja', s).value.trim()) $('#ja', s).value = p.address.slice(0, 200);
    $('#jl', s).innerHTML = locLine(loc); $('#jpick', s).textContent = 'Move the pin';
  };
};

// Project info sheet: where it is, directions, and (admins) edit.
hooks.projectInfo.push((slot, cur, s) => {
  if (!slot) return;
  slot.innerHTML = `${cur.address ? `<p style="margin:4px 0">${esc(cur.address)}</p>` : ''}${cur.location_note ? `<p class="muted" style="margin:4px 0">${esc(cur.location_note)}</p>` : ''}
    ${cur.lat != null ? `<div id="pimap" style="height:180px;border-radius:12px;margin:8px 0"></div><a class="btn alt" href="${directions(cur.lat, cur.lng)}" target="_blank" rel="noopener" style="margin:0">Directions</a>` : `<p class="muted">${GL.isAdmin() ? 'This project has no exact location yet. Set it so it shows on the map.' : 'No exact location yet.'}</p>`}
    ${GL.isAdmin() ? '<button class="btn ghost" type="button" id="pedit">Change name, address or location</button>' : ''}`;
  if (cur.lat != null && window.L) {
    const m = L.map($('#pimap', slot), { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false }).setView([cur.lat, cur.lng], 16);
    L.tileLayer(TILES, { maxZoom: 19 }).addTo(m); L.marker([cur.lat, cur.lng]).addTo(m); setTimeout(() => m.invalidateSize(), 50);
  }
  const e = $('#pedit', slot); if (e) e.onclick = () => { s.close(); GL.editProject(cur); };
});

// Check in / Check out, in the project's top bar.
hooks.projectTop.push(async (top, cur) => {
  if (GL.navKind() === 'supplier') return;
  const b = document.createElement('button'); b.className = 'chip ck'; b.id = 'ckin'; b.textContent = 'Check in';
  top.querySelector('#ppl').before(b);
  try { const { last } = await api(`/api/jobs/${cur.id}/checkins/me`); if (last && last.kind === 'in') { b.textContent = 'Check out'; b.classList.add('on'); } } catch { /* offline: show Check in */ }
  b.onclick = async () => {
    const kind = b.classList.contains('on') ? 'out' : 'in';
    b.disabled = true; b.textContent = 'Locating';
    const p = await GL.devicePosition();
    try {
      const { checkin } = await api(`/api/jobs/${cur.id}/checkins`, { method: 'POST', body: { kind, lat: p?.latitude, lng: p?.longitude, accuracy: p?.accuracy } });
      b.classList.toggle('on', kind === 'in');
      toast(kind === 'in' ? (checkin.distance != null && checkin.distance > 300 ? 'Checked in, but you seem far from the site' : 'Checked in') : 'Checked out');
    } catch (e) { toast(e.message); }
    b.disabled = false; b.textContent = b.classList.contains('on') ? 'Check out' : 'Check in';
  };
});
})();
