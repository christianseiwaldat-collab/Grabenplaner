'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fsp=require('node:fs').promises,os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createDataImportJobs,UPLOAD_SERIES_HOLD_MS}=require('../lib/data-import-jobs'),{createDataImportJobStore}=require('../lib/data-import-job-store');
const {createDataImportLifecycle}=require('../lib/data-import-lifecycle'),{createIntegrationSecretVault}=require('../lib/integration-secret-vault');
const C=require('../lib/data-import-contract'),{DATA_IMPORT_PERMISSIONS:P}=require('../lib/data-import-access');
const session=()=>({employeeNumber:'synthetic',accountId:null,isEmployee:true,permissions:[...Object.values(P),'sales:analytics:access','sales:analytics:company:read']});
const bytes=kind=>{const b=Buffer.alloc(4096);b.write('Standard ACE DB',4);b[0x14]=3;b.write('synthetic '+kind,256);return b;};
async function fixture(t){
 const parent=await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()),'gp-import-batch-')),directory=path.join(parent,'spool');
 const vault=createIntegrationSecretVault({activeKeyId:'test',keys:{test:Buffer.alloc(32,7)}}),sources=new Map();
 const state={principal:session(),now:Date.now(),log:[],applyError:{},applySteps:2,gates:{},events:[],notifyError:null},getSession=async()=>state.principal;
 const byKind=kind=>[...sources.values()].find(s=>s.kind===kind);
 const runtime={
  verificationRequest:async()=>null,attachIndependentCountProof:async()=>{throw new Error('unexpected');},
  reserve:async(get,{buffer,kind,fileName})=>{const user=await get(),id=crypto.createHash('sha256').update(user.employeeNumber).update(kind).update(buffer).digest('hex');
   if(!sources.has(id))sources.set(id,{id,kind,fileName:fileName||null,status:'queued',complete:false,activationEnabled:true,revision:1,applied:0,tables:[]});return structuredClone(sources.get(id));},
  upload:async(get,{kind})=>{await get();const s=byKind(kind);state.log.push('read:'+kind);s.complete=true;s.status='reviewing';if(state.gates[kind])s.tables=[{name:'T',run:{gates:state.gates[kind]}}];return structuredClone(s);},
  sourceOperation:async(get,id,action)=>{
   const user=await get(),s=sources.get(id);if(!s)throw new C.DataImportError('IMPORT_SOURCE_NOT_FOUND',404);
   if(action==='review'){state.log.push('review:'+s.kind);s.status='ready';s.revision++;s.tables=state.gates[s.kind]?[{name:'T',run:{gates:state.gates[s.kind]}}]:[];}
   if(action==='apply'){
    assert.ok(user.permissions.includes(P.APPLY));
    if(state.applyError[s.kind]){const code=state.applyError[s.kind];if(state.applyErrorOnce)delete state.applyError[s.kind];throw new C.DataImportError(code,409);}
    state.log.push('apply:'+s.kind);s.applied++;s.revision++;s.status=s.applied>=state.applySteps?'applied':'applying';
   }
   return structuredClone(s);}};
 let queue;const now=()=>state.now;
 const store=createDataImportJobStore({directory,vault,now});
 const make=()=>{queue=createDataImportJobs({directory,vault,runtime,store,resolvePrincipal:getSession,now,lifecycle:createDataImportLifecycle(),retryDelays:[1000],
   notify:async event=>{if(state.notifyError)throw state.notifyError;state.events.push(structuredClone(event));}});return queue;};make();
 t.after(async()=>{await queue.stop();await fsp.rm(parent,{recursive:true,force:true});});
 const upload=kind=>queue.enqueue(getSession,{buffer:bytes(kind),kind,fileName:kind+'.accdb'});
 // Read and review without a takeover request, as after an ordinary upload.
 async function reviewedSource(kind){const source=await upload(kind);await settleAll();return sources.get(source.id);}
 const active=new Set(['queued','reading','reviewing','retrying']);
 async function settleAll(limit=60){for(let i=0;i<limit;i++){await queue.tick();const jobs=await store.list();if(!jobs.some(j=>active.has(j.status)&&j.nextAt<=state.now))return jobs;}throw new Error('queue did not settle');}
 return {store,state,getSession,make,upload,reviewedSource,settleAll,sources,byKind,runtime,get queue(){return queue;}};
}

test('a batch takes over reviewed sources in dependency order and reports once when all are done',async t=>{
 const f=await fixture(t);
 for(const kind of ['weum','trade','bestell']){await f.upload(kind);await f.settleAll();}
 f.state.log.length=0;
 const ids=['weum','bestell','trade'].map(kind=>f.byKind(kind).id);
 const result=await f.queue.enqueueBatch(f.getSession,{sourceIds:ids});
 assert.match(result.batchId,/^[a-f0-9]{32}$/);
 assert.deepEqual(result.items.map(i=>[i.kind,i.queued,i.after]),[['trade',true,'apply'],['bestell',true,'apply'],['weum',true,'apply']]);
 const overlay=await f.queue.overlay(f.byKind('bestell'));
 assert.deepEqual(overlay.background.batch,{id:result.batchId,position:2,autoApply:false,notify:true});
 assert.deepEqual(await f.settleAll(),[]);
 assert.deepEqual(f.state.log,['apply:trade','apply:trade','apply:bestell','apply:bestell','apply:weum','apply:weum']);
 assert.equal(f.state.events.length,1);
 assert.equal(f.state.events[0].type,'finished');assert.equal(f.state.events[0].owner,'synthetic');
 assert.deepEqual(f.state.events[0].results.map(r=>[r.kind,r.outcome,r.code]),[['trade','completed',null],['bestell','completed',null],['weum','completed',null]]);
});

