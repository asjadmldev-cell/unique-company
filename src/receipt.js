import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import QRCode from 'qrcode';
import {chromium} from 'playwright';
import {q} from './db.js';
import {bad} from './customer-service.js';
import {escapeHTML as h} from '../public/ui.js';
import {renderReceipt,receiptWebsite} from '../public/receipt-template.js';
import {storedProductImage} from './product-images.js';
export {receiptWebsite} from '../public/receipt-template.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const publicDir=path.join(root,'public');
async function localImage(url){
 if(!url||!/^\/(uploads\/products|assets)\/[\w .-]+\.(png|jpe?g|webp)$/i.test(url))return null;
 if(url.startsWith('/uploads/products/saved-')){
  const image=await storedProductImage(path.basename(url));
  return image?`data:${image.mime_type};base64,${image.data.toString('base64')}`:null;
 }
 try{const file=path.resolve(publicDir,'.'+url);if(!file.startsWith(publicDir+path.sep))return null;const bytes=await fs.readFile(file);if(bytes.length>10*1024*1024)return null;const ext=path.extname(file).toLowerCase();return `data:image/${ext==='.jpg'||ext==='.jpeg'?'jpeg':ext.slice(1)};base64,${bytes.toString('base64')}`;}catch{return null;}
}
export async function receiptData(id){
 const invoice=(await q(`SELECT si.*,c.name AS customer_name,c.mobile AS customer_mobile,c.address AS customer_address,u.name AS employee_name
 FROM sales_invoices si LEFT JOIN customers c ON c.id=si.customer_id LEFT JOIN users u ON u.id=si.created_by WHERE si.id=$1`,[id])).rows[0];
 if(!invoice)throw bad('Invoice not found',404);
 const items=(await q(`SELECT i.*,COALESCE(i.image_url,p.image_url) AS receipt_image,COALESCE(i.item_description,p.description) AS receipt_description FROM sales_invoice_items i LEFT JOIN products p ON p.id=i.product_id WHERE i.invoice_id=$1 ORDER BY i.id`,[id])).rows;
 const payments=(await q("SELECT method,amount,transaction_id,payment_no FROM payments WHERE ref_type='invoice' AND ref_id=$1 AND type='sale' ORDER BY id",[id])).rows;
 const settings=Object.fromEntries((await q("SELECT key,value FROM business_settings WHERE key IN ('business_name','business_address','business_phone','business_email','business_website','business_gstin','invoice_footer')")).rows.map(s=>[s.key,s.value]));
 return {invoice,items,payments,settings};
}
export async function receiptMarkup(id){
 const {invoice:i,items,payments,settings:s}=await receiptData(id);
 const website=receiptWebsite(s.business_website);
 const [logo,qr,photos]=await Promise.all([localImage('/assets/unique-kids-zone-logo.png'),QRCode.toDataURL(website,{errorCorrectionLevel:'M',margin:4,width:280,color:{dark:'#17131aff',light:'#ffffffff'}}),Promise.all(items.map(it=>localImage(it.receipt_image)))]);
 return renderReceipt({invoice:i,items,payments,settings:s},logo,qr,photos);
}
export async function receiptDocument(id){const [receipt,css]=await Promise.all([receiptMarkup(id),fs.readFile(path.join(publicDir,'receipt.css'),'utf8')]);return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${h(receipt.invoice_no)} · Unique Kids Zone</title><style>${css}</style></head><body class="receipt-document">${receipt.markup}</body></html>`;}
// Render the same HTML/CSS used by the preview. No external content is loaded.
export async function receiptPDF(id){
 const html=await receiptDocument(id);let browser;
 try{
  let launch={headless:true};
  if(process.env.RECEIPT_BROWSER_PATH)launch.executablePath=process.env.RECEIPT_BROWSER_PATH;
  else if(process.env.VERCEL){
   const {default:serverChromium}=await import('@sparticuz/chromium');
   launch={...launch,args:serverChromium.args,executablePath:await serverChromium.executablePath()};
  }
  browser=await chromium.launch(launch);
  const page=await browser.newPage({viewport:{width:794,height:1123},javaScriptEnabled:false});
  await page.route('**/*',route=>route.abort());await page.setContent(html,{waitUntil:'load'});await page.emulateMedia({media:'print'});
  return await page.pdf({format:'A4',printBackground:true,preferCSSPageSize:true,margin:{top:'8mm',bottom:'8mm',left:'8mm',right:'8mm'}});
 }finally{await browser?.close();}
}
