import express from 'express';
import { q, tx } from '../db.js';
import { authRequired, requirePerm, audit } from '../auth.js';
import { num, money, nextDocNo, todayISO } from '../helpers.js';

const router = express.Router();

/* ============ CASH ACCOUNTS ============ */
router.get('/cash', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const rows = (await q('SELECT * FROM cash_accounts WHERE is_active=true ORDER BY id')).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

/* ============ BANK ACCOUNTS ============ */
router.get('/bank-accounts', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const rows = (await q('SELECT * FROM bank_accounts WHERE is_active=true ORDER BY id')).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

router.post('/bank-accounts', authRequired, requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Bank name is required' });
    const open = money(num(b.opening_balance));
    const r = await q(`INSERT INTO bank_accounts (name, account_no, ifsc, branch, opening_balance, current_balance) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [b.name, b.account_no || null, b.ifsc || null, b.branch || null, open, open]);
    await audit(req, 'create_bank_account', 'bank_account', r.rows[0].id, {});
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});

router.get('/bank-accounts/:id/transactions', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const rows = (await q('SELECT * FROM bank_transactions WHERE bank_account_id=$1 ORDER BY date DESC, id DESC LIMIT 500', [req.params.id])).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

/* Manual bank deposit / withdrawal */
router.post('/bank-accounts/:id/transactions', authRequired, requirePerm('expenses.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const amount = money(num(b.amount));
    if (amount <= 0) return res.status(400).json({ error: 'Amount must be positive' });
    const type = b.type === 'withdrawal' ? 'withdrawal' : 'deposit';
    const result = await tx(async (client) => {
      const acc = (await client.query('SELECT * FROM bank_accounts WHERE id=$1 FOR UPDATE', [req.params.id])).rows[0];
      if (!acc) throw new Error('Bank account not found');
      const delta = type === 'deposit' ? amount : -amount;
      await client.query('UPDATE bank_accounts SET current_balance = current_balance + $1 WHERE id=$2', [delta, acc.id]);
      await client.query(`INSERT INTO bank_transactions (bank_account_id, type, amount, description, source, user_id) VALUES ($1,$2,$3,$4,'manual',$5)`,
        [acc.id, type, amount, b.description || null, req.user.id]);
      // opening-cash style funding comes from cash: withdrawal moves cash down, deposit moves cash up? Keep simple: deposit from cash, withdrawal to cash.
      if (!b.skip_cash) {
        if (type === 'deposit') {
          await client.query('UPDATE cash_accounts SET current_balance = current_balance - $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [amount]);
        } else {
          await client.query('UPDATE cash_accounts SET current_balance = current_balance + $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [amount]);
        }
        await client.query(`INSERT INTO payments (payment_no, type, ref_type, ref_id, amount, method, bank_account_id, date, notes, user_id)
          VALUES ($1,'bank_transfer','bank_account',$2,$3,$4,$5,CURRENT_DATE,$6,$7)`,
          [await nextDocNo(client, 'payment_seq', 'TRF-', 5), acc.id, amount, type, acc.id, b.description || `Bank ${type}`, req.user.id]);
      }
      return { ok: true };
    });
    await audit(req, `bank_${type}`, 'bank_account', req.params.id, { amount });
    res.json(result);
  } catch (e) { next(e); }
});

/* ============ CASH BOOK (all cash movements from payments) ============ */
router.get('/cash-book', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const where = ["p.method='cash'"]; const params = [];
    if (from) { params.push(from); where.push(`p.date >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`p.date < ($${params.length}::date + 1)`); }
    const rows = (await q(`SELECT p.id, p.payment_no, p.type, p.ref_type, p.ref_id, p.party_type, p.party_id, p.amount, p.date, p.notes,
        CASE WHEN p.type IN ('expense','refund','purchase','supplier_payment','bank_transfer') THEN 'out' ELSE 'in' END AS direction
      FROM payments p WHERE ${where.join(' AND ')} ORDER BY p.date DESC, p.id DESC LIMIT 1000`, params)).rows;
    const totals = rows.reduce((acc, r) => { acc[r.direction === 'in' ? 'cash_in' : 'cash_out'] = money(acc[r.direction === 'in' ? 'cash_in' : 'cash_out'] + num(r.amount)); return acc; }, { cash_in: 0, cash_out: 0 });
    totals.net = money(totals.cash_in - totals.cash_out);
    res.json({ rows, totals });
  } catch (e) { next(e); }
});

