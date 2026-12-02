import { useState } from 'react';
import { useApp } from './appContext.js';

export function Section({ title, count, defaultOpen = true, children, actions }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`section ${open ? 'open' : ''}`}>
      <button type="button" className="section-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="chev" aria-hidden>▸</span>
        <h2>{title}</h2>
        {count !== undefined && <span className="count">{count}</span>}
        {actions && <span className="section-actions" onClick={(e) => e.stopPropagation()}>{actions}</span>}
      </button>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

export function Stars({ value, count, size = 'sm' }) {
  if (!count) return <span className={`stars stars-${size} muted`}>No ratings yet</span>;
  return (
    <span className={`stars stars-${size}`} title={`${value} out of 5`}>
      <span className="star-fill">★</span> {Number(value).toFixed(1)} <span className="muted">({count})</span>
    </span>
  );
}

export function StarPicker({ value, onChange }) {
  return (
    <div className="star-picker" role="radiogroup" aria-label="Rating">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? 's' : ''}`}
          className={n <= value ? 'on' : ''} onClick={() => onChange(n)}>★</button>
      ))}
    </div>
  );
}

export function Avatar({ name, size = 40 }) {
  const initials = (name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  let h = 0;
  for (const ch of name || '') h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, background: `hsl(${h} 55% 88%)`, color: `hsl(${h} 45% 30%)` }}>
      {initials}
    </span>
  );
}

const STATUS = {
  pending: ['Pending', 'amber'],
  approved: ['Approved', 'blue'],
  borrowed: ['On loan', 'teal'],
  returned: ['Returned', 'gray'],
  declined: ['Declined', 'red'],
  cancelled: ['Cancelled', 'gray'],
  available: ['Available', 'green'],
  on_loan: ['On loan', 'teal'],
  paused: ['Paused', 'gray'],
};
export function StatusBadge({ status, overdue, expired }) {
  if (overdue) return <span className="badge badge-red">Overdue</span>;
  if (expired) return <span className="badge badge-gray">Expired</span>;
  const [label, color] = STATUS[status] ?? [status, 'gray'];
  return <span className={`badge badge-${color}`}>{label}</span>;
}

export function ItemThumb({ item, className = '' }) {
  const { catOf } = useApp();
  const url = item.photo_url ?? item.item_photo_url;
  const cat = catOf(item.category ?? item.item_category);
  return url ? (
    <img className={`thumb ${className}`} src={url} alt="" loading="lazy" />
  ) : (
    <span className={`thumb thumb-icon ${className}`} aria-hidden>{cat.icon}</span>
  );
}

export function ItemCard({ item, showOwner = true }) {
  const { catOf } = useApp();
  return (
    <a href={`#/item/${item.id}`} className="card item-card">
      <div className="item-card-media">
        <ItemThumb item={item} />
        {item.status !== 'available' && <span className="media-badge"><StatusBadge status={item.status} /></span>}
      </div>
      <div className="item-card-body">
        <h3>{item.title}</h3>
        <p className="muted small">{catOf(item.category).icon} {catOf(item.category).label} · up to {item.max_days}d</p>
        {showOwner && <p className="small owner-line"><Avatar name={item.owner_name} size={20} /> {item.owner_name} <span className="muted">{item.owner_unit}</span></p>}
      </div>
    </a>
  );
}

export function Empty({ icon = '🫙', title, children }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function Loading() {
  return <div className="loading"><span className="spinner" /> Loading…</div>;
}

export function ErrorNote({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="alert alert-error">
      {error}
      {onRetry && <> <button type="button" className="btn btn-sm btn-ghost" onClick={onRetry}>Retry</button></>}
    </div>
  );
}

// Renders the state of a useLoad() result: a spinner until the first data arrives,
// the error with a Retry button if loading failed, otherwise the children. `children`
// may be a function of the data. If a reload fails after data was shown, the error
// is shown above the (previous) data.
export function Loader({ load, children }) {
  const { data, error, reload } = load;
  if (data == null) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  return (
    <>
      <ErrorNote error={error} onRetry={reload} />
      {typeof children === 'function' ? children(data) : children}
    </>
  );
}
