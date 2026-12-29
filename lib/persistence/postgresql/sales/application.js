'use strict';
const {Pool}=require('pg');
const {configuration,verifyEnvironment}=require('../core/environment');
const {schemaFingerprint}=require('../core/fingerprint');
const {createPostgresqlPersistenceProvider}=require('../provider');
const {SCHEMAS,SEARCH_PATH}=require('./layout');
const {createSalesSchemaPlan}=require('./schema');
const {createSalesCatalog}=require('./catalog');
async function openSalesDevelopmentApplication(options={}){
  const stage=options.stage||5;
  const config=configuration({...options,domain:'sales'});
  // Retain qualified connections up to the existing connection limit; hourly
  // replacement and environment/schema validation remain unchanged.
  const pool=new Pool({...config,min:config.max}),initialized=new WeakSet();
  const catalog=createSalesCatalog(stage);
  if(stage>=7)require('../boundary/catalog').assertBoundaryCatalog();
  if(stage>=8)require('../reporting/catalog').assertReportingCatalog();
  async function prepareClient(client){
    if(!initialized.has(client)){
      await verifyEnvironment(client,{domain:'sales',purpose:options.purpose||'app',binding:options.binding});
      await client.query('SET search_path='+SEARCH_PATH);
      const rows=(await client.query('SELECT stage,source_sha256,plan_sha256,target_sha256 FROM gp.sales_migration_history ORDER BY stage')).rows;
      if(rows.at(-1)?.stage!==stage||rows.some(r=>r.plan_sha256!==createSalesSchemaPlan(r.stage).digest||r.source_sha256!==createSalesSchemaPlan(r.stage).sourceSchemaSha256)||await require('./import-delete').target(client,rows.at(-1).target_sha256)!==await schemaFingerprint(client,SCHEMAS))throw new Error('Sales application schema contract mismatch');
      initialized.add(client);
    }
  }
  const boundedPool={
    async connect(){
      const acquired=performance.now();
      const client=await pool.connect();
      try{options.onDevelopmentMetric?.({domain:'sales',kind:'poolWait',milliseconds:performance.now()-acquired});}catch{}
      return client;
    },
    end:()=>pool.end(),on:(...args)=>pool.on(...args),removeListener:(...args)=>pool.removeListener(...args),
  };
  try{
    const client=await boundedPool.connect();
    try{await prepareClient(client);client.release();}catch(error){client.release(true);throw error;}
    const entries=[...catalog.entries,...(stage>=7?[...require('../boundary/catalog').SALES_BOUNDARY_CATALOG,...require('../boundary/personal-actions').CATALOG]:[]),...(stage>=8?require('../reporting/catalog').REPORTING_BOUNDARY_CATALOG:[])];
    if(stage>=7)entries.push(require('../boundary/transaction-activity').CATALOG.sales);
    if(stage>=8)entries.push(...require('../reporting/branch-article-catalog').BRANCH_ARTICLE_CATALOG);
    if(stage>=8)entries.push(...require('./import-recheck-catalog').IMPORT_RECHECK_CATALOG);
    if(stage>=8)entries.push(...require('./import-issues-catalog').IMPORT_ISSUES_CATALOG);
    if(stage>=8)entries.push(...require('./import-source-tolerance-catalog').CATALOG);
    if(stage>=8)entries.push(...require('./cash-publication-batches').CASH_PUBLICATION_BATCH_CATALOG);
    if(stage>=8)entries.push(...require('./cash-location-reads').CATALOG);
    if(stage>=8)entries.push(...require('./cash-customer-search').CATALOG);
    if(stage>=8)entries.push(...require('./access-catalog').CATALOG);
    if(stage>=8)entries.push(...require('./import-batches').IMPORT_BATCH_CATALOG);
    if(stage>=8)entries.push(...require('./article-price-batches').CATALOG);
    if(stage>=8)entries.push(...require('./import-delete-catalog').CATALOG);
    if(stage>=8)entries.push(...require('./import-reader-batches').IMPORT_READER_BATCH_CATALOG);
    if(stage>=8)entries.push(...require('./import-history-snapshots-catalog').CATALOG);
    if(stage>=8)entries.push(...require('../../../sales-report-receipt-issues').postgresql());
    const cashPages=require('./cash-snapshot-pages').indexedCashSnapshotPages(entries);
    const indexed=require('./cash-reference-pages').indexedCashReferencePages(require('./import-work-queues').indexedImportWorkQueues(cashPages));
    const provider=createPostgresqlPersistenceProvider({pool:boundedPool,prepareClient,catalog:indexed,poolOwnership:'provider'});
    if(stage>=8)require('../../repositories/import-batch-support').enableImportBatches(provider);
    return Object.freeze({provider,close:()=>provider.close(),stage,productActivation:false});
  }catch(error){await pool.end();throw error;}
}
module.exports={openSalesDevelopmentApplication};
