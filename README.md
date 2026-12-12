# Groundline

The job site app for crews, foremen and subcontractors: projects with live chat and located photos, a supplies catalog, supply orders with admin approval, and admin reports.

It runs on Cloudflare:

| Part | Cloudflare product |
|---|---|
| App and API | Workers, with the app files served as static assets |
| Database | D1 |
| Photos | R2 |
| Live chat | One Durable Object per project, holding the project's WebSockets |
| Search by photo | Workers AI (vision model describes the photo) |

## What works

**Accounts and people**
- The first account created becomes the admin. After that, sign-up is by invitation only.
- Admins create invitation links (optionally for a specific email, as admin, and straight into chosen projects) and share them by WhatsApp, email or copy and paste. Links work once and expire after 14 days, and can be cancelled.
- Admins add and remove people on projects, make other admins, and turn accounts off.

**Projects**
- Live chat: messages are saved in D1 and pushed over a WebSocket, with typing and catch-up after a reconnect.
- Photos with their location, from the photo's GPS data or the phone, and a photo map.
- Only people on a project (and admins) can open it.

**Supplies and orders**
- Admins add supplies with a name, reference, details, category, unit, supplier, price and up to 8 images, or import a CSV list (matched on reference, so re-importing updates).
- People on a project search supplies by name or reference, or by photo: Workers AI describes the photo and the words are matched against the catalog and the descriptions of supply images.
- People on a project order supplies. Admins approve or reject (with a reason). Each step is posted in the project chat.

**Phone app and offline**
- Installable from the browser on iPhone (Safari > Share > Add to Home Screen) and Android (Chrome > Install app), with its own icon, full screen. The projects screen offers to install it.
- A service worker keeps the app and the last-loaded projects, chats and photos on the phone, so it opens with no signal.
- Messages and photos are saved on the phone first, then sent. With no signal they wait (marked "Waiting for signal") and go out automatically when the phone is back online. Each carries a `clientId`, so a retried send is stored once.

**Reports (admins)**
- Totals, plus tables of people, projects, supplies and orders by month, each downloadable as CSV.

## Run it on your computer

Needs Node.js 20 or newer.

```
npm install
echo "JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" > .dev.vars
npm run db:migrate:local
npm run dev                # http://localhost:8787
npm test                   # starts a local Worker and runs the API tests (search by photo is off locally)
```

## Deploy

Pushing to `main` runs `.github/workflows/deploy.yml`. It needs two repository secrets, set in GitHub under Settings > Secrets and variables > Actions:

- `CLOUDFLARE_ACCOUNT_ID`: shown on the right of your Cloudflare dashboard's Workers page.
- `CLOUDFLARE_API_TOKEN`: create it under My Profile > API Tokens > Create Token, from the "Edit Cloudflare Workers" template, and add the permission Account > D1 > Edit.

On the first run the workflow creates the `groundline` D1 database, the `groundline-photos` R2 bucket and a random `JWT_SECRET`, then applies migrations and deploys. The app is then live at `https://groundline.<your-subdomain>.workers.dev`. Add a custom domain from the Worker's settings in the dashboard.

## Layout

- `src/worker.js`: entry point, sign-in, projects, chat and site photos.
- `src/admin.js`: invitations, people, project members, reports.
- `src/supplies.js`: supplies catalog, CSV import, search by text and photo.
- `src/orders.js`: orders and approvals.
- `src/core.js`, `src/http.js`: shared helpers.
- `src/auth.js`: password hashing and session tokens (Web Crypto).
- `src/room.js`: the `JobRoom` Durable Object for live updates.
- `migrations/`: D1 schema.
- `public/`: the mobile web app (plain JavaScript, no build step). `app.js` is the core; feature scripts in `public/js/` plug in through `window.GL` (routes, bottom-bar items, project tabs). `sw.js` is the service worker. Leaflet is vendored in `public/vendor/leaflet`.
- `test/`: tests and sample photos.

## Not built yet

Email sending from the app (invites open your own email app for now), tasks, plans with pins, push notifications, translation, voice reports, the WhatsApp and SMS bridge, budgets, integrations, billing and native apps.

Map tiles come from OpenStreetMap, which is fine for testing. Switch to a paid tile provider (MapTiler or Mapbox) before real use.
