'use strict';
// Native PostgreSQL form of the release ready-plan validation checks. Runs,
// staged rows, payload blocks, refs and state counts live in the synthetic
// Sales database. The synthetic import target is held by an in-memory writer
// (custom statements are not part of the qualified PostgreSQL catalog); every
// assertion that no business write happened checks that writer.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{Module}=require('node:module');
const repo=fs.realpathSync(process.env.GP_IMPORT_CANDIDATE_ROOT||path.resolve(__dirname,'..')),req=name=>require(path.join(repo,name));
function compileAs(filename,text,override){const m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));const real=m.require.bind(m);m.require=name=>override?.(name,real)||real(name);m._compile(text,filename);return m.exports;}
const enginePath=path.join(repo,'lib/data-import-engine.js'),prototype=req('lib/data-import-engine');
const C=req('lib/data-import-contract'),runtimePath=path.join(repo,'lib/persistence/repositories/data-import-runtime.js'),runtimeSource=fs.readFileSync(runtimePath,'utf8');
const helperStart=runtimeSource.indexOf('async function advanceReadyValidation('),helperEnd=runtimeSource.indexOf('// One bounded reader per app process.',helperStart);
assert(helperStart>0&&helperEnd>helperStart,'The installed private runtime helper must be tested');
const {advanceReadyValidation}=compileAs(runtimePath,'const C=require("../../data-import-contract");\n'+runtimeSource.slice(helperStart,helperEnd)+'\nmodule.exports={advanceReadyValidation};');
const {withSalesFixture}=req('test-support/postgresql-migration/sales-fixture');
const live={skip:process.env.GP_PG_MIGRATION_LIVE!=='1'};
const HASH='a'.repeat(64);
// Same synthetic profile and rows as the historical data-import foundation fixture.
function profileInput(overrides={}){
 return {id:'synthetic-import',version:1,entity:'synthetic-item',sourceSystem:'synthetic-source',schemaSha256:HASH,sourceTable:'SyntheticRows',
  keyFields:['Number'],excludedFields:['Kennwort'],dataClasses:['customer_restricted'],
  fields:[{source:'Number',target:'number',type:'identifier',nullable:false},{source:'Label',target:'label',type:'text',nullable:false},
   {source:'Amount',target:'amount',type:'decimal',scale:4,nullable:false},{source:'Memo',target:null,type:'text',nullable:true}],...overrides};
}
const sourceRow=(number='000152',overrides={})=>({Number:number,Label:'Synthetischer Artikel',Amount:'12.5',Memo:null,Kennwort:'never-persist-this',...overrides});
const eligible=C.defineDataImportProfile(profileInput({sourceSystem:'tradefoto.bestell'}));
const row=(n,extra={})=>sourceRow(String(n),extra),sha=value=>crypto.createHash('sha256').update(value).digest('hex');
async function native(work,{profile=eligible,allowPartialApply=false}={}){
 return withSalesFixture(8,async s=>{
  const context={who:{scopeId:'test-scope',ownerId:'test-owner'},denied:new Set(),time:'2026-09-05T10:00:00.000Z'};
  const targets=new Map(),copy=v=>({id:v.id,revision:v.revision,data:structuredClone(v.data)});
  const read=async(_tx,id)=>targets.has(id)?copy(targets.get(id)):null;
  const update=async(tx,{id,expectedRevision,data})=>{const current=targets.get(id);assert.ok(current&&current.revision===expectedRevision);targets.set(id,{...current,revision:current.revision+1,data:structuredClone(data)});return read(tx,id);};
  const writer={read,findExisting:async(_tx,record)=>[...targets.values()].filter(v=>v.number===record.data.number).map(copy),
   async create(tx,{id,data}){if([...targets.values()].some(v=>v.number===data.number))C.fail('IMPORT_TARGET_CONFLICT',409);targets.set(id,{id,number:data.number,revision:1,data:structuredClone(data)});return read(tx,id);},
   update,restore:update,canRestore:async()=>true,canRemove:async()=>true,
   async remove(_tx,{id,expectedRevision}){const current=targets.get(id);if(!current||current.revision!==expectedRevision)return false;targets.delete(id);return true;}};
  const repository=req('lib/persistence/repositories/data-import').createDataImportRepository(s.postgres);
  const composition={repository,protection:s.protection,profiles:[profile],writers:{[profile.entity]:writer},allowPartialApply,getActor:()=>context.who,
   authorize:({action})=>!context.denied.has(action),clock:()=>context.time};
  const engine=prototype.createDataImportEngine(composition);
  const manifest=(count,extra={})=>({sourceInstance:'synthetic-ledger',fileSha256:HASH,schemaSha256:profile.schemaSha256,expectedRows:count,declaredRows:count,snapshotAt:context.time,gates:[],...extra});
  async function ready(rows,extra={}){
   let run=await engine.start({profileHash:profile.fingerprint,manifest:manifest(rows.length,extra)});
   for(let start=0;start<rows.length;start+=C.LIMITS.batch)run=await engine.stage(run.id,{expectedRevision:run.revision,startRow:start+1,rows:rows.slice(start,start+C.LIMITS.batch)});
   run=await engine.seal(run.id,run.revision);do{run=await engine.review(run.id,run.revision);}while(run.status==='reviewing');return run;
  }
  const f={engine,composition,profile,context,repository,protection:s.protection,writer,ready,manifest,sourceState:{revision:1},
   targets:()=>[...targets.values()].sort((a,b)=>a.number<b.number?-1:a.number>b.number?1:0).map(v=>({id:v.id,number:v.number,revision:v.revision,data:structuredClone(v.data)})),
   setTarget:(id,data)=>{const current=targets.get(id);targets.set(id,{...current,revision:current.revision+1,data:structuredClone(data)});},
   sql:async(text,params=[])=>(await s.client.query(text,params)).rows};
  await work(f);
 });
}
function binding(f,cursor=null,fileSha256=HASH){const revision=f.sourceState.revision;return {sourceId:'d'.repeat(64),sourceRevision:revision,fileSha256,cursor,sourceGuard:async()=>{if(f.sourceState.revision!==revision)C.fail('IMPORT_CONCURRENT_CHANGE',409);}};}
async function originalRows(f,run){return sha(JSON.stringify({rows:await f.sql('SELECT * FROM integration.data_import_rows WHERE run_id=$1 ORDER BY row_number',[run.id]),
 refs:await f.sql('SELECT * FROM integration.data_import_row_payload_refs WHERE run_id=$1 ORDER BY row_number,slot',[run.id]),blocks:await f.sql('SELECT * FROM integration.data_import_payload_blocks ORDER BY id')}));}
