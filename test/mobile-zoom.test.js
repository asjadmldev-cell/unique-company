import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {chromium} from 'playwright';

test('Android page scale stays fixed during pinch and double-tap; browser zoom remains available',async t=>{
 const app=express();app.get('/api/mobile/auth/me',(_req,res)=>res.status(401).json({error:'Sign in'}));app.use(express.static('public'));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 const browser=await chromium.launch();t.after(async()=>{await browser.close();await new Promise(r=>server.close(r));});
 for(const native of [true,false]){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,...(native?{userAgent:'Mozilla/5.0 UKZAdminAndroid/1.4.1'}:{})});
  const page=await context.newPage();page.on('dialog',d=>d.dismiss());
  await page.goto(`http://127.0.0.1:${server.address().port}/?app=admin`);await page.getByLabel('Email address',{exact:true}).waitFor();
  const client=await context.newCDPSession(page);
  const start=await page.evaluate(()=>visualViewport.scale);
  await client.send('Input.synthesizePinchGesture',{x:195,y:400,scaleFactor:2,gestureSourceType:'touch'});
  await page.waitForTimeout(200);
  const scale=await page.evaluate(()=>visualViewport.scale);
  if(native){
   assert.equal(start,1);assert.equal(scale,1,'Pinching must not enlarge the APK page');
   for(let i=0;i<2;i++)await client.send('Input.synthesizeTapGesture',{x:195,y:400,tapCount:2,gestureSourceType:'touch'});
   await page.waitForTimeout(200);assert.equal(await page.evaluate(()=>visualViewport.scale),1,'Double-tapping must not zoom');
   await page.getByLabel('Email address',{exact:true}).fill('zoom-check@example.test');
   assert.equal(await page.evaluate(()=>visualViewport.scale),1,'Focusing an input must keep the layout scale');
   await page.setViewportSize({width:390,height:480});
   await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
   assert.ok(await page.evaluate(()=>scrollY>0),'Normal vertical scrolling must work');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }else{
   assert.ok(scale>start+0.2,'Website browser zoom must remain enabled');
   assert.ok(!(await page.locator('meta[name=viewport]').getAttribute('content')).includes('user-scalable=no'));
  }
  await context.close();
 }
});
