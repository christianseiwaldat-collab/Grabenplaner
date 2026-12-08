"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const C=require('../lib/data-import-contract');
const M=require('../lib/tradefoto-master-profiles'),H=require('../lib/tradefoto-history-profiles');
const {SQLITE_APPLICATION_CATALOG}=require('../lib/persistence/sqlite/application-catalog');
const {ensureSqliteDataImportRuntimeSchema,DATA_IMPORT_RUNTIME_SCHEMA_SQL}=require('../lib/persistence/sqlite/operations/data-import-runtime-schema');
const {SQLITE_DATA_IMPORT_RUNTIME_CATALOG}=require('../lib/persistence/sqlite/data-import-runtime-catalog');
const {compilePostgresqlDialectEntry}=require('../lib/persistence/postgresql/dialect-compiler');
const {createIntegrationSecretVault}=require('../lib/integration-secret-vault');
const {loadManagedDataImportProtection}=require('../lib/data-import-managed-protection');
const {createDataImportRuntime}=require('../lib/persistence/repositories/data-import-runtime');
const {createDataImportMappingRuntime}=require('../lib/persistence/repositories/data-import-mapping-runtime');
const {createManagedSalesHistoryRuntime}=require('../lib/persistence/repositories/sales-history-runtime');
const {buildDataImportMappingProjection}=require('../lib/data-import-mapping-access');
const {ensureSqliteCrmSchema}=require('../lib/persistence/sqlite/operations/crm-schema');
const {readTradeFotoFullSource,definitions,READ_PAGE_ROWS}=require('../lib/tradefoto-full-import-source');
const {DATA_IMPORT_PERMISSIONS:P,buildDataImportProjection,dataImportPermissionDependencies}=require('../lib/data-import-access');
const TIME='2026-09-05T12:00:00.000Z',code=wanted=>e=>e?.code===wanted;
const sourceBuffer=()=>{const b=Buffer.alloc(4096);b.write('Standard ACE DB',4);b[0x14]=3;return b;};
const base=()=>({employeeNumber:'synthetic-1',accountId:'personal-1',isEmployee:true,role:'developer',permissions:[...Object.values(P),'sales:analytics:access','sales:analytics:company:read']});
const vault=()=>createIntegrationSecretVault({activeKeyId:'synthetic',keys:{synthetic:Buffer.alloc(32,7)}});
function readerFactory(kind,values={},counts={}) {
  const defs=definitions(kind);
  return ()=>({getTableNames:()=>defs.map(d=>d.name),getTable:name=>{
    const def=defs.find(d=>d.name===name),rows=values[name]||[];
    return {rowCount:counts[name]??rows.length,getColumnNames:()=>def.columns.map(c=>c.name),getColumns:()=>def.columns.map(c=>({name:c.name,type:c.type})),
      getData:({columns,rowOffset=0,rowLimit=Infinity})=>rows.slice(rowOffset,rowOffset+rowLimit).map(row=>Object.fromEntries(columns.map(key=>[key,row[key]??null])))};
  }});
}
const rawMaster=(name,extra)=>({...Object.fromEntries(M.tableFor(name).columns.map(c=>[c.name,null])),...extra});
const rawHistory=(name,extra)=>({...Object.fromEntries(H.tableFor('cash',name).columns.map(c=>[c.name,null])),...extra});
async function removeSource(f,source){
 f.database.exec('CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,entity_type TEXT,entity_id TEXT,detail TEXT,created_at TEXT)');
 let result={revision:source.revision};
 for(let n=0;n<200&&!result.deleted;n++)result=await f.runtime.sourceOperation(f.getSession,source.id,'delete',{expectedRevision:result.revision});
 assert.equal(result.deleted,true);return result;
}

test('content dates exclude scheduled dates, time-only values, invalid dates and far-future outliers',()=>{
 const dates=require('../lib/data-import-content-date'),profile=M.profileFor('ARTIKEL_STAMM'),result=dates.empty();
 dates.accumulate(result,profile,[{'Änderungsdatum':'2026-02-30T10:00:00.000'}, {'Änderungsdatum':'1899-12-30T12:00:00.000'},
  {'Änderungsdatum':'2099-01-01T00:00:00.000'}, {'ZukunftsUVPab':'2026-09-05T23:59:00.000'},
  {'Änderungsdatum':'2026-09-03T23:58:00'}],TIME);
 assert.equal(result.value,'2026-09-03T23:58:00.000');
 assert.deepEqual(result.evidence,{table:'ARTIKEL_STAMM',field:'Änderungsdatum'});
 assert.equal(dates.civil('2026-09-03T23:58:00.000Z'),null);
});

