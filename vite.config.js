import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'client',
  // GitHub Pages serves the site from /<repo>/; the Pages workflow sets VITE_BASE=/blockshare/.
  base: process.env.VITE_BASE || '/',
  // .env files (Firebase web config) live in the project root, not client/.
  envDir: '..',
  plugins: [react()],
  server: {
    port: Number(process.env.PORT) || 5173,
    host: '127.0.0.1',
    strictPort: true,
  },
  build: { outDir: '../dist', emptyOutDir: true },
});
