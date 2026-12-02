import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../appContext.js';
import { ErrorNote } from '../ui.jsx';

export default function Auth() {
  const { setMe } = useApp();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '', postal_code: '', block_name: '', unit: '' });
  const [block, setBlock] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  useEffect(() => {
    setBlock(null);
    if (mode !== 'join' || !/^\d{6}$/.test(form.postal_code)) return;
    let live = true;
    api.get(`/api/blocks/${form.postal_code}`).then((b) => live && setBlock(b)).catch(() => {});
    return () => { live = false; };
  }, [form.postal_code, mode]);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const me = mode === 'login'
        ? await api.post('/api/auth/login', { email: form.email, password: form.password })
        : await api.post('/api/auth/signup', form);
      window.location.hash = '/';
      setMe(me);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="auth-hero">
        <div className="auth-logo">🏢</div>
        <h1>BlockShare</h1>
        <p>Borrow a drill, lend a tent. Share everyday things with the neighbours in your block.</p>
        <ul className="auth-points">
          <li>🔒 Only residents of your block see your listings</li>
          <li>📅 Request dates, get approvals, track returns</li>
          <li>⭐ Ratings keep everyone neighbourly</li>
        </ul>
      </div>
      <form className="card auth-card" onSubmit={submit}>
        <div className="segmented" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => { setMode('login'); setError(''); }}>Log in</button>
          <button type="button" role="tab" aria-selected={mode === 'join'} className={mode === 'join' ? 'on' : ''} onClick={() => { setMode('join'); setError(''); }}>Join your block</button>
        </div>

        {mode === 'join' && (
          <>
            <label className="field">
              <span>Block postal code</span>
              <input inputMode="numeric" maxLength={6} pattern="\d{6}" required placeholder="e.g. 560123" value={form.postal_code}
                onChange={(e) => setForm({ ...form, postal_code: e.target.value.replace(/\D/g, '') })} />
            </label>
            {block?.exists && !block.full && (
              <div className="alert alert-info">You're joining <strong>{block.name}</strong> · {block.member_count}/{block.max_members} residents</div>
            )}
            {block?.full && (
              <div className="alert alert-error"><strong>{block.name}</strong> is full ({block.max_members}/{block.max_members} residents).</div>
            )}
            {block && !block.exists && (
              <>
                <div className="alert alert-info">You're the first from this block! 🎉 Give it a name your neighbours will recognise.</div>
                <label className="field">
                  <span>Block name</span>
                  <input placeholder="e.g. Blk 123 Ang Mo Kio Ave 6" maxLength={80} value={form.block_name} onChange={set('block_name')} />
                </label>
              </>
            )}
            <div className="row-2">
              <label className="field">
                <span>Your name</span>
                <input required maxLength={60} autoComplete="name" value={form.name} onChange={set('name')} />
              </label>
              <label className="field">
                <span>Unit <em className="muted">(optional)</em></span>
                <input maxLength={20} placeholder="#05-112" value={form.unit} onChange={set('unit')} />
              </label>
            </div>
          </>
        )}

        <label className="field">
          <span>Email</span>
          <input type="email" required autoComplete="email" value={form.email} onChange={set('email')} />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" required minLength={mode === 'join' ? 8 : undefined} autoComplete={mode === 'join' ? 'new-password' : 'current-password'}
            value={form.password} onChange={set('password')} placeholder={mode === 'join' ? 'At least 8 characters' : ''} />
        </label>
        <ErrorNote error={error} />
        <button className="btn btn-primary btn-block" disabled={busy || (mode === 'join' && block?.full)}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Join block'}
        </button>
        {mode === 'login' && (import.meta.env.DEV || import.meta.env.VITE_SHOW_DEMO === '1') && (
          <p className="muted small center">Demo: <code>aisha@blockshare.test</code> / <code>neighbour123</code></p>
        )}
      </form>
    </div>
  );
}
