import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate, useApp } from '../appContext.js';
import { ErrorNote, Loader } from '../ui.jsx';
import { useLoad } from '../useLoad.js';

const BLANK = { title: '', description: '', category: 'tools', condition: 'good', max_days: 3, available: true };

export default function ItemForm({ id }) {
  const { me } = useApp();
  const load = useLoad(id ? `/api/items/${id}` : null);
  const notMine = Boolean(id && load.data && load.data.owner_id !== me.id);
  useEffect(() => { if (notMine) navigate(`/item/${id}`); }, [notMine, id]);

  if (!id) return <ItemFormBody initial={BLANK} />;
  if (notMine) return null;
  return (
    <Loader load={load}>
      {(it) => (
        <ItemFormBody id={id} existingPhoto={it.photo_url}
          initial={{ title: it.title, description: it.description, category: it.category, condition: it.condition, max_days: it.max_days, available: it.available }} />
      )}
    </Loader>
  );
}

function ItemFormBody({ id, initial, existingPhoto = null }) {
  const { meta, notify } = useApp();
  const [form, setForm] = useState(initial);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  function pickFile(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) { setError('Photo must be a JPG, PNG or WebP image'); return; }
    if (f.size > 5 * 1024 * 1024) { setError('Photo must be 5 MB or smaller'); return; }
    setError('');
    setFile(f);
    setRemovePhoto(false);
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, String(v)));
    if (file) fd.append('photo', file);
    if (removePhoto) fd.append('remove_photo', 'true');
    try {
      const saved = id ? await api.patch(`/api/items/${id}`, fd) : await api.post('/api/items', fd);
      notify(id ? 'Listing updated' : 'Listed! Your neighbours can now request it.');
      navigate(`/item/${saved.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const shown = preview ?? (removePhoto ? null : existingPhoto);
  return (
    <>
      <a href={id ? `#/item/${id}` : '#/mine'} className="back">← Cancel</a>
      <div className="page-head"><h1>{id ? 'Edit listing' : 'Lend an item'}</h1></div>
      <form className="card form-card" onSubmit={submit}>
        <div className="photo-field">
          <div className="photo-preview">
            {shown ? <img src={shown} alt="Item preview" /> : <span>{meta.categories.find((c) => c.id === form.category)?.icon ?? '📦'}</span>}
          </div>
          <div className="photo-actions">
            <label className="btn">
              📷 {shown ? 'Change photo' : 'Add a photo'}
              <input type="file" accept="image/jpeg,image/png,image/webp" onChange={pickFile} hidden />
            </label>
            {shown && <button type="button" className="btn btn-ghost" onClick={() => { setFile(null); setRemovePhoto(true); }}>Remove</button>}
            <p className="muted small">JPG, PNG or WebP, up to 5 MB.</p>
          </div>
        </div>
        <label className="field">
          <span>Title</span>
          <input required maxLength={80} placeholder="e.g. Cordless drill" value={form.title} onChange={set('title')} />
        </label>
        <label className="field">
          <span>Description</span>
          <textarea rows={4} maxLength={1000} placeholder="What's included? Any care instructions?" value={form.description} onChange={set('description')} />
        </label>
        <div className="row-3">
          <label className="field">
            <span>Category</span>
            <select value={form.category} onChange={set('category')}>
              {meta.categories.map((c) => <option key={c.id} value={c.id}>{c.icon} {c.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Condition</span>
            <select value={form.condition} onChange={set('condition')}>
              {meta.conditions.map((c) => <option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Max loan (days)</span>
            <input type="number" min={1} max={60} required value={form.max_days} onChange={(e) => setForm({ ...form, max_days: Number(e.target.value) })} />
          </label>
        </div>
        <label className="toggle">
          <input type="checkbox" checked={form.available} onChange={set('available')} />
          <span className="toggle-ui" aria-hidden />
          <span>Available for new requests <em className="muted small">(turn off to pause the listing)</em></span>
        </label>
        <ErrorNote error={error} />
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : id ? 'Save changes' : 'Publish listing'}</button>
      </form>
    </>
  );
}
