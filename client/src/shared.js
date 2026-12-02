// Constants and date helpers shared by the app, the seed script and the tests.

export const MAX_BLOCK_MEMBERS = 10; // keep in sync with firestore.rules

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
    timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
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

/** A real calendar date as YYYY-MM-DD. Rejects dates like 2026-02-30, which Date.parse would roll over. */
export function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}
