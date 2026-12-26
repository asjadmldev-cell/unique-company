import express from 'express';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as XLSX from 'xlsx';
import { q, tx } from '../db.js';
import { authRequired, requirePerm, audit, PERMISSIONS, loadUser, requireAdmin } from '../auth.js';
import { num, money, notify } from '../helpers.js';
import bcrypt from 'bcryptjs';
import {receiptWebsite} from '../receipt.js';
import { bad, validDate } from '../customer-service.js';

const router = express.Router();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

router.use(authRequired);

// q() returns a pg Result object; qr() returns just the rows array
const qr = async (text, params) => (await q(text, params)).rows;

// ---------- Dashboard ----------
router.get('/dashboard', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const dashboard=(await q(`SELECT json_build_object(
      'todaySales',(SELECT row_to_json(value) FROM (SELECT COALESCE(SUM(total),0)::float AS total, COUNT(*)::int AS count
       FROM sales_invoices WHERE status <> 'cancelled' AND date >= CURRENT_DATE AND date < CURRENT_DATE + INTERVAL '1 day') value),
      'lowStock',(SELECT row_to_json(value) FROM (SELECT COUNT(*)::int AS count FROM products
       WHERE deleted_at IS NULL AND status='active' AND current_stock > 0 AND current_stock <= min_stock) value),
      'outStock',(SELECT row_to_json(value) FROM (SELECT COUNT(*)::int AS count FROM products
       WHERE deleted_at IS NULL AND status='active' AND current_stock = 0) value),
      'pendingPO',(SELECT row_to_json(value) FROM (SELECT COUNT(*)::int AS count FROM purchase_orders WHERE status IN ('draft','ordered','partial')) value),
      'receivables',(SELECT row_to_json(value) FROM (SELECT COALESCE(SUM(balance),0)::float AS total FROM sales_invoices
       WHERE status IN ('credit','partial') AND status <> 'cancelled') value),
      'payables',(SELECT row_to_json(value) FROM (SELECT COALESCE(SUM(total-paid),0)::float AS total FROM purchase_orders
       WHERE status IN ('ordered','partial')) value),
      'cash',(SELECT row_to_json(value) FROM (SELECT COALESCE(SUM(current_balance),0)::float AS total FROM cash_accounts WHERE is_active) value),
      'bank',(SELECT row_to_json(value) FROM (SELECT COALESCE(SUM(current_balance),0)::float AS total FROM bank_accounts WHERE is_active) value),
      'invValue',(SELECT row_to_json(value) FROM (SELECT COALESCE(SUM(current_stock * COALESCE(avg_cost,0)),0)::float AS total
       FROM products WHERE deleted_at IS NULL AND status='active') value),
      'trend',(SELECT COALESCE(json_agg(value),'[]'::json) FROM (SELECT d::date AS day, COALESCE(SUM(si.total),0)::float AS total, COUNT(si.id)::int AS count
       FROM generate_series(CURRENT_DATE - INTERVAL '6 days', CURRENT_DATE, INTERVAL '1 day') d
       LEFT JOIN sales_invoices si ON si.date >= d AND si.date < d + INTERVAL '1 day' AND si.status <> 'cancelled'
       GROUP BY d ORDER BY d) value),
      'recentInvoices',(SELECT COALESCE(json_agg(value),'[]'::json) FROM (SELECT si.id, si.invoice_no, si.date, si.total, si.status, c.name AS customer, u.name AS cashier
       FROM sales_invoices si
       LEFT JOIN customers c ON c.id = si.customer_id
       LEFT JOIN users u ON u.id = si.employee_id
       WHERE si.status <> 'cancelled' ORDER BY si.date DESC LIMIT 10) value),
      'topProducts',(SELECT COALESCE(json_agg(value),'[]'::json) FROM (SELECT sii.product_name, sii.sku, SUM(sii.qty)::int AS qty, SUM(sii.total)::float AS total
       FROM sales_invoice_items sii
       JOIN sales_invoices si ON si.id = sii.invoice_id AND si.status <> 'cancelled'
       WHERE si.date >= CURRENT_DATE - INTERVAL '30 days'
       GROUP BY sii.product_name, sii.sku ORDER BY total DESC LIMIT 10) value),
      'pendingVerif',(SELECT row_to_json(value) FROM (SELECT COUNT(*)::int AS count FROM products WHERE status = 'pending_verification' AND deleted_at IS NULL) value),
      'notifCount',(SELECT row_to_json(value) FROM (SELECT COUNT(*)::int AS count FROM notifications WHERE NOT is_read) value)
    ) AS data`)).rows[0].data;
    res.json(dashboard);
  } catch (e) { next(e); }
});

