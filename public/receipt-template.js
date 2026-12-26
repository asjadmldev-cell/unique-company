import {escapeHTML as h,money} from './ui.js';
const glyphs={
 pin:'<path d="M12 22s8-8 8-14a8 8 0 1 0-16 0c0 6 8 14 8 14Z"/><circle cx="12" cy="8" r="3"/>',
 phone:'<path d="M5 3 2 6c1 9 7 15 16 16l3-3-5-5-3 3a15 15 0 0 1-6-6l3-3Z"/>',
 mail:'<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 6 10 8L22 6"/>',
 globe:'<circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20M4 6h16M4 18h16"/>',
 file:'<path d="M4 2h16v20l-4-2-4 2-4-2-4 2Z M8 7h8M8 11h8M8 15h5"/>',
 calendar:'<rect x="3" y="5" width="18" height="17" rx="2"/><path d="M7 2v6m10-6v6M3 11h18M7 15h2m3 0h2m3 0h1M7 18h2m3 0h2"/>',
 clock:'<circle cx="12" cy="12" r="10"/><path d="M12 5v8h6"/>',
 user:'<circle cx="12" cy="7" r="5"/><path d="M2 22a10 10 0 0 1 20 0Z"/>',
 card:'<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 9h20M6 15h5"/>',
 shirt:'<path d="m8 3-6 4 3 6 3-1v10h8V12l3 1 3-6-6-4a4 4 0 0 1-8 0Z"/>',
 gift:'<path d="M3 10h18v12H3ZM2 6h20v5H2ZM12 6v16"/><path d="M12 6C0 6 7-4 12 6Zm0 0c12 0 5-10 0 0Z"/>',
 baby:'<circle cx="12" cy="13" r="9"/><path d="M9 5c-2-8 8-3 3 0M8 12h.01M16 12h.01M8 16q4 4 8 0"/>',
 bear:'<circle cx="5" cy="5" r="3"/><circle cx="19" cy="5" r="3"/><circle cx="12" cy="9" r="7"/><ellipse cx="12" cy="19" rx="7" ry="4"/><path d="M9 8h.01M15 8h.01M11 11h2M12 11v2"/>',
 plane:'<path d="M2 8 22 2l-6 20-5-8L2 8Zm9 6L22 2M11 14l-1 7 6-5"/>',
 star:'<path d="m12 2 3 6 7 1-5 5 1 8-6-4-6 4 1-8-5-5 7-1Z"/>',
};
const icon=name=>`<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${glyphs[name]||glyphs.gift}</svg>`;
const bad=message=>Object.assign(new Error(message),{status:400});
export function receiptWebsite(value){
 let url;try{url=new URL(value||'https://uniquekidszone.com');}catch{throw bad('Enter a valid store website URL in Settings');}
 if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw bad('Store website must use https:// or http://');
 return url.href;
}
export function renderReceipt({invoice:i,items,payments,settings:s},logo,qr,photos){
 const website=receiptWebsite(s.business_website);
 const when=new Date(i.date);const day=when.toLocaleDateString('en-GB',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',year:'numeric'});const time=when.toLocaleTimeString('en-US',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit'});
 const names={upi:'UPI',cash:'Cash',card:'Card',bank:'Bank transfer',credit:'Credit',split:'Split payment'};
 const method=payments.length>1?[...new Set(payments.map(p=>names[p.method]||p.method))].join(' + '):names[i.payment_mode]||i.payment_mode;
 const paid=i.status==='paid'&&Number(i.balance)<=.01;const status=paid?'Paid':i.status==='credit'?'Unpaid':i.status==='partial'?'Part paid':i.status==='cancelled'?'Cancelled':i.status==='returned'?'Returned':i.status;
 const refs=payments.filter(p=>p.transaction_id).map(p=>h(p.transaction_id));
 const discountPercent=Number(i.subtotal)>0?Number(i.discount)/Number(i.subtotal)*100:0;
 const gstRates=[...new Set(items.map(it=>Number(it.gst_percent)))];
 const description=it=>String(it.receipt_description||it.sku||'').slice(0,150);
 const markup=`<article class="receipt retail-receipt" aria-label="Retail invoice ${h(i.invoice_no)}">
 <header class="retail-brand"><span class="retail-corner left"></span><span class="retail-corner right"></span><span class="retail-doodle plane">${icon('plane')}</span><span class="retail-doodle star">${icon('star')}</span><img class="retail-logo" src="${logo}" alt="Unique Kids Zone"><div class="retail-contact">${s.business_address?`<p class="retail-address">${icon('pin')}<span>${h(s.business_address)}</span></p>`:''}<div class="retail-contact-line">${s.business_phone?`<span>${icon('phone')}${h(s.business_phone)}</span>`:''}${s.business_email?`<span>${icon('mail')}${h(s.business_email)}</span>`:''}<a href="${h(website)}">${icon('globe')}${h(new URL(website).host)}</a></div>${s.business_gstin?`<p class="retail-gstin">GSTIN: ${h(s.business_gstin)}</p>`:''}</div><div class="retail-title"><span>Retail Invoice</span></div></header>
 <section class="retail-meta"><div class="retail-invoice-number">${icon('file')}<span>Invoice No.<strong>${h(i.invoice_no)}</strong></span></div><div>${icon('calendar')}<span>Date<strong>${day}</strong></span></div><div>${icon('clock')}<span>Time<strong>${time}</strong></span></div><div>${icon('user')}<span>Cashier<strong>${h(i.employee_name||'—')}</strong></span></div></section>
 ${i.customer_name?`<div class="retail-customer"><strong>Customer:</strong> ${h(i.customer_name)}${i.customer_mobile?`<span> · ${h(i.customer_mobile)}</span>`:''}${i.customer_address?`<small>${h(i.customer_address)}</small>`:''}</div>`:''}
 <table class="retail-items"><colgroup><col style="width:5%"><col style="width:49%"><col style="width:8%"><col style="width:18%"><col style="width:20%"></colgroup><thead><tr><th>#</th><th>Item Description</th><th>Qty</th><th class="numeric">Unit Price</th><th class="numeric">Amount</th></tr></thead><tbody>${items.map((it,n)=>`<tr><td>${n+1}</td><td><div class="retail-item">${photos[n]?`<img src="${photos[n]}" alt="">`:'<span class="retail-no-photo"></span>'}<div><strong>${h(it.product_name)}</strong>${description(it)?`<small>${h(description(it))}</small>`:''}</div></div></td><td>${Number(it.qty)}</td><td class="numeric">${money(it.price)}</td><td class="numeric">${money(Number(it.qty)*Number(it.price))}</td></tr>`).join('')}</tbody></table>
 <section class="retail-summary"><a class="retail-qr" href="${h(website)}" aria-label="Scan to visit ${h(website)}"><img src="${qr}" alt="QR code linking to ${h(website)}"><span>Scan to<br>Visit Our<br>Store <b aria-hidden="true">⤶</b></span></a><div class="retail-totals"><div><span>Subtotal</span><strong>${money(i.subtotal)}</strong></div><div class="discount"><span>Discount${Number(i.discount)>0?` (${Number(discountPercent.toFixed(2))}%)`:''}</span><strong>${Number(i.discount)>0?'− ':''}${money(i.discount)}</strong></div><div><span>GST${gstRates.length===1?` (${gstRates[0]}%)`:' (mixed rates)'}</span><strong>${money(i.tax)}</strong></div><div class="grand-total"><span>Total Amount</span><strong>${money(i.total)}</strong></div>${!paid?`<div class="retail-balance"><span>Paid ${money(i.paid)}</span><strong>Balance ${money(i.balance)}</strong></div>`:''}</div></section>
 <section class="retail-payment ${paid?'is-paid':'is-unpaid'}"><div>${icon('card')}<span>Payment Method : <strong>${h(method)}</strong> <strong class="retail-payment-status">(${h(status)}) ${paid?'✓':''}</strong></span></div><div><strong>Transaction ID :</strong> <span>${refs.join(', ')||'—'}</span></div></section>
 <footer class="retail-footer"><div class="retail-thanks"><span class="retail-shopping" aria-hidden="true">🛍️</span><div><h2>Thank You!</h2><p>For Shopping With ${h(s.business_name||'Unique Kids Zone')}</p>${s.invoice_footer&&!/^thank you for shopping/i.test(s.invoice_footer)?`<small>${h(s.invoice_footer)}</small>`:''}</div><span class="retail-present" aria-hidden="true">🎁</span></div><div class="retail-category-bar">${[['baby','Baby Care'],['shirt','Kids Fashion'],['bear','Toys & Games'],['gift','Gifts & More']].map(([glyph,label])=>`<div>${icon(glyph)}<span>${label}</span></div>`).join('')}</div></footer>
 </article>`;
 return {markup,website,invoice_no:i.invoice_no,customer_id:i.customer_id};
}