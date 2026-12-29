"use strict";
const crypto = require('node:crypto');
const C = require('../../data-import-contract');
const { assertPersistenceAccess } = require('../contract');
const { DATA_IMPORT_RUNTIME_STATEMENTS: S } = require('../statements/data-import-runtime');
const { loadManagedDataImportProtection } = require('../../data-import-managed-protection');
const { buildDataImportProjection } = require('../../data-import-access');
const { createDataImportRepository } = require('./data-import');
const { createDataImportEngine } = require('../../data-import-engine');
const { createImportMasterWriters } = require('./import-master-data');
const { createImportHistoryWriters } = require('./import-history');
const { createImportMasterMemo, bindImportMasterMemo } = require('./import-master-memo');
const { definitions, assertSourceBytes } = require('../../tradefoto-full-import-source');
const { streamTradeFotoFullSource } = require('../../tradefoto-full-import-reader');
const { TRADEFOTO_SOURCE_TOLERANCES } = require('../../tradefoto-source-tolerances');
const knownAfProof=require('../../data-import-known-af-proof');
const {assertVerifiedHelperEvidence}=require('../../data-import-af-verifier');
const {acceptedVerifierAssets:DEFAULT_VERIFIER_ASSETS}=require('../../data-import-af-verifier-policy');
const { createCashSnapshotStore, CASH_SNAPSHOT_FORMAT } = require('./cash-snapshots');
const contentDates = require('../../data-import-content-date');
const {SOURCE_CATALOG,SOURCE_KINDS}=require('../../data-import-source-catalog');
const { recordPhase, completionAt } = require('../../data-import-completion');
const {buildSalesArticleCatalogProjection}=require('../../sales-article-catalog-access');
const PROFILES = [...new Map([...SOURCE_KINDS.flatMap(kind=>definitions(kind)).map(d=>d.profile),
  ...require('../../tradefoto-history-profiles').TRADEFOTO_HISTORY_READABLE_PROFILES].map(profile=>[profile.fingerprint,profile])).values()];
const sourceContext = row => ['source',row.scopeId,row.ownerId,row.id,row.revision];
const safeCode = e => e instanceof C.DataImportError && /^IMPORT_[A-Z0-9_]{1,80}$/.test(e.code) ? e.code : 'IMPORT_OPERATION_FAILED';
const emptyRun = table => ({name:table.name,profileHash:table.profileHash,declaredRows:table.declaredRows,run:null});
const {createDataImportLifecycle}=require('../../data-import-lifecycle');
const {importFileName}=require('../../data-import-file-name');
const {normalizeSourceAdditions}=require('../../data-import-source-additions');
const articleNumbers=require('../../tradefoto-article-numbers');
const {answerArticleKeys}=require('./import-article-keys');
const usedGoods=require('../../tradefoto-used-goods');
const {saveUsedGoodsIndex,undoUsedGoodsIndex}=require('./used-goods-index');
const {createAccessImport}=require('./access-import');
const {ACCESS_STORAGE,sourceIdentity}=require('../../data-import-source-identity');
const {supportsAccessLoads}=require('./access-load-support');
const {activeLoad}=require('./access-loads');
const {buildDataImportMappingProjection}=require('../../data-import-mapping-access');

// This cursor is stored only inside the existing protected source payload.
// Any stale or changed plan starts the original complete recheck before writes.
async function advanceReadyValidation(engine,table,progress,binding) {
  let attemptFusion=!!progress?.fusion;
  if(!progress?.fallback&&!progress?.fusion) {
    try {
      if(progress?.complete===true) {
        return {run:await engine.apply(table.run.id,table.run.revision,{readyValidation:{...binding,cursor:progress.cursor}}),
          phase:'applying',progress:null,rechecked:true};
      }
      const result=await engine.validateReadyPlans(table.run.id,table.run.revision,{...binding,cursor:progress?.cursor||null});
      if(result)return {run:result.run,phase:'rechecking',progress:{runId:table.run.id,cursor:result.cursor,
        complete:result.complete,verifiedRows:result.verifiedRows},rechecked:false};
    }catch(error) {
      if(!(error instanceof C.DataImportError)||!['IMPORT_READY_PLAN_CHANGED','IMPORT_READY_CURSOR_STALE',
        'IMPORT_SOURCE_LINK_CHANGED','IMPORT_TARGET_CHANGED','IMPORT_DEPENDENCIES_CHANGED'].includes(error.code))throw error;
      attemptFusion=error.code==='IMPORT_READY_PLAN_CHANGED';
    }
  }
  if(attemptFusion) {
    try {
      const result=await engine.recheckAndReviewCreatePlans(table.run.id,table.run.revision,{...binding,cursor:progress?.fusion?progress.cursor:null});
      if(result)return {run:result.run,phase:'rechecking',progress:result.complete?null:{runId:table.run.id,fusion:true,fallback:true,cursor:result.cursor},rechecked:result.complete};
    }catch(error) {
      if(!(error instanceof C.DataImportError)||!['IMPORT_FUSED_RECHECK_INELIGIBLE','IMPORT_READY_CURSOR_STALE'].includes(error.code))throw error;
    }
  }
  const run=await engine.recheck(table.run.id,table.run.revision);
  return {run,phase:'rechecking',progress:run.status==='reviewing'?null:{runId:run.id,fallback:true},rechecked:run.status==='reviewing'};
}

