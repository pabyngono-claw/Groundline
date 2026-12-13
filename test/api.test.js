// API and live-update tests against a running Worker. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const base = process.env.BASE;
const wsBase = base.replace(/^http/, 'ws');
const fixture = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url));

function client() {
  let jar = '';
  const call = async (p, opts = {}) => {
    const o = { method: opts.method || 'GET', headers: { cookie: jar } };
    if (opts.form) o.body = opts.form; else if (opts.body) { o.body = JSON.stringify(opts.body); o.headers['content-type'] = 'application/json'; }
    const r = await fetch(base + p, o);
    const sc = r.headers.get('set-cookie'); if (sc) jar = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : null, type: ct, bytes: ct.includes('json') ? null : await r.arrayBuffer() };
  };
  call.cookie = () => jar;
  return call;
}
function live(who, jobId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/api/jobs/${jobId}/live`, { headers: { cookie: who.cookie() } });
    const inbox = [];
    ws.onmessage = (e) => inbox.push(JSON.parse(e.data));
    ws.onopen = () => resolve({ ws, inbox });
    ws.onerror = () => reject(new Error('WebSocket refused'));
  });
}
const until = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } return null; };

const A = client(), B = client(), C = client(), S = client();
let job;

async function invite(admin, body = {}) {
  const r = await admin('/api/admin/invites', { method: 'POST', body });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.link.split('#/invite/')[1];
}

test('first account becomes admin; everyone else needs an invitation', async () => {
  assert.equal((await A('/api/me')).status, 401);
  assert.equal((await A('/api/setup')).data.needsAdmin, true);
  assert.equal((await A('/api/auth/signup', { method: 'POST', body: { email: 'x', name: 'A', password: 'password1' } })).status, 400);
  assert.equal((await A('/api/auth/signup', { method: 'POST', body: { email: 'ana@site.test', name: 'Ana', password: 'short' } })).status, 400);
  const r = await A('/api/auth/signup', { method: 'POST', body: { email: 'ana@site.test', name: 'Ana', password: 'password1' } });
  assert.equal(r.status, 201); assert.equal(r.data.user.role, 'admin'); assert.equal(r.data.user.pw_hash, undefined);
  assert.equal((await A('/api/setup')).data.needsAdmin, false);
  const open = await B('/api/auth/signup', { method: 'POST', body: { email: 'marco@site.test', name: 'Marco', password: 'password2' } });
  assert.equal(open.status, 403);
  assert.equal((await B('/api/auth/login', { method: 'POST', body: { email: 'ana@site.test', password: 'wrongpass' } })).status, 401);
  assert.equal((await B('/api/auth/login', { method: 'POST', body: { email: 'ana@site.test', password: 'password1' } })).status, 200);
  await B('/api/auth/logout', { method: 'POST' });
  const forged = await fetch(`${base}/api/me`, { headers: { cookie: 'gl_session=' + A.cookie().split('=')[1].slice(0, -2) + 'xx' } });
  assert.equal(forged.status, 401);
});

test('admin creates projects and invites people into them', async () => {
  assert.equal((await A('/api/jobs', { method: 'POST', body: { name: '' } })).status, 400);
  const r = await A('/api/jobs', { method: 'POST', body: { name: 'Riverside Medical', address: '12 River Rd' } });
  assert.equal(r.status, 201); job = r.data.job;
  const other = (await A('/api/jobs', { method: 'POST', body: { name: 'Oak Street' } })).data.job;

  const tok = await invite(A, { email: 'marco@site.test', name: 'Marco', jobIds: [job.id, 99999] });
  const look = await B(`/api/invites/${tok}`);
  assert.equal(look.status, 200); assert.equal(look.data.invite.email, 'marco@site.test'); assert.equal(look.data.invite.invitedBy, 'Ana');
  assert.equal((await B('/api/auth/signup', { method: 'POST', body: { email: 'other@site.test', name: 'M', password: 'password2', invite: tok } })).status, 400);
  const s = await B('/api/auth/signup', { method: 'POST', body: { email: 'marco@site.test', name: 'Marco', password: 'password2', invite: tok } });
  assert.equal(s.status, 201); assert.equal(s.data.user.role, 'member');
  assert.equal((await C(`/api/invites/${tok}`)).status, 410);
  assert.equal((await C('/api/auth/signup', { method: 'POST', body: { email: 'x@site.test', name: 'X', password: 'password3', invite: tok } })).status, 410);

  // An invite with no email works for any address; a cancelled one doesn't.
  const dead = await invite(A, {});
  const list = (await A('/api/admin/invites')).data.invites;
  assert.equal((await A(`/api/admin/invites/${list[0].id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await C(`/api/invites/${dead}`)).status, 410);
  const ctok = await invite(A, { name: 'Outsider' });
  assert.equal((await C('/api/auth/signup', { method: 'POST', body: { email: 'out@site.test', name: 'Outsider', password: 'password3', invite: ctok } })).status, 201);
  assert.equal((await A('/api/admin/invites', { method: 'POST', body: { email: 'out@site.test' } })).status, 409);

  // Members only see their projects and can't use admin features.
  assert.equal((await B('/api/jobs')).data.jobs.length, 1);
  assert.equal((await C('/api/jobs')).data.jobs.length, 0);
  assert.equal((await A('/api/jobs')).data.jobs.length, 2);
  assert.equal((await B(`/api/jobs/${other.id}`)).status, 404);
  assert.equal((await B('/api/jobs', { method: 'POST', body: { name: 'Mine' } })).status, 403);
  assert.equal((await B('/api/admin/invites', { method: 'POST', body: {} })).status, 403);
  assert.equal((await B('/api/admin/reports')).status, 403);
  const d = (await B(`/api/jobs/${job.id}`)).data;
  assert.equal(d.members.length, 2);
  const msgs = (await A(`/api/jobs/${job.id}/messages`)).data.messages;
  assert.equal(msgs.at(-1).kind, 'system'); assert.equal(msgs.at(-1).body, 'Marco joined the project.');
});

test('admin adds and removes people on a project, and can turn accounts off', async () => {
  const users = (await A('/api/admin/users')).data.users;
  const cid = users.find((u) => u.email === 'out@site.test').id;
  const bid = users.find((u) => u.email === 'marco@site.test').id;
  assert.equal((await B(`/api/jobs/${job.id}/members`, { method: 'POST', body: { userId: cid } })).status, 403);
  const add = await A(`/api/jobs/${job.id}/members`, { method: 'POST', body: { userId: cid } });
  assert.equal(add.data.added.length, 1);
  assert.equal((await C('/api/jobs')).data.jobs.length, 1);
  assert.equal((await A(`/api/jobs/${job.id}/members/${cid}`, { method: 'DELETE' })).status, 200);
  assert.equal((await C(`/api/jobs/${job.id}`)).status, 404);
  assert.equal((await A(`/api/admin/users/${users.find((u) => u.role === 'admin').id}`, { method: 'PATCH', body: { disabled: true } })).status, 400);
  assert.equal((await A(`/api/admin/users/${cid}`, { method: 'PATCH', body: { disabled: true } })).data.user.disabled, true);
  assert.equal((await C('/api/me')).status, 401);
  assert.equal((await A(`/api/admin/users/${cid}`, { method: 'PATCH', body: { disabled: false } })).data.user.disabled, false);
  assert.equal((await C('/api/me')).status, 200);
  assert.ok(bid);
});

