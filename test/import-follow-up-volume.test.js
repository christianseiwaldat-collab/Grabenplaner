'use strict';
// A follow-up export must only write what really changed, and a requested
// takeover must not review every row twice. Native regression.
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../lib/data-import-contract'),H=require('../lib/tradefoto-history-profiles'),M=require('../lib/tradefoto-master-profiles');
const {withCoreFixture}=require('../test-support/postgresql-migration/core-fixture');
const {withSalesFixture}=require('../test-support/postgresql-migration/sales-fixture');
const {openTwoDatabaseDevelopmentApplication}=require('../lib/persistence/postgresql/boundary/application');
const {createDataImportRepository}=require('../lib/persistence/repositories/data-import');
const {createDataImportEngine}=require('../lib/data-import-engine');
const {createImportHistoryWriters}=require('../lib/persistence/repositories/import-history');
const {createImportMasterWriters}=require('../lib/persistence/repositories/import-master-data');
const enabled=process.env.GP_PG_MIGRATION_LIVE==='1',BOUND=400;
const fixture=work=>withCoreFixture(core=>withSalesFixture(8,async sales=>{
  await core.application.close();await sales.application.close();
  const app=await openTwoDatabaseDevelopmentApplication({coreUrl:process.env.GP_CORE_APP_URL,salesUrl:process.env.GP_SALES_APP_URL,stage:8,authorize:async()=>true});
  try{await work({...sales,access:app.provider});}finally{await app.close();}
}));

const orders=H.profileFor('trade','BestellVerteilung'),articles=M.profileFor('ARTIKEL_STAMM');
const actor={scopeId:'synthetic-follow-up',ownerId:'00001'},masters='synthetic-follow-up-masters',instance='synthetic-follow-up-bestell';
const EAN='000000000050',DAYS=['2026-10-15','2026-10-16','2026-10-17'].map(day=>day+'T10:00:00.000Z');
const order=key=>H.prepareTradeFotoHistoryRow('trade',orders.sourceTable,{
  ...Object.fromEntries(H.tableFor('trade',orders.sourceTable).columns.map(column=>[column.name,null])),
  BestellNr:'synthetic-order',BestellId:String(key),FilialID:'18',EAN,Artikelbezeichnung:'Synthetic order item '+key,Menge:'1',
});
const article=text=>C.normalizeDataImportRow(articles,M.prepareTradeFotoMasterRow('ARTIKEL_STAMM',{
  ...Object.fromEntries(M.tableFor('ARTIKEL_STAMM').columns.map(column=>[column.name,null])),EAN,Artikelbezeichnung:text,
})).data;

test('Native follow-up import leaves historical rows alone when only the revision of a referenced article moved',{skip:!enabled},()=>fixture(async f=>{
  let at=DAYS[0];
  const masterWriter=createImportMasterWriters({protection:f.protection})[articles.entity];
  const masterContext=()=>({...actor,sourceInstance:masters,sourceSystem:articles.sourceSystem,sourceTable:articles.sourceTable,profileHash:articles.fingerprint,at});
  const engine=()=>createDataImportEngine({repository:createDataImportRepository(f.access),protection:f.protection,profiles:[orders],sharedPayloads:true,
    writers:{[orders.entity]:createImportHistoryWriters({protection:f.protection,authorize:()=>true,resolveMasterSourceInstance:()=>masters})[orders.entity]},
    getActor:()=>actor,authorize:()=>true,clock:()=>at});
  async function importFile(sha,rows){
    const e=engine();let run=await e.start({profileHash:orders.fingerprint,manifest:{sourceInstance:instance,fileSha256:sha.repeat(64),
      schemaSha256:orders.schemaSha256,expectedRows:rows.length,declaredRows:rows.length,snapshotAt:at,gates:[]}});
    run=await e.stage(run.id,{expectedRevision:run.revision,startRow:1,rows});run=await e.seal(run.id,run.revision);
    while(run.status==='reviewing')run=await e.review(run.id,run.revision);
    const reviewed=run.counts;
    do run=await e.apply(run.id,run.revision);while(run.status==='applying');
    return {reviewed,run};
  }
  const versions=async()=>(await f.client.query('SELECT count(*)::int n FROM integration.import_history_versions')).rows[0].n;
  const rows=[1,2,3].map(order);
  await f.access.transaction(tx=>masterWriter.create(tx,{id:'synthetic-follow-up-article',data:article('First description')},masterContext()),{isolation:'serializable'});
  assert.deepEqual((await importFile('a',rows)).reviewed,{create:3});
  assert.equal(await versions(),3);

  at=DAYS[1];
  const edited=await f.access.transaction(tx=>masterWriter.update(tx,{id:'synthetic-follow-up-article',expectedRevision:1,data:article('Edited description')},masterContext()),{isolation:'serializable'});
  assert.equal(edited.revision,2);
  const same=await importFile('b',rows);
  assert.deepEqual(same.reviewed,{unchanged:3},'An unrelated article edit is not a change of the order');
  assert.equal(same.run.status,'applied');assert.equal(await versions(),3,'No historical version is copied');

  // The order still refers to the same article after its revision moved, and a
  // real value change is stored with the current reference.
  at=DAYS[2];
  const changed=[...rows.slice(0,2),{...rows[2],Menge:'2'}];
  assert.deepEqual((await importFile('c',changed)).reviewed,{unchanged:2,update:1});
  assert.equal(await versions(),4);
}));

