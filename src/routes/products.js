import express from 'express';
import {validateLocation,locationError} from '../warehouse-service.js';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { q, tx, pool } from '../db.js';
import { authRequired, requirePerm, audit } from '../auth.js';
import { num, money, ean13, slugCode, stockMove, notify } from '../helpers.js';

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// ---------- Helpers ----------
const FIELD_ALIASES = {
  name: ['product name', 'name', 'product', 'item', 'item name', 'title'],
  sku: ['sku', 'sku code', 'item code', 'code', 'product code'],
  barcode: ['barcode', 'bar code', 'ean', 'upc'],
  category: ['category', 'cat'],
  subcategory: ['subcategory', 'sub category', 'sub-category'],
  brand: ['brand', 'company', 'manufacturer'],
  description: ['description', 'desc', 'details'],
  mrp: ['mrp', 'mrp (₹)', 'maximum retail price'],
  purchase_price: ['purchase price', 'purchase rate', 'cost', 'cost price', 'buy price'],
  selling_price: ['selling price', 'sale price', 'price', 'selling price (₹)', 'retail price', 'rate'],
  wholesale_price: ['wholesale price', 'wholesale', 'dealer price'],
  gst_percent: ['gst', 'gst %', 'gst percent', 'tax', 'tax %', 'tax percent'],
  hsn_code: ['hsn', 'hsn code'],
  unit: ['unit', 'uom'],
  opening_stock: ['opening stock', 'stock', 'qty', 'quantity', 'opening qty'],
  min_stock: ['minimum stock', 'min stock', 'min qty', 'reorder level'],
  supplier: ['supplier', 'supplier name', 'vendor'],
  rack: ['rack', 'rack number', 'rack no', 'rack code'],
  shelf: ['shelf', 'shelf number', 'shelf no', 'shelf code'],
  image_url: ['image url', 'image', 'image link', 'photo', 'photo url'],
};

function autoMap(headers) {
  const mapping = {};
  const norm = (s) => String(s).toLowerCase().trim().replace(/\s+/g, ' ');
  for (const h of headers) {
    const n = norm(h);
    for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
      if (!mapping[field] && (aliases.includes(n) || aliases.some(a => n === a || n.startsWith(a)))) {
        mapping[field] = h;
        break;
      }
    }
  }
  return mapping;
}

async function ensureCategory(name) {
  if (!name) return null;
  const r = await q(`INSERT INTO categories (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET updated_at=now() RETURNING id`, [String(name).trim()]);
  return r.rows[0].id;
}
async function ensureBrand(name) {
  if (!name) return null;
  const r = await q(`INSERT INTO brands (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET updated_at=now() RETURNING id`, [String(name).trim()]);
  return r.rows[0].id;
}
async function ensureSupplier(name) {
  if (!name) return null;
  const r = await q('SELECT id FROM suppliers WHERE lower(name)=lower($1) AND deleted_at IS NULL', [String(name).trim()]);
  if (r.rows[0]) return r.rows[0].id;
  const ins = await q('INSERT INTO suppliers (name) VALUES ($1) RETURNING id', [String(name).trim()]);
  return ins.rows[0].id;
}
async function resolveRackShelf(rackCode, shelfCode) {
  let rackId = null, shelfId = null;
  if (rackCode) {
    const r = await q('SELECT id FROM racks WHERE upper(code)=upper($1) AND deleted_at IS NULL', [String(rackCode).trim()]);
    if (r.rows[0]) rackId = r.rows[0].id;
  }
  if (shelfCode && rackId) {
    const s = await q('SELECT id FROM shelves WHERE rack_id=$1 AND upper(code)=upper($2) AND deleted_at IS NULL', [rackId, String(shelfCode).trim()]);
    if (s.rows[0]) shelfId = s.rows[0].id;
  }
  return { rackId, shelfId };
}

async function nextSkuFor(categoryName) {
  const prefix = `UKZ-${slugCode(categoryName || 'GEN', 3)}-`;
  const r = await q(`SELECT COUNT(*)::int AS c FROM products WHERE sku LIKE $1`, [prefix + '%']);
  let n = r.rows[0].c + 1;
  for (let i = 0; i < 1000; i++) {
    const sku = `${prefix}${String(n).padStart(4, '0')}`;
    const e = await q('SELECT 1 FROM products WHERE sku=$1', [sku]);
    if (!e.rows[0]) return sku;
    n++;
  }
  return `${prefix}${Date.now()}`;
}

