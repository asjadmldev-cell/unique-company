import {createReadCache} from './read-cache.js';
import {mobileMode,offlineMode,nativeMode,saveFile} from './mobile.js';
import {registerMobile,mobileShell,localSetup} from './mobile-ui.js';
const offlineApi=offlineMode?(await import('/offline-store.js')).offlineApi:null;
import {registerPOS} from './pos.js';
import {registerWarehouses,locationPicker,bindLocationPicker} from './warehouses.js';
import { registerFeatures, photo } from './admin-features.js';
import { escapeHTML as h, money } from './ui.js';

const root = document.querySelector('#app');
const state = { user: null, loginPortal: mobileMode?'admin':'employee', cart: [], customer: '', payment: 'cash', invoiceDate:'', transactionId:'', productQuery: '', productPage: 1, category: '', stock: '', status: '' };
let routeVersion = 0;
const can = permission => !permission || state.user?.role === 'admin' || (permission !== 'admin.only' && state.user?.permissions?.includes(permission));
const date = value => value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const badge = value => `<span class="badge ${['paid', 'active', 'done'].includes(value) ? 'green' : ['cancelled', 'archived'].includes(value) ? 'red' : 'purple'}">${h(String(value || '—').replaceAll('_', ' '))}</span>`;
const button = (label, action, cls = 'btn-outline', attrs = '') => `<button type="button" class="btn ${cls}" data-action="${action}" ${attrs}>${label}</button>`;
const field = (name, label, value = '', type = 'text', attrs = '') => `<label class="field"><span>${label}</span><input class="input" name="${name}" type="${type}" value="${h(value)}" ${attrs}></label>`;
const select = (name, label, options, value = '') => `<label class="field"><span>${label}</span><select class="input" name="${name}" aria-label="${h(label)}">${options.map(([id, text]) => `<option value="${h(id)}" ${String(id) === String(value) ? 'selected' : ''}>${h(text)}</option>`).join('')}</select></label>`;
const card = (title, body) => `<section class="card"><div class="card-head"><h3>${title}</h3></div><div class="card-body">${body}</div></section>`;
const table = (headers, rows, empty = 'No records yet.') => `<div class="table-wrap"><table class="tbl"><thead><tr>${headers.map(t => `<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(cells => `<tr>${cells.map((c,i) => `<td data-label="${h(headers[i])}">${c ?? '—'}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
const pageHead = (title, subtitle, actions = '') => `<div class="page-head"><div class="grow"><h2>${title}</h2><p>${subtitle}</p></div>${actions}</div>`;
const stat = (label, value, cls = '', glyph = 'box', note = '') => `<div class="stat ${cls}"><div class="stat-top"><span class="stat-icon">${icon(glyph)}</span><span class="s-label">${label}</span></div><div class="s-value">${value}</div>${note ? `<div class="s-sub">${note}</div>` : ''}</div>`;
const routes = [
  ['dashboard', 'Overview', 'reports.view', 'home'],
  ['pos', 'Point of sale', 'pos.billing', 'cart'],
  ['products', 'Products', 'products.view', 'box'],
  ['inventory', 'Inventory', 'inventory.view', 'layers'],
  ['invoices', 'Invoices', 'invoices.view', 'file'],
  ['customers', 'Customers', 'customers.view', 'users'],
  ['tasks', 'My tasks', null, 'check'],
  ['notifications', 'Notifications', null, 'bell'],
  ['settings', 'Store settings', 'settings.manage', 'settings'],
];
const paths = {
  home: '<path d="m3 10 9-7 9 7v10H3Z"/><path d="M9 20v-7h6v7"/>',
  cart: '<path d="M3 3h2l3 12h11l2-8H6"/><circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/>',
  box: '<path d="m12 3 9 5v9l-9 5-9-5V8Z M3 8l9 5 9-5 M12 13v9 M7 5l10 6"/>',
  layers: '<path d="m12 3 10 5-10 5L2 8Z M2 12l10 5 10-5 M2 16l10 5 10-5"/>',
  file: '<path d="M14 2H5v20h14V7Z M14 2v6h5 M8 12h8 M8 16h8"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 22v-3a7 7 0 0 1 14 0v3 M17 4a4 4 0 0 1 0 8 M19 15a6 6 0 0 1 3 5"/>',
  check: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m7 12 3 3 7-7"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M9 21h6"/>',
  refresh: '<path d="M20 7v5h-5 M4 17v-5h5 M6 7a7 7 0 0 1 12-2l2 3 M4 16l2 3a7 7 0 0 0 12-2"/>',
  arrow: '<path d="M4 12h16 M14 6l6 6-6 6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3 M12 14v3"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m3 7 9 6 9-6"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4 M17 3v4 M3 11h18 M8 15h2 M14 15h2"/>',
  wallet: '<path d="M20 8V5H6a3 3 0 0 0 0 6h15v9H6a3 3 0 0 1-3-3V8 M16 14h5"/>',
  menu: '<path d="M4 6h16 M4 12h16 M4 18h16"/>',
  exit: '<path d="M9 4H4v16h5 M9 12h12 M16 7l5 5-5 5"/>',
  sparkle: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/>',
  settings: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.box}</svg>`;

const pendingReads=new Map();
let interactionVersion=0,backgroundRendering=false,prefetchSession=null;
const cacheable=path=>/^\/(?:products(?:\?|\/lookup\?)|masters\/categories$|sales\/(?:billing-customers$|invoices\?|customers\?)|warehouses$|admin\/dashboard$|crm\/overview$)/.test(path);
const reads=createReadCache(path=>requestApi(path));
function clearReads(){reads.clear();pendingReads.clear();}
for(const event of ['input','change','click'])document.addEventListener(event,e=>{if(e.target.closest('#content,dialog'))interactionVersion++;},true);
function api(path,options={}) {
  const method=options.method||'GET';
  if(method!=='GET'){clearReads();return requestApi(path,options).finally(clearReads);}
  if(path==='/auth/me')clearReads();
  if(!offlineMode&&state.user&&cacheable(path)&&!options.signal){
    const version=routeVersion,interaction=interactionVersion;
    return reads.read(path,{revalidate:!backgroundRendering,onUpdate:()=>{
      if(version===routeVersion&&interaction===interactionVersion&&!document.querySelector('dialog[open]')&&!document.querySelector('#content input:focus,#content select:focus'))renderRoute({background:true});
    },onError:error=>{
      if(version!==routeVersion||!state.user)return;
      if(error.status===403){clearReads();document.querySelector('#content').innerHTML=`<div class="banner err" role="alert">${h(error.message)}</div>`;}
      else if(!document.querySelector('.sync-notice'))document.querySelector('#content')?.insertAdjacentHTML('afterbegin',`<div class="banner err sync-notice" role="status">Could not refresh. Showing the last loaded records. ${button('Retry','refresh','btn-outline btn-sm')}</div>`);
    }});
  }
  if(options.signal)return requestApi(path,options);
  if(pendingReads.has(path))return pendingReads.get(path);
  const pending=requestApi(path,options).finally(()=>{if(pendingReads.get(path)===pending)pendingReads.delete(path);});pendingReads.set(path,pending);return pending;
}
function prefetchPages(){
  if(offlineMode||!state.user||prefetchSession===state.user)return;
  const user=state.user;prefetchSession=user;
  const requests=[['products.view','/products?'+new URLSearchParams({search:'',page:1,category_id:'',low:'',status:''})],['pos.billing','/products/lookup?'+new URLSearchParams({q:'',category_id:'',page:1,limit:12})],['invoices.view','/sales/invoices?'],['customers.view','/sales/customers?search='],['products.view','/masters/categories'],['pos.billing','/sales/billing-customers'],['pos.billing','/warehouses']].filter(([permission])=>can(permission)).map(([,path])=>path);
  setTimeout(async()=>{for(const path of requests){if(state.user!==user)return;try{await reads.prefetch(path);}catch{/* Navigation retries and reports errors normally. */}}},150);
}
async function requestApi(path, { method = 'GET', body, ...options } = {}) {
  const sessionAtStart=state.user;
  if(offlineMode){try{return await offlineApi(path,{method,body});}catch(error){if(error.status===401&&state.user){state.user=null;state.cart=[];state.customer='';state.billingDraft=null;routeVersion++;document.querySelector('dialog')?.close();login('Your session has expired. Sign in to continue.');}throw error;}}
  let response;
  try {
    response = await fetch(`${mobileMode?'/api/mobile':'/api'}${path}`, { ...options, method, credentials: 'same-origin', headers: body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
  } catch { throw new Error('Unable to connect. Check your connection and try again.'); }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && state.user && state.user===sessionAtStart) {
      state.user = null;
      state.cart = [];state.customer='';state.billingDraft=null;state.posCustomer=null;state.transactionId='';
      routeVersion++;
      document.querySelector('dialog')?.close();
      login('Your session has expired. Please sign in again.');
    }
    const error = new Error(data?.error || `Request failed (${response.status}). Please try again.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function toast(message, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  const toasts = document.querySelector('#toast-root');
  while (toasts.children.length >= 3) toasts.firstElementChild.remove();
  toasts.append(el);
  setTimeout(() => el.remove(), 5000);
}

function login(message = '') {
  clearReads();prefetchSession=null;
  const portalLabel = state.loginPortal === 'admin' ? 'Admin' : 'Employee';
  const liveApp = mobileMode && !offlineMode;
  const signInLabel = liveApp ? 'Sign in' : `Sign in as ${portalLabel}`;
  document.title = liveApp ? 'Unique Kids Zone' : `${portalLabel} Login · Unique Kids Zone`;
  root.innerHTML = `<main class="login-wrap">
    <div class="login-page-top"><div class="wordmark"><span class="brand-mark">${icon('cart')}</span><div>Unique Kids Zone<small>THE STORE WORKSPACE</small></div></div><span class="login-top-note">A little more organised. A lot more joy.</span></div>
    <div class="login-layout">
      <section class="login-story" aria-labelledby="brand-heading"><div class="story-eyebrow"><span></span> SMALL WONDERS. EVERY DAY.</div>
        <div class="story-logo-frame"><img class="login-logo" src="/assets/unique-kids-zone-logo.png" alt="Unique Kids Zone" width="1536" height="1024"><span class="story-spark spark-one" aria-hidden="true">${icon('sparkle')}</span><span class="story-spark spark-two" aria-hidden="true">${icon('sparkle')}</span></div>
        <h1 id="brand-heading">Big smiles.<br><span>Better store days.</span></h1><p class="story-intro">From the first toy on the shelf to the last happy customer. Bring your everyday store work together.</p>
        <div class="story-features"><div><span>${icon('box')}</span><p><strong>Stock, sorted.</strong><small>Keep every little thing in its place.</small></p></div><div><span>${icon('cart')}</span><p><strong>Billing, simplified.</strong><small>More time for the people who matter.</small></p></div></div>
        <div class="story-bottom"><span class="brand-dot"></span> Baby <i>·</i> Kids <i>·</i> Toys <i>·</i> Fashion <i>·</i> More</div>
      </section>
      <section class="login-card" aria-labelledby="login-heading"><div class="login-form-inner"><span class="eyebrow">SELECT YOUR WORKSPACE</span><fieldset class="login-portals"><legend>Choose your login</legend>${(mobileMode?[['admin','Admin','Your store, on your phone','lock']]:[['employee', 'Employee', 'Daily store work', 'users'], ['admin', 'Admin', 'Store management', 'lock']]).map(([value, label, description, glyph]) => `<label class="login-portal"><input type="radio" name="portal" value="${value}" form="login-form" aria-label="${label} Login" ${state.loginPortal === value ? 'checked' : ''} required><span class="portal-option"><span class="portal-icon">${icon(glyph)}<span class="portal-check" aria-hidden="true"></span></span><strong>${label} Login</strong><small>${description}</small></span></label>`).join('')}</fieldset><h2 id="login-heading">${liveApp?'Welcome back':portalLabel+' Login'}</h2><p class="sub" id="login-description">${state.loginPortal === 'admin' ? 'Sign in to manage your store, settings, and team.' : 'Sign in to access your assigned store work.'}</p>
        <form id="login-form"><label class="field"><span>Email address</span><span class="input-icon-wrap">${icon('mail')}<input class="input" name="email" type="email" required autocomplete="username" placeholder="you@uniquekidszone.com"></span></label>
        <label class="field"><span>Password</span><span class="input-icon-wrap">${icon('lock')}<input class="input" id="login-password" name="password" type="password" required autocomplete="current-password" placeholder="Enter your password">${button(icon('eye'), 'password-visibility', 'password-toggle', 'aria-label="Show password" aria-controls="login-password" aria-pressed="false"')}</span></label>
        <div id="login-error" role="alert">${message ? `<div class="banner err">${h(message)}</div>` : ''}</div><button class="btn btn-primary btn-lg btn-block login-submit" type="submit"><span>${signInLabel}</span>${icon('arrow')}</button></form>
        <div class="login-help">Need access to the store?<br><strong>Contact your store administrator.</strong></div><div class="login-foot">${icon('lock')} ${mobileMode?'Administrator access only':'Admin &amp; employee access'}</div>
      </div></section>
    </div><footer class="login-page-foot"><span>© ${new Date().getFullYear()} Unique Kids Zone</span><span>Made for your everyday.</span></footer>
  </main>`;
  document.dispatchEvent(new Event('ukz:ui-ready'));
  const portalInputs = [...document.querySelectorAll('.login-portals input')];
  portalInputs.forEach(input => input.addEventListener('change', () => {
    if (!input.checked) return;
    state.loginPortal = input.value;
    const label = input.value === 'admin' ? 'Admin' : 'Employee';
    document.title = `${label} Login · Unique Kids Zone`;
    document.querySelector('#login-heading').textContent = `${label} Login`;
    document.querySelector('#login-description').textContent = input.value === 'admin' ? 'Sign in to manage your store, settings, and team.' : 'Sign in to access your assigned store work.';
    document.querySelector('.login-submit').innerHTML = `<span>Sign in as ${label}</span>${icon('arrow')}`;
    document.querySelector('#login-error').textContent = '';
  }));
  document.querySelector('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, submit = form.querySelector('[type="submit"]');
    const credentials = Object.fromEntries(new FormData(form));
    submit.disabled = true; submit.textContent = 'Signing in…';
    portalInputs.forEach(input => input.disabled = true);
    document.querySelector('#login-error').textContent = '';
    try {
      pendingReads.clear();
      const result=await api('/auth/login', { method: 'POST', body: credentials });
      state.user = result.user || (await api('/auth/me')).user;
      shell(); await renderRoute();
    } catch (error) {
      document.querySelector('#login-error').innerHTML = `<div class="banner err">${h(error.message)}</div>`;
    } finally {
      submit.disabled = false;
      portalInputs.forEach(input => input.disabled = false);
      submit.innerHTML = `<span>${liveApp?'Sign in':'Sign in as '+(state.loginPortal === 'admin' ? 'Admin' : 'Employee')}</span>${icon('arrow')}`;
    }
  });
}

