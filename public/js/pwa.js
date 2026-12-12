// Installable app, offline banner, and the "Install Groundline" card on the projects screen.
(() => {
'use strict';
const { $, sheet, hooks } = window.GL;

// Updates: look for a new version whenever the app is opened or brought back to the front,
// and reload once as soon as the new version has taken over, so nobody is left on an old copy.
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.value;
    if (typing) return; // don't lose what someone is typing: the new version loads next time
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
    const check = () => { if (navigator.onLine) reg.update().catch(() => {}); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60 * 1000);
  }).catch(() => {});
}
hooks.signout.push(() => {
  navigator.serviceWorker?.controller?.postMessage({ type: 'signout' });
  caches?.delete('gl-api'); caches?.delete('gl-img');
});

// ---------- offline banner ----------
const bar = document.createElement('div');
bar.className = 'offline'; bar.setAttribute('role', 'status'); bar.hidden = true;
$('#app').insertBefore(bar, $('#view'));
async function updateBar() {
  const n = await GL.outboxCount().catch(() => 0);
  if (navigator.onLine && !n) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.textContent = navigator.onLine
    ? `Sending ${n} waiting item${n === 1 ? '' : 's'}`
    : `No signal. You can keep working${n ? `: ${n} item${n === 1 ? '' : 's'} will send when you are back online` : ' with what was last loaded'}.`;
}
addEventListener('online', updateBar); addEventListener('offline', updateBar);
hooks.outbox.push(updateBar);
setTimeout(updateBar, 500);

// ---------- install ----------
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let deferred = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; const c = $('#installcard'); if (c) c.hidden = false; });
addEventListener('appinstalled', () => { deferred = null; $('#installcard')?.remove(); });

function installHelp() {
  sheet(ios ? `<h2>Add Groundline to your home screen</h2>
    <ol class="steps"><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button (the square with an arrow pointing up).</li>
    <li>Scroll down and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. Groundline now opens from its own icon, full screen.</li></ol>`
    : `<h2>Install Groundline</h2>
    <ol class="steps"><li>Open this page in <b>Chrome</b>.</li><li>Tap the <b>⋮</b> menu at the top right.</li>
    <li>Tap <b>Install app</b> or <b>Add to Home screen</b>.</li><li>Groundline now opens from its own icon, full screen.</li></ol>`);
}
hooks.projects.push((root) => {
  if (standalone() || localStorage.getItem('gl-install-dismissed') || !root) return;
  const card = document.createElement('div');
  card.className = 'card install'; card.id = 'installcard';
  card.hidden = !(deferred || ios || /android/i.test(navigator.userAgent));
  card.innerHTML = `<img src="/icon-192.png" alt="" width="44" height="44"><div><b>Put Groundline on your phone</b><p class="muted" style="margin:2px 0 0">Opens from its own icon and keeps working with weak signal.</p>
    <div class="row2" style="margin-top:8px"><button class="btn sm" id="inst">Install</button><button class="btn sm ghost" id="instx">Not now</button></div></div>`;
  root.prepend(card);
  $('#inst', card).onclick = async () => {
    if (deferred) { deferred.prompt(); const r = await deferred.userChoice.catch(() => null); deferred = null; if (r && r.outcome === 'accepted') card.remove(); }
    else installHelp();
  };
  $('#instx', card).onclick = () => { localStorage.setItem('gl-install-dismissed', '1'); card.remove(); };
});
})();