async function nextBarcode() {
  const r = await q('SELECT COALESCE(MAX(id),0)::int AS m FROM products');
  for (let i = 1; i < 10000; i++) {
    const code = ean13(1000 + r.rows[0].m + i);
    const e = await q('SELECT 1 FROM products WHERE barcode=$1', [code]);
    if (!e.rows[0]) return code;
  }
  return ean13(Date.now() % 1e10);
}

// ---------- List ----------
router.get('/', authRequired, requirePerm('products.view'), async (req, res, next) => {
  try {
    const { search = '', category_id, brand_id, status, low, page = 1, limit = 25, rack_id, shelf_id, supplier_id } = req.query;
    const where = ['p.deleted_at IS NULL'];
    const params = [];
    if (search) { params.push(`%${search}%`); where.push(`(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length} OR p.barcode ILIKE $${params.length})`); }
    if (category_id) { params.push(category_id); where.push(`p.category_id=$${params.length}`); }
    if (brand_id) { params.push(brand_id); where.push(`p.brand_id=$${params.length}`); }
    if (status) { params.push(status); where.push(`p.status=$${params.length}`); }
    if (low === '1') where.push('p.current_stock <= p.min_stock AND p.current_stock > 0');
    if (low === 'out') where.push('p.current_stock <= 0');
    if (rack_id) { params.push(rack_id); where.push(`p.rack_id=$${params.length}`); }
    if (shelf_id) { params.push(shelf_id); where.push(`p.shelf_id=$${params.length}`); }
    if (supplier_id) { params.push(supplier_id); where.push(`p.supplier_id=$${params.length}`); }
    const w = where.join(' AND ');
    const countParams=[...params];
    const lim = Math.min(Number(limit) || 25, 200);
    const off = (Math.max(Number(page) || 1, 1) - 1) * lim;
    params.push(lim, off);
    const [countResult,rowsResult]=await Promise.all([q(`SELECT COUNT(*)::int c FROM products p WHERE ${w}`,countParams),q(`
      SELECT p.*, c.name AS category_name, b.name AS brand_name, s.name AS supplier_name,
             r.code AS rack_code, sh.code AS shelf_code
      FROM products p
      LEFT JOIN categories c ON c.id=p.category_id
      LEFT JOIN brands b ON b.id=p.brand_id
      LEFT JOIN suppliers s ON s.id=p.supplier_id
      LEFT JOIN racks r ON r.id=p.rack_id
      LEFT JOIN shelves sh ON sh.id=p.shelf_id
      WHERE ${w} ORDER BY p.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)]);
    const total=countResult.rows[0].c,rows=rowsResult.rows;
    res.json({ total, page: Number(page) || 1, limit: lim, rows });
  } catch (e) { next(e); }
});

// ---------- POS lookup ----------
router.get('/lookup', authRequired, requirePerm('pos.billing','products.view'), async (req,res,next)=>{try{
 const term=String(req.query.q||'').trim();const limit=Math.max(1,Math.min(200,Math.floor(Number(req.query.limit))||30));const page=Math.max(1,Math.min(100000,Math.floor(Number(req.query.page))||1));
 const params=[`%${term}%`,term];const where=["p.deleted_at IS NULL","p.status <> 'archived'","(p.name ILIKE $1 OR p.sku ILIKE $1 OR p.barcode = $2)"];
 if(req.query.category_id){params.push(req.query.category_id);where.push(`p.category_id=$${params.length}`);}
 const countParams=[...params];
 params.push(limit,(page-1)*limit);
 const [countResult,rowsResult]=await Promise.all([q(`SELECT count(*)::int AS count FROM products p WHERE ${where.join(' AND ')}`,countParams),q(`SELECT p.id,p.name,p.sku,p.barcode,p.selling_price,p.mrp,p.gst_percent,p.current_stock,p.unit,p.image_url,p.status,p.category_id,c.name AS category_name
 FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE ${where.join(' AND ')} ORDER BY (p.barcode=$2) DESC NULLS LAST,p.name,p.id LIMIT $${params.length-1} OFFSET $${params.length}`,params)]);
 const total=countResult.rows[0].count,rows=rowsResult.rows;
 res.json({rows,total,page,limit});
}catch(e){next(e);}});

// ---------- Export ----------
const EXPORT_FIELDS = [
  ['Product Name', 'name'], ['SKU', 'sku'], ['Barcode', 'barcode'], ['Category', 'category_name'], ['Subcategory', 'subcategory'],
  ['Brand', 'brand_name'], ['Description', 'description'], ['MRP', 'mrp'], ['Purchase Price', 'purchase_price'],
  ['Selling Price', 'selling_price'], ['Wholesale Price', 'wholesale_price'], ['GST %', 'gst_percent'], ['HSN Code', 'hsn_code'],
  ['Unit', 'unit'], ['Opening Stock', 'opening_stock'], ['Current Stock', 'current_stock'], ['Minimum Stock', 'min_stock'],
  ['Supplier', 'supplier_name'], ['Rack', 'rack_code'], ['Shelf', 'shelf_code'], ['Status', 'status'], ['Image URL', 'image_url'],
  ['Created Date', 'created_at'], ['Updated Date', 'updated_at'],
];

router.get('/export', authRequired, requirePerm('excel.export'), async (req, res, next) => {
  try {
    const { format = 'xlsx', type = 'all', category_id, supplier_id, rack_id, ids } = req.query;
    const where = ['p.deleted_at IS NULL'];
    const params = [];
    if (type === 'low') where.push('p.current_stock <= p.min_stock AND p.current_stock > 0');
    if (type === 'out') where.push('p.current_stock <= 0');
    if (type === 'stock') where.push('p.current_stock > 0');
    if (category_id) { params.push(category_id); where.push(`p.category_id=$${params.length}`); }
    if (supplier_id) { params.push(supplier_id); where.push(`p.supplier_id=$${params.length}`); }
    if (rack_id) { params.push(rack_id); where.push(`p.rack_id=$${params.length}`); }
    if (ids) { params.push(String(ids).split(',').map(Number)); where.push(`p.id = ANY($${params.length})`); }
    const rows = (await q(`
      SELECT p.*, c.name AS category_name, b.name AS brand_name, s.name AS supplier_name, r.code AS rack_code, sh.code AS shelf_code
      FROM products p LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN brands b ON b.id=p.brand_id
      LEFT JOIN suppliers s ON s.id=p.supplier_id LEFT JOIN racks r ON r.id=p.rack_id LEFT JOIN shelves sh ON sh.id=p.shelf_id
      WHERE ${where.join(' AND ')} ORDER BY p.name`, params)).rows;
    const data = rows.map(r => Object.fromEntries(EXPORT_FIELDS.map(([h, k]) => [h, r[k] ?? ''])));
    await audit(req, 'export_products', 'products', null, { type, count: data.length, format });
    sendSheet(res, data, format, 'products', EXPORT_FIELDS.map(f => f[0]));
  } catch (e) { next(e); }
});

function sendSheet(res, data, format, name, header) {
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

// ---------- Import template ----------
router.get('/import-template', authRequired, requirePerm('excel.import'), (req, res) => {
  const header = EXPORT_FIELDS.map(f => f[0]).filter(h => !['Created Date', 'Updated Date'].includes(h));
  const sample = { 'Product Name': 'Sample Toy Car', SKU: '', Barcode: '', Category: 'Vehicles', Subcategory: '', Brand: '', Description: '', MRP: 999, 'Purchase Price': 600, 'Selling Price': 850, 'Wholesale Price': '', 'GST %': 18, 'HSN Code': '', Unit: 'pcs', 'Opening Stock': 10, 'Minimum Stock': 2, Supplier: '', Rack: 'R-01', Shelf: 'S-01', Status: 'active', 'Image URL': '' };
  sendSheet(res, [sample], 'xlsx', 'ukz-product-import-template', header);
});

// ---------- Import preview ----------
router.post('/import/preview', authRequired, requirePerm('excel.import'), upload.single('file'), (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });
    if (!rows.length) return res.status(400).json({ error: 'Sheet is empty' });
    const headers = Object.keys(rows[0]);
    res.json({ fileName: req.file.originalname, headers, mapping: autoMap(headers), rows: rows.slice(0, 2000), totalRows: rows.length });
  } catch (e) { next(e); }
});

// ---------- Import commit ----------
router.post('/import/commit', authRequired, requirePerm('excel.import'), async (req, res, next) => {
  try {
    const { fileName = 'upload', rows = [], mapping = {}, mode = 'new', onDuplicate = 'skip' } = req.body || {};
    if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'No rows to import' });
    if (!mapping.name && !mapping.sku) return res.status(400).json({ error: 'Column mapping must include at least Product Name or SKU' });

    const summary = { total: rows.length, inserted: 0, updated: 0, skipped: 0, failed: 0, pendingReview: 0, errors: [] };
    const fieldVal = (row, field) => {
      const h = mapping[field];
      if (!h) return '';
      const v = row[h];
      return v === undefined || v === null ? '' : String(v).trim();
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      try {
        const name = fieldVal(row, 'name');
        const sku = fieldVal(row, 'sku');
        const barcode = fieldVal(row, 'barcode');
        const catName = fieldVal(row, 'category');
        const brandName = fieldVal(row, 'brand');
        const supplierName = fieldVal(row, 'supplier');
        const rackCode = fieldVal(row, 'rack');
        const shelfCode = fieldVal(row, 'shelf');
        if (!name && !sku) throw new Error('Row has neither Product Name nor SKU');

        await tx(async (client) => {
          let existing = null;
          if (sku) existing = (await client.query('SELECT * FROM products WHERE sku=$1', [sku])).rows[0] || null;
          if (!existing && barcode) existing = (await client.query('SELECT * FROM products WHERE barcode=$1', [barcode])).rows[0] || null;
          if (!existing && name) existing = (await client.query('SELECT * FROM products WHERE lower(name)=lower($1) AND deleted_at IS NULL', [name])).rows[0] || null;

          if (existing) {
            if (onDuplicate === 'skip') { summary.skipped++; return; }
            if (onDuplicate === 'review') {
              await client.query(`UPDATE products SET status='pending_verification', notes=COALESCE(notes,'') || ' | Duplicate candidate in import ' || $1 WHERE id=$2`, [fileName, existing.id]);
              summary.pendingReview++; summary.skipped++; return;
            }
            if (onDuplicate === 'variant') {
              const newSku = sku || `${existing.sku}-V${Date.now() % 100000}`;
              await client.query(`INSERT INTO products (name, sku, barcode, category_id, description, mrp, purchase_price, selling_price, gst_percent, unit, status, parent_id, notes)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending_verification',$11,'Imported as variant')`,
                [name || existing.name, newSku, barcode || null, existing.category_id, fieldVal(row, 'description') || existing.description,
                 num(fieldVal(row, 'mrp')) || null, num(fieldVal(row, 'purchase_price')) || null, num(fieldVal(row, 'selling_price')) || null,
                 num(fieldVal(row, 'gst_percent')) || existing.gst_percent, fieldVal(row, 'unit') || existing.unit, existing.id]);
              summary.inserted++; return;
            }
            // update existing
            if (mode === 'prices') {
              await client.query(`UPDATE products SET mrp=COALESCE(NULLIF($1,'')::numeric, mrp), selling_price=COALESCE(NULLIF($2,'')::numeric, selling_price),
                purchase_price=COALESCE(NULLIF($3,'')::numeric, purchase_price), updated_at=now() WHERE id=$4`,
                [fieldVal(row, 'mrp'), fieldVal(row, 'selling_price'), fieldVal(row, 'purchase_price'), existing.id]);
              summary.updated++; return;
            }
            if (mode === 'stock') {
              const qty = num(fieldVal(row, 'opening_stock'));
              if (!qty) { summary.skipped++; return; }
              const { rackId, shelfId } = await resolveRackShelf(rackCode, shelfCode);
              await stockMove(client, { productId: existing.id, qtyIn: qty, type: 'opening', source: 'Excel stock import', rackId: rackId || existing.rack_id, shelfId: shelfId || existing.shelf_id, refType: 'import', userId: req.user.id, remarks: `Stock opening import (${fileName})` });
              summary.updated++; return;
            }
            // general update — never overwrite stock silently
            const catId = catName ? await ensureCategory(catName) : existing.category_id;
            const brandId = brandName ? await ensureBrand(brandName) : existing.brand_id;
            const supplierId = supplierName ? await ensureSupplier(supplierName) : existing.supplier_id;
            await client.query(`UPDATE products SET
              name=COALESCE(NULLIF($1,''), name), barcode=COALESCE(NULLIF($2,''), barcode), category_id=$3, subcategory=COALESCE(NULLIF($4,''), subcategory),
              brand_id=$5, description=COALESCE(NULLIF($6,''), description), mrp=COALESCE(NULLIF($7,'')::numeric, mrp),
              purchase_price=COALESCE(NULLIF($8,'')::numeric, purchase_price), selling_price=COALESCE(NULLIF($9,'')::numeric, selling_price),
              gst_percent=COALESCE(NULLIF($10,'')::numeric, gst_percent), hsn_code=COALESCE(NULLIF($11,''), hsn_code), unit=COALESCE(NULLIF($12,''), unit),
              min_stock=COALESCE(NULLIF($13,'')::numeric, min_stock), supplier_id=$14, image_url=COALESCE(NULLIF($15,''), image_url), updated_at=now()
              WHERE id=$16`,
              [name, barcode, catId, fieldVal(row, 'subcategory'), brandId, fieldVal(row, 'description'), fieldVal(row, 'mrp'),
               fieldVal(row, 'purchase_price'), fieldVal(row, 'selling_price'), fieldVal(row, 'gst_percent'), fieldVal(row, 'hsn_code'),
               fieldVal(row, 'unit'), fieldVal(row, 'min_stock'), supplierId, fieldVal(row, 'image_url'), existing.id]);
            summary.updated++; return;
          }

          // Create new
          if (!name) throw new Error('Product Name is required for new products');
          const catId = catName ? await ensureCategory(catName) : null;
          const brandId = brandName ? await ensureBrand(brandName) : null;
          const supplierId = supplierName ? await ensureSupplier(supplierName) : null;
          const finalSku = sku || await nextSkuFor(catName);
          const finalBarcode = barcode || await nextBarcode();
          const r = await client.query(`INSERT INTO products
            (name, sku, barcode, category_id, subcategory, brand_id, description, image_url, mrp, purchase_price, selling_price, wholesale_price,
             gst_percent, hsn_code, unit, opening_stock, current_stock, min_stock, supplier_id, status)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,0,0,$16,$17,'active') RETURNING id`,
            [name, finalSku, finalBarcode, catId, fieldVal(row, 'subcategory'), brandId, fieldVal(row, 'description'), fieldVal(row, 'image_url') || null,
             num(fieldVal(row, 'mrp')) || null, num(fieldVal(row, 'purchase_price')) || null, num(fieldVal(row, 'selling_price')) || null,
             num(fieldVal(row, 'wholesale_price')) || null, num(fieldVal(row, 'gst_percent')), fieldVal(row, 'hsn_code') || null,
             fieldVal(row, 'unit') || 'pcs', num(fieldVal(row, 'min_stock')), supplierId]);
          const productId = r.rows[0].id;
          const openingQty = num(fieldVal(row, 'opening_stock'));
          const { rackId, shelfId } = await resolveRackShelf(rackCode, shelfCode);
          if (rackId) await client.query('UPDATE products SET rack_id=$1, shelf_id=$2 WHERE id=$3', [rackId, shelfId, productId]);
          if (openingQty > 0) {
            await stockMove(client, { productId, qtyIn: openingQty, type: 'opening', source: 'Excel import', rackId, shelfId, refType: 'import', userId: req.user.id, remarks: `Opening stock import (${fileName})` });
            await client.query('UPDATE products SET opening_stock=$1 WHERE id=$2', [openingQty, productId]);
          }
          summary.inserted++;
        });
      } catch (err) {
        summary.failed++;
        if (summary.errors.length < 100) summary.errors.push({ row: i + 2, error: err.message });
      }
    }

    const job = await q(`INSERT INTO import_jobs (type, file_name, total_rows, inserted, updated, skipped, failed, status, summary, created_by)
      VALUES ('products',$1,$2,$3,$4,$5,$6,'completed',$7,$8) RETURNING id`,
      [fileName, summary.total, summary.inserted, summary.updated, summary.skipped, summary.failed, JSON.stringify(summary), req.user.id]);
    await audit(req, 'import_products', 'import_jobs', job.rows[0].id, { fileName, ...summary, errors: undefined });
    res.json({ jobId: job.rows[0].id, ...summary });
  } catch (e) { next(e); }
});