function runtimeCountProof(name,declaredRows,expectedRows,extra={}) {
  const profile=definitions('trade').find(table=>table.name===name).profile;
  return require('../lib/data-import-source-tolerance').defineDataImportSourceTolerance({id:'synthetic-late-runtime-'+name.toLowerCase(),recordedAt:TIME,
    approvalReference:'synthetic-explicit-approval',reason:'Independent synthetic source verification',evidenceReference:'synthetic-evidence',sourceSystem:profile.sourceSystem,
    sourceTable:name,profileHash:profile.fingerprint,sourceInstance:'tradefoto-trade',schemaSha256:profile.schemaSha256,
    fileSha256:crypto.createHash('sha256').update(sourceBuffer()).digest('hex'),declaredRows,expectedRows,...extra});
}

test('catalog continuation quarantines an alias whose parent article was held back',async()=>{
 const article=rawMaster('ARTIKEL_STAMM',{EAN:'0000000000042',Artikelbezeichnung:'Synthetic accepted article',MWST:1,'Änderungsdatum':'2026-09-03T13:00:00.000',Verkaufspreis:'12',eNvk:'10'});
 const alias=rawMaster('ARTIKEL_ZWEITEAN',{EAN:'0000000000099',ZweitEAN:'4006381333931',Rang:1});
 const sync=require('../lib/data-import-article-sync').createDataImportArticleSync();
 const prepared=await sync.prepareSource({id:'a'.repeat(64),fileSha256:'b'.repeat(64),createdAt:TIME,tables:[{name:'ARTIKEL_STAMM',run:{id:'article-run'}},{name:'ARTIKEL_ZWEITEAN',run:{id:'alias-run'}}]},
  async table=>({rows:table==='ARTIKEL_STAMM'?[article]:[alias],after:1,complete:true}),async()=>{});
 assert.equal(prepared.quarantinedAliases,1);assert.equal(prepared.normalizedArticles.length,1,JSON.stringify(prepared.rows));
 assert.equal(prepared.normalizedArticles[0].description,'Synthetic accepted article');
});


test('Productive Block 1: rights are cumulative, personal and not granted by a role name',()=>{
  assert.equal(buildDataImportProjection(base()).prepare,true);
  for(const change of [{permissions:[]},{employeeNumber:null},{isEmployee:false},{mustChangePassword:true},{sessionKind:'organization'},
    {permissions:[...Object.values(P),'sales:analytics:access']}])assert.equal(buildDataImportProjection({...base(),...change}).read,false);
  assert.equal(dataImportPermissionDependencies(base().permissions).valid,true);
  assert.equal(dataImportPermissionDependencies([P.APPLY]).valid,false);
});


test('Productive Block 2: mapping rights require personal import and separate business capabilities',()=>{
  const s=base(); assert.equal(buildDataImportMappingProjection(s).read,false);
  s.permissions.push('crm:access','crm:customers:read'); let p=buildDataImportMappingProjection(s);
  assert.deepEqual(p.tables,[{table:'KUNDEN',label:'Kunden / CRM',write:false,undo:false}]);
  s.permissions.push('crm:customers:write'); assert.equal(buildDataImportMappingProjection(s).tables[0].write,true);
  s.permissions.push('employees:read','employees:write'); assert.equal(buildDataImportMappingProjection(s).tables.length,1);
  s.permissions.push('personnel:central:read','personnel:central:write'); assert.equal(buildDataImportMappingProjection(s).tables.find(t=>t.table==='MITARBEITER').write,true);
  s.sessionKind='organization';assert.equal(buildDataImportMappingProjection(s).read,false);
});

