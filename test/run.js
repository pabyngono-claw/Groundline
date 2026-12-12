// Starts a local Worker (wrangler dev, fresh local D1/R2/Durable Objects), runs the tests against it, then stops it.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Tests use a copy of the config without the Workers AI binding, which only works against Cloudflare's servers.
const cfg = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'));
delete cfg.ai; delete cfg.$schema;
writeFileSync('wrangler.test.json', JSON.stringify(cfg, null, 2));

const persist = mkdtempSync(join(tmpdir(), 'groundline-test-'));
const port = process.env.TEST_PORT || '8799';
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' };
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const mig = spawnSync(npx, ['wrangler', 'd1', 'migrations', 'apply', 'groundline', '--local', '-c', 'wrangler.test.json', '--persist-to', persist], { env, encoding: 'utf8' });
if (mig.status !== 0) { console.error(mig.stdout, mig.stderr); process.exit(1); }

const dev = spawn(npx, ['wrangler', 'dev', '-c', 'wrangler.test.json', '--port', port, '--persist-to', persist, '--var', 'JWT_SECRET:test-secret-0123456789abcdef0123456789abcdef', '--var', 'TEST_FAKE_AI:1', '--show-interactive-dev-session=false'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });
const stop = () => {
  // Stop wrangler and the workerd process it started.
  try { if (process.platform === 'win32') dev.kill(); else process.kill(-dev.pid, 'SIGTERM'); } catch { /* already stopped */ } rmSync(persist, { recursive: true, force: true }); rmSync('wrangler.test.json', { force: true }); };

const base = `http://localhost:${port}`;
let ready = false;
for (let i = 0; i < 120 && !ready; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try { ready = (await fetch(`${base}/api/me`)).status === 401; } catch { /* not up yet */ }
}
if (!ready) { console.error('wrangler dev did not start:\n' + log); stop(); process.exit(1); }

const t = spawnSync(process.execPath, ['--test', '--test-timeout=20000', 'test/api.test.js'], { env: { ...env, BASE: base }, stdio: 'inherit' });
if (t.status !== 0 && process.env.SHOW_LOG) console.error(log);
stop();
process.exit(t.status ?? 1);