router.get('/import/jobs', authRequired, requirePerm('excel.import'), async (req, res, next) => {
  try { res.json({ rows: (await q('SELECT * FROM import_jobs ORDER BY id DESC LIMIT 100')).rows }); } catch (e) { next(e); }
});

// ---------- Single product ----------
router.get('/:id', authRequired, requirePerm('products.view'), async (req, res, next) => {
  try {
    const r = await q(`SELECT p.*, c.name AS category_name, b.name AS brand_name, s.name AS supplier_name, r.code AS rack_code, sh.code AS shelf_code
      FROM products p LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN brands b ON b.id=p.brand_id
      LEFT JOIN suppliers s ON s.id=p.supplier_id LEFT JOIN racks r ON r.id=p.rack_id LEFT JOIN shelves sh ON sh.id=p.shelf_id
      WHERE p.id=$1`, [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ error: 'Product not found' });
    const locs = await q(`SELECT sl.*, r.code AS rack_code, sh.code AS shelf_code FROM stock_locations sl
      LEFT JOIN racks r ON r.id=sl.rack_id LEFT JOIN shelves sh ON sh.id=sl.shelf_id WHERE sl.product_id=$1 AND sl.qty<>0 ORDER BY sl.id`, [req.params.id]);
    res.json({ product: r.rows[0], locations: locs.rows });
  } catch (e) { next(e); }
});