test('Productive Block 3: source pages preserve every ordinal, count mismatch and excluded fields with bounded reads',async()=>{
  const name='FILIALEN',length=READ_PAGE_ROWS*2+1,rows=Array.from({length},(_,i)=>rawMaster(name,{FilialID:String(i+1)}));
  const factory=readerFactory('trade',{[name]:rows},{[name]:length+4}),reads=[],messages=[];
  const wrapped=()=>{const reader=factory();return {...reader,getTable(table){const original=reader.getTable(table);return {...original,getData(options){
    if(table===name)reads.push({...options});return original.getData(options);
  }};}};};
  let received=0,busy=false;
  await readTradeFotoFullSource({buffer:sourceBuffer(),kind:'trade',readerFactory:wrapped,send:async message=>{
    assert.equal(busy,false);busy=true;await Promise.resolve();
    if(message.type==='table'&&message.name===name)messages.push(message);
    if(message.type==='rows'&&message.name===name){assert.equal(message.startRow,received+1);assert.ok(message.rows.length<=200);
      for(const row of message.rows){received++;assert.equal(row.FilialID,String(received));}}
    busy=false;
  }});
  assert.equal(received,length);assert.equal(messages[0].expectedRows,length);assert.equal(messages[0].declaredRows,length+4);
  assert.deepEqual(reads.map(r=>[r.rowOffset,r.rowLimit]),[[0,C.LIMITS.rows+1],[0,READ_PAGE_ROWS],[READ_PAGE_ROWS,READ_PAGE_ROWS],[READ_PAGE_ROWS*2,1]]);
  assert.deepEqual(reads[0].columns,[]);assert.ok(reads.slice(1).every(r=>r.columns.length>0));
});

test('Productive Block 3: a short decoded page cannot finish a source after its count pass',async()=>{
  const name='FILIALEN',factory=readerFactory('trade',{[name]:[rawMaster(name,{FilialID:'18'})]}),messages=[];
  const wrapped=()=>{const reader=factory();return {...reader,getTable(table){const original=reader.getTable(table);return {...original,
    getData:options=>table===name&&options.columns.length?[]:original.getData(options)};}};};
  await assert.rejects(readTradeFotoFullSource({buffer:sourceBuffer(),kind:'trade',readerFactory:wrapped,send:async m=>messages.push(m.type)}),code('IMPORT_SOURCE_READ_COUNT_CHANGED'));
  assert.ok(!messages.includes('complete'));
});

test('Productive Block 1: reader rejects unexpected schema and file type and awaits each staging acknowledgement',async()=>{
  const events=[];let inFlight=0;
  await readTradeFotoFullSource({buffer:sourceBuffer(),kind:'cash',readerFactory:readerFactory('cash'),send:async msg=>{
    assert.equal(inFlight++,0);await new Promise(r=>setImmediate(r));events.push(msg.type);inFlight--;
  }});assert.equal(events[0],'manifest');assert.equal(events.at(-1),'complete');
  await assert.rejects(readTradeFotoFullSource({buffer:Buffer.alloc(4096),kind:'cash',send:()=>{}}),code('IMPORT_SOURCE_FORMAT_INVALID'));
  const factory=readerFactory('cash'),reader=factory();reader.getTableNames=()=>[];
  await assert.rejects(readTradeFotoFullSource({buffer:sourceBuffer(),kind:'cash',readerFactory:()=>reader,send:()=>{}}),code('IMPORT_SOURCE_TABLE_MISSING'));
});

test('reader skips and reports additive source tables and columns but still rejects changed known columns',async()=>{
  const name=definitions('cash')[0].name,known=definitions('cash')[0].columns;
  const variant=change=>()=>{const reader=readerFactory('cash')();const getTable=reader.getTable;
    return {...reader,getTableNames:()=>[...definitions('cash').map(d=>d.name),...(change.tables||[])],getTable:table=>{const original=getTable(table);
      return table===name&&change.columns?{...original,getColumns:()=>change.columns(original.getColumns())}:original;}};};
  const read=async change=>{const messages=[],requested=[];
    await readTradeFotoFullSource({buffer:sourceBuffer(),kind:'cash',readerFactory:()=>{const reader=variant(change)();const getTable=reader.getTable;
      return {...reader,getTable:table=>{const original=getTable(table);return {...original,getData:options=>{requested.push(...options.columns);return original.getData(options);}};}};},send:async m=>{messages.push(m);}});
    return {manifest:messages[0],requested};};
  assert.equal((await read({})).manifest.sourceAdditions,null);
  const added=await read({tables:['NewSourceTable'],columns:columns=>[...columns,{name:'NewFlag',type:'boolean'}]});
  assert.deepEqual(added.manifest.sourceAdditions,{tables:['NewSourceTable'],columns:[{table:name,columns:['NewFlag']}]});
  assert.ok(added.manifest.excludedTableNames.includes('NewSourceTable'));
  assert.ok(!added.requested.includes('NewFlag'));
  assert.deepEqual((await read({columns:columns=>[{name:'Inserted',type:'text'},...columns]})).manifest.sourceAdditions,{tables:[],columns:[{table:name,columns:['Inserted']}]});
  for(const columns of [
    list=>list.slice(1),
    list=>[list[1],list[0],...list.slice(2)],
    list=>[{...list[0],type:list[0].type==='text'?'long':'text'},...list.slice(1)],
    list=>[{...list[0],name:list[0].name+'_renamed'},...list.slice(1)],
    list=>[...list,{...list[0]}],
  ])await assert.rejects(read({columns}),code('IMPORT_SOURCE_SCHEMA_CHANGED'));
  assert.ok(known.length>1);
});

