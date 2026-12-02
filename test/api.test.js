import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { openDb } from '../server/db.js';
import { createApp, MAX_BLOCK_MEMBERS } from '../server/app.js';
import { seed, SEED_PASSWORD } from '../server/seed.js';
import { addDays } from '../server/util.js';

const TODAY = '2026-06-15'; // fixed "today" so date rules are deterministic
let db, app, uploadsDir, ids;

beforeEach(() => {
  uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blockshare-test-'));
  db = openDb(':memory:');
  ids = seed(db, uploadsDir, { today: TODAY });
  app = createApp({ db, uploadsDir, today: () => TODAY });
});
afterEach(() => {
  db.close();
  fs.rmSync(uploadsDir, { recursive: true, force: true });
});

/** Log in as a seed user; returns a supertest agent that keeps the cookie. */
async function as(key) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email: `${key}@blockshare.test`, password: SEED_PASSWORD }).expect(200);
  return agent;
}

// A real 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

describe('auth & profile (users CRUD)', () => {
  test('signup creates a user, joins existing block by postal code, and logs in', async () => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/signup')
      .send({ name: 'New Neighbour', email: 'new@blockshare.test', password: 'password123', postal_code: '560123', unit: '#09-101' })
      .expect(201);
    assert.equal(res.body.block.postal_code, '560123');
    assert.equal(res.body.block.name, 'Blk 123 Ang Mo Kio Ave 6');
    assert.ok(!('password_hash' in res.body));
    const me = await agent.get('/api/me').expect(200);
    assert.equal(me.body.email, 'new@blockshare.test');
  });

  test('signup with a new postal code creates the block with the given name', async () => {
    const res = await request(app).post('/api/auth/signup')
      .send({ name: 'Pioneer', email: 'p@blockshare.test', password: 'password123', postal_code: '650789', block_name: 'Blk 789 Bukit Batok' })
      .expect(201);
    assert.equal(res.body.block.name, 'Blk 789 Bukit Batok');
  });

  test('signup validates input and rejects duplicate email', async () => {
    await request(app).post('/api/auth/signup').send({ name: 'X', email: 'x@y.z', password: 'short', postal_code: '560123' }).expect(400);
    await request(app).post('/api/auth/signup').send({ name: 'X', email: 'x@y.z', password: 'password123', postal_code: '5601' }).expect(400);
    await request(app).post('/api/auth/signup').send({ name: 'X', email: 'aisha@blockshare.test', password: 'password123', postal_code: '560123' }).expect(409);
  });

  test(`a block holds at most ${MAX_BLOCK_MEMBERS} residents`, async () => {
    // seed block 560123 has 5 residents
    const start = db.prepare("SELECT COUNT(*) AS n FROM users u JOIN blocks b ON b.id = u.block_id WHERE b.postal_code = '560123'").get().n;
    for (let i = start; i < MAX_BLOCK_MEMBERS; i++) {
      await request(app).post('/api/auth/signup')
        .send({ name: `R${i}`, email: `r${i}@blockshare.test`, password: 'password123', postal_code: '560123' }).expect(201);
    }
    const info = await request(app).get('/api/blocks/560123').expect(200);
    assert.equal(info.body.member_count, MAX_BLOCK_MEMBERS);
    assert.equal(info.body.full, true);
    const res = await request(app).post('/api/auth/signup')
      .send({ name: 'One too many', email: 'extra@blockshare.test', password: 'password123', postal_code: '560123' }).expect(409);
    assert.match(res.body.error, /maximum of 10/);
    // other blocks are unaffected
    await request(app).post('/api/auth/signup')
      .send({ name: 'TP', email: 'tp@blockshare.test', password: 'password123', postal_code: '310456' }).expect(201);
  });

  test('login rejects wrong password; logout ends the session', async () => {
    await request(app).post('/api/auth/login').send({ email: 'aisha@blockshare.test', password: 'nope' }).expect(401);
    const a = await as('aisha');
    await a.get('/api/me').expect(200);
    await a.post('/api/auth/logout').expect(204);
    await a.get('/api/me').expect(401);
  });

  test('unauthenticated requests get 401', async () => {
    await request(app).get('/api/items').expect(401);
    await request(app).get('/api/requests').expect(401);
    await request(app).patch('/api/me').send({ name: 'x' }).expect(401);
  });

  test('read neighbours and a profile with ratings; other blocks are hidden (404)', async () => {
    const a = await as('aisha');
    const list = await a.get('/api/users').expect(200);
    assert.equal(list.body.length, 5);
    assert.ok(list.body.every((u) => u.block_id === list.body[0].block_id));
    const prof = await a.get(`/api/users/${ids.users.aisha}`).expect(200);
    assert.equal(prof.body.rating_count, 2);
    assert.equal(prof.body.items.length, 4);
    await a.get(`/api/users/${ids.users.daniel}`).expect(404);
  });

  test('update profile and change password', async () => {
    const a = await as('aisha');
    const res = await a.patch('/api/me').send({ name: 'Aisha R.', unit: '#05-113', bio: 'Hello' }).expect(200);
    assert.equal(res.body.name, 'Aisha R.');
    assert.equal(res.body.unit, '#05-113');
    await a.patch('/api/me').send({ name: '' }).expect(400);
    await a.patch('/api/me').send({ current_password: 'wrong', new_password: 'newpassword1' }).expect(400);
    await a.patch('/api/me').send({ current_password: SEED_PASSWORD, new_password: 'newpassword1' }).expect(200);
    await request(app).post('/api/auth/login').send({ email: 'aisha@blockshare.test', password: 'newpassword1' }).expect(200);
  });

  test('delete account is blocked by active loans, otherwise cascades', async () => {
    const ben = await as('ben'); // ben has an active borrowed loan
    await ben.delete('/api/me').expect(409);

    const ml = await as('meiling'); // only returned / declined history
    await ml.delete('/api/me').expect(204);
    await ml.get('/api/me').expect(401);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM items WHERE owner_id = ?').get(ids.users.meiling).n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requests WHERE borrower_id = ?').get(ids.users.meiling).n, 0);
  });
});