async function business(f,run){return {targets:f.targets(),changes:(await f.sql('SELECT count(*)::int AS n FROM integration.data_import_changes WHERE run_id=$1',[run.id]))[0].n};}
async function step(e,f,run,cursor=null,file=HASH){const result=await e.validateReadyPlans(run.id,run.revision,binding(f,cursor,file));if(result)f.sourceState.revision++;return result;}
async function ready(e,f,rows,extra={}){let r=await e.start({profileHash:f.profile.fingerprint,manifest:f.manifest(rows.length,extra)});for(let from=0;from<rows.length;from+=200)r=await e.stage(r.id,{expectedRevision:r.revision,startRow:from+1,rows:rows.slice(from,from+200)});r=await e.seal(r.id,r.revision);do{r=await e.review(r.id,r.revision);}while(r.status==='reviewing');return r;}

test('all rows validate before first business write without ciphertext or refs changes on native PostgreSQL',live,()=>native(async f=>{
 const e=prototype.createDataImportEngine({...f.composition,operationBatchSize:2,sharedPayloads:true}),run=await ready(e,f,Array.from({length:5},(_,n)=>row(n+1))),before=await originalRows(f,run);let p=null;
 for(const expected of [2,4,5]){p=await step(e,f,run,p?.cursor);assert.equal(p.verifiedRows,expected);assert.equal(f.targets().length,0);assert.equal(await originalRows(f,run),before);assert.equal(p.run.revision,run.revision);}
 assert.equal(p.complete,true);const applied=await e.apply(run.id,run.revision,{readyValidation:binding(f,p.cursor)});assert.equal(applied.counts.applied,2);
}));
test('a conflict already present at row 500 is found globally before any business writes on native PostgreSQL',live,()=>native(async f=>{
 let first=await f.ready(Array.from({length:500},(_,n)=>row(n+1)));do{first=await f.engine.apply(first.id,first.revision);}while(first.status==='applying');
 const run=await f.ready(Array.from({length:500},(_,n)=>row(n+1,{Label:'Incoming'})),{fileSha256:'b'.repeat(64)}),e=prototype.createDataImportEngine({...f.composition,operationBatchSize:200});
 const target=f.targets().find(r=>r.number==='500');f.setTarget(target.id,{...target.data,label:'Manual'});const before=await business(f,run),cipher=await originalRows(f,run);
 let p=await step(e,f,run,null,'b'.repeat(64));p=await step(e,f,run,p.cursor,'b'.repeat(64));await assert.rejects(step(e,f,run,p.cursor,'b'.repeat(64)),error=>error.code==='IMPORT_READY_PLAN_CHANGED');assert.deepEqual(await business(f,run),before);assert.equal(await originalRows(f,run),cipher);
}));
test('the coordinator refreshes every stale create plan with current dependencies before business writes on native PostgreSQL',live,()=>native(async f=>{
 const versions={1:1,2:1,3:1,4:1,5:1},fusionReads=[];let inFusion=false;
 f.writer.review=async(_tx,record)=>{if(inFusion)fusionReads.push({number:Number(record.data.number),version:versions[record.data.number]});return {issue:'',token:C.fingerprint(versions[record.data.number]),rewrite:false};};
 const run=await f.ready([1,2,3,4,5].map(n=>row(n))),e=prototype.createDataImportEngine({...f.composition,operationBatchSize:2});versions[5]=2;
 let progress=null,current=run,fusionCalls=0;
 const wrapped={...e,recheck:async(...args)=>{assert.equal(f.targets().length,0);return e.recheck(...args);},recheckAndReviewCreatePlans:async(...args)=>{assert.equal(f.targets().length,0);fusionCalls++;inFusion=true;try{return await e.recheckAndReviewCreatePlans(...args);}finally{inFusion=false;}}};
 for(let n=0;n<3;n++){const result=await advanceReadyValidation(wrapped,{run:current},progress,binding(f));current=result.run;progress=result.progress;f.sourceState.revision++;}
 assert(fusionCalls>0,'The eligible stale-create case must execute the actual fusion path');assert.equal(progress.fusion,true);assert.equal(progress.fallback,true);assert.equal(current.counts.staged,1);assert.equal(f.targets().length,0);
 await assert.rejects(e.apply(current.id,current.revision),e=>e.code==='IMPORT_PREVIEW_INCOMPLETE');assert.equal(f.targets().length,0,'The real reservation blocks apply before the complete fresh plan pass');
 for(let n=0;progress!==null;n++){assert(n<10);const result=await advanceReadyValidation(wrapped,{run:current},progress,binding(f));current=result.run;progress=result.progress;f.sourceState.revision++;assert.equal(f.targets().length,0);if(progress){assert.equal(progress.fusion,true);assert.equal(current.counts.staged,1);}}
 assert.equal(current.status,'ready');assert.equal(current.counts.create,5);assert.equal(current.counts.staged,undefined);assert.deepEqual(fusionReads,[1,2,3,4,5].map(number=>({number,version:number===5?2:1})),'Every plan, including the stale dependency at5, must be recomputed from current writer evidence');
 while(current.status!=='applied')current=await e.apply(current.id,current.revision);assert.equal(current.counts.applied,5);assert.equal(f.targets().length,5);
}));

