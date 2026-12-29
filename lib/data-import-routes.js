"use strict";
const express=require('express');
const C=require('./data-import-contract');
const {buildDataImportProjection,DATA_IMPORT_PERMISSIONS:P}=require('./data-import-access');
const {MAX_BYTES}=require('./tradefoto-full-import-source');
const {decodeImportFileName}=require('./data-import-file-name');
const {SOURCE_KINDS,SOURCE_CATALOG}=require('./data-import-source-catalog');
const { buildCompletion } = require('./data-import-completion');
const { formats: reportFormats } = require('./data-import-completion-format');
const UploadTimeout=require('./data-import-upload-timeout');
const UPLOAD_PREFERENCE_KEY='data_import_upload_timeout_v1';
function registerDataImportRoutes(app,{runtime,jobs=null,mappings=null,cashPublications=null,preferences=null,requireSession,refreshSession,assertCsrf,
  lifecycle=require('./data-import-lifecycle').createDataImportLifecycle(),onBackgroundError=code=>console.warn('Datenbankimport unterbrochen:',code)}) {
  let uploading=false;
  const headers=response=>response.set({'Cache-Control':'private, no-store',Pragma:'no-cache','X-Content-Type-Options':'nosniff'});
  function failure(response,error) {
    if(response.headersSent) return;
    const status=Number.isInteger(error?.status)&&error.status>=400&&error.status<=599?error.status:500;
    const code=/^(IMPORT_|PORTAL_)[A-Z0-9_]{1,80}$/.test(error?.code||'')?error.code:'IMPORT_OPERATION_FAILED';
    const messages={IMPORT_NOT_ACTIVATED:'Die produktive Übernahme ist noch nicht freigegeben.',
      IMPORT_COMPLETION_REPORT_UNAVAILABLE:'Der Abschlussbericht ist nach einer bestätigten Übernahme verfügbar.',
      IMPORT_MAINTENANCE:'Eine Serverwartung wird vorbereitet. Bitte den Import danach fortsetzen; gespeicherter Fortschritt bleibt erhalten.',
      IMPORT_JOB_QUEUE_FULL:'Die Importwarteschlange ist voll. Bitte einen laufenden Auftrag abwarten.',
      IMPORT_JOB_SPACE_REQUIRED:'Für die geschützte Upload-Zwischenspeicherung ist nicht genug freier Speicher vorhanden.',
      IMPORT_JOB_EXPIRED:'Die befristete Upload-Datei wurde entfernt. Bitte denselben Dateistand erneut auswählen.',
      IMPORT_JOB_FILE_DELETED:'Die Access-Datei wurde gelöscht. Zum Fortsetzen dieselbe Datei erneut hochladen; die GP-Daten sind erhalten.',
      IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED:'Die für diesen Auftrag hinterlegte Wiederherstellungsdatei fehlt. Bitte dieselbe Access-Datei erneut hochladen und danach „Übernehmen“ wählen. Die bereits eingelesenen GP-Daten bleiben erhalten.',
      IMPORT_SOURCE_ARCHIVE_FULL:'Die Ablage für noch nicht übernommene Access-Dateien ist voll. Bitte einen nicht benötigten Import endgültig löschen oder einen geprüften Import übernehmen.',
      IMPORT_SOURCE_ARCHIVE_INVALID:'Die gespeicherte Wiederherstellungsdatei konnte nicht geprüft werden. Bitte die Verwaltung verständigen. Die bereits bestätigten GP-Daten bleiben erhalten.',
      IMPORT_SOURCE_ARCHIVE_NOT_APPLIED:'Die Wiederherstellungsdatei kann erst nach vollständig bestätigter Übernahme freigegeben werden. Bitte den Status aktualisieren.',
      IMPORT_VAULT_UNAVAILABLE:'Die geschützte Schlüsselverwaltung ist nicht verfügbar. Bestehende Schlüssel werden nicht ersetzt.',
      IMPORT_SOURCE_BUSY:'Ein Import arbeitet bereits. Bitte den Fortschritt abwarten.',
      IMPORT_UPLOAD_TIMEOUT_INVALID:'Bitte eine ganze Zahl zwischen 1 und 120 Minuten für das Upload-Zeitlimit eingeben.',
      IMPORT_UPLOAD_TIMEOUT:'Das Upload-Zeitlimit wurde erreicht. Bitte mehr Minuten einstellen und die Datei erneut hochladen. Bereits übernommene Daten bleiben erhalten.',
      IMPORT_SOURCE_INCOMPLETE:'Bitte dieselbe Quelldatei erneut auswählen, um die Bereitstellung fortzusetzen.',
      IMPORT_SOURCE_UNSUPPORTED:'Für diese Datenbank ist derzeit kein Import angebunden. Bitte eine unterstützte Datenquelle auswählen.',
      IMPORT_SOURCE_FILE_KIND_MISMATCH:'Die Datei gehört zu einer anderen Datenquelle. Bitte die passende Datei für die ausgewählte Datenquelle verwenden.',
      IMPORT_SOURCE_TABLE_MISSING:'Die Datei enthält nicht alle Tabellen der ausgewählten Datenquelle. Bitte Dateiauswahl und Export prüfen.',
      IMPORT_SOURCE_SCHEMA_CHANGED:'Die Tabellenstruktur hat sich geändert. Der Import bleibt zur Prüfung gesperrt.',
      IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED:'Diese Datei führt Artikel unter Nummern, die GP noch nicht zuordnen kann. Zum Schutz von Artikelkatalog und Historie wurde nichts eingelesen. Bitte zuerst Trade_Daten.accdb vom selben Tag hochladen und danach diese Datei erneut einlesen.',
      IMPORT_SOURCE_ROW_COUNT_MISMATCH:'Quellzähler und lesbare Zeilen stimmen nicht überein. Die Abweichung benötigt einen unabhängig bestätigten Nachweis für genau diesen Dateistand.',
      IMPORT_TOLERANCE_UNAVAILABLE:'Für mindestens eine Zählerabweichung fehlt ein gültiger Nachweis für genau diesen Dateistand. Echte Datenfehler bleiben gesperrt.',
      IMPORT_INVENTORY_HEAD_INVALID:'Ein Inventurkopf ist mehrfach vorhanden oder ohne eindeutigen Schlüssel. Bitte die Quelle prüfen.',
      IMPORT_INVENTORY_HEAD_MISSING:'Eine Inventurposition hat keinen passenden Inventurkopf. Bitte die Quelle prüfen.',
      IMPORT_SOURCE_TABLE_UNCLASSIFIED:'Die Datei enthält bisher nicht eingeordnete Tabellen. Vor einer Übernahme muss die Datenquelle geprüft werden.',
      IMPORT_SOURCE_FORMAT_INVALID:'Bitte eine unterstützte, unkomprimierte Access-Datenbankdatei auswählen.',
      IMPORT_SOURCE_FILENAME_INVALID:'Bitte eine ACCDB-Datei mit einem gültigen Dateinamen auswählen.',
      IMPORT_SOURCE_ROWS_LIMIT:'Die Datei überschreitet die Grenze von zwei Millionen Quellzeilen.',
      IMPORT_CUSTOMER_TYPE_REVIEW_REQUIRED:'Bitte Privat oder Gewerblich bewusst auswählen.',
      IMPORT_CUSTOMER_MATCH_CONFIRMATION_REQUIRED:'Für diese Kundennummer besteht bereits eine CRM-Karte. Bitte die Verbindung ausdrücklich bestätigen.',
      IMPORT_MANUAL_FIELD_CONFLICT:'Ein Quellfeld und die CRM-Karte wurden unabhängig geändert. Die manuelle Änderung bleibt erhalten; bitte den Konflikt gezielt prüfen.',
      IMPORT_CUSTOMER_UNASSIGNED_ZERO:'Kundennummer 0 bleibt nicht zugeordnet; daraus wird keine Kundenkarte angelegt.',
      IMPORT_EMPLOYEE_UNASSIGNED_ZERO:'Verkäufernummer 0 bleibt nicht zugeordnet.',
      IMPORT_ARTICLE_SOURCE_LINK_REQUIRED:'Zuerst muss die geprüfte Quellbindung im zentralen Artikelstamm bestehen.',
      IMPORT_ARTICLE_CATALOG_FORBIDDEN:'Für die vollständige Stammdatenaktualisierung ist zusätzlich das Recht zum Artikelimport erforderlich.',
      IMPORT_ARTICLE_CATALOG_DATE:'Der Artikelstamm enthält keinen verlässlichen Änderungszeitpunkt. Der GP-Artikelkatalog wurde nicht überschrieben.',
      IMPORT_ARTICLE_CATALOG_RELATION:'Die Zweit-EAN-Tabelle enthält Artikelbezüge, die im Artikelstamm fehlen. Bitte die Exportdatei prüfen.',
      IMPORT_ARTICLE_CATALOG_LIMIT:'Der Artikelstamm überschreitet das unterstützte Arbeitsbudget. Die eingelesenen Daten bleiben erhalten.',
      IMPORT_MAPPING_INACTIVE_TARGET:'Für ein inaktives GP-Ziel muss die historische Zuordnung ausdrücklich ausgewählt werden.',
      IMPORT_PREVIEW_CHANGED:'Der Quell- oder Zielstand wurde verändert. Bitte die Zuordnung erneut prüfen.',
      IMPORT_SOURCE_SUPERSEDED:'Inzwischen wurde eine andere Datei dieser Datenbank eingelesen oder übernommen, oder der letzte Import wurde zurückgenommen. Bitte diese Datei bei Bedarf erneut hochladen.',
      IMPORT_TAKEOVER_UNFINISHED:'Eine Übernahme oder Rücknahme dieser Datenbank ist noch nicht abgeschlossen. Bitte zuerst dort fortsetzen; danach die Datei erneut hochladen.',
      IMPORT_UNDO_UNAVAILABLE:'Für diesen Import ist keine Rücknahme möglich. Es gibt keinen früheren Stand, der wieder gezeigt werden könnte.',
      IMPORT_UNDO_DEPENDENCIES:'Abhängige Vorgänge verhindern die Rücknahme. Die bestehende Zuordnung bleibt erhalten.',
      IMPORT_UNDO_MANUAL_CHANGE:'Die CRM-Karte wurde inzwischen manuell geändert. Sie wird nicht überschrieben.',
      IMPORT_CRM_NAME_REQUIRED:'Bitte fehlende Kundennamen beziehungsweise den Firmennamen ausdrücklich ergänzen.',
      IMPORT_CRM_EMAIL_INVALID:'Bitte die E-Mail-Adresse für die CRM-Karte prüfen. Der Originalwert bleibt im Quellarchiv erhalten.',
      IMPORT_CRM_VAT_ID_INVALID:'Bitte die UID für die CRM-Karte prüfen. Der Originalwert bleibt im Quellarchiv erhalten.',
      IMPORT_DECISION_GATE:'Offene Quellenprüfungen verhindern die Übernahme.',
      IMPORT_BATCH_INVALID:'Bitte ein bis sechs verschiedene Datenquellen für die gemeinsame Übernahme auswählen.',
      IMPORT_REVISION_CONFLICT:'Der Import wurde inzwischen fortgesetzt. Bitte den Stand aktualisieren.'};
    messages.IMPORT_DELETE_ALREADY_APPLIED='Diese Quelle wurde bereits ganz oder teilweise übernommen oder als Kassenstand freigegeben. Sie kann hier nicht gelöscht werden.';
    messages.IMPORT_DELETE_IN_PROGRESS='Diese Quelle wird endgültig gelöscht. Bitte die Löschung fortsetzen.';
    messages.IMPORT_RETRY_LATER='Die Datenbank ist vorübergehend ausgelastet. Der gespeicherte Stand bleibt erhalten; der Hintergrundauftrag versucht es automatisch erneut.';
    Object.assign(messages, {
      IMPORT_MAPPING_LOCATION_REQUIRED:'Bitte mindestens eine Kassenfiliale ausdrücklich einem GP-Standort zuordnen.',
      IMPORT_MAPPING_SOURCE_UNAVAILABLE:'Diese Quellnummer ist in dem geprüften Kassenstand nicht vorhanden.',
      IMPORT_MAPPING_DUPLICATE:'Bitte jede Quellnummer nur einmal zuordnen.',
      IMPORT_MAPPING_TARGET_MISSING:'Das ausgewählte GP-Ziel fehlt oder die bestätigte Artikelbindung passt nicht.',
      IMPORT_SALES_POLICY_UNTRUSTED:'Für diesen Dateistand sind noch keine bestätigten Kassenregeln hinterlegt.',
      IMPORT_UNDO_UNAVAILABLE:'Es ist noch kein vorheriger Kassenstand für die Rückkehr vorhanden.'
    });
    headers(response);response.status(status).json({code,error:messages[code]||(status===401||status===403?'Eine persönliche Anmeldung mit dem erforderlichen Gesamtimportrecht ist notwendig.':'Der Import konnte nicht sicher ausgeführt werden. Der bisherige Prüfstand bleibt erhalten.')});
  }
  function sessionGetter(request,permission=P.READ) {
    const original=requireSession(request,permission);
    if(!buildDataImportProjection(original).read) C.fail('IMPORT_FORBIDDEN',403);
    const owner=String(original.employeeNumber), account=original.accountId;
    return async()=> {
      const current=await refreshSession(request);
      if(!current || String(current.employeeNumber)!==owner || current.accountId!==account) C.fail('IMPORT_FORBIDDEN',403);
      return current;
    };
  }
  const route=(work, respond=(response,value)=>response.json(value))=>async(request,response)=> {
    headers(response);
    try {
      const getSession=sessionGetter(request);
      if(request.method!=='GET') assertCsrf(request);
      respond(response,await (request.method!=='GET'?lifecycle.run(()=>work(request,getSession)):work(request,getSession)));
    }catch(error){failure(response,error);}
  };
  async function cashStatus(get, items, detail = false) {
    if (!cashPublications || !items.some(s => s.storage === 'cash-compact-v1')) return items;
    const reportSource = detail && items[0]?.storage === 'cash-compact-v1' && items[0]?.complete && !items[0]?.active;
    const status = await cashPublications.operation(get, 'status', reportSource ? { sourceId: items[0].id } : {});
    return items.map(source => source.storage === 'cash-compact-v1' ? { ...source,
      cashPublication: { active: source.id === status.sourceId, revision: status.revision, available: status.available,
        ...(reportSource ? { reportAvailable: !!status.completion } : {}) } } : source);
  }
  function uploadPolicy(minutes) { return {minutes,minMinutes:UploadTimeout.MIN_UPLOAD_TIMEOUT_MINUTES,maxMinutes:UploadTimeout.MAX_UPLOAD_TIMEOUT_MINUTES}; }
  async function readUploadPolicy(get) {
    const current=await get();
    const stored=await preferences?.get(current.employeeNumber,UPLOAD_PREFERENCE_KEY);
    let minutes=UploadTimeout.DEFAULT_UPLOAD_TIMEOUT_MINUTES;
    if(stored?.value) try{minutes=UploadTimeout.validateUploadTimeoutMinutes(JSON.parse(stored.value).uploadTimeoutMinutes);}catch{/* Older or invalid preferences use the finite default. */}
    return uploadPolicy(minutes);
  }
  app.get('/api/data-import/context',route(async(_r,get)=>{
    const context=await runtime.context(get);
    return {...context,uploadPolicy:await readUploadPolicy(get),backgroundEnabled:!!jobs,batchEnabled:!!jobs?.enqueueBatch,
      ...(jobs&&context.available?{message:'Datei hochladen. Einlesen und Prüfung laufen anschließend automatisch am Server; danach bewusst übernehmen.'}:{})};
  }));
  app.put('/api/data-import/preferences',route(async(r,get)=>{
    const current=await get();
    if(!buildDataImportProjection(current).prepare) C.fail('IMPORT_FORBIDDEN',403);
    const minutes=UploadTimeout.validateUploadTimeoutMinutes(r.body?.uploadTimeoutMinutes);
    if(!preferences) C.fail('IMPORT_OPERATION_FAILED',503);
    await preferences.upsert(current.employeeNumber,UPLOAD_PREFERENCE_KEY,JSON.stringify({uploadTimeoutMinutes:minutes}));
    return {uploadPolicy:uploadPolicy(minutes)};
  }));
  if(cashPublications) for(const action of ['apply','context','references','preview','activate','rollback-preview','rollback'])
    app.post(`/api/data-import/cash/${action}`,route((r,get)=>{
      if(jobs&&['apply','activate'].includes(action)){
        const method=action==='apply'?'enqueueCashApply':'activateCashPublication';
        if(typeof jobs[method]!=='function')C.fail('IMPORT_COMPOSITION_INVALID',503);
        return jobs[method](get,r.body||{});
      }
      return cashPublications.operation(get,action,r.body||{});
    }));
  if(mappings) {
    app.get('/api/data-import/mappings/context',route((_r,get)=>mappings.operation(get,'context')));
    for(const action of ['search','targets','preview','apply','undo']) app.post(`/api/data-import/mappings/${action}`,route((r,get)=>mappings.operation(get,action,r.body||{})));
  }
  app.post('/api/data-import/sources/search',route(async(r,get)=>{
    const result=await runtime.list(get,r.body||{});
    if(jobs?.enqueueContentDate&&buildDataImportProjection(await get()).prepare) {
      for(const candidate of result.items.filter(s=>s.complete&&!s.active&&s.status!=='deleting'&&s.contentDate?.status!=='complete')) {
        try{if(await jobs.enqueueContentDate(get,candidate.id))break;}catch(error){if(error.code!=='IMPORT_JOB_QUEUE_FULL')throw error;break;}
      }
    }
    const items=await cashStatus(get,result.items);
    return {...result,items:jobs?await Promise.all(items.map(s=>jobs.overlay(s))):items};
  }));
  app.get('/api/data-import/overview',route(async(_r,get)=>{
    const result=await runtime.overview(get);
    const items=await cashStatus(get,result.items);
    return {...result,items:jobs?await Promise.all(items.map(s=>jobs.overlay(s))):items};
  }));
  app.get('/api/data-import/sources/:id',route(async(r,get)=>{const [source]=await cashStatus(get,[await runtime.sourceOperation(get,r.params.id,'read')],true);return jobs?jobs.overlay(source):source;}));
  app.get('/api/data-import/sources/:id/completion-report/:extension',route(async(r,get)=>{
    const { id, extension } = r.params;
    if (!Object.hasOwn(reportFormats, extension)) C.fail('IMPORT_ACTION_INVALID',404);
    const source = await runtime.sourceOperation(get,id,'read');
    let previous, cash;
    if (source.storage === 'cash-compact-v1') {
      const state = await cashPublications?.operation(get,'status',{sourceId:id});
      cash = state?.completion;
      if (!cash) C.fail('IMPORT_COMPLETION_REPORT_UNAVAILABLE',409);
      if (cash.previous) {
        try { previous = await runtime.sourceOperation(get,cash.previous.sourceId,'read'); }
        catch (error) { if (error.code !== 'IMPORT_SOURCE_NOT_FOUND') throw error; }
      }
    } else {
      previous = await runtime.previousCompletion(get,source);
    }
    const report = buildCompletion(source,previous,cash,cash?.previous);
    if (!report) C.fail('IMPORT_COMPLETION_REPORT_UNAVAILABLE',409);
    const format = reportFormats[extension];
    const body = await format.render(report);
    if (!buildDataImportProjection(await get()).read) C.fail('IMPORT_FORBIDDEN',403);
    const day = report.finishedAt?.slice(0,10) || 'historisch';
    return { body, type: format.type, filename: 'GP-Importabschluss-' + report.kind + '-' + day + '.' + extension };
  },(response,{ body, type, filename })=>{
    response.attachment(filename).set('Content-Type',type).send(body);
  }));
  if(jobs)for(const action of ['pause','retry'])app.post(`/api/data-import/sources/:id/${action}`,route((r,get)=>jobs.action(get,r.params.id,action)));
  if(jobs)app.post('/api/data-import/sources/:id/apply-background',route((r,get)=>jobs.enqueueApply(get,r.params.id,r.body||{})));
  // One explicit takeover decision for several uploaded sources.
  if(jobs?.enqueueBatch)app.post('/api/data-import/batch',route((r,get)=>jobs.enqueueBatch(get,r.body||{})));
  if(jobs)app.post('/api/data-import/sources/:id/delete-upload',route((r,get)=>jobs.deleteUpload(get,r.params.id,r.body||{})));
  for(const action of ['delete-preview','delete'])app.post(`/api/data-import/sources/:id/${action}`,route((r,get)=>jobs
    ?jobs.deleteSource(get,r.params.id,r.body||{},action==='delete-preview')
    :runtime.sourceOperation(get,r.params.id,action,r.body||{})));
  for(const action of ['review','apply','approve-counts','undo','events','rows','issues','undo-preview']) {
    app.post(`/api/data-import/sources/:id/${action}`,route(async(r,get)=>{
      if(jobs&&['review','apply','approve-counts','undo'].includes(action))await jobs.assertIdle(r.params.id);
      // Older clients still use /apply. Keep the same protected source archive
      // admission and durable worker as the current /apply-background route.
      if(jobs&&action==='apply'){
        if(typeof jobs.enqueueApply!=='function')C.fail('IMPORT_COMPOSITION_INVALID',503);
        return jobs.enqueueApply(get,r.params.id,r.body||{});
      }
      return runtime.sourceOperation(get,r.params.id,action,r.body||{});
    }));
  }
  app.post('/api/data-import/upload/:kind',async(request,response)=> {
    headers(response);
    let admitted=false,password='',releaseUpload;
    try {
      const encoded=String(request.headers['x-import-password']||'');delete request.headers['x-import-password'];
      for(let i=0;i<(request.rawHeaders||[]).length-1;i+=2) if(request.rawHeaders[i].toLowerCase()==='x-import-password') request.rawHeaders[i+1]='';
      const getSession=sessionGetter(request,P.PREPARE);assertCsrf(request);
      if(!buildDataImportProjection(await getSession()).prepare) C.fail('IMPORT_FORBIDDEN',403);
      if(!SOURCE_KINDS.includes(request.params.kind)) C.fail('IMPORT_SOURCE_KIND_INVALID');
      const fileName=decodeImportFileName(request.headers['x-import-file-name']);
      const namedSource=fileName&&SOURCE_CATALOG.find(source=>source.fileName.toLowerCase()===fileName.toLowerCase());
      if(namedSource&&!namedSource.available) C.fail('IMPORT_SOURCE_UNSUPPORTED');
      if(namedSource&&namedSource.kind!==request.params.kind) C.fail('IMPORT_SOURCE_FILE_KIND_MISMATCH');
      if(!(await runtime.context(getSession)).available) C.fail('IMPORT_VAULT_UNAVAILABLE',503);
      lifecycle.assertAvailable();
      if(uploading) C.fail('IMPORT_SOURCE_BUSY',409);
      if(request.headers['content-type']?.split(';')[0].trim()!=='application/octet-stream' || request.headers['content-encoding']) C.fail('IMPORT_SOURCE_FORMAT_INVALID');
      const length=Number(request.headers['content-length']);
      if(!Number.isSafeInteger(length)||length<4096||length>MAX_BYTES) C.fail('IMPORT_SOURCE_SIZE_INVALID',413);
      // Keep the password out of both header representations before parsing
      // errors or request logging. Recovery retention seals it in the archive.
      const secretBytes=Buffer.from(encoded,'base64');
      try {if(secretBytes.toString('base64')!==encoded) C.fail('IMPORT_SOURCE_PASSWORD_INVALID');password=secretBytes.toString('utf8');}
      finally {secretBytes.fill(0);}
      if(Buffer.byteLength(password)>256) C.fail('IMPORT_SOURCE_PASSWORD_INVALID');
      const policy=await readUploadPolicy(getSession);
      if(!buildDataImportProjection(await getSession()).prepare) C.fail('IMPORT_FORBIDDEN',403);
      if(uploading) C.fail('IMPORT_SOURCE_BUSY',409);
      UploadTimeout.armUploadRequest(request,response,policy.minutes);
      releaseUpload=jobs?.beginUpload({moreFiles:request.headers['x-import-more-files']==='1'});
      uploading=true;admitted=true;
      await lifecycle.run(async signal=>{
      await new Promise((resolve,reject)=>{
        const abort=()=>{reject(new C.DataImportError('IMPORT_MAINTENANCE',503));request.destroy();};
        signal.addEventListener('abort',abort,{once:true});
        if(signal.aborted){abort();return;}
        express.raw({type:()=>true,limit:MAX_BYTES,inflate:false})(request,response,error=>{
          signal.removeEventListener('abort',abort);
          error?reject(new C.DataImportError(response.statusCode===408?'IMPORT_UPLOAD_TIMEOUT':'IMPORT_SOURCE_SIZE_INVALID',response.statusCode===408?408:413)):resolve();
        });
      });
      // A 202 permits progress queries without a long-lived proxy response.
      // The promise remains observed; runtime persists sanitized read failures.
      if(jobs){
        const source=await jobs.enqueue(getSession,{buffer:request.body,kind:request.params.kind,fileName,password,signal});
        response.status(202).json({id:source.id,status:source.status,background:source.background});
      }else await runtime.upload(getSession,{buffer:request.body,kind:request.params.kind,fileName,password,
        onStarted:source=>response.status(202).json({id:source.id,status:source.status})});
      });
    }catch(error){
      if(response.headersSent)try{onBackgroundError(/^IMPORT_[A-Z0-9_]{1,80}$/.test(error?.code||'')?error.code:'IMPORT_OPERATION_FAILED');}catch{/* Logging must not prevent cleanup. */}
      failure(response,error);
    }
    finally{password='';if(Buffer.isBuffer(request.body)&&request.body.length)request.body.fill(0);releaseUpload?.();if(admitted)uploading=false;}
  });
  return Object.freeze({stop:async()=>{await Promise.all([lifecycle.stop(),runtime.stop?.()]);}});
}
module.exports={registerDataImportRoutes};
