import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const CATEGORIES = [
  { id: 'tools', label: 'Tools & DIY', icon: '🛠️' },
  { id: 'kitchen', label: 'Kitchen', icon: '🍳' },
  { id: 'electronics', label: 'Electronics', icon: '🔌' },
  { id: 'kids', label: 'Kids & Baby', icon: '🧸' },
  { id: 'sports', label: 'Sports & Outdoors', icon: '⚽' },
  { id: 'party', label: 'Party & Events', icon: '🎉' },
  { id: 'books', label: 'Books & Games', icon: '📚' },
  { id: 'cleaning', label: 'Cleaning', icon: '🧹' },
  { id: 'travel', label: 'Travel', icon: '🧳' },
  { id: 'others', label: 'Others', icon: '📦' },
];
export const CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));
export const CONDITIONS = ['like new', 'good', 'fair', 'well used'];

/** Today's date in Singapore as YYYY-MM-DD (UTC would be wrong 00:00–08:00 SGT). */
export function sgToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Singapore',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function addDays(isoDate, n) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

export function isIsoDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Trimmed string field; throws 400 if required and empty, or too long. */
export function str(value, field, { required = false, max = 500 } = {}) {
  const s = value == null ? '' : String(value).trim();
  if (required && !s) throw new HttpError(400, `${field} is required`);
  if (s.length > max) throw new HttpError(400, `${field} must be at most ${max} characters`);
  return s;
}