router.get('/:id/history', authRequired, requirePerm('products.view'), async (req, res, next) => {
  try {
    const rows = (await q(`SELECT t.*, u.name AS user_name, r.code AS rack_code, sh.code AS shelf_code
      FROM inventory_transactions t LEFT JOIN users u ON u.id=t.user_id LEFT JOIN racks r ON r.id=t.rack_id LEFT JOIN shelves sh ON sh.id=t.shelf_id
      WHERE t.product_id=$1 ORDER BY t.id DESC LIMIT 200`, [req.params.id])).rows;
    res.json({ rows });
  } catch (e) { next(e); }
});

// ---------- Create ----------
router.post('/', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'Product name is required' });
    if (b.sku) {
      const dup = await q('SELECT id, name FROM products WHERE sku=$1', [b.sku]);
      if (dup.rows[0]) return res.status(409).json({ error: `SKU ${b.sku} already exists (${dup.rows[0].name})` });
    } else {
      b.sku = await nextSkuFor(b.category_name || b.category || 'GEN');
    }
    if (!b.barcode) b.barcode = await nextBarcode();
    const dupBarcode = await q('SELECT id, name FROM products WHERE barcode=$1', [b.barcode]);
    if (dupBarcode.rows[0]) return res.status(409).json({ error: `Barcode ${b.barcode} already exists (${dupBarcode.rows[0].name})` });

    const openingQty = num(b.opening_stock);
    if(!Number.isFinite(openingQty)||openingQty<0)throw locationError('Opening stock must be zero or more');
    const id = await tx(async (client) => {
      await validateLocation(client,b.rack_id,b.shelf_id);
      const r = await client.query(`INSERT INTO products
        (name, sku, barcode, category_id, subcategory, brand_id, description, image_url, mrp, purchase_price, selling_price, wholesale_price,
         discount_percent, gst_percent, hsn_code, unit, opening_stock, current_stock, min_stock, supplier_id, rack_id, shelf_id, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0,0,$17,$18,$19,$20,'active') RETURNING id`,
        [b.name.trim(), b.sku, b.barcode, b.category_id || null, b.subcategory || null, b.brand_id || null, b.description || null, b.image_url || null,
         b.mrp === '' ? null : b.mrp, b.purchase_price === '' ? null : b.purchase_price, b.selling_price === '' ? null : b.selling_price,
         b.wholesale_price === '' ? null : b.wholesale_price, num(b.discount_percent), num(b.gst_percent), b.hsn_code || null, b.unit || 'pcs',
         num(b.min_stock), b.supplier_id || null, b.rack_id || null, b.shelf_id || null]);
      const pid = r.rows[0].id;
      if (openingQty > 0) {
        await stockMove(client, { productId: pid, qtyIn: openingQty, type: 'opening', source: 'Manual product entry', rackId: b.rack_id || null, shelfId: b.shelf_id || null, refType: 'product', refId: pid, userId: req.user.id, remarks: 'Opening stock at product creation' });
        await client.query('UPDATE products SET opening_stock=$1 WHERE id=$2', [openingQty, pid]);
      }
      return pid;
    });
    await audit(req, 'create_product', 'product', id, { name: b.name, sku: b.sku });
    res.json({ id, sku: b.sku, barcode: b.barcode });
  } catch (e) { next(e); }
});

