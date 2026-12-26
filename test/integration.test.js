import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import bcrypt from 'bcryptjs';

test('CRM API: login, catalogue, cash and credit billing, stock ledger, permissions', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.match(url.pathname, /_test$/, 'TEST_DATABASE_URL must point to a database whose name ends in _test');
  const setup = new pg.Pool({ connectionString: url.toString() });
  const schema = `crm_test_${randomUUID().replaceAll('-', '')}`;
  await setup.query(`CREATE SCHEMA ${schema}`);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  const { pool, q } = await import('../src/db.js');
  const { initSchema } = await import('../src/db-init.js');
  const { default: app } = await import('../src/server.js');
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool.end();
    await setup.query(`DROP SCHEMA ${schema} CASCADE`);
    await setup.end();
  });
  await initSchema();
  const password = randomUUID();
  await q("INSERT INTO users (name,email,password_hash,role) VALUES ('Test owner','owner@example.test',$1,'admin')", [await bcrypt.hash(password, 4)]);
  await q("INSERT INTO cash_accounts (name) VALUES ('Test cash')");
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  async function request(path, method = 'GET', body, expected = 200) {
    const r = await fetch(`${base}/api${path}`, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json();
    assert.equal(r.status, expected, JSON.stringify(data));
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return data;
  }
  await t.test('unauthenticated API and incorrect login are rejected', async () => {
    await request('/products', 'GET', null, 401);
    await request('/auth/login', 'POST', { email: 'owner@example.test', password: 'incorrect', portal: 'admin' }, 401);
    await request('/auth/login', 'POST', { email: 'owner@example.test', password, portal: 'admin' });
    assert.equal((await request('/auth/me')).user.role, 'admin');
    await request('/missing', 'GET', null, 404);
    assert.match(await (await fetch(`${base}/app.js`)).text(), /renderRoute/);
  });
  await t.test('separate portals validate roles and issue no session on a mismatch', async () => {
    await request('/auth/logout', 'POST');
    cookie = '';
    await q("INSERT INTO users (name,email,password_hash,role) VALUES ('Portal employee','portal-employee@example.test',$1,'employee')", [await bcrypt.hash(password, 4)]);
    for (const body of [
      { email: 'owner@example.test', password, portal: 'employee' },
      { email: 'portal-employee@example.test', password, portal: 'admin' },
    ]) {
      const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('set-cookie'), null);
      assert.match((await response.json()).error, /Please select/);
      await request('/auth/me', 'GET', null, 401);
    }
    await request('/auth/login', 'POST', { email: 'owner@example.test', password }, 400);
    await request('/auth/login', 'POST', { email: 'owner@example.test', password, portal: 'manager' }, 400);
    await request('/auth/login', 'POST', { email: 'owner@example.test', password: 'wrong', portal: 'employee' }, 401);
    await request('/auth/login', 'POST', { email: 'portal-employee@example.test', password, portal: 'employee' });
    assert.equal((await request('/auth/me')).user.role, 'employee');
    await request('/admin/dashboard', 'GET', null, 403);
    await request('/auth/logout', 'POST');
    await request('/auth/login', 'POST', { email: 'owner@example.test', password, portal: 'admin' });
  });
  let product, customer;
  await t.test('create, search, edit and uncategorise a product', async () => {
    const category = await request('/masters/categories', 'POST', { name: 'Test toys' });
    product = await request('/products', 'POST', { name: 'Test toy', category_id: category.id, selling_price: 100, gst_percent: 18, opening_stock: 10 });
    assert.equal((await request('/products?search=Test%20toy')).total, 1);
    await request(`/products/${product.id}`, 'PUT', { category_id: null, selling_price: 100 });
    assert.equal((await request(`/products/${product.id}`)).product.category_id, null);
    customer = await request('/sales/customers', 'POST', { name: 'Test customer', mobile: '9999999999' });
  });
  await t.test('cash sale records tax, stock, mixed locations and cash correctly', async () => {
    const rack = await request('/racks', 'POST', { code: 'TEST-RACK' });
    await q('INSERT INTO stock_locations (product_id,rack_id,qty) VALUES ($1,$2,1)', [product.id, rack.id]);
    const invoice = await request('/sales/invoices', 'POST', { items: [{ product_id: product.id, qty: 2 }], payments: [{ method: 'cash', amount: 236 }] });
    assert.equal(invoice.total, 236);
    assert.equal(invoice.balance, 0);
    assert.equal(invoice.status, 'paid');
    assert.equal(Number((await request(`/products/${product.id}`)).product.current_stock), 8);
    const moves = (await q("SELECT * FROM inventory_transactions WHERE ref_type='invoice' AND ref_id=$1 ORDER BY id", [invoice.id])).rows;
    assert.equal(moves.length, 2);
    assert.equal(moves.reduce((sum, m) => sum + Number(m.qty_out), 0), 2);
    assert.equal(Number(moves.at(-1).new_stock), 8);
    assert.equal(Number((await q('SELECT current_balance FROM cash_accounts')).rows[0].current_balance), 236);
    const detail = await request(`/sales/invoices/${invoice.id}`);
    assert.equal(detail.items[0].product_name, 'Test toy');
  });
  await t.test('credit requires a customer and does not add to cash', async () => {
    await request('/sales/invoices', 'POST', { items: [{ product_id: product.id, qty: 1 }] }, 400);
    const credit = await request('/sales/invoices', 'POST', { customer_id: customer.id, items: [{ product_id: product.id, qty: 1 }], payments: [] });
    assert.equal(credit.balance, 118);
    assert.equal(credit.status, 'credit');
    assert.equal(Number((await q('SELECT current_balance FROM cash_accounts')).rows[0].current_balance), 236);
    assert.equal(Number((await request('/sales/customers')).rows[0].outstanding), 118);
  });
  await t.test('invalid and oversold invoices roll back without changing stock or cash', async () => {
    for (const line of [{ qty: -1 }, { qty: 1, price: -5 }, { qty: 1, discount: 101 }, { qty: 'invalid' }, { qty: 100 }]) {
      await request('/sales/invoices', 'POST', { customer_id: customer.id, items: [{ product_id: product.id, ...line }] }, 400);
    }
    await request('/sales/invoices', 'POST', { items: [{ product_id: product.id, qty: 1 }], payments: [{ amount: -10, method: 'cash' }] }, 400);
    assert.equal(Number((await request(`/products/${product.id}`)).product.current_stock), 7);
    assert.equal((await q('SELECT count(*)::int AS count FROM sales_invoices')).rows[0].count, 2);
    await request(`/products/${product.id}`, 'PUT', { status: 'pending_verification' });
    await request('/sales/invoices', 'POST', { customer_id: customer.id, items: [{ product_id: product.id, qty: 1 }] }, 400);
  });
  await t.test('dashboard, settings and employee restrictions', async () => {
    await request('/admin/settings', 'PUT', { business_name: 'Test store' });
    assert.equal((await request('/admin/dashboard')).todaySales.count, 2);
    assert.equal((await request('/admin/settings')).find(s => s.key === 'business_name').value, 'Test store');
    await request('/admin/employees', 'POST', { name: 'Employee', email: 'employee@example.test', password });
    await request('/auth/logout', 'POST');
    await request('/auth/login', 'POST', { email: 'employee@example.test', password, portal: 'employee' });
    await request('/admin/dashboard', 'GET', null, 403);
    await request('/products', 'POST', { name: 'Forbidden' }, 403);
    assert.deepEqual(await request('/admin/tasks'), []);
  });
  await t.test('Android admin API rejects employees and accepts administrator sessions', async () => {
    await request('/mobile/auth/me', 'GET', null, 403);
    await request('/mobile/auth/login', 'POST', {email:'employee@example.test', password, portal:'employee'}, 403);
    await request('/mobile/auth/login', 'POST', {email:'employee@example.test', password, portal:'admin'}, 403);
    const native = await fetch(`${base}/api/auth/me`, {headers:{cookie, 'User-Agent':'UKZAdminAndroid/1.0'}});
    assert.equal(native.status,403);
    assert.equal((await request('/auth/me')).user.role,'employee');
    await request('/mobile/auth/login', 'POST', {email:'owner@example.test', password, portal:'admin'});
    assert.equal((await request('/mobile/auth/me')).user.role,'admin');
    assert.equal((await request('/mobile/health')).admin_app_version,1);
    assert.equal((await request('/mobile/admin/dashboard')).todaySales.count,2);
  });
});