// Native PostgreSQL runtime fixture for the release checks that previously ran
// on the removed in-memory application database. Core and Sales are the real
// synthetic pair; only the Access reader is replaced by in-memory tables.
const live={skip:process.env.GP_PG_MIGRATION_LIVE!=='1'};
async function nativeRuntimeFixture(work,{kind='trade',values={},counts={}}={}){
 const {withCoreFixture}=require('../test-support/postgresql-migration/core-fixture');
 const {withSalesFixture}=require('../test-support/postgresql-migration/sales-fixture');
 const {openTwoDatabaseDevelopmentApplication}=require('../lib/persistence/postgresql/boundary/application');
 return withCoreFixture(core=>withSalesFixture(8,async sales=>{
  await core.application.close();await sales.application.close();
  const app=await openTwoDatabaseDevelopmentApplication({coreUrl:process.env.GP_CORE_APP_URL,salesUrl:process.env.GP_SALES_APP_URL,stage:8,authorize:async()=>true});
  const state={session:base()},getSession=async()=>state.session,keyVault=vault();
  const options={access:app.provider,vault:keyVault,allowApply:true,clock:()=>TIME,
   readSource:o=>readTradeFotoFullSource({...o,readerFactory:readerFactory(kind,values,counts),send:o.onMessage})};
  let runtime=createDataImportRuntime(options);
  const f={core,app,provider:app.provider,state,getSession,keyVault,options,
   upload:(buffer=sourceBuffer())=>runtime.upload(getSession,{buffer,kind}),
   async reload(){await runtime.stop();runtime=createDataImportRuntime(options);return runtime;},
   async finish(source,action){let n=0;do{source=await runtime.sourceOperation(getSession,source.id,action,{expectedRevision:source.revision});
    if(++n>700)throw new Error('Synthetic loop did not terminate');}while(source.status===({review:'reviewing',apply:'applying',undo:'reverting'}[action]));return source;},
   async sales(sql,params=[]){return (await sales.client.query(sql,params)).rows;},
   get runtime(){return runtime;}};
  try{await work(f);}finally{await runtime.stop();await app.close();}
 }));
}

test('import completion keeps the prior successfully applied source and durable phase timestamps on native PostgreSQL',live,()=>nativeRuntimeFixture(async f=>{
 let at=TIME;f.options.clock=()=>at;await f.reload();
 const finish=async source=>{
  at=new Date(Date.parse(at)+60000).toISOString();
  source=await f.finish(source,'review');assert.equal(source.reportPhases.review.finishedAt,at);
  at=new Date(Date.parse(at)+120000).toISOString();
  return f.finish(source,'apply');
 };
 const first=await finish(await f.upload());
 at=new Date(Date.parse(at)+60000).toISOString();
 const different=sourceBuffer();different[3999]=27;
 const second=await finish(await f.upload(different));
 await f.reload();
 const current=await f.runtime.sourceOperation(f.getSession,second.id,'read');
 assert.equal(current.status,'applied');
 assert.equal(current.reportPhases.apply.finishedAt,at);
 assert.equal((await f.runtime.previousCompletion(f.getSession,current)).id,first.id);
 assert.equal(await f.runtime.previousCompletion(async()=>({...base(),employeeNumber:'another'}),current),null);
}));

