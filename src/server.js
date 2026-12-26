import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import authRoutes from './routes/auth.js';
import productRoutes, { mastersRouter } from './routes/products.js';
import inventoryRoutes from './routes/inventory.js';
import purchaseRoutes from './routes/purchases.js';
import salesRoutes from './routes/sales.js';
import financeRoutes from './routes/finance.js';
import adminRoutes from './routes/admin.js';
import teamRoutes from './routes/team.js';
import crmRoutes from './routes/crm.js';
import { startCelebrationScheduler } from './whatsapp.js';
import {adminAppAccess} from './mobile-access.js';
import {authRequired,requireAdmin} from './auth.js';
import {serveProductImage} from './product-images.js';
import warehouseRoutes from './routes/warehouses.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// --- API routes ---
const apiRoutes = express.Router();
apiRoutes.use('/auth', authRoutes);
apiRoutes.use('/products', productRoutes);
apiRoutes.use('/warehouses',warehouseRoutes);
apiRoutes.use('/masters', mastersRouter);
apiRoutes.use('/', inventoryRoutes);
apiRoutes.use('/purchases', purchaseRoutes);
apiRoutes.use('/sales', salesRoutes);
apiRoutes.use('/finance', financeRoutes);
apiRoutes.use('/admin', adminRoutes);
apiRoutes.use('/team', teamRoutes);
apiRoutes.use('/crm', crmRoutes);
apiRoutes.get('/health', (req, res) => res.json({ok:true, name:'Unique Kids Zone CRM', admin_app_version:1}));
// Native requests are restricted even if a direct download uses the ordinary prefix.
app.use('/api', (req,res,next) => /UKZAdminAndroid\//.test(req.get('user-agent')||'') && !req.path.startsWith('/mobile/') ? adminAppAccess(req,res,next) : next());
app.use('/api/mobile', adminAppAccess, apiRoutes);
app.use('/api', apiRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found' }));

// --- Static SPA ---
const pub = path.join(__dirname, '..', 'public');
app.get('/uploads/products/:filename',serveProductImage);
// The APK bundles this catalogue locally; a hosted server must not expose stock/cost snapshots publicly.
app.get('/mobile-seed.json',authRequired,requireAdmin,(req,res)=>res.sendFile(path.join(pub,'mobile-seed.json')));
app.use(express.static(pub));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(pub, 'index.html')));

// --- Errors ---
app.use((err, req, res, next) => {
  if(!err.status || err.status>=500) console.error(err);
  if (['ECONNREFUSED', 'ENOTFOUND', '3D000', '42P01'].includes(err.code) || err.errors?.some(e => e.code === 'ECONNREFUSED')) {
    return res.status(503).json({ error: 'The store database is unavailable or has not been set up. Please contact your administrator.' });
  }
  if(err.code==='LIMIT_FILE_SIZE')return res.status(413).json({error:'Image must be 5 MB or smaller'});
  const status = err.status || (String(err.message).includes('Insufficient') ? 400 : 500);
  res.status(status).json({ error: err.message || 'Internal server error' });
});

export default app;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const PORT = process.env.PORT || 3000;
  const HOST = process.env.HOST || '0.0.0.0';
  app.listen(PORT, HOST, () => console.log(`Unique Kids Zone CRM running on http://localhost:${PORT}`));
  startCelebrationScheduler();
}