// One bounded reader per app process. Database revisions remain authoritative
// across restarts. The HTTP composition never accepts profiles, writers or gates.
function createDataImportRuntime({access,vault,scopeId='grabenplaner-main',allowApply=false,sharedPayloads=false,compactCash=false,syncArticleCatalog=false,accessTables=false,cashPolicies=[],
  sourceTolerances=TRADEFOTO_SOURCE_TOLERANCES,acceptedVerifierAssets=DEFAULT_VERIFIER_ASSETS,readSource=streamTradeFotoFullSource,clock=()=>new Date().toISOString(),lifecycle=createDataImportLifecycle(),recoveryReplay=null}) {
  assertPersistenceAccess(access); C.id(scopeId);
  if(typeof sharedPayloads!=='boolean'||typeof compactCash!=='boolean'||typeof syncArticleCatalog!=='boolean'||typeof accessTables!=='boolean') C.fail('IMPORT_COMPOSITION_INVALID');
  if(recoveryReplay!==null)require('../postgresql/operations/access-source-replay').assertReplayRuntimePolicy(recoveryReplay);
  // Files go into the plain Access tables where the database offers them.
  const plainFiles=supportsAccessLoads(access),formerStorage=kind=>kind==='cash'&&compactCash?{storage:CASH_SNAPSHOT_FORMAT,scope:'full'}:{},
    storageFor=kind=>accessTables&&plainFiles?{storage:ACCESS_STORAGE}:formerStorage(kind);
  const articleSync=syncArticleCatalog?require('../../data-import-article-sync').createDataImportArticleSync():null;
  const catalogTransaction=(work,options)=>access.transaction(tx=>{
    // Propagate only the installed runtime catalog capability to the bound
    // executor. Catalog readers still refresh state in each inspection.
    const batches=require('./import-batch-support');
    if(batches.supportsImportBatches(access))batches.enableImportBatches(tx);
    return work(tx);
  },options);
  const repository=createDataImportRepository(access), busy=new Map(), masterMemo=createImportMasterMemo();
  const operationBatchSize=C.LIMITS.batch,stageBatchSize=access.getCapabilities?.().providerId==='postgresql'&&!require('./import-batch-support').supportsImportBatches(access)?25:C.LIMITS.batch;
  const reviewBatchPolicy=access.getCapabilities?.().providerId==='postgresql'
    ?require('../../data-import-review-batching').createReviewBatchPolicy({maximumRows:operationBatchSize,budgetMs:750}):null;
  const now=()=>C.utc(clock());
  const actorOf=session=>({scopeId,ownerId:C.id(String(session.employeeNumber))});
  async function withContext(getSession,action,create,work) {
    let session=await getSession(), actor=actorOf(session || {});
    async function check(nextAction=action) {
      session=await getSession();
      if(!session || !C.equal(actorOf(session),actor) || !buildDataImportProjection(session)[nextAction]) C.fail('IMPORT_FORBIDDEN',403);
    }
    await check();
    const checkCatalog=async(permission='apply')=>{await check(permission);if(!buildSalesArticleCatalogProjection(session).import)C.fail('IMPORT_ARTICLE_CATALOG_FORBIDDEN',403);};
    const protection=await loadManagedDataImportProtection({access,vault,create,clock});
    if(!protection) return work({actor,check,protection:null});
    bindImportMasterMemo(protection,masterMemo);
    const authorized=({scopeId:scope,ownerId,action:operation})=> {
      if(scope!==actor.scopeId || ownerId!==actor.ownerId) return false;
      const p=buildDataImportProjection(session);
      if(operation==='apply') return allowApply===true && p.apply && p.prepare;
      if(operation==='undo') return p.undo;
      if(operation==='read') return p.read;
      if(operation==='issues.read') return p.prepare;
      if(operation==='catalog.read') return p.prepare&&p.apply&&buildSalesArticleCatalogProjection(session).import;
      if(['stage','review'].includes(operation)) return p.prepare;
      // Only internal writer dependency checks, never a raw-source HTTP view.
      return ['master.reference','history.reference','history.scope'].includes(operation) && (p.prepare || p.undo);
    };
    function makeEngine(registry) {
      let writers={...createImportMasterWriters({protection}),...createImportHistoryWriters({protection,authorize:authorized,resolveMasterSourceInstance:()=> 'tradefoto-trade'})};
      if(recoveryReplay)writers=Object.fromEntries(Object.entries(writers).map(([entity,writer])=>[entity,{...writer,async review(tx,record,context){
        const previous=writer.review?await writer.review(tx,record,context):{issue:'',rewrite:false,token:protection.digest(['recovery-source-review',context.runId,context.profileHash])};
        const profile=PROFILES.find(p=>p.fingerprint===context.profileHash),identity=protection.digest(['identity',context.scopeId,profile.sourceSystem,context.sourceInstance,profile.sourceTable,profile.entity,profile.keyFields,record.key]);
        const reason=recoveryReplay.reason(context.runId,identity);
        return !reason||previous.issue?previous:{issue:reason,rewrite:false,token:protection.digest(['recovery-source-exclusion',recoveryReplay.catalogTag,context.runId,identity,reason,previous.token])};
      }}]));
      return createDataImportEngine({repository,protection,profiles:PROFILES,sourceTolerances:registry,sharedPayloads,operationBatchSize,reviewBatchPolicy,allowPartialApply:true,
      operationBudgetMs:access.getCapabilities?.().providerId==='postgresql'?750:Infinity,getActor:()=>actor,authorize:authorized,clock,
      writers});
    }
    const engine=makeEngine(sourceTolerances);
    // get() already authenticates every source. Sources without the private
    // evidence field keep the original static service path and no extra readers.
    const proofRegistry=source=>Object.hasOwn(source.data,'independentCountProof')
      ?knownAfProof.loadSourceProofRegistry({protection,sourceRow:source.row,sourceTolerances,acceptedVerifierAssets})
      :{registry:sourceTolerances,receipt:null,proof:null,available:false};
    const engineForSource=source=>Object.hasOwn(source.data,'independentCountProof')?makeEngine(proofRegistry(source).registry):engine;
    const verificationSummary=source=>knownAfProof.verificationSummary({sourceRow:source.row,sourceData:source.data,...proofRegistry(source)});
    const cash=createCashSnapshotStore({access,protection,actor,check,sourceTolerances,clock});
    const sourceId=(kind,fileSha256,storage)=>sourceIdentity(protection,actor,{kind,fileSha256,storage});
    function decodeSource(row) {
      const data=protection.open(row.payload,sourceContext(row));
      if(sourceId(data.kind,data.fileSha256,data.storage)!==row.id) C.fail('IMPORT_SOURCE_INTEGRITY');
      return {row,data};
    }
    async function get(id) {
      C.sha(id);
      const row=await access.queryOne(S.source,{id,...actor});
      if(!row) C.fail('IMPORT_SOURCE_NOT_FOUND',404);
      return decodeSource(row);
    }
    async function save(source,executor=access) {
      const {row,data}=source, updatedAt=now();
      const payload=protection.seal(data,sourceContext({...row,revision:row.revision+1}));
      const result=await executor.execute(S.updateSource,{id:row.id,...actor,revision:row.revision,updatedAt,payload});
      if(result.rowsAffected!==1) C.fail('IMPORT_CONCURRENT_CHANGE',409);
      source.row={...row,revision:row.revision+1,updatedAt,payload};
    }
    const plain=plainFiles?createAccessImport({access,protection,scopeId,actor,check,now,save,policies:cashPolicies}):null;
    const isPlain=source=>source.data.storage===ACCESS_STORAGE;
    const summarize=source=> {
      const active=busy.has(source.row.id), interrupted=source.data.status==='reading'&&!active;
      const {readyPlanValidation:_internalReadyValidation,independentCountProof:_internalCountProof,freshSourceRecovery:_internalFreshRecovery,articleNumbers:_internalArticleNumbers,usedGoods:marked,takeover:_takeover,loadedAt:_loadedAt,...publicData}=source.data;
      return {id:source.row.id,revision:source.row.revision,createdAt:source.row.createdAt,updatedAt:source.row.updatedAt,
        ...publicData,...(marked?{usedGoods:marked.groups?{groups:marked.groups.length,...(Object.hasOwn(marked,'articles')?{articles:marked.articles}:{})}:marked}:{}),...(_internalFreshRecovery?.requiresFreshAccess===true?{requiresFreshAccess:true}:{}),independentCountVerification:verificationSummary(source),...(interrupted?{status:'interrupted',error:'IMPORT_SOURCE_INTERRUPTED'}:{}),active,
        ...(source.data.catalog?{catalog:Object.fromEntries(['after','changed','unchanged','blocked','quarantinedAliases','total','complete','batches'].filter(k=>Object.hasOwn(source.data.catalog,k)).map(k=>[k,source.data.catalog[k]]))}:{}),
        catalogUpdatePending:!!articleSync&&source.data.kind==='trade'&&source.data.status==='applied'&&(!isPlain(source)||source.data.publication?.current===true)
          &&(!source.data.catalog?.complete||articleSync.needsRefresh(source.data.catalog)),
        activationEnabled:allowApply===true&&!source.data.retirement&&source.data.storage!==CASH_SNAPSHOT_FORMAT};
    };
    async function refreshSourceCountDecisions(source) {
      if(isPlain(source))return plain?.refresh(source);
      if(source.data.retirement || source.data.storage===CASH_SNAPSHOT_FORMAT)return;
      const engine=engineForSource(source);
      for(const table of source.data.tables || []) {
        const cached=table.run;
        if(!cached || !(cached.gates?.includes('SOURCE_ROW_COUNT_MISMATCH') || cached.acceptedDeviations?.length
          || cached.sourceToleranceReceipts?.length || cached.availableSourceTolerances?.length))continue;
        let checkpoint=await engine.checkpoint(cached.id);
        // A committed packet can outlive its source-cache save. Recount only
        // that changed run, so a refreshed revision cannot mask stale counts.
        if(checkpoint.revision!==cached.revision)checkpoint=await engine.preview(cached.id,{limit:1}).then(({rows,...run})=>run);
        // Removing an approval must also remove a formerly cached projection.
        for(const key of ['acceptedDeviations','availableSourceTolerances','sourceToleranceReceipts','originalGates'])delete cached[key];
        table.run={...cached,...checkpoint};
      }
    }
    try {return await work({actor,check,checkCatalog,protection,engine,engineForSource,proofRegistry,cash,sourceId,get,decodeSource,save,summarize,refreshSourceCountDecisions,plain,isPlain,mappings:()=>buildDataImportMappingProjection(session)});}
    finally {protection.destroy();}
  }
  async function exclusive(id,work) {
    if(busy.has(id)) C.fail('IMPORT_SOURCE_BUSY',409);
    busy.set(id,true);
    try{return await work();} finally{busy.delete(id);}
  }
  const interrupted=signal=>{if(signal.aborted) C.fail('IMPORT_SOURCE_INTERRUPTED',409);};
  // Files of one series are read before the first one is taken over. A newer
  // Trade file therefore answers for its article numbers while still staged.
  async function stagedTradeAliases({actor,decodeSource,engineForSource,check}) {
    let beforeAt='9999-12-31T23:59:59.999Z',beforeId='f'.repeat(64),latest=null;
    const readAt=source=>source.data.readCompletedAt||source.row.createdAt;
    for(let page=0;page<40;page++) {
      await check();
      const rows=await access.queryAll(S.sources,{...actor,beforeAt,beforeId,limit:50});
      for(const row of rows) {
        const source=decodeSource(row),d=source.data;
        if(d.kind==='trade'&&d.complete&&!d.retirement&&d.storage!==ACCESS_STORAGE&&['reviewing','ready','needs_review','applying','applied'].includes(d.status)
          &&(!latest||readAt(source)>readAt(latest)))latest=source;
      }
      if(rows.length<50)break;
      beforeAt=rows.at(-1).createdAt;beforeId=rows.at(-1).id;
    }
    const table=latest&&latest.data.status!=='applied'?latest.data.tables.find(t=>t.name==='ARTIKEL_ZWEITEAN'):null;
    if(!table?.run||table.run.expiresAt<=now())return null;
    const engine=engineForSource(latest),aliases=new Map();
    for(let after=0;;) {
      await check();const page=await engine.stagedArticleAliases(table.run.id,{after});
      for(const [alias,article] of page.rows)aliases.set(alias,article);
      if(page.complete)return aliases;
      if(page.after<=after)C.fail('IMPORT_SOURCE_INTEGRITY');after=page.after;
    }
  }
  function upload(getSession,input) {return lifecycle.run(signal=>uploadSource(getSession,{...input,signal:input.signal?AbortSignal.any([signal,input.signal]):signal}));}
  function reserve(getSession,{buffer,kind,fileName}) {return lifecycle.run(async()=>{
    assertSourceBytes(buffer);definitions(kind);
    fileName=importFileName(fileName);
    const fileSha256=crypto.createHash('sha256').update(buffer).digest('hex');
    return withContext(getSession,'prepare',true,async({actor,protection,sourceId,get,save,summarize,plain,isPlain})=>{
      const storage=storageFor(kind),id=sourceId(kind,fileSha256,storage.storage),at=now(),row={id,...actor,revision:1,createdAt:at,updatedAt:at};
      // Only the durable job envelope can promise queued processing. A failed
      // spool admission must leave an honestly resumable source, not a phantom job.
      const data={kind,fileSha256,fileName,bytes:buffer.length,status:'interrupted',complete:false,error:'IMPORT_SOURCE_INCOMPLETE',tables:[],excludedTableNames:[],contentDate:contentDates.empty(),...storage};
      await access.execute(S.insertSource,{...row,payload:protection.seal(data,sourceContext(row))});
      const reserved=await get(id);
      if(isPlain(reserved)&&!busy.has(id)&&await plain.outdated(reserved)){reserved.data=data;await save(reserved);}
      if(reserved.data.status==='deleting')C.fail('IMPORT_DELETE_IN_PROGRESS',409);return summarize(reserved);
    });
  });}
  async function uploadSource(getSession,{buffer,kind,fileName,password='',onStarted=()=>{},signal,expectedId=null}) {
    try {
      interrupted(signal);
      assertSourceBytes(buffer); definitions(kind);
      fileName=importFileName(fileName);
      if(typeof password!=='string' || Buffer.byteLength(password)>256) C.fail('IMPORT_SOURCE_PASSWORD_INVALID');
      if(busy.size) C.fail('IMPORT_SOURCE_BUSY',409);
      return await withContext(getSession,'prepare',true,async context=> {
        const {actor,protection,sourceId,get,save,summarize,engine,cash,check,plain,isPlain}=context;
        const fileSha256=crypto.createHash('sha256').update(buffer).digest('hex'), at=now();
        // A file queued before the change to the plain tables is finished as promised.
        const storage=[storageFor(kind),formerStorage(kind)].find((item,i)=>!expectedId||i===1||sourceId(kind,fileSha256,item.storage)===expectedId), id=sourceId(kind,fileSha256,storage.storage);
        return exclusive(id,async()=> {
          const row={id,...actor,revision:1,createdAt:at,updatedAt:at};
          const data={kind,fileSha256,fileName,bytes:buffer.length,status:'reading',complete:false,error:'',tables:[],excludedTableNames:[],contentDate:contentDates.empty(),...storage};
          await access.execute(S.insertSource,{...row,payload:protection.seal(data,sourceContext(row))});
          let source=await get(id);
          if(source.data.status==='deleting')C.fail('IMPORT_DELETE_IN_PROGRESS',409);
          if(isPlain(source)&&await plain.outdated(source))source.data=data;
          if(source.data.complete) {onStarted(summarize(source));return summarize(source);}
          source.data.contentDate??=contentDates.empty();
          if(isPlain(source))source.data.readStartedAt=at;
          else if(!source.data.tables.length) source.data.readStartedAt??=at;
          source.data.status='reading'; source.data.error=''; await save(source);
          onStarted(summarize(source));
          if(isPlain(source)) {
            try {
              await plain.receive({source,buffer,password,signal,readSource,
                fallbackKeys:async keys=>answerArticleKeys({access,protection,scopeId,keys,staged:kind==='trade'?null:await stagedTradeAliases(context),check})});
            } catch(error) {
              // An unfinished load is invisible and is removed by the next one.
              source.data.complete=false;source.data.status='interrupted';source.data.error=safeCode(error);
              if(error.table)source.data.errorAt={table:error.table,row:error.sourceRow};else delete source.data.errorAt;
              await save(source);throw error;
            }
            delete source.data.errorAt;await save(source);return summarize(source);
          }
          let current=null, seenManifest=false, tableIndex=0, articleKeysAnswered=false;
          const profileSelection = source.data.tables.length
            ? source.data.tables.map(table=>({name:table.name,profileHash:table.profileHash})) : null;
          const knownDefinitions = definitions(kind, profileSelection);
          const compact=source.data.storage===CASH_SNAPSHOT_FORMAT;
          const cashProgress=result=>{source.data.tables=result.tables;source.data.verifiedRows=result.verifiedRows;};
          try {
            await readSource({buffer,kind,password,profileSelection,signal,consumeBuffer:true,onMessage:async message=> {
              interrupted(signal);
              await check();
              const d=source.data;let answer;
              if(message.type==='manifest') {
                if(seenManifest || message.fileSha256!==fileSha256 || message.kind!==kind) C.fail('IMPORT_SOURCE_INTEGRITY');
                const known=knownDefinitions;
                if(!C.equal(message.tables.map(t=>[t.name,t.profileHash]),known.map(t=>[t.name,t.profile.fingerprint]))) C.fail('IMPORT_PROFILE_UNAVAILABLE');
                if(d.tables.length && !C.equal(d.tables.map(t=>[t.name,t.profileHash,t.declaredRows]),message.tables.map(t=>[t.name,t.profileHash,t.declaredRows]))) C.fail('IMPORT_SOURCE_INTEGRITY');
                if(!d.tables.length) d.tables=message.tables.map(emptyRun);
                if(compact) cashProgress(await cash.begin(id,message));
                d.excludedTableNames=message.excludedTableNames; seenManifest=true;
                // Names of new source tables/columns that were deliberately not read.
                const additions=normalizeSourceAdditions(message.sourceAdditions);
                if(additions)d.sourceAdditions=additions;else delete d.sourceAdditions;
                delete d.articleKeys;delete d.articleNumbers;delete d.usedGoods;
                if(['weum','inventur','lieferantenrechnungen'].includes(kind)) {
                  if(message.selection?.version!==1||!Array.isArray(message.selection.tables)||message.selection.tables.length!==known.length)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
                  for(const [index,table] of message.selection.tables.entries()) {
                    if(table.name!==known[index].name||table.selectedRows!==message.tables[index].declaredRows)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
                    C.integer(table.sourceRows,table.selectedRows);C.integer(table.selectedRows);
                  }
                  d.selection=message.selection;
                }
              } else if(message.type==='article-keys') {
                if(!seenManifest || current || tableIndex || articleKeysAnswered) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
                articleKeysAnswered=true;
                const keys=articleNumbers.normalizeArticleKeys(message.keys),kept=compact?await cash.articleKeys(id):null;
                if(kept)answer={values:articleNumbers.unpackAnswers(keys,kept),articles:true};
                else {
                  answer=await answerArticleKeys({access,protection,scopeId,keys,staged:kind==='trade'?null:await stagedTradeAliases(context),check});
                  if(recoveryReplay)answer.values=articleNumbers.acceptUnknown(answer.values);
                  const {unknown}=articleNumbers.translationsFromAnswers(keys,answer.values);
                  // Answers that stop the read are asked again after the Trade file.
                  if(compact&&unknown<=articleNumbers.allowance(keys.length))await cash.saveArticleKeys(id,articleNumbers.packAnswers(keys,answer.values));
                }
              } else if(message.type==='article-numbers') {
                if(!seenManifest || current || tableIndex) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
                d.articleKeys=articleNumbers.normalizeArticleKeyReport(message.report);
                const leading=articleNumbers.normalizeLeadingNumbers(message.leading);
                if(leading.length)d.articleNumbers=leading;
              } else if(message.type==='used-goods') {
                if(!seenManifest || current || tableIndex) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
                const found=usedGoods.normalizeUsedGoods(kind,message);
                d.usedGoods=found.groups?{groups:found.groups}:{lines:found.lines.length,unchecked:found.unchecked};
                if(compact)await cash.saveUsedGoods(id,usedGoods.packLines(found.lines));
              } else if(message.type==='table') {
                if(!seenManifest || current || d.tables[tableIndex]?.name!==message.name) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
                current=d.tables[tableIndex];
                if(compact) {
                  cashProgress(await cash.startTable(id,message.name,message.expectedRows));current=d.tables[tableIndex];
                } else {
                const profile=PROFILES.find(p=>p.fingerprint===current.profileHash);
                const run=await engine.start({profileHash:current.profileHash,existingRunId:current.run?.id,...(recoveryReplay?{attemptId:'recovery-'+recoveryReplay.catalogTag}:{}),manifest:{sourceInstance:`tradefoto-${kind}`,fileSha256,
                  schemaSha256:profile.schemaSha256,expectedRows:message.expectedRows,declaredRows:current.declaredRows,
                  snapshotAt:source.row.createdAt,gates:[]}});
                if(current.run && current.run.id!==run.id) C.fail('IMPORT_SOURCE_INTEGRITY');
                current.run=run;
                }
                if(current.run.receivedRows>(d.contentDate.positions?.[message.name]||0)) {d.contentDate.requiresScan=true;d.contentDate.status='pending';}
              } else if(message.type==='rows') {
                if(!current || current.name!==message.name) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
                if(compact) {cashProgress(await cash.append(id,message.name,message.startRow,message.rows));current=d.tables[tableIndex];}
                else for(let offset=0;offset<message.rows.length;offset+=stageBatchSize) {
                  current.run=await engine.stage(current.run.id,{expectedRevision:current.run.revision,startRow:message.startRow+offset,rows:message.rows.slice(offset,offset+stageBatchSize)});
                  interrupted(signal);
                }
                if(d.contentDate?.version===contentDates.VERSION) {
                  contentDates.accumulate(d.contentDate,PROFILES.find(p=>p.fingerprint===current.profileHash),message.rows,source.row.createdAt);
                  (d.contentDate.positions??={})[message.name]=current.run.receivedRows;
                }
              } else if(message.type==='table-complete') {
                if(!current || current.name!==message.name || current.run.receivedRows!==current.run.expectedRows) C.fail('IMPORT_SOURCE_INCOMPLETE');
                if(compact) cashProgress(await cash.finishTable(id,message.name));
                else if(current.run.status==='staging') {
                  current.run=await engine.seal(current.run.id,current.run.revision);
                  current.sealedRevision=current.run.revision;
                }
                current=null;tableIndex++;
              } else if(message.type==='complete') {
                if(!seenManifest || current || tableIndex!==d.tables.length || message.tables!==tableIndex
                  || message.rows!==d.tables.reduce((n,t)=>n+t.run.receivedRows,0)) C.fail('IMPORT_SOURCE_INCOMPLETE');
                d.complete=true;d.status='reviewing';d.readCompletedAt=now();
                if(d.contentDate?.version===contentDates.VERSION && !d.contentDate.requiresScan) {d.contentDate.status='complete';delete d.contentDate.positions;}
                if(compact) {const result=await cash.seal(id,message);cashProgress(result);d.status=result.status;}
              } else C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
              await save(source);
              interrupted(signal);
              return message.type==='table'?{resumeAfter:current.run.receivedRows}:answer;
            }});
            if(!source.data.complete) C.fail('IMPORT_SOURCE_INCOMPLETE');
          } catch(error) {
            // Source may be resumed only by supplying exactly the same bytes.
            source.data.complete=false;source.data.status='interrupted';source.data.error=safeCode(error);await save(source);throw error;
          }
          return summarize(source);
        });
      });
    } finally {if(Buffer.isBuffer(buffer)&&buffer.length) buffer.fill(0); password='';}
  }
  async function freshVerificationSource(context,id) {
    const source=await context.get(id),d=source.data;
    if(d.retirement||d.status==='deleting')C.fail('IMPORT_RUN_PURGED',409);
    if(context.isPlain(source))return source;
    const table=d.tables?.find(table=>table.name===knownAfProof.KNOWN.sourceTable);
    if(d.kind!=='trade'||d.complete!==true||table?.profileHash!==knownAfProof.KNOWN.profileHash)return source;
    const engine=context.engineForSource(source),checkpoint=await engine.checkpoint(table.run.id);
    const run=await repository.atomic(tx=>tx.getRun({id:table.run.id,...context.actor}));
    if(!run||run.profileHash!==knownAfProof.KNOWN.profileHash||run.manifest.fileSha256!==d.fileSha256
      ||run.manifest.sourceInstance!==knownAfProof.KNOWN.sourceInstance||run.manifest.schemaSha256!==knownAfProof.KNOWN.applicationSchemaSha256
      ||run.manifest.declaredRows!==table.declaredRows||run.receivedCount!==run.manifest.expectedRows)C.fail('IMPORT_SOURCE_PROOF_INVALID',409);
    if(run.expiresAt<=now())C.fail('IMPORT_RUN_EXPIRED',409);
    table.run={...table.run,...checkpoint};return source;
  }
  async function verificationRequest(getSession,id) {
    C.sha(id);return withContext(getSession,'prepare',false,async context=>{
      if(!context.protection)C.fail('IMPORT_SOURCE_NOT_FOUND',404);
      const source=await freshVerificationSource(context,id);
      if(context.isPlain(source))return null;
      const loaded=context.proofRegistry(source);
      return knownAfProof.verificationRequest({sourceRow:source.row,sourceData:source.data,sourceTolerances:loaded.registry,acceptedVerifierAssets});
    });
  }
  async function attachIndependentCountProof(getSession,id,input) {
    C.sha(id);C.exact(input,['expectedRevision','evidence']);C.integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
    const evidence=assertVerifiedHelperEvidence(input.evidence);
    return withContext(getSession,'prepare',false,context=>exclusive(id,async()=>{
      if(!context.protection)C.fail('IMPORT_SOURCE_NOT_FOUND',404);
      const source=await freshVerificationSource(context,id);
      if(context.isPlain(source))C.fail('IMPORT_STATE_CONFLICT',409);
      const loaded=context.proofRegistry(source);
      const current=knownAfProof.sourceBinding(source.row,source.data),{sourceRevision:captured,...binding}=evidence.request,
        {sourceRevision:revision,...actual}=current;
      if(captured>revision||!C.equal(binding,actual))C.fail('IMPORT_SOURCE_PROOF_INVALID',409);
      // Lost acknowledgements retain the first proof/fingerprint. Installing evidence never grants approval.
      if(loaded.available||knownAfProof.matchingProof(current,loaded.registry)){await context.refreshSourceCountDecisions(source);return context.summarize(source);}
      if(knownAfProof.verificationRequest({sourceRow:source.row,sourceData:source.data,sourceTolerances:loaded.registry,acceptedVerifierAssets})===null)C.fail('IMPORT_STATE_CONFLICT',409);
      if(input.expectedRevision!==revision||captured!==revision)C.fail('IMPORT_REVISION_CONFLICT',409);
      if(!acceptedVerifierAssets.some(policy=>C.equal(policy,evidence.verifier)))C.fail('IMPORT_SOURCE_VERIFIER_UNAVAILABLE',409);
      source.data.independentCountProof=knownAfProof.createReceipt(evidence);
      await context.check('prepare');await context.save(source);
      const readback=await context.get(id),verified=context.proofRegistry(readback);
      if(!verified.available||!C.equal(verified.receipt,source.data.independentCountProof))C.fail('IMPORT_SOURCE_PROOF_INVALID',409);
      await context.refreshSourceCountDecisions(readback);
      return context.summarize(readback);
    }));
  }
  // The end of every bounded step: progress, durations and the saved source.
  async function finishStep({save,summarize},source,action,operationStartedAt) {
    const d=source.data,at=now(),prior=d.progress,step=d.currentStep||{phase:action,table:null};
    const sameOperation=prior?.operation===action,samePhase=sameOperation&&prior.phase===step.phase&&prior.table===step.table;
    const finished=action==='review'?['ready','needs_review'].includes(d.status):action==='apply'?d.status==='applied':d.status==='reverted';
    d.progress={operation:action,startedAt:sameOperation?prior.startedAt:operationStartedAt,phase:step.phase,table:step.table,
      phaseStartedAt:samePhase?prior.phaseStartedAt:operationStartedAt,updatedAt:at,...(finished?{finishedAt:at}:{})};
    if(action==='review'||action==='apply') recordPhase(d,action,d.progress.startedAt,finished?at:null);
    d.error='';await save(source);return summarize(source);
  }
  // One packet of the article catalog, after its source tables are visible.
  async function advanceCatalog({actor,protection,summarize,checkCatalog},source,readRows,identity=source.row.id) {
    const d=source.data;
    if(d.catalog?.pending) {
      await checkCatalog();
      d.catalog=await catalogTransaction(tx=>articleSync.commit(tx,d.catalog,{ownerId:actor.ownerId,at:now()}),{isolation:'serializable'});
    } else {
      let prepared=await articleSync.prepareSource({...summarize(source),id:identity,articleNumbers:d.articleNumbers||[],usedGoods:d.usedGoods},readRows,checkCatalog);
      if(recoveryReplay)prepared={...prepared,sourceProfileVersion:'recovery-v1.'+C.fingerprint([prepared.sourceProfileVersion,recoveryReplay.catalogTag]).slice(0,48)};
      await checkCatalog();
      // Once per takeover, never again by a later catalog refresh. Core
      // keeps this index; a rebuild of Sales finds it unchanged.
      if(d.usedGoods&&!Object.hasOwn(d.usedGoods,'articles')&&!recoveryReplay){
        await access.transaction(tx=>saveUsedGoodsIndex(tx,{protection,scopeId,sourceId:source.row.id,groups:d.usedGoods.groups,
          articles:prepared.usedArticles,actor:actor.ownerId}),{isolation:'serializable'});
        d.usedGoods={groups:d.usedGoods.groups,articles:prepared.usedArticles.length};
      }
      d.catalog=await catalogTransaction(tx=>articleSync.plan(tx,{...d,id:source.row.id},prepared),{isolation:'serializable',readOnly:true});
    }
    d.status=d.catalog.complete&&!articleSync.needsRefresh(d.catalog)?'applied':'applying';d.currentStep={table:'Artikelkatalog',phase:'applying'};
  }
  // True while the catalog still has to be withdrawn before its source tables.
  async function undoCatalog({actor,protection,save,checkCatalog},source) {
    const d=source.data;
    // Withdrawn together with the article catalog, once and before it.
    if(d.kind==='trade'&&d.usedGoods&&d.status!=='reverting') {
      await access.transaction(tx=>undoUsedGoodsIndex(tx,{protection,scopeId,sourceId:source.row.id,actor:actor.ownerId}),{isolation:'serializable'});
      d.usedGoods={groups:d.usedGoods.groups};
    }
    if(!articleSync||!(d.catalog?.pending||d.catalog?.pendingUndo||d.catalog?.batches?.some(b=>!b.reverted)))return false;
    await checkCatalog('undo');
    d.catalog=await catalogTransaction(tx=>d.catalog.pending
      ?articleSync.commit(tx,d.catalog,{ownerId:actor.ownerId,at:now()},true)
      :d.catalog.pendingUndo?articleSync.commitUndo(tx,d.catalog,{ownerId:actor.ownerId,at:now()}):articleSync.planUndo(tx,d.catalog),
      {isolation:'serializable',readOnly:!d.catalog.pendingUndo});
    d.status='reverting';d.error='';await save(source);return true;
  }
  // The same actions for a file in the plain Access tables. It was compared
  // while it was read, so there is no separate review.
  async function plainOperation(context,source,action,input,operationStartedAt) {
    const {plain,save,summarize,check,checkCatalog,mappings}=context,d=source.data;
    if(['rows','issues','events'].includes(action)) {
      if(!d.complete)C.fail('IMPORT_SOURCE_INCOMPLETE',409);
      const {runId,...options}=input,result=await plain[action](source,runId,options);await check(action==='issues'?'prepare':'read');return result;
    }
    if(!['content-date','approve-counts','review','apply','undo'].includes(action))C.fail('IMPORT_ACTION_INVALID');
    C.integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
    if(input.expectedRevision!==source.row.revision)C.fail('IMPORT_REVISION_CONFLICT',409);
    await plain.refresh(source);
    if(!d.complete)C.fail('IMPORT_SOURCE_INCOMPLETE',409);
    if(['content-date','review'].includes(action))return summarize(source);
    if(['apply','approve-counts'].includes(action)) {
      if(allowApply!==true)C.fail('IMPORT_NOT_ACTIVATED',409);
      await check('prepare');await check('apply');
    }
    if(action==='approve-counts'){await plain.approveCounts(source);await save(source);return summarize(source);}
    if(action==='apply') {
      if(!['ready','needs_review','applying','applied'].includes(d.status))C.fail('IMPORT_STATE_CONFLICT',409);
      if(articleSync&&d.kind==='trade')await checkCatalog();
      const wasApplied=d.status==='applied';
      if(wasApplied&&!d.publication?.current)C.fail('IMPORT_SOURCE_SUPERSEDED',409);
      if(await plain.advance(source,mappings())) {
        if(articleSync&&d.kind==='trade'&&(!d.catalog?.complete||articleSync.needsRefresh(d.catalog))) {
          const P=require('../../tradefoto-article-source-profile'),fields={ARTIKEL_STAMM:[...P.TRADEFOTO_ARTICLE_ROW_FIELDS,'Änderungsdatum',...usedGoods.ARTICLE_FIELDS],ARTIKEL_ZWEITEAN:P.TRADEFOTO_ARTICLE_ALIAS_ROW_FIELDS};
          // A file taken over again after another one is a new event for the catalog.
          await advanceCatalog(context,source,(name,after)=>plain.catalogRows(source,name,after,fields[name]),C.fingerprint(['access-catalog',source.row.id,d.load,d.loadedAt]));
        } else d.status='applied';
        if(d.status==='applied'&&!wasApplied)await plain.cleanUp(source);
      }
    } else {
      if(!['applied','applying','reverting'].includes(d.status))C.fail('IMPORT_STATE_CONFLICT',409);
      if(d.status!=='reverting'&&!d.publication?.undoAvailable)C.fail('IMPORT_UNDO_UNAVAILABLE',409);
      if(d.status!=='reverting'){if(d.catalog)await checkCatalog('undo');await plain.beginUndo(source);}
      if(await undoCatalog(context,source))return summarize(source);
      await plain.undo(source);
    }
    return finishStep(context,source,action,operationStartedAt);
  }
  function sourceOperation(getSession,id,action,input={}) {
    const work=()=>performSourceOperation(getSession,id,action,input);
    return ['read','events','rows','issues','undo-preview'].includes(action)?work():lifecycle.run(work);
  }
  async function performSourceOperation(getSession,id,action,input={}) {
    C.exact(input,['expectedRevision','runId','after','beforeRow','limit']);
    return withContext(getSession,['apply','approve-counts'].includes(action)?'apply':action==='undo'||action==='undo-preview'?'undo':['review','content-date','delete','delete-preview','issues'].includes(action)?'prepare':'read',false,async context=> {
      const {actor,protection,get,save,summarize,engineForSource,cash,check,checkCatalog,refreshSourceCountDecisions,plain,isPlain}=context;
      if(!protection) C.fail('IMPORT_SOURCE_NOT_FOUND',404);
      const execute=async()=> {
        const source=await get(id), d=source.data,engine=engineForSource(source),operationStartedAt=now();
        if(action==='read') {await refreshSourceCountDecisions(source);return summarize(source);}
        if(d.retirement) C.fail('IMPORT_RUN_PURGED',409);
        if(['delete','delete-preview'].includes(action)){
          C.exact(input,['expectedRevision']);C.integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
          if(input.expectedRevision!==source.row.revision)C.fail('IMPORT_REVISION_CONFLICT',409);
          if(isPlain(source))await plain.refresh(source);
          return require('./data-import-delete').deleteSource({access,source,actor,check,save,now,preview:action==='delete-preview',plain:isPlain(source)?plain:null});
        }
        if(d.status==='deleting')C.fail('IMPORT_DELETE_IN_PROGRESS',409);
        if(isPlain(source))return plainOperation(context,source,action,input,operationStartedAt);
        // Readers use the plain tables as soon as one file is active there.
        if(plainFiles&&['review','apply','undo'].includes(action)&&await access.transaction(tx=>activeLoad(tx,d.kind),{isolation:'serializable',readOnly:true}))C.fail('IMPORT_SOURCE_SUPERSEDED',409);
        if(action==='content-date') {
          if(!d.complete) C.fail('IMPORT_SOURCE_INCOMPLETE',409);
          if(d.contentDate?.version===contentDates.VERSION && d.contentDate.status==='complete') return summarize(source);
          if(d.contentDate?.version!==contentDates.VERSION) d.contentDate=contentDates.empty();
          const progress=d.contentDate, candidates=d.tables.filter(t=>contentDates.fieldsFor(PROFILES.find(p=>p.fingerprint===t.profileHash)).length);
          const table=candidates[progress.tableIndex||0];
          if(table && table.run.receivedRows) {
            const options={after:progress.after||0,uploadedAt:source.row.createdAt};
            const part=d.storage===CASH_SNAPSHOT_FORMAT ? await cash.contentDate(id,table.name,options) : await engine.contentDate(table.run.id,options);
            if(!part.complete&&part.after<=options.after)C.fail('IMPORT_SOURCE_INTEGRITY',409);
            contentDates.merge(progress,part);progress.after=part.after;
            if(part.complete) {progress.tableIndex=(progress.tableIndex||0)+1;progress.after=0;}
          } else if(table) {progress.tableIndex=(progress.tableIndex||0)+1;progress.after=0;}
          const at=now(),completedRows=candidates.slice(0,progress.tableIndex||0).reduce((n,t)=>n+t.run.receivedRows,0)+(progress.after||0);
          const complete=(progress.tableIndex||0)>=candidates.length;
          d.dateProgress={startedAt:d.dateProgress?.startedAt||operationStartedAt,updatedAt:at,completedRows,
            totalRows:candidates.reduce((n,t)=>n+t.run.receivedRows,0),...(complete?{finishedAt:at}:{})};
          if(complete) {progress.status='complete';delete progress.after;delete progress.tableIndex;delete progress.positions;delete progress.requiresScan;}
          await check();await save(source);return summarize(source);
        }
        if(action==='approve-counts') {
          C.exact(input,['expectedRevision']);C.integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
          if(input.expectedRevision!==source.row.revision)C.fail('IMPORT_REVISION_CONFLICT',409);
          if(allowApply!==true)C.fail('IMPORT_NOT_ACTIVATED',409);
          await check('prepare');await check('apply');
          if(!d.complete)C.fail('IMPORT_SOURCE_INCOMPLETE',409);
          if(d.storage===CASH_SNAPSHOT_FORMAT || !['ready','needs_review'].includes(d.status))C.fail('IMPORT_STATE_CONFLICT',409);
          await refreshSourceCountDecisions(source);
          const candidates=d.tables.filter(t=>t.run?.gates?.includes('SOURCE_ROW_COUNT_MISMATCH'));
          // No partial source-level waiver. Every remaining count mismatch
          // needs its own exact, independently verified registry proof.
          if(candidates.some(t=>t.run.availableSourceTolerances?.length!==1))C.fail('IMPORT_TOLERANCE_UNAVAILABLE',409);
          if(d.tables.some(t=>!t.run || !['ready','needs_review'].includes(t.run.status)
            || t.run.receivedRows!==t.run.expectedRows || d.kind==='cash'&&t.run.counts?.invalid
            || t.run.gates.some(g=>!['SOURCE_ROW_COUNT_MISMATCH','SOURCE_TOLERANCE_UNAVAILABLE'].includes(g))))
            C.fail('IMPORT_DECISION_GATE',409);
          if(!candidates.length) {
            if(!d.tables.some(t=>t.run.acceptedDeviations?.length))C.fail('IMPORT_TOLERANCE_UNAVAILABLE',409);
            return summarize(source);
          }
          for(const table of candidates) {
            await check('prepare');await check('apply');
            table.run=await engine.acceptSourceTolerance(table.run.id,table.run.revision);
          }
          await check('prepare');await check('apply');await save(source);return summarize(source);
        }
        if(action==='issues'){
          C.exact(input,['runId','after','limit']);
          if(d.storage===CASH_SNAPSHOT_FORMAT)C.fail('IMPORT_ACTION_INVALID');
          const table=d.tables.find(t=>t.run?.id===input.runId);if(!table)C.fail('IMPORT_RUN_NOT_FOUND',404);
          const article=d.kind==='trade'?d.tables.find(t=>t.name==='ARTIKEL_STAMM'):null;
          const result=await engine.issues(table.run.id,{after:input.after??0,limit:input.limit??25,articleRunId:article?.run?.id||null});
          await check('prepare');return result;
        }
        if(d.storage===CASH_SNAPSHOT_FORMAT) {
          if(action==='rows') {
            const table=d.tables.find(t=>t.run?.id===input.runId);
            if(!table) C.fail('IMPORT_RUN_NOT_FOUND',404);
            return cash.preview(id,table.name,{after:input.after??0,limit:input.limit??50});
          }
          if(action==='apply') C.fail('IMPORT_NOT_ACTIVATED',409);
          if(action!=='review') C.fail('IMPORT_ACTION_INVALID');
          C.integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
          if(input.expectedRevision!==source.row.revision) C.fail('IMPORT_REVISION_CONFLICT',409);
          if(!d.complete) C.fail('IMPORT_SOURCE_INCOMPLETE',409);
          const result=await cash.review(id);
          d.tables=result.tables;d.status=result.status;d.verifiedRows=result.verifiedRows;d.error='';
          recordPhase(d,'review',operationStartedAt,['ready','needs_review'].includes(d.status)?now():null);
          await check();await save(source);return summarize(source);
        }
        if(['events','rows','undo-preview'].includes(action)) {
          const table=d.tables.find(t=>t.run?.id===input.runId);
          if(!table) C.fail('IMPORT_RUN_NOT_FOUND',404);
          if(action==='events') return engine.events(table.run.id,{after:input.after??0,limit:input.limit??50});
          if(action==='rows') return engine.preview(table.run.id,{after:input.after??0,limit:input.limit??50});
          return engine.undoPreview(table.run.id,{beforeRow:input.beforeRow??C.LIMITS.rows+1,limit:input.limit??100});
        }
        C.integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
        if(input.expectedRevision!==source.row.revision) C.fail('IMPORT_REVISION_CONFLICT',409);
        if(!d.complete) C.fail('IMPORT_SOURCE_INCOMPLETE',409);
        if(action==='apply' && allowApply!==true) C.fail('IMPORT_NOT_ACTIVATED',409);
        if(articleSync&&d.kind==='trade'&&(action==='undo'||action==='apply'&&(!d.catalog?.complete||articleSync.needsRefresh(d.catalog)))
          &&d.tables.some(t=>t.run.expiresAt<=now()))C.fail('IMPORT_RUN_EXPIRED',409);
        if(action==='apply'&&['reverting','reverted'].includes(d.status))C.fail('IMPORT_STATE_CONFLICT',409);
        if(action==='apply'&&articleSync&&d.kind==='trade')await checkCatalog();
        // Refresh only the table being advanced. Recounting every large source
        // table on each 200-row step would turn a full import quadratic.
        const refreshTable=async t=>{
          const checkpoint=await engine.checkpoint(t.run.id);
          // Recount after a lost checkpoint, not on every unchanged 200-row step.
          t.run=checkpoint.revision===t.run.revision?{...t.run,...checkpoint}:await engine.preview(t.run.id,{limit:1}).then(({rows,...run})=>run);
        };
        await check();
        let table;
        if(action==='review') {
          if(d.tables.some(t=>['applying','applied','reverting','reverted'].includes(t.run.status))) C.fail('IMPORT_STATE_CONFLICT',409);
          delete d.recheckedRun;
          for(table of d.tables.filter(t=>t.run.status==='reviewing')) {
            await refreshTable(table);
            if(table.run.status==='reviewing') {table.run=await engine.review(table.run.id,table.run.revision);d.currentStep={table:table.name,phase:'reviewing'};break;}
          }
          d.status=d.tables.some(t=>t.run.status==='reviewing')?'reviewing':d.tables.some(t=>t.run.status==='needs_review')?'needs_review':'ready';
        } else if(action==='apply') {
          // Apply only the supplied records. Missing records in a newer Access
          // export are not deletion authority; retained repairs keep their GP
          // history and source provenance. Removal requires an explicit undo.
          await refreshSourceCountDecisions(source);
          if(d.tables.some(t=>t.run.gates.length || d.kind==='cash'&&t.run.counts.invalid || !['ready','needs_review','applied','applying','reviewing'].includes(t.run.status))) C.fail('IMPORT_DECISION_GATE',409);
          table=d.tables.find(t=>t.run.status!=='applied'&&t.deferred!=='INCOMPLETE_STOCK_SNAPSHOT');
          while(table) {
            await refreshTable(table);
            if(table.run.status!=='applied')break;
            table=d.tables.find(t=>t.run.status!=='applied'&&t.deferred!=='INCOMPLETE_STOCK_SNAPSHOT');
          }
          if(table) {
            // Every change of a run raises its revision. A table untouched since
            // it was read has no earlier plan that could be outdated, and all
            // tables before it are taken over already: this one review is the
            // same work a recheck would repeat.
            if(table.run.status==='reviewing'&&Number.isSafeInteger(table.sealedRevision)&&table.run.revision===table.sealedRevision)d.recheckedRun=table.run.id;
            if(['ready','needs_review'].includes(table.run.status) && d.recheckedRun!==table.run.id) {
              if(['trade','bestell'].includes(d.kind)&&table.run.status==='ready') {
                const binding={sourceId:source.row.id,sourceRevision:source.row.revision,fileSha256:d.fileSha256,
                  sourceGuard:async executor=>{
                    const actual=await executor.queryOne(S.source,{id:source.row.id,...actor});
                    if(!actual||actual.revision!==source.row.revision)C.fail('IMPORT_CONCURRENT_CHANGE',409);
                    if(actual.payload!==source.row.payload)C.fail('IMPORT_SOURCE_INTEGRITY');
                  }};
                const advanced=await advanceReadyValidation(engine,table,d.readyPlanValidation?.runId===table.run.id?d.readyPlanValidation:null,binding);
                table.run=advanced.run;
                if(advanced.progress)d.readyPlanValidation=advanced.progress;else delete d.readyPlanValidation;
                if(advanced.rechecked)d.recheckedRun=table.run.id;
                d.currentStep={table:table.name,phase:advanced.phase};
              }else {
                delete d.readyPlanValidation;
                table.run=await engine.recheck(table.run.id,table.run.revision);
                if(table.run.status==='reviewing')d.recheckedRun=table.run.id;
                d.currentStep={table:table.name,phase:'rechecking'};
              }
            } else if(table.run.status==='reviewing') {table.run=await engine.review(table.run.id,table.run.revision);d.currentStep={table:table.name,phase:'reviewing'};}
            else if(table.run.status==='needs_review'&&(d.kind==='cash'||!table.run.partialApplyEnabled)) {
              // A stock snapshot must remain complete. Keep the previous
              // publication and its source rows, while other tables advance.
              if(table.name!=='ARTIKEL_FILIALEN'||!(table.run.counts.invalid||table.run.counts.conflict))C.fail('IMPORT_DECISION_GATE',409);
              table.run=await engine.deferSnapshot(table.run.id,table.run.revision);
              table.deferred='INCOMPLETE_STOCK_SNAPSHOT';d.currentStep={table:table.name,phase:'deferred'};
            }
            else {table.run=await engine.apply(table.run.id,table.run.revision);d.currentStep={table:table.name,phase:'applying'};}
          }
          d.status=d.tables.every(t=>t.run.status==='applied'||t.deferred==='INCOMPLETE_STOCK_SNAPSHOT')?'applied':'applying';
          if(d.status==='applied'&&articleSync&&d.kind==='trade'&&(!d.catalog?.complete||articleSync.needsRefresh(d.catalog))) {
            await advanceCatalog(context,source,async(name,after)=>{
              const table=d.tables.find(t=>t.name===name);if(!table?.run)C.fail('IMPORT_SOURCE_INCOMPLETE',409);
              return engine.articleCatalogRows(table.run.id,{after});
            });
          }
        } else if(action==='undo') {
          if(await undoCatalog(context,source))return summarize(source);
          const candidates=[...d.tables].reverse().filter(t=>['applied','applying','reverting'].includes(t.run.status));
          let dependencyError;
          for(table of candidates) {
            await refreshTable(table);
            if(!['applied','applying','reverting'].includes(table.run.status)) continue;
            try {table.run=await engine.undo(table.run.id,table.run.revision);d.currentStep={table:table.name,phase:'reverting'};dependencyError=null;break;}
            catch(error) {if(error.code!=='IMPORT_UNDO_DEPENDENCIES') throw error;dependencyError=error;}
          }
          if(dependencyError) throw dependencyError;
          if(!candidates.length) C.fail('IMPORT_STATE_CONFLICT',409);
          d.status=d.tables.some(t=>['applied','applying','reverting'].includes(t.run.status))?'reverting':'reverted';
        } else C.fail('IMPORT_ACTION_INVALID');
        return finishStep(context,source,action,operationStartedAt);
      };
      return ['read','events','rows','issues','undo-preview'].includes(action)?execute():exclusive(id,execute);
    });
  }
  return Object.freeze({
    stop:async()=>{await lifecycle.stop();articleSync?.clear();masterMemo.clear();},
    async previousCompletion(getSession, current) {
      const at = Date.parse(completionAt(current));
      if (!Number.isFinite(at)) return null;
      return withContext(getSession,'read',false,async c => {
        if (!c.protection) return null;
        let beforeAt='9999-12-31T23:59:59.999Z',beforeId='f'.repeat(64),previous=null,previousAt=-Infinity;
        for (;;) {
          await c.check();
          const rows = await access.queryAll(S.sources,{...c.actor,beforeAt,beforeId,limit:50});
          for (const row of rows) {
            if (row.id===current.id) continue;
            const source = c.decodeSource(row);
            if (source.data.kind!==current.kind) continue;
            const finished = Date.parse(completionAt(source.data));
            if (finished < at && finished > previousAt) {
              previous = c.summarize(source);
              previousAt = finished;
            }
          }
          if (rows.length < 50) return previous;
          const last = rows.at(-1);
          beforeAt = last.createdAt;
          beforeId = last.id;
        }
      });
    },
    async context(getSession) {
      const session=await getSession(), projection=buildDataImportProjection(session);
      if(!projection.read) C.fail('IMPORT_FORBIDDEN',403);
      let available=false;
      try {const protection=await loadManagedDataImportProtection({access,vault,clock});protection?.destroy();available=true;}
      catch { /* Missing or mismatched vault stays a closed, non-mutating gate. */ }
      return {available,projection,issuePreviewAvailable:true,activationEnabled:allowApply===true,maxBytes:512*1024*1024,
        sourceKinds:SOURCE_KINDS,sourceCatalog:SOURCE_CATALOG,
        message:!available?'Geschützte Schlüsselverwaltung nicht verfügbar. Es werden keine Quelldaten angenommen.':allowApply===true
          ? 'Datei auswählen, vollständig prüfen und anschließend bewusst übernehmen. Der Fortschritt bleibt gespeichert.'
          : 'Geschützte Vorschau verfügbar. Die produktive Übernahme benötigt eine gesonderte technische Freigabe.'};
    },
    async overview(getSession) {
      return withContext(getSession,'read',false,async c=> {
        if(!c.protection)return {items:[],complete:true};
        const latest=new Map();
        // A file that is read again keeps its first upload time; its load tells the order.
        const newest=async complete=>{
          for(const load of c.plain?await c.plain.newestLoads():[]) {
            const id=c.sourceId(load.kind,load.fileSha256,ACCESS_STORAGE),shown=latest.get(load.kind);
            if(shown&&(shown.id===id||shown.createdAt>load.createdAt))continue;
            const row=await access.queryOne(S.source,{id,...c.actor});if(!row)continue;
            const source=c.decodeSource(row);await c.refreshSourceCountDecisions(source);latest.set(load.kind,c.summarize(source));
          }
          return {items:[...latest.values()],complete};
        };
        let beforeAt='9999-12-31T23:59:59.999Z',beforeId='f'.repeat(64);
        // kind lives in authenticated encrypted payloads. Do not infer the
        // latest source from the first history page or expose another owner.
        for(let page=0;page<40;page++) {
          await c.check();
          const rows=await access.queryAll(S.sources,{...c.actor,beforeAt,beforeId,limit:50});
          for(const row of rows) {
            const source=await c.get(row.id),kind=source.data.kind;
            if(SOURCE_KINDS.includes(kind)&&!latest.has(kind)){await c.refreshSourceCountDecisions(source);latest.set(kind,c.summarize(source));}
          }
          if(rows.length<50||SOURCE_KINDS.every(kind=>latest.has(kind)))return newest(true);
          const last=rows.at(-1);beforeAt=last.createdAt;beforeId=last.id;
        }
        return newest(false);
      });
    },
    async list(getSession,input={}) {
      C.exact(input,['beforeAt','beforeId','limit']);
      const beforeAt=C.utc(input.beforeAt??'9999-12-31T23:59:59.999Z'),beforeId=C.sha(input.beforeId??'f'.repeat(64)),limit=C.integer(input.limit??20,1,50);
      return withContext(getSession,'read',false,async c=> {
        if(!c.protection) return {items:[],next:null};
        const rows=await access.queryAll(S.sources,{...c.actor,beforeAt,beforeId,limit});
        const items=[];for(const row of rows) {const source=await c.get(row.id);await c.refreshSourceCountDecisions(source);items.push(c.summarize(source));}
        const last=rows.at(-1);return {items,next:rows.length===limit?{beforeAt:last.createdAt,beforeId:last.id}:null};
      });
    },upload,reserve,sourceOperation,verificationRequest,attachIndependentCountProof,
  });
}
module.exports={createDataImportRuntime};
