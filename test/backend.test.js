// CRUD + security tests against the Firebase emulators (run via `npm test`).
// Each test reseeds the emulators, signs in seed users through the real client SDK,
// and goes through backend.js — so Firestore security rules apply exactly as in the browser.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, collection,
  getDocs, query, where, serverTimestamp, writeBatch, setLogLevel,
} from 'firebase/firestore';
import { getApps } from 'firebase-admin/app';
import { getAuth as adminGetAuth } from 'firebase-admin/auth';
import { getFirestore as adminDb } from 'firebase-admin/firestore';
import { createBackend } from '../client/src/backend.js';
import { adminTools } from '../scripts/admin.js';
import { seed, clearEmulators, SEED_PASSWORD, PROJECT_ID } from '../scripts/seed.js';
import { sgToday, addDays, MAX_BLOCK_MEMBERS } from '../client/src/shared.js';

setLogLevel('silent'); // expected PERMISSION_DENIED errors would otherwise flood the output
let TODAY; // set per test, so a run that crosses Singapore midnight stays consistent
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

const adminAuth = () => (getApps()[0] ? adminGetAuth(getApps()[0]) : null);

/** Sign up and mark the email verified (as if the link in the email was clicked). Returns the client. */
async function verifiedSignup(email) {
  const b = anon();
  const state = await b.request('POST', '/api/auth/signup', { email, password: 'password123' });
  assert.equal(state.email_verified, false);
  assert.equal(state.block, null);
  await adminAuth().updateUser(b.auth.currentUser.uid, { emailVerified: true });
  const after = await b.request('POST', '/api/auth/verify/check');
  assert.equal(after.email_verified, true);
  return b;
}

/** A fresh invite code from a seed resident. */
async function inviteFrom(key) {
  return (await (await as(key)).call('POST', '/api/invites')).code;
}

/** Sign up, verify and join `postal` (with an invite from `inviter` if given). */
async function joinBlock(email, postal, { inviter, ...extra } = {}) {
  const b = await verifiedSignup(email);
  const invite = inviter ? await inviteFrom(inviter) : undefined;
  return { b, me: await b.request('POST', '/api/blocks/join', { name: email.split('@')[0], postal_code: postal, invite, ...extra }) };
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
  TODAY = sgToday();
  await clearEmulators();
  await seed({ today: TODAY });
});
afterEach(async () => {
  await Promise.all(apps.map((a) => deleteApp(a)));
  apps = [];
});

