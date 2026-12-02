import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../appContext.js';
import { Empty, ErrorNote, ItemCard, Loading, Section } from '../ui.jsx';

export default function Browse() {
  const { me, meta } = useApp();
  const [items, setItems] = useState(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new URLSearchParams();
    if (search.trim()) p.set('q', search.trim());
    if (category) p.set('category', category);
    const t = setTimeout(() => {
      api.get(`/api/items?${p}`).then(setItems).catch((e) => setError(e.message));
    }, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search, category]);

  const others = (items ?? []).filter((i) => i.owner_id !== me.id);
  const available = others.filter((i) => i.status === 'available');
  const busy = others.filter((i) => i.status !== 'available');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>What do your neighbours have?</h1>
          <p className="muted">{me.block.name} · postal code {me.block.postal_code}</p>
        </div>
      </div>
      <div className="filters">
        <div className="search">
          <span aria-hidden>🔎</span>
          <input type="search" placeholder="Search drills, tents, air fryers…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search items" />
        </div>
        <div className="chips" role="group" aria-label="Category">
          <button type="button" className={`chip ${!category ? 'on' : ''}`} onClick={() => setCategory('')}>All</button>
          {meta.categories.map((c) => (
            <button type="button" key={c.id} className={`chip ${category === c.id ? 'on' : ''}`} onClick={() => setCategory(category === c.id ? '' : c.id)}>
              {c.icon} {c.label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote error={error} />
      {!items ? <Loading /> : others.length === 0 ? (
        <Empty icon="🔍" title={search || category ? 'Nothing matches that yet' : 'No listings in your block yet'}>
          {search || category ? 'Try another search or category.' : <>Be the first: <a href="#/item/new">lend something</a>.</>}
        </Empty>
      ) : (
        <>
          <Section title="Available to borrow" count={available.length}>
            {available.length ? <div className="grid">{available.map((i) => <ItemCard key={i.id} item={i} />)}</div>
              : <p className="muted">Everything is out on loan right now.</p>}
          </Section>
          {busy.length > 0 && (
            <Section title="On loan or paused" count={busy.length} defaultOpen={false}>
              <div className="grid">{busy.map((i) => <ItemCard key={i.id} item={i} />)}</div>
            </Section>
          )}
        </>
      )}
    </>
  );
}
