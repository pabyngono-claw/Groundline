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

const A = client(), B = client(), C = client();
let job;

test('sign up, sign in and session', async () => {
  assert.equal((await A('/api/me')).status, 401);
  assert.equal((await A('/api/auth/signup', { method: 'POST', body: { email: 'x', name: 'A', password: 'password1' } })).status, 400);
  assert.equal((await A('/api/auth/signup', { method: 'POST', body: { email: 'ana@site.test', name: 'Ana', password: 'short' } })).status, 400);
  const r = await A('/api/auth/signup', { method: 'POST', body: { email: 'ana@site.test', name: 'Ana', password: 'password1' } });
  assert.equal(r.status, 201); assert.equal(r.data.user.name, 'Ana'); assert.equal(r.data.user.pw_hash, undefined);
  assert.equal((await A('/api/auth/signup', { method: 'POST', body: { email: 'ANA@site.test', name: 'Ana2', password: 'password1' } })).status, 409);
  assert.equal((await A('/api/me')).data.user.email, 'ana@site.test');
  assert.equal((await B('/api/auth/login', { method: 'POST', body: { email: 'ana@site.test', password: 'wrongpass' } })).status, 401);
  assert.equal((await B('/api/auth/login', { method: 'POST', body: { email: 'ana@site.test', password: 'password1' } })).status, 200);
  await B('/api/auth/logout', { method: 'POST' });
  await B('/api/auth/signup', { method: 'POST', body: { email: 'marco@site.test', name: 'Marco', password: 'password2' } });
  await C('/api/auth/signup', { method: 'POST', body: { email: 'out@site.test', name: 'Outsider', password: 'password3' } });
  const forged = await fetch(`${base}/api/me`, { headers: { cookie: 'gl_session=' + A.cookie().split('=')[1].slice(0, -2) + 'xx' } });
  assert.equal(forged.status, 401);
});

test('create and join jobs, members only', async () => {
  assert.equal((await A('/api/jobs', { method: 'POST', body: { name: '' } })).status, 400);
  const r = await A('/api/jobs', { method: 'POST', body: { name: 'Riverside Medical', address: '12 River Rd' } });
  assert.equal(r.status, 201); job = r.data.job; assert.match(job.invite_code, /^[A-Z0-9]{6}$/);
  assert.equal((await B(`/api/jobs/${job.id}`)).status, 404);
  assert.equal((await B('/api/jobs/join', { method: 'POST', body: { code: 'NOPE00' } })).status, 404);
  assert.equal((await B('/api/jobs/join', { method: 'POST', body: { code: job.invite_code.toLowerCase() } })).status, 200);
  const d = (await B(`/api/jobs/${job.id}`)).data;
  assert.equal(d.members.length, 2); assert.equal(d.role, 'member');
  assert.equal((await B('/api/jobs')).data.jobs.length, 1);
  assert.equal((await C('/api/jobs')).data.jobs.length, 0);
  const sys = (await A(`/api/jobs/${job.id}/messages`)).data.messages.at(-1);
  assert.equal(sys.kind, 'system'); assert.equal(sys.body, 'Marco joined the job.');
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

test('sign-in is rate limited after repeated failures', async () => {
  const D = client(); let last;
  for (let i = 0; i < 11; i++) last = await D('/api/auth/login', { method: 'POST', body: { email: 'marco@site.test', password: 'nope-nope' } });
  assert.equal(last.status, 429);
});

test('app shell is served for non-API paths', async () => {
  const r = await fetch(`${base}/`); assert.equal(r.status, 200); assert.match(await r.text(), /<title>Groundline<\/title>/);
  assert.equal((await fetch(`${base}/vendor/leaflet/leaflet.js`)).status, 200);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
});
