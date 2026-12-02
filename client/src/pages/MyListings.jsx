import { useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../appContext.js';
import { fmtDate } from '../format.js';
import { Empty, ErrorNote, ItemThumb, Loader, Section, StatusBadge } from '../ui.jsx';
import { useLoad } from '../useLoad.js';

export default function MyListings() {
  const { notify } = useApp();
  const load = useLoad('/api/items?owner=me');
  const [error, setError] = useState('');

  async function toggle(item) {
    setError('');
    try {
      const fd = new FormData();
      fd.append('available', String(!item.available));
      await api.patch(`/api/items/${item.id}`, fd);
      notify(item.available ? 'Listing paused' : 'Listing is live again');
      load.reload();
    } catch (err) { setError(err.message); }
  }

  async function remove(item) {
    if (!confirm(`Delete "${item.title}"? This can't be undone.`)) return;
    setError('');
    try {
      await api.del(`/api/items/${item.id}`);
      notify('Listing deleted');
      load.reload();
    } catch (err) { setError(err.message); }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>My items</h1>
          <p className="muted">Things you're lending to the block.</p>
        </div>
        <a className="btn btn-primary" href="#/item/new">+ New listing</a>
      </div>
      <ErrorNote error={error} />
      <Loader load={load}>{(items) => <Listings items={items} onToggle={toggle} onRemove={remove} />}</Loader>
    </>
  );
}

function Listings({ items, onToggle: toggle, onRemove: remove }) {
  const live = items.filter((i) => i.status !== 'paused');
  const paused = items.filter((i) => i.status === 'paused');
  return (
    <>
      {items.length === 0 ? (
        <Empty icon="📦" title="You haven't listed anything yet">
          Got a ladder, a projector, or a stack of board games? <a href="#/item/new">List it</a> so neighbours can borrow it.
        </Empty>
      ) : (
        <>
          <Section title="Listed" count={live.length}>
            {live.length ? live.map((i) => <Row key={i.id} item={i} onToggle={toggle} onRemove={remove} />) : <p className="muted">All your listings are paused.</p>}
          </Section>
          {paused.length > 0 && (
            <Section title="Paused" count={paused.length}>
              {paused.map((i) => <Row key={i.id} item={i} onToggle={toggle} onRemove={remove} />)}
            </Section>
          )}
        </>
      )}
    </>
  );
}

function Row({ item, onToggle, onRemove }) {
  const { catOf } = useApp();
  return (
    <div className="list-row">
      <a href={`#/item/${item.id}`} className="list-row-main">
        <ItemThumb item={item} className="thumb-sm" />
        <div>
          <strong>{item.title}</strong>
          <div className="muted small">{catOf(item.category).icon} {catOf(item.category).label} · up to {item.max_days}d</div>
          <div className="small"><StatusBadge status={item.status} /> {item.on_loan_until && <span className="muted">until {fmtDate(item.on_loan_until)}</span>}</div>
        </div>
      </a>
      <div className="list-row-actions">
        <button className="btn btn-sm btn-ghost" onClick={() => onToggle(item)}>{item.available ? '⏸ Pause' : '▶️ Resume'}</button>
        <a className="btn btn-sm btn-ghost" href={`#/item/${item.id}/edit`}>✏️ Edit</a>
        <button className="btn btn-sm btn-danger-ghost" onClick={() => onRemove(item)} aria-label={`Delete ${item.title}`}>🗑</button>
      </div>
    </div>
  );
}
