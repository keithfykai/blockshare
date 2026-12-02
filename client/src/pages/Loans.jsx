import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Avatar, Empty, ErrorNote, fmtRange, ItemThumb, Loading, Section, StatusBadge } from '../ui.jsx';

function tabFromHash() {
  return window.location.hash.includes('tab=borrowing') ? 'borrowing' : 'lending';
}

export default function Loans() {
  const [all, setAll] = useState(null);
  const [tab, setTab] = useState(tabFromHash);
  const [error, setError] = useState('');

  useEffect(() => { api.get('/api/requests').then(setAll).catch((e) => setError(e.message)); }, []);
  if (!all) return error ? <ErrorNote error={error} /> : <Loading />;

  const lending = all.filter((r) => r.role === 'lender');
  const borrowing = all.filter((r) => r.role === 'borrower');
  const list = tab === 'lending' ? lending : borrowing;
  const attention = (r) => r.overdue || (tab === 'lending' && r.status === 'pending') || (tab === 'borrowing' && r.status === 'returned' && !r.my_rating) || (tab === 'lending' && r.status === 'returned' && !r.my_rating);
  const needs = list.filter(attention);
  const active = list.filter((r) => !attention(r) && ['pending', 'approved', 'borrowed'].includes(r.status));
  const history = list.filter((r) => !attention(r) && !['pending', 'approved', 'borrowed'].includes(r.status));
  const pendingIn = lending.filter((r) => r.status === 'pending' || r.overdue).length;

  const switchTab = (t) => { setTab(t); window.history.replaceState(null, '', `#/loans?tab=${t}`); };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Loans</h1>
          <p className="muted">Requests, handovers and returns.</p>
        </div>
      </div>
      <div className="segmented wide" role="tablist">
        <button role="tab" aria-selected={tab === 'lending'} className={tab === 'lending' ? 'on' : ''} onClick={() => switchTab('lending')}>
          Lending out ({lending.length}) {pendingIn > 0 && <span className="dot">{pendingIn}</span>}
        </button>
        <button role="tab" aria-selected={tab === 'borrowing'} className={tab === 'borrowing' ? 'on' : ''} onClick={() => switchTab('borrowing')}>
          Borrowing ({borrowing.length})
        </button>
      </div>
      {list.length === 0 ? (
        <Empty icon={tab === 'lending' ? '🤲' : '🛍️'} title={tab === 'lending' ? 'No requests for your items yet' : "You haven't borrowed anything yet"}>
          {tab === 'lending' ? <a href="#/item/new">List an item</a> : <a href="#/">Browse what neighbours have</a>}
        </Empty>
      ) : (
        <>
          {needs.length > 0 && (
            <Section title="Needs your attention" count={needs.length}>
              {needs.map((r) => <LoanRow key={r.id} r={r} />)}
            </Section>
          )}
          <Section title="In progress" count={active.length}>
            {active.length ? active.map((r) => <LoanRow key={r.id} r={r} />) : <p className="muted">Nothing in progress.</p>}
          </Section>
          <Section title="History" count={history.length} defaultOpen={false}>
            {history.length ? history.map((r) => <LoanRow key={r.id} r={r} />) : <p className="muted">No past loans yet.</p>}
          </Section>
        </>
      )}
    </>
  );
}

function hint(r) {
  if (r.overdue) return r.role === 'lender' ? `${-r.days_left} day(s) overdue. Send a nudge?` : `${-r.days_left} day(s) overdue. Please return it!`;
  if (r.expired) return r.role === 'lender' ? 'Dates have passed. Ask the borrower to pick new dates' : 'Dates have passed. Pick new dates';
  if (r.status === 'pending') return r.role === 'lender' ? 'Waiting for you to approve or decline' : 'Waiting for the owner to respond';
  if (r.status === 'approved') return r.days_left !== null ? 'Approved. Arrange the handover' : '';
  if (r.status === 'borrowed') return `Due back in ${r.days_left} day(s)`;
  if (r.status === 'returned' && !r.my_rating) return 'Returned. Leave a rating ⭐';
  return '';
}

function LoanRow({ r }) {
  const other = r.role === 'lender' ? { name: r.borrower_name, unit: r.borrower_unit } : { name: r.lender_name, unit: r.lender_unit };
  return (
    <a href={`#/loans/${r.id}`} className={`list-row loan-row ${r.overdue ? 'is-overdue' : ''}`}>
      <div className="list-row-main">
        <ItemThumb item={r} className="thumb-sm" />
        <div className="grow">
          <div className="loan-top"><strong>{r.item_title}</strong> <StatusBadge status={r.status} overdue={r.overdue} expired={r.expired} />{r.item_deleted && <span className="small muted">listing removed</span>}</div>
          <div className="small muted">
            <Avatar name={other.name} size={18} /> {r.role === 'lender' ? 'to' : 'from'} {other.name} {other.unit} · {fmtRange(r.start_date, r.end_date)}
          </div>
          {hint(r) && <div className="small hint">{hint(r)}</div>}
        </div>
        <span className="msg-count" title="Messages">💬 {r.message_count}</span>
      </div>
    </a>
  );
}
