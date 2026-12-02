import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ROOT = root;
// API_PORT (dev) or PORT (single-process production). In dev, PORT belongs to Vite.
export const PORT = Number(process.env.API_PORT) || (process.env.NODE_ENV === 'production' && Number(process.env.PORT)) || 3001;
export const DB_PATH = process.env.DB_PATH || path.join(root, 'data', 'blockshare.db');
export const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(root, 'uploads');
export const DIST_DIR = path.join(root, 'dist');
