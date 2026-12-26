import express from 'express';
import { q, tx } from '../db.js';
import { authRequired, requirePerm, audit } from '../auth.js';
import { num, money, stockMove, locationAdjust, notify } from '../helpers.js';
import {validateLocation,locationId,locationError} from '../warehouse-service.js';

const router = express.Router();

/* ================= RACKS ================= */
router.get('/racks', authRequired, async (req, res, next) => {
  try {
    const rows = (await q(`
      SELECT r.*,
        (SELECT COUNT(*)::int FROM shelves s WHERE s.rack_id=r.id AND s.deleted_at IS NULL) AS shelf_count,
        COALESCE((SELECT SUM(sl.qty) FROM stock_locations sl WHERE sl.rack_id=r.id),0) AS stock_qty,
        COALESCE((SELECT SUM(sl.qty * COALESCE(p.avg_cost,0)) FROM stock_locations sl JOIN products p ON p.id=sl.product_id WHERE sl.rack_id=r.id),0) AS stock_value
      FROM racks r WHERE r.deleted_at IS NULL ORDER BY r.code`)).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

router.post('/racks', authRequired, requirePerm('racks.manage'), async (req, res, next) => {
  try {
    const { code, name, description, capacity,warehouse_id } = req.body || {};
    if (!code) return res.status(400).json({ error: 'Rack code is required (e.g. R-01)' });
    if(warehouse_id&&!(await q('SELECT id FROM warehouses WHERE id=$1 AND is_active',[locationId(warehouse_id)])).rowCount)throw locationError('Choose an active godown');
    const r = await q(`INSERT INTO racks (code, name, description, capacity,warehouse_id) VALUES (upper(trim($1)),$2,$3,$4,$5) RETURNING *`, [code, name || null, description || null, capacity || null,locationId(warehouse_id)]);
    await audit(req, 'create_rack', 'rack', r.rows[0].id, { code });
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});

router.put('/racks/:id', authRequired, requirePerm('racks.manage'), async (req, res, next) => {
  try {
    const { code, name, description, capacity, is_active } = req.body || {};
    await q('UPDATE racks SET code=upper(trim($1)), name=$2, description=$3, capacity=$4, is_active=$5, updated_at=now() WHERE id=$6',
      [code, name || null, description || null, capacity || null, is_active !== false, req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.delete('/racks/:id', authRequired, requirePerm('racks.manage'), async (req, res, next) => {
  try {
    const rack=(await q('SELECT is_general FROM racks WHERE id=$1',[req.params.id])).rows[0];
    if(rack?.is_general)throw locationError('A godown general area cannot be removed');
    if((await q('SELECT 1 FROM stock_locations WHERE rack_id=$1 AND qty<>0 LIMIT 1',[req.params.id])).rowCount)throw locationError('Transfer this rack’s stock before removing it');
    await q('UPDATE racks SET deleted_at=now() WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.get('/racks/:id', authRequired, async (req, res, next) => {
  try {
    const rack = (await q('SELECT * FROM racks WHERE id=$1', [req.params.id])).rows[0];
    if (!rack) return res.status(404).json({ error: 'Rack not found' });
    const shelves = (await q(`SELECT s.*, COALESCE((SELECT SUM(sl.qty) FROM stock_locations sl WHERE sl.shelf_id=s.id),0) AS stock_qty
      FROM shelves s WHERE s.rack_id=$1 AND s.deleted_at IS NULL ORDER BY s.code`, [req.params.id])).rows;
    const products = (await q(`SELECT sl.id AS location_id, sl.qty, sl.rack_id, sl.shelf_id, p.id AS product_id, p.name, p.sku, p.selling_price, p.unit, p.avg_cost
      FROM stock_locations sl JOIN products p ON p.id=sl.product_id
      WHERE sl.rack_id=$1 AND sl.qty <> 0 ORDER BY sl.shelf_id NULLS FIRST, p.name`, [req.params.id])).rows;
    res.json({ rack, shelves, products });
  } catch (e) { next(e); }
});

/* ================= SHELVES ================= */
router.post('/racks/:id/shelves', authRequired, requirePerm('racks.manage'), async (req, res, next) => {
  try {
    const { code, name, capacity } = req.body || {};
    if (!code) return res.status(400).json({ error: 'Shelf code is required (e.g. S-01)' });
    const r = await q('INSERT INTO shelves (rack_id, code, name, capacity) VALUES ($1, upper(trim($2)), $3, $4) RETURNING *', [req.params.id, code, name || null, capacity || null]);
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});

router.put('/shelves/:id', authRequired, requirePerm('racks.manage'), async (req, res, next) => {
  try {
    const { code, name, capacity } = req.body || {};
    await q('UPDATE shelves SET code=upper(trim($1)), name=$2, capacity=$3, updated_at=now() WHERE id=$4', [code, name || null, capacity || null, req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.delete('/shelves/:id', authRequired, requirePerm('racks.manage'), async (req, res, next) => {
  try {
    const has = (await q('SELECT 1 FROM stock_locations WHERE shelf_id=$1 AND qty<>0 LIMIT 1', [req.params.id])).rows[0];
    if (has) return res.status(400).json({ error: 'Shelf still holds stock. Transfer stock first.' });
    await q('UPDATE shelves SET deleted_at=now() WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ================= STOCK LOCATIONS ================= */
router.get('/inventory/locations', authRequired, async (req, res, next) => {
  try {
    const { product_id, rack_id, shelf_id, search, only_stock } = req.query;
    const where = ['p.deleted_at IS NULL'];
    const params = [];
    if (product_id) { params.push(product_id); where.push(`sl.product_id=$${params.length}`); }
    if (rack_id) { params.push(rack_id); where.push(`sl.rack_id=$${params.length}`); }
    if (shelf_id) { params.push(shelf_id); where.push(`sl.shelf_id=$${params.length}`); }
    if (search) { params.push(`%${search}%`); where.push(`(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length})`); }
    if (only_stock === '1') where.push('sl.qty <> 0');
    const rows = (await q(`SELECT sl.*, p.name AS product_name, p.sku, p.unit, p.selling_price, p.avg_cost,
        r.code AS rack_code, sh.code AS shelf_code
      FROM stock_locations sl JOIN products p ON p.id=sl.product_id
      LEFT JOIN racks r ON r.id=sl.rack_id LEFT JOIN shelves sh ON sh.id=sl.shelf_id
      WHERE ${where.join(' AND ')} ORDER BY p.name, sl.id LIMIT 500`, params)).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

/* Assign product to a rack/shelf (optionally moving stock) */
router.post('/inventory/assign', authRequired, requirePerm('racks.manage'), async (req, res, next) => {
  try {
    const { product_id, rack_id, shelf_id, qty, move_from_unassigned = true } = req.body || {};
    if (!product_id) return res.status(400).json({ error: 'product_id required' });
    await tx(async (client) => {
      await client.query('UPDATE products SET rack_id=$1, shelf_id=$2, updated_at=now() WHERE id=$3', [rack_id || null, shelf_id || null, product_id]);
      if (qty && Number(qty) > 0) {
        const p = (await client.query('SELECT current_stock FROM products WHERE id=$1', [product_id])).rows[0];
        const qtyNum = Math.min(Number(qty), num(p.current_stock));
        if (qtyNum > 0) {
          // pull from existing locations (prefer unassigned) then place at target
          const src = (await client.query('SELECT id, qty FROM stock_locations WHERE product_id=$1 AND qty>0 ORDER BY (rack_id IS NULL) DESC, id LIMIT 1 FOR UPDATE', [product_id])).rows[0];
          if (src) {
            const take = Math.min(num(src.qty), qtyNum);
            await client.query('UPDATE stock_locations SET qty=qty-$1, updated_at=now() WHERE id=$2', [take, src.id]);
            await locationAdjust(client, product_id, rack_id || null, shelf_id || null, take);
          }
        }
      }
    });
    await audit(req, 'assign_location', 'product', product_id, { rack_id, shelf_id, qty });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ================= TRANSACTIONS ================= */
router.get('/inventory/transactions', authRequired, async (req, res, next) => {
  try {
    const { product_id, type, from, to, page = 1, limit = 50 } = req.query;
    const where = ['1=1']; const params = [];
    if (product_id) { params.push(product_id); where.push(`t.product_id=$${params.length}`); }
    if (type) { params.push(type); where.push(`t.txn_type=$${params.length}`); }
    if (from) { params.push(from); where.push(`t.created_at >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`t.created_at < ($${params.length}::date + 1)`); }
    const lim = Math.min(Number(limit) || 50, 200); const off = (Math.max(Number(page) || 1, 1) - 1) * lim;
    const total = (await q(`SELECT COUNT(*)::int c FROM inventory_transactions t WHERE ${where.join(' AND ')}`, params)).rows[0].c;
    params.push(lim, off);
    const rows = (await q(`SELECT t.*, p.name AS product_name, p.sku, u.name AS user_name, r.code AS rack_code, sh.code AS shelf_code
      FROM inventory_transactions t JOIN products p ON p.id=t.product_id LEFT JOIN users u ON u.id=t.user_id
      LEFT JOIN racks r ON r.id=t.rack_id LEFT JOIN shelves sh ON sh.id=t.shelf_id
      WHERE ${where.join(' AND ')} ORDER BY t.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)).rows;
    res.json({ total, rows });
  } catch (e) { next(e); }
});

/* ================= ADJUSTMENT / DAMAGE / LOSS ================= */
router.post('/inventory/adjust', authRequired, requirePerm('inventory.manage'), async (req, res, next) => {
  try {
    const { product_id, qty, type = 'adjustment', rack_id, shelf_id, remarks } = req.body || {};
    const delta = num(qty);
    if(!Number.isFinite(delta))throw locationError('Enter a valid quantity');
    if (!product_id || !delta) return res.status(400).json({ error: 'Product and non-zero quantity required' });
    if (!['adjustment', 'damage', 'loss', 'audit'].includes(type)) return res.status(400).json({ error: 'Invalid adjustment type' });
    await tx(async (client) => {
      await stockMove(client, {
        productId: product_id, qtyIn: delta > 0 ? delta : 0, qtyOut: delta < 0 ? -delta : 0, type,
        source: type === 'adjustment' ? 'Stock adjustment' : type === 'damage' ? 'Damaged stock' : type === 'loss' ? 'Lost stock' : 'Stock audit',
        rackId: rack_id || null, shelfId: shelf_id || null, refType: 'manual', userId: req.user.id, remarks: remarks || null,
      });
    });
    await audit(req, 'stock_adjust', 'product', product_id, { qty: delta, type, remarks });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ================= TRANSFER BETWEEN LOCATIONS ================= */
router.post('/inventory/transfer', authRequired, requirePerm('inventory.manage'), async (req, res, next) => {
  try {
    const { product_id, from_rack_id, from_shelf_id, to_rack_id, to_shelf_id, qty, remarks } = req.body || {};
    const amount = num(qty);
    if(!Number.isFinite(amount))throw locationError('Enter a valid quantity');
    if (!product_id || amount <= 0) return res.status(400).json({ error: 'Product and positive quantity required' });
    if (locationId(from_rack_id) === locationId(to_rack_id) && locationId(from_shelf_id) === locationId(to_shelf_id)) return res.status(400).json({ error: 'Source and destination must be different' });
    await tx(async (client) => {
      if(!(await client.query('SELECT id FROM products WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[product_id])).rowCount)throw locationError('Product not found');
      await validateLocation(client,from_rack_id,from_shelf_id);await validateLocation(client,to_rack_id,to_shelf_id);
      const src = (await client.query(
        `SELECT id, qty FROM stock_locations WHERE product_id=$1 AND COALESCE(rack_id,0)=COALESCE($2,0) AND COALESCE(shelf_id,0)=COALESCE($3,0) FOR UPDATE`,
        [product_id, from_rack_id || null, from_shelf_id || null])).rows[0];
      if (!src || num(src.qty) < amount) {
        const avail = src ? num(src.qty) : 0;
        throw locationError(`Insufficient stock at source location (available ${avail})`);
      }
      const p = (await client.query('SELECT current_stock FROM products WHERE id=$1', [product_id])).rows[0];
      await client.query('UPDATE stock_locations SET qty=qty-$1, updated_at=now() WHERE id=$2', [amount, src.id]);
      await locationAdjust(client, product_id, to_rack_id || null, to_shelf_id || null, amount);
      // ledger records: total stock unchanged
      for (const [dir, rack, shelf, other] of [
        ['transfer_out', from_rack_id || null, from_shelf_id || null, 'In transit (transfer)'],
        ['transfer_in', to_rack_id || null, to_shelf_id || null, 'From source location'],
      ]) {
        await client.query(`INSERT INTO inventory_transactions
          (product_id, txn_type, qty_in, qty_out, prev_stock, new_stock, source, destination, rack_id, shelf_id, ref_type, user_id, remarks)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'transfer',$11,$12)`,
          [product_id, dir, dir === 'transfer_in' ? amount : 0, dir === 'transfer_out' ? amount : 0, num(p.current_stock), num(p.current_stock),
           dir === 'transfer_out' ? 'Source location' : other, dir === 'transfer_out' ? other : 'Destination location', rack, shelf, req.user.id, remarks || null]);
      }
    });
    await audit(req, 'stock_transfer', 'product', product_id, { qty: amount, from_rack_id, from_shelf_id, to_rack_id, to_shelf_id });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ================= STOCK AUDIT / COUNT ================= */
router.post('/inventory/audit', authRequired, requirePerm('inventory.manage'), async (req, res, next) => {
  try {
    const { items = [], remarks } = req.body || {};
    const results = [];
    await tx(async (client) => {
      for (const it of items) {
        const cur = (await client.query(
          `SELECT id, qty FROM stock_locations WHERE product_id=$1 AND COALESCE(rack_id,0)=COALESCE($2,0) AND COALESCE(shelf_id,0)=COALESCE($3,0) FOR UPDATE`,
          [it.product_id, it.rack_id || null, it.shelf_id || null])).rows[0];
        const book = cur ? num(cur.qty) : 0;
        const counted = num(it.counted_qty);
        const diff = money(counted - book);
        if (diff === 0) continue;
        if (cur) await client.query('UPDATE stock_locations SET qty=$1, updated_at=now() WHERE id=$2', [counted, cur.id]);
        else await client.query('INSERT INTO stock_locations (product_id, rack_id, shelf_id, qty) VALUES ($1,$2,$3,$4)', [it.product_id, it.rack_id || null, it.shelf_id || null, counted]);
        const p = (await client.query('SELECT current_stock FROM products WHERE id=$1 FOR UPDATE', [it.product_id])).rows[0];
        const prev = num(p.current_stock); const next = money(prev + diff);
        await client.query('UPDATE products SET current_stock=$1, updated_at=now() WHERE id=$2', [next, it.product_id]);
        await client.query(`INSERT INTO inventory_transactions (product_id, txn_type, qty_in, qty_out, prev_stock, new_stock, source, destination, rack_id, shelf_id, ref_type, user_id, remarks)
          VALUES ($1,'audit',$2,$3,$4,$5,'Physical stock audit','Adjustment',$6,$7,'audit',$8,$9)`,
          [it.product_id, diff > 0 ? diff : 0, diff < 0 ? -diff : 0, prev, next, it.rack_id || null, it.shelf_id || null, req.user.id, remarks || 'Stock count correction']);
        results.push({ product_id: it.product_id, book, counted, diff });
      }
    });
    await audit(req, 'stock_audit', 'inventory', null, { items: results.length });
    res.json({ ok: true, results });
  } catch (e) { next(e); }
});

/* ================= SUMMARY ================= */
router.get('/inventory/summary', authRequired, async (req, res, next) => {
  try {
    const r = (await q(`SELECT COUNT(*)::int AS products,
        COALESCE(SUM(current_stock),0) AS total_units,
        COALESCE(SUM(current_stock * COALESCE(avg_cost,0)),0) AS stock_value_cost,
        COALESCE(SUM(current_stock * COALESCE(selling_price,0)),0) AS stock_value_retail,
        COUNT(*) FILTER (WHERE current_stock <= min_stock AND current_stock > 0)::int AS low_stock,
        COUNT(*) FILTER (WHERE current_stock <= 0)::int AS out_of_stock
      FROM products WHERE deleted_at IS NULL`)).rows[0];
    res.json(r);
  } catch (e) { next(e); }
});

export default router;
