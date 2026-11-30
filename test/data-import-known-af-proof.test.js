'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const C=require('../lib/data-import-contract'),P=require('../lib/data-import-known-af-proof'),V=require('../lib/data-import-af-verifier');
const T=require('../lib/data-import-source-tolerance'),H=require('../lib/tradefoto-history-profiles'),F=require('../test-support/data-import-known-af-fixture');
const policy=C.freeze({protocol:P.FORMAT,descriptorSha256:'a'.repeat(64),completeTreeSha256:'b'.repeat(64)}),code=wanted=>e=>e?.code===wanted;
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function result(r){return {format:P.FORMAT,passed:true,binding:Object.fromEntries(['fileSha256','bytes','sourceSystem','sourceInstance','sourceTable','profileHash','applicationSchemaSha256','physicalContractSha256'].map(k=>[k,r[k]])),
  counts:{headerRows:r.declaredRows,logicalRows:r.expectedRows,uniqueLogicalRowIds:r.expectedRows},metadataMatchedBeforeRowCursor:true,physicalOrdinaryTable:true,externalLinksDenied:true,primaryIndexChecked:true,
  indexes:P.INDEX_NAMES.map(name=>({name,rows:r.expectedRows,uniqueRowIds:r.expectedRows,duplicates:0,extra:0,missing:0,exactCoverage:true})),allFourIndexesExact:true};}
const copy=x=>JSON.parse(JSON.stringify(x));
function request(buffer=F.sourceBuffer()){return {sourceId:'c'.repeat(64),scopeId:'synthetic-scope',ownerId:'synthetic-owner',sourceRevision:7,...P.KNOWN,
  fileSha256:hash(buffer),bytes:buffer.length,runId:'d'.repeat(64),declaredRows:2,expectedRows:3};}
function fakeVerifier(extra={}){return V.createKnownAfSourceVerifier({clock:()=>F.TIME,toolchain:policy,
  executor:async({request:r})=>({stdout:Buffer.from(JSON.stringify(result(r))),stderr:Buffer.alloc(0),exitCode:0}),...extra});}
async function fixture(t,tag=0){const eans=[1,2,3].map(n=>String(n).padStart(13,'0'));
  const stocks=eans.map((EAN,n)=>({...Object.fromEntries(H.tableFor('trade','ARTIKEL_FILIALEN').columns.map(c=>[c.name,null])),EAN,FilialID:1,FBestand:n+1}));
  const f=await F.fixture(t,{values:{ARTIKEL_STAMM:eans.map(EAN=>F.rawMaster('ARTIKEL_STAMM',{EAN,Artikelbezeichnung:'Synthetic item'})),
    FILIALEN:[F.rawMaster('FILIALEN',{FilialID:'1'})],ARTIKEL_FILIALEN:stocks},counts:{ARTIKEL_FILIALEN:2}});
  f.options.acceptedVerifierAssets=[policy];f.reload();const buffer=F.sourceBuffer();buffer[4000]=tag;
  let source=await f.upload(Buffer.from(buffer));source=await f.finish(source,'review');return {...f,buffer,source,get runtime(){return f.runtime;},reload:()=>f.reload()};}
async function attach(f){const r=await f.runtime.verificationRequest(f.getSession,f.source.id);assert(r);const evidence=await fakeVerifier().verify({request:r,buffer:f.buffer});
  const source=await f.runtime.attachIndependentCountProof(f.getSession,f.source.id,{expectedRevision:r.sourceRevision,evidence});return {r,evidence,source};}

