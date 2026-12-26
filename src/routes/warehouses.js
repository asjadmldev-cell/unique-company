import express from 'express';
import {q,tx} from '../db.js';
import {authRequired,requirePerm,audit} from '../auth.js';
import {locationId,locationError} from '../warehouse-service.js';
const router=express.Router();router.use(authRequired);
router.get('/',requirePerm('inventory.view','racks.view','pos.billing','products.manage'),async(req,res,next)=>{try{
 const rows=(await q(`SELECT w.*,r.id AS general_rack_id,
   (SELECT count(*)::int FROM racks WHERE warehouse_id=w.id AND deleted_at IS NULL) AS rack_count,
   (SELECT count(DISTINCT sl.product_id)::int FROM stock_locations sl JOIN racks r2 ON r2.id=sl.rack_id JOIN products p ON p.id=sl.product_id WHERE r2.warehouse_id=w.id AND p.deleted_at IS NULL AND sl.qty>0) AS product_count,
   COALESCE((SELECT sum(sl.qty) FROM stock_locations sl JOIN racks r2 ON r2.id=sl.rack_id JOIN products p ON p.id=sl.product_id WHERE r2.warehouse_id=w.id AND p.deleted_at IS NULL),0) AS stock_qty
   FROM warehouses w LEFT JOIN racks r ON r.warehouse_id=w.id AND r.is_general WHERE w.is_active ORDER BY w.name`)).rows;
 const unassigned=(await q(`SELECT COALESCE(sum(sl.qty),0) AS qty,count(DISTINCT sl.product_id) FILTER(WHERE sl.qty>0)::int AS products
   FROM stock_locations sl JOIN products p ON p.id=sl.product_id LEFT JOIN racks r ON r.id=sl.rack_id WHERE r.warehouse_id IS NULL AND p.deleted_at IS NULL`)).rows[0];
 res.json({rows,unassigned});
}catch(e){next(e)}});
router.post('/',requirePerm('inventory.manage'),async(req,res,next)=>{try{
 const name=String(req.body.name||'').trim(),code=String(req.body.code||'').trim().toUpperCase();
 if(!name||name.length>120||!/^[-A-Z0-9]{2,16}$/.test(code))throw locationError('Enter a godown name and a unique 2–16 character code (letters, digits or hyphens)');
 const row=await tx(async c=>{const w=(await c.query('INSERT INTO warehouses(code,name,address) VALUES($1,$2,$3) RETURNING *',[code,name,String(req.body.address||'').trim().slice(0,500)])).rows[0];const r=(await c.query("INSERT INTO racks(code,name,warehouse_id,is_general) VALUES($1,'General area',$2,true) RETURNING id",[code+'-GENERAL',w.id])).rows[0];return {...w,general_rack_id:r.id}});
 await audit(req,'create_warehouse','warehouse',row.id,{code,name});res.status(201).json(row);
}catch(e){if(e.code==='23505')return res.status(409).json({error:'This godown or rack code already exists'});next(e)}});
router.get('/:id',requirePerm('inventory.view','racks.view'),async(req,res,next)=>{try{
 const id=req.params.id==='unassigned'?null:locationId(req.params.id);
 const warehouse=id?(await q('SELECT * FROM warehouses WHERE id=$1 AND is_active',[id])).rows[0]:{id:null,name:'Unassigned stock',code:'UNASSIGNED'};
 if(!warehouse)return res.status(404).json({error:'Godown not found'});
 const racks=(await q(`SELECT r.*,COALESCE(sum(sl.qty),0) AS stock_qty FROM racks r LEFT JOIN stock_locations sl ON sl.rack_id=r.id
   WHERE r.warehouse_id IS NOT DISTINCT FROM $1 AND r.deleted_at IS NULL GROUP BY r.id ORDER BY r.is_general DESC,r.code`,[id])).rows;
 const products=(await q(`SELECT sl.id AS location_id,sl.product_id,sl.rack_id,sl.shelf_id,sl.qty,p.name,p.sku,p.unit,p.image_url,p.selling_price,r.name AS rack_name,r.code AS rack_code,s.code AS shelf_code
   FROM stock_locations sl JOIN products p ON p.id=sl.product_id LEFT JOIN racks r ON r.id=sl.rack_id LEFT JOIN shelves s ON s.id=sl.shelf_id
   WHERE r.warehouse_id IS NOT DISTINCT FROM $1 AND sl.qty>0 AND p.deleted_at IS NULL ORDER BY p.name,r.code,s.code`,[id])).rows;
 res.json({warehouse,racks,products});
}catch(e){next(e)}});
router.put('/:id',requirePerm('inventory.manage'),async(req,res,next)=>{try{
 const name=String(req.body.name||'').trim();if(!name||name.length>120)throw locationError('Enter a godown name');
 const r=await q('UPDATE warehouses SET name=$1,address=$2,updated_at=now() WHERE id=$3 AND is_active RETURNING id',[name,String(req.body.address||'').slice(0,500),locationId(req.params.id)]);
 if(!r.rowCount)return res.status(404).json({error:'Godown not found'});await audit(req,'edit_warehouse','warehouse',r.rows[0].id,{});res.json({ok:true});
}catch(e){next(e)}});
export default router;