test('live updates reach members, not outsiders', async () => {
  const la = await live(A, job.id), lb = await live(B, job.id);
  await assert.rejects(live(C, job.id));
  await assert.rejects(new Promise((res, rej) => { const w = new WebSocket(`${wsBase}/api/jobs/${job.id}/live`); w.onopen = res; w.onerror = () => rej(new Error('refused')); }));
  const sent = await A(`/api/jobs/${job.id}/messages`, { method: 'POST', body: { body: 'Pour moved to 7:00 <b>tomorrow</b>' } });
  assert.equal(sent.status, 201);
  const got = await until(() => lb.inbox.find((e) => e.type === 'message'));
  assert.ok(got, 'Marco should get the message live');
  assert.equal(got.message.body, 'Pour moved to 7:00 <b>tomorrow</b>'); assert.equal(got.message.user.name, 'Ana');
  la.ws.send('{"type":"typing"}');
  const typing = await until(() => lb.inbox.find((e) => e.type === 'typing'));
  assert.equal(typing.name, 'Ana');
  la.ws.send('{"type":"ping"}');
  assert.ok(await until(() => la.inbox.find((e) => e.type === 'pong')));
  assert.equal(la.inbox.some((e) => e.type === 'typing'), false, 'typing is not echoed to the sender');
  assert.equal((await C(`/api/jobs/${job.id}/messages`, { method: 'POST', body: { body: 'hi' } })).status, 404);
  assert.equal((await A(`/api/jobs/${job.id}/messages`, { method: 'POST', body: { body: '  ' } })).status, 400);
  const after = (await B(`/api/jobs/${job.id}/messages?after=${got.message.id - 1}`)).data.messages;
  assert.equal(after.length, 1); assert.equal(after[0].id, got.message.id);
  la.ws.close(); lb.ws.close();
});

test('photos keep their location from EXIF, else from the phone', async () => {
  const up = (who, file, fields = {}) => {
    const fd = new FormData();
    fd.append('photo', new Blob([fixture(file)], { type: 'image/jpeg' }), file);
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    return who(`/api/jobs/${job.id}/photos`, { method: 'POST', form: fd });
  };
  const e = await up(A, 'gps.jpg', { caption: 'East edge', lat: '1', lng: '1' });
  assert.equal(e.status, 201); assert.equal(e.data.message.photo.source, 'exif'); assert.equal(e.data.message.kind, 'photo');
  assert.ok(Math.abs(e.data.message.photo.lat - 40.7484) < 0.001 && Math.abs(e.data.message.photo.lng + 73.9857) < 0.001);
  const d = await up(B, 'plain.jpg', { lat: '40.75', lng: '-73.99' });
  assert.equal(d.data.message.photo.source, 'device'); assert.equal(d.data.message.photo.lat, 40.75);
  const n = await up(B, 'plain.jpg', { lat: '999', lng: '0' });
  assert.equal(n.data.message.photo.lat, null);
  const fd = new FormData(); fd.append('photo', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'x.svg');
  assert.equal((await A(`/api/jobs/${job.id}/photos`, { method: 'POST', form: fd })).status, 400);
  assert.equal((await up(C, 'plain.jpg')).status, 404);
  const list = (await A(`/api/jobs/${job.id}/photos`)).data.photos;
  assert.equal(list.length, 3); assert.equal(list.find((p) => p.location_source === 'exif').caption, 'East edge');
  const img = await B(e.data.message.photo.url);
  assert.equal(img.status, 200); assert.match(img.type, /image\/jpeg/); assert.equal(img.bytes.byteLength, fixture('gps.jpg').length);
  assert.equal((await C(e.data.message.photo.url)).status, 404);
});

test('a message or photo retried from the offline queue is stored once', async () => {
  const cid = 'c0ffee00-1111-4222-8333-444455556666';
  const first = await B(`/api/jobs/${job.id}/messages`, { method: 'POST', body: { body: 'Sent with no signal', clientId: cid } });
  assert.equal(first.status, 201); assert.equal(first.data.message.clientId, cid);
  const again = await B(`/api/jobs/${job.id}/messages`, { method: 'POST', body: { body: 'Sent with no signal', clientId: cid } });
  assert.equal(again.status, 200); assert.equal(again.data.message.id, first.data.message.id);
  const bad = await B(`/api/jobs/${job.id}/messages`, { method: 'POST', body: { body: 'odd id', clientId: '<x>' } });
  assert.equal(bad.status, 201); assert.equal(bad.data.message.clientId, undefined);
  const photo = () => { const fd = new FormData(); fd.append('photo', new Blob([fixture('plain.jpg')], { type: 'image/jpeg' }), 'p.jpg'); fd.append('clientId', 'photo-retry-0001'); return B(`/api/jobs/${job.id}/photos`, { method: 'POST', form: fd }); };
  const p1 = await photo(), p2 = await photo();
  assert.equal(p1.status, 201); assert.equal(p2.status, 200); assert.equal(p2.data.message.photo.id, p1.data.message.photo.id);
  const all = (await B(`/api/jobs/${job.id}/messages?limit=100`)).data.messages;
  assert.equal(all.filter((m) => m.body === 'Sent with no signal').length, 1);
});

test('the photo map shows located photos from the projects a person can open', async () => {
  const b = (await B('/api/photos/map')).data.photos;
  assert.equal(b.length, 2, 'the EXIF photo and the phone-located one'); assert.ok(b.every((p) => p.job_name === 'Riverside Medical' && p.lat != null));
  assert.equal((await C('/api/photos/map')).data.photos.length, 0);
  assert.equal((await A(`/api/photos/map?jobId=${job.id}&days=1`)).data.photos.length, 2);
  assert.equal((await A('/api/photos/map?jobId=99999')).data.photos.length, 0);
  assert.equal((await fetch(`${base}/api/photos/map`)).status, 401);
});

