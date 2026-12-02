// App-wide context (signed-in user, meta, toasts) and hash navigation.
// Kept out of App.jsx so that file only exports components (Vite fast refresh).
import { createContext, useContext } from 'react';

export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);

export function navigate(to) {
  window.location.hash = to;
}