// ---------- Employees / Users ----------
router.get('/employees', requireAdmin, async (req, res, next) => {
  try {
    const rows = await qr(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.is_active, u.created_at, u.last_login_at,
              e.employee_code, e.designation, e.join_date, e.salary, e.address
       FROM users u LEFT JOIN employees e ON e.user_id = u.id
       ORDER BY u.role DESC, u.name`);
    res.json(rows);
  } catch (e) { next(e); }
});

router.post('/employees', requireAdmin, async (req, res, next) => {
  try {
    const { name, email, password, role = 'employee', phone, designation, employee_code, join_date, salary, address } = req.body;
    if (!name || !email || !password) throw Object.assign(new Error('Name, email and password are required'), { status: 400 });
    if (!['admin', 'employee'].includes(role)) throw Object.assign(new Error('Invalid role'), { status: 400 });
    const hash = await bcrypt.hash(password, 10);
    const out = await tx(async (c) => {
      const { rows: [u] } = await c.query(
        `INSERT INTO users (name, email, password_hash, role, phone) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [name, email.toLowerCase(), hash, role, phone || null]);
      await c.query(
        `INSERT INTO employees (user_id, employee_code, designation, phone, address, salary, join_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [u.id, employee_code || null, designation || null, phone || null, address || null, salary || null, join_date || null]);
      return u.id;
    });
    await audit(req, 'create_employee', 'users', out, { name, role });
    res.json({ id: out });
  } catch (e) {
    if (String(e.message).includes('duplicate key')) e.message = 'Email or employee code already exists';
    next(e);
  }
});

router.put('/employees/:id', requireAdmin, async (req, res, next) => {
  try {
    const { name, email, password, role, phone, designation, employee_code, join_date, salary, address, is_active } = req.body;
    await tx(async (c) => {
      const sets = [], params = [];
      const add = (col, v) => { params.push(v); sets.push(`${col} = $${params.length}`); };
      if (name !== undefined) add('name', name);
      if (email !== undefined) add('email', String(email).toLowerCase());
      if (phone !== undefined) add('phone', phone);
      if (role !== undefined) {
        if (!['admin', 'employee'].includes(role)) throw Object.assign(new Error('Invalid role'), { status: 400 });
        add('role', role);
      }
      if (is_active !== undefined) add('is_active', !!is_active);
      if (password) add('password_hash', await bcrypt.hash(password, 10));
      if (sets.length) {
        params.push(req.params.id);
        await c.query(`UPDATE users SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params);
      }
      const esets = [], eparams = [];
      const eadd = (col, v) => { eparams.push(v); esets.push(`${col} = $${eparams.length}`); };
      if (designation !== undefined) eadd('designation', designation);
      if (employee_code !== undefined) eadd('employee_code', employee_code || null);
      if (join_date !== undefined) eadd('join_date', join_date || null);
      if (salary !== undefined) eadd('salary', salary === '' ? null : salary);
      if (address !== undefined) eadd('address', address);
      if (esets.length) {
        eparams.push(req.params.id);
        const { rowCount } = await c.query(`UPDATE employees SET ${esets.join(', ')}, updated_at = now() WHERE user_id = $${eparams.length}`, eparams);
        if (!rowCount) await c.query(
          `INSERT INTO employees (user_id, designation, employee_code, join_date, salary, phone, address) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [req.params.id, designation || null, employee_code || null, join_date || null, salary || null, phone || null, address || null]);
      }
      return true;
    });
    await audit(req, 'update_employee', 'users', req.params.id, { name });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- Permissions ----------
router.get('/employees/:id/permissions', requireAdmin, async (req, res, next) => {
  try {
    const rows = await qr(`SELECT permission_code FROM user_permissions WHERE user_id = $1`, [req.params.id]);
    res.json({ permissions: rows.map(r => r.permission_code) });
  } catch (e) { next(e); }
});

router.put('/employees/:id/permissions', requireAdmin, async (req, res, next) => {
  try {
    const valid = PERMISSIONS.map(p => p[0]);
    const perms = Array.isArray(req.body.permissions) ? req.body.permissions.filter(p => valid.includes(p)) : [];
    await tx(async (c) => {
      await c.query(`DELETE FROM user_permissions WHERE user_id = $1`, [req.params.id]);
      for (const p of perms) {
        await c.query(`INSERT INTO user_permissions (user_id, permission_code) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [req.params.id, p]);
      }
    });
    await audit(req, 'set_permissions', 'users', req.params.id, { permissions: perms });
    res.json({ ok: true, permissions: perms });
  } catch (e) { next(e); }
});

