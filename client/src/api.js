// The app's data access goes through the Firebase-backed layer in backend.js,
// which keeps a REST-like interface: api.get('/api/items?q=tent').
import { firebaseApp } from './firebase.js';
import { createBackend, ApiError } from './backend.js';

export { ApiError };
const backend = createBackend(firebaseApp);

/** Photos are data URLs now; kept so components don't need to care. */
export const assetUrl = (p) => p;

export const api = {
  get: (url) => backend.request('GET', url),
  post: (url, body) => backend.request('POST', url, body ?? {}),
  patch: (url, body) => backend.request('PATCH', url, body),
  del: (url, body) => backend.request('DELETE', url, body),
};
