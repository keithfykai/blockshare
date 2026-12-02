import { useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../appContext.js';
import { ErrorNote } from '../ui.jsx';

/** Log in, or create a login. Verifying the email and joining a block come next (Onboarding). */
export default function Auth() {
  const { setMe } = useApp();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const signup = mode === 'signup';

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const me = await api.post(signup ? '/api/auth/signup' : '/api/auth/login', form);
      if (!window.location.hash.startsWith('#/join')) window.location.hash = '/';
      setMe(me);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const tab = (m, label) => (
    <button type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => { setMode(m); setError(''); }}>{label}</button>
  );

  return (
    <div className="auth">
      <div className="auth-hero">
        <div className="auth-logo">🏢</div>
        <h1>BlockShare</h1>
        <p>Borrow a drill, lend a tent. Share everyday things with the neighbours in your block.</p>
        <ul className="auth-points">
          <li>🔒 Only residents of your block see your listings</li>
          <li>✉️ Neighbours join with an invite from someone already in the block</li>
          <li>📅 Request dates, get approvals, track returns</li>
          <li>⭐ Ratings keep everyone neighbourly</li>
        </ul>
      </div>
      <form className="card auth-card" onSubmit={submit}>
        <div className="segmented" role="tablist">
          {tab('login', 'Log in')}
          {tab('signup', 'Create account')}
        </div>
        {signup && <p className="muted small">We'll email you a link to confirm your address. After that you can join your block.</p>}
        <label className="field">
          <span>Email</span>
          <input type="email" required autoComplete="email" value={form.email} onChange={set('email')} />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" required minLength={signup ? 8 : undefined} autoComplete={signup ? 'new-password' : 'current-password'}
            value={form.password} onChange={set('password')} placeholder={signup ? 'At least 8 characters' : ''} />
        </label>
        <ErrorNote error={error} />
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? 'Please wait…' : signup ? 'Create account' : 'Log in'}
        </button>
        {!signup && (import.meta.env.DEV || import.meta.env.VITE_SHOW_DEMO === '1') && (
          <p className="muted small center">Demo: <code>aisha@blockshare.test</code> / <code>neighbour123</code></p>
        )}
      </form>
    </div>
  );
}