// ---------- Update ----------
router.put('/:id', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const cur = (await q('SELECT * FROM products WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'Product not found' });
    if (b.sku && b.sku !== cur.sku) {
      const dup = await q('SELECT id FROM products WHERE sku=$1 AND id<>$2', [b.sku, cur.id]);
      if (dup.rows[0]) return res.status(409).json({ error: 'SKU already exists' });
    }
    if (b.barcode && b.barcode !== cur.barcode) {
      const dup = await q('SELECT id FROM products WHERE barcode=$1 AND id<>$2', [b.barcode, cur.id]);
      if (dup.rows[0]) return res.status(409).json({ error: 'Barcode already exists' });
    }
    await q(`UPDATE products SET name=$1, sku=$2, barcode=$3, category_id=$4, subcategory=$5, brand_id=$6, description=$7, image_url=$8,
      mrp=$9, purchase_price=$10, selling_price=$11, wholesale_price=$12, discount_percent=$13, gst_percent=$14, hsn_code=$15, unit=$16,
      min_stock=$17, supplier_id=$18, rack_id=$19, shelf_id=$20, status=$21, updated_at=now() WHERE id=$22`,
      [b.name ?? cur.name, b.sku ?? cur.sku, b.barcode ?? cur.barcode, b.category_id === undefined ? cur.category_id : (b.category_id || null), b.subcategory ?? cur.subcategory,
       b.brand_id ?? cur.brand_id, b.description ?? cur.description, b.image_url ?? cur.image_url,
       b.mrp === undefined ? cur.mrp : (b.mrp === '' ? null : b.mrp), b.purchase_price === undefined ? cur.purchase_price : (b.purchase_price === '' ? null : b.purchase_price),
       b.selling_price === undefined ? cur.selling_price : (b.selling_price === '' ? null : b.selling_price),
       b.wholesale_price === undefined ? cur.wholesale_price : (b.wholesale_price === '' ? null : b.wholesale_price),
       num(b.discount_percent ?? cur.discount_percent), num(b.gst_percent ?? cur.gst_percent), b.hsn_code ?? cur.hsn_code, b.unit ?? cur.unit,
       num(b.min_stock ?? cur.min_stock), b.supplier_id ?? cur.supplier_id, b.rack_id ?? cur.rack_id, b.shelf_id ?? cur.shelf_id,
       b.status ?? cur.status, cur.id]);
    await audit(req, 'update_product', 'product', cur.id, { before: cur.name });
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// Archive (soft delete) — never hard delete
router.delete('/:id', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const cur = (await q('SELECT * FROM products WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'Product not found' });
    const txn = await q('SELECT 1 FROM inventory_transactions WHERE product_id=$1 LIMIT 1', [cur.id]);
    if (txn.rows[0]) {
      await q(`UPDATE products SET status='archived', updated_at=now() WHERE id=$1`, [cur.id]);
      await audit(req, 'archive_product', 'product', cur.id, {});
      return res.json({ ok: true, archived: true, message: 'Product has stock history, so it was archived (not deleted).' });
    }
    await q(`UPDATE products SET status='archived', deleted_at=now(), updated_at=now() WHERE id=$1`, [cur.id]);
    await audit(req, 'archive_product', 'product', cur.id, {});
    res.json({ ok: true, archived: true });
  } catch (e) { next(e); }
});

router.post('/:id/restore', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    await q(`UPDATE products SET status='active', deleted_at=NULL, updated_at=now() WHERE id=$1`, [req.params.id]);
    await audit(req, 'restore_product', 'product', Number(req.params.id), {});
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.post('/:id/duplicate', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const cur = (await q('SELECT * FROM products WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'Product not found' });
    const sku = await nextSkuFor('DUP');
    const barcode = await nextBarcode();
    const r = await q(`INSERT INTO products (name, sku, barcode, category_id, subcategory, brand_id, description, image_url, mrp, purchase_price, selling_price, wholesale_price, discount_percent, gst_percent, hsn_code, unit, min_stock, supplier_id, rack_id, shelf_id, status, parent_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'active',$21) RETURNING id`,
      [cur.name + ' (Copy)', sku, barcode, cur.category_id, cur.subcategory, cur.brand_id, cur.description, cur.image_url, cur.mrp, cur.purchase_price, cur.selling_price, cur.wholesale_price, cur.discount_percent, cur.gst_percent, cur.hsn_code, cur.unit, cur.min_stock, cur.supplier_id, cur.rack_id, cur.shelf_id, cur.id]);
    await audit(req, 'duplicate_product', 'product', r.rows[0].id, { from: cur.id });
    res.json({ id: r.rows[0].id, sku, barcode });
  } catch (e) { next(e); }
});

// Barcode generation
router.post('/:id/barcode', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const cur = (await q('SELECT id FROM products WHERE id=$1', [req.params.id])).rows[0];
    if (!cur) return res.status(404).json({ error: 'Product not found' });
    const barcode = req.body?.barcode || await nextBarcode();
    await q('UPDATE products SET barcode=$1, updated_at=now() WHERE id=$2', [barcode, cur.id]);
    res.json({ barcode });
  } catch (e) { next(e); }
});

// Bulk update: prices, category, supplier, rack
router.post('/bulk', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const { ids = [], action, value, value2 } = req.body || {};
    if (!ids.length) return res.status(400).json({ error: 'Select at least one product' });
    const list = ids.map(Number).filter(Boolean);
    let sql, params;
    switch (action) {
      case 'price_percent':
        sql = `UPDATE products SET selling_price = ROUND(COALESCE(selling_price,0) * (1 + $1::numeric/100), 2), updated_at=now() WHERE id = ANY($2)`;
        params = [num(value), list]; break;
      case 'set_selling_price':
        sql = `UPDATE products SET selling_price=$1, updated_at=now() WHERE id = ANY($2)`; params = [num(value), list]; break;
      case 'set_mrp':
        sql = `UPDATE products SET mrp=$1, updated_at=now() WHERE id = ANY($2)`; params = [num(value), list]; break;
      case 'set_gst':
        sql = `UPDATE products SET gst_percent=$1, updated_at=now() WHERE id = ANY($2)`; params = [num(value), list]; break;
      case 'set_category':
        sql = `UPDATE products SET category_id=$1, updated_at=now() WHERE id = ANY($2)`; params = [value || null, list]; break;
      case 'set_supplier':
        sql = `UPDATE products SET supplier_id=$1, updated_at=now() WHERE id = ANY($2)`; params = [value || null, list]; break;
      case 'set_rack':
        sql = `UPDATE products SET rack_id=$1, shelf_id=$2, updated_at=now() WHERE id = ANY($3)`; params = [value || null, value2 || null, list]; break;
      case 'set_min_stock':
        sql = `UPDATE products SET min_stock=$1, updated_at=now() WHERE id = ANY($2)`; params = [num(value), list]; break;
      default: return res.status(400).json({ error: 'Unknown bulk action' });
    }
    const r = await q(sql, params);
    await audit(req, 'bulk_update_products', 'products', null, { action, count: r.rowCount, ids: list });
    res.json({ ok: true, updated: r.rowCount });
  } catch (e) { next(e); }
});

