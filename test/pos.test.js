import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import bcrypt from 'bcryptjs';

test('POS browsing, inline customer billing and transaction rollback', {skip: !process.env.TEST_DATABASE_URL}, async t => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.match(url.pathname, /_test$/);
  const setup = new pg.Pool({connectionString: url.toString()});
  const schema = 'pos_' + randomUUID().replaceAll('-', '');
  await setup.query(`CREATE SCHEMA ${schema}`);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  const {q, pool} = await import('../src/db.js');
  const {initSchema} = await import('../src/db-init.js');
  const {default: app} = await import('../src/server.js');
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
    await setup.query(`DROP SCHEMA ${schema} CASCADE`);
    await setup.end();
  });
  await initSchema();
  const password = randomUUID();
  await q("INSERT INTO users(name,email,password_hash,role) VALUES('Owner','owner@pos.test',$1,'admin')", [await bcrypt.hash(password, 4)]);
  await q("INSERT INTO cash_accounts(name) VALUES('Cash')");
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  async function request(path, method = 'GET', body, status = 200) {
    const response = await fetch(base + path, {method, headers: {cookie, 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return data;
  }
  await request('/auth/login', 'POST', {email:'owner@pos.test', password, portal:'admin'});
  const adminCookie = cookie;
  const category = await request('/masters/categories', 'POST', {name:'Toys'});
  const product = await request('/products', 'POST', {name:'A teddy', category_id:category.id, selling_price:300, gst_percent:0, opening_stock:10});
  await request('/products', 'POST', {name:'B rings', selling_price:400, opening_stock:10});
  await request('/products', 'POST', {name:'C car', selling_price:700, opening_stock:10});
  const archived = await request('/products', 'POST', {name:'D archived', selling_price:800});
  await request(`/products/${archived.id}`, 'PUT', {status:'archived'});
  let customer;
  await t.test('browse without a search, paginate and filter by category', async () => {
    const first = await request('/products/lookup?limit=2');
    assert.equal(first.total, 3);
    assert.equal(first.rows.length, 2);
    assert.equal(first.rows[0].name, 'A teddy');
    assert.equal(Number(first.rows[0].selling_price), 300);
    assert.equal(Number(first.rows[0].current_stock), 10);
    const second = await request('/products/lookup?limit=2&page=2');
    assert.deepEqual(second.rows.map(p => p.name), ['C car']);
    assert.equal((await request(`/products/lookup?category_id=${category.id}`)).total, 1);
    assert.equal((await request('/products/lookup?q=not-found')).total, 0);
  });
  await t.test('new name/mobile saves with the invoice, customer history and receipt', async () => {
    const invoice = await request('/sales/invoices', 'POST', {customer:{name:'Ajay Kumar', mobile:'9876543210'}, items:[{product_id:product.id, qty:2}], payments:[{method:'cash', amount:600}]});
    customer = (await request('/sales/customers')).rows[0];
    assert.equal(customer.id, invoice.customer_id);
    assert.equal(customer.name, 'Ajay Kumar');
    assert.equal(customer.mobile, '919876543210');
    assert.equal((await request(`/sales/customers/${customer.id}/history`)).rows[0].id, invoice.id);
    const receipt = await request(`/crm/invoices/${invoice.id}/receipt`);
    assert.match(receipt.markup, /Ajay Kumar/);
    assert.match(receipt.markup, /919876543210/);
    assert.equal(Number((await q('SELECT current_stock FROM products WHERE id=$1', [product.id])).rows[0].current_stock), 8);
    assert.equal((await q('SELECT count(*)::int AS count FROM whatsapp_outbox')).rows[0].count, 0);
  });
  await t.test('failed sale rolls back the new customer and welcome queue too', async () => {
    const body = {customer:{name:'Rollback family', mobile:'9876543211', whatsapp_opt_in:true}, items:[{product_id:product.id, qty:99}], payments:[]};
    await request('/sales/invoices', 'POST', body, 400);
    assert.equal((await q("SELECT count(*)::int AS count FROM customers WHERE name='Rollback family'")).rows[0].count, 0);
    assert.equal((await q('SELECT count(*)::int AS count FROM whatsapp_outbox')).rows[0].count, 0);
    await request('/sales/invoices', 'POST', {...body, customer:{name:'Duplicate', mobile:'+91 9876543210'}}, 409);
    await request('/sales/invoices', 'POST', {...body, customer_id:customer.id}, 400);
    assert.equal((await q('SELECT count(*)::int AS count FROM sales_invoices')).rows[0].count, 1);
    assert.equal(Number((await q('SELECT current_balance FROM cash_accounts')).rows[0].current_balance), 600);
  });
  await t.test('POS-only staff can bill a new credit customer without financial-directory access', async () => {
    await request('/team/employees', 'POST', {name:'Cashier', email:'cashier@pos.test', password, permissions:['pos.billing']}, 201);
    await request('/auth/login', 'POST', {email:'cashier@pos.test', password, portal:'employee'});
    const directory = await request('/sales/billing-customers');
    assert.deepEqual(Object.keys(directory.rows[0]).sort(), ['id','mobile','name']);
    await request('/sales/customers', 'GET', null, 403);
    await request('/products/lookup');
    await request('/masters/categories');
    const invoice = await request('/sales/invoices', 'POST', {customer:{name:'Credit customer', mobile:'9876543212'}, items:[{product_id:product.id, qty:1}], payments:[]});
    assert.equal(invoice.status, 'credit');
    assert.equal(invoice.balance, 300);
    cookie = adminCookie;
    assert.equal((await request(`/sales/customers/${invoice.customer_id}/history`)).rows[0].id, invoice.id);
    assert.equal(Number((await q('SELECT current_balance FROM cash_accounts')).rows[0].current_balance), 600);
  });
});
