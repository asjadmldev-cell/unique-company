import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import {chromium} from 'playwright';

test('live mobile app shares website login, product changes, invoices and password changes', {skip:!process.env.TEST_DATABASE_URL}, async t=>{
 const url=new URL(process.env.TEST_DATABASE_URL);assert.match(url.pathname,/_test$/);
 const setup=new pg.Pool({connectionString:url.toString()});const schema='connected_'+randomUUID().replaceAll('-','');
 await setup.query(`CREATE SCHEMA ${schema}`);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.toString();
 const {q,pool}=await import('../src/db.js');const {initSchema}=await import('../src/db-init.js');const {default:app}=await import('../src/server.js');
 let server,browser;t.after(async()=>{await browser?.close();if(server)await new Promise(r=>server.close(r));await pool.end();await setup.query(`DROP SCHEMA ${schema} CASCADE`);await setup.end();});
 await initSchema();const password=randomUUID(),newPassword=randomUUID();
 await q("INSERT INTO users(name,email,password_hash,role) VALUES('Store owner','owner@connected.test',$1,'admin')",[await bcrypt.hash(password,4)]);
 await q("INSERT INTO cash_accounts(name) VALUES('Cash')");
 server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});const base=`http://127.0.0.1:${server.address().port}`;
 let cookie='';const request=async(path,method='GET',body)=>{const r=await fetch(base+'/api'+path,{method,headers:{cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const d=await r.json();assert.equal(r.status,200,JSON.stringify(d));if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return d;};
 await request('/auth/login','POST',{email:'owner@connected.test',password,portal:'admin'});
 const product=await request('/products','POST',{name:'Shared teddy',selling_price:499,gst_percent:0,opening_stock:10});
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:390,height:844},userAgent:'Mozilla/5.0 UKZAdminAndroid/1.1.0'});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 let releaseSession;const delayedSession=new Promise(resolve=>{releaseSession=resolve;});
 await page.route('**/api/mobile/auth/me',async route=>{await delayedSession;await route.continue();});
 await page.goto(base+'/?app=admin');await page.getByRole('heading',{name:'Welcome back',exact:true}).waitFor({timeout:3000});
 assert.equal(await page.getByText('Loading Unique Kids Zone…',{exact:true}).count(),0);
 assert.equal(await page.getByRole('radio',{name:'Employee Login'}).count(),0);
 assert.equal(await page.getByText('Create my workspace').count(),0);
 await page.getByLabel('Email address',{exact:true}).fill('owner@connected.test');await page.getByLabel('Password',{exact:true}).fill(password);await page.getByRole('button',{name:'Sign in',exact:true}).click();
 await page.getByRole('heading',{name:'Your store at a glance',exact:true}).waitFor();
 releaseSession();
 for(const height of [844,640,420]){
  await page.setViewportSize({width:390,height});await page.locator('[data-action="menu"]').click();
  await page.locator('.sidebar .nav').evaluate(el=>el.scrollTop=el.scrollHeight);
  const target=page.locator('.sidebar a[href="#settings"]');await target.scrollIntoViewIfNeeded();
  assert.equal(await target.evaluate(el=>{const r=el.getBoundingClientRect(),nav=document.querySelector('.app-bottom-nav').getBoundingClientRect();return r.top>=68&&r.bottom<=nav.top&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true,'Drawer settings must be visible, reachable and above the footer');
  const footer=await page.locator('.app-bottom-nav').boundingBox();assert.ok(Math.abs(footer.y+footer.height-height)<1,'Footer must touch the bottom of the app viewport');
  await page.locator('.app-bottom-nav a[href="#pos"]').click();await page.locator('.billing-page').waitFor();assert.equal(await page.locator('.sidebar.open').count(),0);
  await page.locator('.app-bottom-nav a[href="#dashboard"]').click();await page.getByRole('heading',{name:'Your store at a glance',exact:true}).waitFor();
 }
 await page.setViewportSize({width:390,height:844});
 // Warm the routes, then simulate a slow network. Cached records and the footer
 // must remain interactive while fresh, authenticated requests run behind them.
 for(const route of ['products','invoices','customers','pos']){
  await page.evaluate(r=>location.hash=r,route);await page.locator('.route-skeleton').waitFor({state:'detached'});
 }
 const slowRead=async route=>{await new Promise(r=>setTimeout(r,900));await route.continue();};
 await page.route('**/api/mobile/products?*',slowRead);
 await page.evaluate(()=>location.hash='products');
 const fastStart=Date.now();await page.locator('.mobile-product-list').waitFor({timeout:500});
 assert.ok(Date.now()-fastStart<500,'Returning to Products should not wait for the 900ms API');
 await page.getByLabel('Search products',{exact:true}).fill('unfinished search');
 await page.waitForTimeout(1000);
 assert.equal(await page.getByLabel('Search products',{exact:true}).inputValue(),'unfinished search','Background reads must preserve typed filters');
 await page.unroute('**/api/mobile/products?*',slowRead);
 await page.getByLabel('Search products',{exact:true}).fill('');
 for(const width of [320,390,430]){
  await page.setViewportSize({width,height:844});
  for(const route of ['products','invoices','customers','pos']){
   await page.evaluate(r=>location.hash=r,route);await page.locator('.route-skeleton').waitFor({state:'detached'});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('#content').scrollWidth<=document.querySelector('#content').clientWidth),true,route+' must not scroll sideways at '+width);
   const footer=await page.locator('.app-bottom-nav').boundingBox();assert.equal(Math.round(footer.y+footer.height),844);
   if(route==='invoices'){
    await page.locator('#invoice-search summary').click();
    for(const name of ['From date','To date'])assert.ok((await page.getByLabel(name,{exact:true}).boundingBox()).width>110,'Date controls must fit readable dates');
   }
   if(route==='products')assert.ok((await page.locator('[data-action="product-new"]').boundingBox()).y<200,'Add product belongs above the list');
  }
 }
 await page.setViewportSize({width:390,height:844});
 const scripts=await page.evaluate(()=>performance.getEntriesByType('resource').filter(r=>new URL(r.name).pathname.endsWith('.js')).map(r=>new URL(r.name).pathname));assert.equal(scripts.filter(p=>p.startsWith('/build/')).length,1);assert.ok(!scripts.includes('/app.js'));
 await page.locator('.app-bottom-nav a[href="#products"]').click();await page.getByText('Shared teddy',{exact:true}).first().waitFor();
 await request(`/products/${product.id}`,'PUT',{selling_price:799});
 await page.evaluate(()=>window.dispatchEvent(new Event('ukz:resume')));
 await page.waitForFunction(()=>document.querySelector('#content')?.textContent.includes('799.00'));
 const sale=await page.evaluate(async id=>{const r=await fetch('/api/mobile/sales/invoices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({customer:{name:'Shared customer',mobile:'9876543210'},items:[{product_id:id,qty:1}],payments:[{method:'cash',amount:799}]})});if(!r.ok)throw new Error(await r.text());return r.json();},product.id);
 assert.equal((await request('/sales/invoices')).rows[0].id,sale.id);
 assert.equal(Number((await request(`/products/${product.id}`)).product.current_stock),9);
 await page.evaluate(()=>location.hash='invoices');await page.locator(`[data-action="invoice"][data-id="${sale.id}"]`).first().click();await page.locator('.retail-receipt').waitFor();
 assert.match(await page.locator('.retail-receipt').innerText(),/Shared customer/);
 assert.equal(await page.locator('a[download][href$="/pdf"]').getAttribute('href'),`/api/mobile/crm/invoices/${sale.id}/pdf`);
 await page.locator('dialog').evaluate(d=>d.close());
 await request('/auth/change-password','POST',{currentPassword:password,newPassword});
 await page.evaluate(()=>location.hash='more');await page.getByRole('button',{name:'Sign out',exact:true}).last().click();
 await page.getByLabel('Email address',{exact:true}).fill('owner@connected.test');await page.getByLabel('Password',{exact:true}).fill(password);await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.getByText('Invalid credentials',{exact:true}).waitFor();
 await page.getByLabel('Password',{exact:true}).fill(newPassword);await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.locator('.app-bottom-nav').waitFor();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);
});
