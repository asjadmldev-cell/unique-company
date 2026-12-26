export const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = value => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(value) || 0);
export const round = value => Math.round(value * 100) / 100;
export function cartTotals(lines) {
  let subtotal = 0, tax = 0;
  for (const line of lines) {
    const qty = Number(line.qty), price = Number(line.selling_price), gst = Number(line.gst_percent || 0);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0 || !Number.isFinite(gst) || gst < 0) {
      throw new Error('Every item needs a valid quantity, selling price, and tax rate.');
    }
    subtotal += qty * price;
    tax += round(qty * price * gst / 100);
  }
  return { subtotal: round(subtotal), tax: round(tax), total: round(round(subtotal) + round(tax)) };
}
export function checkoutPayload(lines, customerId, paymentMode, options = {}) {
  if (!lines.length) throw new Error('Add at least one product to the bill.');
  if (!['cash', 'credit', 'upi'].includes(paymentMode)) throw new Error('Select a valid payment method.');
  if (paymentMode === 'credit' && !customerId && !options.customer) throw new Error('Select a customer for a credit sale.');
  for (const line of lines) {
    if (Number(line.qty) > Number(line.current_stock)) throw new Error(`Not enough stock for ${line.name}.`);
  }
  const transactionId=String(options.transaction_id||'').trim();
  if(paymentMode==='upi'&&!transactionId)throw new Error('Enter the UPI transaction ID after verifying payment.');
  if(transactionId.length>120)throw new Error('Transaction ID must be 120 characters or fewer.');
  const { total } = cartTotals(lines);
  return {
    customer_id: customerId || null,
    ...(options.customer?{customer:options.customer}:{}),
    items: lines.map(line => ({ product_id: line.id, qty: Number(line.qty), price: Number(line.selling_price), discount: 0 })),
    ...(options.invoice_date?{invoice_date:options.invoice_date}:{}),
    payments: paymentMode === 'credit' ? [] : [{method:paymentMode,amount:total,...(paymentMode==='upi'?{transaction_id:transactionId}:{})}],
  };
}
