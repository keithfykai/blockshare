import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { navigate, useApp } from '../appContext.js';
import { fmtRange, fmtTime } from '../format.js';
import { sgToday } from '../shared.js';
import { Avatar, ErrorNote, ItemThumb, Loader, Section, StarPicker, StatusBadge } from '../ui.jsx';
import { useLoad } from '../useLoad.js';

const STEPS = ['pending', 'approved', 'borrowed', 'returned'];

export default function LoanDetail({ id }) {
  const load = useLoad(`/api/requests/${id}`);
  const messages = useLoad(`/api/requests/${id}/messages`); // fetched in parallel with the loan
  return <Loader load={load}>{(r) => <Loan r={r} setR={load.setData} reload={load.reload} messages={messages} />}</Loader>;
}

function Loan({ r, setR, reload, messages }) {
  const { me, notify } = useApp();
  const { reload: reloadMessages } = messages;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // light polling for new messages while the page is open
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) reloadMessages(); }, 8000);
    return () => clearInterval(t);
  }, [reloadMessages]);

  const lender = r.role === 'lender';
  const other = lender ? { id: r.borrower_id, name: r.borrower_name, unit: r.borrower_unit } : { id: r.lender_id, name: r.lender_name, unit: r.lender_unit };

  async function setStatus(status, confirmText) {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(true);
    setError('');
    try {
      setR(await api.patch(`/api/requests/${r.id}`, { status }));
      notify({ approved: 'Approved! Arrange the handover in the chat.', declined: 'Request declined', cancelled: 'Request cancelled', borrowed: 'Marked as handed over', returned: 'Marked as returned. Leave a rating!' }[status]);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  async function remove() {
    if (!confirm('Remove this request from your list?')) return;
    try {
      await api.del(`/api/requests/${r.id}`);
      notify('Request removed');
      navigate('/loans');
    } catch (err) { setError(err.message); }
  }

  const actions = [];
  if (lender && r.status === 'pending') {
    if (!r.expired) actions.push(<button key="a" className="btn btn-primary" disabled={busy} onClick={() => setStatus('approved')}>✅ Approve</button>);
    actions.push(<button key="d" className="btn btn-danger-ghost" disabled={busy} onClick={() => setStatus('declined', 'Decline this request?')}>Decline</button>);
  }
  if (lender && r.status === 'approved') {
    const early = r.start_date > sgToday(); // can't hand over before the loan starts
    actions.push(<button key="b" className="btn btn-primary" disabled={busy || early} title={early ? 'You can mark it handed over once the loan starts' : undefined} onClick={() => setStatus('borrowed')}>🤝 Mark as handed over</button>);
  }
  if (lender && r.status === 'borrowed') actions.push(<button key="r" className="btn btn-primary" disabled={busy} onClick={() => setStatus('returned', 'Confirm you have the item back?')}>📦 Mark as returned</button>);
  if ((!lender && r.status === 'pending') || r.status === 'approved') {
    actions.push(<button key="c" className="btn btn-danger-ghost" disabled={busy} onClick={() => setStatus('cancelled', 'Cancel this loan?')}>Cancel {r.status === 'pending' ? 'request' : 'loan'}</button>);
  }
  // Pending requests are cancelled rather than removed, so the other side sees what happened.
  if (['declined', 'cancelled'].includes(r.status)) {
    actions.push(<button key="x" className="btn btn-ghost" onClick={remove}>🗑 Remove from list</button>);
  }

  return (
    <>
      <a href={`#/loans?tab=${lender ? 'lending' : 'borrowing'}`} className="back">← All loans</a>
      <div className="card loan-head">
        {r.item_deleted ? <ItemThumb item={r} className="thumb-md" /> : <a href={`#/item/${r.item_id}`}><ItemThumb item={r} className="thumb-md" /></a>}
        <div className="grow">
          <div className="loan-top"><h1>{r.item_title}</h1> <StatusBadge status={r.status} overdue={r.overdue} expired={r.expired} />
            {r.item_deleted && <span className="badge badge-gray" title="The owner has removed this listing. The loan history and ratings are kept.">Listing removed</span>}</div>
          <p className="muted">
            {lender ? 'Lending to' : 'Borrowing from'} <a href={`#/user/${other.id}`}>{other.name}</a> {other.unit}
          </p>
          <p><strong>{fmtRange(r.start_date, r.end_date)}</strong>
            {r.overdue && <span className="text-red"> · {-r.days_left} day(s) overdue</span>}
            {r.expired && <span className="muted"> · {lender ? 'These dates have passed. Ask the borrower to pick new dates.' : 'These dates have passed. Pick new dates below.'}</span>}
            {r.status === 'borrowed' && !r.overdue && <span className="muted"> · due in {r.days_left} day(s)</span>}
          </p>
        </div>
      </div>

      {!['declined', 'cancelled'].includes(r.status) && (
        <ol className="stepper">
          {STEPS.map((s, i) => (
            <li key={s} className={STEPS.indexOf(r.status) >= i ? 'done' : ''}>
              <span>{i + 1}</span>{{ pending: 'Requested', approved: 'Approved', borrowed: 'Handed over', returned: 'Returned' }[s]}
            </li>
          ))}
        </ol>
      )}

      {actions.length > 0 && <div className="actions">{actions}</div>}
      <ErrorNote error={error} />

      {!lender && r.status === 'pending' && <EditDates r={r} today={sgToday()} onSaved={(nr) => { setR(nr); notify('Dates updated'); }} />}

      {r.status === 'returned' && <RatingBox r={r} otherName={other.name} onChange={reload} />}

      <Section title="Messages" count={messages.data?.length}>
        <Loader load={messages}>
          {(msgs) => <Chat r={r} me={me} msgs={msgs} setMsgs={messages.setData} refresh={reloadMessages} />}
        </Loader>
      </Section>
    </>
  );
}

function EditDates({ r, today, onSaved }) {
  const [f, setF] = useState({ start_date: r.start_date, end_date: r.end_date });
  const [error, setError] = useState('');
  async function save(e) {
    e.preventDefault();
    setError('');
    try { onSaved(await api.patch(`/api/requests/${r.id}`, f)); } catch (err) { setError(err.message); }
  }
  return (
    <Section title="Change dates" defaultOpen={!!r.expired}>
      <form onSubmit={save}>
        <div className="row-2">
          <label className="field"><span>From</span><input type="date" min={today} value={f.start_date} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></label>
          <label className="field"><span>Return by</span><input type="date" min={f.start_date} value={f.end_date} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></label>
        </div>
        <ErrorNote error={error} />
        <button className="btn">Save dates</button>
      </form>
    </Section>
  );
}

function RatingBox({ r, otherName, onChange }) {
  const { notify } = useApp();
  const [editing, setEditing] = useState(!r.my_rating);
  const [stars, setStars] = useState(r.my_rating?.stars ?? 0);
  const [comment, setComment] = useState(r.my_rating?.comment ?? '');
  // Local copy of my saved rating, so the view updates without waiting for the reload.
  const [saved, setSaved] = useState(r.my_rating);
  const [error, setError] = useState('');

  async function save(e) {
    e.preventDefault();
    if (!stars) { setError('Pick 1 to 5 stars'); return; }
    try {
      const res = saved
        ? await api.patch(`/api/ratings/${saved.id}`, { stars, comment })
        : await api.post(`/api/requests/${r.id}/rating`, { stars, comment });
      setSaved(res);
      setError('');
      notify('Thanks for rating!');
      setEditing(false);
      onChange();
    } catch (err) { setError(err.message); }
  }
  async function remove() {
    if (!confirm('Delete your rating?')) return;
    try {
      await api.del(`/api/ratings/${saved.id}`);
      setSaved(null); setStars(0); setComment(''); setEditing(true);
      onChange();
    } catch (err) { setError(err.message); }
  }

  return (
    <Section title="Ratings">
      <div className="rating-grid">
        <div>
          <h4>Your rating of {otherName.split(' ')[0]}</h4>
          {editing ? (
            <form onSubmit={save}>
              <StarPicker value={stars} onChange={setStars} />
              <label className="field"><span className="sr-only">Comment</span>
                <textarea rows={2} maxLength={300} placeholder="How did it go? (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
              </label>
              <ErrorNote error={error} />
              <div className="actions">
                <button className="btn btn-primary btn-sm">{saved ? 'Update rating' : 'Submit rating'}</button>
                {saved && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>Cancel</button>}
              </div>
            </form>
          ) : (
            <div>
              <div className="stars-big">{'★'.repeat(saved.stars)}<span className="muted">{'★'.repeat(5 - saved.stars)}</span></div>
              {saved.comment && <p>"{saved.comment}"</p>}
              <div className="actions">
                <button className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>✏️ Edit</button>
                <button className="btn btn-danger-ghost btn-sm" onClick={remove}>Delete</button>
              </div>
            </div>
          )}
        </div>
        <div>
          <h4>{otherName.split(' ')[0]}'s rating of you</h4>
          {r.their_rating ? (
            <>
              <div className="stars-big">{'★'.repeat(r.their_rating.stars)}<span className="muted">{'★'.repeat(5 - r.their_rating.stars)}</span></div>
              {r.their_rating.comment && <p>"{r.their_rating.comment}"</p>}
            </>
          ) : <p className="muted">Not rated yet.</p>}
        </div>
      </div>
    </Section>
  );
}

function Chat({ r, me, msgs, setMsgs, refresh }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [msgs.length]);

  async function send(e) {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      const m = await api.post(`/api/requests/${r.id}/messages`, { body: text });
      // Functional updates so a poll that landed meanwhile isn't overwritten; the refresh
      // then supersedes any poll still in flight that started before this change.
      setMsgs((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]));
      setText('');
      setError('');
      refresh();
    } catch (err) { setError(err.message); }
  }
  async function remove(m) {
    if (!confirm('Delete this message?')) return;
    setError('');
    try {
      await api.del(`/api/messages/${m.id}`);
      setMsgs((cur) => cur.filter((x) => x.id !== m.id));
      refresh();
    } catch (err) { setError(err.message); }
  }

  let lastDay = '';
  return (
    <div className="chat">
      <div className="chat-log">
        {msgs.length === 0 && <p className="muted center">No messages yet. Say hi 👋</p>}
        {msgs.map((m) => {
          // created_at is a UTC timestamp; format it in the viewer's local time (SGT), not by its UTC date part
          const day = new Date(`${m.created_at.replace(' ', 'T')}Z`).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' });
          const sep = day !== lastDay;
          lastDay = day;
          const mine = m.sender_id === me.id;
          return (
            <div key={m.id}>
              {sep && <div className="chat-day">{day}</div>}
              <div className={`bubble-row ${mine ? 'mine' : ''}`}>
                {!mine && <Avatar name={m.sender_name} size={28} />}
                <div className="bubble">
                  <p>{m.body}</p>
                  <span className="bubble-meta">{fmtTime(m.created_at).split(', ').pop()}
                    {mine && <button className="link-btn" onClick={() => remove(m)} aria-label="Delete message">✕</button>}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <form className="chat-input" onSubmit={send}>
        <input placeholder={`Message ${(r.role === 'lender' ? r.borrower_name : r.lender_name).split(' ')[0]}…`} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message" />
        <button className="btn btn-primary" disabled={!text.trim()}>Send</button>
      </form>
      <ErrorNote error={error} />
    </div>
  );
}
