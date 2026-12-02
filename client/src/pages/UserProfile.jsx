import { useApp } from '../appContext.js';
import { fmtTime } from '../format.js';
import { Avatar, Empty, ItemCard, Loader, Section, Stars } from '../ui.jsx';
import { useLoad } from '../useLoad.js';

export default function UserProfile({ id }) {
  const { me } = useApp();
  const load = useLoad(`/api/users/${id}`);
  return (
    <>
      <a href="#/neighbours" className="back">← Neighbours</a>
      <Loader load={load}>
        {(u) => (
          <>
            <ProfileHeader u={u} you={u.id === me.id} />
            <Section title="Listings" count={u.items.length}>
              {u.items.length ? <div className="grid">{u.items.map((i) => <ItemCard key={i.id} item={i} showOwner={false} />)}</div>
                : <Empty icon="📦" title="Nothing listed yet" />}
            </Section>
            <Ratings ratings={u.ratings} />
          </>
        )}
      </Loader>
    </>
  );
}

export function ProfileHeader({ u, you, children }) {
  return (
    <div className="card profile-head">
      <Avatar name={u.name} size={72} />
      <div className="grow">
        <h1>{u.name}{you && <span className="muted"> (you)</span>}</h1>
        <p className="muted">{u.unit || 'Unit not shared'} · joined {fmtTime(u.created_at).split(',')[0]}</p>
        <Stars value={u.rating_avg} count={u.rating_count} size="md" />
        {u.bio && <p className="bio">{u.bio}</p>}
      </div>
      {children}
    </div>
  );
}

export function Ratings({ ratings, defaultOpen = true }) {
  return (
    <Section title="Ratings from neighbours" count={ratings.length} defaultOpen={defaultOpen}>
      {ratings.length === 0 ? <p className="muted">No ratings yet.</p> : (
        <ul className="reviews">
          {ratings.map((r) => (
            <li key={r.id}>
              <Avatar name={r.rater_name} size={32} />
              <div>
                <div><strong>{r.rater_name}</strong> <span className="star-fill">{'★'.repeat(r.stars)}</span><span className="muted">{'★'.repeat(5 - r.stars)}</span></div>
                <div className="small muted">As {r.ratee_role} · {r.item_title}</div>
                {r.comment && <p>{r.comment}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