test('a source that is still being read takes over by itself without a separate preview review and survives a restart',async t=>{
 const f=await fixture(t);
 const trade=await f.upload('trade'),bestell=await f.upload('bestell');
 const result=await f.queue.enqueueBatch(f.getSession,{sourceIds:[bestell.id,trade.id]});
 assert.deepEqual(result.items.map(i=>[i.kind,i.queued,i.after]),[['trade',true,'review'],['bestell',true,'review']]);
 assert.equal((await f.queue.overlay(f.byKind('trade'))).background.batch.autoApply,true);
 await f.queue.tick();
 assert.deepEqual(f.state.log,['read:trade']);
 const stored=await f.store.read(trade.id);
 assert.equal(stored.operation,'apply');assert.equal(stored.status,'queued');assert.equal(stored.blob,null);assert.equal(stored.auto,undefined);
 assert.equal(stored.requestedRevision,f.byKind('trade').revision);
 await f.queue.stop();f.make();
 assert.deepEqual(await f.settleAll(),[]);
 assert.deepEqual(f.state.log,['read:trade','apply:trade','apply:trade','read:bestell','apply:bestell','apply:bestell']);
 assert.deepEqual(f.state.events.map(e=>e.type),['finished']);
 assert.deepEqual(f.state.events[0].results.map(r=>r.kind+':'+r.outcome),['trade:completed','bestell:completed']);
});

test('the takeover right is checked again when a reviewed source continues by itself',async t=>{
 const f=await fixture(t),trade=await f.upload('trade');
 await f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id]});
 f.state.principal={...session(),permissions:session().permissions.filter(p=>p!==P.APPLY)};
 const jobs=await f.settleAll();
 assert.equal(jobs.length,1);assert.equal(jobs[0].status,'failed');assert.equal(jobs[0].error,'IMPORT_FORBIDDEN');assert.equal(jobs[0].operation,undefined);
 assert.ok(!f.state.log.some(entry=>entry.startsWith('apply')));
 assert.deepEqual(f.state.events.map(e=>[e.type,e.results[0].outcome,e.results[0].code]),[['finished','failed','IMPORT_FORBIDDEN']]);
});

test('an open source decision stops only that member and is reported immediately',async t=>{
 const f=await fixture(t);
 f.state.gates.trade=['SOURCE_ROW_COUNT_MISMATCH'];
 const trade=await f.upload('trade'),weum=await f.upload('weum');
 await f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id,weum.id]});
 const jobs=await f.settleAll();
 assert.deepEqual(jobs.map(j=>[j.kind,j.status,j.error]),[['trade','failed','IMPORT_DECISION_GATE']]);
 assert.deepEqual(f.state.log,['read:trade','review:trade','read:weum','apply:weum','apply:weum']);
 assert.deepEqual(f.state.events.map(e=>e.type),['failed','finished']);
 assert.deepEqual(f.state.events[0],{type:'failed',owner:'synthetic',batchId:f.state.events[0].batchId,kind:'trade',code:'IMPORT_DECISION_GATE',remaining:['weum']});
 assert.deepEqual(f.state.events[1].results.map(r=>[r.kind,r.outcome,r.code]),[['trade','failed','IMPORT_DECISION_GATE'],['weum','completed',null]]);
 // After the decision the same job continues without another upload.
 f.state.gates.trade=null;f.byKind('trade').tables=[];
 await f.queue.action(f.getSession,trade.id,'retry');
 assert.deepEqual(await f.settleAll(),[]);
 assert.equal(f.byKind('trade').status,'applied');
});

test('already reviewed sources with an open decision or a finished takeover are not queued',async t=>{
 const f=await fixture(t);
 const trade=await f.reviewedSource('trade'),weum=await f.reviewedSource('weum'),bestell=await f.reviewedSource('bestell');
 f.byKind('trade').tables=[{name:'T',run:{gates:['SOURCE_ROW_COUNT_MISMATCH']}}];
 Object.assign(f.byKind('weum'),{status:'applied'});
 const result=await f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id,weum.id,bestell.id],notify:false});
 assert.deepEqual(result.items.map(i=>[i.kind,i.queued,i.code||i.after]),[['trade',false,'IMPORT_DECISION_GATE'],['bestell',true,'apply'],['weum',false,'IMPORT_ALREADY_APPLIED']]);
 assert.deepEqual(await f.settleAll(),[]);
 assert.deepEqual(f.state.events,[]);
 const none=await f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id]});
 assert.equal(none.batchId,null);
});

