import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { seed, isEmpty, SEED_PASSWORD } from './seed.js';
import { PORT, HOST, DB_PATH, UPLOADS_DIR, DIST_DIR, CORS_ORIGINS } from './config.js';

const db = openDb(DB_PATH);
if (isEmpty(db) && process.env.SEED !== '0') {
  seed(db, UPLOADS_DIR);
  console.log(`Empty database: seeded demo data. Log in as aisha@blockshare.test / ${SEED_PASSWORD}`);
}

const app = createApp({ db, uploadsDir: UPLOADS_DIR, corsOrigins: CORS_ORIGINS });
app.get('/healthz', (_req, res) => res.send('ok'));

// In production, serve the built React app from the same origin.
if (fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (_req, res) => res.sendFile(path.join(DIST_DIR, 'index.html')));
}

app.listen(PORT, HOST, () => console.log(`BlockShare API on http://${HOST}:${PORT}`));
