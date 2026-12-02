// Seeds the Firebase emulators with two blocks of demo data (Admin SDK, bypasses rules).
// Used by `npm run dev` and by the tests. Refuses to touch a real project.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sgToday, addDays } from '../client/src/shared.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ID = 'demo-blockshare';
export const SEED_PASSWORD = 'neighbour123'; // test-only password shared by all seed accounts

const BLOCKS = [
  { postal: '560123', name: 'Blk 123 Ang Mo Kio Ave 6' },
  { postal: '310456', name: 'Blk 456 Toa Payoh Lor 1' },
];
const USERS = [
  { key: 'aisha', block: 0, name: 'Aisha Rahman', unit: '#05-112', bio: 'Weekend baker and DIY fixer. Happy to lend tools!' },
  { key: 'ben', block: 0, name: 'Ben Tan', unit: '#08-120', bio: 'Camping most long weekends. Ask me about trails.' },
  { key: 'priya', block: 0, name: 'Priya Nair', unit: '#11-118', bio: 'Movie nights at my place on Fridays.' },
  { key: 'marcus', block: 0, name: 'Marcus Lim', unit: '#03-104', bio: 'Retired teacher. Lots of board games and books.' },
  { key: 'meiling', block: 0, name: 'Mei Ling Chua', unit: '#12-126', bio: 'New mum, always looking to swap baby gear.' },
  { key: 'daniel', block: 1, name: 'Daniel Ong', unit: '#02-201', bio: 'Toa Payoh resident.' },
];
const ITEMS = [
  { key: 'drill', owner: 'aisha', title: 'Cordless drill + bit set', category: 'tools', condition: 'good', max_days: 3, photo: 'drill.jpg', description: 'Bosch 18V with two batteries and a 30-piece bit set. Great for hanging shelves. Please return charged.' },
  { key: 'ladder', owner: 'aisha', title: '6-step aluminium ladder', category: 'tools', condition: 'like new', max_days: 2, photo: 'ladder.jpg', description: 'Foldable, fits in the lift. Good for changing ceiling lights.' },
  { key: 'airfryer', owner: 'aisha', title: 'Philips air fryer (4.1L)', category: 'kitchen', condition: 'good', max_days: 5, photo: 'airfryer.jpg', description: 'Washed after every use. Basket is non-stick, please use silicone tongs.' },
  { key: 'mixer', owner: 'aisha', title: 'Stand mixer', category: 'kitchen', condition: 'fair', max_days: 4, photo: 'mixer.jpg', description: 'Comes with whisk, dough hook and paddle. A bit noisy but works perfectly.' },
  { key: 'tent', owner: 'ben', title: '4-person camping tent', category: 'sports', condition: 'good', max_days: 7, photo: 'tent.jpg', description: 'Pitches in 10 minutes. Includes groundsheet and pegs. Used at Pulau Ubin a few times.' },
  { key: 'bike', owner: 'ben', title: 'Foldable bicycle', category: 'sports', condition: 'good', max_days: 3, photo: 'bike.jpg', description: '20" wheels, 7 speeds. Helmet included. Lock code shared on handover.' },
  { key: 'luggage', owner: 'ben', title: '28" hard-case luggage', category: 'travel', condition: 'like new', max_days: 14, photo: 'luggage.jpg', description: 'TSA lock, spinner wheels. Fits a 2-week trip.' },
  { key: 'projector', owner: 'priya', title: 'Mini projector + screen', category: 'electronics', condition: 'good', max_days: 3, photo: 'projector.jpg', description: '1080p, HDMI and USB-C. 80" pull-up screen included. Perfect for void-deck movie nights.' },
  { key: 'vacuum', owner: 'priya', title: 'Handheld vacuum', category: 'cleaning', condition: 'good', max_days: 2, photo: 'vacuum.jpg', description: 'Cordless, ~25 min battery. Good for cars and sofas.' },
  { key: 'karaoke', owner: 'marcus', title: 'Karaoke speaker + 2 mics', category: 'party', condition: 'good', max_days: 2, photo: 'karaoke.jpg', description: 'Bluetooth speaker with wireless mics. Please keep the volume neighbour-friendly after 10pm!' },
  { key: 'boardgame', owner: 'marcus', title: 'Board game bundle', category: 'books', condition: 'fair', max_days: 7, photo: 'boardgame.jpg', description: 'Catan, Ticket to Ride and Codenames. All pieces counted.' },
  { key: 'tables', owner: 'marcus', title: 'Folding tables (x2)', category: 'party', condition: 'well used', max_days: 3, photo: null, description: 'Two 6ft folding tables. Handy for void-deck gatherings.' },
  { key: 'stroller', owner: 'meiling', title: 'Lightweight stroller', category: 'kids', condition: 'like new', max_days: 7, photo: 'stroller.jpg', description: 'Folds with one hand, fits in a taxi boot. Rain cover included.' },
  { key: 'books', owner: 'meiling', title: "Children's picture books (20)", category: 'books', condition: 'good', max_days: 14, photo: null, description: 'English and Chinese picture books for ages 2–5.' },
  { key: 'steamer', owner: 'daniel', title: 'Garment steamer', category: 'cleaning', condition: 'good', max_days: 3, photo: null, description: 'Only visible to Toa Payoh neighbours.' },
];
const REQUESTS = (t) => [
  { key: 'overdue', item: 'drill', borrower: 'ben', start: addDays(t, -5), end: addDays(t, -1), status: 'borrowed', note: 'Need it to put up a shelf, thanks!',
    msgs: [['ben', 'Need it to put up a shelf, thanks!'], ['aisha', 'Sure! Pick up from my door any time after 7pm.'], ['aisha', 'Hi Ben, could you return the drill when you can? Need it this weekend.']] },
  { key: 'tent', item: 'tent', borrower: 'priya', start: addDays(t, -2), end: addDays(t, 3), status: 'borrowed', note: 'Family trip to East Coast Park.',
    msgs: [['priya', 'Family trip to East Coast Park.'], ['ben', 'Have fun! Pegs are in the side pocket.']] },
  { key: 'airfryer', item: 'airfryer', borrower: 'marcus', start: addDays(t, 2), end: addDays(t, 4), status: 'pending', note: 'Trying out a recipe for the grandkids.',
    msgs: [['marcus', 'Trying out a recipe for the grandkids.']] },
  { key: 'projector', item: 'projector', borrower: 'aisha', start: addDays(t, 1), end: addDays(t, 2), status: 'approved', note: 'Movie night with the cousins!',
    msgs: [['aisha', 'Movie night with the cousins!'], ['priya', 'Approved 🎬 I will leave it with the guard at the lobby.'], ['aisha', 'Perfect, thank you!']] },
  { key: 'ladder', item: 'ladder', borrower: 'meiling', start: addDays(t, -20), end: addDays(t, -19), status: 'returned', note: 'Changing the kitchen light.',
    msgs: [['meiling', 'Changing the kitchen light.'], ['aisha', 'No problem.'], ['meiling', 'Returned, thank you so much!']],
    ratings: [['meiling', 5, 'Super easy handover, very kind.'], ['aisha', 5, 'Returned on time and wiped clean.']] },
  { key: 'karaoke', item: 'karaoke', borrower: 'aisha', start: addDays(t, -12), end: addDays(t, -11), status: 'returned', note: 'For a birthday party.',
    msgs: [['aisha', 'For a birthday party.'], ['marcus', 'Enjoy! Mics need AA batteries.']],
    ratings: [['marcus', 4, 'All good, returned with fresh batteries even.']] },
  { key: 'bike', item: 'bike', borrower: 'meiling', start: addDays(t, 3), end: addDays(t, 4), status: 'declined', note: 'Ride to the park connector?',
    msgs: [['meiling', 'Ride to the park connector?'], ['ben', 'Sorry, I need it those days. Maybe next week?']] },
  { key: 'boardgame', item: 'boardgame', borrower: 'priya', start: addDays(t, 5), end: addDays(t, 8), status: 'pending', note: 'Game night 🙂', msgs: [['priya', 'Game night 🙂']] },
];

