import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { PERMISSIONS } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function initSchema() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
  await pool.query(fs.readFileSync(path.join(__dirname,'warehouses.sql'),'utf8'));
  for (const [code,label,portal] of PERMISSIONS) await pool.query('INSERT INTO permissions(code,label,portal) VALUES($1,$2,$3) ON CONFLICT(code) DO UPDATE SET label=EXCLUDED.label,portal=EXCLUDED.portal',[code,label,portal]);
}

if (process.argv[1] && process.argv[1].endsWith('db-init.js')) {
  initSchema()
    .then(() => { console.log('Schema applied successfully.'); return pool.end(); })
    .catch((e) => { console.error('Schema init failed:', e); process.exit(1); });
}
