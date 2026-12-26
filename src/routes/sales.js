import express from 'express';
import {locationId} from '../warehouse-service.js';
import { q, tx } from '../db.js';
import { authRequired, requirePerm, audit } from '../auth.js';
import { num, money, todayISO, nextDocNo, stockMove, deductStockFromLocations, accountEntry } from '../helpers.js';

import { saveCustomer, bad } from '../customer-service.js';
import { enqueue } from '../whatsapp.js';
import {receiptDate} from '../receipt-date.js';
const router = express.Router();

// Minimal customer directory needed to select a customer during billing.
router.get('/billing-customers',authRequired,requirePerm('pos.billing'),async(req,res,next)=>{try{
 const rows=(await q('SELECT id,name,mobile FROM customers WHERE deleted_at IS NULL ORDER BY name LIMIT 1000')).rows;res.json({rows});
}catch(e){next(e);}});

/* ============ CUSTOMERS ============ */
router.get('/customers', authRequired, requirePerm('customers.view'), async (req, res, next) => {
  try {
    const { search } = req.query;
    const params = [];
    let where = 'deleted_at IS NULL';
    if (search) { params.push(`%${search}%`); where += ` AND (name ILIKE $1 OR mobile ILIKE $1 OR email ILIKE $1)`; }
    const rows = (await q(`SELECT c.*,
        (SELECT count(*)::int FROM customer_children ch WHERE ch.customer_id=c.id) AS children_count,
        COALESCE((SELECT SUM(total) FROM sales_invoices si WHERE si.customer_id=c.id AND si.status NOT IN ('cancelled','returned')),0) AS total_sales,
        COALESCE((SELECT SUM(balance) FROM sales_invoices si WHERE si.customer_id=c.id AND si.status IN ('credit','partial')),0) AS outstanding
      FROM customers c WHERE ${where} ORDER BY c.name LIMIT 500`, params)).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

router.post('/customers', authRequired, requirePerm('customers.manage','pos.billing'), async (req, res, next) => {
  try {
    const customer=await tx(async c=>{const customer=await saveCustomer(c,req.body);await enqueue(c,{customer,kind:'welcome',key:`welcome:${customer.id}`,userId:req.user.id});return customer;});
    res.json(customer);
  } catch (e) { next(e); }
});

router.put('/customers/:id', authRequired, requirePerm('customers.manage'), async (req, res, next) => {
  try {
    const customer=await tx(async c=>{const customer=await saveCustomer(c,req.body,Number(req.params.id));if(!customer.whatsapp_opt_in)await c.query("UPDATE whatsapp_outbox SET status='cancelled',updated_at=now() WHERE customer_id=$1 AND status IN ('queued','opened')",[customer.id]);return customer;});
    res.json(customer);
  } catch (e) { next(e); }
});

router.delete('/customers/:id', authRequired, requirePerm('customers.manage'), async (req, res, next) => {
  try {
    await q('UPDATE customers SET deleted_at=now() WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.get('/customers/:id/history', authRequired, requirePerm('invoices.view'), async (req, res, next) => {
  try {
    const rows = (await q(`SELECT id, invoice_no, date, total, paid, balance, status, payment_mode FROM sales_invoices WHERE customer_id=$1 ORDER BY date DESC LIMIT 100`, [req.params.id])).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

/* ============ INVOICES (POS) ============ */
router.get('/invoices', authRequired, requirePerm('invoices.view'), async (req, res, next) => {
  try {
    const { from, to, status, search, customer_id, mine } = req.query;
    const where = ['1=1']; const params = [];
    if (from) { params.push(from); where.push(`si.date >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`si.date < ($${params.length}::date + 1)`); }
    if (status) { params.push(status); where.push(`si.status=$${params.length}`); }
    if (customer_id) { params.push(customer_id); where.push(`si.customer_id=$${params.length}`); }
    if (mine === '1' && req.user.role !== 'admin') { params.push(req.user.id); where.push(`si.created_by=$${params.length}`); }
    if (search) { params.push(`%${search}%`); where.push(`(si.invoice_no ILIKE $${params.length} OR c.name ILIKE $${params.length} OR c.mobile ILIKE $${params.length})`); }
    const rows = (await q(`SELECT si.id, si.invoice_no, si.date, si.total, si.paid, si.balance, si.status, si.payment_mode,
        c.name AS customer_name, c.mobile AS customer_mobile, u.name AS employee_name
      FROM sales_invoices si LEFT JOIN customers c ON c.id=si.customer_id LEFT JOIN users u ON u.id=si.created_by
      WHERE ${where.join(' AND ')} ORDER BY si.id DESC LIMIT 500`, params)).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

router.get('/invoices/:id', authRequired, requirePerm('invoices.view'), async (req, res, next) => {
  try {
    const inv = (await q(`SELECT si.*, c.name AS customer_name, c.mobile AS customer_mobile, c.address AS customer_address, u.name AS employee_name
      FROM sales_invoices si LEFT JOIN customers c ON c.id=si.customer_id LEFT JOIN users u ON u.id=si.created_by WHERE si.id=$1`, [req.params.id])).rows[0];
    if (!inv) return res.status(404).json({ error: 'Invoice not found' });
    const items = (await q('SELECT * FROM sales_invoice_items WHERE invoice_id=$1 ORDER BY id', [req.params.id])).rows;
    const payments = (await q("SELECT * FROM payments WHERE ref_type='invoice' AND ref_id=$1 ORDER BY id", [req.params.id])).rows;
    const returns = (await q('SELECT * FROM sales_returns WHERE invoice_id=$1 ORDER BY id', [req.params.id])).rows;
    const settings = (await q("SELECT key, value FROM business_settings WHERE key IN ('business_name','business_address','business_phone','business_gstin','invoice_footer')")).rows;
    res.json({ invoice: inv, items, payments, returns, settings: Object.fromEntries(settings.map(s => [s.key, s.value])) });
  } catch (e) { next(e); }
});

/* Create invoice. body: {customer_id, items:[{product_id, qty, price, discount}], payments:[{method, amount, bank_account_id}], notes, status} */
router.post('/invoices', authRequired, requirePerm('pos.billing'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const billingDate=receiptDate(b.invoice_date);
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) return res.status(400).json({ error: 'Add at least one item to the bill' });
    if (items.some(i => !i || !Number.isInteger(Number(i.product_id)) || Number(i.product_id) <= 0 || !Number.isFinite(num(i.qty)) || num(i.qty) <= 0 ||
      !Number.isFinite(num(i.discount)) || num(i.discount) < 0 || (i.price != null && (!Number.isFinite(num(i.price)) || num(i.price) <= 0)))) {
      return res.status(400).json({ error: 'Every item needs a valid product, positive quantity and price, and non-negative discount' });
    }
    const pays = Array.isArray(b.payments) ? b.payments : [];
    if (pays.some(p => !p || !Number.isFinite(num(p.amount)) || num(p.amount) <= 0 || !['cash', 'bank', 'upi', 'card'].includes(p.method || 'cash'))) {
      return res.status(400).json({ error: 'Every payment needs a valid method and positive amount' });
    }
    for(const payment of pays){
      payment.method=payment.method||'cash';
      payment.transaction_id=String(payment.transaction_id||'').trim();
      if(payment.transaction_id.length>120)throw bad('Transaction ID must be 120 characters or fewer');
      if(payment.method==='upi'&&!payment.transaction_id)throw bad('Enter the UPI transaction ID after verifying payment');
    }
    const result = await tx(async (client) => {
      const warehouseId=locationId(b.warehouse_id);
      if(warehouseId&&!(await client.query('SELECT id FROM warehouses WHERE id=$1 AND is_active',[warehouseId])).rowCount)throw bad('Choose an active dispatch godown');
      for(const payment of pays){if(payment.bank_account_id && !(await client.query('SELECT 1 FROM bank_accounts WHERE id=$1 AND is_active',[payment.bank_account_id])).rowCount)throw bad('Choose a valid bank account');}

      if(b.customer){
        if(b.customer_id)throw bad('Choose an existing customer or enter a new customer, not both');
        if(!b.customer.mobile)throw bad('Enter the customer mobile number');
        const customer=await saveCustomer(client,b.customer);
        b.customer_id=customer.id;
        await enqueue(client,{customer,kind:'welcome',key:`welcome:${customer.id}`,userId:req.user.id});
      }
      if (b.customer_id && !(await client.query('SELECT 1 FROM customers WHERE id=$1 AND deleted_at IS NULL',[b.customer_id])).rowCount) throw bad('Choose an existing customer');
      const invoiceNo = await nextDocNo(client, 'invoice_seq', await getPref(client, 'invoice_prefix', 'INV-'), 5);
      let subtotal = 0, discountTotal = 0, taxTotal = 0, costTotal = 0;
      const lines = [];
      for (const it of items) {
        const p = (await client.query("SELECT id, name, sku, description, image_url, selling_price, gst_percent, avg_cost, current_stock FROM products WHERE id=$1 AND deleted_at IS NULL AND status='active' FOR UPDATE", [it.product_id])).rows[0];
        if (!p) throw Object.assign(new Error(`Product ${it.product_id} is unavailable or awaiting verification`), { status: 400 });
        const qty = num(it.qty);
        const price = num(it.price ?? p.selling_price);
        if (price <= 0) throw Object.assign(new Error(`Selling price not set for ${p.name} — set prices first`), { status: 400 });
        const disc = num(it.discount);
        const gst = num(p.gst_percent);
        const lineBase = qty * price - disc;
        if (lineBase < 0) throw Object.assign(new Error(`Discount exceeds the line total for ${p.name}`), { status: 400 });
        const lineTax = money(lineBase * gst / 100);
        subtotal += qty * price; discountTotal += disc; taxTotal += lineTax; costTotal += qty * num(p.avg_cost);
        lines.push({ product: p, qty, price, disc, gst, tax: lineTax, total: money(lineBase + lineTax) });
      }
      subtotal = money(subtotal); discountTotal = money(discountTotal); taxTotal = money(taxTotal);
      const total = money(subtotal - discountTotal + taxTotal);
      const paidAmt = money(pays.reduce((s, p) => s + num(p.amount), 0));
      if (paidAmt > total + 0.01) throw Object.assign(new Error(`Total payments (${paidAmt}) exceed bill total (${total})`), { status: 400 });
      const balance = money(total - paidAmt);
      if (balance > 0.01 && !b.customer_id) throw Object.assign(new Error('Select a customer for a credit sale'), { status: 400 });
      const status = balance <= 0.01 ? 'paid' : paidAmt > 0 ? 'partial' : 'credit';
      const inv = (await client.query(`INSERT INTO sales_invoices (invoice_no, customer_id, employee_id, subtotal, discount, taxable, tax, total, paid, balance, payment_mode, status, notes, created_by, date)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [invoiceNo, b.customer_id || null, req.user.id, subtotal, discountTotal, money(subtotal - discountTotal), taxTotal, total, paidAmt, balance,
         pays.length === 1 ? pays[0].method : pays.length ? 'split' : 'credit', status, b.notes || null, req.user.id,billingDate.instant])).rows[0];

      for (const l of lines) {
        await client.query(`INSERT INTO sales_invoice_items (invoice_id, product_id, product_name, sku, qty, price, cost, discount, gst_percent, tax, total, image_url, item_description)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [inv.id, l.product.id, l.product.name, l.product.sku, l.qty, l.price, money(num(l.product.avg_cost)), l.disc, l.gst, l.tax, l.total, l.product.image_url||'',l.product.description||'']);
        // 1) pull qty out of rack/shelf locations
        const moved = await deductStockFromLocations(client, l.product.id, l.qty, req.user.id, 'sale', inv.id,warehouseId);
        // 2) decrement product total stock and write ledger rows (one per location touched)
        const cur = (await client.query('SELECT current_stock, min_stock, name FROM products WHERE id=$1 FOR UPDATE', [l.product.id])).rows[0];
        const prev = num(cur.current_stock);
        const next = money(prev - l.qty);
        if (next < -0.0001) throw new Error(`Insufficient stock for ${l.product.name} (available ${prev}, required ${l.qty})`);
        await client.query('UPDATE products SET current_stock=$1, updated_at=now() WHERE id=$2', [next, l.product.id]);
        let running = prev;
        const parts = [...moved];
        const unassigned = money(l.qty - moved.reduce((sum, part) => sum + part.qty, 0));
        if (unassigned > 0) parts.push({ rackId: null, shelfId: null, qty: unassigned });
        for (const m of parts) {
          const before = running; running = money(running - m.qty);
          await client.query(`INSERT INTO inventory_transactions (product_id, txn_type, qty_in, qty_out, prev_stock, new_stock, source, destination, rack_id, shelf_id, ref_type, ref_id, user_id, remarks)
            VALUES ($1,'sale',0,$2,$3,$4,'Store shelf','Customer',$5,$6,'invoice',$7,$8,$9)`,
            [l.product.id, m.qty, before, running, m.rackId || null, m.shelfId || null, inv.id, req.user.id, `Invoice ${invoiceNo}`]);
        }
        if (next <= num(cur.min_stock)) {
          await client.query(`INSERT INTO notifications (type, title, message, severity, ref_type, ref_id) VALUES ($1,$2,$3,$4,'product',$5)`,
            [next <= 0 ? 'out_of_stock' : 'low_stock', next <= 0 ? 'Out of Stock' : 'Low Stock',
             `${cur.name} is ${next <= 0 ? 'out of stock' : `low on stock (${next} left, minimum ${cur.min_stock})`}`,
             next <= 0 ? 'danger' : 'warning', l.product.id]);
        }
      }

      if(warehouseId)await client.query('UPDATE sales_invoices SET warehouse_id=$1 WHERE id=$2',[warehouseId,inv.id]);
      // Payments + cash/bank movement
      for (const p of pays) {
        const amt = money(p.amount);
        const method = p.method || 'cash';
        const payNo = await nextDocNo(client, 'payment_seq', 'RCP-', 5);
        await client.query(`INSERT INTO payments (payment_no, type, ref_type, ref_id, party_type, party_id, amount, method, bank_account_id, date, notes, user_id, transaction_id)
          VALUES ($1,'sale','invoice',$2,'customer',$3,$4,$5,$6,$9,$7,$8,$10)`,
          [payNo, inv.id, b.customer_id || null, amt, method, p.bank_account_id || null, `Invoice ${invoiceNo}`, req.user.id,billingDate.day,p.transaction_id||null]);
        if (['bank','card'].includes(method) && p.bank_account_id) {
          await client.query('UPDATE bank_accounts SET current_balance = current_balance + $1 WHERE id=$2', [amt, p.bank_account_id]);
        } else if (method === 'upi' && p.bank_account_id) {
          await client.query('UPDATE bank_accounts SET current_balance = current_balance + $1 WHERE id=$2', [amt, p.bank_account_id]);
        } else if (method === 'cash') {
          await client.query('UPDATE cash_accounts SET current_balance = current_balance + $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [amt]);
        }
      }

      // Accounting: sale
      const taxPayable = money(taxTotal);
      const revenue = money(total - taxPayable);
      const cashPart = money(pays.filter(p => !['bank', 'upi', 'card'].includes(p.method || 'cash')).reduce((s, p) => s + num(p.amount), 0));
      const bankPart = money(pays.filter(p => ['bank', 'upi', 'card'].includes(p.method) && p.bank_account_id).reduce((s, p) => s + num(p.amount), 0));
      const digitalPending=money(pays.filter(p=>['bank','upi','card'].includes(p.method)&&!p.bank_account_id).reduce((s,p)=>s+num(p.amount),0));
      const entryLines = [];
      if (cashPart > 0) entryLines.push({ account: 'Cash', debit: cashPart, credit: 0 });
      if (bankPart > 0) entryLines.push({ account: 'Bank', debit: bankPart, credit: 0 });
      if(digitalPending>0)entryLines.push({account:'Digital payments clearing',debit:digitalPending,credit:0});
      if (balance > 0) entryLines.push({ account: 'Accounts Receivable', debit: balance, credit: 0 });
      entryLines.push({ account: 'Sales Revenue', debit: 0, credit: revenue });
      if (taxPayable > 0) entryLines.push({ account: 'GST Payable', debit: 0, credit: taxPayable });
      await accountEntry(client, { date:billingDate.day, type: 'sale', refType: 'invoice', refId: inv.id, description: `Invoice ${invoiceNo}`, userId: req.user.id, lines: entryLines });
      if (costTotal > 0) {
        await accountEntry(client, {
          date:billingDate.day, type: 'cogs', refType: 'invoice', refId: inv.id, description: `Cost of goods sold — ${invoiceNo}`, userId: req.user.id,
          lines: [{ account: 'Cost of Goods Sold', debit: money(costTotal), credit: 0 }, { account: 'Inventory', debit: 0, credit: money(costTotal) }],
        });
      }
      return { id: inv.id, invoice_no: invoiceNo, total, paid: paidAmt, balance, status, customer_id:b.customer_id||null, date:billingDate.instant };
    });
    await audit(req, 'create_invoice', 'invoice', result.id, { invoice_no: result.invoice_no, total: result.total, invoice_date:billingDate.day });
    res.json(result);
  } catch (e) { next(e); }
});

async function getPref(client, key, fallback) {
  const r = await client.query('SELECT value FROM business_settings WHERE key=$1', [key]);
  return r.rows[0]?.value || fallback;
}

/* Cancel an invoice (restores stock, reverses payments) */
router.post('/invoices/:id/cancel', authRequired, requirePerm('invoices.view'), async (req, res, next) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can cancel invoices' });
    const result = await tx(async (client) => {
      const inv = (await client.query('SELECT * FROM sales_invoices WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!inv) throw new Error('Invoice not found');
      if (inv.status === 'cancelled') throw new Error('Invoice already cancelled');
      if ((await client.query("SELECT 1 FROM sales_returns WHERE invoice_id=$1 LIMIT 1", [inv.id])).rows[0]) throw new Error('Invoice has returns — cannot cancel');
      const items = (await client.query('SELECT * FROM sales_invoice_items WHERE invoice_id=$1', [inv.id])).rows;
      for (const it of items) {
        if (!it.product_id) continue;
        await stockMove(client, { productId: it.product_id, qtyIn: num(it.qty), type: 'sale_cancel', source: 'Cancelled invoice', destination: 'Store', refType: 'invoice_cancel', refId: inv.id, userId: req.user.id, remarks: `Cancelled ${inv.invoice_no}` });
      }
      const pays = (await client.query("SELECT * FROM payments WHERE ref_type='invoice' AND ref_id=$1", [inv.id])).rows;
      for (const p of pays) {
        if (['bank','upi','card'].includes(p.method) && p.bank_account_id) {
          await client.query('UPDATE bank_accounts SET current_balance = current_balance - $1 WHERE id=$2', [num(p.amount), p.bank_account_id]);
        } else if(p.method==='cash') {
          await client.query('UPDATE cash_accounts SET current_balance = current_balance - $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [num(p.amount)]);
        }
      }
      await client.query("UPDATE sales_invoices SET status='cancelled', paid=0, balance=0, updated_at=now() WHERE id=$1", [inv.id]);
      await accountEntry(client, {
        type: 'invoice_cancel', refType: 'invoice', refId: inv.id, description: `Cancel invoice ${inv.invoice_no}`, userId: req.user.id,
        lines: [{ account: 'Sales Revenue', debit: money(inv.total), credit: 0 }, { account: 'Cash/Bank Receivable', debit: 0, credit: money(inv.total) }],
      });
      return { invoice_no: inv.invoice_no, refunded: money(pays.reduce((s, p) => s + num(p.amount), 0)) };
    });
    await audit(req, 'cancel_invoice', 'invoice', req.params.id, {});
    res.json({ ok: true, ...result });
  } catch (e) { next(e); }
});

/* ============ RETURNS / CREDIT NOTES ============ */
/* body: { items: [{invoice_item_id, qty}], refund_mode, reason } */
router.post('/invoices/:id/return', authRequired, requirePerm('pos.billing'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const retItems = (Array.isArray(b.items) ? b.items : []).filter(i => num(i.qty) > 0);
    if (!retItems.length) return res.status(400).json({ error: 'Select items and quantity to return' });
    const result = await tx(async (client) => {
      const inv = (await client.query('SELECT * FROM sales_invoices WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!inv) throw new Error('Invoice not found');
      if (inv.status === 'cancelled') throw new Error('Cannot return against a cancelled invoice');
      const creditNo = await nextDocNo(client, 'credit_seq', 'CRN-', 5);
      const ret = (await client.query(`INSERT INTO sales_returns (return_no, invoice_id, refund_mode, reason, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [creditNo, inv.id, b.refund_mode || 'cash', b.reason || null, req.user.id])).rows[0];
      let total = 0;
      for (const ri of retItems) {
        const item = (await client.query('SELECT * FROM sales_invoice_items WHERE id=$1 AND invoice_id=$2', [ri.invoice_item_id, inv.id])).rows[0];
        if (!item) throw new Error('Invoice item not found');
        const returnedAlready = num((await client.query('SELECT COALESCE(SUM(qty),0) AS q FROM sales_return_items WHERE invoice_item_id=$1', [item.id])).rows[0].q);
        const maxQty = num(item.qty) - returnedAlready;
        const qty = num(ri.qty);
        if (qty > maxQty + 0.001) throw new Error(`Return qty exceeds remaining for ${item.product_name} (max ${maxQty})`);
        const lineTotal = money(qty * num(item.price));
        const tax = money(num(item.tax) / num(item.qty) * qty);
        total += lineTotal + tax;
        await client.query(`INSERT INTO sales_return_items (return_id, invoice_item_id, product_id, qty, price, tax, total) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [ret.id, item.id, item.product_id, qty, item.price, tax, money(lineTotal + tax)]);
        if (item.product_id) {
          await stockMove(client, { productId: item.product_id, qtyIn: qty, type: 'sales_return', source: 'Customer', destination: 'Store', refType: 'sales_return', refId: ret.id, userId: req.user.id, remarks: `Credit note ${creditNo}` });
        }
      }
      total = money(total);
      await client.query('UPDATE sales_returns SET total=$1 WHERE id=$2', [total, ret.id]);
      if ((b.refund_mode || 'cash') === 'cash') {
        await client.query('UPDATE cash_accounts SET current_balance = current_balance - $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [total]);
      }
      await client.query(`INSERT INTO payments (payment_no, type, ref_type, ref_id, party_type, party_id, amount, method, date, notes, user_id)
        VALUES ($1,'refund','sales_return',$2,'customer',$3,$4,$5,CURRENT_DATE,$6,$7)`,
        [creditNo, ret.id, inv.customer_id, total, b.refund_mode || 'cash', `Refund for ${inv.invoice_no}`, req.user.id]);
      await accountEntry(client, {
        type: 'sales_return', refType: 'sales_return', refId: ret.id, description: `Credit note ${creditNo} for ${inv.invoice_no}`, userId: req.user.id,
        lines: [{ account: 'Sales Revenue', debit: total, credit: 0 }, { account: b.refund_mode === 'credit' ? 'Customer Credit' : 'Cash', debit: 0, credit: total }],
      });
      const fullyReturned = (await client.query(`SELECT COALESCE(SUM(ri.qty * ii.price),0) AS returned FROM sales_return_items ri JOIN sales_invoice_items ii ON ii.id=ri.invoice_item_id WHERE ii.invoice_id=$1`, [inv.id])).rows[0].returned;
      if (num(fullyReturned) >= num(inv.total) - 0.01) {
        await client.query("UPDATE sales_invoices SET status='returned', updated_at=now() WHERE id=$1", [inv.id]);
      }
      return { return_id: ret.id, credit_note_no: creditNo, total };
    });
    await audit(req, 'sales_return', 'invoice', req.params.id, { total: result.total });
    res.json(result);
  } catch (e) { next(e); }
});

/* ============ CUSTOMER RECEIPTS (collect credit dues) ============ */
router.post('/customers/:id/receipts', authRequired, requirePerm('pos.billing'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const amount = num(b.amount);
    if (amount <= 0) return res.status(400).json({ error: 'Amount must be positive' });
    const result = await tx(async (client) => {
      const receiptNo = await nextDocNo(client, 'cust_receipt_seq', 'CR-', 5);
      await client.query(`INSERT INTO payments (payment_no, type, ref_type, party_type, party_id, amount, method, bank_account_id, date, notes, user_id)
        VALUES ($1,'customer_receipt','customer',$2,$3,$4,$5,$6,$7,$8,$9)`,
        [receiptNo, Number(req.params.id), req.params.id, amount, b.method || 'cash', b.bank_account_id || null, b.date || todayISO(), b.notes || null, req.user.id]);
      if ((b.method || 'cash') === 'bank' && b.bank_account_id) {
        await client.query('UPDATE bank_accounts SET current_balance = current_balance + $1 WHERE id=$2', [amount, b.bank_account_id]);
      } else {
        await client.query('UPDATE cash_accounts SET current_balance = current_balance + $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [amount]);
      }
      if (b.invoice_id) {
        await client.query(`UPDATE sales_invoices SET paid = paid + $1, balance = GREATEST(balance - $1, 0), status = CASE WHEN balance - $1 <= 0.01 THEN 'paid' ELSE status END, updated_at=now() WHERE id=$2`, [amount, b.invoice_id]);
      }
      await accountEntry(client, {
        type: 'customer_receipt', refType: 'customer', refId: Number(req.params.id), description: `Receipt ${receiptNo}`, userId: req.user.id,
        lines: [{ account: b.method === 'bank' ? 'Bank' : 'Cash', debit: amount, credit: 0 }, { account: 'Accounts Receivable', debit: 0, credit: amount }],
      });
      return { receipt_no: receiptNo };
    });
    res.json(result);
  } catch (e) { next(e); }
});

export default router;
