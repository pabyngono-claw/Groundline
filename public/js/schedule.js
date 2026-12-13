// Crew schedule with day, week, month and year views. Admins plan who works on which project each day;
// everyone else sees their own days and who else is on their projects.
(() => {
'use strict';
const { $, $$, $h, esc, api, toast, sheet, screen, go } = window.GL;

const VIEWS = ['day', 'week', 'month', 'year'];
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => new Date(`${s}T12:00:00`);
const plus = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const monday = (s) => { const d = parse(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
const label = (s, o = { weekday: 'short', month: 'short', day: 'numeric' }) => parse(s).toLocaleDateString([], o);
const hours = (x) => (x.start || x.end ? `${x.start || '?'}–${x.end || '?'}` : '');
const monthStart = (s) => `${s.slice(0, 7)}-01`;
const monthEnd = (s) => { const d = parse(monthStart(s)); d.setMonth(d.getMonth() + 1); d.setDate(0); return iso(d); };
const addMonth = (s, n) => { const d = parse(monthStart(s)); d.setMonth(d.getMonth() + n); return iso(d); };

GL.addNav({ key: 'schedule', label: 'My week', adminLabel: 'Schedule', href: '#/schedule', adminAt: 2,
  icon: '<path d="M7 2v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2V2h-2v2H9V2zM5 9h14v11H5zm2 2v3h3v-3z"/>' });

// The API serves up to two months per call, so a year comes in windows.
async function fetchShifts(from, to) {
  const windows = [];
  for (let a = from; a <= to; a = plus(plus(a, 61), 1)) windows.push([a, plus(a, 61) <= to ? plus(a, 61) : to]);
  if (!windows.length) windows.push([from, to]);
  const parts = await Promise.all(windows.map(([a, b]) => api(`/api/schedule?from=${a}&to=${b}`).then((r) => r.shifts)));
  return parts.flat();
}

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

async function renderSchedule(view = 'week', d) {
  const admin = GL.isAdmin();
  const today = iso(new Date());
  view = VIEWS.includes(view) ? view : 'week';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : today;
  let start, end, title, prev, next, prevAlt, nextAlt;
  if (view === 'day') {
    start = end = date; prev = next = null;
    title = label(date, { weekday: 'long', month: 'long', day: 'numeric' });
    prevAlt = `#/schedule/day/${plus(date, -1)}`; nextAlt = `#/schedule/day/${plus(date, 1)}`;
  } else if (view === 'week') {
    start = monday(date); end = plus(start, 6);
    title = `${label(start, { month: 'short', day: 'numeric' })} – ${label(end, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    prevAlt = `#/schedule/week/${plus(start, -7)}`; nextAlt = `#/schedule/week/${plus(start, 7)}`;
  } else if (view === 'month') {
    start = monthStart(date); end = monthEnd(date);
    title = parse(start).toLocaleDateString([], { month: 'long', year: 'numeric' });
    prevAlt = `#/schedule/month/${addMonth(date, -1)}`; nextAlt = `#/schedule/month/${addMonth(date, 1)}`;
  } else {
    start = `${date.slice(0, 4)}-01-01`; end = `${date.slice(0, 4)}-12-31`;
    title = date.slice(0, 4);
    prevAlt = `#/schedule/year/${Number(date.slice(0, 4)) - 1}-01-01`; nextAlt = `#/schedule/year/${Number(date.slice(0, 4)) + 1}-01-01`;
  }
  screen('schedule', admin ? 'Schedule' : 'My week');
  const viewEl = $('#view');
  const keepDate = (v) => (v === 'day' ? date : v === 'month' ? monthStart(date) : v === 'year' ? `${date.slice(0, 4)}-01-01` : monday(date));
  const anchor = (v) => (v === 'day' ? today : v === 'month' ? monthStart(today) : v === 'year' ? `${today.slice(0, 4)}-01-01` : monday(today));
  viewEl.innerHTML = `<div class="weekbar"><a class="ib dark" href="${prevAlt}" aria-label="Previous">&#8249;</a>
      <div><b>${esc(title)}</b>${start !== anchor(view) ? `<a class="link" href="#/schedule/${view === 'week' ? '' : view + '/'}${anchor(view)}" style="padding:0 0 0 10px;min-height:0">Today</a>` : ''}</div>
      <a class="ib dark" href="${nextAlt}" aria-label="Next">&#8250;</a></div>
    <div class="tabs" role="tablist" aria-label="Calendar view">${VIEWS.map((v) => `<button role="tab" aria-selected="${v === view}" data-v="${v}" data-d="${keepDate(v)}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div>
    <div class="pad" id="sched"><p class="empty">Loading the schedule</p></div>`;
  $$('[data-v]').forEach((b) => b.onclick = () => go(`#/schedule/${b.dataset.v === 'week' ? '' : b.dataset.v + '/'}${b.dataset.d}`));
  let shifts, people = [], projects = [];
  try {
    [shifts, people, projects] = await Promise.all([
      fetchShifts(start, end),
      admin ? api('/api/admin/users').then((r) => r.users.filter((u) => !u.disabled)) : [],
      admin ? GL.jobs() : [],
    ]);
  } catch (e) { $h('#sched').innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const box = $('#sched'); if (!box) return;
  const reload = () => renderSchedule(view, view === 'year' ? `${date.slice(0, 4)}-01-01` : view === 'month' ? monthStart(date) : date);
  const me = GL.me();
  const byDate = new Map();
  for (const s of shifts) { if (!byDate.has(s.date)) byDate.set(s.date, []); byDate.get(s.date).push(s); }

  // ---------- shared day cards ----------
  const memberDay = (d) => {
    const mine = (byDate.get(d) || []).filter((s) => s.user.id === me.id);
    return `<div class="card day ${d === today ? 'today' : ''}"><div class="row"><b>${esc(label(d, { weekday: 'long', month: 'short', day: 'numeric' }))}</b>${d === today ? '<span class="pill pending">Today</span>' : ''}</div>
      ${mine.length ? mine.map((s) => {
        const crew = (byDate.get(d) || []).filter((o) => o.job.id === s.job.id && o.user.id !== me.id).map((o) => o.user.name);
        return `<a class="shift" href="#/project/${s.job.id}/chat"><b>${esc(s.job.name)}</b>${hours(s) ? ` <span class="num">${esc(hours(s))}</span>` : ''}
          ${s.job.address ? `<div class="muted">${esc(s.job.address)}</div>` : ''}${s.note ? `<div>${esc(s.note)}</div>` : ''}${crew.length ? `<div class="muted">With ${esc(crew.join(', '))}</div>` : ''}</a>`;
      }).join('') : '<p class="muted" style="margin:4px 0 0">Not scheduled</p>'}</div>`;
  };
  const adminDay = (d) => {
    const list = byDate.get(d) || [];
    const byJob = new Map(); for (const s of list) { if (!byJob.has(s.job.id)) byJob.set(s.job.id, []); byJob.get(s.job.id).push(s); }
    const booked = new Set(list.map((s) => s.user.id));
    const free = people.filter((p) => !booked.has(p.id));
    return `<div class="card day ${d === today ? 'today' : ''}"><div class="row"><b>${esc(label(d, { weekday: 'long', month: 'short', day: 'numeric' }))}</b><button class="link" data-addday="${d}" style="padding:0;min-height:32px">+ Add</button></div>
      ${[...byJob.values()].map((g) => `<div class="jobgroup"><div class="jn">${esc(g[0].job.name)}</div><div class="chips">${g.map((s) => `<button class="chipb" data-shift="${s.id}">${esc(s.user.name)}${hours(s) ? ` <span>${esc(hours(s))}</span>` : ''}</button>`).join('')}</div></div>`).join('') || '<p class="muted" style="margin:4px 0">Nobody planned</p>'}
      ${list.length && free.length ? `<p class="muted" style="margin:6px 0 0">Not planned: ${esc(free.map((p) => p.name).join(', '))}</p>` : ''}</div>`;
  };

  if (view === 'day') {
    box.innerHTML = (admin ? `<div class="row2" style="margin-bottom:12px"><button class="btn sm" id="sadd">Plan crew</button></div>` : '') + (admin ? adminDay(start) : memberDay(start));
    if (admin) {
      $('#sadd').onclick = () => planSheet({ days: [start], people, projects, shifts, preset: [start], reload: () => renderSchedule('day', start) });
      $$('[data-addday]').forEach((b) => b.onclick = () => planSheet({ days: [start], people, projects, shifts, preset: [b.dataset.addday], reload: () => renderSchedule('day', start) }));
      $$('[data-shift]').forEach((b) => b.onclick = () => editShift(shifts.find((s) => s.id === Number(b.dataset.shift)), projects, reload));
    }
    return;
  }

  if (view === 'week') {
    const days = [...Array(7)].map((_, i) => plus(start, i));
    if (!admin) { box.innerHTML = days.map(memberDay).join(''); return; }
    box.innerHTML = `<div class="row2" style="margin-bottom:12px"><button class="btn sm" id="sadd">Plan crew</button><button class="btn sm alt" id="scopy">Copy last week</button></div>
      ${days.map(adminDay).join('')}
      <button class="btn ghost" id="sshare">Send this week to the crew</button>`;
    $('#sadd').onclick = () => planSheet({ start, days, people, projects, shifts, preset: [], reload });
    $$('[data-addday]').forEach((b) => b.onclick = () => planSheet({ start, days, people, projects, shifts, preset: [b.dataset.addday], reload }));
    $$('[data-shift]').forEach((b) => b.onclick = () => editShift(shifts.find((s) => s.id === Number(b.dataset.shift)), projects, reload));
    $('#scopy').onclick = async (e) => {
      e.currentTarget.disabled = true;
      try { const r = await api('/api/schedule/copy-week', { method: 'POST', body: { from: plus(start, -7), to: start } }); toast(r.copied ? `Copied ${r.copied} day${r.copied === 1 ? '' : 's'} from last week` : 'Nothing new to copy from last week'); reload(); }
      catch (er) { toast(er.message); e.currentTarget.disabled = false; }
    };
    $('#sshare').onclick = () => shareWeek(start, days, shifts);
    return;
  }

  // ---------- month and year grids: tap a day to open it ----------
  const grid = (from, to, mini = false) => {
    const first = monday(from), last = plus(monday(to), 6);
    const days = [];
    for (let d = first; d <= last; d = plus(d, 1)) days.push(d);
    const out = days.map((d) => {
      const list = byDate.get(d) || [];
      const n = admin ? list.length : list.filter((s) => s.user.id === me.id).length;
      const outside = d < from || d > to;
      if (mini) return `<button class="mcell ${outside ? 'out' : ''} ${d === today ? 'today' : ''}" data-day="${d}" aria-label="${esc(label(d, { month: 'short', day: 'numeric' }))}${n ? `, ${n} on the schedule` : ''}"><span>${parse(d).getDate()}</span>${n ? '<i></i>' : ''}</button>`;
      return `<button class="calcell ${outside ? 'out' : ''} ${d === today ? 'today' : ''}" data-day="${d}"><span class="calnum">${parse(d).getDate()}</span>${n ? `<span class="calcount">${n}</span>` : ''}</button>`;
    }).join('');
    return `<div class="cal ${mini ? 'mini' : ''}">${DOW.map((w) => `<div class="hd">${w}</div>`).join('')}${out}</div>`;
  };
  if (view === 'month') {
    box.innerHTML = `<p class="muted" style="margin:0 0 8px">${admin ? 'People planned each day. Tap a day to see and plan it.' : 'Your days. Tap a day for the details.'}</p>${grid(start, end)}`;
  } else {
    const months = [...Array(12)].map((_, i) => {
      const m = `${date.slice(0, 4)}-${pad(i + 1)}-01`;
      return `<div class="ymonth"><b>${parse(m).toLocaleDateString([], { month: 'long' })}</b>${grid(monthStart(m), monthEnd(m), true)}</div>`;
    }).join('');
    box.innerHTML = `<p class="muted" style="margin:0 0 8px">A dot marks a day with someone on the schedule. Tap a day to open it.</p><div class="ycal">${months}</div>`;
  }
  $$('[data-day]').forEach((b) => b.onclick = () => go(`#/schedule/day/${b.dataset.day}`));
}

GL.addRoute(/^#\/schedule(?:\/(day|week|month|year))?(?:\/(\d{4}-\d{2}-\d{2}))?$/, (view, date) => renderSchedule(view || 'week', date));

function planSheet({ days, people, projects, shifts, preset, reload }) {
  if (!projects.length) return toast('Create a project first.');
  const s = sheet(`<h2>Plan crew</h2><form class="sf">
    <label class="f" for="pj">Project</label><select class="in" id="pj">${projects.map((j) => `<option value="${j.id}">${esc(j.name)}</option>`).join('')}</select>
    <div class="sec">Days</div><div class="daypick">${days.map((d) => `<label><input type="checkbox" value="${d}" ${preset.includes(d) || (!preset.length && parse(d).getDay() % 6) ? 'checked' : ''}><span>${esc(label(d, { weekday: 'short' }))}<br>${parse(d).getDate()}</span></label>`).join('')}</div>
    <div class="row2"><div><label class="f" for="pst">Start</label><input class="in" id="pst" type="time" value="07:00"></div><div><label class="f" for="pen">End</label><input class="in" id="pen" type="time" value="15:30"></div></div>
    <label class="f" for="pno">Note (optional)</label><input class="in" id="pno" maxlength="300" placeholder="Bring the laser level">
    <div class="sec">People</div><div id="ppl">${people.map((p) => `<label class="check"><input type="checkbox" value="${p.id}"> <span>${esc(p.name)} <span class="muted" data-busy="${p.id}"></span></span></label>`).join('')}</div>
    <div class="err" role="alert"></div><button class="btn" type="submit">Add to the schedule</button></form>`,
    async (sh) => {
      const body = { jobId: Number($('#pj', sh).value), dates: $$('.daypick input:checked', sh).map((i) => i.value), userIds: $$('#ppl input:checked', sh).map((i) => Number(i.value)), start: $('#pst', sh).value, end: $('#pen', sh).value, note: $('#pno', sh).value };
      await api('/api/schedule', { method: 'POST', body });
      toast('Schedule updated'); reload();
    });
  // Show who is already booked elsewhere on the chosen days.
  const busy = () => {
    const ds = $$('.daypick input:checked', s).map((i) => i.value), jid = Number($('#pj', s).value);
    for (const p of people) {
      const other = shifts.filter((x) => x.user.id === p.id && ds.includes(x.date) && x.job.id !== jid);
      const el = $(`[data-busy="${p.id}"]`, s); if (el) el.textContent = other.length ? `· also on ${[...new Set(other.map((x) => x.job.name))].join(', ')}` : '';
    }
  };
  s.addEventListener('change', busy); busy();
}

function editShift(sh, projects, reload) {
  const s = sheet(`<h2>${esc(sh.user.name)}</h2><p class="muted">${esc(label(sh.date, { weekday: 'long', month: 'long', day: 'numeric' }))}</p><form class="sf">
    <label class="f" for="ej">Project</label><select class="in" id="ej">${projects.map((j) => `<option value="${j.id}" ${j.id === sh.job.id ? 'selected' : ''}>${esc(j.name)}</option>`).join('')}</select>
    <div class="row2"><div><label class="f" for="est">Start</label><input class="in" id="est" type="time" value="${esc(sh.start)}"></div><div><label class="f" for="een">End</label><input class="in" id="een" type="time" value="${esc(sh.end)}"></div></div>
    <label class="f" for="eno">Note</label><input class="in" id="eno" maxlength="300" value="${esc(sh.note)}">
    <div class="err" role="alert"></div><button class="btn" type="submit">Save</button></form>
    <button class="btn ghost" type="button" id="erm">Take off the schedule</button>`,
    async (x) => { await api(`/api/schedule/${sh.id}`, { method: 'PATCH', body: { jobId: Number($('#ej', x).value), start: $('#est', x).value, end: $('#een', x).value, note: $('#eno', x).value } }); toast('Saved'); reload(); });
  $('#erm', s).onclick = async () => { try { await api(`/api/schedule/${sh.id}`, { method: 'DELETE' }); s.close(); toast('Taken off the schedule'); reload(); } catch (e) { toast(e.message); } };
}

function shareWeek(start, days, shifts) {
  const lines = [`Schedule for the week of ${label(start, { month: 'long', day: 'numeric' })}`];
  for (const d of days) {
    const list = shifts.filter((s) => s.date === d); if (!list.length) continue;
    lines.push('', label(d, { weekday: 'long', month: 'short', day: 'numeric' }));
    const byJob = new Map(); for (const s of list) { if (!byJob.has(s.job.name)) byJob.set(s.job.name, []); byJob.get(s.job.name).push(s); }
    for (const [name, g] of byJob) lines.push(`- ${name}: ${g.map((s) => `${s.user.name}${hours(s) ? ` (${hours(s)})` : ''}`).join(', ')}`);
  }
  lines.push('', `Your own week is in Groundline under My week: ${location.origin}/#/schedule`);
  const text = lines.join('\n');
  const s = sheet(`<h2>Send this week</h2><div class="linkbox" style="white-space:pre-wrap;font-family:inherit">${esc(text)}</div>
    <div class="acts"><a class="btn" href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">Send on WhatsApp</a><button class="btn alt" type="button" id="wcopy">Copy text</button></div>`);
  $('#wcopy', s).onclick = () => GL.copy(text);
}
})();
