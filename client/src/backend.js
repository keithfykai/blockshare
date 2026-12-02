// BlockShare's data layer on Firebase (Auth + Firestore).
//
// It keeps the REST-style interface the app used with the old Express API
// (`request('GET', '/api/items?q=tent')`), so pages stay simple and the tests can
// exercise every CRUD operation the same way. Firestore security rules
// (firestore.rules) are the real enforcement; the checks here give friendly errors.
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, deleteUser,
  EmailAuthProvider, reauthenticateWithCredential, updatePassword, sendEmailVerification,
} from 'firebase/auth';
import {
  getFirestore, doc, getDoc, getDocs, collection, query, where, writeBatch, runTransaction,
  serverTimestamp, updateDoc, deleteDoc, setDoc,
} from 'firebase/firestore';
import {
  CATEGORIES, CATEGORY_IDS, CONDITIONS, MAX_BLOCK_MEMBERS, sgToday, daysBetween, isIsoDate,
} from './shared.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new ApiError(status, message); };

const OPEN = ['pending', 'approved', 'borrowed'];
const INVITE_DAYS = 7; // keep in sync with inviteLife() in firestore.rules
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const INVITE_RE = /^[A-HJ-NP-Z2-9]{10}$/;

/** A 10-character invite code (~50 bits), e.g. "K7QM2XWD9P". */
function newInviteCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => INVITE_ALPHABET[b % 32]).join('');
}
const ACTIVE = ['approved', 'borrowed'];
const TRANSITIONS = {
  pending: { approved: 'lender', declined: 'lender', cancelled: 'borrower' },
  approved: { borrowed: 'lender', cancelled: 'either' },
  borrowed: { returned: 'lender' },
};

/** Firestore Timestamp -> 'YYYY-MM-DD HH:MM:SS' (UTC), the format the UI expects. */
function ts(v) {
  const d = v?.toDate ? v.toDate() : new Date();
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

function str(value, field, { required = false, max = 500 } = {}) {
  const s = value == null ? '' : String(value).trim();
  if (required && !s) fail(400, `${field} is required`);
  if (s.length > max) fail(400, `${field} must be at most ${max} characters`);
  return s;
}

/** Turn Firebase errors into ApiErrors with HTTP-like status codes. */
function translate(err, notFound = 'Not found') {
  if (err instanceof ApiError) return err;
  const code = err?.code ?? '';
  if (code === 'permission-denied' || code === 'not-found') return new ApiError(404, notFound);
  if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-email'].includes(code)) {
    return new ApiError(401, 'Wrong email or password');
  }
  if (code === 'auth/user-disabled') return new ApiError(403, 'This account has been closed');
  if (code === 'auth/email-already-in-use') return new ApiError(409, 'That email is already registered');
  if (code === 'auth/weak-password') return new ApiError(400, 'Password must be at least 8 characters');
  if (code === 'auth/too-many-requests') return new ApiError(429, 'Too many attempts. Please wait a minute and try again.');
  if (code === 'auth/network-request-failed' || code === 'unavailable') {
    return new ApiError(0, "Can't reach BlockShare right now. Check your connection and try again.");
  }
  console.error(err);
  return new ApiError(500, 'Something went wrong');
}

/** Shrink an uploaded image in the browser to a JPEG data URL that fits in a Firestore doc. */
async function compressImage(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) fail(400, 'Photo must be a JPG, PNG or WebP image');
  if (file.size > 5 * 1024 * 1024) fail(413, 'Photo must be 5 MB or smaller');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 800 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const q of [0.8, 0.65, 0.5, 0.35]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length < 700000) return url;
  }
  fail(413, 'Photo is too detailed to store. Try a smaller image.');
}

function formToObject(body) {
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const out = {};
    for (const [k, v] of body.entries()) out[k] = v;
    return out;
  }
  return body ?? {};
}

/**
 * @param {import('firebase/app').FirebaseApp} app
 * @param {{ today?: () => string }} [opts]
 */
