import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate, useApp } from '../appContext.js';
import { addDays, sgToday } from '../shared.js';
import { fmtRange } from '../format.js';
import { Avatar, ErrorNote, ItemThumb, Loading, Section, Stars, StatusBadge } from '../ui.jsx';

export default function ItemDetail({ id }) {
  const { me, meta, catOf, notify } = useApp();
  const [item, setItem] = useState(null);
  const [error, setError] = useState('');
  const today = meta.today || sgToday();
  const [form, setForm] = useState({ start_date: today, end_date: addDays(today, 1), note: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get(`/api/items/${id}`).then(setItem).catch((e) => setError(e.message));
  }, [id]);

  if (error && !item) return <ErrorNote error={error} />;
  if (!item) return <Loading />;
  const mine = item.owner_id === me.id;
  const cat = catOf(item.category);
  const lastEnd = addDays(form.start_date, item.max_days - 1);

  async function requestIt(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.post('/api/requests', { item_id: item.id, ...form });
      notify('Request sent! Chat with your neighbour to arrange handover.');
      navigate(`/loans/${r.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm(`Delete "${item.title}"? This can't be undone.`)) return;
    try {
      await api.del(`/api/items/${item.id}`);
      notify('Listing deleted');
      navigate('/mine');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <>
      <a href="#/" className="back">← Back to browse</a>
      <div className="detail">
        <div className="detail-media">
          <ItemThumb item={item} className="thumb-lg" />
        </div>
        <div className="detail-main">
          <div className="detail-title">
            <h1>{item.title}</h1>
            <StatusBadge status={item.status} />
          </div>
          <p className="muted">{cat.icon} {cat.label} · Condition: {item.condition} · Lend up to {item.max_days} day{item.max_days > 1 ? 's' : ''}</p>
          {item.description && <p className="desc">{item.description}</p>}

          <a href={`#/user/${item.owner_id}`} className="card owner-card">
            <Avatar name={item.owner.name} size={44} />
            <div>
              <strong>{mine ? 'You' : item.owner.name}</strong> <span className="muted">{item.owner.unit}</span>
              <div><Stars value={item.owner.rating_avg} count={item.owner.rating_count} /></div>
            </div>
            <span className="muted">›</span>
          </a>

          {mine ? (
            <div className="actions">
              <a className="btn" href={`#/item/${item.id}/edit`}>✏️ Edit listing</a>
              <button className="btn btn-danger-ghost" onClick={remove}>🗑 Delete</button>
            </div>
          ) : item.my_request ? (
            <div className="alert alert-info">
              You already have a {item.my_request.status === 'borrowed' ? 'loan' : `${item.my_request.status} request`} for this.{' '}
              <a href={`#/loans/${item.my_request.id}`}>View it →</a>
            </div>
          ) : item.status === 'paused' ? (
            <div className="alert alert-info">The owner has paused this listing for now.</div>
          ) : (
            <form className="card request-card" onSubmit={requestIt}>
              <h3>Request to borrow</h3>
              <div className="row-2">
                <label className="field">
                  <span>From</span>
                  <input type="date" required min={today} value={form.start_date}
                    onChange={(e) => {
                      const s = e.target.value;
                      const end = form.end_date < s ? s : form.end_date > addDays(s, item.max_days - 1) ? addDays(s, item.max_days - 1) : form.end_date;
                      setForm({ ...form, start_date: s, end_date: end });
                    }} />
                </label>
                <label className="field">
                  <span>Return by</span>
                  <input type="date" required min={form.start_date} max={lastEnd} value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value })} />
                </label>
              </div>
              <label className="field">
                <span>Message to {item.owner.name.split(' ')[0]} <em className="muted">(optional)</em></span>
                <textarea rows={2} maxLength={500} placeholder="What's it for? When can you pick up?" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
              </label>
              <ErrorNote error={error} />
              <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
            </form>
          )}
          {mine && <ErrorNote error={error} />}

          <Section title="Booked dates" count={item.bookings.length} defaultOpen={item.bookings.length > 0}>
            {item.bookings.length ? (
              <ul className="bookings">
                {item.bookings.map((b, i) => <li key={i}><StatusBadge status={b.status} /> {fmtRange(b.start_date, b.end_date)}</li>)}
              </ul>
            ) : <p className="muted">No upcoming bookings. Any dates are free.</p>}
          </Section>
        </div>
      </div>
    </>
  );
}
