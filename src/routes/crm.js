import express from 'express';
import multer from 'multer';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {q,tx} from '../db.js';
import {authRequired,requirePerm,requireAdmin,audit} from '../auth.js';
import {saveCustomer,upcomingEvents,indiaToday,validDate,phoneNumber,bad} from '../customer-service.js';
import {enqueue,prepareCelebrations,messageRecord} from '../whatsapp.js';
import {receiptPDF,receiptMarkup,receiptDocument} from '../receipt.js';
const router=express.Router();router.use(authRequired);
const canReadInvoices=req=>req.user.role==='admin'||req.user.permissions.includes('invoices.view');
async function accessibleMessage(req){const row=await messageRecord(req.params.id);if(row.invoice_id&&!canReadInvoices(req))throw bad('Invoice access is required for receipt messages',403);return row;}
const uploads=path.join(path.dirname(fileURLToPath(import.meta.url)),'../../public/uploads/products');
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1}});
router.post('/product-image',requirePerm('products.manage'),upload.single('image'),async(req,res,next)=>{try{
 const file=req.file;if(!file)throw bad('Choose a product image');const b=file.buffer;
 const ext=b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png':b[0]===255&&b[1]===216&&b[2]===255?'jpg':b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'?'webp':null;
 if(!ext)throw bad('Upload a PNG, JPEG, or WebP image (up to 5 MB)');
 await fs.mkdir(uploads,{recursive:true});const filename=`${randomUUID()}.${ext}`;await fs.writeFile(path.join(uploads,filename),b);
 res.status(201).json({image_url:`/uploads/products/${filename}`});
}catch(e){next(e);}});
router.get('/customers/:id',requirePerm('customers.view'),async(req,res,next)=>{try{
 const customer=(await q('SELECT * FROM customers WHERE id=$1 AND deleted_at IS NULL',[req.params.id])).rows[0];if(!customer)throw bad('Customer not found',404);
 const children=(await q("SELECT id,name,to_char(date_of_birth,'YYYY-MM-DD') AS date_of_birth FROM customer_children WHERE customer_id=$1 ORDER BY id",[customer.id])).rows;
 const occasions=(await q("SELECT id,title,to_char(event_date,'YYYY-MM-DD') AS event_date,recurring FROM customer_occasions WHERE customer_id=$1 ORDER BY id",[customer.id])).rows;
 const invoices=req.user.role==='admin'||req.user.permissions.includes('invoices.view')?(await q('SELECT id,invoice_no,date,total,paid,balance,status FROM sales_invoices WHERE customer_id=$1 ORDER BY id DESC LIMIT 100',[customer.id])).rows:[];
 res.json({customer,children,occasions,invoices});
}catch(e){next(e);}});
router.post('/customers',requirePerm('customers.manage','pos.billing'),async(req,res,next)=>{try{
 const customer=await tx(async c=>{const customer=await saveCustomer(c,req.body);await enqueue(c,{customer,kind:'welcome',key:`welcome:${customer.id}`,userId:req.user.id});return customer;});
 await audit(req,'create_customer','customer',customer.id,{});res.status(201).json(customer);
}catch(e){next(e);}});
router.put('/customers/:id',requirePerm('customers.manage'),async(req,res,next)=>{try{
 const customer=await tx(async c=>{const customer=await saveCustomer(c,req.body,Number(req.params.id));if(!customer.whatsapp_opt_in)await c.query("UPDATE whatsapp_outbox SET status='cancelled',updated_at=now() WHERE customer_id=$1 AND status IN ('queued','opened')",[customer.id]);return customer;});
 await audit(req,'update_customer','customer',customer.id,{});res.json(customer);
}catch(e){next(e);}});
router.get('/celebrations',requirePerm('customers.view'),async(req,res,next)=>{try{res.json({today:indiaToday(),events:await upcomingEvents(Math.max(0,Math.min(366,Number(req.query.days)||30)))});}catch(e){next(e);}});
router.get('/overview',requirePerm('reports.view'),async(req,res,next)=>{try{
 const stats=(await q(`SELECT (SELECT count(*)::int FROM users WHERE role='employee' AND is_active) AS employees,
 (SELECT count(*)::int FROM assigned_tasks WHERE status<>'done') AS open_tasks,
 (SELECT count(*)::int FROM assigned_tasks WHERE status<>'done' AND due_date<CURRENT_DATE) AS overdue_tasks,
 (SELECT count(*)::int FROM customers WHERE deleted_at IS NULL) AS customers,
 (SELECT count(*)::int FROM products WHERE image_url IS NOT NULL AND image_url<>'' AND deleted_at IS NULL) AS product_images,
 (SELECT count(*)::int FROM products WHERE deleted_at IS NULL) AS products`)).rows[0];
 const canCustomers=req.user.role==='admin'||req.user.permissions.includes('customers.view');
 res.json({stats,events:canCustomers?(await upcomingEvents(30)).slice(0,6):[]});
}catch(e){next(e);}});
router.get('/invoices/:id/receipt',requirePerm('invoices.view'),async(req,res,next)=>{try{res.json(await receiptMarkup(req.params.id));}catch(e){next(e);}});
router.get('/invoices/:id/print',requirePerm('invoices.view'),async(req,res,next)=>{try{res.set('Cache-Control','no-store').type('html').send(await receiptDocument(req.params.id));}catch(e){next(e);}});
router.get('/invoices/:id/pdf',requirePerm('invoices.view'),async(req,res,next)=>{try{const pdf=await receiptPDF(req.params.id);res.set({'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="receipt-${Number(req.params.id)}.pdf"`}).send(pdf);}catch(e){next(e);}});
router.post('/invoices/:id/whatsapp',requirePerm('messages.manage'),requirePerm('invoices.view'),async(req,res,next)=>{try{
 const invoice=(await q('SELECT * FROM sales_invoices WHERE id=$1',[req.params.id])).rows[0];if(!invoice)throw bad('Invoice not found',404);
 const customer=(await q('SELECT * FROM customers WHERE id=$1 AND deleted_at IS NULL',[invoice.customer_id])).rows[0];
 if(!customer?.mobile||!customer.whatsapp_opt_in)throw bad('Add a customer with a mobile number and WhatsApp consent to this invoice');
 await enqueue({query:q},{customer,kind:'receipt',key:`receipt:${invoice.id}`,invoiceId:invoice.id,userId:req.user.id,values:{invoice_no:invoice.invoice_no,total:Number(invoice.total).toFixed(2)}});
 const message=(await q('SELECT * FROM whatsapp_outbox WHERE dedupe_key=$1',[`receipt:${invoice.id}`])).rows[0];res.json(message);
}catch(e){next(e);}});
router.get('/messages/settings',requirePerm('messages.manage'),async(req,res,next)=>{try{
 const settings=Object.fromEntries((await q("SELECT key,value FROM business_settings WHERE key IN ('business_name','whatsapp_sender_number','birthday_reminder_days','celebration_reminders_enabled')")).rows.map(s=>[s.key,s.value]));
 res.json({mode:'manual_whatsapp',...settings});
}catch(e){next(e);}});
router.put('/messages/settings',requireAdmin,async(req,res,next)=>{try{
 const b=req.body;const sender=phoneNumber(b.whatsapp_sender_number);const days=Number(b.birthday_reminder_days||0);if(!Number.isInteger(days)||days<0||days>30)throw bad('Choose 0 to 30 days for advance reminders');
 await tx(async c=>{for(const [key,value] of Object.entries({whatsapp_sender_number:sender||'',birthday_reminder_days:String(days),celebration_reminders_enabled:String(b.celebration_reminders_enabled!==false)}))await c.query('INSERT INTO business_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value',[key,value]);});res.json({ok:true});
}catch(e){next(e);}});
router.get('/messages',requirePerm('messages.manage'),async(req,res,next)=>{try{
 const rows=(await q(`SELECT o.*,c.name AS customer_name,c.whatsapp_opt_in,c.mobile,c.deleted_at,
 to_char(o.scheduled_for,'YYYY-MM-DD') AS scheduled_date FROM whatsapp_outbox o JOIN customers c ON c.id=o.customer_id WHERE ($1::boolean OR o.invoice_id IS NULL) ORDER BY o.scheduled_for DESC,o.id DESC LIMIT 300`,[canReadInvoices(req)])).rows;res.json({rows,today:indiaToday()});
}catch(e){next(e);}});
router.post('/messages/prepare',requirePerm('messages.manage'),async(req,res,next)=>{try{res.json(await prepareCelebrations());}catch(e){next(e);}});
router.post('/messages/campaign',requirePerm('messages.manage'),async(req,res,next)=>{try{
 const b=req.body;if(!Array.isArray(b.customer_ids)||!b.customer_ids.length||b.customer_ids.length>200)throw bad('Choose 1 to 200 customers');
 const message=String(b.message||'').trim();if(message.length<5||message.length>1500)throw bad('Use a message between 5 and 1500 characters');
 const scheduled=b.scheduled_for?validDate(b.scheduled_for):indiaToday();if(scheduled<indiaToday())throw bad('Choose today or a future campaign date');
 const campaign=randomUUID();let created=0;
 await tx(async c=>{const customers=(await c.query('SELECT * FROM customers WHERE id=ANY($1::int[]) AND deleted_at IS NULL AND whatsapp_opt_in AND mobile IS NOT NULL',[b.customer_ids])).rows;
 if(!customers.length)throw bad('Selected customers need a mobile number and WhatsApp consent');
 for(const customer of customers){const row=await enqueue(c,{customer,kind:'campaign',key:`campaign:${campaign}:${customer.id}`,date:scheduled,userId:req.user.id,values:{occasion:String(b.title||'A special message').slice(0,100)},text:message.replaceAll('{name}',customer.name)});if(row)created++;}});
 await audit(req,'prepare_campaign','whatsapp',null,{created,scheduled});res.status(201).json({created,skipped:new Set(b.customer_ids).size-created});
}catch(e){next(e);}});
router.get('/messages/:id',requirePerm('messages.manage'),async(req,res,next)=>{try{res.json(await accessibleMessage(req));}catch(e){next(e);}});
router.post('/messages/:id/open',requirePerm('messages.manage'),async(req,res,next)=>{try{
 const message=await accessibleMessage(req);if(message.status==='cancelled')throw bad('This message was cancelled');
 const scheduled=message.scheduled_date;
 if(scheduled>indiaToday())throw bad('This campaign is scheduled for a later date');
 await q("UPDATE whatsapp_outbox SET status=CASE WHEN status='confirmed_sent' THEN status ELSE 'opened' END,attempts=attempts+1,updated_at=now() WHERE id=$1",[message.id]);
 res.json({url:`https://wa.me/${phoneNumber(message.mobile)}?text=${encodeURIComponent(message.preview)}`,message});
}catch(e){next(e);}});
router.post('/messages/:id/status',requirePerm('messages.manage'),async(req,res,next)=>{try{
 if(!['confirmed_sent','cancelled'].includes(req.body.status))throw bad('Invalid message status');
 const message=await accessibleMessage(req);if(req.body.status==='confirmed_sent' && message.status!=='opened')throw bad('Open the WhatsApp message first, then confirm after sending');
 await q('UPDATE whatsapp_outbox SET status=$1,updated_at=now() WHERE id=$2',[req.body.status,message.id]);await audit(req,'message_'+req.body.status,'whatsapp',message.id,{});res.json({ok:true});
}catch(e){next(e);}});
export default router;
