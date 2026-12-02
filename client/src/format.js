// Date and time formatting for display.

export function fmtDate(iso) {
  if (!iso) return '';
  return new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' });
}

export function fmtRange(a, b) {
  return a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`;
}

export function fmtTime(sqlTs) {
  const d = new Date(`${sqlTs.replace(' ', 'T')}Z`);
  return d.toLocaleString('en-SG', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