/* ============ EXPENSES ============ */
router.get('/expenses', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const { from, to, category } = req.query;
    const where = ['1=1']; const params = [];
    if (from) { params.push(from); where.push(`date >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`date < ($${params.length}::date + 1)`); }
    if (category) { params.push(category); where.push(`category=$${params.length}`); }
    const rows = (await q(`SELECT e.*, u.name AS created_by_name FROM expenses e LEFT JOIN users u ON u.id=e.created_by WHERE ${where.join(' AND ')} ORDER BY date DESC, id DESC LIMIT 500`, params)).rows;
    res.json({ rows, total: money(rows.reduce((s, r) => s + num(r.amount), 0)) });
  } catch (e) { next(e); }
});

router.post('/expenses', authRequired, requirePerm('expenses.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const amount = money(num(b.amount));
    if (amount <= 0) return res.status(400).json({ error: 'Amount must be positive' });
    const method = b.payment_method || 'cash';
    const result = await tx(async (client) => {
      const r = (await client.query(`INSERT INTO expenses (date, category, description, amount, payment_method, bank_account_id, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [b.date || todayISO(), b.category || 'Miscellaneous', b.description || null, amount, method, b.bank_account_id || null, req.user.id])).rows[0];
      await client.query(`INSERT INTO payments (payment_no, type, ref_type, ref_id, amount, method, bank_account_id, date, notes, user_id)
        VALUES ($1,'expense','expense',$2,$3,$4,$5,$6,$7,$8)`,
        [await nextDocNo(client, 'payment_seq', 'EXP-', 5), r.id, amount, method, b.bank_account_id || null, b.date || todayISO(), b.description || null, req.user.id]);
      if (method === 'bank' && b.bank_account_id) {
        await client.query('UPDATE bank_accounts SET current_balance = current_balance - $1 WHERE id=$2', [amount, b.bank_account_id]);
        await client.query(`INSERT INTO bank_transactions (bank_account_id, type, amount, description, source, user_id) VALUES ($1,'payment',$2,$3,'expense',$4)`,
          [b.bank_account_id, amount, b.description || 'Expense', req.user.id]);
      } else {
        await client.query('UPDATE cash_accounts SET current_balance = current_balance - $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [amount]);
      }
      await client.query(`INSERT INTO accounting_entries (type, ref_type, ref_id, description, created_by) VALUES ('expense','expense',$1,$2,$3) RETURNING id`, [r.id, `Expense: ${b.description || b.category}`, req.user.id]).then(async (e) => {
        await client.query(`INSERT INTO accounting_entry_lines (entry_id, account, debit, credit) VALUES ($1,'Operating Expenses',$2,0),($1, $3, 0, $2)`,
          [e.rows[0].id, amount, method === 'bank' ? 'Bank' : 'Cash']);
      });
      return { id: r.id };
    });
    await audit(req, 'create_expense', 'expense', result.id, { amount });
    res.json(result);
  } catch (e) { next(e); }
});

