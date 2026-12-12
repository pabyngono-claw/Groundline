// Daily site reports: speak the report, let AI sort it into sections or draft it from the day's chat, edit, submit.
(() => {
'use strict';
const { $, $h, esc, api, toast, sheet, go, time } = window.GL;

const FIELDS = [
  ['weather', 'Weather', 'Dry, 12°C, light wind', 1], ['crewCount', 'Number of workers', '6', 0],
  ['crew', 'Crew and subcontractors on site', '- Our framing crew (4)\n- Electrician from Volt Co (2)', 3],
  ['workDone', 'Work done today', '- Poured level 3 slab, east half', 5], ['issues', 'Problems or delays', '- Pump truck arrived 1 hour late', 3],
  ['safety', 'Safety', '- Toolbox talk on working at height', 2], ['deliveries', 'Deliveries and equipment', '- 40 bars rebar #4 delivered', 3],
  ['nextSteps', 'Plan for tomorrow', '- Strip formwork, west half', 3], ['notes', 'Other notes', '', 2],
];
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayBounds = (date) => { const a = new Date(`${date}T00:00:00`), b = new Date(a); b.setDate(b.getDate() + 1); return [a.toISOString(), b.toISOString()]; };
const fmtDay = (date) => new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

// ---------- reports saved while offline ----------
const PENDING = 'gl-pending-reports';
const pending = () => { try { return JSON.parse(localStorage.getItem(PENDING)) || {}; } catch { return {}; } };
const setPending = (p) => localStorage.setItem(PENDING, JSON.stringify(p));
async function saveReport(jobId, date, body) {
  const key = `${jobId}|${date}`;
  try {
    const r = await api(`/api/jobs/${jobId}/reports/${date}/mine`, { method: 'PUT', body });
    const p = pending(); delete p[key]; setPending(p);
    return r.report;
  } catch (e) {
    if (!/No connection/.test(e.message)) throw e;
    const p = pending(); p[key] = body; setPending(p);
    return null;
  }
}
async function flushReports() {
  for (const [key, body] of Object.entries(pending())) {
    const [jobId, date] = key.split('|');
    try { await saveReport(jobId, date, body); toast('A report saved offline has been sent'); }
    catch (e) { if (/No connection/.test(e.message)) return; const p = pending(); delete p[key]; setPending(p); toast(`Report not sent: ${e.message}`); }
  }
}
addEventListener('online', flushReports);
setTimeout(() => { if (navigator.onLine && GL.me()) flushReports(); }, 3000);

// ---------- project tab: list ----------
async function renderList(cur) {
  const pane = $('#pane'); if (!pane) return;
  const today = localDate();
  pane.innerHTML = `<div class="pad"><a class="btn" href="#/project/${cur.id}/report/${today}" style="margin:0 0 14px">Today's report</a>
    <div class="row2" style="margin-bottom:14px"><input class="in" type="date" id="rdate" max="${today}" aria-label="Report for another day"><button class="btn sm alt" id="rgo">Open that day</button></div>
    <div id="rlist"><p class="empty">Loading reports</p></div></div>`;
  $('#rgo').onclick = () => { const d = $('#rdate').value; if (d) go(`#/project/${cur.id}/report/${d}`); else $('#rdate').focus(); };
  try {
    const { reports } = await api(`/api/jobs/${cur.id}/reports`);
    const box = $('#rlist'); if (!box) return;
    const waiting = Object.keys(pending()).filter((k) => k.startsWith(`${cur.id}|`));
    box.innerHTML = (waiting.length ? `<p class="muted">${waiting.length} report${waiting.length > 1 ? 's' : ''} saved on this phone, waiting for signal.</p>` : '')
      + (reports.length ? reports.map((r) => `<button class="card rep" data-rid="${r.id}"><div class="row"><b>${esc(fmtDay(r.date))}</b><span class="pill ${r.status === 'submitted' ? 'approved' : 'pending'}">${r.status === 'submitted' ? 'Submitted' : 'Draft'}</span></div>
        <div class="muted">${esc(r.user.name)}${r.crewCount != null ? ` · ${r.crewCount} on site` : ''}${r.weather ? ` · ${esc(r.weather)}` : ''}</div>
        <p class="clip">${esc(r.workDone || r.issues || r.notes)}</p></button>`).join('')
      : '<p class="empty">No daily reports yet. Tap "Today\'s report" and speak what happened on site.</p>');
    box.onclick = (e) => { const c = e.target.closest('[data-rid]'); if (!c) return; const r = reports.find((x) => x.id === Number(c.dataset.rid)); if (GL.me() && r.user.id === GL.me().id) go(`#/project/${cur.id}/report/${r.date}`); else viewReport(r); };
  } catch (e) { $h('#rlist').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
GL.addTab('daily', 'Daily reports', renderList, 1);

function reportText(r) {
  return [`Daily report: ${r.jobName}`, fmtDay(r.date), `By ${r.user.name}`, '']
    .concat(FIELDS.filter(([k]) => r[k] !== '' && r[k] != null).map(([k, label]) => `${label}:\n${r[k]}\n`)).join('\n');
}
function viewReport(r) {
  const s = sheet(`<div class="printable"><h2>${esc(fmtDay(r.date))}</h2><p class="muted">${esc(r.jobName)} · ${esc(r.user.name)} · ${r.status === 'submitted' ? `submitted ${esc(time(r.submittedAt))}` : 'draft'}</p>
    ${FIELDS.filter(([k]) => r[k] !== '' && r[k] != null).map(([k, label]) => `<div class="sec">${label}</div><p class="pre">${esc(r[k])}</p>`).join('') || '<p class="muted">This report is empty.</p>'}</div>
    <div class="row2"><button class="btn alt" type="button" id="rprint">Print or save as PDF</button><button class="btn ghost" type="button" id="rshare">Share</button></div>
    ${GL.myLang ? `<button class="btn ghost" type="button" id="rtr">Translate into ${esc(GL.languageName(GL.myLang()))}</button><div id="rtrout"></div>` : ''}`);
  const tb = $('#rtr', s);
  if (tb) tb.onclick = async () => {
    tb.disabled = true; tb.textContent = 'Translating';
    try {
      const t = await api(`/api/jobs/${r.jobId}/translate-text`, { method: 'POST', body: { text: reportText(r), to: GL.myLang() } });
      $('#rtrout', s).innerHTML = `<div class="card"><div class="sec" style="margin-top:0">${t.source === GL.myLang() ? 'Already in your language' : 'Translation'}</div><p class="pre">${esc(t.text)}</p></div>`;
      tb.remove();
    } catch (e) { toast(e.message); tb.disabled = false; tb.textContent = `Translate into ${GL.languageName(GL.myLang())}`; }
  };
  $('#rprint', s).onclick = () => { document.body.classList.add('printing'); print(); document.body.classList.remove('printing'); };
  $('#rshare', s).onclick = async () => {
    const text = reportText(r);
    if (navigator.share) { try { await navigator.share({ title: `Daily report ${r.date}`, text }); } catch { /* closed */ } } else GL.copy(text);
  };
}

// ---------- editor ----------
let recorder = null;
async function renderEditor(jobId, date) {
  jobId = Number(jobId);
  let job, report;
  GL.screen(null, 'Daily report');
  const view = $('#view');
  view.innerHTML = '<div class="pad"><p class="empty">Loading</p></div>';
  try {
    [job, report] = await Promise.all([api(`/api/jobs/${jobId}`).then((d) => d.job), api(`/api/jobs/${jobId}/reports/${date}/mine`).then((d) => d.report)]);
  } catch (e) { view.innerHTML = `<div class="pad err">${esc(e.message)}</div>`; return; }
  const offline = pending()[`${jobId}|${date}`];
  const r = offline ? { ...report, ...offline } : report || {};
  $('#top').innerHTML = `<a class="ib" href="#/project/${jobId}/daily" aria-label="Back to the project" style="display:grid;place-items:center;text-decoration:none">&#8592;</a><h1>${esc(fmtDay(date))}<span class="sub">${esc(job.name)}${report?.status === 'submitted' ? ' · submitted' : report ? ' · draft' : ''}</span></h1>`;
  view.innerHTML = `<div class="pad">
    <div class="card voice"><button class="mic" id="mic" type="button" aria-label="Speak your report"><svg width="34" height="34" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1a7 7 0 0 0 6-6.9z"/></svg></button>
      <div><b id="vt">Speak your report</b><p class="muted" id="vs" style="margin:2px 0 0">Tap the microphone and say what happened today: who was on site, the work done, problems, deliveries, tomorrow's plan. Groundline fills in the report for you.</p></div></div>
    <button class="btn ghost" id="draft" type="button" style="margin:0 0 6px">Draft it from today's chat and photos</button>
    <details class="said"><summary>What you said</summary><textarea class="in" id="transcript" maxlength="20000" placeholder="Your words appear here after recording. You can also type here and tap Sort into the report.">${esc(r.transcript || '')}</textarea>
      <button class="btn sm alt" id="sort" type="button" style="margin-top:8px">Sort into the report</button></details>
    <form id="rf" novalidate>
      ${FIELDS.map(([k, label, ph, rows]) => `<label class="f" for="r-${k}">${label}</label>${k === 'crewCount' ? `<input class="in" id="r-${k}" inputmode="numeric" pattern="[0-9]*" value="${r[k] ?? ''}" placeholder="${esc(ph)}" style="max-width:140px">`
        : k === 'weather' ? `<div class="bar" style="margin:0"><input class="in" id="r-${k}" maxlength="200" value="${esc(r[k] || '')}" placeholder="${esc(ph)}"><button class="btn sm ghost" type="button" id="wx">Fill</button></div>`
        : `<textarea class="in" id="r-${k}" rows="${rows}" maxlength="4000" placeholder="${esc(ph)}">${esc(r[k] || '')}</textarea>`}`).join('')}
      <div class="sec">Photos from this day</div><div class="imgs" id="rph"><span class="muted">Loading</span></div>
      <div class="err" role="alert" id="rerr"></div>
      <div class="row2"><button class="btn ghost" type="button" id="rsave">Save draft</button><button class="btn" type="submit">${report?.status === 'submitted' ? 'Save changes' : 'Submit report'}</button></div>
      ${report?.status === 'draft' ? '<button class="link" type="button" id="rdel">Delete this draft</button>' : ''}
    </form></div>`;

  const val = () => Object.fromEntries(FIELDS.map(([k]) => [k, $(`#r-${k}`).value]));
  const fill = (f) => { for (const [k] of FIELDS) if (f[k] != null && $(`#r-${k}`)) $(`#r-${k}`).value = f[k]; };
  // Where the phone is, so the admin's map can show where the report was filed.
  let pos = null; GL.devicePosition().then((p) => { pos = p; });
  const body = (submit) => ({ ...val(), transcript: $('#transcript').value, submit, ...(pos ? { lat: pos.latitude, lng: pos.longitude } : {}) });
  const status = (t, s) => { $h('#vt').textContent = t; $h('#vs').textContent = s; };

  const save = async (submit) => {
    $h('#rerr').textContent = '';
    try {
      const saved = await saveReport(jobId, date, body(submit));
      if (!saved) { toast('No signal. The report is saved on this phone and will send when you are back online.'); go(`#/project/${jobId}/daily`); return; }
      toast(submit ? 'Report submitted' : 'Draft saved');
      if (submit) go(`#/project/${jobId}/daily`);
    } catch (e) { $h('#rerr').textContent = e.message; }
  };
  $('#rf').onsubmit = (e) => { e.preventDefault(); save(true); };
  $('#rsave').onclick = () => save(false);
  const del = $('#rdel'); if (del) del.onclick = async () => { try { await api(`/api/jobs/${jobId}/reports/${date}/mine`, { method: 'DELETE' }); toast('Draft deleted'); go(`#/project/${jobId}/daily`); } catch (e) { toast(e.message); } };

  async function sortIn() {
    const transcript = $('#transcript').value.trim(); if (!transcript) return;
    status('Filling in your report', 'Sorting what you said into the sections below.');
    try {
      const { fields } = await api(`/api/jobs/${jobId}/reports/structure`, { method: 'POST', body: { transcript, current: val() } });
      fill(fields); status('Report filled in', 'Check each section, fix anything, then submit. Tap the microphone again to add more.');
    } catch (e) {
      if (!$('#r-workDone').value.trim()) $('#r-workDone').value = transcript;
      status('Speak your report', `${e.message} Your words were put under "Work done today".`);
    }
  }
  $('#sort').onclick = sortIn;

  $('#draft').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true; status('Drafting your report', "Reading the day's chat, photos and orders.");
    const [from, to] = dayBounds(date);
    try {
      const r2 = await api(`/api/jobs/${jobId}/reports/draft`, { method: 'POST', body: { from, to, current: val(), transcript: $('#transcript').value } });
      fill(r2.fields);
      status('Draft ready', `Written from ${r2.sources.messages} message${r2.sources.messages === 1 ? '' : 's'}, ${r2.sources.photos} photo${r2.sources.photos === 1 ? '' : 's'} and ${r2.sources.orders} order${r2.sources.orders === 1 ? '' : 's'}. Check it before you submit.`);
    } catch (er) { status('Speak your report', er.message); } finally { b.disabled = false; }
  };

  $('#wx').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const w = await weatherNow(); if (w) $('#r-weather').value = w; else toast('Turn on location to fill in the weather.'); }
    catch { toast("Couldn't get the weather. Type it instead."); } finally { b.disabled = false; }
  };

  $('#mic').onclick = () => (recorder ? recorder.stop() : startRecording(async (blob, live) => {
    if (live) { appendTranscript(live); return sortIn(); }
    status('Turning your words into text', 'This takes a few seconds.');
    const fd = new FormData(); fd.append('audio', blob, `report.${blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'}`);
    try { const { text } = await api(`/api/jobs/${jobId}/reports/transcribe`, { method: 'POST', body: fd }); appendTranscript(text); await sortIn(); }
    catch (er) { status('Speak your report', /No connection/.test(er.message) ? 'Turning speech into text needs signal. Use the microphone on your keyboard to dictate into the boxes instead.' : er.message); }
  }, status));
  const appendTranscript = (t) => { const ta = $('#transcript'); ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + t; $('details.said').open = true; };

  api(`/api/jobs/${jobId}/photos`).then(({ photos }) => {
    const mine = photos.filter((p) => localDate(new Date(p.created_at)) === date);
    $h('#rph').innerHTML = mine.length ? mine.map((p) => `<figure><img src="${esc(p.url)}" alt="Site photo by ${esc(p.user_name)}" data-full="${esc(p.url)}" loading="lazy"></figure>`).join('') : '<span class="muted">No photos posted in the chat this day.</span>';
  }).catch(() => { $h('#rph').innerHTML = ''; });
}
GL.addRoute(/^#\/project\/(\d+)\/report\/(\d{4}-\d{2}-\d{2})$/, renderEditor);

// Record with the phone's microphone. Sends the audio to the server for speech to text.
// Where recording isn't available, falls back to the browser's own live dictation.
async function startRecording(done, status) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
    if (!SR) return status('Speak your report', 'This browser cannot record. Use the microphone on your keyboard to dictate into the boxes.');
    return liveDictation(SR, done, status);
  }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch { return status('Microphone blocked', 'Allow Groundline to use the microphone in your browser settings, then try again.'); }
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined);
  const chunks = [], started = Date.now();
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const tick = setInterval(() => { const s = Math.floor((Date.now() - started) / 1000); status(`Recording ${Math.floor(s / 60)}:${pad(s % 60)}`, 'Tap the microphone again when you are done.'); if (s >= 600) rec.stop(); }, 500);
  rec.onstop = () => {
    clearInterval(tick); stream.getTracks().forEach((t) => t.stop()); recorder = null; $('#mic')?.classList.remove('on');
    if (!$('#mic')) return; // left the screen
    done(new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' }));
  };
  rec.start(1000); recorder = rec; $('#mic').classList.add('on');
  status('Recording 0:00', 'Tap the microphone again when you are done.');
}
function liveDictation(SR, done, status) {
  const sr = new SR(); sr.continuous = true; sr.interimResults = false; sr.lang = navigator.language || 'en-US';
  let text = '';
  sr.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) text += e.results[i][0].transcript + ' '; };
  sr.onend = () => { recorder = null; $('#mic')?.classList.remove('on'); if (text.trim()) done(null, text.trim()); else status('Speak your report', "We didn't catch any words. Try again."); };
  sr.onerror = () => {};
  recorder = { stop: () => sr.stop() }; $('#mic').classList.add('on'); sr.start();
  status('Listening', 'Tap the microphone again when you are done.');
}
window.addEventListener('hashchange', () => { if (recorder && !/\/report\//.test(location.hash)) recorder.stop(); });

// Current weather where the phone is, from Open-Meteo (free, no key).
const WX = { 0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail' };
async function weatherNow() {
  const pos = await GL.devicePosition(); if (!pos) return null;
  const us = /^en-US$/i.test(navigator.language);
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${pos.latitude.toFixed(3)}&longitude=${pos.longitude.toFixed(3)}&current=temperature_2m,weather_code,wind_speed_10m,precipitation${us ? '&temperature_unit=fahrenheit&wind_speed_unit=mph' : ''}`;
  const c = (await (await fetch(u)).json()).current;
  return `${WX[c.weather_code] || 'Weather'}, ${Math.round(c.temperature_2m)}°${us ? 'F' : 'C'}, wind ${Math.round(c.wind_speed_10m)} ${us ? 'mph' : 'km/h'}${c.precipitation > 0 ? `, ${c.precipitation} mm rain` : ''}`;
}
})();
