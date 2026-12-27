'use strict';
const C=require('../../data-import-contract'),H=require('../../tradefoto-history-profiles'),M=require('../../tradefoto-master-profiles');
const {projectionFor}=require('../../tradefoto-bestell/access');
const {loadManagedDataImportProtection}=require('../../data-import-managed-protection');
const {createImportHistoryService}=require('./import-history');
const {historyPage}=require('./history-page');
const {IMPORT_HISTORY_STATEMENTS:S}=require('../statements/import-history');
const {IMPORT_MASTER_STATEMENTS:MS}=require('../statements/import-master-data');
const {DATA_IMPORT_STATEMENTS:DS}=require('../statements/data-import');
const {createSalesMasterReader}=require('./sales-master-data');
const P=require('../../tradefoto-bestell/purchasing');
const Search=require('../../flexible-search');
const scopeIdDefault='grabenplaner-main';
const tables={purchasing:'BESTELLDETAILS',transfers:'BESTELLKORB'};
function createTradeInsightRuntime({access,vault,scopeId=scopeIdDefault,cashBackendFactory,today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())}){
 const simulationSnapshots=require('../../sales-bwl-simulation-data').createSalesBwlSimulationSnapshots();
 async function run(getSession,operation,input={},options={}){
  if(options.executor){require('../contract').assertPersistenceExecutor(options.executor);if(!operation.startsWith('bwl-actions-'))C.fail('IMPORT_SHAPE_INVALID');}
  let session=await getSession(options.executor);const authority=value=>operation.startsWith('bwl-actions-')?require('../../sales-bwl-actions-model').authority(value).identity:operation.startsWith('bwl-simulation-')?require('../../sales-bwl-simulation-model').authority(value).identity:C.canonical([value?.id||null,value?.employeeNumber||null,projectionFor(value),value?.permissions||[]]);
  const identity=authority(session),p=projectionFor(session);
  if(!p.read)C.fail('IMPORT_FORBIDDEN',403);
  const articleHistory=p.read&&require('../../sales-article-catalog-access').buildSalesArticleCatalogProjection(session).read;
  if(operation==='supplier-invoices'&&!p.supplierInvoices)C.fail('IMPORT_FORBIDDEN',403);
  if(operation==='article-history'&&!articleHistory)C.fail('IMPORT_FORBIDDEN',403);
  if(['orders','order-detail','article-orders'].includes(operation)&&!p.purchasing)C.fail('IMPORT_FORBIDDEN',403);
  const fresh=async executor=>{const current=await getSession(executor);if(identity!==authority(current))C.fail('IMPORT_FORBIDDEN',403);return current;};
  const protection=await loadManagedDataImportProtection({access,vault,create:false,executor:options.executor});
  try{
   if(!protection&&operation.startsWith('bwl-simulation-')){
    require('../../sales-bwl-simulation-model').authority(session);
    if(operation==='bwl-simulation-context'){C.exact(input,[]);await fresh();return require('../../sales-bwl-simulation-model').unavailableContext(session);}
    C.fail('BWL_SIMULATION_SOURCE_UNAVAILABLE',503);
   }
   if(!protection&&operation.startsWith('bwl-actions-'))C.fail('BWL_ACTIONS_SOURCE_UNAVAILABLE',503);
   if(!protection&&operation.startsWith('article-report-'))return operation==='article-report-context'?require('../../sales-article-report-data').emptyContext(session):require('../../sales-article-report-data').emptyResult();
   if(!protection&&['orders','order-detail','article-orders'].includes(operation)){if(input.cursor)C.fail('IMPORT_BESTELL_CURSOR',409);await fresh();return require('./trade-orders').unavailable();}
   if(!protection)return operation==='supplier-invoices'?{available:false,articles:[],article:null,rows:[],costs:p.supplierInvoiceCosts}:operation==='article-history'?{available:false,rows:[],scanned:0,next:null,sources:{currentImports:0,archiveImports:0}}:{available:false,projection:{...p,articleHistory},locations:[]};
   let sourceRevision;
   const execute=async tx=>{
    const epoch=await tx.queryOne(S.epoch,{scopeId}),reader=createSalesMasterReader({protection,scopeId,batch:require('./import-batch-support').supportsImportBatches(access)});
    const annotationEpoch=await tx.queryOne(require('../statements/trade-annotations').A.epoch,{scopeId});
    const cashState=await tx.queryOne(require('../statements/cash-publications').CASH_PUBLICATION_STATEMENTS.state,{scopeId});
    sourceRevision=protection.digest(['trade-insight-source',epoch,annotationEpoch,cashState?.revision||0]);
    if(options.sourceRevision&&options.sourceRevision!==sourceRevision)C.fail('IMPORT_HISTORY_ANALYSIS_CHANGED',409);
    const sourceCache=new Map(),runCache=new Map(),documentCache=new Map();
    const locationReferences=require('./import-master-data').createImportMasterReferenceReader({protection,authorize:()=>true});
    const locationPublications=require('./cash-publications').createCashPublications({access,protection,scopeId});
    let locationPublication;
    const location=require('./trade-location-reader').createTradeLocationResolver({
     readMaster:key=>locationReferences(tx,{scopeId,ownerId:String(session.employeeNumber),sourceInstance:'tradefoto-trade'},'FILIALEN',[key]),
     readCash:async key=>{locationPublication ||= locationPublications.active(tx);const publication=await locationPublication;return publication?locationPublications.reference(tx,publication.row.id,'FILIALEN',key):null;},
     readTarget:id=>tx.queryOne(MS.location,{id}),
    });
    async function source(table,instance='tradefoto-bestell'){
     const key=instance+':'+table;if(sourceCache.has(key))return sourceCache.get(key);
     const found=await require('./history-snapshot-source').latestHistorySource(tx,{scopeId,sourceInstance:instance,table,protection});
     if(found)runCache.set(found.id,found);
     sourceCache.set(key,found||null);return found||null;
    }
    async function visible(raw,filter=''){
     if(filter.startsWith('trade-source:'))return p.company&&p.unassigned&&String(raw??'').replace(/^0+(?=\d)/,'')===filter.slice(13).replace(/^0+(?=\d)/,'');
     const target=await location(raw);return (!filter||filter===target)&& (target?(p.company||p.locationIds.includes(target)):p.company&&p.unassigned&&!filter);
    }
    async function purchasingLocations(targets){
     // Receiving branches in the source include central and historical locations.
     // An inactive GP location still has historical purchasing data; an
     // unbound source is selectable only with the existing unassigned right.
     const result=new Map();
     const branches=await reader.list(tx,'FILIALEN',['FilialID','FName'],1000);
     for(const branch of branches){
      if(branch.FilialID==null||branch.FilialID===''||!await visible(branch.FilialID))continue;
      const sourceId=String(branch.FilialID),targetId=await location(sourceId),id=targetId||'trade-source:'+sourceId;
      const normalized=sourceId.replace(/^0+(?=\d)/,'');
      const name=branch.FName||({'0':'Zentrallager','3':'Großhandel','99':'United Camera Wien'})[normalized]||'Filiale';
      if(!result.has(id))result.set(id,{id,label:normalized+' · '+name,sourceId,locationId:targetId});
     }
     // Retain the existing selector for installations without an imported
     // branch dictionary, rather than inventing source-to-GP mappings.
     if(!branches.length)for(const l of targets)if(l.active&&(p.company||p.locationIds.includes(l.id)))result.set(l.id,{id:l.id,label:l.id+' · '+l.label});
     return [...result.values()];
    }
    function history(prefetched){return createImportHistoryService({access,executor:tx,protection,prefetched,getActor:()=>({scopeId,ownerId:String(session.employeeNumber)}),
     authorize:v=>['history.read','history.scope','history.reference'].includes(v.action)
      &&(!v.sourceInstance||v.sourceInstance==='tradefoto-lieferantenrechnungen'&&p.supplierInvoices&&['Rechnung_A','Rechnungsdetails_A'].includes(v.sourceTable)||['tradefoto-bestell','tradefoto-trade'].includes(v.sourceInstance)||v.sourceInstance==='tradefoto-weum'&&v.sourceTable==='WE'||v.sourceInstance==='tradefoto-inventur'&&['Inventur','Inventurdetails'].includes(v.sourceTable))
      &&v.dataClasses.every(c=>c==='internal_business'||c==='catalog_costs'&&(v.sourceInstance==='tradefoto-lieferantenrechnungen'?p.supplierInvoiceCosts:p.costs)||c==='customer_restricted'&&(p.customers||v.sourceTable==='BESTELLUNGEN'&&p.purchasing)||c==='restricted_finance'&&p.finance)});}
    async function document(record,prefetched,snapshot=prefetched?.snapshot||null){
     const revision=prefetched?.selectedRevisions?.get(record.id)??record.revision;
     const cacheKey=C.canonical([record.id,revision,snapshot]);if(documentCache.has(cacheKey))return documentCache.get(cacheKey);
     const value=await history(prefetched).detail(record.id,{revision,...(snapshot?{snapshot}:{})}),v=value.provenance;
     let run=runCache.get(v.runId);if(!run){
      const version=prefetched?.versions?.get(record.id+':'+revision)||await tx.queryOne(S.version,{recordId:record.id,revision});
      run=await tx.queryOne(DS.getRun,{scopeId,id:v.runId,ownerId:version.importedBy});runCache.set(v.runId,run);
     }
     // A verified publication can adopt a committed version while its producer
     // is still applying or reverting. The original run remains authenticated.
     const publishedMembership=!!snapshot&&value.snapshot?.runId===snapshot;
     if(!run||!publishedMembership&&!['applied','purged'].includes(run.status)&&!(run.status==='reverted'&&v.restoredFromRevision))C.fail('IMPORT_BESTELL_SOURCE_INCOMPLETE',409);
     const expected=protection.digest(['run',C.VERSION,{scopeId:run.scopeId,ownerId:run.ownerId},run.profileHash,run.manifest,run.attemptId]);
     if(expected!==run.id||run.manifest.sourceInstance!==v.sourceInstance||run.profileHash!==record.profileHash)C.fail('IMPORT_HISTORY_INTEGRITY');
     documentCache.set(cacheKey,value);return value;
    }
    const relatedHeaders=new Map(),packets=require('./trade-history-prefetch'),relatedPacket=packets.empty();
    const relatedIdentity=({table,key,instance='tradefoto-bestell'})=>H.historyIdentity(protection,{scopeId,sourceInstance:instance},'trade',table,key);
    async function prefetchByKeys(requests){
     const identities=[...new Set(requests.map(relatedIdentity))].filter(id=>!relatedHeaders.has(id));
     for(let offset=0;offset<identities.length;offset+=100){
      const part=identities.slice(offset,offset+100),records=await require('../../sales-article-reader-batch').prefetch(tx,S.find,part.map(identityHash=>({scopeId,identityHash})));
      part.forEach((id,i)=>relatedHeaders.set(id,records[i]||null));
      packets.merge(relatedPacket,await packets.prefetchHistory({tx,records:records.filter(Boolean)}));
     }
    }
    async function byKey(table,key,instance='tradefoto-bestell'){
     const identityHash=relatedIdentity({table,key,instance});
     if(!relatedHeaders.has(identityHash))relatedHeaders.set(identityHash,await tx.queryOne(S.find,{scopeId,identityHash}));
     const row=relatedHeaders.get(identityHash);
     if(!row)return null;if(row.sourceInstance!==instance||row.sourceTable!==table)C.fail('IMPORT_HISTORY_INTEGRITY');
     relatedPacket.records.set(row.id,row);return document(row,relatedPacket);
    }
    const env={access,tx,scopeId,session,p,protection,reader,source,location,visible,document,byKey,prefetchByKeys,epoch,sourceRevision,today,fresh,cashBackendFactory,simulationSnapshots};
    const {searchNumbers,storedArticleKey}=require('./trade-article-numbers');
    env.articleEan=await searchNumbers(tx,typeof input?.query==='string'?input.query:'');
    if(input?.articleNumber&&['movements','suggestions','supplier-invoices','device-history'].includes(operation))input={...input,articleNumber:await storedArticleKey(tx,input.articleNumber)};
    if(operation==='prices'&&input?.query)input={...input,query:await storedArticleKey(tx,input.query)};
    if(operation.startsWith('bwl-actions-'))return require('../../sales-bwl-actions-source-data').run(env,operation.slice(12),input);
    if(operation.startsWith('bwl-simulation-'))return require('../../sales-bwl-simulation-data').run(env,operation.slice(15),input);
    if(operation.startsWith('article-report-'))return require('../../sales-article-report-data').run(env,operation.slice(15),input);
    if(operation==='supplier-invoices')return require('./trade-supplier-invoices').supplierInvoices(env,input);
    if(operation==='article-history')return require('./trade-article-history').articleHistoryPage({...env,p:{...p,articleHistory}},input);
    if(operation==='movements')return require('./trade-movements').movementsPage(env,input);
    if(operation==='article-movements')return require('./trade-movements').articleMovementsPage(env,input);
    if(operation==='stocktakes')return require('./trade-stocktakes').stocktakesPage(env,input);
    if(operation==='article-orders')return require('./trade-article-orders').articleOrdersPage(env,input);
    if(operation==='orders')return require('./trade-orders').ordersPage(env,input);
    if(operation==='order-detail')return require('./trade-orders').orderDetail(env,input);
    if(operation==='suggestions')return require('./trade-suggestions').suggestionsPage({...env,annotationEpoch},input);
    if(operation==='context'){
     const rows=await tx.queryAll(MS.locationTargets,{after:'',query:'',limit:1000});
     const sources={};for(const name of Object.keys(tables))if(p.purchasing){const s=await source(tables[name]);sources[name]=s?{date:s.manifest.snapshotAt,rows:s.receivedCount}:null;}
     if(p.purchasing){const s=await source('WE','tradefoto-weum');sources.movements=s?{date:s.manifest.snapshotAt,rows:s.receivedCount}:null;}
     if(p.inventory){const s=await source('Inventur','tradefoto-inventur');sources.stocktakes=s?{date:s.manifest.snapshotAt,rows:s.receivedCount}:null;}
     return {available:true,projection:{...p,articleHistory},locations:rows.filter(l=>l.active&&(p.company||p.locationIds.includes(l.id))).map(l=>({id:l.id,label:l.label})),
      purchasingLocations:p.purchasing?await purchasingLocations(rows):[],sources,today:today()};
    }
    if(['inventory','stock-summary','prices','stock-metadata','stock-summary-metadata','classification','classification-save'].includes(operation)){
     env.annotationEpoch=annotationEpoch;
     return require('./trade-stock').stockOperation(env,operation,input);
    }
    if(['repairs','repair-detail','repair-save','customer-history','device-history'].includes(operation)){
     env.annotationEpoch=annotationEpoch;
     return require('./trade-customer-history').customerOperation(env,operation,input);
    }
    if(!tables[operation])C.fail('IMPORT_BESTELL_VIEW',422);
    if(!p.purchasing)C.fail('IMPORT_FORBIDDEN',403);
    C.exact(input,['query','locationId','supplier','dateFrom','dateTo','cursor']);
    const q={query:input.query||'',locationId:input.locationId||'',supplier:input.supplier||'',dateFrom:input.dateFrom||'',dateTo:input.dateTo||''};
    for(const key of ['query','supplier'])if(q[key])C.text(q[key],150);if(q.locationId)C.id(q.locationId);
    for(const key of ['dateFrom','dateTo'])if(q[key])require('../../sales-history-query').normalizeSalesHistoryQuery({sourceId:'x',dateFrom:q[key],dateTo:q[key]},{today:today(),projection:{read:true,company:true}});
    if(q.dateFrom&&q.dateTo&&q.dateFrom>q.dateTo)C.fail('IMPORT_HISTORY_DATE_RANGE');
    if(q.locationId&&!p.company&&!p.locationIds.includes(q.locationId))C.fail('IMPORT_FORBIDDEN',403);
    if(q.locationId.startsWith('trade-source:')&&(operation!=='purchasing'||!p.company||!p.unassigned))C.fail('IMPORT_FORBIDDEN',403);
    const table=tables[operation],active=await source(table);if(!active)return {available:false,rows:[],next:null};
    const signature=protection.digest([identity,operation,q,epoch,sourceRevision,active.id]),cursorContext=['trade-insights-cursor',scopeId,String(session.employeeNumber)];
    let after='';if(input.cursor){C.text(input.cursor,2400);let saved;try{saved=protection.open(input.cursor,cursorContext);}catch{C.fail('IMPORT_BESTELL_CURSOR',409);}
     if(saved.signature!==signature||saved.expires<Date.now())C.fail('IMPORT_BESTELL_CURSOR',409);after=C.id(saved.after);}
    // The trusted report worker scans larger bounded pages; browser requests keep
    // their small default and cannot supply this option in the query body.
    const pageSize=options.pageSize??50;
    if(!Number.isInteger(pageSize)||pageSize<1||pageSize>500)C.fail('IMPORT_SHAPE_INVALID');
    const prefetched=await historyPage(tx,{scopeId,sourceInstance:'tradefoto-bestell',source:'trade',sourceTable:table,after,limit:pageSize+1,
     snapshot:H.tableFor('trade',table).keys?null:active.manifest.fileSha256});
    const records=[...prefetched.records.values()],rows=[],diagnostics={locationMatches:0,periodMatches:0,missingHeaders:0,locations:[]};
    const observedLocations=new Set();
    if(operation==='purchasing'){
     const requests=[];for(const record of records.slice(0,pageSize)){const value=await document(record,prefetched);requests.push({table:'BESTELLUNGEN',key:[String(value.fields.BestellNr)]});}
     await prefetchByKeys(requests);
    }
    for(const record of records.slice(0,pageSize)){
     const value=await document(record,prefetched),f=value.fields;let row,rawLocation,date;
     if(operation==='purchasing'){
      const head=await byKey('BESTELLUNGEN',[String(f.BestellNr)]),h=head?.fields||{};rawLocation=h.LFilialID;date=h.Bestelldatum;
      if(!head)diagnostics.missingHeaders++;
      if(head&&await visible(rawLocation)){const target=await location(rawLocation);if(target&&!observedLocations.has(target)){observedLocations.add(target);diagnostics.locations.push(target);}}
      if(!await visible(rawLocation,q.locationId))continue;
      diagnostics.locationMatches++;
      row={id:value.id,orderNumber:f.BestellNr,articleNumber:f.EAN,label:f.BArtikelbezeichnung||'',supplier:h.Suchname||'',
       ordered:f.BMenge,deliveredCumulative:f.gMenge,...P.supplyState(f.BMenge??null,f.gMenge??null),receiptEventsAvailable:false};
     }else{
      rawLocation=f.Filiale;date=f.KDatum;if(!await visible(rawLocation,q.locationId))continue;
      const entry=P.branchRequest(f,new Map());
      row={id:value.id,articleNumber:entry.articleNumber,label:entry.label,quantity:entry.quantity,state:entry.state,sourceStatus:entry.sourceStatus,
       from:await visible(f.UmlagerungvonFil)?String(f.UmlagerungvonFil??''):'',processedAt:entry.processedAt,physicalReceiptConfirmed:false};
     }
     const day=String(date||'').slice(0,10);if(q.dateFrom&&(!day||day<q.dateFrom)||q.dateTo&&(!day||day>q.dateTo))continue;
     if(operation==='purchasing')diagnostics.periodMatches++;
     if(!Search.matches([row.articleNumber,env.articleEan(row.articleNumber),row.label,row.orderNumber],q.query)||!Search.matches([row.supplier],q.supplier))continue;
     rows.push({...row,date:date||null,sourceLocation:String(rawLocation??''),locationId:await location(rawLocation),sourceDate:value.provenance.snapshotAt});
    }
    const last=records.slice(0,pageSize).at(-1),next=records.length>pageSize?protection.seal({signature,after:last.id,expires:Date.now()+900000},cursorContext):null;
    return {available:true,rows,next,scanned:Math.min(pageSize,records.length),sourceDate:active.manifest.snapshotAt,scope:'page',...(operation==='purchasing'?{diagnostics}:{}),
     note:operation==='purchasing'?'Kumulierte Liefermengen je Artikel; keine Liste aktuell offener Aufträge und kein Wareneingangsjournal.':'Vermerkte Filialanforderungen und Umlagerungen; kein bestätigter physischer Wareneingang.'};
   };
   const result=options.executor?await execute(options.executor):await access.transaction(execute,{isolation:'serializable',readOnly:!operation.endsWith('-save')});
   session=await getSession(options.executor);if(identity!==authority(session))C.fail('IMPORT_FORBIDDEN',403);
   return operation.startsWith('bwl-simulation-')||operation.startsWith('bwl-actions-')?result:{...result,sourceRevision};
  }finally{protection?.destroy();}
 }
 return {run};
}
module.exports={createTradeInsightRuntime};