test('run revision changes invalidate an authenticated cursor without writing targets on native PostgreSQL',live,()=>native(async f=>{
 const e=prototype.createDataImportEngine({...f.composition,operationBatchSize:1}),run=await f.ready([row(1),row(2)]),p=await step(e,f,run);
 await f.sql('UPDATE integration.data_import_runs SET revision=revision+1 WHERE id=$1',[run.id]);const fresh=await e.checkpoint(run.id);
 await assert.rejects(step(e,f,fresh,p.cursor),error=>error.code==='IMPORT_READY_CURSOR_STALE');assert.equal(f.targets().length,0);
}));
test('source revision changes invalidate old progress while an in-flight source CAS race remains an error on native PostgreSQL',live,()=>native(async f=>{
 const e=prototype.createDataImportEngine({...f.composition,operationBatchSize:1}),run=await f.ready([row(1),row(2)]),p=await step(e,f,run);f.sourceState.revision++;
 await assert.rejects(step(e,f,run,p.cursor),error=>error.code==='IMPORT_READY_CURSOR_STALE');const staleBinding=binding(f);f.sourceState.revision++;
 await assert.rejects(e.validateReadyPlans(run.id,run.revision,staleBinding),error=>error.code==='IMPORT_CONCURRENT_CHANGE');assert.equal(f.targets().length,0);
}));
test('partial, tampered, foreign and replayed completion tokens never authorize a blank first apply on native PostgreSQL',live,()=>native(async f=>{
 const e=prototype.createDataImportEngine({...f.composition,operationBatchSize:1}),run=await f.ready([row(1),row(2)]),p=await step(e,f,run);
 await assert.rejects(e.apply(run.id,run.revision,{readyValidation:binding(f,p.cursor)}),error=>error.code==='IMPORT_READY_CURSOR_STALE');
 await assert.rejects(step(e,f,run,p.cursor+'!'));await assert.rejects(e.validateReadyPlans(run.id,run.revision,{...binding(f,p.cursor),sourceId:'e'.repeat(64)}));assert.equal(f.targets().length,0);
 const done=await step(e,f,run,p.cursor),applied=await e.apply(run.id,run.revision,{readyValidation:binding(f,done.cursor)});f.sourceState.revision++;
 await assert.rejects(e.apply(applied.id,applied.revision,{readyValidation:binding(f,done.cursor)}),error=>error.code==='IMPORT_READY_CURSOR_STALE');assert.equal(f.targets().length,1);
}));
test('real transaction counts, not stale cached creates, exclude all mixed/incomplete state cases on native PostgreSQL',live,async()=>{
 for(const state of ['staged','invalid','conflict','unchanged','applied','reverted','duplicate'])await native(async f=>{
  const run=await f.ready([row(1)]);await f.sql('UPDATE integration.data_import_rows SET state=$1 WHERE run_id=$2',[state,run.id]);assert.equal(await step(f.engine,f,run),null,state);assert.equal(f.targets().length,0);
 });
});
test('snapshot writers and other source systems retain the old full path on native PostgreSQL',live,async()=>{
 await native(async f=>{const run=await f.ready([row(1)]),writer={...f.writer,recordSnapshotRows:async()=>{},finishSnapshot:async()=>{},withdrawSnapshot:async()=>{}},e=prototype.createDataImportEngine({...f.composition,writers:{[f.profile.entity]:writer}});assert.equal(await step(e,f,run),null);});
 await native(async g=>{const other=await g.ready([row(2)]);assert.equal(await step(g.engine,g,other),null);},{profile:C.defineDataImportProfile(profileInput())});
});
test('read/review/apply permission, expiry and exact proof errors never become validation fallback on native PostgreSQL',live,async()=>{
 for(const action of ['read','review','apply'])await native(async f=>{const run=await f.ready([row(1)]);f.context.denied.add(action);await assert.rejects(step(f.engine,f,run),error=>error.code==='IMPORT_FORBIDDEN');assert.equal(f.targets().length,0);});
 await native(async f=>{const run=await f.ready([row(1)]);f.context.time='2099-01-01T00:00:00.000Z';await assert.rejects(step(f.engine,f,run),error=>error.code==='IMPORT_RUN_EXPIRED');});
 await native(async g=>{const blocked=await g.ready([row(2)],{declaredRows:2});await g.sql("UPDATE integration.data_import_runs SET status='ready' WHERE id=$1",[blocked.id]);await assert.rejects(step(g.engine,g,blocked),error=>error.code==='IMPORT_DECISION_GATE');});
});
test('integrity, CAS and arbitrary errors propagate rather than being converted into a full recheck',async()=>{
 for(const code of ['IMPORT_CONCURRENT_CHANGE','IMPORT_REVISION_CONFLICT','IMPORT_FORBIDDEN','IMPORT_ROW_INTEGRITY','IMPORT_READY_CURSOR_INTEGRITY','IMPORT_SOURCE_INTEGRITY','IMPORT_WRITER_CONTRACT','IMPORT_OPERATION_FAILED']){let calls=0;const e={validateReadyPlans:async()=>C.fail(code,409),recheck:async()=>{calls++;}};await assert.rejects(advanceReadyValidation(e,{run:{id:'a'.repeat(64),revision:1}},null,{}),error=>error.code===code);assert.equal(calls,0);}
});
test('ordinal gaps and authenticated-plan corruption are detected without rewriting source rows on native PostgreSQL',live,()=>native(async f=>{
 const run=await f.ready([row(1),row(2)]);await f.sql('UPDATE integration.data_import_rows SET row_number=3 WHERE run_id=$1 AND row_number=2',[run.id]);const before=await originalRows(f,run);
 await assert.rejects(step(f.engine,f,run),error=>error.code==='IMPORT_ROW_INTEGRITY');assert.equal(await originalRows(f,run),before);assert.equal(f.targets().length,0);
}));
test('large legitimate run/source revision values remain supported across cursor checkpoints on native PostgreSQL',live,()=>native(async f=>{
 const run=await f.ready([row(1),row(2)]);await f.sql('UPDATE integration.data_import_runs SET revision=2000001 WHERE id=$1',[run.id]);f.sourceState.revision=2000001;
 const e=prototype.createDataImportEngine({...f.composition,operationBatchSize:1}),fresh=await e.checkpoint(run.id),p=await step(e,f,fresh),done=await step(e,f,fresh,p.cursor);assert.equal(done.complete,true);assert.equal(f.targets().length,0);
}));

