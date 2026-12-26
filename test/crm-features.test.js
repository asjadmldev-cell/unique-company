import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
import bcrypt from 'bcryptjs';

test('team, families, occasions, receipts and manual WhatsApp workflow',{skip:!process.env.TEST_DATABASE_URL},async t=>{
 const url=new URL(process.env.TEST_DATABASE_URL);assert.match(url.pathname,/_test$/);
 const bootstrap=new pg.Pool({connectionString:url.toString()});const schema='features_'+randomUUID().replaceAll('-','');await bootstrap.query(`CREATE SCHEMA ${schema}`);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.toString();
 const {q,pool}=await import('../src/db.js');const {initSchema}=await import('../src/db-init.js');const {default:app}=await import('../src/server.js');const {nextOccurrence,indiaToday}=await import('../src/customer-service.js');const {prepareCelebrations}=await import('../src/whatsapp.js');
 let server;const uploaded=[];
 t.after(async()=>{if(server)await new Promise(r=>server.close(r));await pool.end();await bootstrap.query(`DROP SCHEMA ${schema} CASCADE`);await bootstrap.end();for(const file of uploaded)await fs.unlink('public'+file).catch(()=>{});});
 await initSchema();await initSchema();
 const password=randomUUID();await q("INSERT INTO users(name,email,password_hash,role) VALUES('Test admin','admin@features.test',$1,'admin')",[await bcrypt.hash(password,4)]);
 await q("INSERT INTO cash_accounts(name) VALUES('Test cash')");
 server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const base=`http://127.0.0.1:${server.address().port}/api`;
 let cookie='';async function req(path,method='GET',body,status=200){const r=await fetch(base+path,{method,headers:{cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return data;}
 await req('/auth/login','POST',{email:'admin@features.test',password,portal:'admin'});const adminCookie=cookie;let employee,employeeCookie,customer,task,invoice;
 await t.test('admin creates employee; permission updates and account activation apply to existing sessions',async()=>{
  employee=await req('/team/employees','POST',{name:'Maya',email:'maya@features.test',password,permissions:['customers.view','pos.billing','invoices.view']},201);
  await req('/team/employees','POST',{name:'Duplicate',email:'MAYA@features.test',password},409);
  await req('/team/employees','POST',{name:'Invalid',email:'bad@features.test',password,permissions:['employees.manage']},400);
  assert.equal(Number((await q("SELECT count(*) FROM users WHERE email='bad@features.test'")).rows[0].count),0);
  await req('/auth/login','POST',{email:employee.email,password,portal:'employee'});employeeCookie=cookie;
  await req('/team/employees','GET',null,403);await req('/admin/employees','GET',null,403);
  await req('/crm/messages','GET',null,403);await req('/sales/customers');
  cookie=adminCookie;await req(`/team/employees/${employee.id}`,'PUT',{permissions:[]});cookie=employeeCookie;await req('/sales/customers','GET',null,403);
  cookie=adminCookie;await req(`/team/employees/${employee.id}`,'PUT',{is_active:false});cookie=employeeCookie;await req('/auth/me','GET',null,401);
  cookie=adminCookie;await req(`/team/employees/${employee.id}`,'PUT',{is_active:true,permissions:['customers.view','pos.billing','invoices.view']});
  assert.equal((await req('/team/employees')).find(e=>e.id===employee.id).is_active,true);
 });
 await t.test('task assignment, own-task status updates, and editing restrictions',async()=>{
  task=await req('/admin/tasks','POST',{title:'Prepare receipts',assigned_to:employee.id,priority:'high',due_date:indiaToday()},201);
  await req('/admin/tasks','POST',{title:'Invalid target',assigned_to:99999},400);
  cookie=employeeCookie;assert.equal((await req('/admin/tasks'))[0].id,task.id);
  await req(`/admin/tasks/${task.id}`,'PUT',{status:'in_progress'});
  for(const body of [{title:''},{description:''},{assigned_to:null},{priority:'urgent'}])await req(`/admin/tasks/${task.id}`,'PUT',body,403);
  await req('/admin/tasks','POST',{title:'Unauthorised',assigned_to:employee.id},403);
  const other=(await q("INSERT INTO assigned_tasks(title,assigned_to) VALUES('Other task',1) RETURNING id")).rows[0];await req(`/admin/tasks/${other.id}`,'PUT',{status:'done'},403);
  cookie=adminCookie;await req(`/admin/tasks/${task.id}`,'PUT',{status:'done',description:'All bills complete'});assert.equal((await req('/admin/tasks')).find(t=>t.id===task.id).status,'done');
 });
 await t.test('POS creates customer with multiple children, annual dates and consent; duplicates and invalid dates are rejected',async()=>{
  cookie=employeeCookie;
  customer=await req('/crm/customers','POST',{name:'Ajay family',mobile:'98765 43210',whatsapp_opt_in:true,children:[{name:'Aarav',date_of_birth:'2020-07-13'},{name:'Anya',date_of_birth:'2022-02-28'}],occasions:[{title:'Ajay birthday',event_date:'2027-07-13',recurring:true}]},201);
  assert.equal(customer.mobile,'919876543210');
  await req('/crm/customers','POST',{name:'Duplicate',mobile:'+91 9876543210'},409);
  await req('/crm/customers','POST',{name:'Invalid date',children:[{name:'Baby',date_of_birth:'2024-02-30'}]},400);
  await req('/crm/customers','POST',{name:'Future date',children:[{name:'Baby',date_of_birth:'2999-01-01'}]},400);
  await req(`/crm/customers/${customer.id}`,'PUT',{name:'No permission'},403);
  cookie=adminCookie;const p=await req(`/crm/customers/${customer.id}`);assert.equal(p.children.length,2);assert.equal(p.occasions[0].event_date,'2027-07-13');
  await req(`/crm/customers/${customer.id}`,'PUT',{...customer,children:p.children,occasions:p.occasions});assert.equal((await req(`/crm/customers/${customer.id}`)).children[0].id,p.children[0].id);
  const stranger=await req('/crm/customers','POST',{name:'Other family'},201);
  await req(`/crm/customers/${stranger.id}`,'PUT',{name:'Should roll back',children:[p.children[0]]},400);assert.equal((await req(`/crm/customers/${stranger.id}`)).customer.name,'Other family');
 });
 await t.test('birthdays roll across years and leap days; preparation is idempotent and respects consent',async()=>{
  assert.equal(nextOccurrence('2020-07-13',true,'2026-12-26'),'2027-07-13');assert.equal(nextOccurrence('2028-12-27',true,'2026-12-26'),'2028-12-27');assert.equal(nextOccurrence('2020-02-29',true,'2027-01-01'),'2027-02-28');assert.equal(nextOccurrence('2020-02-29',true,'2028-01-01'),'2028-02-29');assert.equal(nextOccurrence('2025-07-13',false,'2026-01-01'),null);
  const a=await prepareCelebrations(undefined,'2027-07-13');assert.equal(a.prepared,2);assert.equal((await prepareCelebrations(undefined,'2027-07-13')).prepared,0);
  const messages=(await req('/crm/messages')).rows;assert.equal(messages.filter(m=>m.kind==='birthday').length,1);assert.equal(messages.filter(m=>m.kind==='welcome').length,1);
  await req('/crm/messages/campaign','POST',{customer_ids:[customer.id],message:'Hello {name}, welcome!',scheduled_for:'2020-01-01'},400);
  const future=await req('/crm/messages/campaign','POST',{customer_ids:[customer.id],message:'Hello {name}, special wishes!',scheduled_for:'2999-01-01'},201);assert.equal(future.created,1);
  const later=(await req('/crm/messages')).rows.find(m=>m.kind==='campaign');await req(`/crm/messages/${later.id}/open`,'POST',null,400);
 });
 await t.test('campaigns use current opted-in number; open is distinct from staff-confirmed send',async()=>{
  await req('/crm/messages/campaign','POST',{customer_ids:[customer.id],message:'Hello {name}! Thank you for your support.'},201);
  const message=(await req('/crm/messages')).rows.find(m=>m.kind==='campaign'&&m.scheduled_date===indiaToday());assert.match(message.preview,/Hello Ajay family!/);
  await req(`/crm/messages/${message.id}/status`,'POST',{status:'confirmed_sent'},400);
  await req(`/crm/customers/${customer.id}`,'PUT',{...customer,mobile:'9876543211'});
  const opened=await req(`/crm/messages/${message.id}/open`,'POST');assert.match(opened.url,/^https:\/\/wa.me\/919876543211\?text=/);
  assert.equal((await req(`/crm/messages/${message.id}`)).status,'opened');await req(`/crm/messages/${message.id}/status`,'POST',{status:'confirmed_sent'});assert.equal((await req(`/crm/messages/${message.id}`)).status,'confirmed_sent');
  cookie=employeeCookie;await req('/crm/messages/settings','PUT',{whatsapp_sender_number:'9876543210'},403);cookie=adminCookie;
 });
 await t.test('sale links to customer history and provides a branded PDF and receipt message',async()=>{
  const p=await req('/products','POST',{name:'Receipt toy',selling_price:100,opening_stock:5,gst_percent:18});
  invoice=await req('/sales/invoices','POST',{customer_id:customer.id,items:[{product_id:p.id,qty:1}],payments:[{method:'cash',amount:118}]});
  assert.equal((await req(`/crm/customers/${customer.id}`)).invoices[0].id,invoice.id);
  const r=await fetch(`${base}/crm/invoices/${invoice.id}/pdf`,{headers:{cookie}});assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/application\/pdf/);const bytes=Buffer.from(await r.arrayBuffer());assert.equal(bytes.subarray(0,4).toString(),'%PDF');assert.ok(bytes.length>10000);
  const m=await req(`/crm/invoices/${invoice.id}/whatsapp`,'POST');assert.equal(m.kind,'receipt');assert.match(m.preview,/118.00/);assert.equal((await req(`/crm/invoices/${invoice.id}/whatsapp`,'POST')).id,m.id);
  await req(`/team/employees/${employee.id}`,'PUT',{permissions:['messages.manage']});cookie=employeeCookie;
  assert.equal((await req('/crm/messages')).rows.some(row=>row.invoice_id),false);await req(`/crm/messages/${m.id}`,'GET',null,403);await req(`/crm/messages/${m.id}/open`,'POST',null,403);cookie=adminCookie;
 });
 await t.test('opt-out cancels pending greetings and blocks opening old messages',async()=>{
  const message=(await req('/crm/messages')).rows.find(m=>m.kind==='receipt');
  await req(`/crm/customers/${customer.id}`,'PUT',{...customer,whatsapp_opt_in:false});
  assert.equal((await req('/crm/messages')).rows.find(m=>m.id===message.id).status,'cancelled');await req(`/crm/messages/${message.id}/open`,'POST',null,400);
  await req('/crm/messages/campaign','POST',{customer_ids:[customer.id],message:'Should not prepare'},400);await req(`/crm/invoices/${invoice.id}/whatsapp`,'POST',null,400);
 });
 await t.test('product image uploads validate type and permissions',async()=>{
  const file=await fs.readFile('public/assets/unique-kids-zone-logo.png');const body=new FormData();body.append('image',new Blob([file],{type:'image/png'}),'test.png');
  let r=await fetch(`${base}/crm/product-image`,{method:'POST',headers:{cookie},body});assert.equal(r.status,201);const result=await r.json();assert.match(result.image_url,/^\/uploads\/products\/saved-[\w-]+\.png$/);
  const photo=await fetch(base.replace('/api','')+result.image_url);assert.equal(photo.status,200);assert.equal(photo.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await photo.arrayBuffer()),file);
  assert.equal((await q('SELECT count(*)::int AS count FROM product_images')).rows[0].count,1);
  await assert.rejects(fs.access('public'+result.image_url));
  const invalid=new FormData();invalid.append('image',new Blob(['<svg onload="alert(1)"></svg>'],{type:'image/svg+xml'}),'bad.svg');r=await fetch(`${base}/crm/product-image`,{method:'POST',headers:{cookie},body:invalid});assert.equal(r.status,400);
  cookie=employeeCookie;r=await fetch(`${base}/crm/product-image`,{method:'POST',headers:{cookie},body});assert.equal(r.status,403);cookie=adminCookie;
 });
});
