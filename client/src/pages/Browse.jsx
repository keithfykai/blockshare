import { useEffect, useState } from 'react';
import { useApp } from '../appContext.js';
import { Empty, ItemCard, Loader, Section } from '../ui.jsx';
import { useLoad } from '../useLoad.js';

function itemsUrl(search, category) {
  const p = new URLSearchParams();
  if (search.trim()) p.set('q', search.trim());
  if (category) p.set('category', category);
  return `/api/items?${p}`;
}

export default function Browse() {
  const { me, meta } = useApp();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  // Debounce typing; useLoad drops responses that arrive after a newer search started.
  const [url, setUrl] = useState(() => itemsUrl('', ''));
  useEffect(() => {
    const t = setTimeout(() => setUrl(itemsUrl(search, category)), search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search, category]);
  const load = useLoad(url);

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
      <Loader load={load}>
        {(items) => <Results items={items.filter((i) => i.owner_id !== me.id)} filtered={Boolean(search || category)} />}
      </Loader>
    </>
  );
}

function Results({ items, filtered }) {
  const available = items.filter((i) => i.status === 'available');
  const busy = items.filter((i) => i.status !== 'available');
  if (items.length === 0) {
    return (
      <Empty icon="🔍" title={filtered ? 'Nothing matches that yet' : 'No listings in your block yet'}>
        {filtered ? 'Try another search or category.' : <>Be the first: <a href="#/item/new">lend something</a>.</>}
      </Empty>
    );
  }
  return (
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
  );
}
