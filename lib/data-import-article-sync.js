'use strict';
const {articleKinds}=require('./tradefoto-used-goods');
const crypto=require('node:crypto'),C=require('./data-import-contract'),P=require('./tradefoto-article-source-profile');
const {createTradeFotoArticleImportInspectionSession,TRADEFOTO_ARTICLE_IMPORT_MAX_ROWS,TRADEFOTO_ARTICLE_IMPORT_MAX_WORK_UNITS,TRADEFOTO_ARTICLE_IMPORT_WORK_UNITS_PER_ROW}=require('./tradefoto-article-import');
const {salesArticleImportContentSha256,normalizeSalesArticleImportSnapshot}=require('./sales-article-catalog');
const {createSalesArticleCatalogRepository}=require('./persistence/repositories/sales-article-catalog');
const {civil}=require('./data-import-content-date');
const BATCH_SIZE=40;
const {catalogPrice,ADAPTATION_VERSION}=require('./data-import-catalog-price');
const monetaryFields=new Set(P.TRADEFOTO_MONETARY_PRICE_FIELD_MAPPINGS.map(field=>field.sourceField));
const needsRefresh=progress=>Boolean(progress && progress.blocked>0 && progress.adaptationVersion!==ADAPTATION_VERSION);
const snapshot=(prepared,articles)=>({sourceSystem:prepared.sourceSystem,sourceProfileVersion:prepared.sourceProfileVersion,
  sourceSchemaSha256:prepared.sourceSchemaSha256,sourceFileSha256:prepared.source.fileSha256,
  contentSha256:salesArticleImportContentSha256(articles),snapshotAt:prepared.source.snapshotAt,articles});
