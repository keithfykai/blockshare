import { useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../appContext.js';
import { MAX_BLOCK_MEMBERS } from '../shared.js';
import { Avatar, ErrorNote, Loader, Section, Stars } from '../ui.jsx';
import { useLoad } from '../useLoad.js';

export default function Neighbours() {
  const load = useLoad('/api/users');
  return <Loader load={load}>{(users) => <NeighbourList users={users} />}</Loader>;
}

function NeighbourList({ users }) {
  const { me, meta } = useApp();
  const max = meta.max_block_members ?? MAX_BLOCK_MEMBERS;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Neighbours</h1>
          <p className="muted">{me.block.name} · {users.length}/{max} residents</p>
        </div>
      </div>
      <div className="capacity" aria-label={`${users.length} of ${max} spots taken`}>
        <div className="capacity-bar" style={{ width: `${Math.min(100, (users.length / max) * 100)}%` }} />
      </div>
      <p className="muted small">
        {users.length >= max ? 'Your block is full.' : `${max - users.length} spot${max - users.length === 1 ? '' : 's'} left. New neighbours need an invite from someone already here.`}
      </p>
      {users.length < max && <Invites />}
      <div className="grid grid-people">
        {users.map((u) => (
          <a key={u.id} href={`#/user/${u.id}`} className="card person">
            <Avatar name={u.name} size={52} />
            <div>
              <strong>{u.name}{u.id === me.id && <span className="muted"> (you)</span>}</strong>
              <div className="muted small">{u.unit || 'Unit not shared'}</div>
              <Stars value={u.rating_avg} count={u.rating_count} />
              <div className="small muted">{u.item_count} item{u.item_count === 1 ? '' : 's'} listed</div>
            </div>
          </a>
        ))}
      </div>
    </>
  );
}

/** One-time invite codes: the only way into a block that already has residents. */
function Invites() {
  const { me, notify } = useApp();
  const load = useLoad('/api/invites');
  const [error, setError] = useState('');
  const link = (code) => `${window.location.origin}${window.location.pathname}#/join?postal=${me.block.postal_code}&code=${code}`;

  async function create() {
    setError('');
    try {
      const inv = await api.post('/api/invites');
      load.setData((cur) => [inv, ...(cur ?? [])]);
    } catch (err) { setError(err.message); }
  }
  async function revoke(code) {
    setError('');
    try {
      await api.del(`/api/invites/${code}`);
      load.setData((cur) => (cur ?? []).filter((i) => i.code !== code));
    } catch (err) { setError(err.message); }
  }
  async function copy(code) {
    try { await navigator.clipboard.writeText(link(code)); notify('Invite link copied'); } catch { setError(`Copy this link: ${link(code)}`); }
  }

  return (
    <Section title="Invite a neighbour" count={load.data?.length} defaultOpen={false}>
      <p className="muted small">
        Give each neighbour their own code, in person or by message. A code works once and expires after 7 days.
        Only invite people you know live in {me.block.name}.
      </p>
      <button type="button" className="btn btn-primary btn-sm" onClick={create}>+ New invite code</button>
      <ErrorNote error={error} />
      <Loader load={load}>
        {(invites) => invites.length > 0 && (
          <ul className="bookings">
            {invites.map((i) => (
              <li key={i.code}>
                <code>{i.code}</code>{' '}
                <span className="muted small">expires {new Date(i.expires_at).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' })}</span>{' '}
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(i.code)}>Copy link</button>
                <button type="button" className="btn btn-danger-ghost btn-sm" onClick={() => revoke(i.code)}>Revoke</button>
              </li>
            ))}
          </ul>
        )}
      </Loader>
    </Section>
  );
}
