import {mobileMode,offlineMode} from './mobile.js';
import {escapeHTML as h,money,cartTotals,checkoutPayload} from './ui.js';
import {photo} from './admin-features.js';
export function registerPOS({views,actions,api,modal,field,select,pageHead,button,icon,toast,state,can,renderRoute,showInvoice}){
 const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const draft=()=>state.billingDraft||(state.billingDraft={name:'',mobile:'',consent:false});
 let customers=[],products=new Map(),searchVersion=0,searchTimer;
 const query=()=>new URLSearchParams({q:state.posSearchTerm||'',category_id:state.posCategory||'',page:state.posPage||1,limit:12});
 const inCart=id=>state.cart.find(p=>Number(p.id)===Number(id))?.qty||0;
 const available=p=>p.status==='active'&&Number(p.selling_price)>0&&Number(p.current_stock)>inCart(p.id);
 const productCards=rows=>rows.length?rows.map(p=>{const qty=inCart(p.id);return `<article class="billing-product"><div class="billing-product-image">${photo(p,'billing-photo')}${qty?`<span class="in-bill-badge">${qty} in bill</span>`:''}</div><div class="billing-product-copy"><small>${h(p.category_name||'Store product')}</small><h3 title="${h(p.name)}">${h(p.name)}</h3><span class="billing-product-sku">${h(p.sku)}</span><div class="billing-product-bottom"><div><strong>${Number(p.selling_price)>0?money(p.selling_price):'Price not set'}</strong><span>${p.status!=='active'?'Needs verification':`${Number(p.current_stock)} ${h(p.unit||'pcs')} available`}</span></div>${button('+ Add','cart-add','btn-primary btn-sm',`data-id="${p.id}" aria-label="Add ${h(p.name)} to bill" ${available(p)?'':'disabled'}`)}</div></div></article>`;}).join(''):`<div class="billing-no-products">${icon('box')}<strong>No matching products</strong><p>Try a product name, SKU or another category.</p>${button('Show all products','pos-reset','btn-outline btn-sm')}</div>`;
 const pager=r=>`<span>Showing ${r.total?((r.page-1)*r.limit+1):0}–${Math.min(r.page*r.limit,r.total)} of ${r.total}</span><div>${button('Previous','pos-prev','btn-outline btn-sm',r.page<=1?'disabled':'')}${button('Next','pos-next','btn-outline btn-sm',r.page*r.limit>=r.total?'disabled':'')}</div>`;
 function remember(rows){for(const p of rows)products.set(Number(p.id),p);}
 async function loadProducts(){
  const el=document.querySelector('#pos-results');if(!el)return;const version=++searchVersion;
  el.setAttribute('aria-busy','true');
  try{const result=await api('/products/lookup?'+query());if(version!==searchVersion||!el.isConnected)return;remember(result.rows);el.innerHTML=productCards(result.rows);document.querySelector('#pos-pagination').innerHTML=pager(result);document.querySelector('#pos-count').textContent=`${result.total} products`;}
  catch(e){if(el.isConnected)toast(e.message,'error');}finally{if(version===searchVersion&&el.isConnected)el.removeAttribute('aria-busy');}
 }
 function fillCustomer(){
  const c=customers.find(c=>String(c.id)===String(state.customer));const values=c||draft();
  for(const key of ['name','mobile']){const input=document.querySelector(`[name="billing_${key}"]`);if(input){input.value=values[key]||'';input.readOnly=!!c;}}
  const consent=document.querySelector('[name="billing_consent"]');if(consent){consent.closest('label').hidden=!!c;consent.checked=draft().consent;}
  const help=document.querySelector('#billing-customer-help');if(help)help.textContent=c?'Existing customer selected. Their details will appear on this receipt.':'New name and mobile are saved to Customers when you complete the bill. Leave both blank for a walk-in sale.';
  const selection=document.querySelector('[name="customer"]');if(selection)selection.value=state.customer;
 }
 function renderCart(){
  const el=document.querySelector('#cart-lines');if(!el)return;
  const count=state.cart.reduce((n,p)=>n+Number(p.qty),0);
  const appCount=document.querySelector('#app-cart-count');if(appCount)appCount.textContent=count;
  document.querySelector('#bill-item-count').textContent=`${count} item${count===1?'':'s'}`;
  el.innerHTML=state.cart.length?`<div class="billing-lines-head"><span>Product / unit price</span><span>Qty</span><span>Amount</span></div>${state.cart.map(p=>`<div class="billing-line"><div class="billing-line-product">${photo(p,'line-photo')}<div><strong>${h(p.name)}</strong><small>${money(p.selling_price)} / ${h(p.unit||'pcs')}${Number(p.gst_percent)?` · GST ${Number(p.gst_percent)}%`:''}</small>${button('Remove','cart-remove','billing-remove',`data-id="${p.id}" aria-label="Remove ${h(p.name)} from bill"`)}</div></div><div class="billing-quantity">${button('−','cart-minus','qty-btn',`data-id="${p.id}" aria-label="Decrease ${h(p.name)} quantity"`)}<span>${Number(p.qty)}</span>${button('+','cart-plus','qty-btn',`data-id="${p.id}" aria-label="Increase ${h(p.name)} quantity" ${Number(p.qty)>=Number(p.current_stock)?'disabled':''}`)}</div><strong class="billing-line-amount">${money(Number(p.qty)*Number(p.selling_price))}</strong></div>`).join('')}`:`<div class="billing-cart-empty">${icon('cart')}<div><strong>Add products to this bill</strong><p>Choose a product on the left. Its price and total appear here automatically.</p></div></div>`;
  const totals=cartTotals(state.cart);document.querySelector('#cart-totals').innerHTML=`<div class="billing-total-row"><span>Subtotal · ${count} item${count===1?'':'s'}</span><strong>${money(totals.subtotal)}</strong></div><div class="billing-total-row"><span>GST</span><strong>${money(totals.tax)}</strong></div><div class="billing-grand-total"><span>Total amount</span><strong>${money(totals.total)}</strong></div>`;
  document.querySelector('[data-action="checkout"]').disabled=!state.cart.length;
  document.querySelectorAll('#pos-results [data-action="cart-add"]').forEach(b=>{const p=products.get(Number(b.dataset.id));if(p)b.disabled=!available(p);const card=b.closest('.billing-product');let badge=card.querySelector('.in-bill-badge');const qty=inCart(p.id);if(qty){if(!badge){badge=document.createElement('span');badge.className='in-bill-badge';card.querySelector('.billing-product-image').append(badge);}badge.textContent=`${qty} in bill`;}else badge?.remove();});
 }
 views.pos=async paint=>{
  const version=++searchVersion;
  const [customerResult,categories,result,warehouses]=await Promise.all([api('/sales/billing-customers'),api('/masters/categories'),api('/products/lookup?'+query()),offlineMode?Promise.resolve({rows:[]}):api('/warehouses')]);
  if(version!==searchVersion)return;customers=customerResult.rows;remember(result.rows);
  const selected=customers.find(c=>String(c.id)===String(state.customer));const values=selected||draft();
  paint(`<div class="billing-page" data-pane="products">${mobileMode?'<div class="app-pos-tabs"><button type="button" class="on" data-action="app-pos-products">Products</button><button type="button" data-action="app-pos-bill">Current bill <span id="app-cart-count">0</span></button></div>':''}${pageHead('Point of sale','Customer details, products and a ready-to-print receipt—all in one place.',can('invoices.view')?'<a class="btn btn-outline" href="#invoices">View receipts →</a>':'')}<div class="billing-layout"><section class="billing-catalogue"><header class="billing-catalogue-head"><div><span class="billing-step">1</span><h3>Choose your products</h3></div><span id="pos-count">${result.total} products</span></header><form id="pos-search" class="billing-search"><div>${icon('box')}<input class="input" name="query" aria-label="Find a product" placeholder="Search product, SKU or barcode…" value="${h(state.posSearchTerm||'')}" autocomplete="off"></div><button class="btn btn-primary">Find</button></form><div class="billing-category-filter">${select('pos_category','Category',[['','All categories'],...categories.rows.map(c=>[c.id,c.name])],state.posCategory||'')}<span>Click + Add to include a product</span></div><div id="pos-results" class="billing-products">${productCards(result.rows)}</div><footer id="pos-pagination" class="billing-pagination">${pager(result)}</footer></section>
  <section class="billing-bill"><header class="billing-bill-head"><div><span class="billing-step">2</span><h3>Current bill</h3><span id="bill-item-count">0 items</span></div>${button('Clear items','cart-clear','btn-outline btn-sm')}</header><div class="billing-customer"><div class="billing-section-title"><h4>Customer details</h4>${button('New customer','billing-new-customer','btn-outline btn-sm')}</div>${select('customer','Existing customer',[['','New / walk-in customer'],...customers.map(c=>[c.id,`${c.name}${c.mobile?' · '+c.mobile:''}`])],state.customer)}<div class="form-grid">${field('billing_name','Customer name',values.name,'text',`maxlength="200" placeholder="Enter full name" autocomplete="name" ${selected?'readonly':''}`)}${field('billing_mobile','Mobile number',values.mobile,'tel',`maxlength="20" placeholder="10-digit mobile number" autocomplete="tel" ${selected?'readonly':''}`)}</div><label class="billing-consent" ${selected?'hidden':''}><input type="checkbox" name="billing_consent" ${draft().consent?'checked':''}>Customer agrees to WhatsApp receipts and greetings</label><p id="billing-customer-help"></p>${button('+ Add customer & family details','pos-customer-new','billing-family-link')}</div>
  <div class="billing-cart"><div class="billing-section-title"><h4>Products in this bill</h4><span>Prices added automatically</span></div><div id="cart-lines"></div></div>
  <div class="billing-payment">${warehouses.rows.length?select('dispatch_warehouse','Dispatch godown',[['','All locations · automatic'],...warehouses.rows.map(w=>[w.id,w.name])],state.posWarehouse||''):''}<div class="form-grid">${select('payment','Payment',[['cash','Cash · paid in full'],['upi','UPI · payment received'],['credit','Credit · pay later']],state.payment)}${field('invoice_date','Receipt date',state.invoiceDate||today(),'date',`required max="${today()}"`)}</div><div id="upi-reference" ${state.payment==='upi'?'':'hidden'}>${field('transaction_id','UPI transaction ID',state.transactionId,'text','maxlength="120" placeholder="Verified UPI transaction reference"')}<p>Confirm payment in your bank or UPI app before completing the sale.</p></div><div id="cart-totals"></div>${button('Complete sale','checkout','btn-primary btn-lg btn-block')}<p class="billing-save-hint">${icon('file')} Save the bill, then print or download your receipt.</p></div></section></div></div>`);
  if(document.querySelector('#cart-lines')){fillCustomer();renderCart();}
 };
 actions['app-pos-products']=()=>{document.querySelector('.billing-page').dataset.pane='products';document.querySelectorAll('.app-pos-tabs button').forEach(b=>b.classList.toggle('on',b.dataset.action==='app-pos-products'));window.scrollTo(0,0);document.querySelector('#content').scrollTop=0;};
 actions['app-pos-bill']=()=>{document.querySelector('.billing-page').dataset.pane='bill';document.querySelectorAll('.app-pos-tabs button').forEach(b=>b.classList.toggle('on',b.dataset.action==='app-pos-bill'));window.scrollTo(0,0);document.querySelector('#content').scrollTop=0;};
 actions['billing-new-customer']=()=>{state.customer='';state.billingDraft={name:'',mobile:'',consent:false};fillCustomer();document.querySelector('[name="billing_name"]').focus();};
 actions['pos-reset']=()=>{state.posSearchTerm='';state.posCategory='';state.posPage=1;const input=document.querySelector('#pos-search [name="query"]');if(input)input.value='';const category=document.querySelector('[name="pos_category"]');if(category)category.value='';return loadProducts();};
 actions['pos-prev']=()=>{state.posPage=Math.max(1,(state.posPage||1)-1);return loadProducts();};actions['pos-next']=()=>{state.posPage=(state.posPage||1)+1;return loadProducts();};
 actions['cart-add']=el=>{const product=products.get(Number(el.dataset.id));if(!product)return;if(product.status!=='active')throw new Error('This product needs verification before billing.');if(!available(product))throw new Error('No more stock is available for this product.');const line=state.cart.find(p=>p.id===product.id);if(line)line.qty++;else state.cart.push({...product,qty:1});renderCart();};
 actions['cart-plus']=el=>{const p=state.cart.find(p=>String(p.id)===el.dataset.id);if(!p)return;if(p.qty+1>Number(p.current_stock))throw new Error('There is not enough stock available.');p.qty++;renderCart();};
 actions['cart-minus']=el=>{const p=state.cart.find(p=>String(p.id)===el.dataset.id);if(!p)return;p.qty--;state.cart=state.cart.filter(p=>p.qty>0);renderCart();};
 actions['cart-remove']=el=>{state.cart=state.cart.filter(p=>String(p.id)!==el.dataset.id);renderCart();};actions['cart-clear']=()=>{state.cart=[];renderCart();};
 actions.checkout=()=>{
  const name=document.querySelector('[name="billing_name"]').value.trim();const mobile=document.querySelector('[name="billing_mobile"]').value.trim();let customer;
  if(!state.customer&&(name||mobile||draft().consent)){
   if(!name||!mobile)throw new Error('Enter both the customer name and mobile number.');
   const digits=mobile.replace(/\D/g,'');if(/[^\d+\s()-]/.test(mobile)||digits.length<8||digits.length>15)throw new Error('Enter a valid customer mobile number.');
   const normalize=n=>{const d=String(n||'').replace(/\D/g,'');return d.length===10?'91'+d:d;};
   const existing=customers.find(c=>normalize(c.mobile)===normalize(mobile));if(existing){state.customer=String(existing.id);fillCustomer();toast('Existing customer matched by mobile number. Their saved name will be used.');}
   else customer={name,mobile,whatsapp_opt_in:draft().consent};
  }
  const invoiceDate=document.querySelector('[name="invoice_date"]').value;if(!invoiceDate||invoiceDate>today())throw new Error('Choose a valid receipt date, today or earlier.');
  const body=checkoutPayload(state.cart,state.customer,state.payment,{invoice_date:invoiceDate,transaction_id:document.querySelector('[name="transaction_id"]')?.value||'',customer});
  if(state.posWarehouse)body.warehouse_id=Number(state.posWarehouse);
  const totals=cartTotals(state.cart);const selected=customers.find(c=>String(c.id)===String(state.customer));const label=selected?.name||customer?.name||'Walk-in customer';const phone=selected?.mobile||customer?.mobile;
  const confirmation=state.payment==='credit'?'The full amount will be recorded as customer credit.':state.payment==='upi'?`Confirm the full UPI payment was received. Reference: ${h(body.payments[0].transaction_id)}`:'Confirm you have received the full amount in cash.';
  modal('Complete this sale?',`<div class="billing-confirm-customer"><strong>${h(label)}</strong>${phone?`<span>${h(phone)}</span>`:''}</div><p>Bill total: <strong>${money(totals.total)}</strong></p><p>Receipt date: <strong>${h(invoiceDate)}</strong></p><p>${confirmation}</p>`,state.payment==='credit'?'Record credit sale':state.payment==='upi'?'UPI received · complete sale':'Cash received · complete sale',async()=>{
   const invoice=await api('/sales/invoices',{method:'POST',body});
   for(const line of state.cart){const p=products.get(Number(line.id));if(p)p.current_stock=Number(p.current_stock)-line.qty;}
   state.cart=[];state.customer='';state.billingDraft={name:'',mobile:'',consent:false};state.payment='cash';state.transactionId='';state.posCustomer=null;
   if(customer&&invoice.customer_id)customers.push({id:invoice.customer_id,name:customer.name,mobile:customer.mobile});
   renderCart();fillCustomer();document.querySelector('[name="payment"]').value='cash';document.querySelector('#upi-reference').hidden=true;document.querySelector('[name="transaction_id"]').value='';
   toast(`Sale ${invoice.invoice_no} completed. Customer details saved.`);
   // Finish the saved-sale dialog before opening the receipt; failure cannot create a second sale.
   setTimeout(async()=>{try{await renderRoute();if(can('invoices.view'))await showInvoice(invoice.id);}catch(e){toast(`Sale saved. ${e.message}`,'error');}},0);
  });
 };
 document.addEventListener('submit',event=>{if(event.target.id!=='pos-search')return;event.preventDefault();clearTimeout(searchTimer);state.posSearchTerm=new FormData(event.target).get('query')||'';state.posPage=1;loadProducts();});
 document.addEventListener('input',event=>{
  if(event.target.name==='billing_name')draft().name=event.target.value;if(event.target.name==='billing_mobile')draft().mobile=event.target.value;
  if(event.target.closest('#pos-search')&&event.target.name==='query'){clearTimeout(searchTimer);state.posSearchTerm=event.target.value;state.posPage=1;searchTimer=setTimeout(loadProducts,220);}
 });
 document.addEventListener('change',event=>{
  if(event.target.name==='customer'&&event.target.closest('.billing-page')){state.customer=event.target.value;fillCustomer();}
  if(event.target.name==='dispatch_warehouse')state.posWarehouse=event.target.value;
  if(event.target.name==='billing_consent')draft().consent=event.target.checked;
  if(event.target.name==='pos_category'){state.posCategory=event.target.value;state.posPage=1;loadProducts();}
 });
}