test('recovery proof metadata stays private in source reads, overview and history on native PostgreSQL',live,()=>nativeRuntimeFixture(async f=>{
 let source=await f.upload();source=await f.finish(source,'review');
 const protection=await loadManagedDataImportProtection({access:f.provider,vault:f.keyVault});
 await f.core.migrator.query('SET ROLE gp_core_owner');
 try{
  const row=(await f.core.migrator.query('SELECT id,scope_id,owner_id,revision,payload FROM gp.data_import_sources WHERE id=$1',[source.id])).rows[0];
  const ctx=['source',row.scope_id,row.owner_id,row.id,Number(row.revision)],data=protection.open(row.payload,ctx);
  data.complete=false;data.status='interrupted';data.error='IMPORT_SOURCE_REUPLOAD_REQUIRED';
  data.freshSourceRecovery={format:'internal-recovery-marker',planSha256:'a'.repeat(64),requiresFreshAccess:true,previousIndependentCountProof:{privateEvidence:'PRIVATE_SOURCE_COUNT_PROOF'}};
  assert.equal((await f.core.migrator.query('UPDATE gp.data_import_sources SET payload=$1 WHERE id=$2',[protection.seal(data,ctx),source.id])).rowCount,1);
 }finally{await f.core.migrator.query('RESET ROLE');protection.destroy();}
 await f.reload();
 const views=[await f.runtime.sourceOperation(f.getSession,source.id,'read'),...(await f.runtime.overview(f.getSession)).items,...(await f.runtime.list(f.getSession,{})).items];
 assert.equal(views.length,3);
 for(const view of views){assert.equal(view.status,'interrupted');assert.equal(view.complete,false);assert.equal(view.requiresFreshAccess,true);
  assert.equal(Object.hasOwn(view,'freshSourceRecovery'),false);assert.equal(JSON.stringify(view).includes('PRIVATE_SOURCE_COUNT_PROOF'),false);assert.equal(JSON.stringify(view).includes('previousIndependentCountProof'),false);
 }
}));

{
 const name='ARTIKEL_FILIALEN',ean='0000000000042';
 const stock={...Object.fromEntries(H.tableFor('trade',name).columns.map(column=>[column.name,null])),EAN:ean,FilialID:18,FBestand:2};
 const values={ARTIKEL_STAMM:[rawMaster('ARTIKEL_STAMM',{EAN:ean})],FILIALEN:[rawMaster('FILIALEN',{FilialID:'18'})],[name]:[stock]};
 test('a new v2 stock source with verified pending evidence remains blocked until separate owner approval on native PostgreSQL',live,()=>nativeRuntimeFixture(async f=>{
  const proof=runtimeCountProof(name,2,1,{requiresExplicitApproval:true});
  f.options.sourceTolerances=[proof];await f.reload();
  let source=await f.upload();source=await f.finish(source,'review');
  const before=source.tables.find(table=>table.name===name);
  assert.equal(before.profileHash,H.profileFor('trade',name).fingerprint);
  assert.equal(source.status,'needs_review');assert.deepEqual(before.run.gates,['SOURCE_ROW_COUNT_MISMATCH']);
  assert.equal(before.run.acceptedDeviations,undefined);assert.deepEqual(before.run.availableSourceTolerances,[proof]);
  const manifest=async()=>(await f.sales('SELECT manifest FROM integration.data_import_runs WHERE id=$1',[before.run.id]))[0].manifest;
  const members=async runId=>(await f.sales('SELECT count(*)::int AS n FROM integration.import_history_snapshot_members'+(runId?' WHERE run_id=$1':''),runId?[runId]:[]))[0].n;
  const original=await manifest();
  assert.equal((await f.sales("SELECT count(*)::int AS n FROM integration.data_import_events WHERE action LIKE 'import.source-tolerance.accepted%'"))[0].n,0);
  await assert.rejects(f.runtime.sourceOperation(f.getSession,source.id,'apply',{expectedRevision:source.revision}),code('IMPORT_DECISION_GATE'));
  assert.equal(await members(),0);
  await f.reload();source=await f.runtime.sourceOperation(f.getSession,source.id,'read');
  assert.deepEqual(source.tables.find(table=>table.name===name).run.gates,['SOURCE_ROW_COUNT_MISMATCH']);
  source=await f.runtime.sourceOperation(f.getSession,source.id,'approve-counts',{expectedRevision:source.revision});
  const accepted=source.tables.find(table=>table.name===name).run;
  assert.equal(accepted.id,before.run.id);assert.deepEqual(accepted.gates,[]);
  assert.deepEqual(accepted.acceptedDeviations,[proof]);assert.equal(accepted.sourceToleranceReceipts.length,1);
  assert.equal(await manifest(),original);
  assert.equal(await members(),0);
  await f.reload();source=await f.runtime.sourceOperation(f.getSession,source.id,'read');
  assert.deepEqual(source.tables.find(table=>table.name===name).run.sourceToleranceReceipts,accepted.sourceToleranceReceipts);
  source=await f.finish(source,'apply');assert.equal(source.status,'applied');
  assert.equal((await f.sales('SELECT status FROM integration.import_history_snapshots WHERE run_id=$1',[before.run.id]))[0].status,'published');
  assert.equal(await members(before.run.id),1);
 },{values,counts:{[name]:2}}));
}