function shell() {
  const navGroup = (title, entries) => `<div class="nav-group-label">${title}</div>${entries.filter(r => can(r[2])).map(([id, label, , glyph]) => `<a href="#${id}" class="nav-item" data-route="${id}"><span class="ni-icon">${icon(glyph)}</span><span class="ni-label">${label}</span></a>`).join('')}`;
  root.innerHTML = `<a href="#content" class="skip-link" data-action="skip-content">Skip to content</a><div class="shell"><button type="button" class="sidebar-scrim" data-action="menu-close" aria-label="Close navigation" hidden></button><aside class="sidebar" id="main-sidebar"><div class="sidebar-head"><img class="sidebar-logo" src="/assets/unique-kids-zone-logo.png" alt="Unique Kids Zone" width="1536" height="1024"><span class="sidebar-workspace"><span class="brand-dot"></span> Store workspace</span></div><nav class="nav" aria-label="Main navigation">${navGroup('WORKSPACE', routes.slice(0, 6))}${navGroup('TEAM & SETTINGS', routes.slice(6))}</nav>${can('pos.billing') ? `<div class="sidebar-tip"><span>${icon('sparkle')}</span><strong>A little joy in every sale.</strong><a href="#pos">Start a new bill ${icon('arrow')}</a></div>` : ''}<div class="sidebar-foot"><div class="sidebar-user"><div class="avatar">${h(state.user.name.slice(0, 2).toUpperCase())}</div><div class="su-text"><div class="su-name">${h(state.user.name)}</div><div class="su-role">${h(state.user.role)}</div></div>${button(icon('exit'), 'logout', 'logout-btn', 'aria-label="Sign out" title="Sign out"')}</div></div></aside><div class="main"><header class="topbar">${button(icon('menu'), 'menu', 'icon-btn mobile-menu', 'aria-label="Toggle navigation" aria-controls="main-sidebar" aria-expanded="false"')}<div class="topbar-breadcrumb"><span>Workspace</span><span aria-hidden="true">/</span><h1 id="page-title">Overview</h1></div><div class="topbar-spacer"></div><span class="date-chip">${icon('calendar')}${date(new Date())}</span><a href="#notifications" class="icon-btn" aria-label="View notifications" title="Notifications">${icon('bell')}</a>${button(icon('lock'), 'password', 'icon-btn', 'aria-label="Change password" title="Change password"')}<span class="avatar topbar-avatar" title="${h(state.user.name)}">${h(state.user.name.slice(0, 2).toUpperCase())}</span></header><main id="content" class="content" tabindex="-1"></main><footer class="workspace-foot"><span>Unique Kids Zone <span aria-hidden="true">·</span> Store workspace</span><span>A little more joy, every day.</span></footer></div></div>`;
  setMenu(false);
  if(mobileMode)mobileShell({icon,state});
}