let rebar, cement;
test('admin manages the supplies catalog, with images and a CSV import', async () => {
  assert.equal((await B('/api/admin/supplies', { method: 'POST', body: { name: 'X', reference: 'X1' } })).status, 403);
  assert.equal((await A('/api/admin/supplies', { method: 'POST', body: { name: 'No ref' } })).status, 400);
  const r = await A('/api/admin/supplies', { method: 'POST', body: { name: 'Rebar #4, 20 ft', reference: 'RB-04', category: 'Steel', unit: 'bar', supplier: 'Acme Steel', price: '12.50', description: 'Grade 60 deformed bar' } });
  assert.equal(r.status, 201); rebar = r.data.supply; assert.equal(rebar.price, 12.5);
  assert.equal((await A('/api/admin/supplies', { method: 'POST', body: { name: 'Dup', reference: 'rb-04' } })).status, 409);
  const fd = new FormData(); fd.append('image', new Blob([fixture('gps.jpg')], { type: 'image/jpeg' }), 'rebar.jpg');
  const img = await A(`/api/admin/supplies/${rebar.id}/images`, { method: 'POST', form: fd });
  assert.equal(img.status, 201);
  const csv = 'Name;Reference;Category;Unit;Price;Description\n"Portland cement, 94 lb";CEM-94;Concrete;bag;14.2;Type I/II\nRebar #4 updated;RB-04;Steel;bar;13;Grade 60\n;NO-NAME;;;;\nTie wire;TW-16;Steel;roll;abc;\n';
  const imp = await A('/api/admin/supplies/import', { method: 'POST', body: { csv } });
  assert.equal(imp.status, 200, JSON.stringify(imp.data));
  assert.equal(imp.data.created, 1); assert.equal(imp.data.updated, 1); assert.equal(imp.data.errors.length, 2);
  assert.deepEqual(imp.data.errors.map((e) => e.row), [4, 5]);
  const all = (await A('/api/admin/supplies')).data.supplies;
  assert.equal(all.length, 2);
  cement = all.find((x) => x.reference === 'CEM-94');
  assert.equal(all.find((x) => x.reference === 'RB-04').name, 'Rebar #4 updated');
  assert.equal(all.find((x) => x.reference === 'RB-04').images.length, 1);
});

test('only people on a project can search supplies, by name, reference or photo', async () => {
  const s1 = await B(`/api/jobs/${job.id}/supplies?q=cement`);
  assert.equal(s1.status, 200); assert.deepEqual(s1.data.supplies.map((x) => x.reference), ['CEM-94']);
  assert.equal((await B(`/api/jobs/${job.id}/supplies?q=rb-04`)).data.supplies[0].reference, 'RB-04');
  assert.equal((await B(`/api/jobs/${job.id}/supplies?q=steel%20grade`)).data.supplies.length, 1);
  assert.equal((await B(`/api/jobs/${job.id}/supplies?q=plywood`)).data.supplies.length, 0);
  assert.equal((await B(`/api/jobs/${job.id}/supplies`)).data.supplies.length, 2);
  assert.equal((await C(`/api/jobs/${job.id}/supplies?q=cement`)).status, 404);
  const imgUrl = (await B(`/api/jobs/${job.id}/supplies?q=rb-04`)).data.supplies[0].images[0].url;
  assert.equal((await B(imgUrl)).status, 200);
  assert.equal((await C(imgUrl)).status, 404, 'people on no project cannot see supply images');
  assert.equal((await C(`/api/supplies/${rebar.id}`)).status, 404);
  const fd = new FormData(); fd.append('photo', new Blob([fixture('plain.jpg')], { type: 'image/jpeg' }), 'q.jpg');
  const ps = await B(`/api/jobs/${job.id}/supplies/photo-search`, { method: 'POST', form: fd });
  assert.equal(ps.status, 503, 'photo search reports that AI is off in local tests');
  // Turned-off supplies disappear from search.
  await A(`/api/admin/supplies/${cement.id}`, { method: 'PATCH', body: { active: false } });
  assert.equal((await B(`/api/jobs/${job.id}/supplies?q=cement`)).data.supplies.length, 0);
  await A(`/api/admin/supplies/${cement.id}`, { method: 'PATCH', body: { active: true } });
});