// ---------- Categories & Brands ----------
const masters = express.Router();
masters.get('/categories', authRequired, async (req, res, next) => {
  try {
    res.json({ rows: (await q(`SELECT c.*, (SELECT COUNT(*)::int FROM products p WHERE p.category_id=c.id AND p.deleted_at IS NULL) AS product_count FROM categories c WHERE c.deleted_at IS NULL ORDER BY c.name`)).rows });
  } catch (e) { next(e); }
});
masters.post('/categories', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const { name, description } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Name is required' });
    const r = await q('INSERT INTO categories (name, description) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET description=COALESCE(EXCLUDED.description, categories.description), deleted_at=NULL RETURNING *', [name.trim(), description || null]);
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});
masters.put('/categories/:id', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try { await q('UPDATE categories SET name=$1, description=$2, updated_at=now() WHERE id=$3', [req.body.name, req.body.description || null, req.params.id]); res.json({ ok: true }); } catch (e) { next(e); }
});
masters.delete('/categories/:id', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try { await q('UPDATE categories SET deleted_at=now() WHERE id=$1', [req.params.id]); res.json({ ok: true }); } catch (e) { next(e); }
});
masters.get('/brands', authRequired, async (req, res, next) => {
  try { res.json({ rows: (await q(`SELECT b.*, (SELECT COUNT(*)::int FROM products p WHERE p.brand_id=b.id AND p.deleted_at IS NULL) AS product_count FROM brands b WHERE b.deleted_at IS NULL ORDER BY b.name`)).rows }); } catch (e) { next(e); }
});
masters.post('/brands', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try {
    const { name, description } = req.body || {};
    if (!name) return res.status(400).json({ error: 'Name is required' });
    const r = await q('INSERT INTO brands (name, description) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET description=COALESCE(EXCLUDED.description, brands.description), deleted_at=NULL RETURNING *', [name.trim(), description || null]);
    res.json(r.rows[0]);
  } catch (e) { next(e); }
});
masters.put('/brands/:id', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try { await q('UPDATE brands SET name=$1, description=$2, updated_at=now() WHERE id=$3', [req.body.name, req.body.description || null, req.params.id]); res.json({ ok: true }); } catch (e) { next(e); }
});
masters.delete('/brands/:id', authRequired, requirePerm('products.manage'), async (req, res, next) => {
  try { await q('UPDATE brands SET deleted_at=now() WHERE id=$1', [req.params.id]); res.json({ ok: true }); } catch (e) { next(e); }
});

export { masters as mastersRouter };
export default router;
