// "Ask for access": anyone can request an account from the sign-in screen. An admin approves it under People.
(() => {
'use strict';
const { $, esc, api, screen } = window.GL;

function renderRequest() {
  screen(null, 'Groundline');
  const view = $('#view');
  view.innerHTML = `<div class="auth"><h2>Ask for access</h2><p>Tell us who you are. An admin will check your request and send you a link to create your account.</p>
    <form id="rqf" novalidate>
      <label class="f" for="rqn">Your name</label><input class="in" id="rqn" autocomplete="name" required maxlength="80">
      <label class="f" for="rqe">Email</label><input class="in" id="rqe" type="email" autocomplete="email" inputmode="email" required maxlength="200">
      <label class="f" for="rqp">Mobile phone (optional, to get the link on WhatsApp)</label><input class="in" id="rqp" type="tel" autocomplete="tel" maxlength="40">
      <label class="f" for="rqc">Company (optional)</label><input class="in" id="rqc" autocomplete="organization" maxlength="120">
      <label class="f" for="rqm">Which project or team are you with? (optional)</label><textarea class="in" id="rqm" maxlength="1000" placeholder="Electrician with Volt Co on Riverside Medical"></textarea>
      <div class="err" id="rqerr" role="alert"></div><button class="btn" type="submit">Send request</button>
    </form><a class="link" href="#/signin">I already have an account</a></div>`;
  $('#rqf').onsubmit = async (e) => {
    e.preventDefault(); const b = $('#rqf .btn'); b.disabled = true; $('#rqerr').textContent = '';
    try {
      await api('/api/access-requests', { method: 'POST', body: { name: $('#rqn').value, email: $('#rqe').value, phone: $('#rqp').value, company: $('#rqc').value, message: $('#rqm').value } });
      const email = $('#rqe').value;
      view.innerHTML = `<div class="auth"><h2>Request sent</h2><p>Thanks. When an admin approves it, you'll get a link to create your account${email ? ` for ${esc(email)}` : ''}.</p><a class="btn alt" href="#/signin">Back to sign in</a></div>`;
    } catch (er) { $('#rqerr').textContent = er.message; b.disabled = false; }
  };
  $('#rqn').focus();
}
GL.addRoute(/^#\/request$/, renderRequest, { public: true });
})();
