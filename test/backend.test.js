// CRUD + security tests against the Firebase emulators (run via `npm test`).
// Each test reseeds the emulators, signs in seed users through the real client SDK,
// and goes through backend.js — so Firestore security rules apply exactly as in the browser.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, collection,
  getDocs, query, where, serverTimestamp, writeBatch, setLogLevel,
} from 'firebase/firestore';
import { createBackend } from '../client/src/backend.js';
import { seed, clearEmulators, SEED_PASSWORD, PROJECT_ID } from '../scripts/seed.js';
import { getApps as adminApps } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore as adminDb } from 'firebase-admin/firestore';
import { sgToday, addDays, MAX_BLOCK_MEMBERS } from '../client/src/shared.js';

setLogLevel('silent'); // expected PERMISSION_DENIED errors would otherwise flood the output
const TODAY = sgToday();
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
let apps = [];
let n = 0;

function newApp() {
  const app = initializeApp({ apiKey: 'demo-api-key', projectId: PROJECT_ID, appId: 'demo-app' }, `t${n++}`);
  // emulators:exec sets these to the ports in firebase.test.json
  connectAuthEmulator(getAuth(app), `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(getFirestore(app), host, Number(port));
  apps.push(app);
  return app;
}

/** A signed-in client for a seed user: { call(method, url, body), db, uid }. */
async function as(key) {
  const app = newApp();
  const b = createBackend(app);
  await b.request('POST', '/api/auth/login', { email: `${key}@blockshare.test`, password: SEED_PASSWORD });
  return { call: b.request, db: getFirestore(app), uid: key };
}
function anon() {
  return createBackend(newApp());
}

/** Assert that a promise rejects with the given ApiError status. */
async function rejects(p, status, msg) {
  await assert.rejects(p, (e) => {
    assert.equal(e.status, status, `expected ${status}, got ${e.status}: ${e.message}`);
    if (msg) assert.match(e.message, msg);
    return true;
  });
}
/** Assert a raw Firestore operation is blocked by the security rules. */
async function denied(p) {
  await assert.rejects(p, (e) => e.code === 'permission-denied');
}

beforeEach(async () => {
  await clearEmulators();
  await seed({ today: TODAY });
});
afterEach(async () => {
  await Promise.all(apps.map((a) => deleteApp(a)));
  apps = [];
});

describe('auth & profile (users CRUD)', () => {
  test('signup joins an existing block by postal code', async () => {
    const b = anon();
    const me = await b.request('POST', '/api/auth/signup', { name: 'New Neighbour', email: 'new@blockshare.test', password: 'password123', postal_code: '560123', unit: '#09-101' });
    assert.equal(me.block.postal_code, '560123');
    assert.equal(me.block.name, 'Blk 123 Ang Mo Kio Ave 6');
    assert.equal((await b.request('GET', '/api/me')).email, 'new@blockshare.test');
    assert.equal((await b.request('GET', '/api/blocks/560123')).member_count, 6);
  });

  test('signup with a new postal code creates the block', async () => {
    const me = await anon().request('POST', '/api/auth/signup', { name: 'Pioneer', email: 'p@blockshare.test', password: 'password123', postal_code: '650789', block_name: 'Blk 789 Bukit Batok' });
    assert.equal(me.block.name, 'Blk 789 Bukit Batok');
  });

  test('signup validates input and rejects duplicate email', async () => {
    const b = anon();
    await rejects(b.request('POST', '/api/auth/signup', { name: 'X', email: 'x@y.z', password: 'short', postal_code: '560123' }), 400);
    await rejects(b.request('POST', '/api/auth/signup', { name: 'X', email: 'x@y.z', password: 'password123', postal_code: '5601' }), 400);
    await rejects(b.request('POST', '/api/auth/signup', { name: 'X', email: 'aisha@blockshare.test', password: 'password123', postal_code: '560123' }), 409);
  });

  test(`a block holds at most ${MAX_BLOCK_MEMBERS} residents`, async () => {
    for (let i = 5; i < MAX_BLOCK_MEMBERS; i++) {
      await anon().request('POST', '/api/auth/signup', { name: `R${i}`, email: `r${i}@blockshare.test`, password: 'password123', postal_code: '560123' });
    }
    const info = await anon().request('GET', '/api/blocks/560123');
    assert.equal(info.member_count, MAX_BLOCK_MEMBERS);
    assert.equal(info.full, true);
    await rejects(anon().request('POST', '/api/auth/signup', { name: 'Extra', email: 'extra@blockshare.test', password: 'password123', postal_code: '560123' }), 409, /maximum of 10/);
    await anon().request('POST', '/api/auth/signup', { name: 'TP', email: 'tp@blockshare.test', password: 'password123', postal_code: '310456' });
  });

  test('rules: the cap holds even if the app is bypassed', async () => {
    // fill the block to 10, then try to write an 11th profile + counter directly
    for (let i = 5; i < MAX_BLOCK_MEMBERS; i++) {
      await anon().request('POST', '/api/auth/signup', { name: `R${i}`, email: `r${i}@blockshare.test`, password: 'password123', postal_code: '560123' });
    }
    const app = newApp();
    const { createUserWithEmailAndPassword } = await import('firebase/auth');
    const cred = await createUserWithEmailAndPassword(getAuth(app), 'sneaky@blockshare.test', 'password123');
    const db = getFirestore(app);
    const batch = writeBatch(db);
    batch.update(doc(db, 'blocks/560123'), { memberCount: 11 });
    batch.set(doc(db, `users/${cred.user.uid}`), { block_id: '560123', name: 'Sneaky', unit: '', bio: '', created_at: serverTimestamp() });
    await denied(batch.commit());
    // and a profile without bumping the counter is refused too
    await denied(setDoc(doc(db, `users/${cred.user.uid}`), { block_id: '560123', name: 'Sneaky', unit: '', bio: '', created_at: serverTimestamp() }));
  });

  test('login rejects wrong password; logout ends the session', async () => {
    await rejects(anon().request('POST', '/api/auth/login', { email: 'aisha@blockshare.test', password: 'nope1234' }), 401);
    const a = await as('aisha');
    await a.call('GET', '/api/me');
    await a.call('POST', '/api/auth/logout');
    await rejects(a.call('GET', '/api/me'), 401);
  });

  test('logged-out calls get 401', async () => {
    const b = anon();
    await rejects(b.request('GET', '/api/items'), 401);
    await rejects(b.request('GET', '/api/requests'), 401);
    await rejects(b.request('PATCH', '/api/me', { name: 'x' }), 401);
  });

  test('read neighbours and a profile with ratings; other blocks are hidden (404)', async () => {
    const a = await as('aisha');
    const list = await a.call('GET', '/api/users');
    assert.equal(list.length, 5);
    const prof = await a.call('GET', '/api/users/aisha');
    assert.equal(prof.rating_count, 2);
    assert.equal(prof.items.length, 4);
    await rejects(a.call('GET', '/api/users/daniel'), 404);
    await denied(getDoc(doc(a.db, 'users/daniel')));
  });

  test('update profile and change password', async () => {
    const a = await as('aisha');
    const res = await a.call('PATCH', '/api/me', { name: 'Aisha R.', unit: '#05-113', bio: 'Hello' });
    assert.equal(res.name, 'Aisha R.');
    await rejects(a.call('PATCH', '/api/me', { name: '' }), 400);
    await rejects(a.call('PATCH', '/api/me', { current_password: 'wrongpass', new_password: 'newpassword1' }), 400);
    await a.call('PATCH', '/api/me', { current_password: SEED_PASSWORD, new_password: 'newpassword1' });
    await anon().request('POST', '/api/auth/login', { email: 'aisha@blockshare.test', password: 'newpassword1' });
    // rules: can't edit someone else's profile or move blocks
    await denied(updateDoc(doc(a.db, 'users/ben'), { name: 'hacked' }));
    await denied(updateDoc(doc(a.db, 'users/aisha'), { block_id: '310456' }));
  });

  test('delete account: needs password, blocked by active loans, keeps neighbours\' history', async () => {
    const ben = await as('ben'); // ben has an active borrowed loan
    await rejects(ben.call('DELETE', '/api/me', { password: SEED_PASSWORD }), 409);

    const ml = await as('meiling');
    await rejects(ml.call('DELETE', '/api/me', { password: 'wrongpass' }), 400);
    await ml.call('DELETE', '/api/me', { password: SEED_PASSWORD });
    await rejects(anon().request('POST', '/api/auth/login', { email: 'meiling@blockshare.test', password: SEED_PASSWORD }), 401);
    const a = await as('aisha');
    assert.equal((await a.call('GET', '/api/users')).length, 4);
    assert.equal((await anon().request('GET', '/api/blocks/560123')).member_count, 4);
    // the returned ladder loan and Mei Ling's rating of Aisha survive
    const loan = await a.call('GET', '/api/requests/ladder');
    assert.equal(loan.borrower_name, 'Former resident');
    assert.equal((await a.call('GET', '/api/users/aisha')).rating_count, 2);
    assert.ok(!(await a.call('GET', '/api/items')).some((i) => i.owner_id === 'meiling'));
  });
});

describe('items CRUD', () => {
  test('create and read back, with and without a photo', async () => {
    const a = await as('aisha');
    const it = await a.call('POST', '/api/items', { title: 'Tile cutter', category: 'tools', condition: 'good', max_days: '2', description: 'Manual' });
    assert.equal(it.status, 'available');
    const got = await a.call('GET', `/api/items/${it.id}`);
    assert.equal(got.owner.name, 'Aisha Rahman');
    const withPhoto = await a.call('POST', '/api/items', { title: 'Pic item', category: 'others', photo_data: PNG });
    assert.equal(withPhoto.photo_url, PNG);
    const ben = await as('ben');
    assert.equal((await ben.call('GET', `/api/items/${withPhoto.id}`)).photo_url, PNG);
  });

  test('create validates input', async () => {
    const a = await as('aisha');
    await rejects(a.call('POST', '/api/items', { title: '', category: 'tools' }), 400);
    await rejects(a.call('POST', '/api/items', { title: 'X', category: 'spaceships' }), 400);
    await rejects(a.call('POST', '/api/items', { title: 'X', category: 'tools', max_days: 99 }), 400);
    await rejects(a.call('POST', '/api/items', { title: 'X', category: 'tools', photo_data: 'data:text/html;base64,PGI+' }), 400);
  });

  test('list is block-scoped and supports search, category and owner filters', async () => {
    const a = await as('aisha');
    const all = await a.call('GET', '/api/items');
    assert.equal(all.length, 14);
    assert.ok(!all.some((i) => i.title === 'Garment steamer'));
    assert.deepEqual((await a.call('GET', '/api/items?q=tent')).map((i) => i.title), ['4-person camping tent']);
    assert.equal((await a.call('GET', '/api/items?category=kitchen')).length, 2);
    assert.equal((await a.call('GET', '/api/items?owner=me')).length, 4);
    const avail = await a.call('GET', '/api/items?available=1');
    assert.ok(avail.every((i) => i.status === 'available'));
    assert.ok(!avail.some((i) => i.id === 'drill'));
  });

  test('items in another block are invisible (404 / rules)', async () => {
    const a = await as('aisha');
    await rejects(a.call('GET', '/api/items/steamer'), 404);
    await rejects(a.call('PATCH', '/api/items/steamer', { title: 'x' }), 404);
    await rejects(a.call('DELETE', '/api/items/steamer'), 404);
    await denied(getDoc(doc(a.db, 'items/steamer')));
    await denied(getDocs(query(collection(a.db, 'items'), where('block_id', '==', '310456'))));
  });

  test('update: owner can edit and replace photo; others get 403 / rules deny', async () => {
    const a = await as('aisha');
    const res = await a.call('PATCH', '/api/items/mixer', { title: 'Kitchen stand mixer', available: false });
    assert.equal(res.title, 'Kitchen stand mixer');
    assert.equal(res.status, 'paused');
    const withPhoto = await a.call('PATCH', '/api/items/mixer', { photo_data: PNG });
    assert.equal(withPhoto.photo_url, PNG);
    assert.equal((await getDoc(doc(a.db, 'items/mixer'))).data().photo_id !== 'seed-mixer', true);
    await denied(getDoc(doc(a.db, 'photos/seed-mixer'))); // old photo deleted (reading a missing doc is denied)
    const ben = await as('ben');
    await rejects(ben.call('PATCH', '/api/items/mixer', { title: 'mine now' }), 403);
    await denied(updateDoc(doc(ben.db, 'items/mixer'), { title: 'mine now', updated_at: serverTimestamp() }));
  });

  test('delete is a soft delete: owner only, blocked during a loan, history and ratings kept', async () => {
    const a = await as('aisha');
    const ben = await as('ben');
    await rejects(ben.call('DELETE', '/api/items/mixer'), 403);
    await rejects(a.call('DELETE', '/api/items/drill'), 409); // borrowed by ben
    await a.call('DELETE', '/api/items/mixer');
    await rejects(a.call('GET', '/api/items/mixer'), 404);
    assert.ok(!(await a.call('GET', '/api/items?owner=me')).some((i) => i.id === 'mixer'));
    // pending request on the air fryer gets declined, not erased
    await a.call('DELETE', '/api/items/airfryer');
    const mk = await as('marcus');
    const r = await mk.call('GET', '/api/requests/airfryer');
    assert.equal(r.status, 'declined');
    assert.equal(r.item_deleted, true);
    // returned ladder loan keeps its ratings
    await a.call('DELETE', '/api/items/ladder');
    const prof = await a.call('GET', '/api/users/aisha');
    assert.equal(prof.rating_count, 2);
    assert.equal((await a.call('GET', '/api/requests/ladder')).item_deleted, true);
    // rules: items can't be hard-deleted
    await denied(deleteDoc(doc(a.db, 'items/tables')));
  });
});

describe('borrow requests / loans CRUD', () => {
  test('create a request; both sides see it; the note becomes the first message', async () => {
    const ben = await as('ben');
    const r = await ben.call('POST', '/api/requests', { item_id: 'mixer', start_date: addDays(TODAY, 1), end_date: addDays(TODAY, 2), note: 'Baking a cake!' });
    assert.equal(r.status, 'pending');
    assert.equal(r.role, 'borrower');
    const a = await as('aisha');
    const incoming = await a.call('GET', '/api/requests?role=incoming');
    assert.ok(incoming.some((x) => x.id === r.id && x.role === 'lender'));
    assert.equal((await a.call('GET', `/api/requests/${r.id}/messages`))[0].body, 'Baking a cake!');
  });

  test('create validates: own item, past dates, too long, overlap, duplicates, other block', async () => {
    const a = await as('aisha');
    const ben = await as('ben');
    await rejects(a.call('POST', '/api/requests', { item_id: 'mixer', start_date: TODAY, end_date: TODAY }), 400);
    await rejects(ben.call('POST', '/api/requests', { item_id: 'mixer', start_date: addDays(TODAY, -1), end_date: TODAY }), 400);
    await rejects(ben.call('POST', '/api/requests', { item_id: 'mixer', start_date: TODAY, end_date: addDays(TODAY, 10) }), 400);
    await rejects(ben.call('POST', '/api/requests', { item_id: 'projector', start_date: addDays(TODAY, 2), end_date: addDays(TODAY, 3) }), 409);
    await ben.call('POST', '/api/requests', { item_id: 'mixer', start_date: TODAY, end_date: TODAY });
    await rejects(ben.call('POST', '/api/requests', { item_id: 'mixer', start_date: addDays(TODAY, 1), end_date: addDays(TODAY, 1) }), 409);
    await rejects(ben.call('POST', '/api/requests', { item_id: 'steamer', start_date: TODAY, end_date: TODAY }), 404);
  });

  test('rules: requests must be honest (own id, pending, valid dates, real owner)', async () => {
    const ben = await as('ben');
    const base = { item_id: 'mixer', borrower_id: 'ben', lender_id: 'aisha', block_id: '560123', start_date: TODAY, end_date: TODAY, note: '', status: 'pending', created_at: serverTimestamp(), updated_at: serverTimestamp() };
    await setDoc(doc(ben.db, 'requests/ok'), base); // baseline passes
    await denied(setDoc(doc(ben.db, 'requests/a'), { ...base, status: 'approved' }));
    await denied(setDoc(doc(ben.db, 'requests/b'), { ...base, borrower_id: 'priya' }));
    await denied(setDoc(doc(ben.db, 'requests/c'), { ...base, lender_id: 'priya' }));
    await denied(setDoc(doc(ben.db, 'requests/d'), { ...base, start_date: addDays(TODAY, -2) }));
    await denied(setDoc(doc(ben.db, 'requests/e'), { ...base, end_date: addDays(TODAY, 30) }));
  });

  test('full lifecycle: approve → borrowed → returned, with role checks and illegal transitions', async () => {
    const a = await as('aisha');
    const mk = await as('marcus');
    await rejects(mk.call('PATCH', '/api/requests/airfryer', { status: 'approved' }), 403);
    await rejects(a.call('PATCH', '/api/requests/airfryer', { status: 'returned' }), 409);
    await denied(updateDoc(doc(mk.db, 'requests/airfryer'), { status: 'approved', updated_at: serverTimestamp() }));
    await denied(updateDoc(doc(a.db, 'requests/airfryer'), { status: 'returned', updated_at: serverTimestamp() }));
    assert.equal((await a.call('PATCH', '/api/requests/airfryer', { status: 'approved' })).status, 'approved');
    // approval reserves the dates on the item for everyone
    const priya = await as('priya');
    assert.equal((await priya.call('GET', '/api/items/airfryer')).bookings.length, 1);
    assert.equal((await a.call('PATCH', '/api/requests/airfryer', { status: 'borrowed' })).status, 'borrowed');
    await rejects(mk.call('PATCH', '/api/requests/airfryer', { status: 'returned' }), 403);
    assert.equal((await a.call('PATCH', '/api/requests/airfryer', { status: 'returned' })).status, 'returned');
    await rejects(a.call('PATCH', '/api/requests/airfryer', { status: 'pending' }), 409);
    assert.equal((await priya.call('GET', '/api/items/airfryer')).bookings.length, 0);
  });

  test('borrower can edit dates while pending, and cancel', async () => {
    const mk = await as('marcus');
    const a = await as('aisha');
    const r = await mk.call('PATCH', '/api/requests/airfryer', { start_date: addDays(TODAY, 3), end_date: addDays(TODAY, 5) });
    assert.equal(r.start_date, addDays(TODAY, 3));
    await rejects(a.call('PATCH', '/api/requests/airfryer', { end_date: addDays(TODAY, 4) }), 403);
    await mk.call('PATCH', '/api/requests/airfryer', { status: 'cancelled' });
    await rejects(mk.call('PATCH', '/api/requests/airfryer', { start_date: addDays(TODAY, 3) }), 409);
  });

  test('overdue is computed from the Singapore date', async () => {
    const a = await as('aisha');
    const r = await a.call('GET', '/api/requests/overdue');
    assert.equal(r.overdue, true);
    assert.equal(r.days_left, -1);
    assert.equal((await (await as('ben')).call('GET', '/api/requests/tent')).overdue, false);
  });

  test('only participants can read a request', async () => {
    const mk = await as('marcus');
    await rejects(mk.call('GET', '/api/requests/overdue'), 404);
    await rejects(mk.call('GET', '/api/requests/overdue/messages'), 404);
    await denied(getDoc(doc(mk.db, 'requests/overdue')));
    await denied(getDocs(collection(mk.db, 'requests/overdue/messages')));
  });

  test('delete: allowed for pending/declined/cancelled, not for active or returned', async () => {
    const ben = await as('ben');
    const a = await as('aisha');
    await rejects(ben.call('DELETE', '/api/requests/overdue'), 409);
    await rejects(a.call('DELETE', '/api/requests/ladder'), 409);
    await denied(deleteDoc(doc(a.db, 'requests/ladder')));
    await (await as('meiling')).call('DELETE', '/api/requests/bike');
    const pr = await as('priya');
    await pr.call('DELETE', '/api/requests/boardgame');
    await rejects(pr.call('GET', '/api/requests/boardgame'), 404);
  });
});

describe('messages CRUD', () => {
  test('participants can post, read, edit and delete their own messages', async () => {
    const a = await as('aisha');
    const pr = await as('priya');
    const m = await a.call('POST', '/api/requests/projector/messages', { body: 'See you at 7pm' });
    assert.equal(m.sender_name, 'Aisha Rahman');
    assert.equal((await pr.call('GET', '/api/requests/projector/messages')).at(-1).body, 'See you at 7pm');
    assert.equal((await a.call('PATCH', `/api/messages/${m.id}`, { body: 'See you at 8pm' })).body, 'See you at 8pm');
    await rejects(pr.call('PATCH', `/api/messages/${m.id}`, { body: 'hijack' }), 403);
    await rejects(pr.call('DELETE', `/api/messages/${m.id}`), 403);
    await a.call('DELETE', `/api/messages/${m.id}`);
    await rejects(a.call('POST', '/api/requests/projector/messages', { body: '   ' }), 400);
  });

  test('non-participants cannot post (app or raw write)', async () => {
    const mk = await as('marcus');
    await rejects(mk.call('POST', '/api/requests/projector/messages', { body: 'hi' }), 404);
    await denied(setDoc(doc(mk.db, 'requests/projector/messages/x'), { sender_id: 'marcus', body: 'hi', created_at: serverTimestamp() }));
  });
});

describe('ratings CRUD', () => {
  test('rate after return, once; edit and delete own rating; shows on profile', async () => {
    const a = await as('aisha');
    const r = await a.call('POST', '/api/requests/karaoke/rating', { stars: 5, comment: 'Great speaker' });
    assert.equal(r.ratee_id, 'marcus');
    await rejects(a.call('POST', '/api/requests/karaoke/rating', { stars: 4 }), 409);
    const upd = await a.call('PATCH', `/api/ratings/${r.id}`, { stars: 4 });
    assert.equal(upd.stars, 4);
    assert.equal(upd.comment, 'Great speaker');
    const prof = await a.call('GET', '/api/users/marcus');
    assert.equal(prof.rating_count, 1);
    assert.equal(prof.ratings[0].stars, 4);
    const mk = await as('marcus');
    await rejects(mk.call('PATCH', `/api/ratings/${r.id}`, { stars: 1 }), 403);
    await a.call('DELETE', `/api/ratings/${r.id}`);
    assert.equal((await a.call('GET', '/api/users/marcus')).rating_count, 0);
  });

  test('cannot rate before return, twice, or with invalid stars (app and rules)', async () => {
    const a = await as('aisha');
    await rejects(a.call('POST', '/api/requests/overdue/rating', { stars: 5 }), 409);
    await rejects(a.call('POST', '/api/requests/karaoke/rating', { stars: 6 }), 400);
    const fake = { request_id: 'overdue', rater_id: 'aisha', ratee_id: 'ben', ratee_role: 'borrower', block_id: '560123', item_title: 'Cordless drill + bit set', stars: 1, comment: '', created_at: serverTimestamp() };
    await denied(setDoc(doc(a.db, 'ratings/overdue_aisha'), fake)); // loan not returned yet
    const ok = { ...fake, request_id: 'karaoke', ratee_id: 'marcus', ratee_role: 'lender', item_title: 'Karaoke speaker + 2 mics', stars: 5 };
    await denied(setDoc(doc(a.db, 'ratings/karaoke_aisha'), { ...ok, ratee_id: 'priya' })); // wrong person
    await denied(setDoc(doc(a.db, 'ratings/karaoke_aisha'), { ...ok, stars: 9 }));
    await denied(setDoc(doc(a.db, 'ratings/karaoke_ben'), ok)); // id must be <request>_<me>
    await setDoc(doc(a.db, 'ratings/karaoke_aisha'), ok); // the honest one is allowed
  });
});

test('sgToday uses Singapore time (UTC+8), not UTC', () => {
  assert.equal(sgToday(new Date('2026-06-14T17:00:00Z')), '2026-06-15');
  assert.equal(sgToday(new Date('2026-06-14T15:59:00Z')), '2026-06-14');
});

describe('edge cases and error paths', () => {
  test('routing, meta and block lookup', async () => {
    const b = anon();
    await rejects(b.request('GET', '/api/nope'), 404);
    await rejects(b.request('PUT', '/api/meta'), 404);
    const meta = await b.request('GET', '/api/meta');
    assert.equal(meta.today, TODAY);
    assert.equal(meta.max_block_members, MAX_BLOCK_MEMBERS);
    assert.equal((await b.request('GET', '/api/blocks/12ab')).exists, false);
    assert.equal((await b.request('GET', '/api/blocks/999999')).exists, false);
    const blk = await b.request('GET', '/api/blocks/560123');
    assert.deepEqual([blk.exists, blk.member_count, blk.full], [true, 5, false]);
  });

  test('signup: validation, custom block name, and login normalises the email', async () => {
    const b = anon();
    const base = { name: 'Neo', email: 'neo@blockshare.test', password: 'password123', postal_code: '520001' };
    await rejects(b.request('POST', '/api/auth/signup', { ...base, email: 'not-an-email' }), 400, /valid email/);
    await rejects(b.request('POST', '/api/auth/signup', { ...base, postal_code: '52A001' }), 400, /6 digits/);
    await rejects(b.request('POST', '/api/auth/signup', { ...base, name: '  ' }), 400, /Name is required/);
    await rejects(b.request('POST', '/api/auth/signup', { ...base, name: 'x'.repeat(61) }), 400, /at most 60/);
    const me = await b.request('POST', '/api/auth/signup', { ...base, block_name: 'Blk 1 Tampines' });
    assert.equal(me.block.name, 'Blk 1 Tampines');
    await b.request('POST', '/api/auth/logout');
    assert.equal((await b.request('POST', '/api/auth/login', { email: '  NEO@BlockShare.test ', password: 'password123' })).name, 'Neo');
  });

  test('signup removes the new login if the profile write fails', async () => {
    // A corrupt block doc makes the signup transaction fail after the Auth account exists.
    await adminDb(adminApps()[0]).doc('blocks/777777').set({ postal_code: '777777', name: 'Broken', memberCount: 'x' });
    const b = anon();
    await assert.rejects(b.request('POST', '/api/auth/signup', { name: 'Zed', email: 'zed@blockshare.test', password: 'password123', postal_code: '777777' }));
    await rejects(anon().request('POST', '/api/auth/login', { email: 'zed@blockshare.test', password: 'password123' }), 401);
  });

  test('login without a profile is refused and signed out', async () => {
    await adminAuth(adminApps()[0]).createUser({ uid: 'ghost', email: 'ghost@blockshare.test', password: 'password123' });
    const b = anon();
    await rejects(b.request('POST', '/api/auth/login', { email: 'ghost@blockshare.test', password: 'password123' }), 401, /log in/);
    assert.equal(b.auth.currentUser, null);
  });

  test('profile: partial updates and password checks', async () => {
    const a = await as('aisha');
    const me = await a.call('PATCH', '/api/me', { bio: 'Now lending a sewing machine too.' });
    assert.equal(me.bio, 'Now lending a sewing machine too.');
    assert.equal(me.name, 'Aisha Rahman');
    await rejects(a.call('PATCH', '/api/me', { new_password: 'short' }), 400, /at least 8/);
    await rejects(a.call('PATCH', '/api/me', { new_password: 'longenough1' }), 400, /Current password is wrong/);
    await rejects(a.call('DELETE', '/api/me', {}), 400, /current password/);
  });

  test('items: FormData body, photo data validation, remove photo, filters', async () => {
    const a = await as('aisha');
    const fd = new FormData();
    for (const [k, v] of Object.entries({ title: 'Sewing machine', category: 'others', condition: 'fair', max_days: '5', available: 'false', photo_data: PNG })) fd.append(k, v);
    const it = await a.call('POST', '/api/items', fd);
    assert.equal(it.status, 'paused');
    assert.equal(it.max_days, 5);
    assert.equal(it.photo_url, PNG);
    await rejects(a.call('POST', '/api/items', { title: 'X', category: 'others', photo_data: 'data:image/gif;base64,AAAA' }), 400, /JPG, PNG or WebP/);
    await rejects(a.call('POST', '/api/items', { title: 'X', category: 'others', photo_data: `data:image/png;base64,${'A'.repeat(800000)}` }), 413);
    await rejects(a.call('POST', '/api/items', { title: 'X', category: 'others', condition: 'broken' }), 400, /condition/);

    const noPhoto = await a.call('PATCH', `/api/items/${it.id}`, { remove_photo: '1' });
    assert.equal(noPhoto.photo_url, null);
    await rejects(a.call('PATCH', `/api/items/${it.id}`, { title: '' }), 400, /Title is required/);

    // drill and tent are on loan, the new item is paused: none show up as available
    const avail = (await a.call('GET', '/api/items?available=1')).map((i) => i.id);
    assert.ok(!avail.includes('drill') && !avail.includes('tent') && !avail.includes(it.id));
    assert.ok(avail.includes('ladder'));
    const mine = await a.call('GET', '/api/items?owner=me');
    assert.ok(mine.every((i) => i.owner_id === 'aisha'));
    assert.equal((await a.call('GET', '/api/items/drill')).on_loan_until, addDays(TODAY, -1));
    // a borrower sees their own open request on the item page
    const mk = await as('marcus');
    assert.deepEqual((await mk.call('GET', '/api/items/airfryer')).my_request, { id: 'airfryer', status: 'pending' });
    // paused items can't be requested
    await rejects(mk.call('POST', '/api/requests', { item_id: it.id, start_date: TODAY, end_date: TODAY }), 409, /not available/);
  });

  test('items: photo uploads are compressed in the browser', async (t) => {
    const a = await as('aisha');
    let urls = [];
    const canvas = { getContext: () => ({ drawImage() {} }), toDataURL: (_type, q) => urls.shift() ?? `data:image/jpeg;base64,${q}` };
    globalThis.createImageBitmap = async () => ({ width: 1600, height: 1200 });
    globalThis.document = { createElement: () => canvas };
    t.after(() => { delete globalThis.createImageBitmap; delete globalThis.document; });
    const file = (type, size) => new File([new Uint8Array(size)], 'photo', { type });
    const body = (photo) => ({ title: 'Iron', category: 'others', photo });

    await rejects(a.call('POST', '/api/items', body(file('image/gif', 10))), 400, /JPG, PNG or WebP/);
    await rejects(a.call('POST', '/api/items', body(file('image/png', 5 * 1024 * 1024 + 1))), 413, /5 MB/);

    const big = `data:image/jpeg;base64,${'A'.repeat(700000)}`;
    urls = [big, 'data:image/jpeg;base64,QUJD'];
    const it = await a.call('POST', '/api/items', body(file('image/png', 10)));
    assert.equal(it.photo_url, 'data:image/jpeg;base64,QUJD'); // falls back to a lower quality
    assert.deepEqual([canvas.width, canvas.height], [800, 600]);

    urls = [big, big, big, big];
    await rejects(a.call('POST', '/api/items', body(file('image/png', 10))), 413, /too detailed/);
  });

  test('requests: filters, partial edits and date validation', async () => {
    const a = await as('aisha');
    const incoming = await a.call('GET', '/api/requests?role=incoming');
    assert.ok(incoming.length && incoming.every((r) => r.lender_id === 'aisha'));
    const outgoing = await a.call('GET', '/api/requests?role=outgoing');
    assert.ok(outgoing.length && outgoing.every((r) => r.borrower_id === 'aisha'));
    assert.deepEqual((await a.call('GET', '/api/requests?status=pending')).map((r) => r.id), ['airfryer']);

    const mk = await as('marcus');
    const r = await mk.call('PATCH', '/api/requests/airfryer', { note: 'Changed my mind on the recipe' });
    assert.equal(r.note, 'Changed my mind on the recipe');
    assert.equal(r.start_date, addDays(TODAY, 2));
    assert.equal((await mk.call('PATCH', '/api/requests/airfryer', { end_date: addDays(TODAY, 3) })).end_date, addDays(TODAY, 3));
    await rejects(mk.call('PATCH', '/api/requests/airfryer', { end_date: addDays(TODAY, 1) }), 400, /on or after/);
    await rejects(mk.call('PATCH', '/api/requests/airfryer', { start_date: 'tomorrow' }), 400, /YYYY-MM-DD/);
    await rejects(mk.call('GET', '/api/requests/does-not-exist'), 404);
  });

  test('messages and ratings: bad ids and other people\'s entries', async () => {
    const a = await as('aisha');
    const ben = await as('ben');
    await rejects(a.call('PATCH', '/api/messages/nope', { body: 'x' }), 404);
    await rejects(a.call('PATCH', '/api/messages/overdue~missing', { body: 'x' }), 404);
    await rejects(a.call('DELETE', '/api/messages/overdue~m0'), 403); // Ben's message
    await rejects(ben.call('POST', '/api/requests/overdue/messages', { body: '   ' }), 400, /required/);

    await rejects(a.call('DELETE', '/api/ratings/nope'), 404);
    await rejects(a.call('PATCH', '/api/ratings/ladder_meiling', { stars: 1 }), 403);
    const edited = await a.call('PATCH', '/api/ratings/ladder_aisha', { comment: 'Returned early, too!' });
    assert.deepEqual([edited.stars, edited.comment], [5, 'Returned early, too!']);
  });
});
