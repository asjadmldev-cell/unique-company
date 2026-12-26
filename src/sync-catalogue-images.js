import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {q,pool} from './db.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const decode=s=>s.replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&amp;/g,'&');
const normalize=s=>decode(s).replace(/″/g,'inch').replace(/×/g,'x').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
// Reviewed against the store's listing titles; distinct colour variants keep their own source IDs.
const aliases={
 'Racing Elf Inertial Racing Car (Blue)':9479,'Racing Water Bomber 1:20 Scale RC Truck':9469,
 'ROXOR Offroad 4×4 Kids Electric Ride-On Jeep – Blue & Orange':9422,
 'ROXOR Offroad 4×4 Kids Electric Ride-On Jeep – White & Green':9417,
 'Thunder Galast 4×4 Kids Electric Ride-On Jeep – Army Green':9420,
 'Unicom Drive Kids Electric Ride-On Scooter – Yellow':9431,
 'Vintage Style Kids Electric Ride-On Scooter – Turquoise Blue':9427,
 'Space Bowling Set':9549,'Barbie Basics Model 06 Collectible Doll':170,
 'Happy Modern Fashion Doll Set – Listed variant 1':9514,'Happy Modern Fashion Doll Set – Listed variant 2':9506
};
async function main(){
 const catalogue=[];
 for(let page=1;page<=10;page++){
  const r=await fetch(`https://uniquekidszone.com/wp-json/wc/store/v1/products?per_page=100&page=${page}`,{signal:AbortSignal.timeout(45000)});
  if(!r.ok)throw new Error(`Catalogue request failed: ${r.status}`);
  const rows=await r.json();catalogue.push(...rows);if(rows.length<100)break;
 }
 const products=(await q("SELECT id,name,image_url FROM products WHERE deleted_at IS NULL")).rows;
 const report={source:'https://uniquekidszone.com/shop/',updated:[],preserved:[],unmatched:[],failed:[]};
 const dir=path.join(root,'public/uploads/products');await fs.mkdir(dir,{recursive:true});
 let next=0;
 async function worker(){while(next<products.length){const p=products[next++];
  if(p.image_url){report.preserved.push(p.name);continue;}
  const exact=catalogue.filter(c=>normalize(c.name)===normalize(p.name));
  const matches=aliases[p.name]?catalogue.filter(c=>c.id===aliases[p.name]):exact.length?exact:catalogue.filter(c=>normalize(c.name).startsWith(normalize(p.name)));
  const source=matches.length===1?matches[0]:null;if(!source?.images?.[0]?.src){report.unmatched.push(p.name);continue;}
  try{
   const url=new URL(source.images[0].src);if(url.hostname!=='uniquekidszone.com'||url.protocol!=='https:')throw new Error('Unexpected image host');
   const r=await fetch(url,{signal:AbortSignal.timeout(45000)});if(!r.ok)throw new Error(`Image HTTP ${r.status}`);
   const bytes=Buffer.from(await r.arrayBuffer());if(bytes.length>10*1024*1024)throw new Error('Image too large');
   const ext=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png':bytes[0]===255&&bytes[1]===216?'jpg':bytes.toString('ascii',8,12)==='WEBP'?'webp':null;
   if(!ext)throw new Error('Unsupported image format');
   const filename=`catalogue-${source.id}.${ext}`;await fs.writeFile(path.join(dir,filename),bytes);
   await q("UPDATE products SET image_url=$1,source_url=$2,source_id=$3,updated_at=now() WHERE id=$4 AND COALESCE(image_url,'')=''",[`/uploads/products/${filename}`,source.permalink,String(source.id),p.id]);
   report.updated.push({name:p.name,source:source.images[0].src});
  }catch(e){report.failed.push({name:p.name,error:e.message});}
 }}
 await Promise.all(Array.from({length:4},worker));
 await fs.mkdir(path.join(root,'.local'),{recursive:true});await fs.writeFile(path.join(root,'.local/catalogue-image-report.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({updated:report.updated.length,preserved:report.preserved.length,unmatched:report.unmatched,failed:report.failed}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(()=>pool.end());
