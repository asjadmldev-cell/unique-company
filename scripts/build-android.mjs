import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
const root=path.resolve(import.meta.dirname,'..');
const privateDir=path.join(root,'.local/android-signing');await fs.mkdir(privateDir,{recursive:true,mode:0o700});
const credentialsFile=path.join(privateDir,'signing.json');let signing;
try{signing=JSON.parse(await fs.readFile(credentialsFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;signing={storePassword:randomBytes(24).toString('base64url'),keyPassword:randomBytes(24).toString('base64url')};signing.keyPassword=signing.storePassword;await fs.writeFile(credentialsFile,JSON.stringify(signing),{mode:0o600,flag:'wx'});}
const java=process.env.UKZ_JAVA_HOME||'/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home';
const sdk=process.env.ANDROID_SDK_ROOT||'/opt/homebrew/share/android-commandlinetools';
const keystore=path.join(privateDir,'admin-release.jks');
const env={...process.env,JAVA_HOME:java,UKZ_KEYSTORE:keystore,UKZ_STORE_PASSWORD:signing.storePassword,UKZ_KEY_PASSWORD:signing.keyPassword};
async function run(command,args,options={}){await new Promise((resolve,reject)=>{const child=spawn(command,args,{cwd:root,env,stdio:'inherit',...options});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(command+' failed with exit '+code)));});}
try{await fs.access(keystore);}catch{await run(path.join(java,'bin/keytool'),['-genkeypair','-keystore',keystore,'-storetype','JKS','-storepass:env','UKZ_STORE_PASSWORD','-keypass:env','UKZ_KEY_PASSWORD','-alias','ukz-admin','-keyalg','RSA','-keysize','3072','-validity','10000','-dname','CN=Unique Kids Zone Admin, O=Unique Kids Zone, C=IN']);await fs.chmod(keystore,0o600);}
await run(path.join(root,'node_modules/.bin/esbuild'),['node_modules/qrcode/lib/browser.js','--bundle','--format=esm','--platform=browser','--minify','--outfile=public/vendor/qr.js']);
await fs.cp(path.join(root,'public'),path.join(root,'android/app/src/main/assets'),{recursive:true});
await fs.writeFile(path.join(root,'android/local.properties'),'sdk.dir='+sdk+'\n');
const gradle=process.env.UKZ_GRADLE||path.join(root,'android/gradlew');
await run(gradle,[':app:assembleRelease','--console=plain'],{cwd:path.join(root,'android')});
const output=path.join(root,'artifacts/Unique-Kids-Zone-Admin-v1.0.0.apk');await fs.mkdir(path.dirname(output),{recursive:true});await fs.copyFile(path.join(root,'android/app/build/outputs/apk/release/app-release.apk'),output);
await run(path.join(sdk,'build-tools/35.0.0/apksigner'),['verify','--verbose',output]);
console.log('Release APK: '+output);