describe('auth & profile (users CRUD)', () => {
  test('signup creates an unverified login; nothing is readable until the email is verified', async () => {
    const b = anon();
    const st = await b.request('POST', '/api/auth/signup', { email: 'new@blockshare.test', password: 'password123' });
    assert.deepEqual([st.email_verified, st.block], [false, null]);
    assert.equal((await b.request('GET', '/api/me')).email_verified, false);
    await rejects(b.request('GET', '/api/items'), 403, /verify/i);
    await rejects(b.request('POST', '/api/blocks/join', { name: 'N', postal_code: '650789' }), 403, /verify/i);
    // rules: an unverified login can't read a block's residents or create a profile/block directly
    await denied(getDocs(query(collection(getFirestore(b.auth.app), 'users'), where('block_id', '==', '560123'))));
    const db = getFirestore(b.auth.app);
    const batch = writeBatch(db);
    batch.set(doc(db, 'blocks/650789'), { postal_code: '650789', name: 'Squat', memberCount: 1, created_at: serverTimestamp() });
    batch.set(doc(db, `users/${b.auth.currentUser.uid}`), { block_id: '650789', name: 'N', unit: '', bio: '', created_at: serverTimestamp() });
    await denied(batch.commit());
    // a verification email was sent (emulator records it)
    const oob = await (await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/oobCodes`)).json();
    assert.ok(oob.oobCodes.some((c) => c.email === 'new@blockshare.test' && c.requestType === 'VERIFY_EMAIL'));
  });

  test('joining an existing block needs a one-time invite from a resident', async () => {
    const b = await verifiedSignup('new@blockshare.test');
    const join = (invite) => b.request('POST', '/api/blocks/join', { name: 'New Neighbour', postal_code: '560123', unit: '#09-101', invite });
    await rejects(join(undefined), 400, /invite code/);
    await rejects(join('ABCDEFGHJK'), 403, /invalid or has expired/);
    const code = await inviteFrom('aisha');
    const me = await join(code.toLowerCase().replace(/(.{5})/, '$1-')); // forgiving about case and dashes
    assert.equal(me.block.postal_code, '560123');
    assert.equal(me.block.name, 'Blk 123 Ang Mo Kio Ave 6');
    assert.equal((await b.request('GET', '/api/blocks/560123')).member_count, 6);
    // the code is used up
    const b2 = await verifiedSignup('second@blockshare.test');
    await rejects(b2.request('POST', '/api/blocks/join', { name: 'Second', postal_code: '560123', invite: code }), 403);
    await rejects(join(code), 409, /already joined/);
  });

  test('invites expire after 7 days, and can be listed and revoked by their creator', async () => {
    const a = await as('aisha');
    const old = (await a.call('POST', '/api/invites')).code;
    const live = (await a.call('POST', '/api/invites')).code;
    const revoked = (await a.call('POST', '/api/invites')).code;
    await adminDb().doc(`blocks/560123/invites/${old}`).update({ created_at: new Date(Date.now() - 8 * 86400000) });
    await a.call('DELETE', `/api/invites/${revoked}`);
    await rejects((await as('ben')).call('DELETE', `/api/invites/${live}`), 404); // not Ben's
    const b = await verifiedSignup('late@blockshare.test');
    await rejects(b.request('POST', '/api/blocks/join', { name: 'Late', postal_code: '560123', invite: old }), 403);
    await rejects(b.request('POST', '/api/blocks/join', { name: 'Late', postal_code: '560123', invite: revoked }), 403);
    assert.deepEqual((await a.call('GET', '/api/invites')).map((i) => i.code), [live]); // the expired one is tidied away
    await b.request('POST', '/api/blocks/join', { name: 'Late', postal_code: '560123', invite: live });
  });

  test('rules: invites are private to the block and only usable while joining', async () => {
    const code = await inviteFrom('aisha');
    const daniel = await as('daniel'); // another block
    await denied(getDoc(doc(daniel.db, `blocks/560123/invites/${code}`)));
    await denied(getDocs(collection(daniel.db, 'blocks/560123/invites')));
    await denied(deleteDoc(doc(daniel.db, `blocks/560123/invites/${code}`)));
    await denied(setDoc(doc(daniel.db, 'blocks/560123/invites/ABCDEFGHJK'), { created_by: 'daniel', created_at: serverTimestamp() }));
    const ben = await as('ben');
    await denied(setDoc(doc(ben.db, 'blocks/560123/invites/short'), { created_by: 'ben', created_at: serverTimestamp() }));
    await denied(setDoc(doc(ben.db, 'blocks/560123/invites/ABCDEFGHJK'), { created_by: 'aisha', created_at: serverTimestamp() }));
    // a newcomer can't join with a profile that skips using the invite up
    const b = await verifiedSignup('raw@blockshare.test');
    const db = getFirestore(b.auth.app);
    const uid = b.auth.currentUser.uid;
    const prof = { block_id: '560123', name: 'Raw', unit: '', bio: '', created_at: serverTimestamp() };
    let batch = writeBatch(db);
    batch.update(doc(db, 'blocks/560123'), { memberCount: 6 });
    batch.set(doc(db, `users/${uid}`), prof);
    await denied(batch.commit());
    batch = writeBatch(db);
    batch.update(doc(db, 'blocks/560123'), { memberCount: 6 });
    batch.set(doc(db, `users/${uid}`), { ...prof, invite: code }); // keeps the invite alive
    await denied(batch.commit());
    batch = writeBatch(db);
    batch.update(doc(db, 'blocks/560123'), { memberCount: 6 });
    batch.set(doc(db, `users/${uid}`), { ...prof, invite: code });
    batch.delete(doc(db, `blocks/560123/invites/${code}`));
    await batch.commit(); // the honest join is allowed
  });

  test('signup with a new postal code creates (and names) the block, no invite needed', async () => {
    const { me } = await joinBlock('p@blockshare.test', '650789', { block_name: 'Blk 789 Bukit Batok' });
    assert.equal(me.block.name, 'Blk 789 Bukit Batok');
  });

  test('an emptied block can be refounded and renamed without an invite', async () => {
    await (await as('daniel')).call('DELETE', '/api/me', { password: SEED_PASSWORD }); // Toa Payoh's only resident
    assert.equal((await anon().request('GET', '/api/blocks/310456')).member_count, 0);
    const { me } = await joinBlock('tp@blockshare.test', '310456', { block_name: 'Blk 456 Toa Payoh Lor 1 (new)' });
    assert.equal(me.block.name, 'Blk 456 Toa Payoh Lor 1 (new)');
  });

  test('signup validates input and rejects duplicate email', async () => {
    const b = anon();
    await rejects(b.request('POST', '/api/auth/signup', { email: 'x@y.z', password: 'short' }), 400);
    await rejects(b.request('POST', '/api/auth/signup', { email: 'not-an-email', password: 'password123' }), 400);
    await rejects(b.request('POST', '/api/auth/signup', { email: 'aisha@blockshare.test', password: 'password123' }), 409);
    const v = await verifiedSignup('v@blockshare.test');
    await rejects(v.request('POST', '/api/blocks/join', { name: 'X', postal_code: '5601' }), 400);
    await rejects(v.request('POST', '/api/blocks/join', { name: '', postal_code: '650789' }), 400);
  });

  test('the block list cannot be enumerated, only looked up by postal code', async () => {
    const b = anon();
    assert.equal((await b.request('GET', '/api/blocks/560123')).exists, true);
    await denied(getDocs(collection(getFirestore(b.auth.app), 'blocks')));
    await denied(getDocs(collection((await as('aisha')).db, 'blocks')));
  });

  test(`a block holds at most ${MAX_BLOCK_MEMBERS} residents`, async () => {
    for (let i = 5; i < MAX_BLOCK_MEMBERS; i++) await joinBlock(`r${i}@blockshare.test`, '560123', { inviter: 'aisha' });
    const info = await anon().request('GET', '/api/blocks/560123');
    assert.equal(info.member_count, MAX_BLOCK_MEMBERS);
    assert.equal(info.full, true);
    const extra = await verifiedSignup('extra@blockshare.test');
    await rejects(extra.request('POST', '/api/blocks/join', { name: 'Extra', postal_code: '560123', invite: await inviteFrom('aisha') }), 409, /maximum of 10/);
    await joinBlock('tp@blockshare.test', '310456', { inviter: 'daniel' });
  });

  test('rules: the cap holds even if the app is bypassed', async () => {
    for (let i = 5; i < MAX_BLOCK_MEMBERS; i++) await joinBlock(`r${i}@blockshare.test`, '560123', { inviter: 'aisha' });
    const code = await inviteFrom('aisha');
    const b = await verifiedSignup('sneaky@blockshare.test');
    const db = getFirestore(b.auth.app);
    const uid = b.auth.currentUser.uid;
    const prof = { block_id: '560123', name: 'Sneaky', unit: '', bio: '', invite: code, created_at: serverTimestamp() };
    const batch = writeBatch(db);
    batch.update(doc(db, 'blocks/560123'), { memberCount: 11 });
    batch.set(doc(db, `users/${uid}`), prof);
    batch.delete(doc(db, `blocks/560123/invites/${code}`));
    await denied(batch.commit());
    // and a profile without bumping the counter is refused too
    const b2 = writeBatch(db);
    b2.set(doc(db, `users/${uid}`), prof);
    b2.delete(doc(db, `blocks/560123/invites/${code}`));
    await denied(b2.commit());
  });

  test('a closed account is a tombstone: it frees the slot but cannot rejoin anywhere', async () => {
    const { b } = await joinBlock('hopper@blockshare.test', '560123', { inviter: 'aisha' });
    const db = getFirestore(b.auth.app);
    const uid = b.auth.currentUser.uid;
    // rules: a profile can't simply be deleted (that used to free the login to join another block)
    const del = writeBatch(db);
    del.update(doc(db, 'blocks/560123'), { memberCount: 5 });
    del.delete(doc(db, `users/${uid}`));
    await denied(del.commit());
    // tombstoning it (what account deletion does) is allowed, and is final
    const tomb = writeBatch(db);
    tomb.update(doc(db, 'blocks/560123'), { memberCount: 5 });
    tomb.update(doc(db, `users/${uid}`), { name: '', unit: '', bio: '', deleted: true });
    await tomb.commit();
    await denied(updateDoc(doc(db, `users/${uid}`), { deleted: false }));
    const code = await inviteFrom('daniel');
    const hop = writeBatch(db);
    hop.update(doc(db, 'blocks/310456'), { memberCount: 2 });
    hop.set(doc(db, `users/${uid}`), { block_id: '310456', name: 'Hopper', unit: '', bio: '', invite: code, created_at: serverTimestamp() });
    hop.delete(doc(db, `blocks/310456/invites/${code}`));
    await denied(hop.commit());
    await denied(getDocs(query(collection(db, 'items'), where('block_id', '==', '560123'))));
    await rejects(b.request('GET', '/api/me'), 401, /closed/);
    assert.equal((await (await as('aisha')).call('GET', '/api/users')).length, 5);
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

describe('account deletion closes pending requests (#6)', () => {
  test('borrower leaves: their pending request is cancelled and cannot be approved', async () => {
    const mk = await as('marcus'); // pending air-fryer request to Aisha
    await mk.call('DELETE', '/api/me', { password: SEED_PASSWORD });
    const a = await as('aisha');
    const r = await a.call('GET', '/api/requests/airfryer');
    assert.equal(r.status, 'cancelled');
    assert.equal(r.borrower_name, 'Former resident');
    await rejects(a.call('PATCH', '/api/requests/airfryer', { status: 'approved' }), 409);
    assert.equal((await a.call('GET', '/api/items/airfryer')).bookings.length, 0);
  });

  test('lender leaves: incoming pending requests are declined', async () => {
    const a = await as('aisha');
    await a.call('PATCH', '/api/requests/overdue', { status: 'returned' }); // drill back from Ben
    await a.call('PATCH', '/api/requests/projector', { status: 'cancelled' }); // her own approved borrow
    await a.call('DELETE', '/api/me', { password: SEED_PASSWORD });
    const mk = await as('marcus');
    const r = await mk.call('GET', '/api/requests/airfryer');
    assert.equal(r.status, 'declined');
    assert.equal(r.item_deleted, true);
    const pr = await as('priya');
    assert.equal((await pr.call('GET', '/api/requests/projector')).status, 'cancelled');
  });

  test('approving a request whose borrower no longer exists is refused', async () => {
    // a pending request left behind by an account deleted before this fix
    const { getFirestore: adminDb } = await import('firebase-admin/firestore');
    await adminDb().doc('users/marcus').delete();
    const a = await as('aisha');
    await rejects(a.call('PATCH', '/api/requests/airfryer', { status: 'approved' }), 409, /left BlockShare/);
    assert.equal((await a.call('GET', '/api/requests/airfryer')).status, 'pending');
    await a.call('PATCH', '/api/requests/airfryer', { status: 'declined' }); // can still be cleared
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
    // the loan has to have started before it can be handed over, so start it today
    await mk.call('PATCH', '/api/requests/airfryer', { start_date: TODAY, end_date: addDays(TODAY, 2) });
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

  test('a pending request whose dates have passed cannot be approved (app and rules)', async () => {
    // a request that sat unanswered past its start date (written with the Admin SDK, bypassing rules)
    await adminDb(getApps()[0]).doc('requests/airfryer').update({ start_date: addDays(TODAY, -1), end_date: addDays(TODAY, 1) });
    const a = await as('aisha');
    const mk = await as('marcus');
    const r = await a.call('GET', '/api/requests/airfryer');
    assert.equal(r.expired, true);
    assert.equal((await mk.call('GET', '/api/requests/boardgame')).expired, false);
    await rejects(a.call('PATCH', '/api/requests/airfryer', { status: 'approved' }), 409, /dates have passed/);
    await denied(updateDoc(doc(a.db, 'requests/airfryer'), { status: 'approved', updated_at: serverTimestamp() }));
    assert.equal((await mk.call('GET', '/api/requests/airfryer')).status, 'pending');
    // the lender can still decline it, or the borrower picks new dates and it can be approved
    await mk.call('PATCH', '/api/requests/airfryer', { start_date: TODAY, end_date: addDays(TODAY, 1) });
    const ok = await a.call('PATCH', '/api/requests/airfryer', { status: 'approved' });
    assert.equal(ok.status, 'approved');
    assert.equal(ok.expired, false);
  });

  test('a loan cannot be marked handed over before its start date (app and rules)', async () => {
    const pr = await as('priya'); // projector: approved, starts tomorrow
    await rejects(pr.call('PATCH', '/api/requests/projector', { status: 'borrowed' }), 409, /starts on/);
    await denied(updateDoc(doc(pr.db, 'requests/projector'), { status: 'borrowed', updated_at: serverTimestamp() }));
    assert.equal((await pr.call('GET', '/api/requests/projector')).status, 'approved');
    // once the start date is today, the handover goes through
    await adminDb(getApps()[0]).doc('requests/projector').update({ start_date: TODAY });
    await updateDoc(doc(pr.db, 'requests/projector'), { status: 'borrowed', updated_at: serverTimestamp() });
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

  test('profiles count only the latest rating per rater (repeat loans between two people)', async () => {
    // Aisha starts with Mei Ling 5★ (ladder) and Marcus 4★ (karaoke).
    const a = await as('aisha');
    const mk = await as('marcus');
    const r = await a.call('POST', '/api/requests', { item_id: 'tables', start_date: TODAY, end_date: TODAY });
    for (const status of ['approved', 'borrowed', 'returned']) await mk.call('PATCH', `/api/requests/${r.id}`, { status });
    await mk.call('POST', `/api/requests/${r.id}/rating`, { stars: 2, comment: 'Late this time' });
    const prof = await a.call('GET', '/api/users/aisha');
    assert.equal(prof.rating_count, 2); // Marcus's two ratings count once
    assert.equal(prof.rating_avg, 3.5); // (5 + 2) / 2: his newer rating replaces the older one
    assert.deepEqual(prof.ratings.map((x) => [x.rater_id, x.stars]).sort(), [['marcus', 2], ['meiling', 5]]);
    assert.equal((await a.call('GET', '/api/users')).find((u) => u.id === 'aisha').rating_count, 2);
    assert.equal((await a.call('GET', '/api/me')).rating_avg, 3.5);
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

// Issue #4: deleting a request or an account must not leave messages behind.
describe('message cleanup on request / account deletion', () => {
  const adminMsgs = async (rid) => (await adminDb().collection(`requests/${rid}/messages`).get()).docs;

  test('deleting a request removes both parties\' messages, even a long thread', async () => {
    const ml = await as('meiling'); // borrower of the declined "bike" request; Ben (lender) wrote too
    const ben = await as('ben');
    for (let i = 0; i < 25; i++) await (i % 2 ? ben : ml).call('POST', '/api/requests/bike/messages', { body: `msg ${i}` });
    assert.ok((await adminMsgs('bike')).some((m) => m.data().sender_id === 'ben'));
    await ml.call('DELETE', '/api/requests/bike');
    assert.equal((await adminMsgs('bike')).length, 0);
    assert.equal((await adminDb().doc('requests/bike').get()).exists, false);
  });

  test('rules: the other party\'s message can only go together with the request', async () => {
    const ben = await as('ben');
    const mlMsg = (await adminMsgs('bike')).find((m) => m.data().sender_id === 'meiling');
    await denied(deleteDoc(doc(ben.db, `requests/bike/messages/${mlMsg.id}`))); // request still exists
    // projector is approved, so the borrower can't delete it — nor wipe Priya's messages with it
    const a = await as('aisha');
    const prMsg = (await adminMsgs('projector')).find((m) => m.data().sender_id === 'priya');
    const batch = writeBatch(a.db);
    batch.delete(doc(a.db, `requests/projector/messages/${prMsg.id}`));
    batch.delete(doc(a.db, 'requests/projector'));
    await denied(batch.commit());
    // a non-participant can't wipe a thread either
    const mk = await as('marcus');
    const b2 = writeBatch(mk.db);
    b2.delete(doc(mk.db, `requests/bike/messages/${mlMsg.id}`));
    b2.delete(doc(mk.db, 'requests/bike'));
    await denied(b2.commit());
    assert.equal((await adminMsgs('bike')).length, 2);
  });

  test('deleting an account removes the user\'s messages but keeps others\' messages and ratings', async () => {
    const ratingsBefore = (await adminDb().collection('ratings').where('rater_id', '==', 'meiling').get()).size;
    assert.ok(ratingsBefore > 0);
    await (await as('meiling')).call('DELETE', '/api/me', { password: SEED_PASSWORD });
    for (const rid of ['ladder', 'bike']) {
      const msgs = await adminMsgs(rid);
      assert.ok(!msgs.some((m) => m.data().sender_id === 'meiling'), `${rid} still has Mei Ling's messages`);
      assert.ok(msgs.length > 0, `${rid} lost the other party's messages`);
    }
    assert.equal((await adminDb().collection('ratings').where('rater_id', '==', 'meiling').get()).size, ratingsBefore);
  });
});

