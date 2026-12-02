# BlockShare 🏢

Borrow and lend everyday things with the neighbours in your housing block, e.g. a Singapore HDB block. It's like a marketplace, but nothing is sold: residents list items they're happy to lend, browse what neighbours offer, request dates, and track each loan from handover to return.

**Live:** https://keithfykai.github.io/blockshare/ (GitHub Pages + Firebase)

## Features

- **Blocks by postal code.** Sign up with your block's 6-digit postal code. The first resident names the block, and everyone else with the same postal code joins it. **Each block holds at most 10 residents.**
- **Block-private.** You only ever see items, people and ratings from your own block. Only the two people in a loan can see it.
- **Listings.** Each listing has a title, description, category, condition, maximum loan length and one photo.
  - Photos are shrunk in the browser to about 800px and stored in Firestore.
  - You can pause a listing or delete it.
  - Deleting is a *soft delete*: the listing disappears, but past loans, messages and ratings stay.
- **Loan flow:** `pending → approved → borrowed (handed over) → returned`. The lender can decline, either side can cancel, and the borrower can change dates while the request is pending.
  - Due dates are enforced, and a loan shows as **overdue** once its return date has passed, measured in Singapore time.
  - Approved bookings block overlapping dates.
- **Messaging.** Each request has its own chat thread for arranging handover.
- **Ratings.** After a return, lender and borrower rate each other 1–5★. Ratings appear on profiles.
- **Accounts.** Firebase Authentication with email and password. You can edit your profile, change your password, or delete your account. If you delete your account, your neighbours' loan history stays and shows you as "Former resident".

## Stack

- **Front end:** React 19 + Vite, hosted on GitHub Pages.
- **Back end:** Firebase on the free Spark plan:
  - **Auth** for accounts.
  - **Firestore** for data.
  - **Security rules** (`firestore.rules`), which enforce block privacy, owner-only edits, the 10-resident cap, the loan state machine, date limits and rating rules.
- `client/src/backend.js` is the data layer. It keeps a REST-style interface (`api.get('/api/items?q=tent')`), so pages and tests read like ordinary API calls.

Rules can't run queries, so two checks happen only in the app:

- "No overlapping bookings": checked when a request is made and again when the lender approves it.
- "No active loans" before deleting a listing or an account.

## Local development

Requires **Node.js 20+** and **Java 21+**, which the Firebase emulators need.

```bash
npm install
npm run dev
```

Open http://localhost:5173. `npm run dev` starts the Firebase **emulators** (Auth + Firestore) on your machine, seeds demo data, and runs Vite. Nothing touches the real Firebase project. Data resets each time you start it.

**Demo logins.** All use the password `neighbour123`. These are emulator-only test accounts.

| Email | Who |
|---|---|
| `aisha@blockshare.test` | Blk 123 Ang Mo Kio. Has an overdue loan, a pending request and an upcoming borrow |
| `ben@blockshare.test` | Same block. Is the borrower on the overdue drill |
| `priya@`, `marcus@`, `meiling@blockshare.test` | Same block |
| `daniel@blockshare.test` | Blk 456 Toa Payoh. A different block, so he sees none of the above |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Emulators + seed + Vite dev server |
| `npm test` | 38 tests against their own emulator instance (works while `dev` runs) |
| `npm run test:coverage` | Same tests with a coverage report for `client/` |
| `npm run seed` | Re-seeds the running dev emulators |
| `npm run build` | Production build into `dist/` (reads `.env.production.local`) |
| `npm run deploy:rules` | Deploys `firestore.rules` to the real project (`firebase login` first) |

The tests sign in as seed users through the real Firebase client SDK and cover create, read, update and delete for **profiles, items, borrow requests, messages and ratings**. They also make raw Firestore writes that bypass the app, to prove the security rules block them, e.g. joining a full block, editing someone else's item, skipping loan steps or faking a rating.

## Deployment

**Front end.** `.github/workflows/pages.yml` runs the tests, builds with `VITE_BASE=/blockshare/` and deploys to GitHub Pages on every push to `main`. The Firebase web config comes from the repository's **Actions variables** (`VITE_FIREBASE_*`). These are public identifiers, not secrets, and they're kept out of git. For a local production build, copy `.env.example` to `.env.production.local`.

**Firebase project (`blockshare-f77e0`).** One-time setup in the [Firebase console](https://console.firebase.google.com/project/blockshare-f77e0):

1. **Authentication → Sign-in method:** enable **Email/Password**.
2. **Firestore Database → Create database:** production mode, location `asia-southeast1` (Singapore).
3. **Deploy the rules.** Either:
   - run `npx firebase login` with the account that owns the project, then `npm run deploy:rules`; or
   - paste `firestore.rules` into **Firestore → Rules** and publish.

Recommended: in Google Cloud console → APIs & Services → Credentials, restrict the browser API key to the `keithfykai.github.io` and `localhost` referrers.

The production database starts empty, so create the first block by signing up.

## Project layout

```
client/src/
  firebase.js   Firebase init (emulators in dev, real project in production)
  backend.js    Data layer: every CRUD operation on Auth + Firestore
  shared.js     Categories, the 10-resident cap, Singapore-date helpers
  pages/, ui.jsx, App.jsx   React UI (hash routing)
firestore.rules  Security rules (the real enforcement)
scripts/seed.js  Demo data for the emulators (Admin SDK)
test/            Emulator-backed tests
```