test('a later batch member waits while an earlier one is waiting for its retry',async t=>{
 const f=await fixture(t);
 const trade=await f.reviewedSource('trade'),weum=await f.reviewedSource('weum');
 f.state.log.length=0;f.state.applyError.trade='IMPORT_RETRY_LATER';f.state.applyErrorOnce=true;
 await f.queue.enqueueBatch(f.getSession,{sourceIds:[weum.id,trade.id]});
 await f.queue.tick();await f.queue.tick();await f.queue.tick();
 assert.equal((await f.store.read(trade.id)).status,'retrying');
 assert.deepEqual(f.state.log,[]);
 f.state.now+=1000;
 assert.deepEqual(await f.settleAll(),[]);
 assert.deepEqual(f.state.log,['apply:trade','apply:trade','apply:weum','apply:weum']);
});

test('a failed member is reported and the remaining sources still finish',async t=>{
 const f=await fixture(t);
 const trade=await f.reviewedSource('trade'),weum=await f.reviewedSource('weum');
 f.state.applyError.trade='IMPORT_STATE_CONFLICT';f.state.notifyError=null;
 await f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id,weum.id]});
 const jobs=await f.settleAll();
 assert.deepEqual(jobs.map(j=>[j.kind,j.status]),[['trade','failed']]);
 assert.deepEqual(f.state.events.map(e=>e.type),['failed','finished']);
 assert.deepEqual(f.state.events[1].results.map(r=>r.kind+':'+r.outcome),['trade:failed','weum:completed']);
});

test('a lost notification neither fails nor repeats the import work',async t=>{
 const f=await fixture(t),trade=await f.reviewedSource('trade');
 f.state.log.length=0;f.state.notifyError=new Error('mail unavailable');
 await f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id]});
 assert.deepEqual(await f.settleAll(),[]);
 assert.deepEqual(f.state.log,['apply:trade','apply:trade']);assert.equal(f.byKind('trade').status,'applied');
});

test('batch admission validates its selection and requires the personal takeover right',async t=>{
 const f=await fixture(t),trade=await f.reviewedSource('trade');
 const other=await f.runtime.reserve(f.getSession,{buffer:Buffer.concat([bytes('trade'),Buffer.from('x')]),kind:'trade'});
 for(const input of [{},{sourceIds:[]},{sourceIds:[trade.id,trade.id]},{sourceIds:['nope']},{sourceIds:[trade.id],notify:'yes'},{sourceIds:[trade.id],extra:1},
  {sourceIds:Array.from({length:7},(_,i)=>String(i).repeat(64))},{sourceIds:[trade.id,other.id]}])
  await assert.rejects(f.queue.enqueueBatch(f.getSession,input),error=>error instanceof C.DataImportError,JSON.stringify(input));
 f.state.principal={...session(),permissions:session().permissions.filter(p=>p!==P.APPLY)};
 await assert.rejects(f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id]}),{code:'IMPORT_FORBIDDEN'});
 assert.deepEqual(await f.store.list(),[]);
});

test('reading starts after an announced upload series and by itself when the next file never arrives',async t=>{
 const f=await fixture(t);
 let release=f.queue.beginUpload({moreFiles:true});await f.upload('trade');release();
 await f.queue.tick();assert.deepEqual(f.state.log,[]);
 release=f.queue.beginUpload();await f.upload('bestell');release();
 await f.queue.tick();assert.deepEqual(f.state.log,['read:trade','review:trade']);
 await f.settleAll();f.state.log.length=0;
 release=f.queue.beginUpload({moreFiles:true});await f.upload('weum');release();
 f.state.now+=UPLOAD_SERIES_HOLD_MS-1;await f.queue.tick();assert.deepEqual(f.state.log,[]);
 f.state.now+=1;await f.queue.tick();assert.deepEqual(f.state.log,['read:weum','review:weum']);
});

test('a stored job accepts only the exact bounded takeover request',async t=>{
 const f=await fixture(t),trade=await f.upload('trade');
 await f.queue.enqueueBatch(f.getSession,{sourceIds:[trade.id]});
 const stored=await f.store.read(trade.id);assert.deepEqual(stored.auto,{apply:true});
 for(const change of [{auto:{apply:false}},{auto:{apply:true,extra:1}},{auto:true},{batch:undefined},{operation:'apply',requestedRevision:1,blob:null},
  {batch:{...stored.batch,id:'x'}},{batch:{...stored.batch,order:6}},{batch:{...stored.batch,notify:1}},{batch:{...stored.batch,extra:1}},
  {batch:{...stored.batch,results:[{kind:'trade',outcome:'done',code:null,at:new Date().toISOString()}]}},
  {batch:{...stored.batch,results:[{kind:'trade',outcome:'failed',code:'<b>',at:new Date().toISOString()}]}}]){
  await f.store.save({...stored,...change});
  await assert.rejects(f.store.read(trade.id),{code:'IMPORT_JOB_STATE_INVALID'},JSON.stringify(change));
 }
 await f.store.save(stored);assert.deepEqual((await f.store.read(trade.id)).batch,stored.batch);
});
