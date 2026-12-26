/* UNIQUE KIDS ZONE CRM — database backup script
 * Usage: npm run backup
 * Requires pg_dump (comes with PostgreSQL) and DATABASE_URL in .env
 * Backups are stored in ./backups and appear in Admin → Backup & Restore.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import 'dotenv/config';

const run = promisify(execFile);

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL not set. Check your .env file.');
  process.exit(1);
}

const dir = path.resolve(process.cwd(), 'backups');
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = path.join(dir, `ukz-backup-${stamp}.sql`);

try {
  await run('pg_dump', ['--no-owner', '--no-privileges', '--file=' + file, url], { maxBuffer: 64 * 1024 * 1024 });
  const size = fs.statSync(file).size;
  console.log(`Backup created: ${file} (${(size / 1024).toFixed(1)} KB)`);
} catch (e) {
  console.error('Backup failed:', e.message);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  process.exit(1);
}
