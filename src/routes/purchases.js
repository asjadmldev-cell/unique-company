import express from 'express';
import { q, tx } from '../db.js';
import { authRequired, requirePerm, audit } from '../auth.js';
import { num, money, todayISO, nextDocNo, stockMove, accountEntry, notify } from '../helpers.js';

const router = express.Router();

/* ============ SUPPLIERS ============ */
router.get('/suppliers', authRequired, requirePerm('purchases.view', 'suppliers.manage'), async (req, res, next) => {
  try {
    const { search } = req.query;
    const params = [];
    let where = 'deleted_at IS NULL';
    if (search) { params.push(`%${search}%`); where += ` AND (name ILIKE $1 OR phone ILIKE $1 OR gstin ILIKE $1)`; }
    const rows = (await q(`SELECT s.*,
        COALESCE((SELECT SUM(total) FROM purchase_orders po WHERE po.supplier_id=s.id AND po.status NOT IN ('draft','cancelled')),0) AS total_purchased,
        COALESCE((SELECT SUM(total) FROM purchase_orders po WHERE po.supplier_id=s.id AND po.status NOT IN ('draft','cancelled')),0)
          - COALESCE((SELECT SUM(amount) FROM payments p WHERE p.party_type='supplier' AND p.party_id=s.id AND p.type IN ('supplier_payment','purchase')),0) + s.opening_balance AS outstanding
      FROM suppliers s WHERE ${where} ORDER BY s.name`, params)).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

router.post('/suppliers', authRequired, requirePerm('suppliers.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Supplier name is required' });
    const r = await q(`INSERT INTO suppliers (name, contact_person, phone, email, address, gstin, opening_balance)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [b.name, b.contact_person || null, b.phone || null, b.email || null, b.address || null, b.gstin || null, num(b.opening_balance)]);
    await audit(req, 'create_supplier', 'supplier', r.rows[0].id, { name: b.name });
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});

router.put('/suppliers/:id', authRequired, requirePerm('suppliers.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    await q(`UPDATE suppliers SET name=$1, contact_person=$2, phone=$3, email=$4, address=$5, gstin=$6, opening_balance=$7, updated_at=now() WHERE id=$8`,
      [b.name, b.contact_person || null, b.phone || null, b.email || null, b.address || null, b.gstin || null, num(b.opening_balance), req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.delete('/suppliers/:id', authRequired, requirePerm('suppliers.manage'), async (req, res, next) => {
  try {
    await q('UPDATE suppliers SET deleted_at=now() WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.get('/suppliers/:id/ledger', authRequired, requirePerm('purchases.view'), async (req, res, next) => {
  try {
    const sup = (await q('SELECT * FROM suppliers WHERE id=$1', [req.params.id])).rows[0];
    if (!sup) return res.status(404).json({ error: 'Supplier not found' });
    const orders = (await q(`SELECT id, po_no, date, total, paid, invoice_no, status FROM purchase_orders WHERE supplier_id=$1 AND status NOT IN ('draft','cancelled') ORDER BY date, id`, [req.params.id])).rows;
    const payments = (await q(`SELECT id, payment_no, date, amount, method, notes, type FROM payments WHERE party_type='supplier' AND party_id=$1 ORDER BY date, id`, [req.params.id])).rows;
    let balance = num(sup.opening_balance);
    const entries = [];
    for (const o of orders) entries.push({ date: o.date, kind: 'Purchase', ref: o.po_no, debit: 0, credit: num(o.total), note: o.invoice_no || o.status });
    for (const p of payments) entries.push({ date: p.date, kind: p.type === 'supplier_payment' ? 'Payment' : 'Purchase Payment', ref: p.payment_no || '-', debit: num(p.amount), credit: 0, note: p.method });
    entries.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    let running = num(sup.opening_balance);
    for (const e of entries) { running = money(running + e.credit - e.debit); e.balance = running; }
    res.json({ supplier: sup, opening: num(sup.opening_balance), entries, closing: running });
  } catch (e) { next(e); }
});

/* ============ PURCHASE ORDERS ============ */
router.get('/', authRequired, requirePerm('purchases.view'), async (req, res, next) => {
  try {
    const { status, supplier_id, from, to, search } = req.query;
    const where = ['1=1']; const params = [];
    if (status) { params.push(status); where.push(`po.status=$${params.length}`); }
    if (supplier_id) { params.push(supplier_id); where.push(`po.supplier_id=$${params.length}`); }
    if (from) { params.push(from); where.push(`po.date >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`po.date <= $${params.length}::date`); }
    if (search) { params.push(`%${search}%`); where.push(`(po.po_no ILIKE $${params.length} OR po.invoice_no ILIKE $${params.length} OR s.name ILIKE $${params.length})`); }
    const rows = (await q(`SELECT po.*, s.name AS supplier_name,
        (SELECT COUNT(*)::int FROM purchase_items pi WHERE pi.purchase_order_id=po.id) AS item_count
      FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id
      WHERE ${where.join(' AND ')} ORDER BY po.id DESC LIMIT 500`, params)).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

router.get('/:id', authRequired, requirePerm('purchases.view'), async (req, res, next) => {
  try {
    const po = (await q(`SELECT po.*, s.name AS supplier_name, s.phone AS supplier_phone, s.gstin AS supplier_gstin, s.address AS supplier_address
      FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id WHERE po.id=$1`, [req.params.id])).rows[0];
    if (!po) return res.status(404).json({ error: 'Purchase order not found' });
    const items = (await q(`SELECT pi.*, p.name AS product_name, p.sku, p.unit, p.current_stock
      FROM purchase_items pi JOIN products p ON p.id=pi.product_id WHERE pi.purchase_order_id=$1 ORDER BY pi.id`, [req.params.id])).rows;
    const receipts = (await q('SELECT * FROM purchase_receipts WHERE purchase_order_id=$1 ORDER BY id', [req.params.id])).rows;
    const payments = (await q(`SELECT * FROM payments WHERE ref_type='purchase' AND ref_id=$1 ORDER BY id`, [req.params.id])).rows;
    res.json({ po, items, receipts, payments });
  } catch (e) { next(e); }
});

/* Create PO (status ordered or draft). Items: [{product_id, qty, rate, discount, gst_percent}] */
router.post('/', authRequired, requirePerm('purchases.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.supplier_id) return res.status(400).json({ error: 'Supplier is required' });
    const items = Array.isArray(b.items) ? b.items.filter(i => i.product_id && num(i.qty) > 0) : [];
    if (!items.length) return res.status(400).json({ error: 'At least one item with quantity is required' });
    const result = await tx(async (client) => {
      const poNo = await nextDocNo(client, 'po_seq', 'PO-', 5);
      let subtotal = 0, taxTotal = 0;
      const lines = items.map((it) => {
        const qty = num(it.qty), rate = num(it.rate), disc = num(it.discount), gst = num(it.gst_percent);
        const base = qty * rate - disc;
        const tax = money(base * gst / 100);
        subtotal += base; taxTotal += tax;
        return { ...it, qty, rate, disc, gst, base: money(base), tax, total: money(base + tax) };
      });
      const total = money(subtotal + taxTotal);
      const status = b.status === 'draft' ? 'draft' : 'ordered';
      const po = (await client.query(`INSERT INTO purchase_orders (po_no, supplier_id, date, status, subtotal, tax, total, invoice_no, due_date, notes, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [poNo, b.supplier_id, b.date || todayISO(), status, money(subtotal), money(taxTotal), total, b.invoice_no || null, b.due_date || null, b.notes || null, req.user.id])).rows[0];
      for (const l of lines) {
        await client.query(`INSERT INTO purchase_items (purchase_order_id, product_id, qty, rate, discount, gst_percent, tax, total)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [po.id, l.product_id, l.qty, l.rate, l.disc, l.gst, l.tax, l.total]);
      }
      return { id: po.id, po_no: poNo };
    });
    await audit(req, 'create_purchase', 'purchase_order', result.id, { po_no: result.po_no });
    res.json(result);
  } catch (e) { next(e); }
});

/* Update a draft/ordered PO (only before any receipt) */
router.put('/:id', authRequired, requirePerm('purchases.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    await tx(async (client) => {
      const po = (await client.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!po) throw new Error('Purchase order not found');
      if (!['draft', 'ordered'].includes(po.status)) throw new Error('Only draft or ordered purchase orders can be edited');
      const rec = (await client.query('SELECT 1 FROM purchase_receipts WHERE purchase_order_id=$1 LIMIT 1', [po.id])).rows[0];
      if (rec) throw new Error('Stock already received — purchase order cannot be edited');
      const items = Array.isArray(b.items) ? b.items.filter(i => i.product_id && num(i.qty) > 0) : [];
      if (!items.length) throw new Error('At least one item required');
      let subtotal = 0, taxTotal = 0;
      const lines = items.map((it) => {
        const qty = num(it.qty), rate = num(it.rate), disc = num(it.discount), gst = num(it.gst_percent);
        const base = qty * rate - disc; const tax = money(base * gst / 100);
        subtotal += base; taxTotal += tax;
        return { ...it, qty, rate, disc, gst, tax, total: money(base + tax) };
      });
      await client.query('DELETE FROM purchase_items WHERE purchase_order_id=$1', [po.id]);
      for (const l of lines) {
        await client.query(`INSERT INTO purchase_items (purchase_order_id, product_id, qty, rate, discount, gst_percent, tax, total)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [po.id, l.product_id, l.qty, l.rate, l.disc, l.gst, l.tax, l.total]);
      }
      await client.query(`UPDATE purchase_orders SET supplier_id=$1, date=$2, status=$3, subtotal=$4, tax=$5, total=$6, invoice_no=$7, due_date=$8, notes=$9, updated_at=now() WHERE id=$10`,
        [b.supplier_id || po.supplier_id, b.date || po.date, b.status === 'draft' ? 'draft' : 'ordered', money(subtotal), money(taxTotal), money(subtotal + taxTotal), b.invoice_no || null, b.due_date || null, b.notes || null, po.id]);
    });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.post('/:id/cancel', authRequired, requirePerm('purchases.manage'), async (req, res, next) => {
  try {
    const rec = (await q('SELECT 1 FROM purchase_receipts WHERE purchase_order_id=$1 LIMIT 1', [req.params.id])).rows[0];
    if (rec) return res.status(400).json({ error: 'Cannot cancel — stock already received' });
    await q(`UPDATE purchase_orders SET status='cancelled', updated_at=now() WHERE id=$1`, [req.params.id]);
    await audit(req, 'cancel_purchase', 'purchase_order', req.params.id, {});
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ============ RECEIVE STOCK ============ */
/* body: { date, notes, items: [{ purchase_item_id, qty, rack_id, shelf_id }] } */
router.post('/:id/receive', authRequired, requirePerm('purchases.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const recvItems = (Array.isArray(b.items) ? b.items : []).filter(i => num(i.qty) > 0);
    if (!recvItems.length) return res.status(400).json({ error: 'Enter received quantity for at least one item' });
    const result = await tx(async (client) => {
      const po = (await client.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!po) throw new Error('Purchase order not found');
      if (['cancelled', 'received'].includes(po.status)) throw new Error(`Purchase order is ${po.status}`);
      const receiptNo = await nextDocNo(client, 'grn_seq', 'GRN-', 5);
      const receipt = (await client.query(`INSERT INTO purchase_receipts (receipt_no, purchase_order_id, supplier_id, date, notes, created_by)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [receiptNo, po.id, po.supplier_id, b.date || todayISO(), b.notes || null, req.user.id])).rows[0];
      let receiptTotal = 0;
      for (const ri of recvItems) {
        const item = (await client.query('SELECT * FROM purchase_items WHERE id=$1 AND purchase_order_id=$2 FOR UPDATE', [ri.purchase_item_id, po.id])).rows[0];
        if (!item) throw new Error('Purchase item not found');
        const pending = money(num(item.qty) - num(item.received_qty));
        const qty = num(ri.qty);
        if (qty > pending + 0.001) throw new Error(`Received qty (${qty}) exceeds pending qty (${pending})`);
        const unitCost = money((num(item.total) / num(item.qty)));
        // Weighted average cost
        const prod = (await client.query('SELECT current_stock, avg_cost, name FROM products WHERE id=$1 FOR UPDATE', [item.product_id])).rows[0];
        const prevStock = num(prod.current_stock), prevCost = num(prod.avg_cost);
        const newStock = prevStock + qty;
        const newAvg = newStock > 0 ? money((prevStock * prevCost + qty * unitCost) / newStock) : unitCost;
        await client.query('UPDATE products SET avg_cost=$1, purchase_price = CASE WHEN purchase_price IS NULL OR purchase_price=0 THEN $2 ELSE purchase_price END, updated_at=now() WHERE id=$3',
          [newAvg, unitCost, item.product_id]);
        await stockMove(client, {
          productId: item.product_id, qtyIn: qty, type: 'purchase', source: `Purchase ${po.po_no}`, destination: ri.rack_id ? 'Rack/Shelf' : 'Unassigned',
          rackId: ri.rack_id || null, shelfId: ri.shelf_id || null, refType: 'purchase', refId: po.id, userId: req.user.id, remarks: `GRN ${receiptNo} @ ${unitCost}`,
        });
        await client.query(`INSERT INTO purchase_receipt_items (receipt_id, purchase_item_id, product_id, qty, rate, rack_id, shelf_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [receipt.id, item.id, item.product_id, qty, unitCost, ri.rack_id || null, ri.shelf_id || null]);
        await client.query('UPDATE purchase_items SET received_qty = received_qty + $1 WHERE id=$2', [qty, item.id]);
        receiptTotal += qty * unitCost;
      }
      await client.query('UPDATE purchase_receipts SET total=$1 WHERE id=$2', [money(receiptTotal), receipt.id]);
      const remaining = (await client.query('SELECT COALESCE(SUM(qty - received_qty),0) AS rem FROM purchase_items WHERE purchase_order_id=$1', [po.id])).rows[0].rem;
      const newStatus = num(remaining) <= 0.001 ? 'received' : 'partial';
      await client.query('UPDATE purchase_orders SET status=$1, updated_at=now() WHERE id=$2', [newStatus, po.id]);
      // Accounting: Inventory debit, Accounts Payable credit
      await accountEntry(client, {
        date: b.date || todayISO(), type: 'purchase', refType: 'purchase', refId: po.id,
        description: `Purchase ${po.po_no} via ${receiptNo}`, userId: req.user.id,
        lines: [{ account: 'Inventory', debit: money(receiptTotal), credit: 0 }, { account: 'Accounts Payable', debit: 0, credit: money(receiptTotal) }],
      });
      return { receipt_id: receipt.id, receipt_no: receiptNo, total: money(receiptTotal), status: newStatus };
    });
    await audit(req, 'receive_purchase', 'purchase_order', req.params.id, { receipt_no: result.receipt_no });
    if (result.status === 'received') notify('Purchase Received', `Purchase ${result.receipt_no} fully received`, 'purchase', 'success', 'purchase', Number(req.params.id));
    res.json(result);
  } catch (e) { next(e); }
});

/* ============ PURCHASE PAYMENTS ============ */
router.post('/:id/payments', authRequired, requirePerm('purchases.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const amount = num(b.amount);
    if (amount <= 0) return res.status(400).json({ error: 'Amount must be positive' });
    const result = await tx(async (client) => {
      const po = (await client.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!po) throw new Error('Purchase order not found');
      const paymentNo = await nextDocNo(client, 'pay_seq', 'PAY-', 5);
      await client.query(`INSERT INTO payments (payment_no, type, ref_type, ref_id, party_type, party_id, amount, method, bank_account_id, date, notes, user_id)
        VALUES ($1,'purchase','purchase',$2,'supplier',$3,$4,$5,$6,$7,$8,$9)`,
        [paymentNo, po.id, po.supplier_id, amount, b.method || 'cash', b.bank_account_id || null, b.date || todayISO(), b.notes || null, req.user.id]);
      await client.query('UPDATE purchase_orders SET paid = paid + $1, updated_at=now() WHERE id=$2', [amount, po.id]);
      if ((b.method || 'cash') === 'bank' && b.bank_account_id) {
        await client.query('UPDATE bank_accounts SET current_balance = current_balance - $1 WHERE id=$2', [amount, b.bank_account_id]);
        await client.query(`INSERT INTO bank_transactions (bank_account_id, date, type, amount, description, source, user_id) VALUES ($1,$2,'payment',$3,$4,$5,$6)`,
          [b.bank_account_id, b.date || todayISO(), amount, `Purchase payment ${paymentNo}`, `purchase:${po.id}`, req.user.id]);
      } else {
        await client.query('UPDATE cash_accounts SET current_balance = current_balance - $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [amount]);
      }
      await accountEntry(client, {
        date: b.date || todayISO(), type: 'purchase_payment', refType: 'purchase', refId: po.id,
        description: `Payment to supplier for ${po.po_no}`, userId: req.user.id,
        lines: [{ account: 'Accounts Payable', debit: amount, credit: 0 }, { account: b.method === 'bank' ? 'Bank' : 'Cash', debit: 0, credit: amount }],
      });
      return { payment_no: paymentNo };
    });
    await audit(req, 'purchase_payment', 'purchase_order', req.params.id, { amount });
    res.json(result);
  } catch (e) { next(e); }
});

export default router;
