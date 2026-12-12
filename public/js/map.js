// Map of photos from every project the person can open, filtered by project and date.
(() => {
'use strict';
const { $, $h, esc, api, screen, go, hooks, color } = window.GL;
let map = null;

hooks.projects.push((root) => {
  if (!root) return;
  const a = document.createElement('a');
  a.className = 'btn ghost'; a.href = '#/map'; a.style.margin = '0 0 14px'; a.textContent = 'Map of all site photos';
  const nj = $('#nj', root);
  if (nj) nj.after(a); else root.prepend(a);
});

async function renderAllMap(jobId = '', days = '30') {
  screen('projects', 'Photo map', '<a class="chip" href="#/projects" style="text-decoration:none">Projects</a>');
  map = null;
  let jobs = [];
  try { jobs = await GL.jobs(); } catch { /* the map still works without the project names */ }
  if (location.hash.split('?')[0] !== '#/map') return;
  const view = $('#view');
  view.innerHTML = `<div class="bar mapbar"><select class="in" id="mj" aria-label="Project"><option value="">All projects</option>${jobs.map((j) => `<option value="${j.id}" ${String(j.id) === jobId ? 'selected' : ''}>${esc(j.name)}</option>`).join('')}</select>
    <select class="in" id="md" aria-label="When">${[['1', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['', 'Any time']].map(([v, l]) => `<option value="${v}" ${v === days ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div id="map" role="region" aria-label="Map of site photos"></div><div class="mapnote" id="mn">Loading photos</div>`;
  const reload = () => go(`#/map?job=${$('#mj').value}&days=${$('#md').value}`);
  $('#mj').onchange = reload; $('#md').onchange = reload;
  if (!window.L) { $h('#mn').textContent = 'The map could not load. Check your connection.'; return; }
  map = L.map('map').setView([39.5, -98.35], 4);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
  try {
    const { photos } = await api(`/api/photos/map?jobId=${jobId}&days=${days}`);
    if (!map || !$('#map')) return;
    for (const p of photos) {
      const div = document.createElement('div'); div.className = 'pop';
      div.innerHTML = `<img src="${esc(p.url)}" alt="Photo from ${esc(p.user_name)}" loading="lazy"><b>${esc(p.job_name)}</b><div>${esc(p.user_name)}, ${esc(GL.time(p.taken_at || p.created_at))}</div>${p.caption ? `<div>${esc(p.caption)}</div>` : ''}<a href="#/project/${p.job_id}/chat">Open project</a>`;
      L.circleMarker([p.lat, p.lng], { radius: 9, color: '#fff', weight: 2, fillColor: color(p.job_id), fillOpacity: 1 }).addTo(map).bindPopup(div);
    }
    if (photos.length) map.fitBounds(L.latLngBounds(photos.map((p) => [p.lat, p.lng])).pad(0.2), { maxZoom: 17 });
    const shown = new Set(photos.map((p) => p.job_id)).size;
    $h('#mn').textContent = photos.length ? `${photos.length} photo${photos.length === 1 ? '' : 's'} from ${shown} project${shown === 1 ? '' : 's'}. Tap a dot to see the photo.` : 'No located photos for this choice. Photos posted in project chats with location on appear here.';
  } catch (e) { $h('#mn').textContent = e.message; }
}
GL.addRoute(/^#\/map(?:\?job=(\d*)&days=(\d*))?$/, (job, days) => renderAllMap(job || '', days ?? '30'));
})();
