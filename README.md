# BlockShare 🏢

Borrow and lend everyday things with the neighbours in your housing block, e.g. a Singapore HDB block. It's like a marketplace, but nothing is sold: residents list items they're happy to lend, browse what neighbours offer, request dates, and track each loan from handover to return.

- **Blocks by postal code.** Sign up with your block's 6-digit postal code. The first resident names the block, and everyone else with the same postal code joins it. **Each block holds at most 10 residents.**
- **Block-private.** You only ever see items, people and loans from your own block.
- **Listings.** Each listing has a title, description, category, condition, maximum loan length and one photo (JPG/PNG/WebP, up to 5 MB). You can pause a listing or delete it. Deleting is a *soft delete*: the listing and its photo disappear and pending requests are cancelled, but past loans, messages and ratings are kept, so a bad rating can't be erased by removing the item.
- **Loan flow:** `pending → approved → borrowed (handed over) → returned`. The lender can decline, either side can cancel, and the borrower can change dates while the request is pending.
  - Due dates are enforced. A loan shows as **overdue** once its return date has passed, measured in Singapore time.
  - Overlapping bookings are rejected.
- **Messaging.** Each request has its own chat thread for arranging handover.
- **Ratings.** After a return, lender and borrower rate each other 1–5★. Ratings appear on profiles.
- **Accounts.** Email + password login. Passwords are hashed with scrypt, and sessions use an httpOnly cookie.

## Quick start

Requires **Node.js 22.5+**, which has the built-in `node:sqlite`.

```bash
npm install
npm run dev
```

Open http://localhost:5173. On first run, the app creates the database at `data/blockshare.db` and loads demo data.

**Demo logins.** All use the password `neighbour123`. These are test accounts only.

| Email | Who |
|---|---|
| `aisha@blockshare.test` | Blk 123 Ang Mo Kio. Has an overdue loan, a pending request and an upcoming borrow |
| `ben@blockshare.test` | Same block. Is the borrower on the overdue drill |
| `priya@`, `marcus@`, `meiling@blockshare.test` | Same block |
| `daniel@blockshare.test` | Blk 456 Toa Payoh. A different block, so he sees none of the above |

Seed dates are relative to today, so there is always one overdue loan and one upcoming loan.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API on :3001 (auto-restarts on change) plus the Vite dev server on :5173, which proxies `/api` and `/uploads` |
| `npm test` | API test suite (`node:test` + supertest, in-memory DB) |
| `npm run seed` | **Wipes** the local database and uploads, then re-seeds the demo data |
| `npm run build` | Builds the React front end into `dist/` |
| `npm start` | Builds, then serves the API and front end from one process (`PORT`, default 3001) |

Environment variables (all optional):

- `API_PORT`: API port in dev.
- `PORT`: Vite port in dev, or the single server's port when `NODE_ENV=production`.
- `DB_PATH` and `UPLOADS_DIR`: where data is stored.
- `SEED=0`: skips auto-seeding an empty database.
- `HOST`: the API bind address (`0.0.0.0` on Render).
- `CORS_ORIGIN`: comma-separated front-end origins allowed to call the API cross-site.
- Build-time only: `VITE_API_BASE` (the API URL for a front end hosted elsewhere), `VITE_BASE` (the path prefix, e.g. `/blockshare/`) and `VITE_SHOW_DEMO=1`.

There are no secrets to configure.

## Project layout

```
server/
  app.js     Express app and every API route (createApp() is exported for tests)
  db.js      SQLite schema (node:sqlite), foreign keys with ON DELETE CASCADE
  seed.js    Demo data (photos copied from seed/photos into uploads/)
  index.js   Entry point: open DB, auto-seed if empty, listen
  util.js    Validation, password hashing, Singapore-date helpers
client/src/  React 19 front end (hash routing, no UI framework)
test/        API tests
```

## API

Every route except auth, `GET /api/meta` and `GET /api/blocks/:postal` needs the session cookie.

Error codes:

- **401**: not logged in.
- **403**: not your record.
- **404**: the record doesn't exist, **or** it belongs to another block or someone else's loan.
- **409**: the action conflicts with the record's state, e.g. an illegal status change, an active loan, a full block, overlapping dates or a duplicate.

| Resource | Create | Read | Update | Delete |
|---|---|---|---|---|
| Users / profile | `POST /api/auth/signup` | `GET /api/me`, `GET /api/users`, `GET /api/users/:id` | `PATCH /api/me` (incl. password) | `DELETE /api/me` (blocked while loans are active) |
| Items | `POST /api/items` (multipart, `photo`) | `GET /api/items?q=&category=&owner=me&available=1`, `GET /api/items/:id` | `PATCH /api/items/:id` (owner) | `DELETE /api/items/:id` (owner, no active loan; soft delete) |
| Requests / loans | `POST /api/requests` | `GET /api/requests?role=incoming\|outgoing`, `GET /api/requests/:id` | `PATCH /api/requests/:id` (`status`, or dates while pending) | `DELETE /api/requests/:id` (pending, declined or cancelled only) |
| Messages | `POST /api/requests/:id/messages` | `GET /api/requests/:id/messages` | `PATCH /api/messages/:id` (sender) | `DELETE /api/messages/:id` (sender) |
| Ratings | `POST /api/requests/:id/rating` (after return) | shown in `GET /api/users/:id` and on the request | `PATCH /api/ratings/:id` | `DELETE /api/ratings/:id` |

Auth: `POST /api/auth/login`, `POST /api/auth/logout`.

## Deployment: GitHub Pages + Render

GitHub Pages only serves static files, so the app is split in two:

- **Front end:** https://keithfykai.github.io/blockshare/, built by `.github/workflows/pages.yml` on every push to `main`.
- **API + SQLite:** a Render web service defined in `render.yaml`.

Because the front end and API are on different sites, the browser sends the login token as an `Authorization: Bearer` header. Cookies would be blocked cross-site by Safari and others. The API only accepts cross-site calls from the origins listed in `CORS_ORIGIN`.

One-time setup:

1. In Render, choose **New → Blueprint**, pick this repo, and apply. Note the service URL, e.g. `https://blockshare-api.onrender.com`.
2. In GitHub, go to **Settings → Secrets and variables → Actions → Variables** and set `API_BASE_URL` to that URL. It isn't secret.
3. Re-run the **Deploy front end to GitHub Pages** workflow, or push to `main`.

Limits of Render's free plan:

- The service sleeps after about 15 idle minutes, so the first request can take up to a minute. The app shows a "waking up" message while it waits.
- The disk is not persistent, so the database and uploaded photos reset to the demo seed whenever the service restarts or redeploys.
- To keep real data, move to a paid instance and attach a disk. Then set `DB_PATH` and `UPLOADS_DIR` to paths on that disk, and `SEED=0` if you don't want demo data.

The deployed site shows the demo login, and anyone can sign in as the seed users. Treat it as a demo until seeding is turned off.

## Notes

- Data lives in `data/` and `uploads/`. Both are git-ignored.
- Message threads refresh by polling every 8 seconds while open. There are no websockets.
