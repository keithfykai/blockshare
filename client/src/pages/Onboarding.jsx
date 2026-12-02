import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../appContext.js';
import { ErrorNote } from '../ui.jsx';

/** Signed in but not in a block yet: verify the email address, then join (or found) a block. */
export default function Onboarding() {
  const { me, setMe } = useApp();
  async function logout() {
    await api.post('/api/auth/logout').catch(() => {});
    if (!window.location.hash.startsWith('#/join')) window.location.hash = '/'; // keep an invite link
    setMe(null);
  }
  return (
    <div className="auth">
      <div className="auth-hero">
        <div className="auth-logo">🏢</div>
        <h1>BlockShare</h1>
        <p>Signed in as <strong>{me.email}</strong>. <button type="button" className="link-btn" onClick={logout}>Log out</button></p>
      </div>
      {me.email_verified ? <JoinBlock /> : <VerifyEmail />}
    </div>
  );
}

function VerifyEmail() {
  const { me, setMe, notify } = useApp();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function check() {
    setError('');
    setBusy(true);
    try {
      const next = await api.post('/api/auth/verify/check');
      if (!next.email_verified) setError("We haven't seen the confirmation yet. Click the link in the email, then try again.");
      setMe(next);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function resend() {
    setError('');
    try { await api.post('/api/auth/verify/resend'); notify('Sent! Check your inbox (and spam folder).'); } catch (err) { setError(err.message); }
  }

  return (
    <div className="card auth-card">
      <h2>Confirm your email</h2>
      <p>Click the link we emailed to <strong>{me.email}</strong>, then come back here. No email? Check your spam folder or send it again.</p>
      <p className="muted small">This keeps throwaway accounts out of your block.</p>
      <ErrorNote error={error} />
      <button className="btn btn-primary btn-block" disabled={busy} onClick={check}>{busy ? 'Checking…' : "I've confirmed my email"}</button>
      <button className="btn btn-ghost btn-block" onClick={resend}>Send the link again</button>
    </div>
  );
}

/** Invite links look like #/join?postal=560123&code=K7QM2XWD9P */
function inviteFromHash() {
  const q = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  return { postal: (q.get('postal') ?? '').replace(/\D/g, '').slice(0, 6), code: (q.get('code') ?? '').toUpperCase() };
}

function JoinBlock() {
  const { setMe } = useApp();
  const fromLink = inviteFromHash();
  const [form, setForm] = useState({ postal_code: fromLink.postal, invite: fromLink.code, name: '', unit: '', block_name: '' });
  const [block, setBlock] = useState(null);
  const [lookupError, setLookupError] = useState('');
  const [lookupTry, setLookupTry] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  useEffect(() => {
    if (!/^\d{6}$/.test(form.postal_code)) return undefined;
    let live = true;
    setLookupError('');
    api.get(`/api/blocks/${form.postal_code}`).then((b) => live && setBlock(b)).catch((e) => live && setLookupError(e.message));
    return () => { live = false; setBlock(null); };
  }, [form.postal_code, lookupTry]);

  const residents = block?.exists ? block.member_count : 0;
  const needsInvite = residents > 0;
  const founding = block && residents === 0;

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const me = await api.post('/api/blocks/join', form);
      window.location.hash = '/';
      setMe(me);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card auth-card" onSubmit={submit}>
      <h2>Join your block</h2>
      <label className="field">
        <span>Block postal code</span>
        <input inputMode="numeric" maxLength={6} pattern="\d{6}" required placeholder="e.g. 560123" value={form.postal_code}
          onChange={(e) => setForm({ ...form, postal_code: e.target.value.replace(/\D/g, '') })} />
      </label>
      <ErrorNote error={lookupError} onRetry={() => setLookupTry((n) => n + 1)} />
      {block?.full && <div className="alert alert-error"><strong>{block.name}</strong> is full ({block.max_members}/{block.max_members} residents).</div>}
      {needsInvite && !block.full && (
        <>
          <div className="alert alert-info">
            <strong>{block.name}</strong> has {residents}/{block.max_members} residents. Ask one of them for an invite code
            (Neighbours → Invite a neighbour).
          </div>
          <label className="field">
            <span>Invite code</span>
            <input required autoCapitalize="characters" autoComplete="off" maxLength={14} placeholder="e.g. K7QM2XWD9P"
              value={form.invite} onChange={(e) => setForm({ ...form, invite: e.target.value.toUpperCase() })} />
          </label>
        </>
      )}
      {founding && (
        <>
          <div className="alert alert-info">
            {block.exists ? 'Nobody from this block is on BlockShare right now.' : "You're the first from this block! 🎉"}{' '}
            Give it a name your neighbours will recognise, then invite them from the Neighbours page.
          </div>
          <label className="field">
            <span>Block name</span>
            <input placeholder={block.exists ? block.name : 'e.g. Blk 123 Ang Mo Kio Ave 6'} maxLength={80} value={form.block_name} onChange={set('block_name')} />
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
      <ErrorNote error={error} />
      <button className="btn btn-primary btn-block" disabled={busy || !block || block.full}>
        {busy ? 'Please wait…' : founding ? 'Start this block' : 'Join block'}
      </button>
    </form>
  );
}
