import express from 'express';
import bcrypt from 'bcryptjs';
import { q } from '../db.js';
import { authRequired, issueToken, audit, PERMISSIONS } from '../auth.js';

const router = express.Router();

router.post('/login', async (req, res, next) => {
  try {
    const { email, password, portal } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) return res.status(400).json({ error: 'Email and password are required' });
    if (!['employee', 'admin'].includes(portal)) return res.status(400).json({ error: 'Please choose Employee Login or Admin Login' });
    const r = await q(`SELECT u.*,COALESCE((SELECT array_agg(permission_code) FROM user_permissions WHERE user_id=u.id),'{}') AS permissions FROM users u WHERE lower(email)=lower($1)`, [email.trim()]);
    const user = r.rows[0];
    if (!user || !user.is_active) return res.status(401).json({ error: 'Invalid credentials' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
    if (user.role !== portal) {
      const label = user.role === 'admin' ? 'Admin Login' : 'Employee Login';
      return res.status(403).json({ error: `This account uses ${label}. Please select ${label} to continue.` });
    }
    const token = issueToken(user);
    res.cookie('ukz_session', token, { httpOnly: true, sameSite: 'lax', maxAge: 12 * 3600 * 1000, path: '/' });
    await q(`WITH touched AS (UPDATE users SET last_login_at=now() WHERE id=$1 RETURNING id)
      INSERT INTO audit_logs(user_id,user_name,action,entity,entity_id,details,ip)
      SELECT id,$2,'login','user',id,'{}'::jsonb,$3 FROM touched`,[user.id,user.name,req.ip]);
    const safeUser={id:user.id,name:user.name,email:user.email,role:user.role,is_active:user.is_active,permissions:user.role==='admin'?PERMISSIONS.map(p=>p[0]):user.permissions};
    res.json({id:user.id,name:user.name,email:user.email,role:user.role,user:safeUser});
  } catch (e) { next(e); }
});

router.post('/logout', authRequired, async (req, res) => {
  await audit(req, 'logout', 'user', req.user.id, {});
  res.clearCookie('ukz_session', { path: '/' });
  res.json({ ok: true });
});

router.get('/me', authRequired, (req, res) => {
  res.json({ user: req.user, permissions: PERMISSIONS.map(p => ({ code: p[0], label: p[1], portal: p[2] })) });
});

router.post('/change-password', authRequired, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!newPassword || newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
    const r = await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
    const ok = await bcrypt.compare(currentPassword || '', r.rows[0].password_hash);
    if (!ok) return res.status(400).json({ error: 'Current password is incorrect' });
    await q('UPDATE users SET password_hash=$1, updated_at=now() WHERE id=$2', [await bcrypt.hash(newPassword, 10), req.user.id]);
    await audit(req, 'change_password', 'user', req.user.id, {});
    res.json({ ok: true });
  } catch (e) { next(e); }
});

export default router;
