# BlockShare 🏢

Borrow and lend everyday things with the neighbours in your housing block, e.g. a Singapore HDB block. It's like a marketplace, but nothing is sold: residents list items they're happy to lend, browse what neighbours offer, request dates, and track each loan from handover to return.

**Live:** https://keithfykai.github.io/blockshare/ (GitHub Pages + Firebase)

## Features

- **Blocks by postal code.** Create an account, confirm your email address, then join your block by its 6-digit postal code. **Each block holds at most 10 residents.**
  - The first resident names the block. Anyone joining after that needs a **one-time invite code** from a resident (Neighbours → Invite a neighbour). Codes expire after 7 days and can be shared as a link.
  - Nobody can list the blocks that exist; the join screen looks up one postal code at a time.
  - If everyone leaves a block, the next person to join can start it again and rename it.
- **Block-private.** You only ever see items, people and ratings from your own block. Only the two people in a loan can see it.
- **Listings.** Each listing has a title, description, category, condition, maximum loan length and one photo.
  - Photos are shrunk in the browser to about 800px and stored in Firestore.
  - You can pause a listing or delete it.
  - Deleting is a *soft delete*: the listing disappears, but past loans, messages and ratings stay.
- **Loan flow:** `pending → approved → borrowed (handed over) → returned`. The lender can decline, either side can cancel, and the borrower can change dates while the request is pending.
  - Due dates are enforced, and a loan shows as **overdue** once its return date has passed, measured in Singapore time.
  - A pending request whose start date has passed shows as **expired**. It can't be approved until the borrower picks new dates.
  - An item can only be marked handed over once the loan's start date has arrived.
  - Approved bookings block overlapping dates. When either side cancels, the dates free up straight away.
- **Messaging.** Each request has its own chat thread for arranging handover. Removing a request removes its whole thread.
- **Ratings.** After a return, lender and borrower rate each other 1–5★. Ratings appear on profiles. A profile's average counts only the latest rating from each neighbour, so repeat loans between the same two people can't stack stars.
- **Accounts.** Firebase Authentication with email and password, with a verified email address. You can edit your profile, change your password, or delete your account.
  - Deleting your account removes your profile, listings, invites and the messages you sent. It cancels or declines your pending requests.
  - Past loans and ratings stay in your neighbours' history under "Former resident".
  - The login can't be reused to join another block.

## Stack

- **Front end:** React 19 + Vite, hosted on GitHub Pages.
- **Back end:** Firebase on the free Spark plan:
  - **Auth** for accounts.
  - **Firestore** for data.
  - **Security rules** (`firestore.rules`), which enforce email verification, block privacy, invites, owner-only edits, the 10-resident cap, the loan state machine, date limits and rating rules.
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
| `npm test` | Emulator-backed tests on their own ports (works while `dev` runs) |
| `npm run lint` | ESLint (react-hooks, react-refresh); CI runs it before the tests |
| `npm run seed` | Re-seeds the running dev emulators |
| `npm run build` | Production build into `dist/` (reads `.env.production.local`) |
| `npm run deploy:rules` | Deploys `firestore.rules` to the real project (`firebase login` first) |
| `node scripts/admin.js --project <id> <command>` | Moderation with the Admin SDK (see below) |

The tests sign in as seed users through the real Firebase client SDK and cover create, read, update and delete for **profiles, items, borrow requests, messages and ratings**. They also make raw Firestore writes that bypass the app, to prove the security rules block them, e.g. joining a full block, editing someone else's item, skipping loan steps or faking a rating.

## Moderation

Blocks govern themselves through invites, but a block can still be taken over: someone founds it first with sock-puppet accounts, or gives it a misleading name. `scripts/admin.js` uses the Admin SDK, so it bypasses the rules. Run it as a project owner with `gcloud auth application-default login`, or against the emulators with the `*_EMULATOR_HOST` variables set.

| Command | What it does |
|---|---|
| `show-block <postal>` | Lists the block's residents and open invites |
| `rename-block <postal> <name>` | Fixes a bogus or offensive block name |
| `remove-member <uid>` | Frees the resident's slot and turns their profile into a tombstone. Also unlists their items, closes their pending requests and disables their login |
| `sweep-orphan-messages` | Deletes chat messages whose request no longer exists, left behind by older versions |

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

### Upgrading the live project to invites and email verification

The Pages deploy doesn't include `firestore.rules`, and the new client and the new rules only work together. Upgrade in this order:

1. **Deploy the rules when you merge.** Run `npm run deploy:rules` as you merge to `main`, then wait for the Pages deploy. Ask anyone with the app open to reload. Rules first is the safer order: until people reload, an open old tab fails, but no data is exposed.
2. **Existing residents confirm their email.** Accounts made before this change aren't verified. Their next login shows the "Confirm your email" screen and sends them a link. `node scripts/admin.js --project blockshare-f77e0 list-unverified` lists who hasn't confirmed yet. Their profiles, listings and loans are kept.
3. **Existing blocks start using invites.** Nothing to migrate. From now on, anyone joining a block that already has residents needs a code from one of them.
4. **Clean up stranded chat messages once.** Older versions left messages behind when a request was deleted. Run `node scripts/admin.js --project blockshare-f77e0 sweep-orphan-messages` once. It reads every message, which counts against the Spark plan's daily read quota.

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