function setMenu(open) {
  const sidebar = document.querySelector('.sidebar');
  if (!sidebar) return;
  const mobile = window.matchMedia('(max-width: 760px)').matches;
  sidebar.classList.toggle('open', mobile && open);
  if (mobile && !open && sidebar.contains(document.activeElement)) document.querySelector('[data-action="menu"]').focus();
  sidebar.inert = mobile && !open;
  document.querySelector('.sidebar-scrim').hidden = !mobile || !open;
  document.querySelector('[data-action="menu"]').setAttribute('aria-expanded', String(mobile && open));
}

async function renderRoute(options={}) {
  backgroundRendering=options.background===true;
  if (!state.user) return;
  const version = ++routeVersion;
  const changedRoute=state.lastRoute!==location.hash;state.lastRoute=location.hash;
  const requested = location.hash.slice(1).split('?')[0];
  const route = routes.find(r => r[0] === requested && can(r[2])) || routes.find(r => can(r[2]));
  if (requested !== route[0]) history.replaceState(null, '', `#${route[0]}`);
  setMenu(false);
  document.querySelectorAll('[data-route]').forEach(el => {
    el.classList.toggle('active', el.dataset.route === route[0]);
    if (el.dataset.route === route[0]) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
  });
  document.body.dataset.route=route[0];
  if(mobileMode&&!['dashboard','pos','products','invoices','more'].includes(route[0])){const more=document.querySelector('.app-bottom-nav [data-route=more]');more?.classList.add('active');more?.setAttribute('aria-current','page');}
  document.querySelector('#page-title').textContent = mobileMode&&route[0]==='dashboard'?'Hi, '+state.user.name.split(' ')[0]+' 👋':route[1];
  if(mobileMode){let back=document.querySelector('.app-header-back');if(!back){back=document.createElement('button');back.type='button';back.className='btn icon-btn app-header-back';back.dataset.action='app-back';back.setAttribute('aria-label','Back to home');back.textContent='←';document.querySelector('.topbar').prepend(back);}back.hidden=['dashboard','more'].includes(route[0]);}
  document.title = `${route[1]} · Unique Kids Zone`;
  const content = document.querySelector('#content');
  if(!options.background)content.innerHTML = `<section class="route-skeleton" role="status" aria-label="Loading ${h(route[1])}"><strong>${h(route[1])}</strong><div class="skeleton-search"></div>${[1,2,3,4].map(()=>'<div class="skeleton-row"><i></i><span></span></div>').join('')}<small>Getting the latest store records…</small></section>`;
  const paint = html => { if (version === routeVersion && content.isConnected) {content.innerHTML = html;if(changedRoute){window.scrollTo(0,0);content.scrollTop=0;}document.dispatchEvent(new Event('ukz:ui-ready'));} };
  try { await views[route[0]](paint);if(version===routeVersion)prefetchPages(); }
  catch (error) { paint(`<div class="banner err" role="alert">${h(error.message)}</div>${button('Try again', 'refresh')}`); }
  finally {if(version===routeVersion)backgroundRendering=false;}
}

