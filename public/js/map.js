// The map: projects at their exact location, site photos, people's check-ins and reports (admins), and suppliers.
(() => {
'use strict';
const { $, $$, $h, esc, api, screen, go, time } = window.GL;

GL.addNav({ key: 'map', label: 'Maps', href: '#/map', icon: '<path d="M15 5.1 9 3 3 5v16l6-2.1 6 2.1 6-2V3zM14 18.6l-4-1.4V5.4l4 1.4z"/>' });

const LAYERS = [['projects', 'Projects'], ['photos', 'Photos'], ['activity', 'Check-ins and reports'], ['suppliers', 'Suppliers']];
const pin = (cls, text) => L.divIcon({ className: '', html: `<div class="mpin ${cls}"><span>${text}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] });

async function renderMap(qs = '') {
  const q = new URLSearchParams(qs);
  const admin = GL.isAdmin();
  const on = new Set((q.get('layers') ?? (admin ? 'projects,photos,activity,suppliers' : 'projects,photos,suppliers')).split(',').filter(Boolean));
  const st = { jobId: q.get('job') || '', userId: q.get('user') || '', supId: q.get('sup') || '', days: q.has('days') ? q.get('days') : '30' };
  screen('map', 'Map');
  let jobs = [], people = [], suppliers = [];
  try {
    [jobs, people, suppliers] = await Promise.all([
      GL.jobs(),
      admin ? api('/api/admin/users').then((d) => d.users.filter((u) => !u.disabled && !u.supplier_id)) : [],
      api('/api/suppliers').then((d) => d.suppliers).catch(() => []),
    ]);
  } catch { /* the map still works */ }
  if (!location.hash.startsWith('#/map')) return;
  const view = $('#view');
  // Picking one of project / person / supplier narrows the map to exactly that selection.
  const selected = suppliers.find((s) => String(s.id) === st.supId);
  if (selected && !on.has('suppliers')) on.add('suppliers');
  view.innerHTML = `<div class="mapbar"><div class="bar" style="margin:0 0 8px"><select class="in" id="mj" aria-label="Project"><option value="">All projects</option>${jobs.map((j) => `<option value="${j.id}" ${String(j.id) === st.jobId ? 'selected' : ''}>${esc(j.name)}</option>`).join('')}</select>
      ${admin ? `<select class="in" id="mu" aria-label="Person"><option value="">Everyone</option>${people.map((u) => `<option value="${u.id}" ${String(u.id) === st.userId ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>` : ''}
      <select class="in" id="ms" aria-label="Supplier"><option value="">All suppliers</option>${suppliers.map((s) => `<option value="${s.id}" ${String(s.id) === st.supId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      <select class="in" id="md" aria-label="When">${[['1', 'Today'], ['7', '7 days'], ['30', '30 days'], ['', 'Any time']].map(([v, l]) => `<option value="${v}" ${v === st.days ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="layers">${LAYERS.filter(([k]) => admin || k !== 'activity').map(([k, l]) => `<label class="layer ${k}"><input type="checkbox" value="${k}" ${on.has(k) ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
    <div id="map" role="region" aria-label="Map"></div><div class="mapnote" id="mn">Loading the map</div>`;
  const reload = () => {
    const p = new URLSearchParams({ job: $('#mj').value, days: $('#md').value, layers: $$('.layers input:checked').map((i) => i.value).join(',') });
    if ($('#mu')?.value) p.set('user', $('#mu').value);
    if ($('#ms').value) p.set('sup', $('#ms').value);
    go(`#/map?${p}`);
  };
  $$('.mapbar select, .layers input').forEach((el) => { el.onchange = reload; });
  if (!window.L) { $h('#mn').textContent = 'The map could not load. Check your connection.'; return; }
  const map = L.map('map').setView([39.5, -98.35], 4);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  let d;
  try { d = await api(`/api/map?jobId=${st.jobId}&userId=${st.userId}&days=${st.days}`); } catch (e) { $h('#mn').textContent = e.message; return; }
  if (!$('#map')) return;
  const pts = [], counts = [];
  // Show what was picked: a supplier alone hides projects, photos and activity; a project or person alone hides suppliers.
  const placePicked = !!(st.jobId || (admin && st.userId)), showPlaces = !st.supId || placePicked, showSuppliers = !placePicked || !!st.supId;
  const add = (lat, lng, marker) => { marker.addTo(map); pts.push([lat, lng]); };
  const popup = (html) => { const div = document.createElement('div'); div.className = 'pop'; div.innerHTML = html; return div; };
  if (on.has('projects') && showPlaces) {
    const ps = d.projects.filter((p) => p.lat != null);
    for (const p of ps) {
      add(p.lat, p.lng, L.marker([p.lat, p.lng], { icon: pin('proj', GL.initials(p.name)) }).bindPopup(popup(`<b>${esc(p.name)}</b>${p.address ? `<div>${esc(p.address)}</div>` : ''}${p.location_note ? `<div class="muted">${esc(p.location_note)}</div>` : ''}
        <div>${p.people} on the project${p.checked_in_today ? `, ${p.checked_in_today} checked in today` : ''}</div>
        <a href="#/project/${p.id}/chat">Open project</a> · <a href="${GL.directions(p.lat, p.lng)}" target="_blank" rel="noopener">Directions</a>`)));
    }
    const missing = d.projects.length - ps.length;
    counts.push(`${ps.length} project${ps.length === 1 ? '' : 's'}${missing ? ` (${missing} without a location${admin ? ': set it in the project under Info' : ''})` : ''}`);
  }
  if (on.has('photos') && showPlaces) {
    for (const p of d.photos) {
      add(p.lat, p.lng, L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', weight: 2, fillColor: '#ff5f1f', fillOpacity: 1 })
        .bindPopup(popup(`<img src="${esc(p.url)}" alt="Photo from ${esc(p.user_name)}" loading="lazy"><b>${esc(p.job_name)}</b><div>${esc(p.user_name)}, ${esc(time(p.taken_at || p.created_at))}</div>${p.caption ? `<div>${esc(p.caption)}</div>` : ''}<a href="#/project/${p.job_id}/chat">Open project</a>`)));
    }
    counts.push(`${d.photos.length} photo${d.photos.length === 1 ? '' : 's'}`);
  }
  if (on.has('activity') && admin && showPlaces) {
    for (const c of d.checkins) {
      add(c.lat, c.lng, L.circleMarker([c.lat, c.lng], { radius: 7, color: '#fff', weight: 2, fillColor: c.kind === 'in' ? '#1f7a4d' : '#62615d', fillOpacity: 1 })
        .bindPopup(popup(`<b>${esc(c.user_name)} checked ${c.kind}</b><div>${esc(c.job_name)}, ${esc(time(c.created_at))}</div>${c.distance_m != null ? `<div>${c.distance_m <= 300 ? 'On site' : `${Math.round(c.distance_m)} m from the site`}</div>` : ''}`)));
    }
    for (const r of d.reports) {
      add(r.lat, r.lng, L.circleMarker([r.lat, r.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#2f5d7c', fillOpacity: 1 })
        .bindPopup(popup(`<b>Daily report: ${esc(r.user_name)}</b><div>${esc(r.job_name)}, ${esc(GL.day(r.report_date))}</div>${r.work_done ? `<div class="clip">${esc(r.work_done)}</div>` : ''}<a href="#/project/${r.job_id}/daily">Open reports</a>`)));
    }
    counts.push(`${d.checkins.length} check-in${d.checkins.length === 1 ? '' : 's'}, ${d.reports.length} report${d.reports.length === 1 ? '' : 's'}`);
  }
  if (on.has('suppliers') && showSuppliers) {
    const shown = d.suppliers.filter((s) => !st.supId || String(s.id) === st.supId);
    for (const s of shown) {
      const div = popup(`<b>${esc(s.name)}</b>${s.address ? `<div>${esc(s.address)}</div>` : ''}${s.phone ? `<div><a href="tel:${esc(s.phone)}">${esc(s.phone)}</a></div>` : ''}<button class="link" type="button" data-sup="${s.id}" style="padding:0;min-height:0">Details and contacts</button>`);
      div.querySelector('[data-sup]').onclick = () => GL.supplierCard && GL.supplierCard(s.id);
      add(s.lat, s.lng, L.marker([s.lat, s.lng], { icon: pin('sup', 'S') }).bindPopup(div));
    }
    counts.push(`${shown.length} of ${d.suppliers.length} supplier${d.suppliers.length === 1 ? '' : 's'}`);
  }
  const picking = [st.jobId && `project ${esc((jobs.find((j) => String(j.id) === st.jobId) || {}).name || '')}`,
    st.userId && admin ? `person ${esc((people.find((u) => String(u.id) === st.userId) || {}).name || '')}` : '',
    selected ? `supplier ${esc(selected.name)}` : ''].filter(Boolean);
  if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 16 });
  $h('#mn').textContent = counts.length ? `${picking.length ? `Showing ${picking.join(', ')}. ` : ''}${counts.join(' · ')}. Tap a pin for details.` : 'Turn on a layer above.';
}
GL.addRoute(/^#\/map(?:\?(.*))?$/, renderMap);
})();
