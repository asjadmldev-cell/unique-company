import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';

test('on-device admin app: setup, billing, persistent records, backup and modules', async t=>{
 const publicRoot=path.resolve('public');
 const server=http.createServer(async(req,res)=>{try{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);const file=path.resolve(publicRoot,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(publicRoot+'/'))throw new Error();const body=await fs.readFile(file);res.setHeader('Content-Type',({'.js':'application/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.png':'image/png','.jpg':'image/jpeg'})[path.extname(file)]||'application/octet-stream');res.end(body);}catch{res.writeHead(404);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 t.after(async()=>{await browser?.close();await new Promise(resolve=>server.close(resolve));});
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:390,height:844}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const base=`http://127.0.0.1:${server.address().port}/?app=local`;
 await page.goto(base);await page.getByRole('button',{name:'Create my workspace →',exact:true}).waitFor();
 await page.getByLabel('Your name',{exact:true}).fill('Mobile Owner');await page.getByLabel('Admin email',{exact:true}).fill('mobile@example.test');await page.getByLabel('Create password',{exact:true}).fill('Mobile-Test-1234');await page.getByLabel('Confirm password',{exact:true}).fill('Mobile-Test-1234');await page.getByRole('button',{name:'Create my workspace →',exact:true}).click();
 await page.getByRole('heading',{name:'Your store at a glance',exact:true}).waitFor();
 const api=(p,options)=>page.evaluate(async({p,options})=>{const {offlineApi}=await import('/offline-store.js');try{return {ok:true,data:await offlineApi(p,options)};}catch(e){return {ok:false,error:e.message,status:e.status};}},{p,options});
 assert.equal((await api('/products/lookup?limit=200')).data.total,102);
 assert.equal((await api('/auth/me')).data.user.role,'admin');
 await fs.mkdir('.local',{recursive:true});await page.screenshot({path:'.local/apk-home.png',fullPage:true});
 await page.locator('.app-bottom-nav a[href="#pos"]').click();await page.locator('[data-action="cart-add"]').first().click();await page.getByRole('button',{name:/Current bill/}).click();
 await page.getByLabel('Customer name',{exact:true}).fill('Mobile customer');await page.getByLabel('Mobile number',{exact:true}).fill('9876543210');
 assert.match(await page.locator('#cart-totals').innerText(),/300.00/);await page.screenshot({path:'.local/apk-billing.png',fullPage:true});
 await page.getByRole('button',{name:'Complete sale',exact:true}).click();await page.getByRole('button',{name:'Cash received · complete sale',exact:true}).click();await page.locator('.retail-receipt').waitFor();
 assert.match(await page.locator('.retail-receipt').innerText(),/Mobile customer/);assert.match(await page.locator('.retail-receipt').innerText(),/919876543210/);
 const invoice=(await api('/sales/invoices')).data.rows[0];assert.equal(invoice.total,300);assert.equal((await api('/admin/dashboard')).data.cash.total,300);
 await page.screenshot({path:'.local/apk-receipt.png',fullPage:true});
 await page.locator('dialog .modal-x').click();await page.reload();await page.getByLabel('Customer name',{exact:true}).waitFor({state:'attached'});
 assert.equal((await api('/sales/invoices')).data.rows.length,1);assert.equal((await api('/sales/billing-customers')).data.rows[0].name,'Mobile customer');
 const bad=await api('/sales/invoices',{method:'POST',body:{customer:{name:'Must roll back',mobile:'9876543211'},items:[{product_id:invoice.items[0].product_id,qty:999}],payments:[]}});assert.equal(bad.ok,false);assert.equal((await api('/sales/billing-customers')).data.rows.length,1);
 const profile=await api('/crm/customers',{method:'POST',body:{name:'Birthday family',mobile:'9876543212',whatsapp_opt_in:true,children:[{name:'Aarav',date_of_birth:'2020-07-13'}],occasions:[]}});assert.equal(profile.ok,true);
 const team=await api('/team/employees',{method:'POST',body:{name:'Maya',email:'maya@example.test',permissions:['pos.billing']}});assert.equal(team.ok,true);
 const task=await api('/admin/tasks',{method:'POST',body:{title:'Count the toys',assigned_to:team.data.id,priority:'high'}});assert.equal(task.ok,true);
 const campaign=await api('/crm/messages/campaign',{method:'POST',body:{title:'Welcome',message:'Hello {name}, thank you!',customer_ids:[profile.data.id]}});assert.equal(campaign.data.created,1);
 for(const route of ['dashboard','products','inventory','invoices','customers','employees','tasks','celebrations','messages','notifications','settings','more']){
  await page.evaluate(route=>location.hash=route,route);await page.waitForFunction(()=>!document.querySelector('#content [role="status"]')&&document.body.dataset.route===location.hash.slice(1));
  assert.equal(await page.locator('#content .banner.err').count(),0,route);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,route);
 }
 const backup=await api('/local/backup');assert.equal(backup.data.data.owner,undefined);assert.equal(backup.data.data.invoices.length,1);
 const restored=await api('/local/restore',{method:'POST',body:backup.data});assert.equal(restored.ok,true);
 await page.evaluate(()=>location.hash='more');await page.getByRole('button',{name:'Sign out',exact:true}).last().click();await page.getByRole('button',{name:'Sign in as Admin',exact:true}).waitFor();assert.equal(await page.getByRole('radio',{name:'Employee Login'}).count(),0);
 await page.getByLabel('Email address',{exact:true}).fill('mobile@example.test');await page.getByLabel('Password',{exact:true}).fill('Mobile-Test-1234');await page.getByRole('button',{name:'Sign in as Admin',exact:true}).click();await page.getByRole('heading',{name:'Mobile Owner',exact:true}).waitFor();
 assert.equal((await api('/sales/invoices')).data.rows.length,1);assert.deepEqual(errors,[]);
});
