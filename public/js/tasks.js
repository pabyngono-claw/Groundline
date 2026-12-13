// Tasks on a project: admins create them and assign them (name, description, location, assignee, due date),
// the crew keeps the status up to date. Overdue tasks are flagged in red.
(() => {
'use strict';
const { $, $$, $h, esc, api, toast, sheet, day } = window.GL;

const LABEL = { todo: 'To do', in_progress: 'In progress', done: 'Done' };
const PILL = { todo: '', in_progress: 'pending', done: 'approved' };
let filter = '';

const today = () => new Date().toISOString().slice(0, 10);
const dueNote = (t) => {
  if (!t.dueDate) return '';
  const late = t.status !== 'done' && t.dueDate < today();
  const days = Math.round((Date.parse(today()) - Date.parse(t.dueDate)) / 864e5);
  const txt = late ? (days === 0 ? 'due today' : `${days} day${days === 1 ? '' : 's'} late`) : t.status === 'done' ? `was due ${day(t.dueDate)}` : `due ${day(t.dueDate)}`;
  return `<span class="due ${late ? 'late' : ''}">${late ? '⚠ ' : ''}${esc(txt)}</span>`;
};

function taskCard(t) {
  return `<button class="card rep task" data-t="${t.id}"><div class="row"><b>${esc(t.title)}</b><span class="pill ${PILL[t.status]}">${LABEL[t.status]}</span></div>
    ${t.details ? `<p class="clip">${esc(t.details)}</p>` : ''}
    <div class="muted">${[t.assignee ? `Assigned to ${t.assignee.name}` : 'Nobody assigned', t.location, dueNote(t)].filter(Boolean).join(' · ')}</div></button>`;
}

async function renderTasks(cur, keepFilter = true) {
  filter = keepFilter ? filter : '';
  const pane = $('#pane'); if (!pane) return;
  pane.innerHTML = `<div class="pad" style="flex:1">
    <div class="bar">${GL.isAdmin() ? '<button class="btn sm" id="tadd" style="flex:none">New task</button>' : ''}
      <select class="in" id="tf" aria-label="Filter tasks">${[['', `All tasks`], ['todo', 'To do'], ['in_progress', 'In progress'], ['done', 'Done']].map(([v, l]) => `<option value="${v}" ${v === filter ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div id="tlist"><p class="empty">Loading tasks</p></div></div>`;
  $('#tf').onchange = () => renderTasks(cur);
  if (GL.isAdmin()) $('#tadd').onclick = () => taskSheet(null, cur, () => renderTasks(cur));
  let tasks;
  try { tasks = (await api(`/api/jobs/${cur.id}/tasks${filter ? `?status=${filter}` : ''}`)).tasks; }
  catch (e) { $h('#tlist').innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  const box = $('#tlist'); if (!box) return;
  const open = tasks.filter((t) => t.status !== 'done'), done = tasks.filter((t) => t.status === 'done');
  const overdue = open.filter((t) => t.dueDate && t.dueDate < today()).length;
  box.innerHTML = tasks.length
    ? `${overdue ? `<p class="muted" style="color:var(--err)">${overdue} task${overdue === 1 ? ' is' : 's are'} past its due date.</p>` : ''}
      ${open.map(taskCard).join('')}${done.length ? `<div class="sec">Completed</div>${done.map(taskCard).join('')}` : ''}`
    : `<div class="empty"><h2 style="font-size:26px;color:var(--ink)">No tasks${filter ? ' here' : ' yet'}</h2><p>${GL.isAdmin() ? 'Create the first task and assign it to someone on the crew.' : 'The admin will assign tasks here.'}</p></div>`;
  box.onclick = (e) => { const c = e.target.closest('[data-t]'); if (!c) return; const t = tasks.find((x) => x.id === Number(c.dataset.t)); taskSheet(t, cur, () => renderTasks(cur)); };
}

function taskSheet(t, cur, done) {
  const admin = GL.isAdmin();
  const v = (k) => esc(t ? t[k] ?? '' : '');
  const members = cur.members.map((m) => ({ id: m.id, name: m.name }));
  const s = sheet(`<h2>${t ? 'Task' : 'New task'}</h2><form class="sf">
    ${admin ? `
    <label class="f" for="tt">Name</label><input class="in" id="tt" required maxlength="160" value="${v('title')}" placeholder="Pour the east slab">
    <label class="f" for="td">Description</label><textarea class="in" id="td" maxlength="4000" placeholder="What has to be done, how, and anything the crew needs to know">${v('details')}</textarea>
    <label class="f" for="tl">Location</label><input class="in" id="tl" maxlength="200" value="${v('location')}" placeholder="Level 3, east half, by the tower crane">
    <label class="f" for="ta">Assigned to</label><select class="in" id="ta"><option value="">Nobody yet</option>${members.map((m) => `<option value="${m.id}" ${t && t.assignee && t.assignee.id === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
    <label class="f" for="tu">Due date</label><input class="in" id="tu" type="date" value="${v('dueDate')}">
    <label class="f" for="ts">Status</label><select class="in" id="ts">${Object.entries(LABEL).map(([k, l]) => `<option value="${k}" ${t && t.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`
    : `<div class="sec">${esc(t.title)}</div>${t.details ? `<p class="pre">${esc(t.details)}</p>` : ''}
      <p class="muted">${[t.location, t.assignee ? `Assigned to ${t.assignee.name}` : '', t.dueDate ? `Due ${day(t.dueDate)}` : ''].filter(Boolean).join(' · ') || ' '}</p>
      <label class="f" for="ts">Status</label><select class="in" id="ts">${Object.entries(LABEL).map(([k, l]) => `<option value="${k}" ${t.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`}
    <div class="err" role="alert"></div><button class="btn" type="submit">${t ? 'Save' : 'Create task'}</button></form>
    ${t && admin ? '<button class="btn ghost" type="button" id="trm">Delete task</button>' : ''}`,
    async (x) => {
      if (!t) {
        await api(`/api/jobs/${cur.id}/tasks`, { method: 'POST', body: {
          title: $('#tt', x).value, details: $('#td', x).value, location: $('#tl', x).value,
          assigneeId: $('#ta', x).value ? Number($('#ta', x).value) : null, dueDate: $('#tu', x).value, status: $('#ts', x).value } });
        toast('Task created'); done(); return;
      }
      const body = admin ? {
        title: $('#tt', x).value, details: $('#td', x).value, location: $('#tl', x).value,
        assigneeId: $('#ta', x).value ? Number($('#ta', x).value) : null, dueDate: $('#tu', x).value, status: $('#ts', x).value } : { status: $('#ts', x).value };
      await api(`/api/tasks/${t.id}`, { method: 'PATCH', body });
      toast('Saved'); done();
    });
  const rm = $('#trm', s);
  if (rm) rm.onclick = async () => { try { await api(`/api/tasks/${t.id}`, { method: 'DELETE' }); s.close(); toast('Task deleted'); done(); } catch (e) { toast(e.message); } };
}

GL.addTab('tasks', 'Tasks', renderTasks, 2);
})();