// Real source runtime on the synthetic Core/Sales pair with an instrumented engine.
async function nativeRuntime(createDataImportRuntime,{kind,values},work){
 const {withCoreFixture}=req('test-support/postgresql-migration/core-fixture');
 const {openTwoDatabaseDevelopmentApplication}=req('lib/persistence/postgresql/boundary/application');
 const {readTradeFotoFullSource,definitions}=req('lib/tradefoto-full-import-source');
 const P=req('lib/data-import-access').DATA_IMPORT_PERMISSIONS;
 return withCoreFixture(core=>withSalesFixture(8,async sales=>{
  await core.application.close();await sales.application.close();
  const app=await openTwoDatabaseDevelopmentApplication({coreUrl:process.env.GP_CORE_APP_URL,salesUrl:process.env.GP_SALES_APP_URL,stage:8,authorize:async()=>true});
  const defs=definitions(kind),readerFactory=()=>({getTableNames:()=>defs.map(d=>d.name),getTable:name=>{const def=defs.find(d=>d.name===name),rows=values[name]||[];
   return {rowCount:rows.length,getColumnNames:()=>def.columns.map(c=>c.name),getColumns:()=>def.columns.map(c=>({name:c.name,type:c.type})),
    getData:({columns,rowOffset=0,rowLimit=Infinity})=>rows.slice(rowOffset,rowOffset+rowLimit).map(r=>Object.fromEntries(columns.map(k=>[k,r[k]??null])))};}});
  const state={session:{employeeNumber:'synthetic-1',accountId:'personal-1',isEmployee:true,role:'developer',permissions:[...Object.values(P),'sales:analytics:access','sales:analytics:company:read']}};
  const getSession=async()=>state.session,vault=req('lib/integration-secret-vault').createIntegrationSecretVault({activeKeyId:'synthetic',keys:{synthetic:Buffer.alloc(32,7)}});
  const options={access:app.provider,vault,allowApply:true,clock:()=> '2026-09-05T12:00:00.000Z',readSource:o=>readTradeFotoFullSource({...o,readerFactory,send:o.onMessage})};
  const runtimes=[];let runtime;const reload=()=>{runtime=createDataImportRuntime(options);runtimes.push(runtime);return runtime;};reload();
  const bytes=Buffer.alloc(4096);bytes.write('Standard ACE DB',4);bytes[0x14]=3;
  const f={getSession,reload,get runtime(){return runtime;},sql:async(text,params=[])=>(await sales.client.query(text,params)).rows,
   upload:()=>runtime.upload(getSession,{buffer:Buffer.from(bytes),kind}),
   async finish(source,action){let n=0;do{source=await runtime.sourceOperation(getSession,source.id,action,{expectedRevision:source.revision});assert.ok(++n<700);}while(source.status===({review:'reviewing',apply:'applying'}[action]));return source;}};
  try{await work(f);}finally{for(const r of runtimes)await r.stop();await app.close();}
 }));
}
function instrumentedRuntime(trace,countBefore){
 const instrumented={createDataImportEngine:options=>{const e=prototype.createDataImportEngine({...options,operationBatchSize:2});return Object.freeze({...e,
  validateReadyPlans:async(...args)=>{const r=await e.validateReadyPlans(...args);if(r){assert.equal(await countBefore(),0);trace.push({id:args[0],n:r.verifiedRows,done:r.complete});}return r;},
  apply:async(...args)=>{if(args[2]?.readyValidation)assert.equal(trace.filter(x=>x.id===args[0]).at(-1).done,true);return e.apply(...args);}});}};
 return compileAs(runtimePath,fs.readFileSync(runtimePath,'utf8'),name=>name==='../../data-import-engine'?instrumented:null).createDataImportRuntime;
}
test('the real source runtime persists and resumes the private cursor through reconstruction without leaking it on native PostgreSQL',live,async()=>{
 let f;const trace=[];
 const runtime=instrumentedRuntime(trace,async()=>(await f.sql("SELECT count(*)::int AS n FROM integration.import_history_records WHERE source_table='BESTELLUNGEN'"))[0].n);
 const table=req('lib/tradefoto-bestell/profiles').tableFor('BESTELLUNGEN'),rows=[1,2,3,4,5].map(n=>({...Object.fromEntries(table.columns.map(c=>[c.name,null])),BestellNr:n}));
 await nativeRuntime(runtime,{kind:'bestell',values:{BESTELLUNGEN:rows}},async fixture=>{
  f=fixture;let source=await f.upload();source=await f.finish(source,'review');const id=source.tables.find(x=>x.name==='BESTELLUNGEN').run.id;
  let n=0;while(source.status!=='applied'){f.reload();source=await f.runtime.sourceOperation(f.getSession,source.id,'apply',{expectedRevision:source.revision});assert.equal(source.readyPlanValidation,undefined);assert.ok(++n<250);}
  assert.deepEqual(trace.filter(x=>x.id===id).map(x=>x.n),[2,4,5]);assert.equal(source.tables.find(x=>x.name==='BESTELLUNGEN').run.counts.applied,5);
 });
});

