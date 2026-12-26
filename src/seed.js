import bcrypt from 'bcryptjs';
import { pool, q } from './db.js';
import { initSchema } from './db-init.js';
import { PERMISSIONS } from './auth.js';
import { CATALOGUE } from './catalogue.js';
import { ean13, slugCode } from './helpers.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  console.log('1/6 Applying schema…');
  await initSchema();

  console.log('2/6 Seeding permissions…');
  for (const [code, label, portal] of PERMISSIONS) {
    await q(`INSERT INTO permissions (code, label, portal) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING`, [code, label, portal]);
  }

  console.log('3/6 Seeding admin user…');
  const email = (process.env.ADMIN_EMAIL || 'admin@uniquekidszone.com').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'Admin@12345';
  const existing = await q('SELECT id FROM users WHERE email=$1', [email]);
  let adminId;
  if (existing.rows[0]) {
    adminId = existing.rows[0].id;
    console.log(`   Admin already exists: ${email}`);
  } else {
    const r = await q(`INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,'admin') RETURNING id`,
      ['Store Owner', email, await bcrypt.hash(password, 10)]);
    adminId = r.rows[0].id;
    console.log(`   Admin created: ${email} (use your configured password and change it after first login)`);
  }

  console.log('4/6 Seeding default settings…');
  const defaults = {
    business_name: 'Unique Kids Zone',
    business_address: 'India',
    business_phone: '',
    business_gstin: '',
    invoice_prefix: 'INV-',
    currency: 'INR',
    date_format: 'DD/MM/YYYY',
    language: 'en',
    low_stock_threshold: '5',
    receipt_width: '80mm',
    invoice_footer: 'Thank you for shopping with Unique Kids Zone!',
  };
  for (const [k, v] of Object.entries(defaults)) {
    await q('INSERT INTO business_settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING', [k, v]);
  }
  await q(`INSERT INTO cash_accounts (name, current_balance)
    SELECT 'Main Cash', 0 WHERE NOT EXISTS (SELECT 1 FROM cash_accounts WHERE name='Main Cash')`);

  console.log('5/6 Seeding catalogue categories…');
  const cats = [...new Set(CATALOGUE.map(c => c[0]))];
  const catIds = {};
  for (const name of cats) {
    const r = await q(`INSERT INTO categories (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET deleted_at=NULL RETURNING id`, [name]);
    catIds[name] = r.rows[0].id;
  }

  console.log('6/6 Seeding 104-product manifest (stock 0, prices empty, pending verification)…');
  let imported = 0, duplicates = [];
  for (const [index, [cat, name]] of CATALOGUE.entries()) {
    const dup = await q(`SELECT id FROM products WHERE lower(name)=lower($1) AND deleted_at IS NULL`, [name]);
    if (dup.rows[0]) { duplicates.push(name); continue; }
    const sku = `UKZ-${slugCode(cat, 3)}-${String(index + 1).padStart(4, '0')}`;
    const barcode = ean13(1000 + index);
    await q(`INSERT INTO products (name, sku, barcode, category_id, status, notes)
      VALUES ($1,$2,$3,$4,'pending_verification','Imported from website catalogue manifest. Verify name, prices, images against uniquekidszone.com.')`,
      [name, sku, barcode, catIds[cat]]);
    imported++;
  }
  console.log(`   Imported: ${imported}, duplicate names flagged (kept separate or skipped): ${duplicates.length}`);
  if (duplicates.length) console.log('   Duplicates in manifest:', duplicates);

  // Import report
  const report = {
    generatedAt: new Date().toISOString(),
    manifestEntries: CATALOGUE.length,
    categories: cats.map(c => ({ name: c, count: CATALOGUE.filter(x => x[0] === c).length })),
    importedCount: imported,
    duplicateCandidates: duplicates,
    notes: 'Prices, images, descriptions and stock were NOT invented. Set stock to 0. Mark products pending_verification. Live-website reconciliation pending (website unreachable from build environment).',
  };
  fs.writeFileSync(path.join(__dirname, '..', 'IMPORT_REPORT.json'), JSON.stringify(report, null, 2));
  console.log('Import report written to IMPORT_REPORT.json');
  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
