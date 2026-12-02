import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PORT = Number(process.env.API_PORT) || 3001;

export default defineConfig({
  root: 'client',
  // GitHub Pages serves the site from /<repo>/; set VITE_BASE=/blockshare/ for that build.
  base: process.env.VITE_BASE || '/',
  plugins: [react()],
  server: {
    port: Number(process.env.PORT) || 5173,
    host: '127.0.0.1',
    strictPort: true,
    proxy: {
      '/api': `http://127.0.0.1:${API_PORT}`,
      '/uploads': `http://127.0.0.1:${API_PORT}`,
    },
  },
  build: { outDir: '../dist', emptyOutDir: true },
});