const engineText=fs.readFileSync(enginePath,'utf8').replaceAll('\r\n','\n');
const masterTradeProfile=C.defineDataImportProfile(profileInput({sourceSystem:'tradefoto.master-data'}));
test('Trade master producing plans validate all 501 ordinals before any target write, without changing encrypted rows or refs on native PostgreSQL',live,()=>native(async f=>{
 const run=await f.ready(Array.from({length:501},(_,i)=>row(i+1))),e=prototype.createDataImportEngine({...f.composition,operationBatchSize:200}),before=await originalRows(f,run);let p=null;
 for(const count of [200,400,501]){p=await step(e,f,run,p?.cursor);assert.equal(p.verifiedRows,count);assert.equal(f.targets().length,0);assert.equal(await originalRows(f,run),before);assert.equal(p.run.revision,run.revision);}
 assert.equal(p.complete,true);const applied=await e.apply(run.id,run.revision,{readyValidation:binding(f,p.cursor)});assert.equal(applied.counts.applied,200);
},{profile:masterTradeProfile}));
test('Trade late dependency change at row500 refreshes all501 plans and keeps the real reservation before business writes on native PostgreSQL',live,()=>native(async f=>{
 const versions=new Map(Array.from({length:501},(_,i)=>[String(i+1),1])),fresh=[];let inFusion=false;
 f.writer.review=async(_tx,record)=>{if(inFusion)fresh.push({number:Number(record.data.number),version:versions.get(record.data.number)});return {issue:'',token:C.fingerprint(versions.get(record.data.number)),rewrite:false};};
 const run=await f.ready(Array.from({length:501},(_,i)=>row(i+1)));const e=prototype.createDataImportEngine({...f.composition,operationBatchSize:200}),wrapped={...e,recheckAndReviewCreatePlans:async(...args)=>{inFusion=true;try{return await e.recheckAndReviewCreatePlans(...args);}finally{inFusion=false;}}};
 const reserve=async()=>sha(JSON.stringify({row:await f.sql('SELECT payload FROM integration.data_import_rows WHERE run_id=$1 AND row_number=501',[run.id]),refs:await f.sql('SELECT slot,block_id FROM integration.data_import_row_payload_refs WHERE run_id=$1 AND row_number=501 ORDER BY slot',[run.id])}));
 async function records(){const store=req('lib/data-import-payload-store').createDataImportPayloadStore({protection:f.protection});return f.repository.atomic(async tx=>{const header=await tx.getRun({id:run.id,...f.context.who}),rows=await tx.listRows({runId:run.id,after:0,limit:1000});await tx.prepareRead?.(run.id,rows);const values=await Promise.all(rows.map(row=>store.decode(tx,{run:header,profile:f.profile,row,kind:'row'})));return C.canonical(values.map(v=>v.record));},{readOnly:true});}
 const originalRecords=await records(),reserved=await reserve();let p=await step(e,f,run);p=await step(e,f,run,p.cursor);versions.set('500',2);
 const validationEvidence=await originalRows(f,run);wrapped.validateReadyPlans=async(...args)=>{try{return await e.validateReadyPlans(...args);}catch(error){assert.equal(await originalRows(f,run),validationEvidence,'The failed validation-only pass preserves every ciphertext, block and shared ref before replanning');throw error;}};
 let current=await advanceReadyValidation(wrapped,{run},{runId:run.id,cursor:p.cursor,complete:false},binding(f));f.sourceState.revision++;
 assert.equal(current.progress.fusion,true);assert.equal(current.progress.fallback,true);assert.equal(current.run.counts.staged,1);assert.equal(current.run.counts.create,500);assert.equal(f.targets().length,0);assert.equal(await reserve(),reserved,'The still-unprocessed real last row retains exact ciphertext and shared refs');
 await assert.rejects(e.apply(current.run.id,current.run.revision),e=>e.code==='IMPORT_PREVIEW_INCOMPLETE');assert.equal(f.targets().length,0);
 for(let n=0;current.progress!==null;n++){assert(n<10);current=await advanceReadyValidation(wrapped,{run:current.run},current.progress,binding(f));f.sourceState.revision++;assert.equal(f.targets().length,0);if(current.progress){assert.equal(current.progress.fusion,true);assert.equal(current.run.counts.staged,1);assert.equal(await reserve(),reserved);}}
 assert.equal(current.run.status,'ready');assert.equal(current.run.counts.create,501);assert.equal(current.run.counts.staged,undefined);assert.deepEqual(fresh,Array.from({length:501},(_,i)=>({number:i+1,version:i===499?2:1})),'All501 plans must use current dependency evidence, including changed row500');assert.equal(await records(),originalRecords,'Replanning may replace plan ciphertext, never original source/data/key records');
},{profile:masterTradeProfile}));
test('snapshot admission is only exact current AFv2 with all three original hooks; AFv1 and every unknown snapshot remain excluded on native PostgreSQL',live,()=>native(async f=>{
 const H=req('lib/tradefoto-history-profiles'),M=req('lib/tradefoto-master-profiles');
 const factory=compileAs(enginePath,engineText.replace('  const engine = {','  const engine = { __pendingReady:pendingReady,')).createDataImportEngine;
 const e=factory(f.composition),run={status:'ready',receivedCount:501,manifest:{expectedRows:501}};
 const hooks={recordSnapshotRows:async()=>{},finishSnapshot:async()=>{},withdrawSnapshot:async()=>{}},af=H.profileFor('trade','ARTIKEL_FILIALEN');
 assert.equal(af.fingerprint,'6f0b0798b089440320a755b9999334aad7ef858a28cb1efacf2e63437eb52a41');
 for(const counts of [{create:501},{update:501},{refresh:501},{create:200,update:200,refresh:101}])assert.equal(await e.__pendingReady(run,af,hooks,counts),true);
 assert.equal(await e.__pendingReady(run,af,{}, {create:501}),false);
 for(const name of Object.keys(hooks)){const partial={...hooks};delete partial[name];assert.equal(await e.__pendingReady(run,af,partial,{create:501}),false);}
 assert.equal(await e.__pendingReady(run,H.profilesFor('trade','ARTIKEL_FILIALEN')[1],{}, {create:501}),false);
 assert.equal(await e.__pendingReady(run,M.profileFor('KUNDEN'),hooks,{create:501}),false);
 assert.equal(await e.__pendingReady(run,H.profileFor('trade','Shopware_Artikel'),hooks,{create:501}),false);
 assert.equal(await e.__pendingReady(run,M.profileFor('KUNDEN'),{}, {create:501}),true);
 assert.equal(await e.__pendingReady(run,H.profileFor('trade','Shopware_Artikel'),{}, {create:501}),true);
 for(const state of ['staged','unchanged','invalid','conflict','duplicate','applied','reverted'])assert.equal(await e.__pendingReady(run,af,hooks,{create:500,[state]:1}),false);
 for(const status of ['reviewing','needs_review','applying','applied','reverted'])assert.equal(await e.__pendingReady({...run,status},af,hooks,{create:501}),false);
 assert.equal(await e.__pendingReady({...run,receivedCount:500},af,hooks,{create:501}),false);
 assert.equal(await e.__pendingReady({...run,receivedCount:0,manifest:{expectedRows:0}},af,hooks,{}),false);
}));
test('other producing source families remain outside this explicit Trade/Bestell extension on native PostgreSQL',live,async()=>{
 for(const system of ['tradefoto.history.cash','tradefoto.weum','tradefoto.inventur','tradefoto.lieferantenrechnungen','synthetic-unknown'])await native(async f=>{
  const run=await f.ready([row(1)]);assert.equal(await step(f.engine,f,run),null,system);assert.equal(f.targets().length,0);
 },{profile:C.defineDataImportProfile(profileInput({sourceSystem:system}))});
});
test('actual Trade runtime uses the same private complete-cursor pass for a current master profile on native PostgreSQL',live,async()=>{
 let f;const trace=[];
 const runtime=instrumentedRuntime(trace,async()=>(await f.sql("SELECT count(*)::int AS n FROM trade.import_master_records WHERE source_table='KUNDEN'"))[0].n);
 const M=req('lib/tradefoto-master-profiles'),table=M.tableFor('KUNDEN'),rows=[1,2,3,4,5].map(n=>({...Object.fromEntries(table.columns.map(c=>[c.name,null])),KUND_NR:String(n),NACHNAME:'Synthetic '+n}));
 await nativeRuntime(runtime,{kind:'trade',values:{KUNDEN:rows}},async fixture=>{
  f=fixture;let source=await f.upload();source=await f.finish(source,'review');const id=source.tables.find(t=>t.name==='KUNDEN').run.id;
  for(let i=0;source.status!=='applied';i++){assert.ok(i<500);f.reload();source=await f.runtime.sourceOperation(f.getSession,source.id,'apply',{expectedRevision:source.revision});assert.equal(source.readyPlanValidation,undefined);}
  assert.deepEqual(trace.filter(x=>x.id===id).map(x=>x.n),[2,4,5]);assert.equal(source.tables.find(t=>t.name==='KUNDEN').run.counts.applied,5);
 });
});