export function createBackend(app, { today = sgToday } = {}) {
  const auth = getAuth(app);
  const db = getFirestore(app);
  const photoCache = new Map();

  // ---------- small helpers ----------
  const ref = (...path) => doc(db, ...path);
  const get = async (r) => { try { return await getDoc(r); } catch (e) { if (e.code === 'permission-denied') return null; throw e; } };

  /** Where the signed-in user is in onboarding: logged in -> email verified -> joined a block. */
  async function session() {
    await auth.authStateReady();
    const u = auth.currentUser;
    if (!u) fail(401, 'Please log in');
    if (!u.emailVerified) return { user: u, profile: null };
    // A page-load reload can flip emailVerified before the cached ID token says so; the rules
    // read the token, so refresh it when the two disagree.
    if (!(await u.getIdTokenResult()).claims.email_verified) await u.getIdToken(true);
    const snap = await getDoc(ref('users', u.uid));
    if (snap.exists() && snap.data().deleted) {
      // An account deletion that closed the profile but couldn't remove the login: finish it.
      if (snap.data().self_closed) await deleteUser(u).catch(() => {});
      await signOut(auth);
      fail(401, 'This account has been closed');
    }
    return { user: u, profile: snap.exists() ? snap.data() : null };
  }

  /** The signed-in, verified resident; every block-scoped route starts here. */
  async function current() {
    const { user, profile } = await session();
    if (!user.emailVerified) fail(403, 'Verify your email address first');
    if (!profile) fail(403, 'Join your block first');
    return { id: user.uid, email: user.email, ...profile };
  }

  /** GET /api/me for every onboarding stage; `block` is null until the user has joined one. */
  async function meState() {
    const { user, profile } = await session();
    if (!profile) return { id: user.uid, email: user.email, email_verified: user.emailVerified, block: null };
    return { ...(await meView({ id: user.uid, email: user.email, ...profile })), email_verified: true };
  }

  async function blockUsers(blockId) {
    const snap = await getDocs(query(collection(db, 'users'), where('block_id', '==', blockId)));
    // tombstones (closed accounts) aren't neighbours; their loans show "Former resident"
    return new Map(snap.docs.filter((d) => !d.data().deleted).map((d) => [d.id, { id: d.id, ...d.data() }]));
  }

  async function blockRatings(blockId) {
    const snap = await getDocs(query(collection(db, 'ratings'), where('block_id', '==', blockId)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  /**
   * Ratings received by a user, newest first, keeping only each rater's most recent one.
   * Profiles count one rating per rater -> ratee pair, so repeat (or staged) loans between
   * the same two people can't pile up stars.
   */
  function ratingsFor(userId, ratings) {
    const seen = new Set();
    return ratings
      .filter((r) => r.ratee_id === userId)
      .sort((a, b) => (b.created_at?.toMillis?.() ?? 0) - (a.created_at?.toMillis?.() ?? 0))
      .filter((r) => !seen.has(r.rater_id) && seen.add(r.rater_id));
  }

  function publicUser(u, ratings) {
    const mine = ratingsFor(u.id, ratings);
    const avg = mine.length ? Math.round((mine.reduce((s, r) => s + r.stars, 0) / mine.length) * 10) / 10 : null;
    return {
      id: u.id, block_id: u.block_id, name: u.name, unit: u.unit, bio: u.bio,
      created_at: ts(u.created_at), rating_avg: avg, rating_count: mine.length,
    };
  }

  const nameOf = (users, id) => users.get(id)?.name ?? 'Former resident';
  const unitOf = (users, id) => users.get(id)?.unit ?? '';

  async function photoUrl(photoId) {
    if (!photoId) return null;
    if (!photoCache.has(photoId)) {
      photoCache.set(photoId, getDoc(ref('photos', photoId)).then((s) => (s.exists() ? s.data().data : null)).catch(() => null));
    }
    return photoCache.get(photoId);
  }

  async function meView(me) {
    const [block, ratings] = await Promise.all([getDoc(ref('blocks', me.block_id)), blockRatings(me.block_id)]);
    return {
      ...publicUser(me, ratings),
      email: me.email,
      block: { id: me.block_id, postal_code: me.block_id, name: block.data()?.name ?? `Block ${me.block_id}` },
    };
  }

  // ---------- items ----------
  async function itemView(id, data, users) {
    const loan = (data.bookings ?? []).find((b) => b.status === 'borrowed');
    return {
      id,
      owner_id: data.owner_id,
      block_id: data.block_id,
      title: data.title,
      description: data.description,
      category: data.category,
      condition: data.condition,
      max_days: data.max_days,
      available: data.available,
      deleted: data.deleted,
      owner_name: nameOf(users, data.owner_id),
      owner_unit: unitOf(users, data.owner_id),
      photo_url: await photoUrl(data.photo_id),
      on_loan_until: loan ? loan.end_date : null,
      status: loan ? 'on_loan' : data.available ? 'available' : 'paused',
      created_at: ts(data.created_at),
      updated_at: ts(data.updated_at),
    };
  }

  async function listItems(me, users, { search, category, owner, available } = {}) {
    const snap = await getDocs(query(collection(db, 'items'), where('block_id', '==', me.block_id), where('deleted', '==', false)));
    const needle = (search ?? '').toLowerCase();
    let rows = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
    if (needle) rows = rows.filter((r) => `${r.data.title} ${r.data.description}`.toLowerCase().includes(needle));
    if (category) rows = rows.filter((r) => r.data.category === category);
    if (owner) rows = rows.filter((r) => r.data.owner_id === owner);
    rows.sort((a, b) => (b.data.created_at?.toMillis?.() ?? 0) - (a.data.created_at?.toMillis?.() ?? 0));
    let views = await Promise.all(rows.map((r) => itemView(r.id, r.data, users)));
    if (available) views = views.filter((v) => v.status === 'available');
    return views;
  }

  async function findItem(me, id) {
    const snap = await get(ref('items', String(id)));
    if (!snap?.exists() || snap.data().deleted || snap.data().block_id !== me.block_id) fail(404, 'Item not found');
    return { id: snap.id, ...snap.data() };
  }

  async function itemFields(body, existing = {}) {
    const has = (k) => body[k] !== undefined;
    const bool = (v) => v === true || v === 'true' || v === '1' || v === 1;
    const out = {
      title: has('title') ? str(body.title, 'Title', { required: true, max: 80 }) : existing.title,
      description: has('description') ? str(body.description, 'Description', { max: 1000 }) : existing.description ?? '',
      category: has('category') ? String(body.category) : existing.category,
      condition: has('condition') ? String(body.condition) : existing.condition ?? 'good',
      max_days: has('max_days') ? Number(body.max_days) : existing.max_days ?? 7,
      available: has('available') ? bool(body.available) : existing.available ?? true,
    };
    if (!out.title) fail(400, 'Title is required');
    if (!CATEGORY_IDS.has(out.category)) fail(400, 'Pick a valid category');
    if (!CONDITIONS.includes(out.condition)) fail(400, 'Pick a valid condition');
    if (!Number.isInteger(out.max_days) || out.max_days < 1 || out.max_days > 60) fail(400, 'Max loan length must be 1–60 days');
    let photo;
    if (body.photo && typeof body.photo === 'object' && body.photo.size > 0) photo = await compressImage(body.photo);
    else if (typeof body.photo_data === 'string') {
      if (!/^data:image\/(jpeg|png|webp);base64,/.test(body.photo_data)) fail(400, 'Photo must be a JPG, PNG or WebP image');
      if (body.photo_data.length >= 800000) fail(413, 'Photo must be smaller');
      photo = body.photo_data;
    }
    return { fields: out, photo, removePhoto: bool(body.remove_photo) };
  }

  /** Owner-side: rebuild items.bookings from the owner's approved/borrowed loans. */
  async function syncBookings(me) {
    const [items, reqs] = await Promise.all([
      getDocs(query(collection(db, 'items'), where('block_id', '==', me.block_id), where('deleted', '==', false))),
      getDocs(query(collection(db, 'requests'), where('lender_id', '==', me.id))),
    ]);
    const updates = [];
    for (const it of items.docs) {
      if (it.data().owner_id !== me.id) continue;
      const want = reqs.docs
        .filter((r) => r.data().item_id === it.id && ACTIVE.includes(r.data().status))
        .map((r) => ({ request_id: r.id, start_date: r.data().start_date, end_date: r.data().end_date, status: r.data().status }))
        .sort((a, b) => a.start_date.localeCompare(b.start_date));
      if (JSON.stringify(want) !== JSON.stringify(it.data().bookings ?? [])) {
        updates.push(updateDoc(it.ref, { bookings: want, updated_at: serverTimestamp() }));
      }
    }
    await Promise.all(updates);
  }

  // ---------- requests ----------
  async function requestView(id, r, me, users) {
    const t = today();
    const [itemSnap, msgs, mine, theirs] = await Promise.all([
      get(ref('items', r.item_id)),
      getDocs(collection(db, 'requests', id, 'messages')),
      get(ref('ratings', `${id}_${me.id}`)),
      get(ref('ratings', `${id}_${r.lender_id === me.id ? r.borrower_id : r.lender_id}`)),
    ]);
    const item = itemSnap?.data() ?? {};
    const sorted = msgs.docs.map((d) => d.data()).sort((a, b) => (a.created_at?.toMillis?.() ?? 0) - (b.created_at?.toMillis?.() ?? 0));
    const rating = (s) => (s?.exists() ? { id: s.id, stars: s.data().stars, comment: s.data().comment } : null);
    return {
      id,
      item_id: r.item_id,
      borrower_id: r.borrower_id,
      lender_id: r.lender_id,
      start_date: r.start_date,
      end_date: r.end_date,
      note: r.note,
      status: r.status,
      created_at: ts(r.created_at),
      updated_at: ts(r.updated_at),
      item_title: item.title ?? 'Item',
      item_category: item.category ?? 'others',
      item_photo_url: await photoUrl(item.photo_id),
      item_deleted: !!item.deleted,
      borrower_name: nameOf(users, r.borrower_id),
      borrower_unit: unitOf(users, r.borrower_id),
      lender_name: nameOf(users, r.lender_id),
      lender_unit: unitOf(users, r.lender_id),
      message_count: sorted.length,
      last_message: sorted.at(-1)?.body ?? null,
      role: r.lender_id === me.id ? 'lender' : 'borrower',
      overdue: r.status === 'borrowed' && r.end_date < t,
      // a pending request whose start date has passed can't be approved until the borrower picks new dates
      expired: r.status === 'pending' && r.start_date < t,
      days_left: ACTIVE.includes(r.status) ? daysBetween(t, r.end_date) : null,
      my_rating: rating(mine),
      their_rating: rating(theirs),
    };
  }

  async function findRequest(me, id) {
    const snap = await get(ref('requests', String(id)));
    if (!snap?.exists()) fail(404, 'Request not found');
    const r = snap.data();
    if (r.borrower_id !== me.id && r.lender_id !== me.id) fail(404, 'Request not found');
    return { id: snap.id, ...r };
  }

  function assertDates(start, end, maxDays) {
    if (!isIsoDate(start) || !isIsoDate(end)) fail(400, 'Dates must be YYYY-MM-DD');
    if (end < start) fail(400, 'Return date must be on or after the start date');
    if (start < today()) fail(400, 'Start date cannot be in the past');
    if (daysBetween(start, end) + 1 > maxDays) fail(400, `This item can be borrowed for at most ${maxDays} day(s)`);
  }

  function assertNoOverlap(item, start, end, exceptId) {
    const clash = (item.bookings ?? []).some((b) => b.request_id !== exceptId && ACTIVE.includes(b.status) && b.start_date <= end && b.end_date >= start);
    if (clash) fail(409, 'Those dates overlap with an existing booking');
  }

  function bookingsWith(item, r, status) {
    const rest = (item.bookings ?? []).filter((b) => b.request_id !== r.id);
    if (ACTIVE.includes(status)) rest.push({ request_id: r.id, start_date: r.start_date, end_date: r.end_date, status });
    return rest.sort((a, b) => a.start_date.localeCompare(b.start_date));
  }

  async function myRequests(me) {
    const [a, b] = await Promise.all([
      getDocs(query(collection(db, 'requests'), where('borrower_id', '==', me.id))),
      getDocs(query(collection(db, 'requests'), where('lender_id', '==', me.id))),
    ]);
    return [...a.docs, ...b.docs];
  }

  /** On account deletion, close pending requests: outgoing -> cancelled, incoming -> declined. */
  function closePendingRequests(batch, me, reqs) {
    for (const d of reqs.filter((x) => x.data().status === 'pending')) {
      const status = d.data().borrower_id === me.id ? 'cancelled' : 'declined';
      batch.update(d.ref, { status, updated_at: serverTimestamp() });
    }
  }

  // ---------- routes ----------
  const routes = [];
  const on = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  };

  on('GET', '/api/meta', async () => ({ categories: CATEGORIES, conditions: CONDITIONS, today: today(), max_block_members: MAX_BLOCK_MEMBERS }));

  on('GET', '/api/blocks/:postal', async ({ postal }) => {
    if (!/^\d{6}$/.test(postal)) return { exists: false, postal_code: postal, member_count: 0, max_members: MAX_BLOCK_MEMBERS, full: false };
    const b = await getDoc(ref('blocks', postal));
    if (!b.exists()) return { exists: false, postal_code: postal, member_count: 0, max_members: MAX_BLOCK_MEMBERS, full: false };
    const { name, memberCount } = b.data();
    return { exists: true, postal_code: postal, name, member_count: memberCount, max_members: MAX_BLOCK_MEMBERS, full: memberCount >= MAX_BLOCK_MEMBERS };
  });

  // ----- auth & profile -----
  // Signing up only creates the login and sends a verification email. Joining a block is a
  // separate step (POST /api/blocks/join) once the address is verified.
  on('POST', '/api/auth/signup', async (_, body) => {
    const email = str(body.email, 'Email', { required: true, max: 120 }).toLowerCase();
    const password = String(body.password ?? '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, 'Enter a valid email');
    if (password.length < 8) fail(400, 'Password must be at least 8 characters');
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    await sendEmailVerification(cred.user).catch(() => {}); // can be re-sent from the verify screen
    return { status: 201, body: await meState() };
  });

  on('POST', '/api/auth/verify/resend', async () => {
    const { user } = await session();
    if (user.emailVerified) fail(409, 'Your email is already verified');
    await sendEmailVerification(user);
    return { status: 204 };
  });

  /** After clicking the link in the email: refresh the token so the rules see email_verified. */
  on('POST', '/api/auth/verify/check', async () => {
    const { user } = await session();
    await user.reload();
    await user.getIdToken(true);
    return meState();
  });

  on('POST', '/api/auth/login', async (_, body) => {
    const cred = await signInWithEmailAndPassword(auth, String(body.email ?? '').trim().toLowerCase(), String(body.password ?? ''));
    // Accounts from before email verification existed never got a link: send one now.
    if (!cred.user.emailVerified) await sendEmailVerification(cred.user).catch(() => {});
    return meState();
  });

  // ----- joining a block -----
  on('POST', '/api/blocks/join', async (_, body) => {
    const { user, profile } = await session();
    if (!user.emailVerified) fail(403, 'Verify your email address first');
    if (profile) fail(409, 'You have already joined a block');
    const name = str(body.name, 'Name', { required: true, max: 60 });
    const postal = str(body.postal_code, 'Postal code', { required: true, max: 6 });
    const unit = str(body.unit, 'Unit', { max: 20 });
    const invite = str(body.invite, 'Invite code', { max: 20 }).toUpperCase().replace(/[\s-]/g, '');
    if (!/^\d{6}$/.test(postal)) fail(400, 'Postal code must be 6 digits');
    const pre = await getDoc(ref('blocks', postal));
    const residents = pre.exists() ? pre.data().memberCount : 0;
    if (residents >= MAX_BLOCK_MEMBERS) fail(409, `This block already has the maximum of ${MAX_BLOCK_MEMBERS} residents`);
    if (residents > 0 && !invite) fail(400, 'Ask a neighbour in this block for an invite code');
    if (residents > 0 && !INVITE_RE.test(invite)) fail(403, 'That invite code is not valid');
    const blockName = str(body.block_name, 'Block name', { max: 80 }) || `Block ${postal}`;

    try {
      await runTransaction(db, async (t) => {
        const b = await t.get(ref('blocks', postal));
        const n = b.exists() ? b.data().memberCount : 0;
        if (n >= MAX_BLOCK_MEMBERS) fail(409, `This block already has the maximum of ${MAX_BLOCK_MEMBERS} residents`);
        const prof = { block_id: postal, name, unit, bio: '', created_at: serverTimestamp() };
        if (!b.exists()) {
          t.set(b.ref, { postal_code: postal, name: blockName, memberCount: 1, created_at: serverTimestamp() });
        } else if (n === 0) {
          // an emptied block: the newcomer refounds it and may rename it
          t.update(b.ref, { memberCount: 1, ...(str(body.block_name, 'Block name', { max: 80 }) ? { name: blockName } : {}) });
        } else {
          // re-checked here: someone may have founded or refilled the block since the pre-check
          if (!invite) fail(400, 'Someone just joined this block. Ask a neighbour in it for an invite code');
          if (!INVITE_RE.test(invite)) fail(403, 'That invite code is not valid');
          t.update(b.ref, { memberCount: n + 1 });
          t.delete(ref('blocks', postal, 'invites', invite)); // single use
          prof.invite = invite;
        }
        t.set(ref('users', user.uid), prof);
      });
    } catch (e) {
      if (e?.code === 'permission-denied' && invite) fail(403, 'That invite code is invalid or has expired. Ask a neighbour for a new one.');
      throw e;
    }
    return { status: 201, body: await meState() };
  });

  // ----- invites (residents let neighbours in) -----
  const inviteView = (d) => {
    const created = d.data().created_at?.toDate?.() ?? new Date();
    return { code: d.id, created_at: ts(d.data().created_at), expires_at: new Date(created.getTime() + INVITE_DAYS * 86400000).toISOString() };
  };

  on('GET', '/api/invites', async () => {
    const me = await current();
    const snap = await getDocs(query(collection(db, 'blocks', me.block_id, 'invites'), where('created_by', '==', me.id)));
    const cutoff = Date.now() - INVITE_DAYS * 86400000;
    const [live, expired] = [[], []];
    for (const d of snap.docs) ((d.data().created_at?.toMillis?.() ?? Date.now()) > cutoff ? live : expired).push(d);
    await Promise.all(expired.map((d) => deleteDoc(d.ref).catch(() => {}))); // tidy up
    return live.sort((a, b) => (b.data().created_at?.toMillis?.() ?? 0) - (a.data().created_at?.toMillis?.() ?? 0)).map(inviteView);
  });

  on('POST', '/api/invites', async () => {
    const me = await current();
    const r = ref('blocks', me.block_id, 'invites', newInviteCode());
    await setDoc(r, { created_by: me.id, created_at: serverTimestamp() });
    return { status: 201, body: inviteView(await getDoc(r)) };
  });

  on('DELETE', '/api/invites/:code', async ({ code }) => {
    const me = await current();
    const snap = await get(ref('blocks', me.block_id, 'invites', String(code).toUpperCase()));
    if (!snap?.exists() || snap.data().created_by !== me.id) fail(404, 'Invite not found');
    await deleteDoc(snap.ref);
    return { status: 204 };
  });

  on('POST', '/api/auth/logout', async () => { await signOut(auth); return { status: 204 }; });

  on('GET', '/api/me', async () => meState());

  on('PATCH', '/api/me', async (_, b) => {
    const me = await current();
    const patch = {
      name: b.name !== undefined ? str(b.name, 'Name', { required: true, max: 60 }) : me.name,
      unit: b.unit !== undefined ? str(b.unit, 'Unit', { max: 20 }) : me.unit,
      bio: b.bio !== undefined ? str(b.bio, 'Bio', { max: 300 }) : me.bio,
    };
    if (b.new_password !== undefined) {
      if (String(b.new_password).length < 8) fail(400, 'New password must be at least 8 characters');
      try {
        await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(me.email, String(b.current_password ?? '')));
      } catch { fail(400, 'Current password is wrong'); }
      await updatePassword(auth.currentUser, String(b.new_password));
    }
    await updateDoc(ref('users', me.id), patch);
    return { ...(await meView({ ...me, ...patch })), email_verified: true };
  });

  /** Account deletion: remove every message I sent, one batch per request (keeps each batch's
   *  rules evaluation to a single request doc). Ratings are kept as neighbours' reputation. */
  async function deleteMyMessages(me, reqDocs) {
    for (const r of reqDocs) {
      const msgs = await getDocs(collection(db, 'requests', r.id, 'messages'));
      const mine = msgs.docs.filter((m) => m.data().sender_id === me.id);
      for (let i = 0; i < mine.length; i += 500) { // a batch holds at most 500 writes
        const batch = writeBatch(db);
        mine.slice(i, i + 500).forEach((m) => batch.delete(m.ref));
        await batch.commit();
      }
    }
  }

  on('DELETE', '/api/me', async (_, b) => {
    const me = await current();
    try {
      await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(me.email, String(b.password ?? '')));
    } catch { fail(400, 'Enter your current password to delete your account'); }
    // Do every read first, so a refused read fails before anything has been changed.
    const [reqs, items, invites] = await Promise.all([
      myRequests(me),
      getDocs(query(collection(db, 'items'), where('block_id', '==', me.block_id), where('deleted', '==', false))),
      getDocs(query(collection(db, 'blocks', me.block_id, 'invites'), where('created_by', '==', me.id))),
    ]);
    if (reqs.some((d) => ACTIVE.includes(d.data().status))) fail(409, 'Finish or cancel your active loans before deleting your account');
    await deleteMyMessages(me, reqs);
    // Listings are soft-deleted so neighbours' loan history and ratings stay intact; my open
    // invites go too (only I can revoke them, and only while I'm a resident).
    const batch = writeBatch(db);
    closePendingRequests(batch, me, reqs);
    for (const it of items.docs.filter((d) => d.data().owner_id === me.id)) {
      batch.update(it.ref, { deleted: true, available: false, photo_id: null, updated_at: serverTimestamp() });
      if (it.data().photo_id) batch.delete(ref('photos', it.data().photo_id));
    }
    invites.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    // The profile becomes a blank tombstone rather than disappearing, so this login can't
    // rejoin another block; the slot in my block is freed in the same write.
    await runTransaction(db, async (t) => {
      const blk = await t.get(ref('blocks', me.block_id));
      t.update(blk.ref, { memberCount: blk.data().memberCount - 1 });
      t.update(ref('users', me.id), { name: '', unit: '', bio: '', deleted: true, self_closed: true });
    });
    try {
      await deleteUser(auth.currentUser);
    } catch {
      // The profile is already closed; the next login attempt removes the login (see session()).
      await signOut(auth).catch(() => {});
    }
    return { status: 204 };
  });

  // ----- neighbours -----
  on('GET', '/api/users', async () => {
    const me = await current();
    const [users, ratings, items] = await Promise.all([
      blockUsers(me.block_id), blockRatings(me.block_id),
      getDocs(query(collection(db, 'items'), where('block_id', '==', me.block_id), where('deleted', '==', false))),
    ]);
    return [...users.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((u) => ({ ...publicUser(u, ratings), item_count: items.docs.filter((d) => d.data().owner_id === u.id).length }));
  });

  on('GET', '/api/users/:id', async ({ id }) => {
    const me = await current();
    const [users, ratings] = await Promise.all([blockUsers(me.block_id), blockRatings(me.block_id)]);
    const u = users.get(id);
    if (!u) fail(404, 'Neighbour not found');
    const received = ratingsFor(id, ratings)
      .map((r) => ({
        id: r.id, stars: r.stars, comment: r.comment, created_at: ts(r.created_at), rater_id: r.rater_id,
        rater_name: nameOf(users, r.rater_id), item_title: r.item_title, ratee_role: r.ratee_role,
      }));
    return { ...publicUser(u, ratings), ratings: received, items: await listItems(me, users, { owner: id }) };
  });

  // ----- items -----
  on('GET', '/api/items', async (_, __, qs) => {
    const me = await current();
    const owner = qs.get('owner') === 'me' ? me.id : qs.get('owner') || undefined;
    if (owner === me.id) await syncBookings(me);
    return listItems(me, await blockUsers(me.block_id), {
      search: str(qs.get('q'), 'Search', { max: 80 }),
      category: qs.get('category') || undefined,
      owner,
      available: qs.get('available') === '1' || qs.get('available') === 'true',
    });
  });

  on('GET', '/api/items/:id', async ({ id }) => {
    const me = await current();
    let item = await findItem(me, id);
    if (item.owner_id === me.id) { await syncBookings(me); item = await findItem(me, id); }
    const [users, ratings, mine] = await Promise.all([
      blockUsers(me.block_id), blockRatings(me.block_id),
      getDocs(query(collection(db, 'requests'), where('borrower_id', '==', me.id))),
    ]);
    const open = mine.docs.find((d) => d.data().item_id === id && OPEN.includes(d.data().status));
    const owner = users.get(item.owner_id);
    return {
      ...(await itemView(id, item, users)),
      bookings: (item.bookings ?? []).filter((b) => ACTIVE.includes(b.status)).map(({ start_date, end_date, status }) => ({ start_date, end_date, status })),
      my_request: open ? { id: open.id, status: open.data().status } : null,
      owner: owner ? publicUser(owner, ratings) : { id: item.owner_id, name: 'Former resident', unit: '', rating_avg: null, rating_count: 0 },
    };
  });

  on('POST', '/api/items', async (_, body) => {
    const me = await current();
    const { fields, photo } = await itemFields(body);
    const itemRef = doc(collection(db, 'items'));
    const batch = writeBatch(db);
    let photoId = null;
    if (photo) {
      const p = doc(collection(db, 'photos'));
      photoId = p.id;
      batch.set(p, { owner_id: me.id, block_id: me.block_id, data: photo });
    }
    batch.set(itemRef, {
      ...fields, owner_id: me.id, block_id: me.block_id, photo_id: photoId, deleted: false, bookings: [],
      created_at: serverTimestamp(), updated_at: serverTimestamp(),
    });
    await batch.commit();
    const users = await blockUsers(me.block_id);
    return { status: 201, body: await itemView(itemRef.id, (await getDoc(itemRef)).data(), users) };
  });

  on('PATCH', '/api/items/:id', async ({ id }, body) => {
    const me = await current();
    const item = await findItem(me, id);
    if (item.owner_id !== me.id) fail(403, 'Only the owner can edit this item');
    const { fields, photo, removePhoto } = await itemFields(body, item);
    const batch = writeBatch(db);
    let photoId = item.photo_id ?? null;
    if (photo) {
      const p = doc(collection(db, 'photos'));
      batch.set(p, { owner_id: me.id, block_id: me.block_id, data: photo });
      photoId = p.id;
    } else if (removePhoto) photoId = null;
    if (photoId !== item.photo_id && item.photo_id) batch.delete(ref('photos', item.photo_id));
    batch.update(ref('items', id), { ...fields, photo_id: photoId, updated_at: serverTimestamp() });
    await batch.commit();
    const users = await blockUsers(me.block_id);
    return itemView(id, (await getDoc(ref('items', id))).data(), users);
  });

  on('DELETE', '/api/items/:id', async ({ id }) => {
    const me = await current();
    const item = await findItem(me, id);
    if (item.owner_id !== me.id) fail(403, 'Only the owner can delete this item');
    const lending = await getDocs(query(collection(db, 'requests'), where('lender_id', '==', me.id)));
    const forItem = lending.docs.filter((d) => d.data().item_id === id);
    if (forItem.some((d) => ACTIVE.includes(d.data().status))) fail(409, 'This item has an approved or ongoing loan. Finish or cancel it first.');
    // Soft delete: the listing disappears, but past loans and their ratings stay intact.
    const batch = writeBatch(db);
    batch.update(ref('items', id), { deleted: true, available: false, photo_id: null, bookings: [], updated_at: serverTimestamp() });
    if (item.photo_id) batch.delete(ref('photos', item.photo_id));
    for (const d of forItem.filter((x) => x.data().status === 'pending')) {
      batch.update(d.ref, { status: 'declined', updated_at: serverTimestamp() });
    }
    await batch.commit();
    return { status: 204 };
  });

  // ----- requests / loans -----
  on('GET', '/api/requests', async (_, __, qs) => {
    const me = await current();
    await syncBookings(me);
    const users = await blockUsers(me.block_id);
    let docs = await myRequests(me);
    const role = qs.get('role');
    if (role === 'incoming') docs = docs.filter((d) => d.data().lender_id === me.id);
    if (role === 'outgoing') docs = docs.filter((d) => d.data().borrower_id === me.id);
    if (qs.get('status')) docs = docs.filter((d) => d.data().status === qs.get('status'));
    const rank = { borrowed: 0, pending: 1, approved: 2 };
    docs.sort((a, b) => (rank[a.data().status] ?? 3) - (rank[b.data().status] ?? 3)
      || (b.data().updated_at?.toMillis?.() ?? 0) - (a.data().updated_at?.toMillis?.() ?? 0));
    return Promise.all(docs.map((d) => requestView(d.id, d.data(), me, users)));
  });

  on('GET', '/api/requests/:id', async ({ id }) => {
    const me = await current();
    const r = await findRequest(me, id);
    return requestView(id, r, me, await blockUsers(me.block_id));
  });

  on('POST', '/api/requests', async (_, body) => {
    const me = await current();
    const item = await findItem(me, body.item_id);
    if (item.owner_id === me.id) fail(400, "You can't borrow your own item");
    if (!item.available) fail(409, 'This item is not available right now');
    const { start_date: start, end_date: end } = body;
    const note = str(body.note, 'Note', { max: 500 });
    assertDates(start, end, item.max_days);
    const mine = await getDocs(query(collection(db, 'requests'), where('borrower_id', '==', me.id)));
    if (mine.docs.some((d) => d.data().item_id === item.id && OPEN.includes(d.data().status))) {
      fail(409, 'You already have an open request for this item');
    }
    assertNoOverlap(item, start, end);
    const rRef = doc(collection(db, 'requests'));
    const batch = writeBatch(db);
    batch.set(rRef, {
      item_id: item.id, borrower_id: me.id, lender_id: item.owner_id, block_id: me.block_id,
      start_date: start, end_date: end, note, status: 'pending', created_at: serverTimestamp(), updated_at: serverTimestamp(),
    });
    if (note) batch.set(doc(collection(db, 'requests', rRef.id, 'messages')), { sender_id: me.id, body: note, created_at: serverTimestamp() });
    await batch.commit();
    return { status: 201, body: await requestView(rRef.id, (await getDoc(rRef)).data(), me, await blockUsers(me.block_id)) };
  });

  on('PATCH', '/api/requests/:id', async ({ id }, b) => {
    const me = await current();
    let r = await findRequest(me, id);
    const role = r.lender_id === me.id ? 'lender' : 'borrower';

    if (b.start_date !== undefined || b.end_date !== undefined || b.note !== undefined) {
      if (role !== 'borrower') fail(403, 'Only the borrower can change dates or the note');
      if (r.status !== 'pending') fail(409, 'Dates can only be changed while the request is pending');
      const item = (await getDoc(ref('items', r.item_id))).data();
      const start = b.start_date ?? r.start_date;
      const end = b.end_date ?? r.end_date;
      assertDates(start, end, item.max_days);
      assertNoOverlap(item, start, end, r.id);
      const note = b.note !== undefined ? str(b.note, 'Note', { max: 500 }) : r.note;
      await updateDoc(ref('requests', id), { start_date: start, end_date: end, note, updated_at: serverTimestamp() });
      r = { ...r, start_date: start, end_date: end, note };
    }

    if (b.status !== undefined && b.status !== r.status) {
      const who = TRANSITIONS[r.status]?.[b.status];
      if (!who) fail(409, `Can't change a ${r.status} request to ${b.status}`);
      if (who !== 'either' && who !== role) fail(403, `Only the ${who} can mark this ${b.status}`);
      // checked before writing: the rules enforce this too, but a denied write reads as 404
      if (b.status === 'approved' && r.start_date < today()) fail(409, 'These dates have passed – ask the borrower to pick new dates');
      if (b.status === 'borrowed' && r.start_date > today()) fail(409, `This loan starts on ${r.start_date}. You can mark it handed over from then.`);
      if (b.status === 'approved') {
        const bp = await get(ref('users', r.borrower_id));
        if (!bp?.exists() || bp.data().deleted) fail(409, 'This neighbour has left BlockShare, so the request can no longer be approved');
      }
      let batch = writeBatch(db);
      batch.update(ref('requests', id), { status: b.status, updated_at: serverTimestamp() });
      let freesBooking = false;
      if (role === 'lender') {
        const itemSnap = await getDoc(ref('items', r.item_id));
        const item = itemSnap.data();
        if (b.status === 'approved') assertNoOverlap(item, r.start_date, r.end_date, r.id);
        if (!item.deleted) batch.update(itemSnap.ref, { bookings: bookingsWith(item, r, b.status), updated_at: serverTimestamp() });
      } else if (r.status === 'approved' && b.status === 'cancelled') {
        // free the dates now; the rules let a borrower drop only their own booking entry
        const itemSnap = await getDoc(ref('items', r.item_id));
        const item = itemSnap.data();
        if (item && !item.deleted && (item.bookings ?? []).some((x) => x.request_id === r.id)) {
          batch.update(itemSnap.ref, { bookings: bookingsWith(item, r, b.status), updated_at: serverTimestamp() });
          freesBooking = true;
        }
      }
      try {
        await batch.commit();
      } catch (e) {
        // The owner changed the item's bookings between our read and write, so the rules refused
        // the booking edit. Still cancel; the owner's next syncBookings frees the dates.
        if (!freesBooking || e?.code !== 'permission-denied') throw e;
        batch = writeBatch(db);
        batch.update(ref('requests', id), { status: b.status, updated_at: serverTimestamp() });
        await batch.commit();
      }
    }
    return requestView(id, (await getDoc(ref('requests', id))).data(), me, await blockUsers(me.block_id));
  });

  on('DELETE', '/api/requests/:id', async ({ id }) => {
    const me = await current();
    const r = await findRequest(me, id);
    const role = r.lender_id === me.id ? 'lender' : 'borrower';
    const deletable = role === 'borrower' ? ['pending', 'declined', 'cancelled'] : ['declined', 'cancelled'];
    if (!deletable.includes(r.status)) {
      fail(409, r.status === 'returned' ? 'Completed loans are kept as history' : `You can't delete a ${r.status} request`);
    }
    // Delete the whole thread (both parties' messages) with the request, in one batch: the rules
    // only allow deleting the other person's messages while the request goes in the same write.
    // A batch holds at most 500 writes, which a single loan's thread won't reach.
    const msgs = await getDocs(collection(db, 'requests', id, 'messages'));
    const batch = writeBatch(db);
    msgs.docs.forEach((m) => batch.delete(m.ref));
    batch.delete(ref('requests', id));
    await batch.commit();
    return { status: 204 };
  });

  // ----- messages (id = "<requestId>~<messageId>") -----
  const msgView = (rid, d, users) => ({
    id: `${rid}~${d.id}`, request_id: rid, sender_id: d.data().sender_id,
    sender_name: nameOf(users, d.data().sender_id), body: d.data().body, created_at: ts(d.data().created_at),
  });

  on('GET', '/api/requests/:id/messages', async ({ id }) => {
    const me = await current();
    await findRequest(me, id);
    const [snap, users] = await Promise.all([getDocs(collection(db, 'requests', id, 'messages')), blockUsers(me.block_id)]);
    return snap.docs
      .sort((a, b) => (a.data().created_at?.toMillis?.() ?? 0) - (b.data().created_at?.toMillis?.() ?? 0))
      .map((d) => msgView(id, d, users));
  });

  on('POST', '/api/requests/:id/messages', async ({ id }, b) => {
    const me = await current();
    await findRequest(me, id);
    const body = str(b.body, 'Message', { required: true, max: 1000 });
    const mRef = doc(collection(db, 'requests', id, 'messages'));
    await setDoc(mRef, { sender_id: me.id, body, created_at: serverTimestamp() });
    return { status: 201, body: msgView(id, await getDoc(mRef), await blockUsers(me.block_id)) };
  });

  async function ownMessage(me, msgId) {
    const [rid, mid] = String(msgId).split('~');
    if (!rid || !mid) fail(404, 'Message not found');
    await findRequest(me, rid);
    const snap = await getDoc(ref('requests', rid, 'messages', mid));
    if (!snap.exists()) fail(404, 'Message not found');
    if (snap.data().sender_id !== me.id) fail(403, 'You can only change your own messages');
    return { rid, snap };
  }

  on('PATCH', '/api/messages/:id', async ({ id }, b) => {
    const me = await current();
    const { rid, snap } = await ownMessage(me, id);
    const body = str(b.body, 'Message', { required: true, max: 1000 });
    await updateDoc(snap.ref, { body });
    return msgView(rid, await getDoc(snap.ref), await blockUsers(me.block_id));
  });

  on('DELETE', '/api/messages/:id', async ({ id }) => {
    const me = await current();
    const { snap } = await ownMessage(me, id);
    await deleteDoc(snap.ref);
    return { status: 204 };
  });

  // ----- ratings (id = "<requestId>_<raterUid>") -----
  function ratingInput(body) {
    const stars = Number(body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) fail(400, 'Stars must be a whole number from 1 to 5');
    return { stars, comment: str(body.comment, 'Comment', { max: 300 }) };
  }
  const ratingView = (s) => ({ id: s.id, ...s.data(), created_at: ts(s.data().created_at) });

  on('POST', '/api/requests/:id/rating', async ({ id }, body) => {
    const me = await current();
    const r = await findRequest(me, id);
    if (r.status !== 'returned') fail(409, 'You can rate once the item has been returned');
    const { stars, comment } = ratingInput(body);
    const rRef = ref('ratings', `${id}_${me.id}`);
    if ((await get(rRef))?.exists()) fail(409, 'You already rated this loan. Edit your rating instead.');
    const lender = r.lender_id === me.id;
    const item = (await getDoc(ref('items', r.item_id))).data();
    await setDoc(rRef, {
      request_id: id, rater_id: me.id, ratee_id: lender ? r.borrower_id : r.lender_id,
      ratee_role: lender ? 'borrower' : 'lender', block_id: r.block_id, item_title: item.title,
      stars, comment, created_at: serverTimestamp(),
    });
    return { status: 201, body: ratingView(await getDoc(rRef)) };
  });

  async function ownRating(me, id) {
    const snap = await get(ref('ratings', String(id)));
    if (!snap?.exists()) fail(404, 'Rating not found');
    if (snap.data().rater_id !== me.id) fail(403, 'You can only change your own ratings');
    return snap;
  }

  on('PATCH', '/api/ratings/:id', async ({ id }, b) => {
    const me = await current();
    const snap = await ownRating(me, id);
    const { stars, comment } = ratingInput({ stars: b.stars ?? snap.data().stars, comment: b.comment ?? snap.data().comment });
    await updateDoc(snap.ref, { stars, comment });
    return ratingView(await getDoc(snap.ref));
  });

  on('DELETE', '/api/ratings/:id', async ({ id }) => {
    const me = await current();
    await deleteDoc((await ownRating(me, id)).ref);
    return { status: 204 };
  });

  /** Dispatch a REST-style call. Resolves with the response body (null for 204); rejects with ApiError. */
  async function request(method, url, body) {
    const u = new URL(url, 'http://local');
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(u.pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      try {
        const out = await r.handler(params, formToObject(body), u.searchParams);
        if (out && typeof out === 'object' && 'status' in out && Object.keys(out).every((k) => k === 'status' || k === 'body')) {
          return out.body ?? null;
        }
        return out;
      } catch (err) {
        throw translate(err);
      }
    }
    throw new ApiError(404, 'Not found');
  }

  return { request, auth, db };
}