test('closed known-AF helper protocol rejects wrong counts, scope and coverage',()=>{
 const r=request(),valid=result(r);assert.equal(P.helperResult(valid,r),valid);
 const changes=[x=>x.binding.profileHash='0'.repeat(64),x=>x.binding.bytes++,x=>x.counts.headerRows++,x=>x.counts.logicalRows++,
  x=>x.counts.uniqueLogicalRowIds--,x=>x.externalLinksDenied=false,x=>x.indexes[0].missing=1,x=>x.indexes[1].duplicates=1,
  x=>x.indexes[2].rows--,x=>x.indexes[3].name='Unknown',x=>x.indexes.reverse(),x=>x.indexes.push(copy(x.indexes[0])),
  x=>x.untrusted='extra',x=>x.binding.sourcePath='must-never-appear',x=>x.counts.headerRows=2.5,x=>x.passed='true'];
 for(const change of changes){const bad=copy(valid);change(bad);assert.throws(()=>P.helperResult(bad,r));}
 assert.throws(()=>P.request({...r,sourceTable:'Other'}));assert.throws(()=>P.request({...r,declaredRows:3}));
 assert.deepEqual(P.verificationSummary({sourceRow:{},sourceData:{kind:'trade',complete:false,tables:[{name:P.KNOWN.sourceTable,profileHash:P.KNOWN.profileHash,run:{gates:['SOURCE_ROW_COUNT_MISMATCH']}}]},registry:[]}),{required:false,verified:false});
});
test('verifier is lazy, verifies bytes before its explicit executor and brands only validated closed results',async()=>{
 let calls=0;const bytes=F.sourceBuffer(),r=request(bytes),v=fakeVerifier({executor:async({request:r})=>{calls++;return {stdout:Buffer.from(JSON.stringify(result(r))),stderr:Buffer.alloc(0),exitCode:0};}});
 assert.equal(calls,0);const bad=Buffer.from(bytes);bad[4000]^=1;await assert.rejects(v.verify({request:r,buffer:bad}),code('IMPORT_SOURCE_HASH_MISMATCH'));assert.equal(calls,0);
 const controller=new AbortController();controller.abort();await assert.rejects(v.verify({request:r,buffer:bytes,signal:controller.signal}),code('IMPORT_SOURCE_INTERRUPTED'));
 const value=await v.verify({request:r,buffer:bytes});assert.equal(calls,1);assert.equal(V.assertVerifiedHelperEvidence(value),value);assert(Object.isFrozen(value));assert(Object.isFrozen(value.result.indexes));
 assert.throws(()=>V.assertVerifiedHelperEvidence(copy(value)),code('IMPORT_SOURCE_PROOF_UNTRUSTED'));
 await assert.rejects(V.createKnownAfSourceVerifier({assetRoot:path.join(__dirname,'missing-known-af-assets'),appRoot:path.resolve(__dirname,'..')}).verify({request:r,buffer:bytes}),code('IMPORT_SOURCE_VERIFIER_UNAVAILABLE'));
 for(const reply of [{stdout:Buffer.from('{}'),stderr:Buffer.alloc(0),exitCode:0},{stdout:Buffer.from(JSON.stringify(result(r))),stderr:Buffer.from('bounded technical failure'),exitCode:0},
   {stdout:Buffer.alloc(65537),stderr:Buffer.alloc(0),exitCode:0},{stdout:Buffer.from(JSON.stringify(result(r))+'\n{}'),stderr:Buffer.alloc(0),exitCode:0}])
  await assert.rejects(fakeVerifier({executor:async()=>reply}).verify({request:r,buffer:bytes}));
});
test('source AEAD loader rejects tamper/foreign source, unavailable policy and destroyed keys',async()=>{
 const protection=require('../lib/data-import-protection').createDataImportProtection({encryptionKey:Buffer.alloc(32,7),indexKey:Buffer.alloc(32,8),keyId:'test-key'});
 const buffer=F.sourceBuffer(),r=request(buffer),data={kind:'trade',fileSha256:r.fileSha256,bytes:buffer.length,status:'ready',complete:true,
  tables:[{name:P.KNOWN.sourceTable,profileHash:P.KNOWN.profileHash,declaredRows:2,run:{id:r.runId,status:'ready',receivedRows:3,expectedRows:3,gates:['SOURCE_ROW_COUNT_MISMATCH']}}]};
 r.sourceId=protection.digest(['source',{scopeId:r.scopeId,ownerId:r.ownerId},'trade',r.fileSha256]);
 const ev=await fakeVerifier().verify({request:r,buffer});data.independentCountProof=P.createReceipt(ev);
 const row={id:r.sourceId,scopeId:r.scopeId,ownerId:r.ownerId,revision:r.sourceRevision,payload:protection.seal(data,['source',r.scopeId,r.ownerId,r.sourceId,r.sourceRevision])};
 const args={protection,sourceRow:row,acceptedVerifierAssets:[policy]};const loaded=P.loadSourceProofRegistry(args);
 assert.equal(loaded.proof.requiresExplicitApproval,true);assert.equal(loaded.registry.length,1);
 const manifest={sourceInstance:r.sourceInstance,schemaSha256:r.applicationSchemaSha256,fileSha256:r.fileSha256,declaredRows:2,expectedRows:3,gates:['SOURCE_ROW_COUNT_MISMATCH','SOURCE_TYPE_MISMATCH']};
 const profile=H.profileFor('trade',P.KNOWN.sourceTable),receipt={action:T.SOURCE_TOLERANCE_EVENT_PREFIX+loaded.proof.fingerprint};
 assert.deepEqual(T.effectiveSourceGates(manifest,profile,loaded.registry),manifest.gates);
 assert.deepEqual(T.effectiveSourceGates(manifest,profile,loaded.registry,[receipt]),['SOURCE_TYPE_MISMATCH']);
 assert.equal(P.loadSourceProofRegistry({...args,acceptedVerifierAssets:[]}).available,false);
 assert.throws(()=>P.loadSourceProofRegistry({...args,sourceRow:{...row,ownerId:'foreign'}}));
 const bad=copy(data);bad.independentCountProof.result.counts.logicalRows=4;
 assert.throws(()=>P.loadSourceProofRegistry({...args,sourceRow:{...row,payload:protection.seal(bad,P.sourceContext(row))}}));
 protection.destroy();assert.throws(()=>P.loadSourceProofRegistry(args),code('IMPORT_PROTECTION_UNAVAILABLE'));
});