function createDataImportArticleSync() {
  // A bounded cache of immutable source adaptation only. Catalog heads and
  // permissions are always checked afresh in the transaction that writes them.
  let cached=null;
  async function prepareSource(source,readRows,check) {
    const key=C.canonical([source.id,source.fileSha256,source.tables.filter(t=>['ARTIKEL_STAMM','ARTIKEL_ZWEITEAN'].includes(t.name)).map(t=>t.run?.id)]);
    if(cached?.key===key)return cached.prepared;
    cached=null;
    const articles=[],aliases=[];
    for(const [table,target,limit] of [['ARTIKEL_STAMM',articles,TRADEFOTO_ARTICLE_IMPORT_MAX_ROWS],['ARTIKEL_ZWEITEAN',aliases,TRADEFOTO_ARTICLE_IMPORT_MAX_WORK_UNITS]]) {
      let after=0;
      for(;;) {
        await check();const page=await readRows(table,after);
        target.push(...page.rows);
        if(target.length>limit)C.fail('IMPORT_ARTICLE_CATALOG_LIMIT',413);
        if(page.complete)break;
        if(page.after<=after)C.fail('IMPORT_SOURCE_INTEGRITY');after=page.after;
      }
    }
    const keys=new Set(articles.map(r=>r.EAN)),byKey=new Map();let quarantinedAliases=0;
    for(const row of aliases) {
      // A deferred/conflicting parent must not block unrelated articles.
      // The protected import row remains available in the source review.
      if(!keys.has(row.EAN)){quarantinedAliases++;continue;}
      const list=byKey.get(row.EAN)||[];list.push(row);byKey.set(row.EAN,list);
      if(list.length>256)C.fail('IMPORT_ARTICLE_CATALOG_LIMIT',413);
    }
    for(const [key,list] of byKey) {
      // Optional legacy identifiers have the same exact validation as the
      // standalone source adapter. Retain unsupported aliases in the protected
      // source archive without withholding their otherwise valid article.
      const inspected=P.inspectTradeFotoArticleSourceAliases(key,list);
      const held=new Set(inspected.quarantined.map(alias=>alias.aliasIndex));
      quarantinedAliases+=held.size;
      if(held.size)byKey.set(key,list.filter((_row,index)=>!held.has(index)));
    }
    let latest=null;
    for(const row of articles) {const date=civil(row['Änderungsdatum']);if(date&&(!latest||date>latest))latest=date;}
    if(articles.length&&!latest)C.fail('IMPORT_ARTICLE_CATALOG_DATE',409);
    const session=createTradeFotoArticleImportInspectionSession({sourceFileSha256:source.fileSha256,safeFileName:source.fileName||'Trade_Daten.accdb',payload:{
      format:P.TRADEFOTO_ARTICLE_IMPORT_FORMAT,sourceSystem:P.TRADEFOTO_ARTICLE_SOURCE_SYSTEM,
      sourceProfileVersion:P.TRADEFOTO_ARTICLE_SOURCE_PROFILE_VERSION,sourceSchemaSha256:P.TRADEFOTO_ARTICLE_SOURCE_SCHEMA_SHA256,
      snapshotAt:latest?latest+'Z':source.createdAt,currency:'EUR',
    }},{leadingNumbers:new Map(source.articleNumbers||[])});
    // One complete-source inspection owns every identity/finding. Adaptation
    // packets retain the standalone work budget; no catalog writes begin until
    // finish has quarantined duplicate owners across all packet boundaries.
    let packet=[],work=0;
    const consume=async()=>{if(packet.length){await check();session.consume(packet);packet=[];work=0;}};
    for(const row of articles){
      const aliasRows=byKey.get(row.EAN)||[],cost=TRADEFOTO_ARTICLE_IMPORT_WORK_UNITS_PER_ROW+aliasRows.length;
      if(work+cost>TRADEFOTO_ARTICLE_IMPORT_MAX_WORK_UNITS)await consume();
      packet.push({articleRow:Object.fromEntries(P.TRADEFOTO_ARTICLE_ROW_FIELDS.map(field=>[field,
        field==='Artikelbezeichnung'&&typeof row[field]==='string'?row[field].replace(/[\t\r\n]+/g,' '):
          monetaryFields.has(field)?catalogPrice(row[field]):row[field]])),aliasRows});work+=cost;
    }
    await consume();await check();const inspected=session.finish();
    const prepared=Object.freeze({...inspected,quarantinedAliases,usedArticles:articleKinds(articles,source.usedGoods?.groups||[]),sourceProfileVersion:inspected.sourceProfileVersion+'.'+ADAPTATION_VERSION+'.'+source.id.slice(0,16)});
    cached={key,prepared};return prepared;
  }
  async function plan(tx,source,prepared) {
    const previous=source.catalog,restart=needsRefresh(previous);
    if(restart&&(previous.pending||previous.pendingUndo||previous.batches?.some(batch=>batch.reverted)))C.fail('IMPORT_STATE_CONFLICT',409);
    const repo=createSalesArticleCatalogRepository(tx),progress=structuredClone((!restart&&previous)||{after:0,changed:0,unchanged:0,
      adaptationVersion:ADAPTATION_VERSION,
      blocked:prepared.rows.filter(r=>r.action==='blocked').length,quarantinedAliases:prepared.quarantinedAliases,total:prepared.rows.length,
      batches:previous?.batches||[],...(restart?{previousAdaptation:{version:previous.adaptationVersion||'db1',changed:previous.changed,unchanged:previous.unchanged,blocked:previous.blocked}}:{})});
    const before={unchanged:progress.unchanged,blocked:progress.blocked};
    const rows=prepared.normalizedArticles.slice(progress.after,progress.after+BATCH_SIZE);
    if(rows.length) {
      const preview=await repo.inspectImportSnapshot({snapshot:snapshot(prepared,rows)}),accepted=[];
      for(let i=0;i<rows.length;i++) {
        if(['create','update'].includes(preview.rows[i].action))accepted.push(rows[i]);
        else if(preview.rows[i].action==='unchanged')progress.unchanged++;
        else progress.blocked++;
      }
      if(accepted.length) {
        const selected=snapshot(prepared,accepted),fresh=await repo.inspectImportSnapshot({snapshot:selected});
        // Core stores this encrypted intent before Sales is allowed to write.
        // A retry uses exactly the same snapshot, even after a lost reply.
        progress.pending={snapshot:selected,expectedStateSha256:fresh.stateSha256,nextAfter:progress.after+rows.length,
          complete:progress.after+rows.length===prepared.normalizedArticles.length,before};
        progress.complete=false;return progress;
      }
      progress.after+=rows.length;
    }
    progress.complete=progress.after===prepared.normalizedArticles.length;
    return progress;
  }
  const intentSnapshot=pending=>normalizeSalesArticleImportSnapshot(pending.snapshot);
  function acknowledge(progress,result) {
    const next=structuredClone(progress),pending=next.pending;
    if(result.snapshot.id!==intentSnapshot(pending).id)C.fail('IMPORT_SOURCE_INTEGRITY');
    next.batches.push({id:result.snapshot.id,impactSha256:result.impactSha256});next.changed+=pending.snapshot.articles.length;
    next.after=pending.nextAfter;next.complete=pending.complete;delete next.pending;return next;
  }
  async function commit(tx,progress,{ownerId,at},recoverOnly=false) {
    const repo=createSalesArticleCatalogRepository(tx),pending=progress.pending;
    const reconsider=()=>{const next=structuredClone(progress);Object.assign(next,pending.before);delete next.pending;return next;};
    const existing=await repo.getImportSnapshot(intentSnapshot(pending).idempotencyKey);
    if(!existing) {
      if(recoverOnly)return reconsider();
      const current=await repo.inspectImportSnapshot({snapshot:pending.snapshot});
      if(current.stateSha256!==pending.expectedStateSha256) {
        // Changed/manual heads are reconsidered by the normal inspector; never
        // retry an obsolete decision indefinitely or overwrite a manual edit.
        return reconsider();
      }
    }
    const result=await repo.importSnapshot({snapshot:pending.snapshot,actor:ownerId,timestamp:at,
      ...(!existing?{expectedStateSha256:pending.expectedStateSha256}:{})});
    return acknowledge(progress,result);
  }
  async function planUndo(tx,progress) {
    const next=structuredClone(progress),batch=[...next.batches].reverse().find(b=>!b.reverted);
    if(!batch)return next;
    const preview=await createSalesArticleCatalogRepository(tx).inspectImportUndo({snapshotId:batch.id});
    if(!preview.canUndo||preview.impactSha256!==batch.impactSha256)C.fail('IMPORT_UNDO_MANUAL_CHANGE',409);
    next.pendingUndo={snapshotId:batch.id,impactSha256:batch.impactSha256,undoId:crypto.randomUUID()};return next;
  }
  async function commitUndo(tx,progress,{ownerId,at}) {
    const next=structuredClone(progress),pending=next.pendingUndo,repo=createSalesArticleCatalogRepository(tx);
    const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
    const key=hash(`sales-article-import-undo-v1\0${pending.undoId}`),existing=await repo.getImportSnapshot(key);
    if(existing) {
      if(existing.sourceSystem!=='tradefoto.article.import.undo'||existing.sourceFileSha256!==hash(`sales-article-import-undo-event-v1\0${pending.snapshotId}\0${pending.undoId}`))C.fail('IMPORT_SOURCE_INTEGRITY');
    } else {
      const result=await repo.undoImport({snapshotId:pending.snapshotId,expectedImpactSha256:pending.impactSha256,undoId:pending.undoId,actor:ownerId,timestamp:at});
      if(result.outcome!=='updated')C.fail('IMPORT_UNDO_MANUAL_CHANGE',409);
    }
    next.batches.find(b=>b.id===pending.snapshotId).reverted=true;delete next.pendingUndo;return next;
  }
  return {prepareSource,plan,commit,planUndo,commitUndo,needsRefresh,clear(){cached=null;}};
}
module.exports={createDataImportArticleSync,BATCH_SIZE};
