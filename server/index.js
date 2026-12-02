import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { seed, isEmpty, SEED_PASSWORD } from './seed.js';
import { PORT, DB_PATH, UPLOADS_DIR, DIST_DIR } from './config.js';

const db = openDb(DB_PATH);
if (isEmpty(db) && process.env.SEED !== '0') {
  seed(db, UPLOADS_DIR);
  console.log(`Empty database: seeded demo data. Log in as aisha@blockshare.test / ${SEED_PASSWORD}`);
}

const app = createApp({ db, uploadsDir: UPLOADS_DIR });

// In production, serve the built React app from the same origin.
if (fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (_req, res) => res.sendFile(path.join(DIST_DIR, 'index.html')));
}

app.listen(PORT, '127.0.0.1', () => console.log(`BlockShare API on http://127.0.0.1:${PORT}`));
