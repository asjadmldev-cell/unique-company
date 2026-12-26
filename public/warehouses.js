import {escapeHTML as h,money} from './ui.js';
import {photo} from './admin-features.js';

// A rack belongs to one godown. Every godown includes a General area for loose stock.
export async function locationPicker(api,select,value='',prefix='') {
 const [warehouses,racks]=await Promise.all([api('/warehouses'),api('/racks')]);
 const names=new Map(warehouses.rows.map(w=>[w.id,w.name]));
 return `<div class="location-picker">${select(prefix+'rack_id','Godown / rack',[['','Unassigned stock'],...racks.rows.filter(r=>r.is_active&&(!r.warehouse_id||names.has(r.warehouse_id))).map(r=>[r.id,`${names.get(r.warehouse_id)||'Unassigned'} · ${r.name||r.code} (${r.code})`])],value)}<div class="shelf-picker">${select(prefix+'shelf_id','Shelf (optional)',[['','Whole rack / general stock']])}</div></div>`;
}
export function bindLocationPicker(dialog,api,select,prefix='') {
 const rack=dialog.querySelector(`[name="${prefix}rack_id"]`),container=rack.closest('.location-picker').querySelector('.shelf-picker');let revision=0;
 const update=async()=>{const n=++revision;container.innerHTML=select(prefix+'shelf_id','Shelf (optional)',[['','Whole rack / general stock']]);try{if(!rack.value)return;const data=await api('/racks/'+rack.value);if(n!==revision||!dialog.isConnected)return;container.innerHTML=select(prefix+'shelf_id','Shelf (optional)',[['','Whole rack / general stock'],...data.shelves.map(s=>[s.id,`${s.code}${s.name?' · '+s.name:''}`])]);}catch(e){dialog.querySelector('.form-error').textContent=e.message;}};
 rack.addEventListener('change',update);update();
}
export function registerWarehouses(ctx){
 const {views,actions,routes,api,modal,field,select,table,pageHead,stat,button,icon,toast,can,renderRoute}=ctx;
 routes.splice(4,0,['warehouses','Godowns & racks','inventory.view','layers']);
 let current=null;
 const quantity=v=>Number(v||0).toLocaleString('en-IN',{maximumFractionDigits:2});
 views.warehouses=async paint=>{
  const id=new URLSearchParams(location.hash.split('?')[1]||'').get('id');
  if(id){
   const data=await api('/warehouses/'+encodeURIComponent(id));current=data;
   const {warehouse:w,racks,products}=data;
   paint(`<div class="godown-page"><a class="back-link" href="#warehouses">← All godowns</a>${pageHead(h(w.name),`${h(w.code)}${w.address?' · '+h(w.address):''}`,`${w.id&&can('inventory.manage')?button('Edit details','warehouse-edit'):''}${w.id&&can('racks.manage')?button('+ Add rack','rack-new','btn-primary'):''}`)}
    <div class="stat-grid three">${stat('Units here',quantity(products.reduce((n,p)=>n+Number(p.qty),0)))}${stat('Products',new Set(products.map(p=>p.product_id)).size,'pink')}${stat('Racks',racks.length,'amber')}</div>
    <section class="card"><div class="card-head"><h3>Racks & shelves</h3></div><div class="rack-strip">${racks.map(r=>`<button class="rack-tile" data-action="rack-details" data-id="${r.id}">${icon('layers')}<strong>${h(r.name||r.code)}</strong><small>${h(r.code)}</small><b>${quantity(r.stock_qty)} units</b><span>View shelves →</span></button>`).join('')||'<p class="muted">Stock without an assigned rack is listed below.</p>'}</div></section>
    <section class="card mt16"><div class="card-head"><h3>Stock at this location</h3><span class="muted small">Tap a photo to enlarge</span></div>${table(['Product','Rack / shelf','Available','Unit price',''],products.map(p=>[`<div class="catalogue-product">${photo(p)}<div><strong>${h(p.name)}</strong><small>${h(p.sku)}</small></div></div>`,`${h(p.rack_name||p.rack_code||'Unassigned')}${p.shelf_code?' / '+h(p.shelf_code):''}`,`${quantity(p.qty)} ${h(p.unit)}`,money(p.selling_price),can('inventory.manage')?button('Transfer','warehouse-transfer','btn-outline btn-sm',`data-id="${p.location_id}"`):'']),'No stock here yet. Add opening stock to this godown or transfer stock from another location.')}</section></div>`);
   return;
  }
  current=null;const data=await api('/warehouses');const total=data.rows.reduce((n,w)=>n+Number(w.stock_qty),Number(data.unassigned.qty));
  paint(`<div class="godown-page">${pageHead('Godowns & racks','Know where every product is kept. Transfer stock between locations without changing the total.',can('inventory.manage')?button('+ Add godown','warehouse-new','btn-primary'):'')}
   <div class="stat-grid three">${stat('Godowns',data.rows.length)}${stat('Total units',quantity(total),'pink')}${stat('Unassigned units',quantity(data.unassigned.qty),'amber')}</div>
   <div class="godown-grid">${data.rows.map(w=>`<a class="godown-card" href="#warehouses?id=${w.id}"><span class="godown-icon">${icon('layers')}</span><span class="godown-code">${h(w.code)}</span><h3>${h(w.name)}</h3><p>${h(w.address||'Godown & stock storage')}</p><div class="godown-count"><strong>${quantity(w.stock_qty)}</strong><span>units in stock</span></div><footer><span>${w.product_count} products · ${w.rack_count} racks</span>${icon('arrow')}</footer></a>`).join('')}
   <a class="godown-card unassigned" href="#warehouses?id=unassigned"><span class="godown-icon">${icon('box')}</span><span class="godown-code">TO BE PLACED</span><h3>Unassigned stock</h3><p>Existing stock without a godown. Open to transfer it to the correct location.</p><div class="godown-count"><strong>${quantity(data.unassigned.qty)}</strong><span>units to organise</span></div><footer><span>${data.unassigned.products} products</span>${icon('arrow')}</footer></a></div>
   ${!data.rows.length?'<div class="banner mt16">Start with your actual godown name. Its General area is created automatically; add racks as needed.</div>':''}</div>`);
 };
 actions['warehouse-new']=()=>modal('Add godown',`${field('name','Godown name','','text','required maxlength="120" placeholder="e.g. Main store"')}${field('code','Unique godown code','','text','required minlength="2" maxlength="16" pattern="[-a-zA-Z0-9]+" placeholder="e.g. GD-01"')}${field('address','Address / description','','text','maxlength="500"')}`,'Create godown',async body=>{const w=await api('/warehouses',{method:'POST',body});toast('Godown and general storage area created.');location.hash='warehouses?id='+w.id;});
 actions['warehouse-edit']=()=>{const w=current.warehouse;modal('Edit godown',field('name','Godown name',w.name,'text','required maxlength="120"')+field('address','Address / description',w.address,'text','maxlength="500"'),'Save details',async body=>{await api('/warehouses/'+w.id,{method:'PUT',body});toast('Godown updated.');await renderRoute();});};
 actions['rack-new']=()=>{const w=current.warehouse;modal('Add rack',`<p class="muted">Godown: ${h(w.name)}</p>${field('code','Unique rack code','','text','required maxlength="32" placeholder="e.g. GD-01-R1"')}${field('name','Rack name','','text','required maxlength="120" placeholder="e.g. Toys rack"')}`,'Add rack',async body=>{await api('/racks',{method:'POST',body:{...body,warehouse_id:w.id}});toast('Rack created.');await renderRoute();});};
 actions['rack-details']=async el=>{const d=await api('/racks/'+el.dataset.id);modal(d.rack.name||d.rack.code,`<p class="muted">${h(d.rack.code)} · ${d.shelves.length} shelves</p>${table(['Shelf','Name','Units'],d.shelves.map(s=>[h(s.code),h(s.name||'—'),quantity(s.stock_qty)]),'No shelves yet. Products can also be stored directly on this rack.')}${can('racks.manage')?`<h4 class="mt16">Add a shelf</h4>${field('code','Shelf code','','text','required maxlength="32" placeholder="e.g. S-01"')}${field('name','Shelf name','','text','maxlength="120"')}`:''}`,can('racks.manage')?'Add shelf':null,async body=>{await api('/racks/'+d.rack.id+'/shelves',{method:'POST',body});toast('Shelf created.');await renderRoute();});};
 actions['warehouse-transfer']=async el=>{
  const p=current.products.find(p=>String(p.location_id)===el.dataset.id);if(!p)return;
  const picker=await locationPicker(api,select,'','to_');
  const dialog=modal('Transfer stock',`<div class="transfer-product">${photo(p,'static-photo')}<div><strong>${h(p.name)}</strong><p>${h(current.warehouse.name)} · ${h(p.rack_name||'Unassigned')}${p.shelf_code?' / '+h(p.shelf_code):''}</p><b>${quantity(p.qty)} ${h(p.unit)} available</b></div></div><h4>Move to</h4>${picker}${field('qty','Quantity',1,'number',`required min="0.01" step="0.01" max="${Number(p.qty)}"`)}${field('remarks','Transfer note','','text','required maxlength="500" placeholder="e.g. Move to shop floor"')}<p class="muted small">This moves existing stock. Your total inventory stays the same.</p>`,'Transfer stock',async body=>{await api('/inventory/transfer',{method:'POST',body:{...body,product_id:p.product_id,from_rack_id:p.rack_id,from_shelf_id:p.shelf_id}});toast('Stock transferred. Both location balances updated.');await renderRoute();});bindLocationPicker(dialog,api,select,'to_');
 };
 actions['stock-add']=async()=>{
  const picker=await locationPicker(api,select);
  const dialog=modal('Add stock',`${field('search','Find product','','search','placeholder="Product name or SKU"')}<div id="stock-options" class="mb12"><p class="muted small">Search to choose a product.</p></div>${picker}${field('qty','Quantity to add',1,'number','required min="0.01" step="0.01"')}${field('remarks','Reason','','text','required maxlength="500"')}`,'Add stock',async body=>{if(!body.product_id)throw new Error('Choose a product first.');await api('/inventory/adjust',{method:'POST',body:{...body,qty:Number(body.qty),type:'adjustment'}});toast('Stock added to the selected location.');await renderRoute();});bindLocationPicker(dialog,api,select);
 };
}
