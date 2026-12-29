'use strict';
const crypto=require('node:crypto');
const {schemaFingerprint}=require('../core/fingerprint');
const {SCHEMAS,SEARCH_PATH}=require('./layout');
const trigger='trigger_'+crypto.createHash('sha256').update('data_import_payload_blocks_no_delete').digest('hex').slice(0,20);
const statements=[
 'CREATE INDEX import_history_reference_master ON integration.import_history_references(master_record_id,role,record_id,revision)',
 'CREATE INDEX data_import_row_payload_block ON integration.data_import_row_payload_refs(block_id)',
 'CREATE INDEX data_import_change_payload_block ON integration.data_import_change_payload_refs(block_id)',
 `CREATE OR REPLACE FUNCTION gp."${trigger}"() RETURNS trigger LANGUAGE plpgsql SET search_path=${SEARCH_PATH} AS $body$
 BEGIN
 IF EXISTS(SELECT 1 FROM integration.data_import_row_payload_refs WHERE block_id=OLD.id)
 OR EXISTS(SELECT 1 FROM integration.data_import_change_payload_refs WHERE block_id=OLD.id)
 THEN RAISE EXCEPTION USING MESSAGE='DATA_IMPORT_PAYLOAD_BLOCK_REFERENCED',ERRCODE='23514'; END IF;
 RETURN OLD; END $body$`,
 'CREATE TABLE gp.import_delete_migration_history(version INTEGER PRIMARY KEY CHECK(version=1),plan_sha256 TEXT NOT NULL,base_target_sha256 TEXT NOT NULL,target_sha256 TEXT NOT NULL)',
 'REVOKE ALL ON gp.import_delete_migration_history FROM PUBLIC,gp_sales_app,gp_sales_reader',
 'GRANT SELECT ON gp.import_delete_migration_history TO gp_sales_app,gp_sales_reader',
];
const digest=crypto.createHash('sha256').update(JSON.stringify(statements)).digest('hex');
async function baseTarget(client,base){
 const exists=(await client.query("SELECT to_regclass('gp.import_delete_migration_history') AS name")).rows[0].name;
 if(!exists)return base;
 const rows=(await client.query('SELECT * FROM gp.import_delete_migration_history')).rows;
 if(rows.length!==1||rows[0].version!==1||rows[0].plan_sha256!==digest||rows[0].base_target_sha256!==base)throw new Error('Import deletion migration contract mismatch');
 return rows[0].target_sha256;
}
async function target(client,base){
 const performance=await require('./import-delete-performance').target(client,await baseTarget(client,base));
 const snapshots=await require('./import-history-snapshots').target(client,performance);
 const attestations=await require('./import-history-attestations').target(client,snapshots);
 const publication=await require('./import-history-publication-performance').target(client,attestations);
 const references=await require('./import-history-publication-reference-proof').target(client,publication);
 return require('./access-tables').target(client,references);
}
async function migrate(client,{binding,deferReferenceProof=false}={}){
 if(typeof deferReferenceProof!=='boolean')throw new Error('Import history reference proof migration option');
 await require('../core/environment').verifyEnvironment(client,{domain:'sales',purpose:'migrator',binding});await client.query('SELECT pg_advisory_lock(9261720)');
 try{
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');await client.query('SET LOCAL ROLE gp_sales_owner');await client.query('SET LOCAL search_path='+SEARCH_PATH);
  const history=(await client.query('SELECT stage,source_sha256,plan_sha256,target_sha256 FROM gp.sales_migration_history ORDER BY stage')).rows;
  const plan=require('./schema').createSalesSchemaPlan;
  if(JSON.stringify(history.map(r=>r.stage))!=='[5,6,7,8]'||history.some(r=>r.plan_sha256!==plan(r.stage).digest||r.source_sha256!==plan(r.stage).sourceSchemaSha256))throw new Error('Import deletion base contract mismatch');
  const base=history.at(-1).target_sha256,current=await schemaFingerprint(client,SCHEMAS),expected=await target(client,base);
  if(expected!==current)throw new Error('Import deletion schema drift');
  let applied=false;
  if(expected===base){
   for(const sql of statements)await client.query(sql);
   const result=await schemaFingerprint(client,SCHEMAS);await client.query('INSERT INTO gp.import_delete_migration_history VALUES(1,$1,$2,$3)',[digest,base,result]);
   applied=true;
  }
  const performance=require('./import-delete-performance');
  const performanceBase=await baseTarget(client,base),performanceTarget=await performance.target(client,performanceBase);
  // The full chain was checked above. Do not recheck an earlier fingerprint
  // against a database which already contains a verified later extension.
  const result=performanceTarget===performanceBase?await performance.migrateWithinTransaction(client,performanceBase)
   :{applied:false,target:performanceTarget};
  const snapshots=require('./import-history-snapshots'),snapshotTarget=await snapshots.target(client,result.target);
  const snapshotResult=snapshotTarget===result.target?await snapshots.migrateWithinTransaction(client,result.target)
   :{applied:false,target:snapshotTarget};
  const attestations=require('./import-history-attestations'),attestationTarget=await attestations.target(client,snapshotResult.target);
  const attestationResult=attestationTarget===snapshotResult.target?await attestations.migrateWithinTransaction(client,snapshotResult.target)
   :{applied:false,target:attestationTarget};
  const publication=require('./import-history-publication-performance'),publicationTarget=await publication.target(client,attestationResult.target);
  const publicationResult=publicationTarget===attestationResult.target?await publication.migrateWithinTransaction(client,attestationResult.target)
   :{applied:false,target:publicationTarget};
  const references=require('./import-history-publication-reference-proof'),referenceTarget=await references.target(client,publicationResult.target);let referenceResult;
  // This optional SQL performance extension changes the Sales fingerprint.
  // A Core-only code release retains the already qualified source schema.
  if(deferReferenceProof||referenceTarget!==publicationResult.target)referenceResult={applied:false,target:referenceTarget};
  else referenceResult=await references.migrateWithinTransaction(client,publicationResult.target);
  // The typed Access tables follow the proof and are deferred together with it.
  const access=require('./access-tables'),accessTarget=await access.target(client,referenceResult.target);
  const accessResult=!deferReferenceProof&&accessTarget===referenceResult.target?await access.migrateWithinTransaction(client,referenceResult.target)
   :{applied:false,target:accessTarget};
  await client.query('COMMIT');const receipt={applied:applied||result.applied||snapshotResult.applied||attestationResult.applied||publicationResult.applied||referenceResult.applied||accessResult.applied,digest,
   performanceDigest:performance.digest,snapshotDigest:snapshots.digest,attestationDigest:attestations.digest,publicationDigest:publication.digest,referenceProofDigest:references.digest,accessTablesDigest:access.digest,target:accessResult.target};
  if(deferReferenceProof)receipt.referenceProofDeferred=true;
  return receipt;
 }catch(e){await client.query('ROLLBACK');throw e;}finally{await client.query('SELECT pg_advisory_unlock(9261720)');}
}
module.exports={target,migrate,digest,statements};
