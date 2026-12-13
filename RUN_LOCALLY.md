# Running Groundline locally

Groundline is a Cloudflare Workers app (D1 database, R2 photos, Durable
Objects for live chat, optional Workers AI for voice reports, translation
and photo search). It runs fully locally with `wrangler dev`.

## Requirements

- Node.js 20 or newer (tested on Node 24)

## First-time setup

```bash
npm install
echo "JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" > .dev.vars
npm run db:migrate:local
```

## Run the app

There are two ways to start the dev server.

### A. Recommended: local-only config (no Cloudflare account needed)

The default `wrangler.jsonc` binds Workers AI in **remote** mode, which
makes `wrangler dev` try to open a remote proxy session to Cloudflare and
fail with *"set a CLOUDFLARE_API_TOKEN environment variable"* when you
have no token. This repo ships a local config that drops only the AI
binding:

```bash
npx wrangler dev -c wrangler.local.jsonc --port 8787
```

Then open <http://localhost:8787>.

- Everything works offline against local D1 + R2.
- AI-only features (voice reports, translation, search-by-photo) return a
  503 *"not switched on for this server yet"* — this is by design; they
  need a real Cloudflare account with the AI binding.
- The first account you create becomes the admin. After that, sign-up is
  by invitation only (create invite links under More > People).

### B. With a Cloudflare API token (full AI features)

Set the token, then run the default config:

```bash
export CLOUDFLARE_API_TOKEN=...
npm run dev    # uses wrangler.jsonc, AI runs against Cloudflare
```

## Run the tests

```bash
npm test
```

The test runner (`test/run.js`) starts its own local Worker on port 8799
with a fresh temporary database, drops the AI binding, and stubs the AI
calls with canned answers. Expected: **all tests pass**.

## Deploy to Cloudflare

See the main `README.md` — pushing to `main` runs `.github/workflows/deploy.yml`,
which needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository
secrets. The workflow creates the D1 database, the R2 bucket, the
`JWT_SECRET`, applies migrations and deploys.

## Layout

- `src/` — the Worker API (routes register into a shared table).
- `migrations/` — the D1 schema.
- `public/` — the mobile web app (plain JavaScript, no build step).
- `test/` — the API tests and sample photos.
- `wrangler.local.jsonc` — local dev config without the AI binding.
- `wrangler.jsonc` — production config (used by `npm run dev` with a token,
  and by deploy).
