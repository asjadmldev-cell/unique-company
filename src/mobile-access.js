import {authRequired} from './auth.js';

// The app uses its own API prefix. This is a server-side role check, not a UI flag.
export function adminAppAccess(req, res, next) {
  if (req.path === '/health' && req.method === 'GET') return next();
  if (req.path === '/auth/login' && req.method === 'POST') {
    if (req.body?.portal !== 'admin') return res.status(403).json({error:'This app is for administrators only. Use your Admin Login.'});
    return next();
  }
  authRequired(req, res, error => {
    if (error) return next(error);
    if (req.user.role !== 'admin') return res.status(403).json({error:'This app is for administrators only. Use your Admin Login.'});
    next();
  });
}