test('Native requested takeover reviews an untouched table once and still rechecks a table that was reviewed for a preview',{skip:!enabled},()=>fixture(async f=>{
  const {definitions,readTradeFotoFullSource}=require('../lib/tradefoto-full-import-source'),defs=definitions('bestell');
  const repair=id=>({...Object.fromEntries(H.tableFor('trade','Reparatur').columns.map(c=>[c.name,null])),ReparaturNr:id,FilialId:'18',AName:'Synthetic '+id});
  const sourceRows=[1,2,3].map(repair);
  const readerFactory=()=>({getTableNames:()=>defs.map(d=>d.name),getTable:name=>{
    const def=defs.find(d=>d.name===name),rows=name==='Reparatur'?sourceRows:[];
    return {rowCount:rows.length,getColumnNames:()=>def.columns.map(c=>c.name),getColumns:()=>def.columns.map(c=>({name:c.name,type:c.type})),
      getData:({columns,rowOffset=0,rowLimit=Infinity})=>rows.slice(rowOffset,rowOffset+rowLimit).map(r=>Object.fromEntries(columns.map(k=>[k,r[k]??null])))};
  }});
  const vault=require('../lib/integration-secret-vault').createIntegrationSecretVault({activeKeyId:'synthetic-native',keys:{'synthetic-native':Buffer.alloc(32,61)}});
  const permissions=require('../lib/data-import-access').DATA_IMPORT_PERMISSIONS;
  const session=async()=>({employeeNumber:'00001',accountId:'synthetic-personal',isEmployee:true,permissions:[...Object.values(permissions),'sales:analytics:access','sales:analytics:company:read']});
  async function takeover(scopeId,previewSteps){
    const runtime=require('../lib/persistence/repositories/data-import-runtime').createDataImportRuntime({access:f.access,vault,scopeId,allowApply:true,sharedPayloads:true,syncArticleCatalog:false,
      clock:()=>DAYS[0],readSource:options=>readTradeFotoFullSource({...options,readerFactory,send:options.onMessage})});
    const bytes=Buffer.alloc(4096);bytes.write('Standard ACE DB',4);bytes[0x14]=3;
    let source=await runtime.upload(session,{buffer:bytes,kind:'bestell',fileName:'Trade_DatenBestell.accdb'});
    const step=async action=>{source=await runtime.sourceOperation(session,source.id,action,{expectedRevision:source.revision});};
    for(let i=0;i<previewSteps&&source.status==='reviewing';i++)await step('review');
    for(let i=0;source.status!=='applied';i++){assert.ok(i<BOUND,'Takeover must stay bounded');await step('apply');}
    const runs=source.tables.map(t=>t.run.id);
    const events=(await f.client.query('SELECT run_id,action,count(*)::int n FROM integration.data_import_events WHERE run_id=ANY($1) GROUP BY 1,2',[runs])).rows;
    const count=(action,run)=>events.filter(e=>e.action===action&&(!run||e.run_id===run)).reduce((n,e)=>n+e.n,0);
    const repairs=source.tables.find(t=>t.name==='Reparatur');
    await runtime.stop?.();
    return {count,repairs,tables:source.tables.length,first:source.tables[0].run.id};
  }
  const direct=await takeover('synthetic-direct',0);
  assert.equal(direct.count('import.recheck'),0);assert.equal(direct.count('import.recheck-review-create'),0);
  assert.equal(direct.count('import.review'),direct.tables,'Every table is reviewed exactly once');
  assert.deepEqual(direct.repairs.run.counts,{applied:3});

  // One preview step touched only the first table. Its plan may be outdated by
  // the time of the takeover, every other table is still untouched.
  const preview=await takeover('synthetic-preview',1);
  assert.equal(preview.count('import.recheck'),1);assert.equal(preview.count('import.recheck',preview.first),1);
  assert.equal(preview.count('import.review'),preview.tables+1);
  assert.deepEqual(preview.repairs.run.counts,{applied:3});
}));