function modal(title, body, submitLabel, onSubmit, wide = false) {
  document.querySelector('dialog')?.remove();
  const previousFocus = document.activeElement;
  const el = document.createElement('dialog');
  el.className = `modal ${wide ? 'wide' : ''}`;
  el.setAttribute('aria-labelledby', 'dialog-title');
  el.innerHTML = `<form><div class="modal-head"><h3 id="dialog-title">${h(title)}</h3><button class="modal-x" type="button" data-close aria-label="Close dialog">×</button></div><div class="modal-body">${body}<div class="form-error mt12" role="alert"></div></div><div class="modal-foot"><button type="button" class="btn btn-outline" data-close>Close</button>${submitLabel ? `<button class="btn btn-primary" type="submit">${h(submitLabel)}</button>` : ''}</div></form>`;
  document.body.append(el);
  let busy = false;
  el.querySelectorAll('[data-close]').forEach(b => b.onclick = () => { if (!busy) el.close(); });
  el.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  el.addEventListener('close', () => { el.remove(); previousFocus?.focus(); });
  el.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!onSubmit || busy) return;
    const form = event.currentTarget;
    busy = true;
    const controls = [...el.querySelectorAll('button')];
    controls.forEach(b => b.disabled = true);
    el.querySelector('.form-error').textContent = '';
    try { await onSubmit(Object.fromEntries(new FormData(form)), form); el.close(); }
    catch (error) { el.querySelector('.form-error').innerHTML = `<div class="banner err">${h(error.message)}</div>`; }
    finally { busy = false; controls.forEach(b => b.disabled = false); }
  });
  el.showModal();
  return el;
}

