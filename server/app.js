import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tx } from './db.js';
import {
  HttpError, CATEGORIES, CATEGORY_IDS, CONDITIONS, sgToday, daysBetween, isIsoDate,
  hashPassword, verifyPassword, parseCookies, str,
} from './util.js';

const COOKIE = 'bs_session';
const SESSION_DAYS = 30;
export const MAX_BLOCK_MEMBERS = 10; // each block (postal code) holds at most 10 residents

/**
 * Build the Express app. Does not listen, so tests can mount it with supertest.
 * @param {{ db: import('node:sqlite').DatabaseSync, uploadsDir: string, today?: () => string, corsOrigins?: string[] }} opts
 *   corsOrigins: front-end origins allowed to call the API from another site (e.g. GitHub Pages).
 */
export function createApp({ db, uploadsDir, today = sgToday, corsOrigins = [] }) {
  fs.mkdirSync(uploadsDir, { recursive: true });
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // CORS for a front end hosted elsewhere. Auth then uses the Bearer token, not cookies,
  // because browsers (notably Safari) block cross-site cookies.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && corsOrigins.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') return res.status(204).end();
    }
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use('/uploads', express.static(uploadsDir, { maxAge: '1d' }));

  const q = (sql) => db.prepare(sql);

  // ---------- uploads ----------
  const upload = multer({
    storage: multer.diskStorage({
      destination: uploadsDir,
      filename: (_req, file, cb) => {
        const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[file.mimetype];
        cb(null, `${crypto.randomBytes(12).toString('hex')}${ext}`);
      },
    }),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) cb(null, true);
      else cb(new HttpError(400, 'Photo must be a JPG, PNG or WebP image'));
    },
  });
  const photoUpload = (req, res, next) =>
    upload.single('photo')(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'Photo must be 5 MB or smaller'));
      next(err.status ? err : new HttpError(400, err.message));
    });
  const removePhoto = (file) => {
    if (!file) return;
    const p = path.join(uploadsDir, path.basename(file));
    fs.rm(p, { force: true }, () => {});
  };

  // ---------- auth ----------
  function startSession(res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    q('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
    res.cookie(COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
      maxAge: SESSION_DAYS * 24 * 3600 * 1000, path: '/',
    });
    return token;
  }

  // Session token from the same-origin cookie, or an `Authorization: Bearer` header (cross-origin front end).
  app.use((req, _res, next) => {
    const bearer = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    const token = bearer ?? parseCookies(req.headers.cookie)[COOKIE];
    if (token) {
      req.user = q(`SELECT u.id, u.block_id, u.name, u.email, u.unit, u.bio, u.created_at
                    FROM sessions s JOIN users u ON u.id = s.user_id
                    WHERE s.token = ? AND s.created_at > datetime('now', '-${SESSION_DAYS} days')`).get(token);
      req.sessionToken = token;
    }
    next();
  });
  const auth = (req, _res, next) => (req.user ? next() : next(new HttpError(401, 'Please log in')));

  const blockOf = (id) => q('SELECT id, postal_code, name FROM blocks WHERE id = ?').get(id);
  const meView = (u) => ({ ...publicUser(u.id), email: u.email, block: blockOf(u.block_id) });

  function publicUser(id) {
    const u = q('SELECT id, block_id, name, unit, bio, created_at FROM users WHERE id = ?').get(id);
    if (!u) return null;
    const r = q('SELECT COUNT(*) AS count, ROUND(AVG(stars), 1) AS avg FROM ratings WHERE ratee_id = ?').get(id);
    return { ...u, rating_avg: r.avg, rating_count: r.count };
  }

  app.get('/api/meta', (_req, res) => res.json({ categories: CATEGORIES, conditions: CONDITIONS, today: today(), max_block_members: MAX_BLOCK_MEMBERS }));

  app.get('/api/blocks/:postal', (req, res) => {
    const b = q(`SELECT postal_code, name, (SELECT COUNT(*) FROM users u WHERE u.block_id = blocks.id) AS member_count
                 FROM blocks WHERE postal_code = ?`).get(req.params.postal);
    res.json(b
      ? { exists: true, ...b, max_members: MAX_BLOCK_MEMBERS, full: b.member_count >= MAX_BLOCK_MEMBERS }
      : { exists: false, postal_code: req.params.postal, member_count: 0, max_members: MAX_BLOCK_MEMBERS, full: false });
  });

  app.post('/api/auth/signup', (req, res) => {
    const name = str(req.body.name, 'Name', { required: true, max: 60 });
    const email = str(req.body.email, 'Email', { required: true, max: 120 }).toLowerCase();
    const password = String(req.body.password ?? '');
    const postal = str(req.body.postal_code, 'Postal code', { required: true, max: 6 });
    const unit = str(req.body.unit, 'Unit', { max: 20 });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
    if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
    if (!/^\d{6}$/.test(postal)) throw new HttpError(400, 'Postal code must be 6 digits');
    if (q('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'That email is already registered');

    const user = tx(db, () => {
      let block = q('SELECT id FROM blocks WHERE postal_code = ?').get(postal);
      if (block) {
        const n = q('SELECT COUNT(*) AS n FROM users WHERE block_id = ?').get(block.id).n;
        if (n >= MAX_BLOCK_MEMBERS) throw new HttpError(409, `This block already has the maximum of ${MAX_BLOCK_MEMBERS} residents`);
      } else {
        const blockName = str(req.body.block_name, 'Block name', { max: 80 }) || `Block ${postal}`;
        block = { id: Number(q('INSERT INTO blocks (postal_code, name) VALUES (?, ?)').run(postal, blockName).lastInsertRowid) };
      }
      const id = Number(q('INSERT INTO users (block_id, name, email, password_hash, unit) VALUES (?, ?, ?, ?, ?)')
        .run(block.id, name, email, hashPassword(password), unit).lastInsertRowid);
      return q('SELECT * FROM users WHERE id = ?').get(id);
    });
    const token = startSession(res, user.id);
    res.status(201).json({ ...meView(user), token });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    const u = q('SELECT * FROM users WHERE email = ?').get(email);
    if (!u || !verifyPassword(String(req.body.password ?? ''), u.password_hash)) {
      throw new HttpError(401, 'Wrong email or password');
    }
    const token = startSession(res, u.id);
    res.json({ ...meView(u), token });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (req.sessionToken) q('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
    res.clearCookie(COOKIE, { path: '/' });
    res.status(204).end();
  });

  // ---------- profile (users) ----------
  app.get('/api/me', auth, (req, res) => res.json(meView(req.user)));

  app.patch('/api/me', auth, (req, res) => {
    const b = req.body;
    const cur = req.user;
    const name = b.name !== undefined ? str(b.name, 'Name', { required: true, max: 60 }) : cur.name;
    const unit = b.unit !== undefined ? str(b.unit, 'Unit', { max: 20 }) : cur.unit;
    const bio = b.bio !== undefined ? str(b.bio, 'Bio', { max: 300 }) : cur.bio;
    q('UPDATE users SET name = ?, unit = ?, bio = ? WHERE id = ?').run(name, unit, bio, cur.id);
    if (b.new_password !== undefined) {
      const full = q('SELECT password_hash FROM users WHERE id = ?').get(cur.id);
      if (!verifyPassword(String(b.current_password ?? ''), full.password_hash)) throw new HttpError(400, 'Current password is wrong');
      if (String(b.new_password).length < 8) throw new HttpError(400, 'New password must be at least 8 characters');
      q('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(b.new_password)), cur.id);
    }
    res.json(meView(q('SELECT * FROM users WHERE id = ?').get(cur.id)));
  });

  app.delete('/api/me', auth, (req, res) => {
    const uid = req.user.id;
    const active = q(`SELECT COUNT(*) AS n FROM requests WHERE (borrower_id = ? OR lender_id = ?)
                      AND status IN ('approved','borrowed')`).get(uid, uid).n;
    if (active) throw new HttpError(409, 'Finish or cancel your active loans before deleting your account');
    const photos = q('SELECT photo FROM items WHERE owner_id = ? AND photo IS NOT NULL').all(uid);
    q('DELETE FROM users WHERE id = ?').run(uid); // cascades sessions, items, requests, messages, ratings
    photos.forEach((p) => removePhoto(p.photo));
    res.clearCookie(COOKIE, { path: '/' });
    res.status(204).end();
  });

  app.get('/api/users', auth, (req, res) => {
    const rows = q(`SELECT u.id FROM users u WHERE u.block_id = ? ORDER BY u.name`).all(req.user.block_id);
    res.json(rows.map((r) => ({
      ...publicUser(r.id),
      item_count: q('SELECT COUNT(*) AS n FROM items WHERE owner_id = ? AND deleted_at IS NULL').get(r.id).n,
    })));
  });

  app.get('/api/users/:id', auth, (req, res) => {
    const u = publicUser(Number(req.params.id));
    if (!u || u.block_id !== req.user.block_id) throw new HttpError(404, 'Neighbour not found');
    const ratings = q(`SELECT r.id, r.stars, r.comment, r.created_at, r.rater_id, u.name AS rater_name, i.title AS item_title,
                         CASE WHEN rq.lender_id = r.ratee_id THEN 'lender' ELSE 'borrower' END AS ratee_role
                       FROM ratings r JOIN users u ON u.id = r.rater_id
                       JOIN requests rq ON rq.id = r.request_id JOIN items i ON i.id = rq.item_id
                       WHERE r.ratee_id = ? ORDER BY r.created_at DESC, r.id DESC`).all(u.id);
    const items = listItems(req.user, { owner: u.id });
    res.json({ ...u, ratings, items });
  });

  // ---------- items ----------
  function itemView(row) {
    const loan = q(`SELECT end_date FROM requests WHERE item_id = ? AND status = 'borrowed'`).get(row.id);
    return {
      ...row,
      available: !!row.available,
      photo_url: row.photo ? `/uploads/${row.photo}` : null,
      on_loan_until: loan ? loan.end_date : null,
      status: loan ? 'on_loan' : row.available ? 'available' : 'paused',
    };
  }

  function listItems(user, { search, category, owner, available } = {}) {
    const where = ['i.block_id = ?', 'i.deleted_at IS NULL'];
    const args = [user.block_id];
    if (search) { where.push('(i.title LIKE ? OR i.description LIKE ?)'); args.push(`%${search}%`, `%${search}%`); }
    if (category) { where.push('i.category = ?'); args.push(category); }
    if (owner) { where.push('i.owner_id = ?'); args.push(Number(owner)); }
    if (available) where.push(`i.available = 1 AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.item_id = i.id AND r.status = 'borrowed')`);
    const rows = q(`SELECT i.*, u.name AS owner_name, u.unit AS owner_unit FROM items i JOIN users u ON u.id = i.owner_id
                    WHERE ${where.join(' AND ')} ORDER BY i.created_at DESC, i.id DESC`).all(...args);
    return rows.map(itemView);
  }

  function findItem(user, id) {
    const row = q(`SELECT i.*, u.name AS owner_name, u.unit AS owner_unit FROM items i JOIN users u ON u.id = i.owner_id
                   WHERE i.id = ?`).get(Number(id));
    if (!row || row.deleted_at || row.block_id !== user.block_id) throw new HttpError(404, 'Item not found');
    return row;
  }

  function itemFields(body, existing = {}) {
    const has = (k) => body[k] !== undefined;
    const out = {
      title: has('title') ? str(body.title, 'Title', { required: true, max: 80 }) : existing.title,
      description: has('description') ? str(body.description, 'Description', { max: 1000 }) : existing.description ?? '',
      category: has('category') ? String(body.category) : existing.category,
      condition: has('condition') ? String(body.condition) : existing.condition ?? 'good',
      max_days: has('max_days') ? Number(body.max_days) : existing.max_days ?? 7,
      available: has('available') ? (body.available === true || body.available === 'true' || body.available === '1' || body.available === 1) : existing.available ?? true,
    };
    if (!out.title) throw new HttpError(400, 'Title is required');
    if (!CATEGORY_IDS.has(out.category)) throw new HttpError(400, 'Pick a valid category');
    if (!CONDITIONS.includes(out.condition)) throw new HttpError(400, 'Pick a valid condition');
    if (!Number.isInteger(out.max_days) || out.max_days < 1 || out.max_days > 60) throw new HttpError(400, 'Max loan length must be 1–60 days');
    return out;
  }

  app.get('/api/items', auth, (req, res) => {
    res.json(listItems(req.user, {
      search: str(req.query.q, 'Search', { max: 80 }),
      category: req.query.category || undefined,
      owner: req.query.owner === 'me' ? req.user.id : req.query.owner,
      available: req.query.available === '1' || req.query.available === 'true',
    }));
  });

  app.get('/api/items/:id', auth, (req, res) => {
    const item = itemView(findItem(req.user, req.params.id));
    const bookings = q(`SELECT start_date, end_date, status FROM requests WHERE item_id = ? AND status IN ('approved','borrowed')
                        ORDER BY start_date`).all(item.id);
    const myRequest = q(`SELECT id, status FROM requests WHERE item_id = ? AND borrower_id = ? AND status IN ('pending','approved','borrowed')`)
      .get(item.id, req.user.id) ?? null;
    res.json({ ...item, bookings, my_request: myRequest, owner: publicUser(item.owner_id) });
  });

  app.post('/api/items', auth, photoUpload, (req, res) => {
    let f;
    try { f = itemFields(req.body); } catch (e) { removePhoto(req.file?.filename); throw e; }
    const id = Number(q(`INSERT INTO items (owner_id, block_id, title, description, category, condition, max_days, available, photo)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.user.id, req.user.block_id, f.title, f.description, f.category, f.condition, f.max_days, f.available ? 1 : 0,
        req.file?.filename ?? null).lastInsertRowid);
    res.status(201).json(itemView(findItem(req.user, id)));
  });

  app.patch('/api/items/:id', auth, photoUpload, (req, res) => {
    let item;
    try {
      item = findItem(req.user, req.params.id);
      if (item.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can edit this item');
    } catch (e) { removePhoto(req.file?.filename); throw e; }
    let f;
    try { f = itemFields(req.body, { ...item, available: !!item.available }); } catch (e) { removePhoto(req.file?.filename); throw e; }
    let photo = item.photo;
    if (req.file) photo = req.file.filename;
    else if (req.body.remove_photo === 'true' || req.body.remove_photo === true) photo = null;
    q(`UPDATE items SET title = ?, description = ?, category = ?, condition = ?, max_days = ?, available = ?, photo = ?,
       updated_at = datetime('now') WHERE id = ?`)
      .run(f.title, f.description, f.category, f.condition, f.max_days, f.available ? 1 : 0, photo, item.id);
    if (photo !== item.photo) removePhoto(item.photo);
    res.json(itemView(findItem(req.user, item.id)));
  });

  app.delete('/api/items/:id', auth, (req, res) => {
    const item = findItem(req.user, req.params.id);
    if (item.owner_id !== req.user.id) throw new HttpError(403, 'Only the owner can delete this item');
    const active = q(`SELECT COUNT(*) AS n FROM requests WHERE item_id = ? AND status IN ('approved','borrowed')`).get(item.id).n;
    if (active) throw new HttpError(409, 'This item has an approved or ongoing loan. Finish or cancel it first.');
    // Soft delete: the listing disappears, but past loans and their ratings stay intact.
    tx(db, () => {
      q(`UPDATE items SET deleted_at = datetime('now'), available = 0, photo = NULL, updated_at = datetime('now') WHERE id = ?`).run(item.id);
      q(`UPDATE requests SET status = 'cancelled', updated_at = datetime('now') WHERE item_id = ? AND status = 'pending'`).run(item.id);
    });
    removePhoto(item.photo);
    res.status(204).end();
  });

  // ---------- borrow requests / loans ----------
  const REQ_SELECT = `SELECT r.*, i.title AS item_title, i.category AS item_category, i.photo AS item_photo, i.deleted_at AS item_deleted_at,
      b.name AS borrower_name, b.unit AS borrower_unit, l.name AS lender_name, l.unit AS lender_unit,
      (SELECT COUNT(*) FROM messages m WHERE m.request_id = r.id) AS message_count,
      (SELECT body FROM messages m WHERE m.request_id = r.id ORDER BY m.id DESC LIMIT 1) AS last_message
    FROM requests r JOIN items i ON i.id = r.item_id JOIN users b ON b.id = r.borrower_id JOIN users l ON l.id = r.lender_id`;

  function requestView(r, userId) {
    const t = today();
    const myRating = q('SELECT id, stars, comment FROM ratings WHERE request_id = ? AND rater_id = ?').get(r.id, userId) ?? null;
    const theirRating = q('SELECT id, stars, comment FROM ratings WHERE request_id = ? AND rater_id != ?').get(r.id, userId) ?? null;
    return {
      ...r,
      item_photo_url: r.item_photo ? `/uploads/${r.item_photo}` : null,
      role: r.lender_id === userId ? 'lender' : 'borrower',
      item_deleted: !!r.item_deleted_at,
      overdue: r.status === 'borrowed' && r.end_date < t,
      days_left: ['approved', 'borrowed'].includes(r.status) ? daysBetween(t, r.end_date) : null,
      my_rating: myRating,
      their_rating: theirRating,
    };
  }

  function findRequest(user, id) {
    const r = q(`${REQ_SELECT} WHERE r.id = ?`).get(Number(id));
    if (!r || (r.borrower_id !== user.id && r.lender_id !== user.id)) throw new HttpError(404, 'Request not found');
    return r;
  }

  function assertDates(start, end, maxDays, { allowPast = false } = {}) {
    if (!isIsoDate(start) || !isIsoDate(end)) throw new HttpError(400, 'Dates must be YYYY-MM-DD');
    if (end < start) throw new HttpError(400, 'Return date must be on or after the start date');
    if (!allowPast && start < today()) throw new HttpError(400, 'Start date cannot be in the past');
    if (daysBetween(start, end) + 1 > maxDays) throw new HttpError(400, `This item can be borrowed for at most ${maxDays} day(s)`);
  }

  function assertNoOverlap(itemId, start, end, exceptId = 0) {
    const clash = q(`SELECT 1 FROM requests WHERE item_id = ? AND id != ? AND status IN ('approved','borrowed')
                     AND start_date <= ? AND end_date >= ?`).get(itemId, exceptId, end, start);
    if (clash) throw new HttpError(409, 'Those dates overlap with an existing booking');
  }

  app.get('/api/requests', auth, (req, res) => {
    const role = req.query.role;
    const uid = req.user.id;
    let where = '(r.borrower_id = ? OR r.lender_id = ?)';
    let args = [uid, uid];
    if (role === 'incoming') { where = 'r.lender_id = ?'; args = [uid]; }
    if (role === 'outgoing') { where = 'r.borrower_id = ?'; args = [uid]; }
    if (req.query.status) { where += ' AND r.status = ?'; args.push(String(req.query.status)); }
    const rows = q(`${REQ_SELECT} WHERE ${where}
      ORDER BY CASE r.status WHEN 'borrowed' THEN 0 WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END,
               r.updated_at DESC, r.id DESC`).all(...args);
    res.json(rows.map((r) => requestView(r, uid)));
  });

  app.get('/api/requests/:id', auth, (req, res) => res.json(requestView(findRequest(req.user, req.params.id), req.user.id)));

  app.post('/api/requests', auth, (req, res) => {
    const item = findItem(req.user, req.body.item_id);
    if (item.owner_id === req.user.id) throw new HttpError(400, "You can't borrow your own item");
    if (!item.available) throw new HttpError(409, 'This item is not available right now');
    const { start_date: start, end_date: end } = req.body;
    const note = str(req.body.note, 'Note', { max: 500 });
    assertDates(start, end, item.max_days);
    const open = q(`SELECT 1 FROM requests WHERE item_id = ? AND borrower_id = ? AND status IN ('pending','approved','borrowed')`)
      .get(item.id, req.user.id);
    if (open) throw new HttpError(409, 'You already have an open request for this item');
    assertNoOverlap(item.id, start, end);
    const id = tx(db, () => {
      const rid = Number(q(`INSERT INTO requests (item_id, borrower_id, lender_id, start_date, end_date, note) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(item.id, req.user.id, item.owner_id, start, end, note).lastInsertRowid);
      if (note) q('INSERT INTO messages (request_id, sender_id, body) VALUES (?, ?, ?)').run(rid, req.user.id, note);
      return rid;
    });
    res.status(201).json(requestView(findRequest(req.user, id), req.user.id));
  });

  // Allowed status transitions: from -> { to: who }
  const TRANSITIONS = {
    pending: { approved: 'lender', declined: 'lender', cancelled: 'borrower' },
    approved: { borrowed: 'lender', cancelled: 'either' },
    borrowed: { returned: 'lender' },
  };

  app.patch('/api/requests/:id', auth, (req, res) => {
    const r = findRequest(req.user, req.params.id);
    const role = r.lender_id === req.user.id ? 'lender' : 'borrower';
    const b = req.body;

    if (b.start_date !== undefined || b.end_date !== undefined || b.note !== undefined) {
      if (role !== 'borrower') throw new HttpError(403, 'Only the borrower can change dates or the note');
      if (r.status !== 'pending') throw new HttpError(409, 'Dates can only be changed while the request is pending');
      const item = q('SELECT max_days FROM items WHERE id = ?').get(r.item_id);
      const start = b.start_date ?? r.start_date;
      const end = b.end_date ?? r.end_date;
      assertDates(start, end, item.max_days);
      assertNoOverlap(r.item_id, start, end, r.id);
      const note = b.note !== undefined ? str(b.note, 'Note', { max: 500 }) : r.note;
      q(`UPDATE requests SET start_date = ?, end_date = ?, note = ?, updated_at = datetime('now') WHERE id = ?`).run(start, end, note, r.id);
    }

    if (b.status !== undefined && b.status !== r.status) {
      const who = TRANSITIONS[r.status]?.[b.status];
      if (!who) throw new HttpError(409, `Can't change a ${r.status} request to ${b.status}`);
      if (who !== 'either' && who !== role) throw new HttpError(403, `Only the ${who} can mark this ${b.status}`);
      if (b.status === 'approved') {
        const cur = q('SELECT start_date, end_date FROM requests WHERE id = ?').get(r.id);
        assertNoOverlap(r.item_id, cur.start_date, cur.end_date, r.id);
      }
      q(`UPDATE requests SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(b.status, r.id);
    }
    res.json(requestView(findRequest(req.user, r.id), req.user.id));
  });

  app.delete('/api/requests/:id', auth, (req, res) => {
    const r = findRequest(req.user, req.params.id);
    const role = r.lender_id === req.user.id ? 'lender' : 'borrower';
    const deletable = role === 'borrower' ? ['pending', 'declined', 'cancelled'] : ['declined', 'cancelled'];
    if (!deletable.includes(r.status)) {
      throw new HttpError(409, r.status === 'returned' ? 'Completed loans are kept as history' : `You can't delete a ${r.status} request`);
    }
    q('DELETE FROM requests WHERE id = ?').run(r.id);
    res.status(204).end();
  });

  // ---------- messages ----------
  const msgSelect = `SELECT m.id, m.request_id, m.sender_id, u.name AS sender_name, m.body, m.created_at
                     FROM messages m JOIN users u ON u.id = m.sender_id`;

  app.get('/api/requests/:id/messages', auth, (req, res) => {
    const r = findRequest(req.user, req.params.id);
    res.json(q(`${msgSelect} WHERE m.request_id = ? ORDER BY m.id`).all(r.id));
  });

  app.post('/api/requests/:id/messages', auth, (req, res) => {
    const r = findRequest(req.user, req.params.id);
    const body = str(req.body.body, 'Message', { required: true, max: 1000 });
    const id = q('INSERT INTO messages (request_id, sender_id, body) VALUES (?, ?, ?)').run(r.id, req.user.id, body).lastInsertRowid;
    q(`UPDATE requests SET updated_at = datetime('now') WHERE id = ?`).run(r.id);
    res.status(201).json(q(`${msgSelect} WHERE m.id = ?`).get(id));
  });

  app.patch('/api/messages/:id', auth, (req, res) => {
    const m = ownMessage(req);
    const body = str(req.body.body, 'Message', { required: true, max: 1000 });
    q('UPDATE messages SET body = ? WHERE id = ?').run(body, m.id);
    res.json(q(`${msgSelect} WHERE m.id = ?`).get(m.id));
  });

  app.delete('/api/messages/:id', auth, (req, res) => {
    const m = ownMessage(req);
    q('DELETE FROM messages WHERE id = ?').run(m.id);
    res.status(204).end();
  });

  function ownMessage(req) {
    const m = q('SELECT * FROM messages WHERE id = ?').get(Number(req.params.id));
    if (!m) throw new HttpError(404, 'Message not found');
    findRequest(req.user, m.request_id); // 404 unless participant
    if (m.sender_id !== req.user.id) throw new HttpError(403, 'You can only change your own messages');
    return m;
  }

  // ---------- ratings ----------
  function ratingInput(body) {
    const stars = Number(body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new HttpError(400, 'Stars must be a whole number from 1 to 5');
    return { stars, comment: str(body.comment, 'Comment', { max: 300 }) };
  }

  app.post('/api/requests/:id/rating', auth, (req, res) => {
    const r = findRequest(req.user, req.params.id);
    if (r.status !== 'returned') throw new HttpError(409, 'You can rate once the item has been returned');
    const { stars, comment } = ratingInput(req.body);
    if (q('SELECT 1 FROM ratings WHERE request_id = ? AND rater_id = ?').get(r.id, req.user.id)) {
      throw new HttpError(409, 'You already rated this loan. Edit your rating instead.');
    }
    const ratee = r.lender_id === req.user.id ? r.borrower_id : r.lender_id;
    const id = q('INSERT INTO ratings (request_id, rater_id, ratee_id, stars, comment) VALUES (?, ?, ?, ?, ?)')
      .run(r.id, req.user.id, ratee, stars, comment).lastInsertRowid;
    res.status(201).json(q('SELECT * FROM ratings WHERE id = ?').get(id));
  });

  function ownRating(req) {
    const rt = q('SELECT * FROM ratings WHERE id = ?').get(Number(req.params.id));
    if (!rt) throw new HttpError(404, 'Rating not found');
    if (rt.rater_id !== req.user.id) {
      const ratee = q('SELECT block_id FROM users WHERE id = ?').get(rt.ratee_id);
      if (!ratee || ratee.block_id !== req.user.block_id) throw new HttpError(404, 'Rating not found');
      throw new HttpError(403, 'You can only change your own ratings');
    }
    return rt;
  }

  app.patch('/api/ratings/:id', auth, (req, res) => {
    const rt = ownRating(req);
    const { stars, comment } = ratingInput({ stars: req.body.stars ?? rt.stars, comment: req.body.comment ?? rt.comment });
    q('UPDATE ratings SET stars = ?, comment = ? WHERE id = ?').run(stars, comment, rt.id);
    res.json(q('SELECT * FROM ratings WHERE id = ?').get(rt.id));
  });

  app.delete('/api/ratings/:id', auth, (req, res) => {
    const rt = ownRating(req);
    q('DELETE FROM ratings WHERE id = ?').run(rt.id);
    res.status(204).end();
  });

  // ---------- errors ----------
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
  });

  return app;
}

