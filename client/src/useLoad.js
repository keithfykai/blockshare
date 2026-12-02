// Loads `url` with api.get and tracks { data, error, loading }. A null url loads nothing.
// Only the latest request may update the state, so a slow older response (e.g. an
// earlier search) can never overwrite a newer one. On reload the previous data is
// kept until the new response arrives.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

export function useLoad(url) {
  const [state, setState] = useState({ data: null, error: '', loading: url != null });
  const seq = useRef(0);

  const reload = useCallback(() => {
    const n = ++seq.current;
    if (url == null) {
      setState({ data: null, error: '', loading: false });
      return Promise.resolve();
    }
    setState((s) => ({ ...s, error: '', loading: true }));
    return api.get(url).then(
      (data) => { if (n === seq.current) setState({ data, error: '', loading: false }); },
      (e) => { if (n === seq.current) setState((s) => ({ ...s, error: e.message, loading: false })); },
    );
  }, [url]);

  useEffect(() => {
    reload();
    const counter = seq;
    return () => { counter.current++; }; // ignore responses that arrive after unmount or a url change
  }, [reload]);

  const setData = useCallback((update) => {
    setState((s) => ({ ...s, data: typeof update === 'function' ? update(s.data) : update }));
  }, []);

  return { ...state, reload, setData };
}