const views = {
  async products(paint) {
    const params = new URLSearchParams({ search: state.productQuery, page: state.productPage, category_id: state.category, low: state.stock, status: state.status });
    const [result, categories] = await Promise.all([api(`/products?${params}`), api('/masters/categories')]);
    paint(`${pageHead('Product catalogue', `${result.total} products · Prices & stock`, `${can('excel.export') ? '<a class="btn btn-outline" href="/api/products/export">Export Excel</a>' : ''}${can('products.manage') ? button('+ Add product', 'product-new', 'btn-primary') : ''}`)}
      <form id="product-search" class="toolbar filter-bar"><input class="input search-input" name="search" aria-label="Search products" placeholder="Search name, SKU, or barcode" value="${h(state.productQuery)}"><details class="list-filters" ${state.category||state.stock||state.status?'open':''}><summary>Filters${state.category||state.stock||state.status?' · applied':''}</summary><div class="filter-options"><select class="input filter-input" name="category" aria-label="Category"><option value="">All categories</option>${categories.rows.map(c => `<option value="${c.id}" ${String(c.id) === state.category ? 'selected' : ''}>${h(c.name)}</option>`).join('')}</select><select class="input filter-input" name="stock" aria-label="Stock filter">${[['', 'All stock'], ['1', 'Low stock'], ['out', 'Out of stock']].map(([v,l]) => `<option value="${v}" ${state.stock === v ? 'selected' : ''}>${l}</option>`).join('')}</select><select class="input filter-input" name="status" aria-label="Product status">${[['', 'All statuses'], ['active', 'Active'], ['pending_verification', 'Pending verification'], ['archived', 'Archived']].map(([v,l]) => `<option value="${v}" ${state.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>${can('excel.export')?'<a class="mobile-export-link" href="/api/products/export">Export catalogue to Excel →</a>':''}</details><button class="btn btn-primary">Search</button></form>
      <section class="mobile-product-list card">${result.rows.length?result.rows.map(p=>`<article class="mobile-product-row">${photo(p)}<div><strong>${h(p.name)}</strong><small>${h(p.sku)}</small><span>Stock: ${Number(p.current_stock)} ${h(p.unit)} ${p.status==='active'?'':badge(p.status)}</span></div><aside><strong>${p.selling_price===null?'Not set':money(p.selling_price)}</strong>${can('products.manage')?button('Edit','product-edit','btn-outline btn-sm',`data-id="${p.id}" aria-label="Edit ${h(p.name)}"`):''}</aside></article>`).join(''):'<p class="empty">No matching products.</p>'}</section>
      <section class="card desktop-product-table">${table(['Product', 'Category', 'Selling price', 'Stock', 'Status', ''], result.rows.map(p => [`<div class="catalogue-product">${photo(p)}<div><strong>${h(p.name)}</strong><div class="muted small">${h(p.sku)}</div></div></div>`, h(p.category_name || 'Uncategorised'), p.selling_price === null ? '<span class="muted">Not set</span>' : money(p.selling_price), `<span class="badge ${Number(p.current_stock) <= Number(p.min_stock) ? 'amber' : 'green'}">${h(p.current_stock)} ${h(p.unit)}</span>`, badge(p.status), can('products.manage') ? button('Edit', 'product-edit', 'btn-outline btn-sm', `data-id="${p.id}"`) : '']), 'No matching products. Try a different search.')}</section>
      <div class="toolbar mt16"><span class="muted grow">Page ${result.page} of ${Math.max(1, Math.ceil(result.total / result.limit))}</span>${button('Previous', 'product-prev', 'btn-outline', result.page <= 1 ? 'disabled' : '')}${button('Next', 'product-next', 'btn-outline', result.page * result.limit >= result.total ? 'disabled' : '')}</div>`);
  },
  async inventory(paint) {
    const [s, transactions] = await Promise.all([api('/inventory/summary'), api('/inventory/transactions?limit=50')]);
    paint(`${pageHead('Inventory', 'Current stock and the latest 50 stock movements.', `${!offlineMode?'<a class="btn btn-outline" href="#warehouses">Godowns & racks →</a>':''}${can('inventory.manage')?button('+ Add stock','stock-add','btn-primary'):''}`)}<div class="stat-grid">${stat('Products', h(s.products))}${stat('Units on hand', h(s.total_units), 'pink')}${stat('Low stock', h(s.low_stock), 'amber')}${stat('Out of stock', h(s.out_of_stock), 'red')}</div><section class="card">${table(['Date', 'Product', 'Movement', 'In', 'Out', 'Balance', 'Location / remarks'], transactions.rows.map(t => [date(t.created_at), h(t.product_name), badge(t.txn_type), h(t.qty_in), h(t.qty_out), h(t.new_stock), `<strong>${h(t.rack_code||'Unassigned')}${t.shelf_code?' / '+h(t.shelf_code):''}</strong><div class="muted small">${h(t.remarks||'')}</div>`]), 'Stock movements will appear when products are received or sold.')}</section>`);
  },
  async invoices(paint) {
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    const result = await api(`/sales/invoices?${params}`);
    paint(`${pageHead('Sales invoices', 'Generate, download and print branded retail receipts.',can('pos.billing')?'<a class="btn btn-primary" href="#pos">+ Generate receipt</a>':'')}<form id="invoice-search" class="toolbar filter-bar"><input class="input search-input" name="search" aria-label="Search invoices" placeholder="Invoice number or customer" value="${h(params.get('search') || '')}"><details class="list-filters" ${params.get('from')||params.get('to')?'open':''}><summary>Date range${params.get('from')||params.get('to')?' · applied':''}</summary><div class="filter-options"><label class="field"><span>From date</span><input class="input filter-input" type="date" name="from" aria-label="From date" value="${h(params.get('from') || '')}"></label><label class="field"><span>To date</span><input class="input filter-input" type="date" name="to" aria-label="To date" value="${h(params.get('to') || '')}"></label></div></details><button class="btn btn-primary">Search</button></form><section class="mobile-record-list" aria-label="Invoices">${result.rows.length?result.rows.map(i=>`<article class="record-row"><header><strong>${h(i.invoice_no)}</strong>${badge(i.status)}</header><div class="record-main"><div><h3>${h(i.customer_name||'Walk-in customer')}</h3><small>${date(i.date)}</small></div><strong class="record-amount">${money(i.total)}</strong></div><footer><span>Paid ${money(i.paid)} · Due ${money(i.balance)}</span>${button('View receipt','invoice','btn-outline btn-sm',`data-id="${i.id}"`)}</footer></article>`).join(''):'<p class="empty">No invoices match your search.</p>'}</section><section class="card desktop-record-table">${table(['Invoice', 'Date', 'Customer', 'Total', 'Paid', 'Balance', 'Status', ''], result.rows.map(i => [h(i.invoice_no), date(i.date), h(i.customer_name || 'Walk-in customer'), money(i.total), money(i.paid), money(i.balance), badge(i.status), button('View', 'invoice', 'btn-outline btn-sm', `data-id="${i.id}"`)]), 'No invoices match your search.')}</section>`);
  },
  async customers(paint) {
    const term = new URLSearchParams(location.hash.split('?')[1] || '').get('search') || '';
    const result = await api(`/sales/customers?search=${encodeURIComponent(term)}`);
    paint(`${pageHead('Customers', 'Customer details and outstanding balances.', button('+ Add customer', 'customer-new', 'btn-primary'))}<form id="customer-search" class="toolbar filter-bar"><input class="input search-input" name="search" aria-label="Search customers" placeholder="Name, mobile, or email" value="${h(term)}"><button class="btn btn-primary">Search</button></form><section class="card">${table(['Customer', 'Mobile', 'Email', 'Total sales', 'Outstanding'], result.rows.map(c => [`<strong>${h(c.name)}</strong>`, h(c.mobile || '—'), h(c.email || '—'), money(c.total_sales), money(c.outstanding)]), 'No customers yet. Add a customer to track their purchases.')}</section>`);
  },
  async tasks(paint) {
    const tasks = await api('/admin/tasks');
    paint(`${pageHead('My tasks', 'Keep track of assigned store work.')}<section class="card">${table(['Task', 'Assigned to', 'Due date', 'Status', ''], tasks.map(t => [`<strong>${h(t.title)}</strong><div class="muted small">${h(t.description)}</div>`, h(t.assigned_to_name), date(t.due_date), badge(t.status), button('Update', 'task', 'btn-outline btn-sm', `data-id="${t.id}" data-status="${h(t.status)}"`)]), 'You’re all caught up. No tasks have been assigned.')}</section>`);
  },
  async notifications(paint) {
    const result = await api('/admin/notifications');
    paint(`${pageHead('Notifications', `${result.unread} unread store alerts`, button('Mark all read', 'notifications-read', 'btn-outline', !result.unread ? 'disabled' : ''))}<section class="card">${table(['Alert', 'Details', 'Date', 'Status'], result.rows.map(n => [h(n.title), h(n.message), date(n.created_at), n.is_read ? '<span class="muted">Read</span>' : badge('unread')]), 'No alerts. Stock notifications will appear here.')}</section>`);
  },
  async settings(paint) {
    const settings = Object.fromEntries((await api('/admin/settings')).map(s => [s.key, s.value]));
    paint(`${pageHead('Store settings', 'Business details shown on customer receipts.')}<section class="card"><form id="settings-form" class="card-body"><div class="form-grid">${field('business_name', 'Business name', settings.business_name, 'text', 'required')}${field('business_phone', 'Phone number', settings.business_phone)}${field('business_address', 'Address', settings.business_address)}${field('business_email','Receipt email',settings.business_email,'email')}${field('business_website','Website · receipt QR',settings.business_website||'https://uniquekidszone.com','url','required')}${field('business_gstin', 'GSTIN', settings.business_gstin)}${field('invoice_prefix', 'Invoice prefix', settings.invoice_prefix || 'INV-', 'text', 'required')}${field('invoice_footer', 'Receipt footer', settings.invoice_footer)}</div><button class="btn btn-primary" type="submit">Save settings</button><div class="form-error mt12" role="alert"></div></form></section>`);
  },
};

async function editProduct(id) {
  const [categories, record] = await Promise.all([api('/masters/categories'), id ? api(`/products/${id}`) : Promise.resolve({ product: {} })]);
  const p = record.product;
  const locationFields=!id&&!offlineMode?await locationPicker(api,select):'';
  const dialog = modal(id ? 'Edit product' : 'Add product', `<div class="form-grid">${field('name', 'Product name', p.name, 'text', 'required maxlength="200"')}${field('sku', 'SKU · automatic if blank', p.sku)}${field('barcode', 'Barcode · automatic if blank', p.barcode)}${select('category_id', 'Category', [['', 'Uncategorised'], ...categories.rows.map(c => [c.id, c.name])], p.category_id)}${field('selling_price', 'Selling price (₹, before GST)', p.selling_price, 'number', 'min="0" step="0.01"')}${field('purchase_price', 'Purchase price (₹)', p.purchase_price, 'number', 'min="0" step="0.01"')}${field('mrp', 'MRP (₹)', p.mrp, 'number', 'min="0" step="0.01"')}${field('gst_percent', 'GST (%)', p.gst_percent || 0, 'number', 'min="0" max="100" step="0.01"')}${field('unit', 'Unit', p.unit || 'pcs', 'text', 'required')}${field('min_stock', 'Low stock threshold', p.min_stock || 0, 'number', 'min="0" step="0.01"')}${!id ? field('opening_stock', 'Opening stock', 0, 'number', 'min="0" step="0.01"') : select('status', 'Status', [['active', 'Active'], ['pending_verification', 'Pending verification'], ['archived', 'Archived']], p.status)}</div>${locationFields}<div class="product-image-editor">${photo(p, 'editor-photo')}<div class="grow">${field('image_url','Image URL or uploaded photo',p.image_url,'text','placeholder="https://…"')}${field('image_file','Upload product photo','','file','accept="image/png,image/jpeg,image/webp"')}<p class="muted small">PNG, JPEG or WebP · maximum 5 MB. Uploading replaces the photo when you save.</p></div></div>`, 'Save product', async (body, form) => {
    body.name = body.name.trim();
    if (!body.name) throw new Error('Enter a product name.');
    const imageFile=form.elements.image_file.files[0];
    if(imageFile){if(imageFile.size>5*1024*1024)throw new Error('Image must be 5 MB or smaller.');const upload=new FormData();upload.append('image',imageFile);body.image_url=(await api('/crm/product-image',{method:'POST',body:upload})).image_url;}
    delete body.image_file;
    if(body.image_url && !(/^\/uploads\//.test(body.image_url)||/^https?:\/\//i.test(body.image_url)||(offlineMode&&/^data:image\/(png|jpeg|webp);base64,/.test(body.image_url))))throw new Error('Use a valid https image URL or upload a photo.');
    body.category_id = body.category_id || null;
    await api(id ? `/products/${id}` : '/products', { method: id ? 'PUT' : 'POST', body });
    toast('Product saved.'); await renderRoute();
  }, true);
  if(locationFields)bindLocationPicker(dialog,api,select);
  let previewURL;
  dialog.querySelector('[name="image_file"]').addEventListener('change',event=>{const file=event.target.files[0];if(!file)return;if(previewURL)URL.revokeObjectURL(previewURL);previewURL=URL.createObjectURL(file);dialog.querySelector('.editor-photo').innerHTML=`<img src="${previewURL}" alt="Selected product photo">`;});
  dialog.addEventListener('close',()=>{if(previewURL)URL.revokeObjectURL(previewURL);});
}

async function showInvoice(id) {
  const receipt=await api(`/crm/invoices/${id}/receipt`);
  state.receiptId=id;
  const el=modal(receipt.invoice_no,`<div class="receipt-preview-toolbar no-print">${button('Print receipt','print','btn-primary')}${offlineMode?button('Save PDF / Print','print','btn-outline'):`<a class="btn btn-outline" href="${mobileMode?'/api/mobile':'/api'}/crm/invoices/${id}/pdf" download>Download PDF</a>`}${can('messages.manage')&&receipt.customer_id?button('Share on WhatsApp','receipt-whatsapp','btn-outline',`data-id="${id}"`):''}</div><p class="receipt-preview-note no-print">A4 retail receipt · QR opens ${h(receipt.website)}. Print in colour for the sample styling.</p><div class="receipt-preview-viewport">${receipt.markup}</div>`,null,null,true);
  el.classList.add('receipt-dialog');
  const viewport=el.querySelector('.receipt-preview-viewport');const paper=el.querySelector('.retail-receipt');
  const fit=()=>{paper.style.zoom=String(Math.min(1,viewport.clientWidth/730));};
  const observer=new ResizeObserver(fit);observer.observe(viewport);fit();el.addEventListener('close',()=>observer.disconnect());
}

const actions = {
  refresh: () => {clearReads();return renderRoute();},
  'skip-content': () => document.querySelector('#content').focus(),
  menu: () => setMenu(!document.querySelector('.sidebar').classList.contains('open')),
  'menu-close': () => { setMenu(false); document.querySelector('[data-action="menu"]').focus(); },
  'password-visibility'(el) {
    const input = document.querySelector('#login-password');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    el.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    el.setAttribute('aria-pressed', String(show));
  },
  async logout() {
    pendingReads.clear();
    await api('/auth/logout', { method: 'POST' });
    state.user = null; state.cart = []; state.customer = ''; state.payment = 'cash';state.billingDraft=null;state.posCustomer=null;state.transactionId='';
    routeVersion++; login();
  },
  password() {
    modal('Change password', `${field('currentPassword', 'Current password', '', 'password', 'required autocomplete="current-password"')}${field('newPassword', 'New password', '', 'password', 'required minlength="6" autocomplete="new-password"')}`, 'Change password', async body => {
      await api('/auth/change-password', { method: 'POST', body }); toast('Password changed.');
    });
  },
  'product-new': () => editProduct(),
  'product-edit': el => editProduct(el.dataset.id),
  'product-prev': () => { state.productPage = Math.max(1, state.productPage - 1); return renderRoute(); },
  'product-next': () => { state.productPage++; return renderRoute(); },
  'customer-new'() {
    modal('Add customer', `${field('name', 'Customer name', '', 'text', 'required')}${field('mobile', 'Mobile number', '', 'tel')}${field('email', 'Email address', '', 'email')}${field('address', 'Address')}`, 'Save customer', async body => {
      if (!body.name.trim()) throw new Error('Enter a customer name.');
      await api('/sales/customers', { method: 'POST', body }); toast('Customer added.'); await renderRoute();
    });
  },
  async 'stock-add'() {
    modal('Add stock', `<p class="muted">Add verified stock to the unassigned inventory balance.</p>${field('search', 'Find product', '', 'search', 'placeholder="Type a product name or SKU"')}<div id="stock-options" class="mb12"><p class="muted small">Search to choose a product.</p></div>${field('qty', 'Quantity to add', 1, 'number', 'required min="0.01" step="0.01"')}${field('remarks', 'Reason', '', 'text', 'required')}`, 'Add stock', async body => {
      if (!body.product_id) throw new Error('Choose a product first.');
      await api('/inventory/adjust', { method: 'POST', body: { product_id: body.product_id, qty: Number(body.qty), type: 'adjustment', remarks: body.remarks } });
      toast('Stock added.'); await renderRoute();
    });
  },
  'photo-zoom'(el) {
    const img=el.querySelector('img');if(!img)return;
    const dialog=modal(img.alt||'Product photo',`<div class="photo-zoom-tools"><button type="button" class="btn btn-outline" data-zoom="out" aria-label="Zoom out">−</button><span id="zoom-level">100%</span><button type="button" class="btn btn-outline" data-zoom="in" aria-label="Zoom in">+</button><button type="button" class="btn btn-outline" data-zoom="reset">Reset</button></div><div class="photo-zoom-stage"><img src="${h(img.src)}" alt="${h(img.alt)}"></div><p class="muted small">Tap + to zoom. Scroll to see the enlarged image.</p>`,null,null,true);
    let scale=1;const apply=()=>{dialog.querySelector('.photo-zoom-stage img').style.width=(scale*100)+'%';dialog.querySelector('#zoom-level').textContent=Math.round(scale*100)+'%';};
    dialog.querySelectorAll('[data-zoom]').forEach(b=>b.onclick=()=>{scale=b.dataset.zoom==='reset'?1:Math.min(4,Math.max(1,scale+(b.dataset.zoom==='in'?.5:-.5)));apply();});
  },
  invoice: el => showInvoice(el.dataset.id),
  print: () => nativeMode ? location.href='ukzadmin://print' : window.print(),
  task(el) {
    modal('Update task', select('status', 'Status', [['pending', 'Pending'], ['in_progress', 'In progress'], ['done', 'Done']], el.dataset.status), 'Save status', async body => {
      await api(`/admin/tasks/${el.dataset.id}`, { method: 'PUT', body }); toast('Task updated.'); await renderRoute();
    });
  },
  async 'notifications-read'() { await api('/admin/notifications/read-all', { method: 'POST' }); await renderRoute(); },
};

registerFeatures({views,actions,routes,api,modal,field,select,table,card,pageHead,stat,button,icon,badge,date,toast,state,can,renderRoute,showInvoice});
registerPOS({views,actions,api,modal,field,select,pageHead,button,icon,toast,state,can,renderRoute,showInvoice});
if(!offlineMode)registerWarehouses({views,actions,routes,api,modal,field,select,table,pageHead,stat,button,icon,toast,can,renderRoute});
if(mobileMode)registerMobile({views,actions,routes,api,modal,field,pageHead,button,icon,toast,state,renderRoute,showInvoice,setMenu});

document.addEventListener('click', async event => {
  const el = event.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const action = actions[el.dataset.action];
  if (!action) return;
  event.preventDefault();
  el.disabled = true;
  try { await action(el); } catch (error) { toast(error.message, 'error'); }
  finally { if (el.isConnected && el.dataset.action !== 'cart-add') el.disabled = false; }
});
document.addEventListener('change', event => {
  if (event.target.name === 'customer') state.customer = event.target.value;
  if (event.target.name === 'payment') {state.payment = event.target.value;const upi=document.querySelector('#upi-reference');if(upi)upi.hidden=state.payment!=='upi';}
  if(event.target.name==='invoice_date')state.invoiceDate=event.target.value;
  if(event.target.name==='transaction_id')state.transactionId=event.target.value;
});
let stockTimer, stockSearchVersion = 0;
document.addEventListener('input', event => {
  if(event.target.name==='transaction_id')state.transactionId=event.target.value;
  if (event.target.name !== 'search' || !event.target.closest('dialog')) return;
  clearTimeout(stockTimer);
  const term = event.target.value.trim();
  const options = document.querySelector('#stock-options');
  if(!options)return;
  const version = ++stockSearchVersion;
  options.innerHTML = '<p class="muted small" role="status">Searching…</p>';
  stockTimer = setTimeout(async () => {
    try {
      const { rows } = await api(`/products/lookup?q=${encodeURIComponent(term)}`);
      if (version !== stockSearchVersion || !options.isConnected) return;
      options.innerHTML = rows.length ? select('product_id', 'Product', [['', 'Select product'], ...rows.map(p => [p.id, `${p.name} (${p.sku})`])]) : '<p class="muted small">No products found.</p>';
    } catch (error) { if (version === stockSearchVersion && options.isConnected) options.textContent = error.message; }
  }, 250);
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!['product-search', 'invoice-search', 'customer-search', 'settings-form'].includes(form.id)) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('button[type="submit"], button:not([type])');
  if (submit?.disabled) return;
  if (submit) submit.disabled = true;
  try {
    if (form.id === 'product-search') {
      state.productQuery = values.search; state.category = values.category; state.stock = values.stock; state.status = values.status; state.productPage = 1;
      await renderRoute();
    } else if (form.id === 'invoice-search' || form.id === 'customer-search') {
      const next = `#${form.id === 'invoice-search' ? 'invoices' : 'customers'}?${new URLSearchParams(values)}`;
      if (location.hash === next) await renderRoute(); else location.hash = next;
    } else if (form.id === 'settings-form') {
      form.querySelector('.form-error').textContent = '';
      await api('/admin/settings', { method: 'PUT', body: values }); toast('Store settings saved.');

    }
  } catch (error) {
    const output = form.querySelector('.form-error');
    if (output) output.innerHTML = `<div class="banner err">${h(error.message)}</div>`; else toast(error.message, 'error');
  } finally { if (submit?.isConnected) submit.disabled = false; }
});
window.addEventListener('hashchange', renderRoute);
window.matchMedia('(max-width: 760px)').addEventListener('change', () => setMenu(false));
document.addEventListener('keydown', event => { if (event.key === 'Escape' && document.querySelector('.sidebar.open')) actions['menu-close'](); });
window.addEventListener('beforeunload', event => { if (state.cart.length) { event.preventDefault(); event.returnValue = ''; } });
// Render a usable sign-in form immediately; session restoration runs in parallel.
if(offlineMode && !(await api('/local/status')).initialized) {
 localSetup({root,api,async complete(){state.user=(await api('/auth/me')).user;shell();await renderRoute();}});
} else {
 login();
 const initialForm=document.querySelector('#login-form');let started=false;
 initialForm?.addEventListener('input',()=>{started=true;},{once:true});
 initialForm?.addEventListener('submit',()=>{started=true;},{once:true});
 api('/auth/me').then(async result=>{
   if(started||!initialForm?.isConnected)return;
   state.user=result.user;shell();await renderRoute();
 }).catch(()=>{/* Login stays usable even when session lookup is slow or the network is unavailable. */});
}

document.addEventListener('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&event.target.matches('[role=button][data-action=photo-zoom]')){event.preventDefault();event.target.click();}});