router.get('/permissions', authRequired, (req, res) => res.json(PERMISSIONS.map(p => ({ code: p[0], label: p[1], portal: p[2] }))));

// ---------- Notifications ----------
router.get('/notifications', authRequired, async (req, res, next) => {
  try {
    const rows = await qr(
      `SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100`);
    const [unread] = await qr(`SELECT COUNT(*)::int AS count FROM notifications WHERE NOT is_read`);
    res.json({ rows, unread: unread.count });
  } catch (e) { next(e); }
});

router.post('/notifications/:id/read', authRequired, async (req, res, next) => {
  try {
    await q(`UPDATE notifications SET is_read = true WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.post('/notifications/read-all', authRequired, async (req, res, next) => {
  try {
    await q(`UPDATE notifications SET is_read = true`);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ---------- Audit logs ----------
router.get('/audit-logs', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const { from, to, entity, action, limit = 200 } = req.query;
    const where = [], params = [];
    if (from) { params.push(from); where.push(`created_at >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`created_at < $${params.length}::date + 1`); }
    if (entity) { params.push(entity); where.push(`entity = $${params.length}`); }
    if (action) { params.push(action); where.push(`action ILIKE '%' || $${params.length} || '%'`); }
    const sql = `SELECT al.*, u.name AS user_name FROM audit_logs al
                 LEFT JOIN users u ON u.id = al.user_id
                 ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY al.created_at DESC LIMIT ${Math.min(num(limit) || 200, 1000)}`;
    res.json(await qr(sql, params));
  } catch (e) { next(e); }
});

// ---------- Settings ----------
router.get('/settings', requirePerm('settings.manage'), async (req, res, next) => {
  try { res.json(await qr(`SELECT key, value FROM business_settings ORDER BY key`)); }
  catch (e) { next(e); }
});

