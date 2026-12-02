import { useApp } from '../appContext.js';
import { MAX_BLOCK_MEMBERS } from '../shared.js';
import { Avatar, Loader, Stars } from '../ui.jsx';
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
        {users.length >= max ? 'Your block is full.' : `${max - users.length} spot${max - users.length === 1 ? '' : 's'} left. Share postal code ${me.block.postal_code} with neighbours so they can join.`}
      </p>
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