router.delete('/expenses/:id', authRequired, requirePerm('expenses.manage'), async (req, res, next) => {
  try {
    const exp = (await q('SELECT * FROM expenses WHERE id=$1', [req.params.id])).rows[0];
    if (!exp) return res.status(404).json({ error: 'Expense not found' });
    await tx(async (client) => {
      await client.query('DELETE FROM payments WHERE ref_type=$1 AND ref_id=$2', ['expense', exp.id]);
      if (exp.payment_method === 'bank' && exp.bank_account_id) {
        await client.query('UPDATE bank_accounts SET current_balance = current_balance + $1 WHERE id=$2', [num(exp.amount), exp.bank_account_id]);
      } else {
        await client.query('UPDATE cash_accounts SET current_balance = current_balance + $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [num(exp.amount)]);
      }
      await client.query('DELETE FROM accounting_entries WHERE ref_type=$1 AND ref_id=$2', ['expense', exp.id]);
      await client.query('DELETE FROM expenses WHERE id=$1', [exp.id]);
    });
    await audit(req, 'delete_expense', 'expense', Number(req.params.id), {});
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/* ============ OTHER INCOME ============ */
router.get('/other-income', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const rows = (await q('SELECT * FROM other_income ORDER BY date DESC, id DESC LIMIT 500')).rows;
    res.json({ rows, total: money(rows.reduce((s, r) => s + num(r.amount), 0)) });
  } catch (e) { next(e); }
});

router.post('/other-income', authRequired, requirePerm('expenses.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const amount = money(num(b.amount));
    if (amount <= 0) return res.status(400).json({ error: 'Amount must be positive' });
    const method = b.payment_method || 'cash';
    const result = await tx(async (client) => {
      const r = (await client.query(`INSERT INTO other_income (date, source, description, amount, payment_method, bank_account_id, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [b.date || todayISO(), b.source || null, b.description || null, amount, method, b.bank_account_id || null, req.user.id])).rows[0];
      await client.query(`INSERT INTO payments (payment_no, type, ref_type, ref_id, amount, method, bank_account_id, date, notes, user_id)
        VALUES ($1,'income','other_income',$2,$3,$4,$5,$6,$7,$8)`,
        [await nextDocNo(client, 'payment_seq', 'INC-', 5), r.id, amount, method, b.bank_account_id || null, b.date || todayISO(), b.description || null, req.user.id]);
      if (method === 'bank' && b.bank_account_id) {
        await client.query('UPDATE bank_accounts SET current_balance = current_balance + $1 WHERE id=$2', [amount, b.bank_account_id]);
        await client.query(`INSERT INTO bank_transactions (bank_account_id, type, amount, description, source, user_id) VALUES ($1,'receipt',$2,$3,'other_income',$4)`,
          [b.bank_account_id, amount, b.description || 'Other income', req.user.id]);
      } else {
        await client.query('UPDATE cash_accounts SET current_balance = current_balance + $1 WHERE id=(SELECT id FROM cash_accounts ORDER BY id LIMIT 1)', [amount]);
      }
      return { id: r.id };
    });
    await audit(req, 'create_other_income', 'other_income', result.id, { amount });
    res.json(result);
  } catch (e) { next(e); }
});

/* ============ DAILY CLOSING ============ */
router.post('/daily-closing', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const date = b.date || todayISO();
    const counted = money(num(b.counted_cash));
    const result = await tx(async (client) => {
      const cash = (await client.query('SELECT COALESCE(SUM(current_balance),0) AS bal FROM cash_accounts')).rows[0].bal;
      const ins = (await client.query(`SELECT COALESCE(SUM(amount),0) AS amt FROM payments WHERE date=$1::date AND method='cash' AND type NOT IN ('expense','refund','purchase','supplier_payment')`, [date])).rows[0].amt;
      const outs = (await client.query(`SELECT COALESCE(SUM(amount),0) AS amt FROM payments WHERE date=$1::date AND method='cash' AND type IN ('expense','refund','purchase','supplier_payment')`, [date])).rows[0].amt;
      const expected = money(num(cash));
      const r = (await client.query(`INSERT INTO daily_closings (date, cash_in, cash_out, expected_cash, counted_cash, difference, notes, closed_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (date) DO UPDATE SET cash_in=EXCLUDED.cash_in, cash_out=EXCLUDED.cash_out, expected_cash=EXCLUDED.expected_cash,
          counted_cash=EXCLUDED.counted_cash, difference=EXCLUDED.difference, notes=EXCLUDED.notes, closed_by=EXCLUDED.closed_by, closed_at=now()
        RETURNING *`, [date, money(num(ins)), money(num(outs)), expected, counted, money(counted - expected), b.notes || null, req.user.id])).rows[0];
      return r;
    });
    await audit(req, 'daily_closing', 'daily_closing', result.id, { date });
    res.json(result);
  } catch (e) { next(e); }
});

router.get('/daily-closings', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const rows = (await q(`SELECT dc.*, u.name AS closed_by_name FROM daily_closings dc LEFT JOIN users u ON u.id=dc.closed_by ORDER BY date DESC LIMIT 90`)).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

/* ============ PROFIT & LOSS ============ */
router.get('/profit-loss', authRequired, requirePerm('finance.view'), async (req, res, next) => {
  try {
    const { from, to } = req.query;
    const params = [];
    let where = '1=1';
    if (from) { params.push(from); where += ` AND si.date >= $${params.length}::date`; }
    if (to) { params.push(to); where += ` AND si.date < ($${params.length}::date + 1)`; }
    const p = params.slice();

    const sales = (await q(`SELECT COALESCE(SUM(subtotal),0) AS gross_sales, COALESCE(SUM(discount),0) AS discounts, COALESCE(SUM(tax),0) AS tax,
        COALESCE(SUM(total),0) AS net_total FROM sales_invoices si WHERE ${where} AND si.status NOT IN ('cancelled','returned')`, p)).rows[0];
    const returns = (await q(`SELECT COALESCE(SUM(sr.total),0) AS returns FROM sales_invoices si JOIN sales_returns sr ON sr.invoice_id=si.id
      WHERE ${where} AND si.status NOT IN ('cancelled')`, p)).rows[0];
    const cogsRow = (await q(`SELECT COALESCE(SUM(ii.qty * ii.cost),0) AS cogs FROM sales_invoice_items ii
      JOIN sales_invoices si ON si.id=ii.invoice_id WHERE ${where} AND si.status NOT IN ('cancelled','returned')`, p)).rows[0];
    const p2 = params.slice();
    let expWhere = '1=1';
    if (from) { expWhere += ' AND date >= $1::date'; }
    if (to) { expWhere += to ? ' AND date < $2::date + 1' : ''; }
    const expenses = (await q(`SELECT category, COALESCE(SUM(amount),0) AS amount FROM expenses WHERE ${expWhere} GROUP BY category ORDER BY amount DESC`, from && to ? [from, to] : from ? [from] : [])).rows;
    const otherIncome = (await q(`SELECT COALESCE(SUM(amount),0) AS amount FROM other_income ${from ? `WHERE date >= $1::date${to ? ` AND date < $2::date + 1` : ''}` : ''}`, from && to ? [from, to] : from ? [from] : [])).rows[0].amount;
    const p3 = params.slice();
    const receivables = (await q(`SELECT COALESCE(SUM(balance),0) AS amt FROM sales_invoices WHERE status IN ('credit','partial')`)).rows[0].amt;
    const payables = (await q(`SELECT COALESCE(SUM(total - paid),0) AS amt FROM purchase_orders WHERE status IN ('ordered','partial') AND total > paid`)).rows[0].amt;
    const cash = (await q('SELECT COALESCE(SUM(current_balance),0) AS amt FROM cash_accounts')).rows[0].amt;
    const bank = (await q('SELECT COALESCE(SUM(current_balance),0) AS amt FROM bank_accounts')).rows[0].amt;
    const inventoryValue = (await q('SELECT COALESCE(SUM(current_stock * avg_cost),0) AS amt FROM products WHERE status=$1', ['active'])).rows[0].amt;

    const grossSales = money(num(sales.gross_sales));
    const discounts = money(num(sales.discounts));
    const salesReturns = money(num(returns.returns));
    const netSales = money(grossSales - salesReturns);
    const cogs = money(num(cogsRow.cogs));
    const grossProfit = money(netSales - cogs);
    const totalExpenses = money(expenses.reduce((s, r) => s + num(r.amount), 0));
    const netProfit = money(grossProfit + num(otherIncome) - totalExpenses);

    res.json({
      gross_sales: grossSales, discounts, returns: salesReturns, net_sales: netSales,
      tax_collected: money(num(sales.tax)), cogs, gross_profit: grossProfit,
      other_income: money(num(otherIncome)), expenses, total_expenses: totalExpenses, net_profit: netProfit,
      receivables: money(num(receivables)), payables: money(num(payables)),
      cash_in_hand: money(num(cash)), bank_balance: money(num(bank)), inventory_value: money(num(inventoryValue)),
    });
  } catch (e) { next(e); }
});

export default router;
