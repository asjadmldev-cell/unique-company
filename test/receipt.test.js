import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import jsQR from 'jsqr';
import {PNG} from 'pngjs';
import {PDFDocument} from 'pdf-lib';
import {chromium} from 'playwright';
import {checkoutPayload} from '../public/ui.js';

test('UPI checkout requires a reference and retains the selected receipt date',()=>{
 const line={id:1,name:'Toy',qty:1,selling_price:100,gst_percent:18,current_stock:2};
 assert.throws(()=>checkoutPayload([line],null,'upi'),/transaction ID/);
 const body=checkoutPayload([line],null,'upi',{transaction_id:'  UPI-TEST-123  ',invoice_date:'2025-07-13'});
 assert.deepEqual(body.payments,[{method:'upi',amount:118,transaction_id:'UPI-TEST-123'}]);assert.equal(body.invoice_date,'2025-07-13');
});

test('branded receipts: dated ledger, UPI status, scannable website QR, product snapshots and pagination',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const url=new URL(process.env.TEST_DATABASE_URL);assert.match(url.pathname,/_test$/);const bootstrap=new pg.Pool({connectionString:url.toString()});
 const schema='receipt_'+randomUUID().replaceAll('-','');await bootstrap.query(`CREATE SCHEMA ${schema}`);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.toString();
 const {q,pool}=await import('../src/db.js');const {initSchema}=await import('../src/db-init.js');const {default:app}=await import('../src/server.js');const {receiptPDF,receiptDocument,receiptWebsite}=await import('../src/receipt.js');
 let server,browser;t.after(async()=>{await browser?.close();if(server)await new Promise(r=>server.close(r));await pool.end();await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`);await bootstrap.end();});
 await initSchema();const password=randomUUID();await q("INSERT INTO users(name,email,password_hash,role) VALUES('Asjad','receipt@example.test',$1,'admin')",[await bcrypt.hash(password,4)]);await q("INSERT INTO cash_accounts(name) VALUES('Cash')");
 for(const [key,value] of Object.entries({business_name:'Unique Kids Zone',business_address:'Unique Kids Zone, Shop No. 12, City Mall, Main Road, Patna, Bihar – 800001',business_phone:'+91 99057 57447',business_email:'support@uniquekidszone.in'}))await q('INSERT INTO business_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value',[key,value]);
 server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const base=`http://127.0.0.1:${server.address().port}`;let cookie='';
 async function req(route,method='GET',body,status=200){const r=await fetch(base+'/api'+route,{method,headers:{cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return data;}
 await req('/auth/login','POST',{email:'receipt@example.test',password,portal:'admin'});
 const products=[];for(const [name,price,image] of [['Soft Red Teddy Bear',599,'9496'],['Soft Pink Teddy Bear',349,'9494'],['Roll Ball Tower',299,'9533']])products.push(await req('/products','POST',{name,selling_price:price,opening_stock:100,gst_percent:18,description:'Toy | A little joy for your little one',image_url:`/uploads/products/catalogue-${image}.png`}));
 let sale,receipt;
 await t.test('backdated UPI receipt preserves the same date in invoice, payment and journal; cash is unchanged',async()=>{
  sale=await req('/sales/invoices','POST',{invoice_date:'2025-07-13',items:products.map((p,n)=>({product_id:p.id,qty:1,price:[599,349,299][n],discount:[59.9,34.9,29.9][n]})),payments:[{method:'upi',amount:1324.32,transaction_id:'UPI-TEST-8892745630'}]});
  assert.equal(sale.status,'paid');assert.equal(sale.total,1324.32);
  const inv=(await q("SELECT to_char(date AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day FROM sales_invoices WHERE id=$1",[sale.id])).rows[0];assert.equal(inv.day,'2025-07-13');
  assert.equal((await q("SELECT to_char(date,'YYYY-MM-DD') AS day FROM payments WHERE ref_id=$1",[sale.id])).rows[0].day,'2025-07-13');
  assert.equal((await q("SELECT to_char(date,'YYYY-MM-DD') AS day FROM accounting_entries WHERE ref_id=$1",[sale.id])).rows[0].day,'2025-07-13');
  assert.equal(Number((await q('SELECT current_balance FROM cash_accounts')).rows[0].current_balance),0);
  assert.equal(Number((await q("SELECT debit FROM accounting_entry_lines WHERE account='Digital payments clearing'")).rows[0].debit),1324.32);
  await req('/sales/invoices','POST',{invoice_date:'2999-01-01',items:[{product_id:products[0].id,qty:1}],payments:[]},400);
  await req('/sales/invoices','POST',{invoice_date:'2025-02-30',items:[{product_id:products[0].id,qty:1}],payments:[]},400);
  await req('/sales/invoices','POST',{items:[{product_id:products[0].id,qty:1}],payments:[{method:'upi',amount:706.82}]},400);
  assert.equal(Number((await q('SELECT count(*) FROM sales_invoices')).rows[0].count),1);
 });
 await t.test('receipt contains real payment status, immutable item photos, and a QR that decodes to the website',async()=>{
  await req(`/products/${products[0].id}`,'PUT',{name:'Changed catalogue name',image_url:'/uploads/products/catalogue-9597.png'});
  receipt=await req(`/crm/invoices/${sale.id}/receipt`);assert.match(receipt.markup,/Soft Red Teddy Bear/);assert.doesNotMatch(receipt.markup,/Changed catalogue name/);assert.match(receipt.markup,/13 Jul 2025/);assert.match(receipt.markup,/>UPI<\/strong>/);assert.match(receipt.markup,/\(Paid\)/);assert.match(receipt.markup,/UPI-TEST-8892745630/);
  const source=receipt.markup.match(/<img src="(data:image\/png;base64,[^"]+)" alt="QR code/)[1];const png=PNG.sync.read(Buffer.from(source.split(',')[1],'base64'));const decoded=jsQR(new Uint8ClampedArray(png.data),png.width,png.height);assert.equal(decoded.data,'https://uniquekidszone.com/');
  assert.throws(()=>receiptWebsite('javascript:alert(1)'),/https/);
  await req('/admin/settings','PUT',{business_website:'javascript:alert(1)'},400);
 });
 await t.test('three-item design fits one A4 page with all photos and the footer; long receipts paginate',async()=>{
  await fs.mkdir('.local',{recursive:true});browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:794,height:1123}});const html=await receiptDocument(sale.id);await page.setContent(html);await page.locator('.retail-logo').waitFor();await page.waitForFunction(()=>[...document.images].every(img=>img.complete&&img.naturalWidth>0));
  assert.equal(await page.locator('.retail-item img').count(),3);await page.screenshot({path:'.local/retail-invoice-preview.png',fullPage:true});
  await fs.writeFile('.local/retail-invoice-preview.html',html);
  const pdf=await receiptPDF(sale.id);await fs.writeFile('.local/retail-invoice-sample.pdf',pdf);assert.equal((await PDFDocument.load(pdf)).getPageCount(),1,'Three-item receipt should fit one A4 page');
  const long=await req('/sales/invoices','POST',{items:Array.from({length:30},()=>({product_id:products[1].id,qty:1})),payments:[{method:'cash',amount:12354.6}]});
  const longPdf=await receiptPDF(long.id);assert.ok((await PDFDocument.load(longPdf)).getPageCount()>1);await fs.writeFile('.local/retail-invoice-long.pdf',longPdf);
 });
 await t.test('unpaid invoices never show the green Paid label or a fake transaction ID',async()=>{
  const customer=await req('/crm/customers','POST',{name:'Credit customer'},201);const credit=await req('/sales/invoices','POST',{customer_id:customer.id,items:[{product_id:products[1].id,qty:1}],payments:[]});
  const receipt=await req(`/crm/invoices/${credit.id}/receipt`);assert.match(receipt.markup,/\(Unpaid\)/);assert.match(receipt.markup,/retail-payment is-unpaid/);assert.doesNotMatch(receipt.markup,/\(Paid\)|UPI-TEST/);assert.match(receipt.markup,/Balance/);
 });
});
