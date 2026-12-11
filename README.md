# Groundline

The job site app for crews, foremen and subcontractors. This is the core app: sign-in, jobs, live job chat, and photos stored with their locations.

It runs on Cloudflare:

| Part | Cloudflare product |
|---|---|
| App and API | Workers, with the app files served as static assets |
| Database | D1 |
| Photos | R2 |
| Live chat | One Durable Object per job, holding the job's WebSockets |

## What works

- Create an account and sign in (PBKDF2-hashed passwords, signed session cookie).
- Create a job and get a 6-character invite code, or join a job with a code.
- Live job chat: messages are sent over HTTP, saved in D1, and pushed to everyone on the job over a WebSocket. Shows when someone is typing and fills any gap after a reconnect.
- Photos in the chat. The location comes from the photo's GPS data, or from the phone's location when the photo has none.
- A photo map per job.
- Only members of a job can read its messages, photos and live feed.

## Run it on your computer

Needs Node.js 20 or newer.

```
npm install
echo "JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" > .dev.vars
npm run db:migrate:local
npm run dev                # http://localhost:8787
npm test                   # starts a local Worker and runs the API and live-chat tests
```

## Deploy

Pushing to `main` runs `.github/workflows/deploy.yml`. It needs two repository secrets, set in GitHub under Settings > Secrets and variables > Actions:

- `CLOUDFLARE_ACCOUNT_ID`: shown on the right of your Cloudflare dashboard's Workers page.
- `CLOUDFLARE_API_TOKEN`: create it under My Profile > API Tokens > Create Token, from the "Edit Cloudflare Workers" template, and add the permission Account > D1 > Edit.

On the first run the workflow creates the `groundline` D1 database, the `groundline-photos` R2 bucket and a random `JWT_SECRET`, then applies migrations and deploys. The app is then live at `https://groundline.<your-subdomain>.workers.dev`. Add a custom domain from the Worker's settings in the dashboard.

## Layout

- `src/worker.js`: API routes, sign-in, uploads.
- `src/auth.js`: password hashing and session tokens (Web Crypto).
- `src/room.js`: the `JobRoom` Durable Object for live updates.
- `migrations/`: D1 schema.
- `public/`: the mobile web app (plain JavaScript, installable from the browser). Leaflet is vendored in `public/vendor/leaflet`.
- `test/`: tests and sample photos.

## Not built yet

Tasks, plans with pins, offline capture, push notifications, translation, voice reports, the WhatsApp and SMS bridge, budgets, integrations, billing and native apps.

Map tiles come from OpenStreetMap, which is fine for testing. Switch to a paid tile provider (MapTiler or Mapbox) before real use.