let order;
test('members order supplies and the admin approves or rejects', async () => {
  const lb = await live(B, job.id);
  assert.equal((await B(`/api/jobs/${job.id}/orders`, { method: 'POST', body: { items: [] } })).status, 400);
  assert.equal((await B(`/api/jobs/${job.id}/orders`, { method: 'POST', body: { items: [{ supplyId: rebar.id, quantity: 0 }] } })).status, 400);
  assert.equal((await C(`/api/jobs/${job.id}/orders`, { method: 'POST', body: { items: [{ supplyId: rebar.id, quantity: 1 }] } })).status, 404);
  const o = await B(`/api/jobs/${job.id}/orders`, { method: 'POST', body: { items: [{ supplyId: rebar.id, quantity: 40 }, { supplyId: cement.id, quantity: 12 }], note: 'For level 3 slab', neededBy: '2026-12-20' } });
  assert.equal(o.status, 201); order = o.data.order;
  assert.equal(order.status, 'pending'); assert.equal(order.items.length, 2); assert.equal(order.neededBy, '2026-12-20');
  const note = await until(() => lb.inbox.find((e) => e.type === 'message' && /ordered/.test(e.message.body)));
  assert.match(note.message.body, /Marco ordered 40 bar Rebar #4 updated, 12 bag Portland cement, 94 lb \(order \d+\)/);
  assert.equal((await B(`/api/orders/${order.id}/decision`, { method: 'POST', body: { decision: 'approve' } })).status, 403);
  assert.equal((await A(`/api/orders/${order.id}/decision`, { method: 'POST', body: { decision: 'reject' } })).status, 400, 'rejecting needs a reason');
  const ok = await A(`/api/orders/${order.id}/decision`, { method: 'POST', body: { decision: 'approve', note: 'Delivery Tuesday' } });
  assert.equal(ok.data.order.status, 'approved'); assert.equal(ok.data.order.decidedBy, 'Ana');
  assert.equal((await A(`/api/orders/${order.id}/decision`, { method: 'POST', body: { decision: 'reject', note: 'x' } })).status, 409);
  assert.equal((await B(`/api/orders/${order.id}/cancel`, { method: 'POST' })).status, 409);
  const o2 = (await B(`/api/jobs/${job.id}/orders`, { method: 'POST', body: { items: [{ supplyId: cement.id, quantity: 5 }] } })).data.order;
  assert.equal((await A(`/api/orders/${o2.id}/decision`, { method: 'POST', body: { decision: 'reject', note: 'Use stock on site' } })).data.order.status, 'rejected');
  const o3 = (await B(`/api/jobs/${job.id}/orders`, { method: 'POST', body: { items: [{ supplyId: cement.id, quantity: 2 }] } })).data.order;
  assert.equal((await B(`/api/orders/${o3.id}/cancel`, { method: 'POST' })).data.order.status, 'cancelled');
  const mine = (await B('/api/orders')).data.orders; assert.equal(mine.length, 3);
  assert.equal((await C('/api/orders')).data.orders.length, 0);
  assert.equal((await A('/api/orders?status=approved')).data.orders.length, 1);
  assert.equal((await B(`/api/jobs/${job.id}/orders`)).data.orders.length, 3);
  lb.ws.close();
});

test('admin reports cover users, projects, supplies and orders', async () => {
  const r = (await A('/api/admin/reports')).data;
  assert.equal(r.totals.users_active, 3); assert.equal(r.totals.admins, 1); assert.equal(r.totals.projects, 2);
  assert.equal(r.totals.supplies, 2); assert.equal(r.totals.orders, 3); assert.equal(r.totals.orders_approved, 1); assert.equal(r.totals.orders_rejected, 1);
  const marco = r.users.find((u) => u.name === 'Marco'); assert.equal(marco.orders, 3); assert.equal(marco.projects, 1);
  const rm = r.projects.find((p) => p.name === 'Riverside Medical'); assert.equal(rm.orders, 3); assert.equal(rm.members, 2);
  const cem = r.supplies.find((x) => x.reference === 'CEM-94'); assert.equal(cem.qty_ordered, 17); assert.equal(cem.qty_approved, 12); assert.equal(cem.orders, 2);
  assert.equal(r.months[0].orders, 3);
});

test('daily reports: voice to text, AI sorting and drafting, drafts and submitting', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const url = `/api/jobs/${job.id}/reports/${today}/mine`;
  assert.equal((await B(url)).data.report, null);
  assert.equal((await B(url, { method: 'PUT', body: { workDone: '', submit: true } })).status, 400, 'an empty report cannot be submitted');
  const d = await B(url, { method: 'PUT', body: { weather: 'Dry', crewCount: '6', workDone: '- Formwork level 3', transcript: 'formwork' } });
  assert.equal(d.status, 200); assert.equal(d.data.report.status, 'draft'); assert.equal(d.data.report.crewCount, 6);
  assert.equal((await A(`/api/jobs/${job.id}/reports`)).data.reports.length, 0, 'drafts are private to their author');
  assert.equal((await B(`/api/jobs/${job.id}/reports`)).data.reports.length, 1);
  assert.equal((await C(url)).status, 404);
  assert.equal((await B(`/api/jobs/${job.id}/reports/2026-13-45/mine`, { method: 'PUT', body: { workDone: 'x' } })).status, 400);

  // Voice: the recording becomes text, then the text is sorted into the report's sections.
  const fd = new FormData(); fd.append('audio', new Blob([new Uint8Array(4000)], { type: 'audio/webm' }), 'r.webm');
  const t = await B(`/api/jobs/${job.id}/reports/transcribe`, { method: 'POST', form: fd });
  assert.equal(t.status, 200); assert.match(t.data.text, /Poured the east slab/);
  const tiny = new FormData(); tiny.append('audio', new Blob([new Uint8Array(10)], { type: 'audio/webm' }), 'r.webm');
  assert.equal((await B(`/api/jobs/${job.id}/reports/transcribe`, { method: 'POST', form: tiny })).status, 400);
  const s = await B(`/api/jobs/${job.id}/reports/structure`, { method: 'POST', body: { transcript: t.data.text, current: { weather: 'Dry' } } });
  assert.equal(s.status, 200); assert.equal(s.data.fields.crewCount, 5); assert.match(s.data.fields.workDone, /Poured the east slab/);
  assert.match(s.data.fields.workDone, /already contains/, 'the current report is passed to the AI so it is kept');

  // AI agent: drafts the day's report from the chat, photos and orders.
  const from = new Date(Date.now() - 12 * 3600e3).toISOString(), to = new Date(Date.now() + 12 * 3600e3).toISOString();
  const dr = await B(`/api/jobs/${job.id}/reports/draft`, { method: 'POST', body: { from, to } });
  assert.equal(dr.status, 200); assert.ok(dr.data.sources.messages > 0 && dr.data.sources.photos > 0 && dr.data.sources.orders > 0);
  assert.match(dr.data.fields.workDone, /Pour moved to 7:00/);
  assert.equal((await B(`/api/jobs/${job.id}/reports/draft`, { method: 'POST', body: { from: '2020-01-01T00:00:00Z', to: '2020-01-02T00:00:00Z' } })).status, 422);
  assert.equal((await B(`/api/jobs/${job.id}/reports/draft`, { method: 'POST', body: { from: to, to: from } })).status, 400);

  const lb = await live(A, job.id);
  const sub = await B(url, { method: 'PUT', body: { ...s.data.fields, submit: true } });
  assert.equal(sub.data.report.status, 'submitted'); assert.ok(sub.data.report.submittedAt);
  assert.ok(await until(() => lb.inbox.find((e) => e.type === 'message' && /submitted the daily report/.test(e.message.body))));
  lb.ws.close();
  const again = await B(url, { method: 'PUT', body: { ...s.data.fields, notes: 'Added later' } });
  assert.equal(again.data.report.status, 'submitted', 'editing a submitted report keeps it submitted');
  assert.equal((await B(url, { method: 'DELETE' })).status, 409, 'a submitted report cannot be deleted');
  assert.equal((await A(`/api/jobs/${job.id}/reports?date=${today}`)).data.reports[0].notes, 'Added later');
});

