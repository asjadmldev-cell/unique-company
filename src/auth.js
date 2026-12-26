import crypto from 'node:crypto';
import { q } from './db.js';

const SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';

export const PERMISSIONS = [
  ['products.view', 'View Products', 'employee'],
  ['products.manage', 'Add / Edit Products', 'admin'],
  ['excel.import', 'Excel Import', 'admin'],
  ['excel.export', 'Excel Export', 'admin'],
  ['racks.view', 'View Racks & Shelves', 'employee'],
  ['racks.manage', 'Manage Racks & Shelves', 'admin'],
  ['inventory.view', 'View Inventory', 'employee'],
  ['inventory.manage', 'Stock Adjustments & Transfers', 'admin'],
  ['purchases.view', 'View Purchases', 'admin'],
  ['purchases.manage', 'Create Purchases & Receive Stock', 'admin'],
  ['suppliers.manage', 'Manage Suppliers', 'admin'],
  ['pos.billing', 'POS Billing', 'employee'],
  ['invoices.view', 'View Invoices', 'employee'],
  ['customers.view', 'View Customers', 'employee'],
  ['customers.manage', 'Manage Customers', 'admin'],
  ['finance.view', 'View Finance', 'admin'],
  ['expenses.manage', 'Manage Expenses', 'admin'],
  ['reports.view', 'View Reports', 'admin'],
  ['employees.manage', 'Manage Employees', 'admin'],
  ['settings.manage', 'Manage Settings', 'admin'],
  ['tasks.assign', 'Assign and Manage Tasks', 'admin'],
  ['messages.manage', 'WhatsApp Greetings & Campaigns', 'admin'],
];

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Date.now()) return null;
    return payload;
  } catch { return null; }
}

export function issueToken(user) {
  return sign({ uid: user.id, role: user.role, exp: Date.now() + 12 * 3600 * 1000 });
}

export async function loadUser(uid) {
  const r = await q(`SELECT u.id, u.name, u.email, u.role, u.is_active,
      COALESCE(array_agg(up.permission_code) FILTER (WHERE up.permission_code IS NOT NULL), '{}') AS permissions
    FROM users u LEFT JOIN user_permissions up ON up.user_id = u.id
    WHERE u.id = $1 GROUP BY u.id`, [uid]);
  const u = r.rows[0];
  if (!u || !u.is_active) return null;
  if (u.role === 'admin') u.permissions = PERMISSIONS.map(p => p[0]);
  return u;
}

export function authRequired(req, res, next) {
  // Reuse authentication only within this request (mobile guard + route guard).
  // Every new request still checks the current account and permissions in the DB.
  if (req.user) return next();
  const token = req.cookies?.ukz_session;
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: 'Not authenticated' });
  loadUser(payload.uid).then((user) => {
    if (!user) return res.status(401).json({ error: 'Session invalid' });
    req.user = user;
    next();
  }).catch(next);
}

export function requirePerm(...perms) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    if (req.user.role === 'admin') return next();
    const has = perms.some(p => req.user.permissions.includes(p));
    if (!has) return res.status(403).json({ error: 'You do not have permission for this action' });
    next();
  };
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Only an admin can manage employee access or messaging settings' });
  next();
}

export async function audit(req, action, entity, entityId, details = {}) {
  try {
    await q(`INSERT INTO audit_logs (user_id, user_name, action, entity, entity_id, details, ip)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [req.user?.id || null, req.user?.name || 'system', action, entity, entityId, JSON.stringify(details), req.ip]);
  } catch (e) { console.error('audit failed', e.message); }
}
