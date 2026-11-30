"use strict";
// Synthetic rows only. Uses the installed modules directly, without require hooks.
// The runtime runs on native PostgreSQL; there is no in-memory database.
const assert=require('node:assert/strict');
const C=require('../lib/data-import-contract'),M=require('../lib/tradefoto-master-profiles');
const {createIntegrationSecretVault}=require('../lib/integration-secret-vault');
const {createDataImportRuntime}=require('../lib/persistence/repositories/data-import-runtime');
const {readTradeFotoFullSource,definitions}=require('../lib/tradefoto-full-import-source');
const {DATA_IMPORT_PERMISSIONS:P}=require('../lib/data-import-access');
const TIME='2026-11-11T12:00:00.000Z';
function sourceBuffer(){const b=Buffer.alloc(4096);b.write('Standard ACE DB',4);b[0x14]=3;return b;}
const rawMaster=(name,extra={})=>({...Object.fromEntries(M.tableFor(name).columns.map(c=>[c.name,null])),...extra});
function readerFactory(kind,values={},counts={}) {
 const defs=definitions(kind);return ()=>({getTableNames:()=>defs.map(d=>d.name),getTable:name=>{
  const def=defs.find(d=>d.name===name),rows=values[name]||[];assert(def);
  return {rowCount:counts[name]??rows.length,getColumnNames:()=>def.columns.map(c=>c.name),getColumns:()=>def.columns.map(c=>({name:c.name,type:c.type})),
   getData:({columns,rowOffset=0,rowLimit=Infinity})=>rows.slice(rowOffset,rowOffset+rowLimit).map(row=>Object.fromEntries(columns.map(key=>[key,row[key]??null])))};
 }});
}
// Native PostgreSQL runtime on the synthetic Core/Sales pair (GP_PG_MIGRATION_LIVE).
// Data import sources live in Core; runs, rows, events and histories in Sales.
async function withNativeFixture({kind='trade',values={},counts={},allowApply=true}={},work){
 const {withCoreFixture}=require('./postgresql-migration/core-fixture'),{withSalesFixture}=require('./postgresql-migration/sales-fixture');
 const {openTwoDatabaseDevelopmentApplication}=require('../lib/persistence/postgresql/boundary/application');
 return withCoreFixture(core=>withSalesFixture(8,async sales=>{
  await core.application.close();await sales.application.close();
  const app=await openTwoDatabaseDevelopmentApplication({coreUrl:process.env.GP_CORE_APP_URL,salesUrl:process.env.GP_SALES_APP_URL,stage:8,authorize:async()=>true});
  const state={session:{employeeNumber:'synthetic-1',accountId:'personal-1',isEmployee:true,role:'developer',permissions:[...Object.values(P),'sales:analytics:access','sales:analytics:company:read']}};
  const getSession=async()=>state.session,keyVault=createIntegrationSecretVault({activeKeyId:'synthetic',keys:{synthetic:Buffer.alloc(32,7)}});
  const readSource=options=>readTradeFotoFullSource({...options,send:options.onMessage,readerFactory:readerFactory(kind,values,counts)});
  const options={access:app.provider,vault:keyVault,allowApply,readSource,clock:()=>TIME};
  const runtimes=[];let runtime;
  const reload=()=>{runtime=createDataImportRuntime(options);runtimes.push(runtime);return runtime;};reload();
  const upload=(buffer=sourceBuffer())=>runtime.upload(getSession,{buffer,kind});
  async function finish(source,action){let n=0;do{source=await runtime.sourceOperation(getSession,source.id,action,{expectedRevision:source.revision});
   if(++n>700)throw new Error('Synthetic source operation did not terminate');}while(source.status===({review:'reviewing',apply:'applying',undo:'reverting'}[action]));return source;}
  const salesRows=async(sql,params=[])=>(await sales.client.query(sql,params)).rows;
  const coreRows=async(sql,params=[])=>{await core.migrator.query('SET ROLE gp_core_owner');try{return (await core.migrator.query(sql,params)).rows;}finally{await core.migrator.query('RESET ROLE');}};
  try{await work({provider:app.provider,state,getSession,keyVault,options,upload,reload,finish,sales:salesRows,core:coreRows,get runtime(){return runtime;}});}
  finally{for(const value of runtimes)await value.stop();await app.close();}
 }));
}
module.exports={withNativeFixture,sourceBuffer,rawMaster,readerFactory,TIME};
