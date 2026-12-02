import { useState } from 'react';
import { api } from '../api.js';
import { useApp } from '../appContext.js';
import { ErrorNote, Loader, Section } from '../ui.jsx';
import { useLoad } from '../useLoad.js';
import { ProfileHeader, Ratings } from './UserProfile.jsx';

export default function Profile() {
  const { me, setMe, notify } = useApp();
  // Only the ratings need the full profile; everything else renders from `me`,
  // so Log out and Delete account stay reachable even if this load fails.
  const full = useLoad(`/api/users/${me.id}`);
  const [form, setForm] = useState({ name: me.name, unit: me.unit, bio: me.bio });
  const [pw, setPw] = useState({ current_password: '', new_password: '' });
  const [error, setError] = useState('');
  const [pwError, setPwError] = useState('');
  const [delError, setDelError] = useState('');
  const [delPw, setDelPw] = useState('');

  async function save(e) {
    e.preventDefault();
    setError('');
    try { setMe(await api.patch('/api/me', form)); notify('Profile saved'); } catch (err) { setError(err.message); }
  }
  async function changePw(e) {
    e.preventDefault();
    setPwError('');
    try {
      await api.patch('/api/me', pw);
      setPw({ current_password: '', new_password: '' });
      notify('Password changed');
    } catch (err) { setPwError(err.message); }
  }
  async function logout() {
    await api.post('/api/auth/logout').catch(() => {});
    window.location.hash = '/';
    setMe(null);
  }
  async function deleteAccount() {
    if (!confirm('Delete your account and listings? This cannot be undone.')) return;
    try {
      await api.del('/api/me', { password: delPw });
      window.location.hash = '/';
      setMe(null);
    } catch (err) { setDelError(err.message); }
  }

  return (
    <>
      <ProfileHeader u={{ ...full.data, ...me }} you>
        <button className="btn btn-ghost" onClick={logout}>Log out</button>
      </ProfileHeader>
      <p className="muted small">Signed in as {me.email} · {me.block.name} ({me.block.postal_code})</p>

      <Section title="Edit profile">
        <form onSubmit={save}>
          <div className="row-2">
            <label className="field"><span>Name</span><input required maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="field"><span>Unit</span><input maxLength={20} placeholder="#05-112" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></label>
          </div>
          <label className="field"><span>About you</span>
            <textarea rows={3} maxLength={300} placeholder="Say hi to your neighbours" value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
          </label>
          <ErrorNote error={error} />
          <button className="btn btn-primary">Save profile</button>
        </form>
      </Section>

      <Loader load={full}>{(u) => <Ratings ratings={u.ratings} defaultOpen={false} />}</Loader>

      <Section title="Change password" defaultOpen={false}>
        <form onSubmit={changePw}>
          <div className="row-2">
            <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" required value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></label>
            <label className="field"><span>New password</span><input type="password" autoComplete="new-password" minLength={8} required value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></label>
          </div>
          <ErrorNote error={pwError} />
          <button className="btn">Change password</button>
        </form>
      </Section>

      <Section title="Danger zone" defaultOpen={false}>
        <p className="muted">Deleting your account removes your profile, listings and the messages you sent. Past loans and ratings stay in your neighbours' history under "Former resident". You'll need to finish or cancel active loans first.</p>
        <label className="field"><span>Confirm with your password</span>
          <input type="password" autoComplete="current-password" value={delPw} onChange={(e) => setDelPw(e.target.value)} />
        </label>
        <ErrorNote error={delError} />
        <button className="btn btn-danger" disabled={!delPw} onClick={deleteAccount}>Delete my account</button>
      </Section>
    </>
  );
}
