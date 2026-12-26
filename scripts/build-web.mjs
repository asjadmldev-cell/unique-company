import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,brotliCompressSync} from 'node:zlib';
import {build,transform} from 'esbuild';
const root=path.resolve(import.meta.dirname,'..'),pub=path.join(root,'public'),out=path.join(pub,'build');
await fs.mkdir(out,{recursive:true});
const template=await fs.readFile(path.join(pub,'index.template.html'),'utf8');
const cssFiles=[...template.matchAll(/<link rel="stylesheet" href="\/([^"]+)">/g)].map(m=>m[1]);
const css=(await transform((await Promise.all(cssFiles.map(file=>fs.readFile(path.join(pub,file),'utf8')))).join('\n'),{loader:'css',minify:true,target:'chrome100'})).code;
let js=(await build({entryPoints:[path.join(pub,'app.js')],bundle:true,external:['/offline-store.js'],write:false,minify:true,format:'esm',target:'es2022'})).outputFiles[0].text;
const logoHash=createHash('sha256').update(await fs.readFile(path.join(pub,'assets/unique-kids-zone-logo.png'))).digest('hex');
js=js.replaceAll('/assets/unique-kids-zone-logo.png','/assets/unique-kids-zone-logo.png?v='+logoHash);
async function asset(content,extension){const name=`app-${createHash('sha256').update(content).digest('hex').slice(0,16)}.${extension}`;await Promise.all([fs.writeFile(path.join(out,name),content),fs.writeFile(path.join(out,name+'.gz'),gzipSync(content)),fs.writeFile(path.join(out,name+'.br'),brotliCompressSync(content))]);return '/build/'+name;}
const [jsURL,cssURL]=await Promise.all([asset(js,'js'),asset(css,'css')]);
const html=template.replace(/<link rel="stylesheet"[^>]+>\n?/g,'').replace('</head>',`<link rel="preload" href="/assets/unique-kids-zone-logo.png?v=${logoHash}" as="image">\n<link rel="stylesheet" href="${cssURL}">\n<link rel="modulepreload" href="${jsURL}">\n</head>`).replace('/app.js',jsURL);
await fs.writeFile(path.join(pub,'index.html'),html);
console.log(`Web assets: ${Math.round(Buffer.byteLength(js)/1024)} KB JS, ${Math.round(Buffer.byteLength(css)/1024)} KB CSS; compressed and content-versioned.`);