test('crew schedule: admins plan people on projects by day, people see their week', async () => {
  const users = (await A('/api/admin/users')).data.users;
  const marco = users.find((u) => u.name === 'Marco'), outsider = users.find((u) => u.name === 'Outsider');
  const other = (await A('/api/jobs')).data.jobs.find((j) => j.name === 'Oak Street');
  const mon = '2027-01-04', days = ['2027-01-04', '2027-01-05', '2027-01-06'];
  assert.equal((await B('/api/schedule', { method: 'POST', body: { jobId: job.id, userIds: [marco.id], dates: days } })).status, 403);
  assert.equal((await A('/api/schedule', { method: 'POST', body: { jobId: job.id, userIds: [marco.id], dates: days, start: '15:00', end: '07:00' } })).status, 400);
  assert.equal((await A('/api/schedule', { method: 'POST', body: { jobId: job.id, userIds: [], dates: days } })).status, 400);
  const p = await A('/api/schedule', { method: 'POST', body: { jobId: job.id, userIds: [marco.id, outsider.id], dates: days, start: '07:00', end: '15:30', note: 'Slab week' } });
  assert.equal(p.status, 201); assert.equal(p.data.shifts.length, 6);
  // Planning someone on a project gives them access to it.
  assert.equal((await C(`/api/jobs/${job.id}`)).status, 200);
  const o = await A('/api/schedule', { method: 'POST', body: { jobId: other.id, userIds: [marco.id], dates: ['2027-01-07'] } });
  assert.equal(o.status, 201);
  const range = `/api/schedule?from=${mon}&to=2027-01-10`;
  assert.equal((await A(range)).data.shifts.length, 7);
  const mine = (await B(range)).data.shifts;
  assert.equal(mine.length, 7, 'Marco sees his days and who works with him');
  const cs = (await C(range)).data.shifts;
  assert.ok(cs.every((x) => x.job.id === job.id), 'people only see the schedule of their own projects');
  assert.equal((await A('/api/schedule?from=2027-01-01&to=2027-06-01')).status, 400);
  // Re-planning the same person and day updates it instead of doubling it.
  await A('/api/schedule', { method: 'POST', body: { jobId: job.id, userIds: [marco.id], dates: ['2027-01-04'], start: '06:00', end: '14:00' } });
  const day1 = (await A(`/api/schedule?from=${mon}&to=${mon}`)).data.shifts.filter((x) => x.user.id === marco.id);
  assert.equal(day1.length, 1); assert.equal(day1[0].start, '06:00');
  const moved = await A(`/api/schedule/${day1[0].id}`, { method: 'PATCH', body: { note: 'Bring the laser level' } });
  assert.equal(moved.data.shift.note, 'Bring the laser level'); assert.equal(moved.data.shift.start, '06:00');
  const thu = (await A('/api/schedule?from=2027-01-07&to=2027-01-07')).data.shifts[0];
  assert.equal((await A(`/api/schedule/${day1[0].id}`, { method: 'PATCH', body: { jobId: other.id } })).status, 200);
  assert.equal((await A(`/api/schedule/${thu.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await A(`/api/schedule/${thu.id}`, { method: 'DELETE' })).status, 404);
  const cp = await A('/api/schedule/copy-week', { method: 'POST', body: { from: mon, to: '2027-01-11' } });
  assert.equal(cp.data.copied, 6);
  assert.equal((await A('/api/schedule/copy-week', { method: 'POST', body: { from: mon, to: '2027-01-11' } })).data.copied, 0, 'copying twice adds nothing');
  assert.equal((await A('/api/schedule?from=2027-01-11&to=2027-01-17')).data.shifts.length, 6);
});

test('translation: people pick a language, messages are translated once and cached', async () => {
  assert.equal((await B('/api/me', { method: 'PATCH', body: { language: 'xx' } })).status, 400);
  const me = await B('/api/me', { method: 'PATCH', body: { language: 'es', autoTranslate: true } });
  assert.equal(me.data.user.language, 'es'); assert.equal(me.data.user.autoTranslate, true);
  assert.equal((await B('/api/me')).data.user.language, 'es');
  const login = await client()('/api/auth/login', { method: 'POST', body: { email: 'marco@site.test', password: 'password2' } });
  assert.equal(login.data.user.language, 'es');
  const msgs = (await B(`/api/jobs/${job.id}/messages?limit=100`)).data.messages;
  const text = msgs.find((m) => m.kind === 'text'), sys = msgs.find((m) => m.kind === 'system');
  const t = await B(`/api/jobs/${job.id}/translate`, { method: 'POST', body: { ids: [text.id, sys.id, 999999], to: 'es' } });
  assert.equal(t.status, 200); assert.deepEqual(Object.keys(t.data.translations), [String(text.id)], 'system messages and other projects are skipped');
  assert.equal(t.data.translations[text.id].text, `[es] ${text.body}`);
  const oak = (await A('/api/jobs')).data.jobs.find((j) => j.name === 'Oak Street');
  assert.equal((await C(`/api/jobs/${oak.id}/translate`, { method: 'POST', body: { ids: [text.id], to: 'es' } })).status, 404);
  const rt = await A(`/api/jobs/${job.id}/translate-text`, { method: 'POST', body: { text: 'Poured the slab', to: 'fr' } });
  assert.equal(rt.data.text, '[fr] Poured the slab');
  await B('/api/me', { method: 'PATCH', body: { language: '', autoTranslate: false } });
});

test('integrations: read-only API keys, webhooks and CSV exports', async () => {
  assert.equal((await B('/api/admin/api-keys', { method: 'POST', body: { name: 'X' } })).status, 403);
  const k = await A('/api/admin/api-keys', { method: 'POST', body: { name: 'QuickBooks' } });
  assert.equal(k.status, 201); const key = k.data.key.secret; assert.match(key, /^gl_/);
  const withKey = (p, opts = {}) => fetch(base + p, { ...opts, headers: { Authorization: `Bearer ${key}`, ...(opts.headers || {}) } });
  const jobsRes = await withKey('/api/jobs'); assert.equal(jobsRes.status, 200); assert.equal((await jobsRes.json()).jobs.length, 2);
  assert.equal((await withKey(`/api/jobs/${job.id}/messages`)).status, 200);
  assert.equal((await withKey(`/api/jobs/${job.id}/reports`)).status, 200);
  assert.equal((await withKey('/api/schedule?from=2027-01-04&to=2027-01-10')).status, 200);
  assert.equal((await withKey('/api/orders')).status, 200);
  assert.equal((await withKey('/api/admin/users')).status, 403, 'keys only open routes meant for other apps');
  assert.equal((await withKey(`/api/jobs/${job.id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"body":"x"}' })).status, 403, 'keys cannot write');
  assert.equal((await fetch(`${base}/api/jobs`, { headers: { Authorization: 'Bearer gl_notarealkeynotarealkey00' } })).status, 401);
  const tsv = await withKey('/api/export/timesheet.csv?from=2027-01-01&to=2027-01-31');
  assert.equal(tsv.status, 200); assert.match(tsv.headers.get('content-type'), /text\/csv/);
  const lines = (await tsv.text()).replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines[0], 'Date,Person,Email,Project,Start,End,Planned hours,Note');
  assert.ok(lines.some((l) => /Marco/.test(l) && /8\.00/.test(l)), 'planned hours are worked out from start and end');
  const repCsv = new TextDecoder().decode((await A('/api/export/reports.csv')).bytes);
  assert.match(repCsv, /Added later/);
  assert.equal((await B('/api/export/reports.csv')).status, 403);
  const ord = new TextDecoder().decode((await A('/api/export/orders.csv')).bytes);
  assert.match(ord, /RB-04/); assert.match(ord, /,13\.00,40,520\.00/, 'line totals use the supply price');
  assert.match(new TextDecoder().decode((await A('/api/export/photos.csv')).bytes), /East edge/);
  const keys = (await A('/api/admin/api-keys')).data.keys;
  assert.equal(keys.length, 1); assert.equal(keys[0].secret, undefined, 'a key is shown only once');
  await A(`/api/admin/api-keys/${keys[0].id}`, { method: 'DELETE' });
  assert.equal((await withKey('/api/jobs')).status, 401, 'a deleted key stops working');

  assert.equal((await A('/api/admin/webhooks', { method: 'POST', body: { url: 'http://insecure.test/hook' } })).status, 400);
  assert.equal((await A('/api/admin/webhooks', { method: 'POST', body: { url: 'https://hooks.example.test/x', events: ['nope'] } })).status, 400);
  const h = await A('/api/admin/webhooks', { method: 'POST', body: { url: 'https://hooks.example.test/x', events: ['report.submitted', 'order.created'] } });
  assert.equal(h.status, 201); assert.deepEqual(h.data.webhook.events, ['report.submitted', 'order.created']); assert.match(h.data.webhook.secret, /^whsec_/);
  const t = await A(`/api/admin/webhooks/${h.data.webhook.id}/test`, { method: 'POST' });
  assert.equal(t.status, 200); assert.ok(t.data.error, 'an unreachable address is reported, not thrown');
  assert.ok((await A('/api/admin/webhooks')).data.webhooks[0].lastError);
  assert.equal((await A(`/api/admin/webhooks/${h.data.webhook.id}`, { method: 'PATCH', body: { active: false } })).data.webhook.active, false);
  assert.equal((await A(`/api/admin/webhooks/${h.data.webhook.id}`, { method: 'DELETE' })).status, 200);
});

test('projects have an exact location, check-ins and reports place people on the map', async () => {
  assert.equal((await B(`/api/jobs/${job.id}`, { method: 'PATCH', body: { lat: 40.7484, lng: -73.9857 } })).status, 403);
  assert.equal((await A(`/api/jobs/${job.id}`, { method: 'PATCH', body: { lat: 40.7484 } })).status, 400, 'both coordinates are needed');
  const p = await A(`/api/jobs/${job.id}`, { method: 'PATCH', body: { lat: 40.7484, lng: -73.9857, locationNote: 'Gate 3, park on 34th St' } });
  assert.equal(p.status, 200); assert.equal(p.data.job.lat, 40.7484); assert.equal(p.data.job.location_note, 'Gate 3, park on 34th St'); assert.equal(p.data.job.name, 'Riverside Medical');
  const made = await A('/api/jobs', { method: 'POST', body: { name: 'Harbor Lofts', address: '1 Pier Rd', lat: 40.70, lng: -74.01 } });
  assert.equal(made.data.job.lat, 40.70);
  const lb = await live(A, job.id);
  const ci = await B(`/api/jobs/${job.id}/checkins`, { method: 'POST', body: { kind: 'in', lat: 40.7485, lng: -73.9858, accuracy: 12 } });
  assert.equal(ci.status, 201); assert.ok(ci.data.checkin.distance < 50);
  assert.ok(await until(() => lb.inbox.find((e) => e.type === 'message' && e.message.body === 'Marco checked in on site.')));
  lb.ws.close();
  const far = await B(`/api/jobs/${job.id}/checkins`, { method: 'POST', body: { kind: 'out', lat: 40.76, lng: -73.98 } });
  assert.ok(far.data.checkin.distance > 1000);
  assert.equal((await B(`/api/jobs/${job.id}/checkins/me`)).data.last.kind, 'out');
  assert.equal((await C(`/api/jobs/${made.data.job.id}/checkins`, { method: 'POST', body: { kind: 'in' } })).status, 404);
  // A report saved with the phone's location shows on the admin map.
  const today = new Date().toISOString().slice(0, 10);
  await B(`/api/jobs/${job.id}/reports/${today}/mine`, { method: 'PUT', body: { workDone: '- Formwork', lat: 40.7483, lng: -73.9856 } });
  const m = (await A('/api/map')).data;
  assert.ok(m.projects.find((x) => x.name === 'Harbor Lofts' && x.lat === 40.70));
  assert.equal(m.projects.find((x) => x.id === job.id).checked_in_today, 1);
  assert.equal(m.checkins.length, 2); assert.ok(m.reports.some((r) => r.user_name === 'Marco'));
  const marco = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Marco');
  assert.equal((await A(`/api/map?userId=${marco.id}`)).data.photos.every((x) => x.user_id === marco.id), true);
  const mb = (await B('/api/map')).data;
  assert.equal(mb.checkins.length, 0, 'only admins see where people checked in'); assert.equal(mb.reports.length, 0);
  assert.ok(mb.projects.every((x) => x.id !== made.data.job.id), 'people only see their own projects');
});

test('suppliers have a location on the map and can have their own contacts', async () => {
  let list = (await A('/api/suppliers')).data.suppliers;
  assert.ok(list.length === 0 || list.every((x) => x.name), 'suppliers typed on supplies become supplier records');
  assert.equal((await B('/api/admin/suppliers', { method: 'POST', body: { name: 'X' } })).status, 403);
  const s = await A('/api/admin/suppliers', { method: 'POST', body: { name: 'Valley Supply', phone: '+1 555 0100', email: 'sales@valley.test', address: '9 Mill Rd', lat: 40.73, lng: -73.99 } });
  assert.equal(s.status, 201); const sup = s.data.supplier;
  assert.equal((await A('/api/admin/suppliers', { method: 'POST', body: { name: 'valley supply' } })).status, 409);
  const linked = await A(`/api/admin/supplies/${cement.id}`, { method: 'PATCH', body: { supplierId: sup.id } });
  assert.equal(linked.data.supply.supplier, 'Valley Supply'); assert.equal(linked.data.supply.supplierId, sup.id);
  const typed = await A(`/api/admin/supplies/${rebar.id}`, { method: 'PATCH', body: { supplier: 'Acme Steel' } });
  assert.ok(typed.data.supply.supplierId, 'typing a new supplier name creates the supplier');
  list = (await B('/api/suppliers')).data.suppliers;
  assert.ok(list.find((x) => x.name === 'Valley Supply').supplies >= 1);
  assert.ok((await B('/api/map')).data.suppliers.some((x) => x.name === 'Valley Supply'), 'crews see suppliers on the map');
  const renamed = await A(`/api/admin/suppliers/${sup.id}`, { method: 'PATCH', body: { ...sup, name: 'Valley Supply Co' } });
  assert.equal(renamed.data.supplier.name, 'Valley Supply Co');
  assert.equal((await A(`/api/supplies/${cement.id}`)).data.supply.supplier, 'Valley Supply Co');
  // Invite the supplier's salesperson: they get an account linked to the supplier.
  const inv = await A('/api/admin/invites', { method: 'POST', body: { name: 'Sal', email: 'sal@valley.test', supplierId: sup.id } });
  const tok = inv.data.link.split('#/invite/')[1];
  assert.equal((await S(`/api/invites/${tok}`)).data.invite.supplier, 'Valley Supply Co');
  const su = await S('/api/auth/signup', { method: 'POST', body: { email: 'sal@valley.test', name: 'Sal', password: 'password9', invite: tok } });
  assert.equal(su.status, 201); assert.equal((await S('/api/me')).data.user.supplierId, sup.id);
  assert.equal((await S('/api/jobs')).data.jobs.length, 0);
  // Orders can be viewed by person, project and supplier; the supplier sees approved orders for its own supplies.
  const byS = (await A(`/api/orders?supplierId=${sup.id}`)).data.orders;
  assert.ok(byS.length >= 1 && byS.every((o) => o.items.some((i) => i.supplierId === sup.id)));
  const marco = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Marco');
  assert.ok((await A(`/api/orders?userId=${marco.id}`)).data.orders.every((o) => o.user.id === marco.id));
  assert.ok((await A(`/api/orders?jobId=${job.id}`)).data.orders.every((o) => o.job.id === job.id));
  const salOrders = (await S('/api/orders')).data.orders;
  assert.ok(salOrders.length >= 1 && salOrders.every((o) => o.status === 'approved' && o.items.every((i) => i.supplierId === sup.id)), 'only their lines, only approved');
});

test('people can ask to join, and the admin approves with an invitation link', async () => {
  const R = client();
  assert.equal((await R('/api/access-requests', { method: 'POST', body: { name: 'Lea', email: 'bad' } })).status, 400);
  assert.equal((await R('/api/access-requests', { method: 'POST', body: { name: 'Lea', email: 'lea@site.test', phone: '+33 6 00 00 00 00', company: 'Lea Plumbing', message: 'Plumber on Riverside' } })).status, 201);
  assert.equal((await R('/api/access-requests', { method: 'POST', body: { name: 'Lea', email: 'lea@site.test' } })).status, 201, 'asking twice is fine');
  assert.equal((await R('/api/access-requests', { method: 'POST', body: { name: 'Ana', email: 'ana@site.test' } })).status, 201, 'same answer for an existing account');
  assert.equal((await B('/api/admin/access-requests')).status, 403);
  const reqs = (await A('/api/admin/access-requests')).data.requests;
  assert.equal(reqs.length, 1); assert.equal(reqs[0].company, 'Lea Plumbing');
  const ok = await A(`/api/admin/access-requests/${reqs[0].id}/approve`, { method: 'POST', body: { jobIds: [job.id] } });
  assert.equal(ok.status, 201); assert.match(ok.data.link, /#\/invite\//); assert.equal(ok.data.request.phone, '+33 6 00 00 00 00');
  assert.equal((await A(`/api/admin/access-requests/${reqs[0].id}/decline`, { method: 'POST' })).status, 409);
  const tok = ok.data.link.split('#/invite/')[1];
  const s = await R('/api/auth/signup', { method: 'POST', body: { email: 'lea@site.test', name: 'Lea', password: 'password7', invite: tok } });
  assert.equal(s.status, 201); assert.equal((await R('/api/jobs')).data.jobs[0].id, job.id);
  await R('/api/access-requests', { method: 'POST', body: { name: 'Spam', email: 'spam@x.test' } });
  const sp = (await A('/api/admin/access-requests')).data.requests[0];
  assert.equal((await A(`/api/admin/access-requests/${sp.id}/decline`, { method: 'POST' })).status, 200);
  assert.equal((await A('/api/admin/access-requests?status=declined')).data.requests.length, 1);
});

test('direct messages between people and with supplier contacts', async () => {
  const sal = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Sal');
  const marco = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Marco');
  const ana = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Ana');
  const cB = (await B('/api/contacts')).data.contacts;
  assert.ok(cB.some((c) => c.id === sal.id && c.supplier) && cB.some((c) => c.id === ana.id));
  const conv = await B('/api/conversations', { method: 'POST', body: { userId: sal.id } });
  assert.equal(conv.status, 201); const cid = conv.data.conversation.id;
  assert.equal((await B('/api/conversations', { method: 'POST', body: { userId: sal.id } })).data.conversation.id, cid, 'one conversation per pair');
  const ls = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/api/conversations/${cid}/live`, { headers: { cookie: S.cookie() } });
    const inbox = []; ws.onmessage = (e) => inbox.push(JSON.parse(e.data)); ws.onopen = () => resolve({ ws, inbox }); ws.onerror = () => reject(new Error('refused'));
  });
  const m = await B(`/api/conversations/${cid}/messages`, { method: 'POST', body: { body: 'Can you deliver 40 bags Tuesday?', clientId: 'dm-retry-000001' } });
  assert.equal(m.status, 201);
  assert.equal((await B(`/api/conversations/${cid}/messages`, { method: 'POST', body: { body: 'Can you deliver 40 bags Tuesday?', clientId: 'dm-retry-000001' } })).status, 200);
  assert.ok(await until(() => ls.inbox.find((e) => e.type === 'message' && /40 bags/.test(e.message.body))));
  ls.ws.close();
  assert.equal((await S('/api/conversations/unread')).data.unread, 1);
  const list = (await S('/api/conversations')).data.conversations;
  assert.equal(list[0].other.name, 'Marco'); assert.equal(list[0].unread, 1);
  await S(`/api/conversations/${cid}/read`, { method: 'POST', body: { lastId: m.data.message.id } });
  assert.equal((await S('/api/conversations/unread')).data.unread, 0);
  assert.equal((await S(`/api/conversations/${cid}/messages`, { method: 'POST', body: { body: 'Yes, 8am' } })).status, 201);
  assert.equal((await B(`/api/conversations/${cid}/messages`)).data.messages.length, 2);
  assert.equal((await C(`/api/conversations/${cid}/messages`)).status, 404, 'outsiders cannot read it');
  assert.equal((await S('/api/contacts')).data.contacts.some((c) => c.supplier), false, 'suppliers cannot message other suppliers');
  assert.ok(marco && ana);
});

test('tasks: admin creates and assigns, the crew updates status, reports show delays', async () => {
  const users = (await A('/api/admin/users')).data.users;
  const marco = users.find((u) => u.name === 'Marco');
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  // Only admins create tasks; the project's own people and outsiders cannot.
  assert.equal((await B(`/api/jobs/${job.id}/tasks`, { method: 'POST', body: { title: 'Nope' } })).status, 403);
  assert.equal((await S(`/api/jobs/${job.id}/tasks`)).status, 404);
  assert.equal((await A(`/api/jobs/${job.id}/tasks`, { method: 'POST', body: { title: ' ' } })).status, 400);
  assert.equal((await A(`/api/jobs/${job.id}/tasks`, { method: 'POST', body: { title: 'X', dueDate: '2026-13-45' } })).status, 400);
  assert.equal((await A(`/api/jobs/${job.id}/tasks`, { method: 'POST', body: { title: 'X', status: 'halfway' } })).status, 400);
  assert.equal((await A(`/api/jobs/${job.id}/tasks`, { method: 'POST', body: { title: 'X', assigneeId: 999999 } })).status, 400, 'assignees must be on the project');
  const t = await A(`/api/jobs/${job.id}/tasks`, { method: 'POST', body: { title: 'Pour the east slab', details: 'Level 3, cure 48h', location: 'East half', assigneeId: marco.id, dueDate: yesterday, status: 'todo' } });
  assert.equal(t.status, 201, JSON.stringify(t.data));
  const task = t.data.task;
  assert.equal(task.assignee.id, marco.id); assert.equal(task.status, 'todo'); assert.equal(task.dueDate, yesterday);
  const msgs = (await B(`/api/jobs/${job.id}/messages?limit=3`)).data.messages;
  assert.match(msgs.at(-1).body, /added the task "Pour the east slab", assigned to Marco/);
  // The assignee moves it along, but can't rewrite the task itself.
  assert.equal((await B(`/api/tasks/${task.id}`, { method: 'PATCH', body: { status: 'in_progress' } })).data.task.status, 'in_progress');
  assert.equal((await B(`/api/tasks/${task.id}`, { method: 'PATCH', body: { title: 'X' } })).status, 403);
  assert.equal((await S(`/api/tasks/${task.id}`, { method: 'PATCH', body: { status: 'done' } })).status, 404);
  assert.equal((await A(`/api/tasks/${task.id}`, { method: 'PATCH', body: { status: 'nope' } })).status, 400);
  // Filters: by status and by person.
  assert.equal((await B(`/api/jobs/${job.id}/tasks?status=in_progress`)).data.tasks.length, 1);
  assert.equal((await B(`/api/jobs/${job.id}/tasks?mine=1`)).data.tasks.length, 1);
  assert.equal((await S(`/api/jobs/${job.id}/tasks`)).status, 404);
  const fin = await B(`/api/tasks/${task.id}`, { method: 'PATCH', body: { status: 'done' } });
  assert.equal(fin.data.task.status, 'done'); assert.ok(fin.data.task.completedAt);
  // A second task, overdue on purpose: it shows up in the reports as late.
  const late = (await A(`/api/jobs/${job.id}/tasks`, { method: 'POST', body: { title: 'Late framing', assigneeId: marco.id, dueDate: yesterday } })).data.task;
  const rep = (await A('/api/admin/reports')).data;
  assert.equal(rep.totals.tasks, 2); assert.equal(rep.totals.tasks_done, 1); assert.equal(rep.totals.tasks_overdue, 1);
  const bp = rep.tasks_by_project.find((p) => p.id === job.id);
  assert.equal(bp.total, 2); assert.equal(bp.done, 1); assert.equal(bp.overdue, 1);
  const person = rep.tasks_people.find((p) => p.name === 'Marco');
  assert.equal(person.assigned, 2); assert.equal(person.overdue, 1);
  const csvText = new TextDecoder().decode((await A('/api/export/tasks.csv')).bytes);
  assert.match(csvText, /Pour the east slab/); assert.match(csvText, /Days late/);
  assert.match(csvText, new RegExp(`${yesterday},1,`), 'the overdue task shows one day late');
  assert.equal((await B('/api/export/tasks.csv')).status, 403);
  // Admin edits and reassigns; deletion is the admin's too.
  const ed = await A(`/api/tasks/${task.id}`, { method: 'PATCH', body: { dueDate: tomorrow, location: 'West half', details: 'Cure 72h' } });
  assert.equal(ed.data.task.dueDate, tomorrow); assert.equal(ed.data.task.location, 'West half');
  const moved = await A(`/api/tasks/${late.id}`, { method: 'PATCH', body: { assigneeId: null } });
  assert.equal(moved.data.task.assignee, null);
  assert.equal((await B(`/api/tasks/${late.id}`, { method: 'DELETE' })).status, 403);
  assert.equal((await A(`/api/tasks/${late.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await A(`/api/tasks/${late.id}`, { method: 'DELETE' })).status, 404);
});

test('suppliers can be imported from a CSV template', async () => {
  assert.equal((await B('/api/admin/suppliers/import', { method: 'POST', body: { csv: 'name\nX' } })).status, 403);
  assert.equal((await A('/api/admin/suppliers/import', { method: 'POST', body: { csv: '' } })).status, 400);
  assert.equal((await A('/api/admin/suppliers/import', { method: 'POST', body: { csv: 'contact\nJane' } })).status, 400, 'a name column is required');
  const csv = 'Name;Contact;Phone;Email;Website;Address;Notes\nNorthside Electrical;Jane Doe;+1 555 0100;sales@northside.test;northside.test;9 Mill Rd;Delivers Tuesdays\nAcme Steel;John Roe;+1 555 0111;not-an-email;acme.test;4 Foundry Ln;\n;No Name;;;;;\nNorthside Electrical;Jane D.;+1 555 0100;sales@northside.test;northside.test;9 Mill Rd;Twice in the file\n';
  const imp = await A('/api/admin/suppliers/import', { method: 'POST', body: { csv } });
  assert.equal(imp.status, 200, JSON.stringify(imp.data));
  assert.equal(imp.data.created, 1); assert.equal(imp.data.updated, 0);
  assert.deepEqual(imp.data.errors.map((e) => e.row), [3, 4, 5]);
  const vs = (await A('/api/suppliers?all=1')).data.suppliers.find((x) => x.name === 'Northside Electrical');
  assert.equal(vs.contactName, 'Jane Doe'); assert.equal(vs.website, 'https://northside.test'); assert.equal(vs.address, '9 Mill Rd');
  // Importing again updates the same supplier instead of doubling it.
  const again = await A('/api/admin/suppliers/import', { method: 'POST', body: { csv: 'name,contact\nNorthside Electrical,Jane D. Roe\n' } });
  assert.equal(again.data.created, 0); assert.equal(again.data.updated, 1);
  assert.equal((await A('/api/suppliers?all=1')).data.suppliers.find((x) => x.name === 'Northside Electrical').contactName, 'Jane D. Roe');
  // Columns left out of the file (or left empty) keep what the supplier already had.
  const kept = (await A('/api/suppliers?all=1')).data.suppliers.find((x) => x.name === 'Northside Electrical');
  assert.equal(kept.phone, '+1 555 0100'); assert.equal(kept.address, '9 Mill Rd'); assert.equal(kept.email, 'sales@northside.test');
});

test('chat: conversations know their shared projects for the chat page filters', async () => {
  const ana = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Ana');
  const marco = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Marco');
  const conv = await A('/api/conversations', { method: 'POST', body: { userId: marco.id } });
  assert.equal(conv.status, 201);
  const mine = (await A('/api/conversations')).data.conversations.find((x) => x.other.id === marco.id);
  assert.ok(Array.isArray(mine.projects), 'the conversation lists projects');
  assert.ok(mine.projects.some((p) => p.name === 'Riverside Medical'));
  const theirs = (await B('/api/conversations')).data.conversations.find((x) => x.other.id === ana.id);
  assert.ok(theirs.projects.some((p) => p.name === 'Oak Street'), 'projects both people are on');
  const sal = (await A('/api/admin/users')).data.users.find((u) => u.name === 'Sal');
  const salConv = (await B('/api/conversations')).data.conversations.find((x) => x.other.id === sal.id);
  assert.ok(salConv, 'Marco talks with the supplier contact');
  assert.deepEqual(salConv.projects, [], 'a supplier contact shares no projects');
});

test('sign-in is rate limited after repeated failures', async () => {
  const D = client(); let last;
  for (let i = 0; i < 11; i++) last = await D('/api/auth/login', { method: 'POST', body: { email: 'marco@site.test', password: 'nope-nope' } });
  assert.equal(last.status, 429);
});

test('app shell is served for non-API paths', async () => {
  const r = await fetch(`${base}/`); assert.equal(r.status, 200); assert.match(await r.text(), /<title>Groundline<\/title>/);
  assert.equal((await fetch(`${base}/vendor/leaflet/leaflet.js`)).status, 200);
  for (const f of ['/sw.js', '/js/pwa.js', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png']) assert.equal((await fetch(base + f)).status, 200, f);
  const mf = await (await fetch(`${base}/manifest.webmanifest`)).json();
  assert.equal(mf.display, 'standalone'); assert.ok(mf.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});
