'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createImportMasterMemo,bindImportMasterMemo,importMasterMemo}=require('../lib/persistence/repositories/import-master-memo');
const {createDataImportProtection}=require('../lib/data-import-protection');
const protection=()=>createDataImportProtection({encryptionKey:crypto.randomBytes(32),indexKey:crypto.randomBytes(32),keyId:'synthetic'});
const record=(change={})=>({id:'record',scopeId:'scope',sourceInstance:'masters',sourceTable:'ARTIKEL_STAMM',identityHash:'a'.repeat(64),profileHash:'b'.repeat(64),revision:1,...change});
const segments=payload=>[{recordId:'record',kind:'core',dataClass:'internal_business',payload}];

test('a remembered master is found only for the identical header, ciphertext and import key',()=>{
  const memo=createImportMasterMemo(),key=protection(),value=Object.freeze({id:'record',revision:1,data:{}});
  bindImportMasterMemo(key,memo);
  importMasterMemo(key,record(),segments('cipher')).put(value);
  assert.equal(importMasterMemo(key,record(),segments('cipher')).get(),value);
  assert.equal(importMasterMemo(key,record({revision:2}),segments('cipher')).get(),null);
  assert.equal(importMasterMemo(key,record(),segments('cipheR')).get(),null);
  assert.equal(importMasterMemo(key,record(),[]).get(),null);
  const other=protection();bindImportMasterMemo(other,memo);
  assert.equal(importMasterMemo(other,record(),segments('cipher')).get(),null);
  memo.clear();
});

test('customers, personnel and readers outside an import are never remembered',()=>{
  const key=protection();
  assert.equal(importMasterMemo(key,record(),segments('cipher')),null);
  bindImportMasterMemo(key,createImportMasterMemo());
  for(const sourceTable of ['KUNDEN','MITARBEITER'])assert.equal(importMasterMemo(key,record({sourceTable}),segments('cipher')),null);
  for(const sourceTable of ['ARTIKEL_STAMM','FILIALEN'])assert.ok(importMasterMemo(key,record({sourceTable}),segments('cipher')));
});

test('the memo stays inside its size, drops the least recently used entry and empties itself when idle',async()=>{
  const memo=createImportMasterMemo({maximumBytes:100,idleMs:20});
  memo.put('a',1,40);memo.put('b',2,40);assert.equal(memo.get('a'),1);
  memo.put('c',3,40);
  assert.equal(memo.get('b'),null);assert.equal(memo.get('a'),1);assert.equal(memo.get('c'),3);assert.equal(memo.bytes,80);
  memo.put('large',4,101);assert.equal(memo.get('large'),null);assert.equal(memo.size,2);
  for(let i=0;i<50&&memo.size;i++)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(memo.size,0);assert.equal(memo.bytes,0);
});