// Issue #2: a moderator can undo block squatting with scripts/admin.js.
describe('moderation (scripts/admin.js)', () => {
  const tools = () => adminTools({ db: adminDb(), auth: adminGetAuth(getApps()[0]) });

  test('remove-member frees the slot, closes their pending requests and blocks their login', async () => {
    const before = (await anon().request('GET', '/api/blocks/560123')).member_count;
    await tools().removeMember('marcus');
    assert.equal((await anon().request('GET', '/api/blocks/560123')).member_count, before - 1);
    assert.equal((await adminDb().doc('users/marcus').get()).data().deleted, true);
    assert.equal((await adminDb().doc('requests/airfryer').get()).data().status, 'cancelled'); // his outgoing
    assert.equal((await adminDb().doc('requests/boardgame').get()).data().status, 'declined'); // incoming, his item
    const a = await as('aisha');
    assert.ok(!(await a.call('GET', '/api/users')).some((u) => u.id === 'marcus'));
    assert.ok(!(await a.call('GET', '/api/items')).some((i) => i.owner_id === 'marcus'));
    await rejects(anon().request('POST', '/api/auth/login', { email: 'marcus@blockshare.test', password: SEED_PASSWORD }), 403, /closed/);
  });

  test('rename-block fixes a bogus name; show-block lists members and invites', async () => {
    await inviteFrom('aisha');
    await tools().renameBlock('560123', '  Blk 123 AMK  ');
    assert.equal((await anon().request('GET', '/api/blocks/560123')).name, 'Blk 123 AMK');
    await assert.rejects(tools().renameBlock('560123', ''), /1–80/);
    const info = await tools().showBlock('560123');
    assert.equal(info.members.length, 5);
    assert.equal(info.invites.length, 1);
  });

  test('sweep-orphan-messages deletes messages whose request is gone, and nothing else', async () => {
    await adminDb().doc('requests/gone/messages/m1').set({ sender_id: 'ben', body: 'orphan', created_at: new Date() });
    assert.equal(await tools().sweepOrphanMessages(), 1);
    assert.equal((await adminDb().collection('requests/gone/messages').get()).size, 0);
    assert.ok((await adminDb().collection('requests/projector/messages').get()).size > 0);
  });
});

