'use strict';
// Native PostgreSQL replacement for the removed in-memory trade insight fixture.
// The import, publication and insight repositories run unchanged against the
// synthetic Core/Sales pair; only the caller session is held in memory so
// tests can narrow rights exactly as the historical fixture did.
const {withReportFixture}=require('./postgresql-migration/report-fixture');
const {insightFixture,rights}=require('./trade-insights-fixture');
const {createTradeInsightRuntime}=require('../lib/persistence/repositories/trade-insights');
const enabled=process.env.GP_PG_MIGRATION_LIVE==='1';
const scopeId='synthetic-migration',ownerId='00001';
async function withTradeInsights(work,{seedBase=true}={}){
 return withReportFixture(async f=>{
  await f.core.migrator.query('SET ROLE gp_core_owner');
  await f.core.migrator.query("INSERT INTO gp.cost_centers(id,code,name,type,cost_center_type_id) VALUES('cc19','19','Synthetic 19','branch','branch'); INSERT INTO gp.locations(id,name,active,cost_center_id) VALUES('19','Synthetic 19',1,'cc19')");
  await f.core.migrator.query('RESET ROLE');
  const source=await insightFixture({access:f.access,protection:f.protection,scopeId,ownerId,seedBase});
  const runtime=createTradeInsightRuntime({...f.runtimeOptions,today:()=> '2026-09-14'});
  const state={session:{id:'synthetic-session',employeeNumber:ownerId,sessionKind:'employee',isEmployee:true,permissions:rights,scopes:[]}};
  await work({...source,report:f,app:{provider:f.access},vault:f.vault,protection:f.protection,state,runtime,
   run:(kind,input={})=>runtime.run(async()=>state.session,kind,input)});
 },{warmWorkers:false});
}
module.exports={withTradeInsights,rights,enabled,scopeId,ownerId};
