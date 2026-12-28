'use strict';
// Which GP article does an article number of the source system belong to? The
// imported alias list (ARTIKEL_ZWEITEAN) answers this for today's numbers, for
// replaced ones and for articles the source system has deleted since.
const C=require('../../data-import-contract');
const M=require('../../tradefoto-master-profiles');
const N=require('../../tradefoto-article-numbers');
const {IMPORT_MASTER_STATEMENTS:S}=require('../statements/import-master-data');
const {supportsImportBatches}=require('./import-batch-support');
const {loadMaster}=require('./import-master-data');
const Q=require('./import-reader-cache');
const TABLE='ARTIKEL_ZWEITEAN',SOURCE_INSTANCE='tradefoto-trade',READ={isolation:'serializable',readOnly:true};
async function masterOwners({access,protection,scopeId,keys,check=async()=>{}}) {
  const owners=new Map(),packets=supportsImportBatches(access),context={scopeId,sourceInstance:SOURCE_INSTANCE};
  for(let offset=0;offset<keys.length;offset+=C.LIMITS.batch) {
    await check();
    const requests=keys.slice(offset,offset+C.LIMITS.batch).map(key=>({scopeId,identityHash:M.masterIdentity(protection,context,TABLE,[key])}));
    await access.transaction(async tx=>{
      const records=[];
      if(packets)records.push(...(await Q.prefetch(tx,S.find,requests)).filter(Boolean));
      else for(const request of requests){const record=await tx.queryOne(S.find,request);if(record)records.push(record);}
      if(packets)await Q.prefetch(tx,S.segments,records.map(record=>({recordId:record.id})));
      for(const record of records) {
        if(record.sourceInstance!==SOURCE_INSTANCE||record.sourceTable!==TABLE)C.fail('IMPORT_MASTER_INTEGRITY');
        const row=M.masterSource(TABLE,(await loadMaster(tx,protection,record)).data);
        owners.set(row.ZweitEAN,row.EAN);
      }
    },READ);
  }
  return owners;
}
async function hasArticles({access,scopeId}) {
  return (await access.queryAll(S.listMappings,{scopeId,sourceInstance:SOURCE_INSTANCE,sourceTable:'ARTIKEL_STAMM',after:'',status:'all',limit:1})).length>0;
}
// staged: aliases of a newer Trade file that is read but not yet taken over.
async function answerArticleKeys({access,protection,scopeId,keys,staged=null,check}) {
  N.normalizeArticleKeys(keys);
  const owners=new Map();
  if(staged)for(const key of keys)if(staged.has(key))owners.set(key,staged.get(key));
  const open=keys.filter(key=>!owners.has(key));
  if(open.length)for(const [key,owner] of await masterOwners({access,protection,scopeId,keys:open,check}))owners.set(key,owner);
  const values=N.answersFrom(keys,owners);
  return {values,articles:owners.size>0||await hasArticles({access,scopeId})};
}
module.exports={answerArticleKeys};
