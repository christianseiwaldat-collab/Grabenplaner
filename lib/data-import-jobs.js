'use strict';
const crypto=require('node:crypto');
const C=require('./data-import-contract'),{buildDataImportProjection}=require('./data-import-access');
const {SOURCE_KINDS}=require('./data-import-source-catalog');
const {assertSourceBytes}=require('./tradefoto-full-import-source');
const {createDataImportJobStore}=require('./data-import-job-store');
const {createKnownAfSourceVerifier}=require('./data-import-af-verifier');
const RETRY_DELAYS=[30000,120000,600000];
const RETRYABLE=new Set(['IMPORT_SOURCE_READ_TIMEOUT','IMPORT_SOURCE_READ_INTERRUPTED','IMPORT_SOURCE_READ_FAILED',
  'IMPORT_SOURCE_INTERRUPTED','IMPORT_SOURCE_BUSY','IMPORT_CONCURRENT_CHANGE','IMPORT_REVISION_CONFLICT',
  'IMPORT_RETRY_LATER','PERSISTENCE_TIMEOUT','PERSISTENCE_BUSY','PERSISTENCE_CONNECTION_UNAVAILABLE','PERSISTENCE_RETRYABLE_TRANSACTION']);
const codeOf=e=>/^(?:IMPORT_|PERSISTENCE_)[A-Z0-9_]{1,80}$/.test(e?.code||'')?e.code:'IMPORT_JOB_FAILED';
const ACTIVE=new Set(['queued','reading','reviewing','retrying']);
const UPLOAD_SERIES_HOLD_MS=20000;
// Masters first: later sources reference what the Trade file supplies.
const batchOrder=kind=>{const index=SOURCE_KINDS.indexOf(kind);return index<0?SOURCE_KINDS.length:index;};