// Regressions found in review of the #1-#10 fixes.
describe('review regressions', () => {
  const tools = () => adminTools({ db: adminDb(), auth: adminGetAuth(getApps()[0]) });
  const oobFor = async (email) => (await (await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/oobCodes`)).json())
    .oobCodes.filter((c) => c.email === email && c.requestType === 'VERIFY_EMAIL');

  test('invites die with their creator (moderator removal or self-tombstone)', async () => {
    const fromMarcus = await inviteFrom('marcus');
    await tools().removeMember('marcus');
    const b1 = await verifiedSignup('puppet1@blockshare.test');
    await rejects(b1.request('POST', '/api/blocks/join', { name: 'P1', postal_code: '560123', invite: fromMarcus }), 403);
    assert.equal((await adminDb().doc(`blocks/560123/invites/${fromMarcus}`).get()).exists, false); // tidied up too
    await tools().removeMember('marcus'); // re-running is safe and doesn't double-decrement
    assert.equal((await anon().request('GET', '/api/blocks/560123')).member_count, 4);

    const ben = await as('ben');
    const fromBen = (await ben.call('POST', '/api/invites')).code;
    const tomb = writeBatch(ben.db); // raw self-tombstone that skips the app's invite cleanup
    tomb.update(doc(ben.db, 'blocks/560123'), { memberCount: 3 });
    tomb.update(doc(ben.db, 'users/ben'), { name: '', unit: '', bio: '', deleted: true });
    await tomb.commit();
    const b2 = await verifiedSignup('puppet2@blockshare.test');
    await rejects(b2.request('POST', '/api/blocks/join', { name: 'P2', postal_code: '560123', invite: fromBen }), 403);
  });

  test('approving for a borrower who has left (tombstone) is refused by app and rules', async () => {
    await adminDb().doc('users/marcus').update({ name: '', unit: '', bio: '', deleted: true });
    const a = await as('aisha');
    await rejects(a.call('PATCH', '/api/requests/airfryer', { status: 'approved' }), 409, /left BlockShare/);
    await denied(updateDoc(doc(a.db, 'requests/airfryer'), { status: 'approved', updated_at: serverTimestamp() }));
  });

  test('a page-load style reload after verifying keeps the user signed in (stale token)', async () => {
    const b = anon();
    await b.request('POST', '/api/auth/signup', { email: 'reload@blockshare.test', password: 'password123' });
    await adminAuth().updateUser(b.auth.currentUser.uid, { emailVerified: true });
    await b.auth.currentUser.reload(); // what Firebase does on page load: flag updated, token not refreshed
    const st = await b.request('GET', '/api/me');
    assert.deepEqual([st.email_verified, st.block], [true, null]);
    await b.request('POST', '/api/blocks/join', { name: 'Reload', postal_code: '650789' });
  });

  test('logging in unverified (e.g. an account from before verification) sends a link', async () => {
    const uid = (await adminAuth().createUser({ email: 'legacy@blockshare.test', password: 'password123' })).uid;
    assert.ok(uid);
    const st = await anon().request('POST', '/api/auth/login', { email: 'legacy@blockshare.test', password: 'password123' });
    assert.equal(st.email_verified, false);
    assert.equal((await oobFor('legacy@blockshare.test')).length, 1);
  });

  test('a self-closed account whose login survived is finished off at the next login', async () => {
    await adminDb().doc('users/meiling').update({ name: '', unit: '', bio: '', deleted: true, self_closed: true });
    await rejects(anon().request('POST', '/api/auth/login', { email: 'meiling@blockshare.test', password: SEED_PASSWORD }), 401, /closed/);
    await assert.rejects(adminAuth().getUser('meiling'), (e) => e.code === 'auth/user-not-found');
  });

  test('rules: a tombstone may only be self_closed, never reopened', async () => {
    const ml = await as('meiling');
    const bad = writeBatch(ml.db);
    bad.update(doc(ml.db, 'blocks/560123'), { memberCount: 4 });
    bad.update(doc(ml.db, 'users/meiling'), { name: '', unit: '', bio: '', deleted: true, self_closed: false });
    await denied(bad.commit());
  });
});

test('unknown routes reject with 404', async () => {
  await rejects(anon().request('GET', '/api/nope'), 404);
});

describe('borrower cancels an approved loan (issue #5)', () => {
  test('the dates free up for everyone straight away', async () => {
    const a = await as('aisha');
    const ben = await as('ben');
    const dates = { item_id: 'projector', start_date: addDays(TODAY, 1), end_date: addDays(TODAY, 2) };
    await rejects(ben.call('POST', '/api/requests', dates), 409);
    assert.equal((await a.call('PATCH', '/api/requests/projector', { status: 'cancelled' })).status, 'cancelled');
    assert.deepEqual((await getDoc(doc(a.db, 'items/projector'))).data().bookings, []);
    const r = await ben.call('POST', '/api/requests', dates);
    assert.equal(r.status, 'pending');
  });

  test('rules: a borrower may only drop their own booking, and only when cancelling it', async () => {
    const a = await as('aisha');
    const ben = await as('ben');
    const priya = await as('priya');
    // give the projector a second booking (Ben's, approved by Priya)
    const other = await ben.call('POST', '/api/requests', { item_id: 'projector', start_date: TODAY, end_date: TODAY });
    await priya.call('PATCH', `/api/requests/${other.id}`, { status: 'approved' });
    const item = doc(a.db, 'items/projector');
    const bookings = (await getDoc(item)).data().bookings;
    assert.equal(bookings.length, 2);
    const mine = bookings.find((x) => x.request_id === 'projector');
    const bens = bookings.find((x) => x.request_id === other.id);
    const attempt = (fields, withCancel = true) => {
      const batch = writeBatch(a.db);
      if (withCancel) batch.update(doc(a.db, 'requests/projector'), { status: 'cancelled', updated_at: serverTimestamp() });
      batch.update(item, { updated_at: serverTimestamp(), ...fields });
      return batch.commit();
    };
    await denied(attempt({ bookings: [mine] })); // someone else's entry
    await denied(attempt({ bookings: [] })); // both entries
    await denied(attempt({ bookings: [bens, { ...mine, start_date: addDays(TODAY, 5) }] })); // edit, not removal
    await denied(attempt({ bookings: [bens, { request_id: 'x', start_date: TODAY, end_date: TODAY, status: 'approved' }] })); // add
    await denied(attempt({ bookings: [bens], title: 'Mine now' })); // other fields
    await denied(attempt({ bookings: [bens] }, false)); // loan not actually cancelled
    // Ben can't drop Aisha's entry while cancelling his own loan
    const bb = writeBatch(ben.db);
    bb.update(doc(ben.db, `requests/${other.id}`), { status: 'cancelled', updated_at: serverTimestamp() });
    bb.update(doc(ben.db, 'items/projector'), { bookings: [bens], updated_at: serverTimestamp() });
    await denied(bb.commit());
    await attempt({ bookings: [bens] }); // the honest one is allowed
    assert.deepEqual((await getDoc(item)).data().bookings, [bens]);
  });
});