describe('items CRUD', () => {
  test('create (JSON fields via multipart) and read back', async () => {
    const a = await as('aisha');
    const res = await a.post('/api/items')
      .field('title', 'Tile cutter').field('category', 'tools').field('condition', 'good').field('max_days', '2')
      .field('description', 'Manual cutter').expect(201);
    assert.equal(res.body.title, 'Tile cutter');
    assert.equal(res.body.status, 'available');
    const got = await a.get(`/api/items/${res.body.id}`).expect(200);
    assert.equal(got.body.owner.name, 'Aisha Rahman');
  });

  test('create with JSON body works too, and validates', async () => {
    const a = await as('aisha');
    await a.post('/api/items').send({ title: 'Thing', category: 'others' }).expect(201);
    await a.post('/api/items').send({ title: '', category: 'tools' }).expect(400);
    await a.post('/api/items').send({ title: 'X', category: 'spaceships' }).expect(400);
    await a.post('/api/items').send({ title: 'X', category: 'tools', max_days: 99 }).expect(400);
  });

  test('create with photo upload stores the file; rejects non-images', async () => {
    const a = await as('aisha');
    const res = await a.post('/api/items').field('title', 'Pic item').field('category', 'others')
      .attach('photo', PNG, { filename: 'p.png', contentType: 'image/png' }).expect(201);
    assert.match(res.body.photo_url, /^\/uploads\/[a-f0-9]+\.png$/);
    assert.ok(fs.existsSync(path.join(uploadsDir, path.basename(res.body.photo_url))));
    await a.get(res.body.photo_url).expect(200).expect('content-type', /png/);
    await a.post('/api/items').field('title', 'Bad').field('category', 'others')
      .attach('photo', Buffer.from('hello'), { filename: 'x.txt', contentType: 'text/plain' }).expect(400);
  });

  test('list is block-scoped and supports search, category and owner filters', async () => {
    const a = await as('aisha');
    const all = await a.get('/api/items').expect(200);
    assert.equal(all.body.length, 14); // 15 seed items, 1 in another block
    assert.ok(!all.body.some((i) => i.title === 'Garment steamer'));
    const search = await a.get('/api/items?q=tent').expect(200);
    assert.deepEqual(search.body.map((i) => i.title), ['4-person camping tent']);
    const cat = await a.get('/api/items?category=kitchen').expect(200);
    assert.equal(cat.body.length, 2);
    const mine = await a.get('/api/items?owner=me').expect(200);
    assert.equal(mine.body.length, 4);
    const avail = await a.get('/api/items?available=1').expect(200);
    assert.ok(avail.body.every((i) => i.status === 'available'));
    assert.ok(!avail.body.some((i) => i.id === ids.items.drill)); // drill is on loan
  });

  test('items in another block return 404', async () => {
    const a = await as('aisha');
    await a.get(`/api/items/${ids.items.steamer}`).expect(404);
    await a.patch(`/api/items/${ids.items.steamer}`).send({ title: 'x' }).expect(404);
    await a.delete(`/api/items/${ids.items.steamer}`).expect(404);
  });

  test('update: owner can edit and replace photo (old file removed); others get 403', async () => {
    const a = await as('aisha');
    const res = await a.patch(`/api/items/${ids.items.mixer}`).send({ title: 'Kitchen stand mixer', available: false }).expect(200);
    assert.equal(res.body.title, 'Kitchen stand mixer');
    assert.equal(res.body.status, 'paused');
    const oldFile = path.join(uploadsDir, 'seed-mixer.jpg');
    assert.ok(fs.existsSync(oldFile));
    const withPhoto = await a.patch(`/api/items/${ids.items.mixer}`).attach('photo', PNG, { filename: 'n.png', contentType: 'image/png' }).expect(200);
    assert.notEqual(withPhoto.body.photo_url, '/uploads/seed-mixer.jpg');
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!fs.existsSync(oldFile));

    const ben = await as('ben');
    await ben.patch(`/api/items/${ids.items.mixer}`).send({ title: 'mine now' }).expect(403);
  });

  test('delete: owner only, blocked while a loan is active', async () => {
    const a = await as('aisha');
    const ben = await as('ben');
    await ben.delete(`/api/items/${ids.items.mixer}`).expect(403);
    await a.delete(`/api/items/${ids.items.drill}`).expect(409); // borrowed by ben
    await a.delete(`/api/items/${ids.items.mixer}`).expect(204);
    await a.get(`/api/items/${ids.items.mixer}`).expect(404);
    await a.delete(`/api/items/${ids.items.mixer}`).expect(404); // already gone
    const list = await a.get('/api/items?owner=me').expect(200);
    assert.ok(!list.body.some((i) => i.id === ids.items.mixer));
    // deleting an item cancels its pending requests (kept, not erased)
    await a.delete(`/api/items/${ids.items.airfryer}`).expect(204);
    const mk = await as('marcus');
    const r = await mk.get(`/api/requests/${ids.requests.airfryer}`).expect(200);
    assert.equal(r.body.status, 'cancelled');
    assert.equal(r.body.item_deleted, true);
    await mk.post('/api/requests').send({ item_id: ids.items.airfryer, start_date: TODAY, end_date: TODAY }).expect(404);
  });

  test('deleting a listing keeps its loan history and ratings (soft delete)', async () => {
    const a = await as('aisha');
    // ladder: lent to Mei Ling, returned, both rated
    const before = await a.get(`/api/users/${ids.users.aisha}`).expect(200);
    assert.equal(before.body.rating_count, 2);
    await a.delete(`/api/items/${ids.items.ladder}`).expect(204);
    const after = await a.get(`/api/users/${ids.users.aisha}`).expect(200);
    assert.equal(after.body.rating_count, 2);
    assert.ok(after.body.ratings.some((r) => r.item_title === '6-step aluminium ladder'));
    assert.ok(!after.body.items.some((i) => i.id === ids.items.ladder));
    const loan = await a.get(`/api/requests/${ids.requests.ladder}`).expect(200);
    assert.equal(loan.body.status, 'returned');
    assert.equal(loan.body.item_deleted, true);
    const msgs = await a.get(`/api/requests/${ids.requests.ladder}/messages`).expect(200);
    assert.equal(msgs.body.length, 3);
    // photo file is removed
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!fs.existsSync(path.join(uploadsDir, 'seed-ladder.jpg')));
    // neighbour counts exclude removed listings
    const users = await a.get('/api/users').expect(200);
    assert.equal(users.body.find((u) => u.id === ids.users.aisha).item_count, 3);
  });

  test('older databases are migrated to have items.deleted_at', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const file = path.join(uploadsDir, 'old.db');
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE items (id INTEGER PRIMARY KEY, owner_id INTEGER, block_id INTEGER, title TEXT, description TEXT,
      category TEXT, condition TEXT, max_days INTEGER, available INTEGER, photo TEXT, created_at TEXT, updated_at TEXT)`);
    old.close();
    const migrated = openDb(file);
    const cols = migrated.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
    migrated.close();
    assert.ok(cols.includes('deleted_at'));
  });
});

describe('borrow requests / loans CRUD', () => {
  test('create a request; it shows up for both sides; note becomes first message', async () => {
    const ben = await as('ben');
    const res = await ben.post('/api/requests')
      .send({ item_id: ids.items.mixer, start_date: addDays(TODAY, 1), end_date: addDays(TODAY, 2), note: 'Baking a cake!' }).expect(201);
    assert.equal(res.body.status, 'pending');
    assert.equal(res.body.role, 'borrower');
    const a = await as('aisha');
    const incoming = await a.get('/api/requests?role=incoming').expect(200);
    assert.ok(incoming.body.some((r) => r.id === res.body.id && r.role === 'lender'));
    const msgs = await a.get(`/api/requests/${res.body.id}/messages`).expect(200);
    assert.equal(msgs.body[0].body, 'Baking a cake!');
  });

  test('create validates: own item, past dates, too long, overlap, duplicates, other block', async () => {
    const a = await as('aisha');
    const ben = await as('ben');
    await a.post('/api/requests').send({ item_id: ids.items.mixer, start_date: TODAY, end_date: TODAY }).expect(400);
    await ben.post('/api/requests').send({ item_id: ids.items.mixer, start_date: addDays(TODAY, -1), end_date: TODAY }).expect(400);
    await ben.post('/api/requests').send({ item_id: ids.items.mixer, start_date: TODAY, end_date: addDays(TODAY, 10) }).expect(400);
    await ben.post('/api/requests').send({ item_id: ids.items.mixer, start_date: addDays(TODAY, 2), end_date: TODAY }).expect(400);
    // projector approved for aisha on +1..+2
    await ben.post('/api/requests').send({ item_id: ids.items.projector, start_date: addDays(TODAY, 2), end_date: addDays(TODAY, 3) }).expect(409);
    await ben.post('/api/requests').send({ item_id: ids.items.mixer, start_date: TODAY, end_date: TODAY }).expect(201);
    await ben.post('/api/requests').send({ item_id: ids.items.mixer, start_date: addDays(TODAY, 1), end_date: addDays(TODAY, 1) }).expect(409);
    await ben.post('/api/requests').send({ item_id: ids.items.steamer, start_date: TODAY, end_date: TODAY }).expect(404);
  });

  test('full lifecycle: approve → borrowed → returned, with role checks and illegal transitions', async () => {
    const a = await as('aisha');
    const mk = await as('marcus');
    const rid = ids.requests.airfryer; // marcus -> aisha, pending
    await mk.patch(`/api/requests/${rid}`).send({ status: 'approved' }).expect(403); // borrower can't approve
    await a.patch(`/api/requests/${rid}`).send({ status: 'returned' }).expect(409); // can't skip steps
    let r = await a.patch(`/api/requests/${rid}`).send({ status: 'approved' }).expect(200);
    assert.equal(r.body.status, 'approved');
    r = await a.patch(`/api/requests/${rid}`).send({ status: 'borrowed' }).expect(200);
    assert.equal(r.body.status, 'borrowed');
    await mk.patch(`/api/requests/${rid}`).send({ status: 'returned' }).expect(403);
    r = await a.patch(`/api/requests/${rid}`).send({ status: 'returned' }).expect(200);
    assert.equal(r.body.status, 'returned');
    await a.patch(`/api/requests/${rid}`).send({ status: 'pending' }).expect(409);
  });

  test('borrower can edit dates while pending, and cancel', async () => {
    const mk = await as('marcus');
    const a = await as('aisha');
    const rid = ids.requests.airfryer;
    const r = await mk.patch(`/api/requests/${rid}`).send({ start_date: addDays(TODAY, 3), end_date: addDays(TODAY, 5) }).expect(200);
    assert.equal(r.body.start_date, addDays(TODAY, 3));
    await a.patch(`/api/requests/${rid}`).send({ end_date: addDays(TODAY, 4) }).expect(403); // lender can't edit dates
    await mk.patch(`/api/requests/${rid}`).send({ status: 'cancelled' }).expect(200);
    await mk.patch(`/api/requests/${rid}`).send({ start_date: addDays(TODAY, 3) }).expect(409); // no longer pending
  });

  test('overdue is computed from the Singapore date', async () => {
    const a = await as('aisha');
    const r = await a.get(`/api/requests/${ids.requests.overdue}`).expect(200);
    assert.equal(r.body.overdue, true);
    assert.equal(r.body.days_left, -1);
    const t = await (await as('ben')).get(`/api/requests/${ids.requests.tent}`).expect(200);
    assert.equal(t.body.overdue, false);
  });

  test('only participants can read a request (404 for others)', async () => {
    const mk = await as('marcus');
    await mk.get(`/api/requests/${ids.requests.overdue}`).expect(404);
    await mk.get(`/api/requests/${ids.requests.overdue}/messages`).expect(404);
  });

  test('delete: allowed for pending/declined/cancelled, not for active or returned', async () => {
    const ml = await as('meiling');
    const ben = await as('ben');
    const a = await as('aisha');
    await ben.delete(`/api/requests/${ids.requests.overdue}`).expect(409); // borrowed
    await a.delete(`/api/requests/${ids.requests.ladder}`).expect(409); // returned
    await ml.delete(`/api/requests/${ids.requests.bike}`).expect(204); // declined
    const pr = await as('priya');
    await pr.delete(`/api/requests/${ids.requests.boardgame}`).expect(204); // pending, borrower
    await pr.get(`/api/requests/${ids.requests.boardgame}`).expect(404);
  });
});

describe('messages CRUD', () => {
  test('participants can post, read, edit and delete their own messages', async () => {
    const a = await as('aisha');
    const pr = await as('priya');
    const rid = ids.requests.projector;
    const m = await a.post(`/api/requests/${rid}/messages`).send({ body: 'See you at 7pm' }).expect(201);
    assert.equal(m.body.sender_name, 'Aisha Rahman');
    const list = await pr.get(`/api/requests/${rid}/messages`).expect(200);
    assert.equal(list.body.at(-1).body, 'See you at 7pm');
    const e = await a.patch(`/api/messages/${m.body.id}`).send({ body: 'See you at 8pm' }).expect(200);
    assert.equal(e.body.body, 'See you at 8pm');
    await pr.patch(`/api/messages/${m.body.id}`).send({ body: 'hijack' }).expect(403);
    await pr.delete(`/api/messages/${m.body.id}`).expect(403);
    await a.delete(`/api/messages/${m.body.id}`).expect(204);
    await a.post(`/api/requests/${rid}/messages`).send({ body: '   ' }).expect(400);
  });

  test('non-participants cannot post', async () => {
    const mk = await as('marcus');
    await mk.post(`/api/requests/${ids.requests.projector}/messages`).send({ body: 'hi' }).expect(404);
  });
});

describe('ratings CRUD', () => {
  test('rate after return, once; edit and delete own rating; shows on profile', async () => {
    const a = await as('aisha');
    const rid = ids.requests.karaoke; // aisha borrowed from marcus, returned; marcus already rated aisha
    const r = await a.post(`/api/requests/${rid}/rating`).send({ stars: 5, comment: 'Great speaker' }).expect(201);
    assert.equal(r.body.ratee_id, ids.users.marcus);
    await a.post(`/api/requests/${rid}/rating`).send({ stars: 4 }).expect(409);
    const upd = await a.patch(`/api/ratings/${r.body.id}`).send({ stars: 4 }).expect(200);
    assert.equal(upd.body.stars, 4);
    assert.equal(upd.body.comment, 'Great speaker');
    const prof = await a.get(`/api/users/${ids.users.marcus}`).expect(200);
    assert.equal(prof.body.rating_count, 1);
    assert.equal(prof.body.ratings[0].stars, 4);
    const mk = await as('marcus');
    await mk.patch(`/api/ratings/${r.body.id}`).send({ stars: 1 }).expect(403);
    await a.delete(`/api/ratings/${r.body.id}`).expect(204);
    const after = await a.get(`/api/users/${ids.users.marcus}`).expect(200);
    assert.equal(after.body.rating_count, 0);
  });

  test('cannot rate before return or with invalid stars', async () => {
    const a = await as('aisha');
    await a.post(`/api/requests/${ids.requests.overdue}/rating`).send({ stars: 5 }).expect(409);
    await a.post(`/api/requests/${ids.requests.karaoke}/rating`).send({ stars: 6 }).expect(400);
    await a.post(`/api/requests/${ids.requests.karaoke}/rating`).send({ stars: 0 }).expect(400);
  });
});

describe('cross-origin front end (GitHub Pages)', () => {
  test('Bearer token from login authenticates without cookies', async () => {
    const login = await request(app).post('/api/auth/login').send({ email: 'aisha@blockshare.test', password: SEED_PASSWORD }).expect(200);
    assert.match(login.body.token, /^[a-f0-9]{64}$/);
    const me = await request(app).get('/api/me').set('Authorization', `Bearer ${login.body.token}`).expect(200);
    assert.equal(me.body.email, 'aisha@blockshare.test');
    assert.ok(!('token' in me.body));
    await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${login.body.token}`).expect(204);
    await request(app).get('/api/me').set('Authorization', `Bearer ${login.body.token}`).expect(401);
  });

  test('CORS headers only for configured origins; preflight answered', async () => {
    const corsApp = createApp({ db, uploadsDir, today: () => TODAY, corsOrigins: ['https://keithfykai.github.io'] });
    const ok = await request(corsApp).options('/api/items').set('Origin', 'https://keithfykai.github.io')
      .set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'authorization').expect(204);
    assert.equal(ok.headers['access-control-allow-origin'], 'https://keithfykai.github.io');
    assert.match(ok.headers['access-control-allow-headers'], /Authorization/);
    const bad = await request(corsApp).get('/api/meta').set('Origin', 'https://evil.example').expect(200);
    assert.equal(bad.headers['access-control-allow-origin'], undefined);
  });

  test('sessions older than 30 days are rejected', async () => {
    const login = await request(app).post('/api/auth/login').send({ email: 'aisha@blockshare.test', password: SEED_PASSWORD }).expect(200);
    db.prepare("UPDATE sessions SET created_at = datetime('now', '-31 days') WHERE token = ?").run(login.body.token);
    await request(app).get('/api/me').set('Authorization', `Bearer ${login.body.token}`).expect(401);
  });
});

test('unknown API routes return JSON 404', async () => {
  const res = await request(app).get('/api/nope').expect(404);
  assert.equal(res.body.error, 'Not found');
});

test('sgToday uses Singapore time (UTC+8), not UTC', async () => {
  const { sgToday } = await import('../server/util.js');
  assert.equal(sgToday(new Date('2026-06-14T17:00:00Z')), '2026-06-15'); // 01:00 SGT next day
  assert.equal(sgToday(new Date('2026-06-14T15:59:00Z')), '2026-06-14'); // 23:59 SGT
});