router.put('/settings', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const entries = Object.entries(req.body || {});
    if(req.body.business_website!==undefined)receiptWebsite(req.body.business_website);
    if(req.body.business_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(req.body.business_email))throw bad('Enter a valid business email');
    if(req.user.role!=='admin' && entries.some(([key])=>['whatsapp_sender_number','birthday_reminder_days','celebration_reminders_enabled'].includes(key)))throw bad('Only an admin can change messaging settings',403);
    for (const [key, value] of entries) {
      await q(
        `INSERT INTO business_settings (key, value) VALUES ($1,$2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, String(value)]);
    }
    await audit(req, 'update_settings', 'business_settings', null, { keys: entries.map(e => e[0]) });
    res.json({ ok: true, updated: entries.length });
  } catch (e) { next(e); }
});

// ---------- Assigned tasks ----------
const managesTasks = req => req.user.role === 'admin' || req.user.permissions.includes('tasks.assign');
router.get('/task-assignees', requirePerm('tasks.assign'), async (req,res,next)=>{try{
 res.json(await qr("SELECT id,name FROM users WHERE role='employee' AND is_active ORDER BY name"));
}catch(e){next(e);}});
router.get('/tasks', async (req,res,next)=>{try{
 res.json(await qr(`SELECT t.*,to_char(t.due_date,'YYYY-MM-DD') AS due_day,u.name AS assigned_to_name,a.name AS assigned_by_name
 FROM assigned_tasks t LEFT JOIN users u ON u.id=t.assigned_to LEFT JOIN users a ON a.id=t.assigned_by
 ${managesTasks(req)?'':'WHERE t.assigned_to=$1'} ORDER BY t.created_at DESC LIMIT 300`,managesTasks(req)?[]:[req.user.id]));
}catch(e){next(e);}});
async function validateTask(b) {
 if(!String(b.title||'').trim() || String(b.title).length>200)throw bad('Task title is required (maximum 200 characters)');
 if(!['normal','high','urgent'].includes(b.priority))throw bad('Invalid task priority');
 if(!['pending','in_progress','done'].includes(b.status))throw bad('Invalid task status');
 if(b.due_date)validDate(b.due_date);
 if(!(await q("SELECT 1 FROM users WHERE id=$1 AND role='employee' AND is_active",[b.assigned_to])).rowCount)throw bad('Choose an active employee');
}
router.post('/tasks',requirePerm('tasks.assign'),async(req,res,next)=>{try{
 const b={priority:'normal',status:'pending',...req.body};await validateTask(b);
 const [row]=await qr(`INSERT INTO assigned_tasks(title,description,assigned_to,assigned_by,due_date,priority,status)
 VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[b.title.trim(),b.description||null,b.assigned_to,req.user.id,b.due_date||null,b.priority,b.status]);
 await audit(req,'assign_task','task',row.id,{assigned_to:b.assigned_to});res.status(201).json(row);
}catch(e){next(e);}});
router.put('/tasks/:id',async(req,res,next)=>{try{
 const row=await tx(async c=>{
 const t=(await c.query("SELECT *,to_char(due_date,'YYYY-MM-DD') AS due_day FROM assigned_tasks WHERE id=$1 FOR UPDATE",[req.params.id])).rows[0];if(!t)throw bad('Task not found',404);
 if(!managesTasks(req)){
  if(t.assigned_to!==req.user.id)throw bad('Not your task',403);
  if(Object.keys(req.body).some(k=>k!=='status'))throw bad('You can only update the status',403);
  if(!['pending','in_progress','done'].includes(req.body.status))throw bad('Invalid task status');
  return (await c.query('UPDATE assigned_tasks SET status=$1,updated_at=now() WHERE id=$2 RETURNING *',[req.body.status,t.id])).rows[0];
 }
 const b={...t,due_date:t.due_day,...req.body};await validateTask(b);
 return (await c.query(`UPDATE assigned_tasks SET title=$1,description=$2,assigned_to=$3,due_date=$4,priority=$5,status=$6,updated_at=now() WHERE id=$7 RETURNING *`,[b.title.trim(),b.description||null,b.assigned_to,b.due_date||null,b.priority,b.status,t.id])).rows[0];
 });await audit(req,'update_task','task',row.id,{});res.json(row);
}catch(e){next(e);}});

// ---------- Reports ----------
function sheetSend(res, data, format, name, header) {
  const ws = XLSX.utils.json_to_sheet(data.length ? data : [Object.fromEntries(header.map(h => [h, '']))], { header });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 30));
  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}-${Date.now()}.csv"`);
    return res.send('\uFEFF' + csv);
  }
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${Date.now()}.xlsx"`);
  res.send(buf);
}

