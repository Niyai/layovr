# Layovr

Close-proximity delivery for bounded places (events, airports, malls). A QR code
is the address: buyers scan, order from any stall, pay with Flutterwave, and a
runner walks the order to their spot. First run: Moonshot, Oct 28–29, 2026.

## Layout

```
apps/web         Buyer, ops, runner, admin and menu-capture screens (TanStack Start, React 19, Tailwind v4)
apps/api         HTTP API, payments, live updates (Hono on Node, Postgres)
packages/shared  Types, pricing/fee rules and demo seed shared by both
```

## Run it locally

Needs Node 22.12+ (https://nodejs.org). Nothing else: the API uses an embedded
Postgres (PGlite) stored in `apps/api/.data/` when `DATABASE_URL` is unset.

```sh
npm install
npm run dev          # API on :8787, web on http://localhost:8080
```

The first start creates the schema and loads demo data. Open `/s/B0-EXH1-1` (a
spot's QR link) on a phone-sized window and `/staff` in another browser
profile. Phones on the same Wi-Fi can use the "Network" URL Vite prints.

**Scanning on a phone.** Phone browsers only allow the camera on `https://` (or
`localhost`), so on the Wi-Fi address the live scanners stay off. Either:

- run `npm run dev:https` (makes a self-signed certificate with openssl for this
  computer's addresses, in `.certs/`), open the `https://<your-ip>:8080` address it
  prints on the phone and accept the warning once; or
- use **Scan a photo instead** under any scanner: it reads a photo with the same
  barcode reader and works on plain http.

Test codes to scan: in the dashboard, Seating tab → Tickets, tap a ticket number to
show its barcode as a QR code (scan it in `/seat?event=MOONSHOT`), and the Seating
tab's signs and the Venue plan print view have spot and sign QR codes for `/scan`.

Staff sign in at `/staff` with the event code **MOONSHOT** and a PIN:

| PIN  | Who   | Role              | Lands on        |
| ---- | ----- | ----------------- | --------------- |
| 1111 | Ada   | admin             | /admin          |
| 2222 | Tunde | dispatch          | /ops            |
| 3333 | Kemi  | runner            | /runner         |
| 4444 | Bayo  | runner            | /runner         |
| 5555 | Chidi | runner (🔑 access) | /runner         |
| 6666 | Ife   | capture           | /admin/capture  |
| 7777 | Musa  | vendor (Zobo cart) | /stall         |

Seated events: open `/seat?event=MOONSHOT` and type (or scan) a demo ticket: **MOON-0001**
(Ada, Block C, in the "Moonshot crew" friend group with MOON-0002 and MOON-0003, whose
seat change waits on `/seats`) or **MOON-0004**. About 240 more test tickets are numbered
`MS-100001` onwards. Admin (1111) and dispatch (2222) handle requests at `/seats`.

Partner dashboard (`/dashboard/login`, local demo accounts, password `layovr-demo`):
`planner@demo.layovr.app` (owns MOONSHOT) and `ops@demo.layovr.app` (Layovr operator).
Developers: `/developers` (API reference, MCP set-up), `/api/openapi.json`, `/api/docs`, MCP at `/api/mcp`.

Useful commands:

```sh
npm test             # API end-to-end tests (in-memory Postgres)
npm run typecheck
npm run db:reset     # wipe the local database and reseed
```

Configuration lives in `.env` at the repo root; see `.env.example`.
Without `FLW_SECRET_KEY`, checkout runs in demo mode (no money moves).

## How it fits together

- The browser only talks to the web origin; Vite forwards `/api/*` to the API,
  so staff cookies and live updates need no CORS.
- `GET /api/snapshot` returns everything a screen may see, scoped by who is
  asking: buyers get the catalogue plus their own orders (by unguessable id);
  dispatch gets the venue's orders and purchases; runners get their own orders.
- `GET /api/stream` (server-sent events) says "something changed"; every
  screen refetches. That is the realtime ops board and buyer tracking.
- Every write is a POST to the API, which owns all rules: re-pricing the basket,
  the service fee, the status lifecycle (`apps/api/src/services/orders.ts`,
  one `transition()` that writes `order_events`), restricted-zone runners,
  "buy at every stall before On the way", PIN hand-off and refunds.
- An order becomes **Paid** only after the server verifies the transaction
  with Flutterwave (webhook `POST /api/flw/webhook`, and the buyer's redirect).
  Both paths are idempotent on `payments.tx_ref`.
- Staff sign in with a PIN (scrypt-hashed, rate-limited) and get a signed
  httpOnly cookie. PINs, hashes and staff phones never reach buyers.
- Photos (menus, receipts, floor plans) are compressed in the browser and
  stored in the `uploads` table, served from `/api/uploads/:id`.

- Partners (event planners, venues, platforms) sign up, create events, edit
  the venue plan visually, invite vendors, add staff and publish:
  [docs/PARTNERS.md](docs/PARTNERS.md). Venue library research:
  [docs/LAGOS-VENUES.md](docs/LAGOS-VENUES.md).
- The same is available headless: partner API keys, an OpenAPI 3.1 document
  generated from the route registry (`apps/api/src/http.ts`, `openapi.ts`),
  and an MCP server (`apps/api/src/mcp/`) whose tools wrap the same services.
- Venues are mapped with the `layovr-plan/1` standard (levels, sections,
  areas, QR spots, entrances): see [docs/PLAN-STANDARD.md](docs/PLAN-STANDARD.md)
  and [docs/templates/](docs/templates/). The Moonshot / National Theatre plan
  is `packages/shared/src/plans/moonshot.ts`.
- Buyers can say where they are without scanning (tap the map or "Use my
  location"), and runners share their location while on an order. Services
  shortlist: [docs/THIRD-PARTY-SERVICES.md](docs/THIRD-PARTY-SERVICES.md).
- "Raise your phone": when the runner taps "I'm in the area", buyer and runner
  phones show the same colour, unique within that area.

Schema: `apps/api/src/db/migrations/`. What's next (headless API, MCP,
hardware): [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md).

## Deploy (Hostinger web hosting + Supabase)

Production runs as **one Node process** (`scripts/serve.mjs`): the website and the
API together, `/api/*` to the API and everything else to the website. That fits
hosts that run a single Node app, such as Hostinger's Premium/Business web hosting.
The database is Postgres elsewhere (a free Supabase project works).

```sh
npm run build:prod   # website build as a request handler (NITRO_PRESET=node-middleware)
npm run start:prod   # node scripts/serve.mjs, on $PORT
```

**Hostinger** (hPanel → Websites → Add website → Node.js web app → import the GitHub repo):

| Setting | Value |
| --- | --- |
| Framework | Other |
| Root directory | `./` |
| Node version | 22.x |
| Package manager | npm |
| Build command | `npm run build:prod` |
| Entry file | `scripts/serve.mjs` |
| Auto-deployment | on (every push to `main` redeploys) |

**Environment variables** (Hostinger → the app → Environment variables):

| Name | Value |
| --- | --- |
| `DATABASE_URL` | Supabase → Connect → **Session pooler** URI (IPv4; port 5432) |
| `SESSION_SECRET` | `openssl rand -hex 32` |
| `PUBLIC_APP_URL` | `https://tendant.tech` |
| `SHOW_DEMO_PINS` | `true` while the site is staging with demo data; remove for a real launch |
| `SEED_ON_EMPTY` | leave unset for staging (loads the demo); `false` for a real launch |
| `GEO_USER_AGENT` | `Tendant/0.1 (https://tendant.tech)` |
| `FLW_SECRET_KEY`, `FLW_SECRET_HASH` | Flutterwave keys; without them checkout runs in demo mode |
| `VITE_GOOGLE_MAPS_API_KEY`, `VITE_GOOGLE_MAPS_MAP_ID` | optional; build-time, so redeploy after changing |

`NODE_ENV` is set to production by `scripts/serve.mjs`; don't set it on Hostinger
(the build needs the dev tools it would skip). Hostinger stops any request after
120 s, so live-update streams end themselves after 100 s and browsers reconnect.

**Domain** (bought at Namecheap): in Hostinger, connect `tendant.tech` to the app
and note the IP it gives; in Namecheap → Domain List → Manage → Advanced DNS, set an
`A` record for `@` to that IP and a `CNAME` for `www` to `tendant.tech`. HTTPS is
issued by Hostinger once DNS points there (minutes to a few hours).

## Not built yet

SMS/WhatsApp order links, QR print PDF export beyond `/admin/print`, service
time slots, unpaid-order expiry, and a production build/deploy setup (next step).