// One worker follows the app's existing instance lock. No browser cookie,
// session token or stored permission grant is used. Business apply needs a
// separate, explicit admission; uploads can never grant it implicitly.
function createDataImportJobs({directory,vault,runtime,cashPublications=null,sourceArchive=null,countVerifier=createKnownAfSourceVerifier(),resolvePrincipal,lifecycle,now=Date.now,onError=()=>{},notify=null,store=createDataImportJobStore({directory,vault,now}),retryDelays=RETRY_DELAYS}) {
  if(notify!==null&&typeof notify!=='function')C.fail('IMPORT_COMPOSITION_INVALID');
  if(!runtime||typeof runtime.verificationRequest!=='function'||typeof runtime.attachIndependentCountProof!=='function')C.fail('IMPORT_COMPOSITION_INVALID');
  const jobs=new Map();let initialized=null,pending=null,timer=null,stopped=false,controller=null,current=null,admitting=false,uploadHeld=false,verifierHeld=false,seriesHoldUntil=0;
  // moreFiles: the client announced further files of the same selection. Reading
  // holds a whole Access file in memory, so it starts after the series; the
  // hold ends by itself if the announced file never arrives.
  function beginUpload({moreFiles=false}={}){
    lifecycle.assertAvailable();
    if(stopped)C.fail('IMPORT_MAINTENANCE',503);
    if(uploadHeld||admitting||verifierHeld||current&&jobs.get(current)?.phase==='reading')C.fail('IMPORT_SOURCE_BUSY',409);
    uploadHeld=true;let released=false;return ()=>{if(!released){released=true;uploadHeld=false;seriesHoldUntil=moreFiles===true?now()+UPLOAD_SERIES_HOLD_MS:0;}};
  }
  const owner=(session,apply=false)=>{const p=buildDataImportProjection(session);if(!p.prepare||apply&&!p.apply)C.fail('IMPORT_FORBIDDEN',403);return C.id(String(session.employeeNumber));};
  async function init(){if(!initialized)initialized=(async()=>{
    if(sourceArchive)await lifecycle.run(()=>sourceArchive.maintenance());
    for(const job of await store.list()){
      if(job.expires<=now()||job.status==='completed'){if(job.blob)await store.remove(job.blob.name);await store.remove(job.id);continue;}
      // The interrupted attempt resumes at database checkpoints, not row zero.
      if(['reading','reviewing'].includes(job.status)){job.status='queued';job.nextAt=now();await store.save(job);}
      jobs.set(job.id,job);
    }
  })().catch(e=>{initialized=null;throw e;});return initialized;}
  const summary=j=>j?{status:j.operation==='content-date'&&ACTIVE.has(j.status)?'dating':j.operation==='apply'&&j.status==='reviewing'?'applying':j.status,phase:j.operation==='content-date'?'content-date':j.operation==='apply'?'applying':j.phase,retries:j.retries,maxRetries:retryDelays.length,
    nextAt:ACTIVE.has(j.status)?new Date(j.nextAt).toISOString():null,expiresAt:new Date(j.expires).toISOString(),createdAt:new Date(j.created).toISOString(),error:j.error||null,...(verifierHeld&&current===j.id?{independentCountVerification:true}:{}),
    ...(j.batch?{batch:{id:j.batch.id,position:j.batch.order,autoApply:j.auto?.apply===true,notify:j.batch.notify===true}}:{})}:null;
  async function overlay(source){await init();const job=jobs.get(source.id);let recovery={};
    if(sourceArchive)try{recovery={sourceRecoveryAvailable:await sourceArchive.availability(source)};}catch{recovery={sourceRecoveryAvailable:false,sourceRecoveryError:'IMPORT_SOURCE_ARCHIVE_INVALID'};}
    return {...source,...recovery,uploadFileAvailable:!!job?.blob,...(job?{background:summary(job),active:source.active||current===source.id||ACTIVE.has(job.status)}:{})};}
  async function retainedSource(source){
    if(!sourceArchive)return false;
    try{await lifecycle.run(()=>sourceArchive.requireSource(source));return true;}
    catch(error){if(error.code==='IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED')return false;throw error;}
  }
  async function promoteRetained(source,publication,required){
    if(!sourceArchive)return;
    // Old staged sources and queued jobs predate original-file retention.
    // They keep working with full backups; no recovery generation is invented.
    if(!await retainedSource(source)){if(required)C.fail('IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED',409);return;}
    await lifecycle.run(()=>sourceArchive.promote({source,publication}));
  }
  async function cleanExpired(){for(const j of jobs.values())if(j.expires<=now()&&j.id!==current){
    if(j.blob)await store.remove(j.blob.name);await store.remove(j.id);jobs.delete(j.id);
  }}
  async function enqueue(getSession,{buffer,kind,fileName,password='',signal}){
    if(stopped)C.fail('IMPORT_MAINTENANCE',503);
    if(admitting||verifierHeld)C.fail('IMPORT_SOURCE_BUSY',409);admitting=true;let blob,saved=false;
    try{
      lifecycle.assertAvailable();assertSourceBytes(buffer);
      if(typeof password!=='string'||Buffer.byteLength(password)>256)C.fail('IMPORT_SOURCE_PASSWORD_INVALID');
      const employee=owner(await getSession());await init();await cleanExpired();
      const source=await runtime.reserve(getSession,{buffer,kind,fileName}),prior=jobs.get(source.id);
      if(prior&&ACTIVE.has(prior.status))return overlay(source);
      if(current===source.id)C.fail('IMPORT_SOURCE_BUSY',409);
      // Only an authenticated request for this exact completed source admits a
      // verification-only reupload. It never rereads or replaces staged rows.
      const verificationOnly=source.complete&&await runtime.verificationRequest(getSession,source.id)!==null;
      if(sourceArchive){
        // A reupload also seeds an older successful source after upgrading. Its
        // bytes must match the authenticated source; an upload alone never
        // marks an un-applied candidate as a recovery generation.
        if(owner(await getSession())!==employee)C.fail('IMPORT_FORBIDDEN',403);
        await lifecycle.run(()=>sourceArchive.stage({source,buffer,password}));
        if(source.status==='applied'&&!source.catalogUpdatePending&&source.complete){
          await lifecycle.run(()=>sourceArchive.promote({source,seedOnly:true}));
        }else if(source.kind==='cash'&&source.storage==='cash-compact-v1'&&source.complete&&cashPublications){
          const publication=await cashPublications.operation(getSession,'status');
          if(publication.sourceId===source.id)await lifecycle.run(()=>sourceArchive.promote({source,publication}));
        }
      }
      if(source.complete&&['ready','needs_review','applied'].includes(source.status)&&!verificationOnly)return source;
      const needsBlob=!source.complete||verificationOnly;
      await store.capacity(needsBlob?buffer.length:0,[...jobs.values()].filter(j=>j.id!==source.id));
      if(needsBlob)blob=await store.encrypt(source.id,buffer,signal);
      if(signal?.aborted||stopped)C.fail('IMPORT_MAINTENANCE',503);
      if(owner(await getSession())!==employee)C.fail('IMPORT_FORBIDDEN',403);
      const created=now();
      const job={version:1,id:source.id,kind,owner:employee,status:'queued',phase:source.complete?'reviewing':'reading',
        created,expires:created+store.retentionMs,nextAt:created,retries:0,error:null,blob:blob||null,password:source.complete?'':password};
      await store.save(job);saved=true;jobs.set(job.id,job);
      if(prior?.blob&&prior.blob.name!==job.blob?.name)await store.remove(prior.blob.name);
      return overlay(source);
    }finally{admitting=false;if(blob&&!saved)await store.remove(blob.name);}
  }
  async function action(getSession,id,action){
    C.sha(id);const employee=owner(await getSession());await init();const job=jobs.get(id);
    if(!job||job.owner!==employee)C.fail('IMPORT_SOURCE_NOT_FOUND',404);
    owner(await getSession(),job.operation==='apply');
    if(job.expires<=now())C.fail('IMPORT_JOB_EXPIRED',409);
    if(action==='pause'){
      job.status='paused';job.error=null;if(current===id)controller?.abort();await store.save(job);
    }else if(action==='retry'){
      if(current===id)C.fail('IMPORT_SOURCE_BUSY',409);
      if(job.phase==='reading'&&!job.blob)C.fail('IMPORT_JOB_FILE_DELETED',409);
      lifecycle.assertAvailable();job.status='queued';job.error=null;job.retries=0;job.nextAt=now();await store.save(job);
    }else C.fail('IMPORT_ACTION_INVALID');
    return overlay(await runtime.sourceOperation(getSession,id,'read'));
  }
  async function enqueueApply(getSession,id,input={},cash=false){
    C.sha(id);C.exact(input,['expectedRevision']);C.integer(input.expectedRevision,cash?0:1,Number.MAX_SAFE_INTEGER);
    lifecycle.assertAvailable();if(stopped)C.fail('IMPORT_MAINTENANCE',503);
    if(admitting)C.fail('IMPORT_SOURCE_BUSY',409);admitting=true;
    try{return await admitApply(getSession,id,input,cash);}finally{admitting=false;}
  }
  // The caller holds the admission lock. A batch admits several sources under one hold.
  async function admitApply(getSession,id,input,cash,batch=null){
    {
      const employee=owner(await getSession(),true);await init();await cleanExpired();
      // The runtime refreshes count-approval checkpoints from their durable
      // receipts before admission; cached source summaries are not authority.
      const source=await runtime.sourceOperation(getSession,id,'read'),prior=jobs.get(id);
      if(cash&&(source.storage!=='cash-compact-v1'||source.kind!=='cash'||!cashPublications))C.fail('IMPORT_ACTION_INVALID');
      if(prior&&ACTIVE.has(prior.status)){
        if(prior.owner===employee&&prior.operation==='apply')return overlay(source);
        C.fail('IMPORT_SOURCE_BUSY',409);
      }
      const publication=cash?await cashPublications.operation(getSession,'status'):null;
      if(cash&&publication.sourceId===id)return source;
      if((cash?publication.revision:source.revision)!==input.expectedRevision)C.fail('IMPORT_REVISION_CONFLICT',409);
      if(!(cash?publication.available:source.activationEnabled))C.fail('IMPORT_NOT_ACTIVATED',409);
      if(!source.complete)C.fail('IMPORT_SOURCE_INCOMPLETE',409);
      if(source.status==='applied'&&!source.catalogUpdatePending)return source;
      if(!['ready','needs_review','applying','applied'].includes(source.status))C.fail('IMPORT_STATE_CONFLICT',409);
      if(source.tables?.some(t=>t.run?.gates?.length||(source.kind==='cash'&&t.run?.counts?.invalid)))C.fail('IMPORT_DECISION_GATE',409);
      const archiveRequired=await retainedSource(source);
      await store.capacity(0,[...jobs.values()].filter(j=>j.id!==id));
      if(owner(await getSession(),true)!==employee)C.fail('IMPORT_FORBIDDEN',403);
      lifecycle.assertAvailable();if(stopped)C.fail('IMPORT_MAINTENANCE',503);
      // Reuse the encrypted job envelope. Uploads never grant takeover;
      // only this separately authorized operation enables apply.
      const created=now();
      const job={version:1,id,kind:source.kind,owner:employee,operation:'apply',requestedRevision:input.expectedRevision,
        status:'queued',phase:'reviewing',created,expires:created+store.retentionMs,nextAt:created,retries:0,error:null,blob:null,password:'',archiveRequired,...(batch?{batch}:{})};
      await store.save(job);jobs.set(id,job);if(prior?.blob)await store.remove(prior.blob.name);
      return overlay(source);
    }
  }
  // Several uploaded sources, one explicit takeover decision. Every member is
  // admitted with the same checks as a single takeover; a source that is still
  // being read or reviewed takes over on its own once its review has finished.
  async function enqueueBatch(getSession,input={}){
    C.exact(input,['sourceIds','notify']);
    const ids=input.sourceIds;
    if(!Array.isArray(ids)||!ids.length||ids.length>SOURCE_KINDS.length||new Set(ids).size!==ids.length
      ||input.notify!==undefined&&typeof input.notify!=='boolean')C.fail('IMPORT_BATCH_INVALID');
    ids.forEach(id=>C.sha(id));
    lifecycle.assertAvailable();if(stopped)C.fail('IMPORT_MAINTENANCE',503);
    if(admitting)C.fail('IMPORT_SOURCE_BUSY',409);admitting=true;
    try{
      const employee=owner(await getSession(),true);await init();await cleanExpired();
      const members=[];
      for(const id of ids)members.push(await runtime.sourceOperation(getSession,id,'read'));
      if(new Set(members.map(source=>source.kind)).size!==members.length)C.fail('IMPORT_BATCH_INVALID');
      members.sort((a,b)=>batchOrder(a.kind)-batchOrder(b.kind));
      const batchId=crypto.randomBytes(16).toString('hex'),items=[];
      for(const member of members){
        let source=member;
        const id=source.id,batch={id:batchId,order:batchOrder(source.kind),notify:input.notify!==false,results:[]};
        const item={id,kind:source.kind,fileName:source.fileName||null};
        try{
          let prior=jobs.get(id);
          if(prior&&prior.owner!==employee)C.fail('IMPORT_SOURCE_NOT_FOUND',404);
          if(prior?.operation==='content-date'&&current!==id){await store.remove(prior.id);jobs.delete(id);prior=null;}
          if(prior&&ACTIVE.has(prior.status)&&prior.operation!=='content-date'){
            if(owner(await getSession(),true)!==employee)C.fail('IMPORT_FORBIDDEN',403);
            // The worker may have finished this job during the check above.
            if(jobs.get(id)===prior&&ACTIVE.has(prior.status)){
              if(!prior.operation)prior.auto={apply:true};
              prior.batch=batch;await store.save(prior);
              items.push({...item,queued:true,after:prior.operation==='apply'?'apply':'review'});continue;
            }
            source=await runtime.sourceOperation(getSession,id,'read');
          }
          if(!source.complete)C.fail(prior?.error&&/^IMPORT_[A-Z0-9_]{1,80}$/.test(prior.error)?prior.error:'IMPORT_SOURCE_INCOMPLETE',409);
          const cash=source.storage==='cash-compact-v1';
          if(cash&&!cashPublications)C.fail('IMPORT_NOT_ACTIVATED',409);
          const expectedRevision=cash?(await cashPublications.operation(getSession,'status')).revision:source.revision;
          await admitApply(getSession,id,{expectedRevision},cash,batch);
          // An already active or fully applied source needs no job.
          if(jobs.get(id)?.batch?.id!==batchId)C.fail('IMPORT_ALREADY_APPLIED',409);
          items.push({...item,queued:true,after:'apply'});
        }catch(error){
          if(!(error instanceof C.DataImportError))throw error;
          items.push({...item,queued:false,code:codeOf(error)});
        }
      }
      return {batchId:items.some(item=>item.queued)?batchId:null,items};
    }finally{admitting=false;}
  }
  // Only called by the worker for a review job that carries an explicit,
  // separately authorized takeover request. Rights are checked again now.
  async function promoteToApply(job,source,getSession){
    if(owner(await resolvePrincipal(job.owner),true)!==job.owner)C.fail('IMPORT_FORBIDDEN',403);
    const cash=source.storage==='cash-compact-v1';
    if(cash&&(source.kind!=='cash'||!cashPublications))C.fail('IMPORT_NOT_ACTIVATED',409);
    const publication=cash?await cashPublications.operation(getSession,'status'):null;
    if(cash?publication.sourceId===job.id:source.status==='applied'&&!source.catalogUpdatePending)return false;
    if(!(cash?publication.available:source.activationEnabled))C.fail('IMPORT_NOT_ACTIVATED',409);
    if(!['reviewing','ready','needs_review','applying','applied'].includes(source.status))C.fail('IMPORT_STATE_CONFLICT',409);
    if(source.tables?.some(t=>t.run?.gates?.length||(source.kind==='cash'&&t.run?.counts?.invalid)))C.fail('IMPORT_DECISION_GATE',409);
    const archiveRequired=await retainedSource(source);
    if(owner(await resolvePrincipal(job.owner),true)!==job.owner)C.fail('IMPORT_FORBIDDEN',403);
    lifecycle.assertAvailable();if(stopped||job.status==='paused')C.fail('IMPORT_MAINTENANCE',503);
    const created=now();
    Object.assign(job,{operation:'apply',requestedRevision:cash?publication.revision:source.revision,status:'queued',phase:'reviewing',
      created,expires:created+store.retentionMs,nextAt:created,retries:0,error:null,blob:null,password:'',archiveRequired});
    delete job.auto;await store.save(job);return true;
  }
  // Batch members learn the outcome of every member that finished before
  // them, so the last one can report the whole batch even after a restart.
  async function settle(job,outcome,code=null){
    if(!job.batch)return;
    const result={kind:job.kind,outcome,code,at:new Date(now()).toISOString()};
    const merge=list=>[...(Array.isArray(list)?list:[]).filter(entry=>entry.kind!==job.kind),result];
    const results=merge(job.batch.results);
    const remaining=[...jobs.values()].filter(other=>other.id!==job.id&&other.batch?.id===job.batch.id&&ACTIVE.has(other.status));
    for(const other of remaining){other.batch={...other.batch,results:merge(other.batch.results)};await store.save(other);}
    if(!job.batch.notify||!notify)return;
    const event=remaining.length?(outcome==='failed'?{type:'failed',owner:job.owner,batchId:job.batch.id,kind:job.kind,code,remaining:remaining.map(other=>other.kind)}:null)
      :{type:'finished',owner:job.owner,batchId:job.batch.id,results:results.sort((a,b)=>batchOrder(a.kind)-batchOrder(b.kind))};
    // A lost notification never changes or repeats import work.
    if(event)try{await notify(event);}catch{try{onError('IMPORT_NOTIFICATION_FAILED');}catch{}}
  }
  async function assertIdle(id){await init();if(current===id||ACTIVE.has(jobs.get(id)?.status))C.fail('IMPORT_SOURCE_BUSY',409);}
  async function activateCashPublication(getSession,input={}){
    C.exact(input,['request','planHash']);C.sha(input.request?.sourceId);
    lifecycle.assertAvailable();if(stopped)C.fail('IMPORT_MAINTENANCE',503);
    if(admitting||uploadHeld)C.fail('IMPORT_SOURCE_BUSY',409);admitting=true;
    try{
      const employee=owner(await getSession(),true);await init();await assertIdle(input.request.sourceId);
      if(!cashPublications)C.fail('IMPORT_NOT_ACTIVATED',409);
      const source=await runtime.sourceOperation(getSession,input.request.sourceId,'read');
      if(source.kind!=='cash'||source.storage!=='cash-compact-v1'||!source.complete)C.fail('IMPORT_SOURCE_INCOMPLETE',409);
      const archiveRequired=await retainedSource(source);
      if(owner(await getSession(),true)!==employee)C.fail('IMPORT_FORBIDDEN',403);
      const result=await lifecycle.run(()=>cashPublications.operation(getSession,'activate',input));
      const publication=await cashPublications.operation(getSession,'status');
      if(publication.sourceId!==source.id)C.fail('IMPORT_PREVIEW_CHANGED',409);
      await promoteRetained(source,publication,archiveRequired);
      return {...result,...(sourceArchive?{sourceRecoveryAvailable:archiveRequired}:{})};
    }finally{admitting=false;}
  }
  async function enqueueContentDate(getSession,id) {
    C.sha(id);if(stopped||admitting)return false;
    admitting=true;
    try {
      lifecycle.assertAvailable();const employee=owner(await getSession());await init();await cleanExpired();
      if(jobs.has(id)||current===id||[...jobs.values()].some(j=>j.operation==='content-date'&&(ACTIVE.has(j.status)||j.id===current)))return false;
      const source=await runtime.sourceOperation(getSession,id,'read');
      if(!source.complete||source.active||source.contentDate?.status==='complete')return false;
      await store.capacity(0,[...jobs.values()]);
      if(owner(await getSession())!==employee)C.fail('IMPORT_FORBIDDEN',403);
      const created=now(),job={version:1,id,kind:source.kind,owner:employee,operation:'content-date',requestedRevision:source.revision,
        status:'queued',phase:'reviewing',created,expires:created+store.retentionMs,nextAt:created,retries:0,error:null,blob:null,password:''};
      await store.save(job);jobs.set(id,job);return true;
    } finally {admitting=false;}
  }
  async function deleteUpload(getSession,id,input={}) {
    C.sha(id);C.exact(input,['expectedRevision']);C.integer(input.expectedRevision,1,Number.MAX_SAFE_INTEGER);
    lifecycle.assertAvailable();if(stopped)C.fail('IMPORT_MAINTENANCE',503);
    if(admitting)C.fail('IMPORT_SOURCE_BUSY',409);admitting=true;
    try {
      const employee=owner(await getSession());await init();
      const source=await runtime.sourceOperation(getSession,id,'read'),job=jobs.get(id);
      if(source.revision!==input.expectedRevision)C.fail('IMPORT_REVISION_CONFLICT',409);
      if(job&&job.owner!==employee)C.fail('IMPORT_SOURCE_NOT_FOUND',404);
      await assertIdle(id);
      if(job?.blob) {
        if(owner(await getSession())!==employee)C.fail('IMPORT_FORBIDDEN',403);
        // Delete only the temporary Access copy. There are deliberately no GP
        // persistence writes here; staged/applied data and evidence stay intact.
        await store.remove(job.blob.name);
        job.blob=null;job.password='';
        if(source.complete&&['ready','needs_review','applied','reverted'].includes(source.status)) {await store.remove(job.id);jobs.delete(id);}
        else {job.phase=source.complete?'reviewing':'reading';job.status=source.complete?'paused':'failed';job.error=source.complete?null:'IMPORT_JOB_FILE_DELETED';await store.save(job);}
      }
      // Explicit removal also clears an un-applied archive candidate. The
      // current and previous successful recovery generations stay protected.
      if(sourceArchive)await lifecycle.run(()=>sourceArchive.discard(id));
      return overlay(source);
    } finally {admitting=false;}
  }
  async function deleteSource(getSession,id,input={},preview=false){
    C.sha(id);lifecycle.assertAvailable();if(stopped)C.fail('IMPORT_MAINTENANCE',503);
    if(admitting||uploadHeld)C.fail('IMPORT_SOURCE_BUSY',409);admitting=true;
    try{
      const employee=owner(await getSession());await init();await assertIdle(id);
      const job=jobs.get(id);if(job&&job.owner!==employee)C.fail('IMPORT_SOURCE_NOT_FOUND',404);
      // Read-only eligibility first; an applied source never loses its upload.
      const eligibility=await runtime.sourceOperation(getSession,id,'delete-preview',input);
      if(preview)return eligibility;
      if(owner(await getSession())!==employee)C.fail('IMPORT_FORBIDDEN',403);
      if(job?.blob)await store.remove(job.blob.name);
      if(job){await store.remove(job.id);jobs.delete(id);}
      const result=await runtime.sourceOperation(getSession,id,'delete',input);
      if(sourceArchive)await lifecycle.run(()=>sourceArchive.discard(id));
      return result;
    }finally{admitting=false;}
  }
  async function verifyCountIfRequired(job,getSession) {
    const request=await runtime.verificationRequest(getSession,job.id);
    if(request===null)return;
    // No allocation or await between testing and taking the shared RAM slot.
    if(uploadHeld||admitting||verifierHeld)C.fail('IMPORT_SOURCE_BUSY',409);
    verifierHeld=true;let original;
    const active=()=>{lifecycle.assertAvailable();if(stopped||controller.signal.aborted||job.status==='paused')C.fail('IMPORT_MAINTENANCE',503);};
    try {
      active();await getSession();active();
      if(!job.blob)C.fail('IMPORT_JOB_FILE_DELETED',409);
      if(!countVerifier||typeof countVerifier.verify!=='function')C.fail('IMPORT_SOURCE_VERIFIER_UNAVAILABLE',503);
      original=await store.decrypt(job.blob,controller.signal);
      active();await getSession();active();
      // The verifier resolves only after its child has closed, including on
      // cancellation or failure. No owner acceptance is granted here.
      const evidence=await countVerifier.verify({request,buffer:original,signal:controller.signal});
      active();await getSession();active();
      const attached=await runtime.attachIndependentCountProof(getSession,job.id,{expectedRevision:request.sourceRevision,evidence});
      if(attached?.id!==job.id||attached?.independentCountVerification?.verified!==true)C.fail('IMPORT_SOURCE_VERIFICATION_INCOMPLETE',409);
      active();
    } finally {if(original?.length)original.fill(0);original=null;verifierHeld=false;}
  }
  async function execute(job){
    current=job.id;controller=new AbortController();
    const getSession=async()=>{if(job.expires<=now())C.fail('IMPORT_JOB_EXPIRED',409);const session=await resolvePrincipal(job.owner);if(owner(session,job.operation==='apply')!==job.owner)C.fail('IMPORT_FORBIDDEN',403);return session;};
    let buffer;
    try{
      await getSession();lifecycle.assertAvailable();
      job.status=job.phase;job.error=null;await store.save(job);
      if(job.phase==='reading'){
        if(!job.blob)C.fail('IMPORT_JOB_FILE_INVALID');
        buffer=await store.decrypt(job.blob,controller.signal);
        const result=await runtime.upload(getSession,{buffer,kind:job.kind,password:job.password,signal:controller.signal,expectedId:job.id});
        if(!result.complete||result.id!==job.id)C.fail('IMPORT_SOURCE_INCOMPLETE');
        if(buffer?.length)buffer.fill(0);buffer=null;
        job.phase='reviewing';if(job.status!=='paused')job.status='reviewing';job.password='';
        // Retain the file reference until unlink succeeds. On restart a fully
        // read source needs only cleanup, never another read of the Access DB.
        await store.save(job);
      }
      if(job.phase==='reviewing'&&job.blob){
        await verifyCountIfRequired(job,getSession);
        // Honor an admitted pause/stop before cleanup starts, including the
        // null-request path and the async boundary after proof readback.
        lifecycle.assertAvailable();
        if(stopped||controller.signal.aborted||job.status==='paused')C.fail('IMPORT_MAINTENANCE',503);
        // The authenticated proof and its readback must be durable before the
        // encrypted original can be unlinked. Failure retains retry/reupload.
        await store.remove(job.blob.name);job.blob=null;await store.save(job);
      }
      const applying=job.operation==='apply',dating=job.operation==='content-date';
      if(applying&&job.kind==='cash'&&(await runtime.sourceOperation(getSession,job.id,'read')).storage==='cash-compact-v1'){
        if(!cashPublications)C.fail('IMPORT_NOT_ACTIVATED',409);
        const status=await cashPublications.operation(getSession,'status');
        // A lost acknowledgement is success only when this exact source is
        // durable. A newer publication must never be overwritten by a retry.
        if(status.sourceId!==job.id){
          if(status.revision!==job.requestedRevision)C.fail('IMPORT_PREVIEW_CHANGED',409);
          if(stopped||controller.signal.aborted||job.status==='paused')C.fail('IMPORT_MAINTENANCE',503);
          await lifecycle.run(()=>cashPublications.operation(getSession,'apply',{sourceId:job.id,expectedRevision:job.requestedRevision}));
        }
        const confirmed=await cashPublications.operation(getSession,'status');
        if(confirmed.sourceId!==job.id)C.fail('IMPORT_PREVIEW_CHANGED',409);
        if(sourceArchive){
          const source=await runtime.sourceOperation(getSession,job.id,'read');
          await promoteRetained(source,confirmed,job.archiveRequired===true);
        }
        job.status='completed';await store.save(job);await store.remove(job.id);jobs.delete(job.id);await settle(job,'completed');return;
      }
      const complete=source=>source.complete&&(dating?source.contentDate?.status==='complete':applying?source.status==='applied'&&!source.catalogUpdatePending:['ready','needs_review','applied'].includes(source.status));
      let source=null;
      while(!stopped&&!controller.signal.aborted&&job.status!=='paused'){
        lifecycle.assertAvailable();
        source??=await runtime.sourceOperation(getSession,job.id,'read');
        if(complete(source)){
          // The reviewed source continues as its own takeover job; the next
          // worker turn resolves the owner's takeover right once more.
          if(!applying&&!dating&&job.auto?.apply&&await promoteToApply(job,source,getSession))return;
          if(applying&&sourceArchive)await promoteRetained(source,null,job.archiveRequired===true);
          job.status='completed';job.password='';await store.save(job);await store.remove(job.id);jobs.delete(job.id);
          if(!dating)await settle(job,'completed');
          return;
        }
        // The takeover was already requested explicitly. Each table is then
        // reviewed right before it is taken over, instead of reviewing the
        // whole file once for a preview and a second time for the takeover.
        // A file that still needs a decision keeps its complete review first.
        if(!applying&&!dating&&job.auto?.apply&&source.complete&&source.status==='reviewing'&&source.storage!=='cash-compact-v1'
          &&source.activationEnabled&&!source.tables?.some(t=>t.run?.gates?.length)&&await promoteToApply(job,source,getSession))return;
        // Optional metadata backfills yield at a saved page when actual import
        // work arrives; they must not delay a newly requested data update.
        if(dating&&[...jobs.values()].some(other=>other.id!==job.id&&other.operation!=='content-date'&&ACTIVE.has(other.status)&&other.nextAt<=now()))break;
        if(!source.complete||!dating&&!(applying?['reviewing','ready','needs_review','applying','applied']:['reviewing']).includes(source.status))C.fail('IMPORT_STATE_CONFLICT',409);
        const result=await runtime.sourceOperation(getSession,job.id,dating?'content-date':applying?'apply':'review',{expectedRevision:source.revision});
        // The next operation rechecks rights and the expected revision. Reuse
        // its acknowledged progress, but reread the durable terminal state.
        // A retry/restart always begins with a fresh read as well.
        source=complete(result)?null:result;
        if(job.retries){job.retries=0;await store.save(job);}
        // Yield between bounded review transactions for ordinary GP requests.
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      if(job.status!=='paused'){job.status='queued';job.nextAt=now();}await store.save(job);
    }catch(error){
      const code=codeOf(error);job.error=code;
      if(job.status==='paused'){/* An explicit pause wins over the worker's abort. */}
      else if(stopped||code==='IMPORT_MAINTENANCE'){job.status='queued';job.nextAt=now()+2000;}
      else if(RETRYABLE.has(code)&&job.retries<retryDelays.length){job.status='retrying';job.nextAt=now()+retryDelays[job.retries++];}
      else job.status='failed';
      await store.save(job);onError(code);
      if(job.status==='failed'&&job.operation!=='content-date')await settle(job,'failed',code);
    }finally{if(buffer?.length)buffer.fill(0);job.password=job.phase==='reviewing'?'':job.password;current=null;controller=null;}
  }
  function tick(){
    if(stopped||pending||admitting||uploadHeld)return pending||Promise.resolve();
    pending=(async()=>{await init();await cleanExpired();
      if(sourceArchive&&!stopped)await lifecycle.run(()=>sourceArchive.maintenance());
      // Admission or shutdown may have arrived while the spool was opening.
      if(stopped||admitting||uploadHeld)return;
      // A batch keeps its dependency order: a later member waits while an
      // earlier one is still queued, working or waiting for its retry.
      const active=[...jobs.values()].filter(j=>ACTIVE.has(j.status));
      // The Trade file explains renumbered articles, so it is always read first.
      const readsTrade=active.some(other=>other.kind==='trade'&&other.phase==='reading');
      const waits=j=>j.phase==='reading'&&j.kind!=='trade'&&readsTrade
        ||j.batch&&active.some(other=>other!==j&&other.batch?.id===j.batch.id&&other.batch.order<j.batch.order);
      const job=active.filter(j=>j.nextAt<=now()&&!waits(j)&&!(j.phase==='reading'&&now()<seriesHoldUntil)).sort((a,b)=>Number(a.operation==='content-date')-Number(b.operation==='content-date')||a.nextAt-b.nextAt||a.created-b.created)[0];
      if(job)await execute(job);
    })().catch(e=>{try{onError(codeOf(e));}catch{}}).finally(()=>{pending=null;});return pending;
  }
  function start(){if(timer||stopped)return;timer=setInterval(()=>{void tick();},2000);timer.unref();void tick();}
  async function stop(){stopped=true;clearInterval(timer);controller?.abort();await pending;}
  const enqueueCashApply=(get,input)=>{C.exact(input,['sourceId','expectedRevision']);return enqueueApply(get,input.sourceId,{expectedRevision:input.expectedRevision},true);};
  return {enqueue,enqueueApply:(get,id,input)=>enqueueApply(get,id,input),enqueueBatch,enqueueCashApply,activateCashPublication,enqueueContentDate,deleteUpload,deleteSource,assertIdle,overlay,action,tick,start,stop,beginUpload};
}
module.exports={createDataImportJobs,RETRY_DELAYS,RETRYABLE,UPLOAD_SERIES_HOLD_MS};
