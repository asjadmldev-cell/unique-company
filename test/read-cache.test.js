import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadCache} from '../public/read-cache.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

test('cached reads paint immediately while revalidating, without sharing mutable product objects',async()=>{
 let calls=0;const update=deferred();const cache=createReadCache(async()=>++calls===1?{price:300}:update.promise);
 const initial=await cache.read('/products?');initial.price=0;
 let changed=false;const hit=await cache.read('/products?',{onUpdate:()=>{changed=true;}});
 assert.equal(hit.price,300);assert.equal(changed,false);assert.equal(calls,2);
 update.resolve({price:800});await update.promise;await new Promise(r=>setImmediate(r));
 assert.equal(changed,true);assert.equal((await cache.read('/products?',{revalidate:false})).price,800);
});
test('writes and logout invalidation cannot be undone by an older in-flight response',async()=>{
 const old=deferred();let calls=0;const cache=createReadCache(()=>++calls===1?old.promise:Promise.resolve({name:'New session'}));
 const pending=cache.read('/customers');cache.clear();
 assert.equal((await cache.read('/customers')).name,'New session');old.resolve({name:'Old session'});await pending;
 assert.equal((await cache.read('/customers',{revalidate:false})).name,'New session');
});
test('search keys are isolated; identical requests deduplicate and cache size is bounded',async()=>{
 let calls=0;const gate=deferred();const cache=createReadCache(async path=>{calls++;await gate.promise;return {path};},{limit:2});
 const a=cache.read('a'),b=cache.read('a');gate.resolve();await Promise.all([a,b]);assert.equal(calls,1);
 assert.equal((await cache.read('b')).path,'b');await cache.read('c');await cache.read('a');assert.equal(calls,4);
});
test('failed revalidation evicts the record, reports failure and never serves it on the next read',async()=>{
 let calls=0,error;const cache=createReadCache(async()=>{if(++calls>1)throw Object.assign(new Error('Forbidden'),{status:403});return {private:true};});
 await cache.read('list');await cache.read('list',{onError:e=>error=e});await new Promise(r=>setImmediate(r));
 assert.equal(error.status,403);await assert.rejects(cache.read('list'),/Forbidden/);
});
