import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { AppContext } from './appContext.js';
import { ErrorNote } from './ui.jsx';
import Auth from './pages/Auth.jsx';
import Onboarding from './pages/Onboarding.jsx';
import Browse from './pages/Browse.jsx';
import ItemDetail from './pages/ItemDetail.jsx';
import ItemForm from './pages/ItemForm.jsx';
import MyListings from './pages/MyListings.jsx';
import Loans from './pages/Loans.jsx';
import LoanDetail from './pages/LoanDetail.jsx';
import Neighbours from './pages/Neighbours.jsx';
import UserProfile from './pages/UserProfile.jsx';
import Profile from './pages/Profile.jsx';

const currentRoute = () => window.location.hash.replace(/^#/, '') || '/';

function useHashRoute() {
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    const on = () => {
      setRoute(currentRoute());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

function match(route) {
  const parts = route.split('?')[0].split('/').filter(Boolean);
  const [a, b, c] = parts;
  if (!a) return [Browse, {}];
  if (a === 'item' && b === 'new') return [ItemForm, {}];
  if (a === 'item' && b && c === 'edit') return [ItemForm, { id: b }];
  if (a === 'item' && b) return [ItemDetail, { id: b }];
  if (a === 'mine') return [MyListings, {}];
  if (a === 'loans' && b) return [LoanDetail, { id: b }];
  if (a === 'loans') return [Loans, {}];
  if (a === 'neighbours') return [Neighbours, {}];
  if (a === 'user' && b) return [UserProfile, { id: b }];
  if (a === 'me') return [Profile, {}];
  return [Browse, {}];
}

const NAV = [
  { to: '/', label: 'Browse', icon: '🔎', match: (r) => r === '/' || r.startsWith('/item/') && !r.endsWith('/edit') },
  { to: '/mine', label: 'My items', icon: '📦', match: (r) => r.startsWith('/mine') || r.endsWith('/edit') || r === '/item/new' },
  { to: '/loans', label: 'Loans', icon: '🔁', match: (r) => r.startsWith('/loans') },
  { to: '/neighbours', label: 'Neighbours', icon: '👋', match: (r) => r.startsWith('/neighbours') || r.startsWith('/user/') },
  { to: '/me', label: 'Me', icon: '🙂', match: (r) => r === '/me' },
];

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = loading, null = logged out
  const [meta, setMeta] = useState({ categories: [], conditions: [] });
  const [toast, setToast] = useState(null);
  const [badge, setBadge] = useState(0);
  const [slow, setSlow] = useState(false);
  const route = useHashRoute();

  const notify = useCallback((msg, kind = 'ok') => {
    setToast({ msg, kind, id: Date.now() });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const [bootError, setBootError] = useState('');
  const loadMe = useCallback(() => {
    setBootError('');
    const t = setTimeout(() => setSlow(true), 3000); // slow or offline connection
    api.get('/api/me').then(setMe)
      // only "not signed in" means logged out; anything else (offline, server error) can be retried
      .catch((e) => (e.status === 401 ? setMe(null) : setBootError(e.message)))
      .finally(() => clearTimeout(t));
  }, []);
  useEffect(() => {
    loadMe();
    api.get('/api/meta').then(setMeta).catch(() => {});
  }, [loadMe]);

  // Count of loans needing my attention (incoming pending + overdue), refreshed on navigation.
  useEffect(() => {
    if (!me?.block) return;
    api.get('/api/requests').then((rs) =>
      setBadge(rs.filter((r) => (r.role === 'lender' && r.status === 'pending' && !r.expired) || r.overdue).length),
    ).catch(() => {});
  }, [me, route]);

  if (me === undefined) {
    return (
      <div className="boot">
        <div className="center">
          <span className="spinner" /> Loading BlockShare…
          {slow && !bootError && <p className="muted small">Still connecting… check your internet connection.</p>}
          {bootError && <ErrorNote error={bootError} onRetry={loadMe} />}
        </div>
      </div>
    );
  }
  const ctx = { me, setMe, meta, notify, catOf: (id) => meta.categories.find((c) => c.id === id) ?? { label: id, icon: '📦' } };

  if (!me) {
    return (
      <AppContext.Provider value={ctx}>
        <Auth />
        <Toast toast={toast} />
      </AppContext.Provider>
    );
  }

  if (!me.block) { // signed in, but email not verified or no block joined yet
    return (
      <AppContext.Provider value={ctx}>
        <Onboarding />
        <Toast toast={toast} />
      </AppContext.Provider>
    );
  }

  const [Page, params] = match(route);
  return (
    <AppContext.Provider value={ctx}>
      <header className="topbar">
        <div className="topbar-inner">
          <a href="#/" className="brand">
            <span className="brand-mark">🏢</span>
            <span>
              <strong>BlockShare</strong>
              <small>{me.block.name}</small>
            </span>
          </a>
          <nav className="topnav">
            {NAV.map((n) => (
              <a key={n.to} href={`#${n.to}`} className={n.match(route) ? 'active' : ''}>
                {n.label}
                {n.to === '/loans' && badge > 0 && <span className="dot">{badge}</span>}
              </a>
            ))}
          </nav>
          <a href="#/item/new" className="btn btn-primary btn-sm hide-mobile">+ Lend an item</a>
        </div>
      </header>
      <main className="container" key={route}>
        <Page {...params} />
      </main>
      <a href="#/item/new" className="fab show-mobile" aria-label="Lend an item">+</a>
      <nav className="tabbar">
        {NAV.map((n) => (
          <a key={n.to} href={`#${n.to}`} className={n.match(route) ? 'active' : ''}>
            <span className="tab-icon">{n.icon}{n.to === '/loans' && badge > 0 && <span className="dot">{badge}</span>}</span>
            <span>{n.label}</span>
          </a>
        ))}
      </nav>
      <Toast toast={toast} />
    </AppContext.Provider>
  );
}

function Toast({ toast }) {
  if (!toast) return null;
  return <div key={toast.id} className={`toast toast-${toast.kind}`} role="status">{toast.msg}</div>;
}
