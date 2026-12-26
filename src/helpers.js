/** Shared business helpers: numbering, settings, alerts, money movement, audit of stock. */
import { q } from './db.js';
import {validateLocation,locationError} from './warehouse-service.js';

export const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v));
export const money = (v) => Math.round(num(v) * 100) / 100;
export const todayISO = () => new Date().toISOString().slice(0, 10);

export async function getSetting(key, fallback = '') {
  const r = await q('SELECT value FROM business_settings WHERE key=$1', [key]);
  return r.rows[0]?.value ?? fallback;
}

export async function setSetting(key, value) {
  await q(`INSERT INTO business_settings (key, value, updated_at) VALUES ($1,$2,now())
    ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()`, [key, value]);
}

/** Generate next document number atomically inside a transaction. */
export async function nextDocNo(client, key, prefix, width = 4) {
  const r = await client.query(
    `INSERT INTO business_settings (key, value) VALUES ($1, '1')
     ON CONFLICT (key) DO UPDATE SET value = (business_settings.value::int + 1)::text
     RETURNING value`, [key]);
  const n = String(r.rows[0].value).padStart(width, '0');
  return `${prefix}${n}`;
}

export async function notify(title, message, type = 'info', severity = 'info', refType = null, refId = null) {
  try {
    await q('INSERT INTO notifications (type, title, message, severity, ref_type, ref_id) VALUES ($1,$2,$3,$4,$5,$6)',
      [type, title, message, severity, refType, refId]);
  } catch (e) { console.error('notify failed', e.message); }
}

/** Record a stock movement. Returns {prev, next}. Must be called inside a transaction. */
export async function stockMove(client, {
  productId, qtyIn = 0, qtyOut = 0, type, source = null, destination = null,
  rackId = null, shelfId = null, refType = null, refId = null, userId = null, remarks = null
}) {
  qtyIn = num(qtyIn); qtyOut = num(qtyOut);
  const pr = await client.query('SELECT id, name, current_stock, min_stock, avg_cost FROM products WHERE id=$1 FOR UPDATE', [productId]);
  const p = pr.rows[0];
  if (!p) throw new Error(`Product ${productId} not found`);
  const prev = num(p.current_stock);
  const next = money(prev + qtyIn - qtyOut);
  if (next < -0.0001) throw new Error(`Insufficient stock for ${p.name} (available ${prev}, required ${qtyOut})`);
  await client.query('UPDATE products SET current_stock=$1, updated_at=now() WHERE id=$2', [next, productId]);
  await client.query(`INSERT INTO inventory_transactions
    (product_id, txn_type, qty_in, qty_out, prev_stock, new_stock, source, destination, rack_id, shelf_id, ref_type, ref_id, user_id, remarks)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [productId, type, qtyIn, qtyOut, prev, next, source, destination, rackId, shelfId, refType, refId, userId, remarks]);
  await locationAdjust(client, productId, rackId, shelfId, qtyIn - qtyOut);
  if (next <= num(p.min_stock)) {
    notify(next <= 0 ? 'Out of Stock' : 'Low Stock',
      `${p.name} is ${next <= 0 ? 'out of stock' : `low on stock (${next} left, minimum ${p.min_stock})`}`,
      next <= 0 ? 'out_of_stock' : 'low_stock', next <= 0 ? 'danger' : 'warning', 'product', productId);
  }
  return { prev, next, avgCost: num(p.avg_cost) };
}

/** Adjust stock_locations row (rack/shelf level). delta may be negative. */
export async function locationAdjust(client, productId, rackId, shelfId, delta) {
  await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE',[productId]);
  ({rackId,shelfId}=await validateLocation(client,rackId,shelfId));
  const r = await client.query(
    `SELECT id, qty FROM stock_locations WHERE product_id=$1 AND COALESCE(rack_id,0)=COALESCE($2,0) AND COALESCE(shelf_id,0)=COALESCE($3,0) FOR UPDATE`,
    [productId, rackId, shelfId]);
  if (r.rows[0]) {
    const qty = money(num(r.rows[0].qty) + num(delta));
    if(qty<0)throw locationError('Insufficient stock at this location');
    await client.query('UPDATE stock_locations SET qty=$1, updated_at=now() WHERE id=$2', [qty, r.rows[0].id]);
  } else if (num(delta) !== 0) {
    if(num(delta)<0)throw locationError('Insufficient stock at this location');
    await client.query('INSERT INTO stock_locations (product_id, rack_id, shelf_id, qty) VALUES ($1,$2,$3,$4)',
      [productId, rackId, shelfId, money(delta)]);
  }
}

/** Deduct from preferred location first, then fall back to any location. */
export async function deductStockFromLocations(client, productId, qty, userId = null, refType = null, refId = null, warehouseId = null) {
  await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE',[productId]);
  const locs = await client.query(
    `SELECT sl.id,sl.rack_id,sl.shelf_id,sl.qty FROM stock_locations sl LEFT JOIN racks r ON r.id=sl.rack_id WHERE sl.product_id=$1 AND sl.qty>0 AND ($2::int IS NULL OR r.warehouse_id=$2) ORDER BY (sl.rack_id IS NULL),sl.id FOR UPDATE OF sl`, [productId,warehouseId]);
  let remaining = num(qty);
  const moved = [];
  for (const l of locs.rows) {
    if (remaining <= 0) break;
    const take = Math.min(num(l.qty), remaining);
    await client.query('UPDATE stock_locations SET qty = qty - $1, updated_at=now() WHERE id=$2', [take, l.id]);
    moved.push({ rackId: l.rack_id, shelfId: l.shelf_id, qty: take });
    remaining -= take;
  }
  if(remaining>0.001&&warehouseId)throw locationError('Insufficient stock in the selected godown');
  return moved;
}

/** Record an accounting entry with balanced lines (debit = credit). */
export async function accountEntry(client, { date = todayISO(), type, refType = null, refId = null, description = null, userId = null, lines }) {
  const totalDebit = lines.reduce((s, l) => s + num(l.debit), 0);
  const totalCredit = lines.reduce((s, l) => s + num(l.credit), 0);
  if (Math.abs(totalDebit - totalCredit) > 0.01) throw new Error('Accounting entry not balanced');
  const e = await client.query(
    `INSERT INTO accounting_entries (entry_no, date, type, ref_type, ref_id, description, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [await nextDocNo(client, 'entry_seq', 'JE-', 6), date, type, refType, refId, description, userId]);
  const entryId = e.rows[0].id;
  for (const l of lines) {
    if (num(l.debit) === 0 && num(l.credit) === 0) continue;
    await client.query(`INSERT INTO accounting_entry_lines (entry_id, account, debit, credit) VALUES ($1,$2,$3,$4)`,
      [entryId, l.account, money(l.debit), money(l.credit)]);
  }
  return entryId;
}

/** Generate internal EAN-13 barcode (prefix 20 = in-store use). */
export function ean13(seq) {
  const digits = '20' + String(seq).padStart(10, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  const check = (10 - (sum % 10)) % 10;
  return digits + check;
}

export function slugCode(text, len = 4) {
  return (text || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, len) || 'GEN';
}