function adminApp() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Seeding only runs against the Firebase emulators (FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST not set).');
  }
  return getApps()[0] ?? initializeApp({ projectId: PROJECT_ID });
}

/** Wipe all emulator data (Firestore documents and Auth accounts). */
export async function clearEmulators() {
  adminApp();
  const fs_ = process.env.FIRESTORE_EMULATOR_HOST;
  const au = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  await fetch(`http://${fs_}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${au}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
}

const at = (date, hour = 9, minute = 0) => Timestamp.fromDate(new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`));

/** Seed demo data relative to `today` (Singapore date). Returns the ids used. */
export async function seed({ today = sgToday() } = {}) {
  const app = adminApp();
  const db = getFirestore(app);
  const auth = getAuth(app);
  const batch = db.batch();

  BLOCKS.forEach((b, i) => {
    const members = USERS.filter((u) => u.block === i).length;
    batch.set(db.doc(`blocks/${b.postal}`), { postal_code: b.postal, name: b.name, memberCount: members, created_at: at(addDays(today, -60)) });
  });

  for (const u of USERS) {
    await auth.createUser({ uid: u.key, email: `${u.key}@blockshare.test`, password: SEED_PASSWORD, displayName: u.name, emailVerified: true });
    batch.set(db.doc(`users/${u.key}`), { block_id: BLOCKS[u.block].postal, name: u.name, unit: u.unit, bio: u.bio, created_at: at(addDays(today, -45)) });
  }

  const reqs = REQUESTS(today);
  ITEMS.forEach((it, i) => {
    const owner = USERS.find((u) => u.key === it.owner);
    let photoId = null;
    if (it.photo) {
      photoId = `seed-${it.key}`;
      const data = fs.readFileSync(path.join(here, '..', 'seed', 'photos', it.photo)).toString('base64');
      batch.set(db.doc(`photos/${photoId}`), { owner_id: it.owner, block_id: BLOCKS[owner.block].postal, data: `data:image/jpeg;base64,${data}` });
    }
    const bookings = reqs
      .filter((r) => r.item === it.key && ['approved', 'borrowed'].includes(r.status))
      .map((r) => ({ request_id: r.key, start_date: r.start, end_date: r.end, status: r.status }));
    const created = at(addDays(today, -30 + i));
    batch.set(db.doc(`items/${it.key}`), {
      owner_id: it.owner, block_id: BLOCKS[owner.block].postal, title: it.title, description: it.description,
      category: it.category, condition: it.condition, max_days: it.max_days, available: true, photo_id: photoId,
      deleted: false, bookings, created_at: created, updated_at: created,
    });
  });

  for (const r of reqs) {
    const item = ITEMS.find((i) => i.key === r.item);
    const block = BLOCKS[USERS.find((u) => u.key === item.owner).block].postal;
    const when = at(r.start < today ? addDays(r.start, -2) : addDays(today, -1));
    batch.set(db.doc(`requests/${r.key}`), {
      item_id: r.item, borrower_id: r.borrower, lender_id: item.owner, block_id: block,
      start_date: r.start, end_date: r.end, note: r.note, status: r.status, created_at: when, updated_at: when,
    });
    r.msgs.forEach(([who, body], n) => {
      batch.set(db.doc(`requests/${r.key}/messages/m${n}`), { sender_id: who, body, created_at: Timestamp.fromMillis(when.toMillis() + (n + 1) * 37 * 60000) });
    });
    for (const [who, stars, comment] of r.ratings ?? []) {
      const lender = who === item.owner;
      batch.set(db.doc(`ratings/${r.key}_${who}`), {
        request_id: r.key, rater_id: who, ratee_id: lender ? r.borrower : item.owner, ratee_role: lender ? 'borrower' : 'lender',
        block_id: block, item_title: item.title, stars, comment, created_at: at(r.end, 20),
      });
    }
  }
  await batch.commit();
}

// CLI: `node scripts/seed.js` (inside `firebase emulators:exec`) or `npm run seed` while `npm run dev` is running.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await clearEmulators();
    await seed();
    console.log(`Seeded the emulators. Log in as aisha@blockshare.test / ${SEED_PASSWORD}`);
    process.exit(0);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
