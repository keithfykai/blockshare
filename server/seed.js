import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tx } from './db.js';
import { hashPassword, sgToday, addDays } from './util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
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

/** Requests relative to today, so there is always one overdue loan and one upcoming. */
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

export function isEmpty(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
}

export function seed(db, uploadsDir, { today = sgToday() } = {}) {
  fs.mkdirSync(uploadsDir, { recursive: true });
  const pw = hashPassword(SEED_PASSWORD);
  const ids = { blocks: [], users: {}, items: {}, requests: {} };
  tx(db, () => {
    for (const b of BLOCKS) {
      ids.blocks.push(Number(db.prepare('INSERT INTO blocks (postal_code, name) VALUES (?, ?)').run(b.postal, b.name).lastInsertRowid));
    }
    for (const u of USERS) {
      ids.users[u.key] = Number(db.prepare('INSERT INTO users (block_id, name, email, password_hash, unit, bio) VALUES (?, ?, ?, ?, ?, ?)')
        .run(ids.blocks[u.block], u.name, `${u.key}@blockshare.test`, pw, u.unit, u.bio).lastInsertRowid);
    }
    ITEMS.forEach((it, i) => {
      const owner = USERS.find((u) => u.key === it.owner);
      let photo = null;
      if (it.photo) {
        photo = `seed-${it.photo}`;
        fs.copyFileSync(path.join(here, '..', 'seed', 'photos', it.photo), path.join(uploadsDir, photo));
      }
      // stagger created_at so "newest first" ordering is stable
      const created = `${addDays(today, -30 + i)} 09:00:00`;
      ids.items[it.key] = Number(db.prepare(`INSERT INTO items (owner_id, block_id, title, description, category, condition, max_days, photo, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(ids.users[it.owner], ids.blocks[owner.block], it.title, it.description, it.category, it.condition, it.max_days, photo, created, created).lastInsertRowid);
    });
    for (const r of REQUESTS(today)) {
      const item = ITEMS.find((i) => i.key === r.item);
      const rid = Number(db.prepare(`INSERT INTO requests (item_id, borrower_id, lender_id, start_date, end_date, note, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(ids.items[r.item], ids.users[r.borrower], ids.users[item.owner], r.start, r.end, r.note, r.status).lastInsertRowid);
      ids.requests[r.key] = rid;
      for (const [who, body] of r.msgs) {
        db.prepare('INSERT INTO messages (request_id, sender_id, body) VALUES (?, ?, ?)').run(rid, ids.users[who], body);
      }
      for (const [who, stars, comment] of r.ratings ?? []) {
        const ratee = who === r.borrower ? ids.users[item.owner] : ids.users[r.borrower];
        db.prepare('INSERT INTO ratings (request_id, rater_id, ratee_id, stars, comment) VALUES (?, ?, ?, ?, ?)')
          .run(rid, ids.users[who], ratee, stars, comment);
      }
    }
  });
  return ids;
}

// CLI: `npm run seed` wipes the database and uploads, then reseeds.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { openDb } = await import('./db.js');
  const { DB_PATH, UPLOADS_DIR } = await import('./config.js');
  if (process.argv.includes('--reset')) {
    for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) fs.rmSync(f, { force: true });
    fs.rmSync(UPLOADS_DIR, { recursive: true, force: true });
  }
  const db = openDb(DB_PATH);
  if (!isEmpty(db)) {
    console.log('Database already has data; use `npm run seed` (with --reset) to start fresh.');
  } else {
    seed(db, UPLOADS_DIR);
    console.log(`Seeded ${DB_PATH}. Log in as aisha@blockshare.test / ${SEED_PASSWORD}`);
  }
  db.close();
}
