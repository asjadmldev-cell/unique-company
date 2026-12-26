import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHTML, cartTotals, checkoutPayload } from '../public/ui.js';

const item = { id: 1, name: 'Toy', qty: 2, selling_price: '99.95', gst_percent: '18', current_stock: '5' };
test('escapes stored values before rendering text or attributes', () => {
  assert.equal(escapeHTML('<img src=x onerror="alert(1)"> & \'test\''), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;test&#39;');
});
test('cash bill uses rounded per-line tax and sends the displayed total', () => {
  const lines = [item, { ...item, id: 2, qty: 1, selling_price: '10.03', gst_percent: '5' }];
  assert.deepEqual(cartTotals(lines), { subtotal: 209.93, tax: 36.48, total: 246.41 });
  assert.equal(checkoutPayload(lines, '', 'cash').payments[0].amount, 246.41);
});
test('credit billing requires a customer and records no cash receipt', () => {
  assert.throws(() => checkoutPayload([item], '', 'credit'), /customer/);
  const payload = checkoutPayload([item], '7', 'credit');
  assert.equal(payload.customer_id, '7');
  assert.deepEqual(payload.payments, []);
  const inline = checkoutPayload([item], '', 'credit', {customer:{name:'Ajay', mobile:'9876543210'}});
  assert.equal(inline.customer.name, 'Ajay');
  assert.deepEqual(inline.payments, []);
});
test('rejects empty bills, unavailable stock and invalid numeric inputs', () => {
  assert.throws(() => checkoutPayload([], '', 'cash'), /at least one/);
  assert.throws(() => checkoutPayload([{ ...item, qty: 6 }], '', 'cash'), /stock/);
  for (const change of [{ qty: 0 }, { qty: NaN }, { selling_price: null }, { selling_price: Infinity }, { gst_percent: -1 }]) {
    assert.throws(() => cartTotals([{ ...item, ...change }]), /valid/);
  }
});
