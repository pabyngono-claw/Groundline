// Events pushed to webhooks (Zapier, Make, n8n, or any software with a webhook URL).
// Body: { event, sentAt, data }. Header X-Groundline-Signature: sha256=<HMAC-SHA256 of the body with the webhook's secret>.
export const EVENTS = ['message.created', 'photo.created', 'report.submitted', 'order.created', 'order.decided', 'task.created', 'task.updated', 'shift.created', 'checkin.created'];

async function sign(secret, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function deliver(env, hook, event, data) {
  const body = JSON.stringify({ event, sentAt: new Date().toISOString(), data });
  let status = 0, error = '';
  try {
    const r = await fetch(hook.url, {
      method: 'POST', body, signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Groundline-Webhook/1', 'X-Groundline-Event': event, 'X-Groundline-Signature': `sha256=${await sign(hook.secret, body)}` },
    });
    status = r.status; if (!r.ok) error = `The other app answered ${r.status}.`;
  } catch (e) { error = e && e.name === 'TimeoutError' ? 'The other app took more than 10 seconds to answer.' : "Couldn't reach the URL."; }
  await env.DB.prepare('UPDATE webhooks SET last_at = ?, last_status = ?, last_error = ? WHERE id = ?').bind(new Date().toISOString(), status, error, hook.id).run();
  return { status, error };
}

// Fire-and-forget: never slows down or breaks the request that caused the event.
export function emit(env, ctx, event, data) {
  ctx.waitUntil((async () => {
    const { results } = await env.DB.prepare('SELECT id, url, events, secret FROM webhooks WHERE active = 1').all();
    const hooks = results.filter((h) => { const ev = JSON.parse(h.events || '[]'); return ev.includes('*') || ev.includes(event); });
    await Promise.all(hooks.map((h) => deliver(env, h, event, data)));
  })().catch((e) => console.error('webhook', e)));
}
