'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {unusedArticleNumber}=require('../server-tools/linux/recovery/lib/postgresql-smoke-fixture');
const {normalizeTradeFotoSourceArticleKey}=require('../lib/tradefoto-article-source-profile');
test('a collision chooses another candidate and includes archived articles',async()=>{
 const routes=[],candidates=[900001,900002];
 const result=await unusedArticleNumber(async route=>{routes.push(route);return routes.length===1?{total:2,items:[{}]}:{total:0,items:[]};},{randomInt:()=>candidates.shift()});
 assert.equal(result,'900002');assert.deepEqual(routes,['/api/sales/articles?status=all&query=900001','/api/sales/articles?status=all&query=900002']);
 assert.equal(normalizeTradeFotoSourceArticleKey(result.padStart(13,'0')).articleNumber,result);
});
test('candidate exhaustion is bounded, fails closed and never writes articles',async()=>{
 let calls=0,candidate=900000;
 await assert.rejects(unusedArticleNumber(async route=>{assert.ok(route.startsWith('/api/sales/articles?status=all&query='));calls++;return {total:1,items:[{}]};},{randomInt:()=>candidate++}),{code:'PG_RECOVERY_FIXTURE_UNAVAILABLE'});
 assert.equal(calls,20);
 calls=0;await assert.rejects(unusedArticleNumber(async()=>{calls++;return {total:1,items:[{}]};},{randomInt:()=>900001}),{code:'PG_RECOVERY_FIXTURE_UNAVAILABLE'});assert.equal(calls,1);
});
test('invalid results and read errors are not mistaken for a free number',async()=>{
 for(const result of [null,{items:[]},{total:-1,items:[]},{total:0,items:null}])await assert.rejects(unusedArticleNumber(async()=>result),{code:'ERR_ASSERTION'});
 const error=new Error('synthetic read failure');await assert.rejects(unusedArticleNumber(async()=>{throw error;}),e=>e===error);
 await assert.rejects(unusedArticleNumber(async()=>({total:0,items:[]}),{randomInt:()=>1000000}),{code:'ERR_ASSERTION'});
});
test('fixture portal passwords satisfy the complete new-password policy even for draws without digit or symbol',()=>{
 const {fixturePassword}=require('../server-tools/linux/recovery/lib/postgresql-smoke-fixture');
 const {assertNewPassword}=require('../lib/portal-password-policy');
 // Production 2026-12-02: a 40-character base64url draw without '-'/'_' failed fixture-create.
 for(const [bytes,code] of [[Buffer.from('PostgreSQL Generalprobe 2026-1','latin1'),'PORTAL_PASSWORD_SPECIAL_REQUIRED'],[Buffer.alloc(30),'PORTAL_PASSWORD_DIGIT_REQUIRED']]){
  assert.equal(bytes.length,30);assert.throws(()=>assertNewPassword(bytes.toString('base64url')),{code});
  for(const pick of [0,9,3]){
   const value=fixturePassword({randomBytes:size=>{assert.equal(size,30);return bytes;},randomInt:limit=>Math.min(pick,limit-1)});
   assert.equal(value.slice(0,40),bytes.toString('base64url'));assert.equal(assertNewPassword(value).accepted,true);
  }
 }
 for(let attempt=0;attempt<2000;attempt++){
  const value=fixturePassword();
  assert.match(value,/^[A-Za-z0-9_-]{40}[0-9][-._~]$/);assert.equal(assertNewPassword(value).accepted,true,value);
 }
});
