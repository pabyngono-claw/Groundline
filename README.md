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
| Voice reports, AI drafting, translation | Workers AI (Whisper large v3 turbo, Llama 3.3 70B) |

## What works

**Accounts and people**
- The first account created becomes the admin. After that, sign-up is by invitation only.
- Admins create invitation links (optionally for a specific email, as admin, and straight into chosen projects) and share them by WhatsApp, email or copy and paste. Links work once and expire after 14 days, and can be cancelled.
- Admins add and remove people on projects, assign roles (member or admin, straight from the People page), and turn accounts off.
- Anyone can ask for access from the sign-in screen ("New here? Ask for access"). Admins see the requests under More > People, approve them into chosen projects (which creates an invitation to share) or decline them.

**Projects**
- Live chat: messages are saved in D1 and pushed over a WebSocket, with typing and catch-up after a reconnect.
- Photos with their location, from the photo's GPS data or the phone, and a photo map.
- Only people on a project (and admins) can open it.
- Each project has a location picked on a map (address search, "where I am now", or a dragged pin) and a site access note. The project's Info panel shows a small map and a Directions button.
- Check in and check out on site: the phone's position is saved with the distance from the project, and a note is posted in the chat.
- Tasks: admins create them (name, description, location, due date) and assign them to someone on the crew. The crew keeps the status up to date (to do, in progress, done), each step is posted in the project chat, and late tasks are flagged.

**Supplies and orders**
- Admins add supplies with a name, reference, details, category, unit, supplier, price and up to 8 images, or import a CSV list (matched on reference, so re-importing updates). A catalog template is on the Supplies page.
- Suppliers can be imported from a CSV too, matched on name (a template is on the Suppliers page).
- People on a project search supplies by name or reference, or by photo: Workers AI describes the photo and the words are matched against the catalog and the descriptions of supply images.
- People on a project order supplies. Admins approve or reject (with a reason). Each step is posted in the project chat.

**Phone app and offline**
- Installable from the browser on iPhone (Safari > Share > Add to Home Screen) and Android (Chrome > Install app), with its own icon, full screen. The projects screen offers to install it.
- A service worker keeps the app and the last-loaded projects, chats and photos on the phone, so it opens with no signal.
- Messages and photos are saved on the phone first, then sent. With no signal they wait (marked "Waiting for signal") and go out automatically when the phone is back online. Each carries a `clientId`, so a retried send is stored once.

**Daily reports, voice and AI**
- Each person files one daily report per project per day: weather, crew, work done, problems, safety, deliveries, tomorrow's plan, notes.
- Speak it: the phone records, Workers AI Whisper (`@cf/openai/whisper-large-v3-turbo`) turns speech into text, and Llama 3.3 sorts the words into the report's sections without inventing anything. Where recording isn't possible, the browser's own dictation is used.
- AI drafting: one tap drafts the day's report from that day's chat, photo captions and supply orders.
- Weather fills from the phone's location (Open-Meteo). Drafts are private; submitting posts a note in the chat. Reports can be shared, printed or saved as PDF, and are saved on the phone when there is no signal.

**Map**
- The Map screen shows projects, site photos, suppliers and, for admins, each person's check-ins and daily reports (their interventions). Pick a project, a person or a supplier and the map shows exactly that selection, together with the period filter. Each project also keeps its Photo map tab.

**Suppliers**
- Suppliers have their own records (contact, phone, email, website, location, notes), are shown on the map and linked to supplies. Admins can invite a supplier's staff, who then see only Messages and the approved orders for their own supplies.

**Messages**
- One-to-one chat between people, and with supplier contacts, live over WebSocket, with unread counts. The chat page lists conversations by project (project chats on top, direct messages below) and can be filtered by project and by person.

**Crew schedule**
- Admins plan people on projects by day (several people and days at once, with times and a note), see who isn't planned or is double-booked, copy last week, and send the week by WhatsApp. Planning someone on a project adds them to it.
- The calendar has day, week, month and year views: tap any day in the month or year grid to open and plan it.
- Everyone else gets "My week": their projects, times, address and who they work with.

**Translation**
- Each person picks their language in Settings. Chat messages translate with a tap, or automatically; daily reports translate too. Llama 3.3 translates, keeping trade terms, numbers and references; each message is translated once per language and cached.

**Connections to other software (admins, under Reports > Exports and connections)**
- CSV downloads for a date range: daily reports, a timesheet from the schedule with planned hours, site photos with locations and links, supply orders with prices and line totals, and tasks with status and delay.
- Webhooks: Groundline posts an event to any https address (Zapier, Make, n8n...) when a message, photo, daily report, order, task, decision or schedule change happens, signed with HMAC-SHA256 (`X-Groundline-Signature`).
- Read-only API keys (`Authorization: Bearer gl_...`) for projects, chat, photos, reports, schedule, orders, tasks and the CSV exports. The full list is on that screen.

**Reports (admins)**
- Totals, plus tables of people, projects, supplies, orders by month, and tasks by project and by person (status, in progress, done and late), each downloadable as CSV.

## Run it on your computer

Needs Node.js 20 or newer.

```
npm install
echo "JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" > .dev.vars
npm run db:migrate:local
npm run dev                # http://localhost:8787
npm test                   # starts a local Worker and runs the API tests (Workers AI is replaced by canned answers locally)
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
- `src/reports.js`: daily reports, voice to text, AI sorting and drafting. `src/ai.js`: Workers AI helpers.
- `src/tasks.js`: tasks on a project (create, assign, status).
- `src/locations.js`: check-ins and the combined map. `src/suppliers.js`: suppliers. `src/direct.js`: one-to-one messages.
- `src/map.js`: photos of all projects for the map. `src/schedule.js`: crew schedule. `src/translate.js`: languages and translation.
- `src/integrations.js`: API keys, webhooks, CSV exports. `src/events.js`: webhook delivery.
- `src/core.js`, `src/http.js`: shared helpers.
- `src/auth.js`: password hashing and session tokens (Web Crypto).
- `src/room.js`: the `JobRoom` Durable Object for live updates.
- `migrations/`: D1 schema.
- `public/`: the mobile web app (plain JavaScript, no build step). `app.js` is the core; feature scripts in `public/js/` plug in through `window.GL` (routes, bottom-bar items, project tabs). `sw.js` is the service worker. Leaflet is vendored in `public/vendor/leaflet`.
- `test/`: tests and sample photos.

## Not built yet

Email sending from the app (invites open your own email app for now), plans with pins, push notifications, the WhatsApp and SMS bridge, budgets, ready-made connectors for specific software (other than through webhooks and the API), billing and App Store / Google Play apps (the web app installs to the home screen instead).

Map tiles come from OpenStreetMap and address search from Nominatim, which are fine for testing. Switch to a paid tile provider (MapTiler or Mapbox) before real use.