// Sales report
router.get('/reports/sales', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const { format, from, to } = req.query;
    const params = [];
    const where = ['si.status <> \'cancelled\''];
    if (from) { params.push(from); where.push(`si.date >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`si.date < ($${params.length + 1})::date + 1`); params.push(to); }
    const rows = await qr(
      `SELECT si.invoice_no AS "Invoice No", si.date::text AS "Date", COALESCE(c.name,'Walk-in') AS "Customer",
              u.name AS "Cashier", si.subtotal::float AS "Subtotal", si.discount::float AS "Discount",
              si.tax::float AS "GST", si.total::float AS "Total", si.paid::float AS "Paid",
              si.balance::float AS "Balance", si.status AS "Status"
       FROM sales_invoices si
       LEFT JOIN customers c ON c.id = si.customer_id
       LEFT JOIN users u ON u.id = si.employee_id
       WHERE ${where.join(' AND ')} ORDER BY si.date DESC LIMIT 5000`, params);
    if (format) return sheetSend(res, rows, format, 'sales-report',
      ['Invoice No', 'Date', 'Customer', 'Cashier', 'Subtotal', 'Discount', 'GST', 'Total', 'Paid', 'Balance', 'Status']);
    res.json({ rows });
  } catch (e) { next(e); }
});

// ---------- Backup ----------
router.get('/backups', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const dir = path.join(__dirname, '..', '..', 'backups');
    const rows = await qr('SELECT b.*, u.name AS created_by_name FROM backups b LEFT JOIN users u ON u.id=b.created_by ORDER BY b.created_at DESC LIMIT 50');
    res.json({ dir: fs.existsSync(dir) ? dir : null, rows });
  } catch (e) { next(e); }
});

router.post('/backup', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    const dir = path.join(__dirname, '..', '..', 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `ukz-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.sql`);
    const url = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/unique_kids_zone';
    const m = url.match(/:\/\/([^:]+):([^@]*)@([^:/]+)(?::(\d+))?\/([^/?]+)/);
    if (!m) throw Object.assign(new Error('Could not parse DATABASE_URL'), { status: 500 });
    const [, user, password, host, port, dbname] = m;
    await new Promise((resolve, reject) => {
      const proc = spawn('pg_dump', [
        '-h', host, '-p', port || '5432', '-U', user, '-d', dbname,
        '-f', file, '--no-owner', '--no-privileges',
      ], { env: { ...process.env, PGPASSWORD: password } });
      proc.on('error', (e) => reject(Object.assign(new Error('pg_dump not found — install PostgreSQL client tools'), { status: 500 })));
      proc.on('close', (code) => code === 0 ? resolve() : reject(new Error(`pg_dump exited with code ${code}`)));
    });
    const size = fs.statSync(file).size;
    await q(`INSERT INTO backups (file_name, size_bytes, created_by) VALUES ($1,$2,$3)`,
      [path.basename(file), size, req.user.id]);
    await audit(req, 'backup', 'backups', null, { file: path.basename(file), size });
    res.json({ ok: true, file: path.basename(file), size });
  } catch (e) { next(e); }
});

router.get('/backups/:name/download', requirePerm('settings.manage'), async (req, res, next) => {
  try {
    if (!/^ukz-backup-[\w-]+\.sql$/.test(req.params.name)) throw Object.assign(new Error('Invalid file name'), { status: 400 });
    const file = path.join(__dirname, '..', '..', 'backups', req.params.name);
    if (!fs.existsSync(file)) throw Object.assign(new Error('Backup not found'), { status: 404 });
    res.download(file);
  } catch (e) { next(e); }
});

// Inventory report
router.get('/reports/inventory', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const { format } = req.query;
    const rows = await qr(
      `SELECT p.sku AS "SKU", p.name AS "Product", c.name AS "Category", p.current_stock AS "Stock",
              p.min_stock AS "Min Stock", p.avg_cost::float AS "Avg Cost",
              (p.current_stock * COALESCE(p.avg_cost,0))::float AS "Stock Value",
              p.selling_price::float AS "Selling Price",
              CASE WHEN p.current_stock = 0 THEN 'Out of Stock'
                   WHEN p.current_stock <= p.min_stock THEN 'Low Stock' ELSE 'OK' END AS "Status"
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.deleted_at IS NULL AND p.status = 'active'
       ORDER BY c.name, p.name`);
    if (format) return sheetSend(res, rows, format, 'inventory-report',
      ['SKU', 'Product', 'Category', 'Stock', 'Min Stock', 'Avg Cost', 'Stock Value', 'Selling Price', 'Status']);
    res.json({ rows });
  } catch (e) { next(e); }
});

// Purchase report
router.get('/reports/purchase', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const { format, from, to } = req.query;
    const params = [];
    const where = ['po.status <> \'cancelled\''];
    if (from) { params.push(from); where.push(`po.date >= $${params.length}::date`); }
    if (to) { params.push(to); where.push(`po.date < ($${params.length + 1})::date + 1`); params.push(to); }
    const rows = await qr(
      `SELECT po.po_no AS "PO No", po.date::text AS "Date", s.name AS "Supplier",
              po.invoice_no AS "Supplier Invoice", po.total::float AS "Total", po.paid::float AS "Paid",
              (po.total - po.paid)::float AS "Balance", po.status AS "Status"
       FROM purchase_orders po LEFT JOIN suppliers s ON s.id = po.supplier_id
       WHERE ${where.join(' AND ')} ORDER BY po.date DESC LIMIT 5000`, params);
    if (format) return sheetSend(res, rows, format, 'purchase-report',
      ['PO No', 'Date', 'Supplier', 'Supplier Invoice', 'Total', 'Paid', 'Balance', 'Status']);
    res.json({ rows });
  } catch (e) { next(e); }
});

// Finance report (income statement style)
router.get('/reports/finance', requirePerm('reports.view'), async (req, res, next) => {
  try {
    const { format, from, to } = req.query;
    const params = [];
    let where = 'si.status <> \'cancelled\'';
    if (from) { params.push(from); where += ` AND si.date >= $${params.length}::date`; }
    if (to) { params.push(to); where += ` AND si.date < ($${params.length + 1})::date + 1`; params.push(to); }
    const params2 = params.slice();
    let expWhere = '1=1';
    if (from) { params2.push(from); expWhere += ` AND date >= $${params2.length}::date`; }
    if (to) { params2.push(to); expWhere += ` AND date < ($${params2.length + 1})::date + 1`; params2.push(to); }

    const [sales] = await qr(
      `SELECT COALESCE(SUM(si.total),0)::float AS total, COALESCE(SUM(si.tax),0)::float AS tax
       FROM sales_invoices si WHERE ${where}`, params);
    const [returns] = await qr(
      `SELECT COALESCE(SUM(sr.total),0)::float AS total FROM sales_returns sr
       JOIN sales_invoices si ON si.id = sr.invoice_id WHERE si.status <> 'cancelled'` +
      (params.length ? ` AND si.date >= $1::date ${params.length > 1 ? `AND si.date < $2::date + 1` : ''}` : ''), params);
    const [cogs] = await qr(
      `SELECT COALESCE(SUM(sii.qty * sii.cost),0)::float AS total
       FROM sales_invoice_items sii JOIN sales_invoices si ON si.id = sii.invoice_id
       WHERE si.status <> 'cancelled' AND si.status <> 'returned' ${params.length ? `AND si.date >= $1::date ${params.length > 1 ? `AND si.date < $2::date + 1` : ''}` : ''}`, params);
    const expenses = await qr(
      `SELECT category AS "Category", COALESCE(SUM(amount),0)::float AS "Amount"
       FROM expenses WHERE ${expWhere} GROUP BY category ORDER BY category`, params2);
    const [expTotal] = await qr(`SELECT COALESCE(SUM(amount),0)::float AS total FROM expenses WHERE ${expWhere}`, params2);
    const [income] = await qr(
      `SELECT COALESCE(SUM(amount),0)::float AS total FROM other_income WHERE ${expWhere}`, params2);
    const gross = sales.total - returns.total;
    const profit = { gross_sales: sales.total, returns: returns.total, net_sales: gross, cogs: cogs.total, gross_profit: gross - cogs.total, other_income: income.total, expenses, total_expenses: expTotal.total, net_profit: gross - cogs.total + income.total - expTotal.total, tax_collected: sales.tax };
    if (format) {
      const flat = [
        { Item: 'Gross Sales', Amount: profit.gross_sales },
        { Item: 'Sales Returns', Amount: -profit.returns },
        { Item: 'Net Sales', Amount: profit.net_sales },
        { Item: 'Cost of Goods Sold', Amount: -profit.cogs },
        { Item: 'Gross Profit', Amount: profit.gross_profit },
        { Item: 'Other Income', Amount: profit.other_income },
        ...profit.expenses.map(e => ({ Item: `Expense — ${e.Category}`, Amount: -e.Amount })),
        { Item: 'Total Expenses', Amount: -profit.total_expenses },
        { Item: 'Net Profit', Amount: profit.net_profit },
        { Item: 'GST Collected', Amount: profit.tax_collected },
      ];
      return sheetSend(res, flat, format, 'finance-report', ['Item', 'Amount']);
    }
    res.json(profit);
  } catch (e) { next(e); }
});

export default router;
