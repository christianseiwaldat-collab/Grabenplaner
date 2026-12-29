'use strict';
const C=require('../../data-import-contract'),M=require('../../tradefoto-master-profiles');
const {IMPORT_MASTER_STATEMENTS:MS}=require('../statements/import-master-data');
const {ARTICLE_SOURCE_STATE}=require('../statements/trade-insights');
const {createSalesMasterReader}=require('./sales-master-data'),{createTradeHistory}=require('./trade-history'),{plainTrade}=require('./access-masters');
const {resolveArticleReference}=require('../../trade-article-reference'),Search=require('../../flexible-search');
const ARCHIVE='ARTIKEL_STAMMGelöscht',CURRENT='ARTIKEL_STAMM',FIELDS=['EAN','Artikelbezeichnung','Sortiment','Anlagedatum'];
function createTradeArticleReader({access,tx,protection,scopeId,ownerId}){
 const master=createSalesMasterReader({protection,scopeId}),cache=new Map(),headers=new Map(),decoded=new Map();let statePromise;
 const history=createTradeHistory({access,tx,protection,scopeId,ownerId,reads:(table,dataClass)=>dataClass===null?table===ARCHIVE:dataClass==='internal_business'});
 const state=()=>statePromise||=(async()=>{
  const plain=await plainTrade(access,tx);
  if(plain){const archive=await history.state(ARCHIVE);return {pending:archive.pending,currentImports:1,archiveImports:archive.imports,revision:plain.revision+archive.revision};}
  const hash=M.profileFor(CURRENT).fingerprint,current=await tx.queryOne(ARTICLE_SOURCE_STATE,{scopeId,currentHash:hash,archiveHash:hash}),archive=await history.state(ARCHIVE);
  return {pending:current.pending+archive.pending,currentImports:current.currentImports,archiveImports:archive.imports,revision:current.revision+archive.revision};
 })();
 async function current(record){
  if(!record)return null;const key='current:'+record.id+':'+record.revision;if(decoded.has(key))return decoded.get(key);
  const f=await master.projectedRecord(tx,record,FIELDS);
  if(record.sourceTable!==CURRENT)C.fail('IMPORT_MASTER_INTEGRITY');
  const result={articleNumber:f.EAN,label:f.Artikelbezeichnung||'',group:f.Sortiment,origin:'current',source:'Trade_Daten.accdb',recordId:record.id,revision:record.revision,createdAt:f.Anlagedatum,deletedAt:null,importedAt:record.updatedAt,snapshotAt:null};decoded.set(key,result);return result;
 }
 async function archived(record){
  if(!record)return null;
  const key='archive:'+record.id+':'+record.revision;if(decoded.has(key))return decoded.get(key);
  const d=await history.document(record),f=d.fields,p=d.provenance;
  const result={articleNumber:f.EAN,label:f.Artikelbezeichnung||'',group:f.Sortiment,origin:'archive',source:'WEUM.accdb · Artikelarchiv',recordId:d.id,revision:d.revision,createdAt:f.Anlagedatum,deletedAt:f.Löschdatum,importedAt:p.importedAt,snapshotAt:p.snapshotAt};decoded.set(key,result);return result;
 }
 async function candidates(key){
  if(cache.has(key))return cache.get(key);
  const saved=headers.get(key);
  const a=saved?saved.current:await tx.queryOne(MS.find,{scopeId,identityHash:M.masterIdentity(protection,{scopeId,sourceInstance:'tradefoto-trade'},CURRENT,[key])});
  const b=saved?saved.archive:(await history.find(ARCHIVE,[[key]]))[0];
  const rows=[await current(a),await archived(b)].filter(Boolean);cache.set(key,rows);return rows;
 }
 return {state,current,archived,archive:page=>history.page(ARCHIVE,page),async prefetch(values){
  const keys=[...new Set(values.filter(v=>v!==null&&v!==undefined).map(String))].filter(k=>k&&k.length<=120&&!headers.has(k));
  if(!keys.length||(await state()).pending)return;
  const B=require('../../sales-article-reader-batch');
  for(let offset=0;offset<keys.length;offset+=100){
   const part=keys.slice(offset,offset+100);
   const currentRows=await B.prefetch(tx,MS.find,part.map(key=>({scopeId,identityHash:M.masterIdentity(protection,{scopeId,sourceInstance:'tradefoto-trade'},CURRENT,[key])})));
   const archiveRows=await history.find(ARCHIVE,part.map(key=>[key]));
   await B.prefetch(tx,MS.segments,currentRows.filter(Boolean).map(r=>({recordId:r.id})));
   part.forEach((key,i)=>headers.set(key,{current:currentRows[i],archive:archiveRows[i]}));
  }
 },async resolve(value,businessDate=null){
  const key=value==null?'':String(value);if(!key||key.length>120)return {articleNumber:key,status:'missing',label:null,candidates:[],businessDate};
  // Exact source keys only. Leading zeroes, case and punctuation are not identity aliases.
  if((await state()).pending)return {articleNumber:key,status:'source_pending',label:null,candidates:[],businessDate};
  return resolveArticleReference(key,await candidates(key),{businessDate});
 }};
}
async function articleHistoryPage(env,input){
 const {access,tx,protection,scopeId,session,epoch,p}=env;
 if(!p.articleHistory)C.fail('IMPORT_FORBIDDEN',403);
 C.exact(input,['query','status','searchMode','cursor']);const q={query:input.query||'',status:input.status||'archived',searchMode:input.searchMode||'text'};
 if(!['text','exact'].includes(q.searchMode))C.fail('IMPORT_SHAPE_INVALID');if(q.searchMode==='exact')C.text(q.query,120);
 if(q.query)C.text(q.query,150);if(!['all','current','archived','ambiguous'].includes(q.status))C.fail('IMPORT_SHAPE_INVALID');
 const reader=createTradeArticleReader({access,tx,protection,scopeId,ownerId:String(session.employeeNumber)}),sources=await reader.state();
 if(sources.pending)C.fail('IMPORT_BESTELL_SOURCE_INCOMPLETE',409);
 if(q.searchMode==='exact'){
  if(input.cursor)C.fail('IMPORT_BESTELL_CURSOR',409);
  const resolved=await reader.resolve(q.query),candidate=resolved.candidates.find(c=>c.origin===(q.status==='current'?'current':'archive'))||(['all','ambiguous'].includes(q.status)?resolved.candidates[0]:null);
  return {available:!!(sources.currentImports||sources.archiveImports),rows:candidate&&(q.status!=='ambiguous'||resolved.status==='ambiguous')?[{...resolved,label:resolved.label||candidate.label,group:candidate.group}]:[],scanned:resolved.candidates.length,sources,next:null,note:'Exakte Artikelkennung in Artikelstamm und Archiv. Führende Nullen bleiben Teil der Kennung; mehrdeutige Referenzen bleiben sichtbar.'};
 }
 const signature=protection.digest([q,epoch,sources,p,session.employeeNumber]),context=['trade-article-search',scopeId,String(session.employeeNumber)];
 let stage=q.status==='current'?'current':'archive',after='';
 if(input.cursor){let token;try{C.text(input.cursor,2400);token=protection.open(input.cursor,context);}catch{C.fail('IMPORT_BESTELL_CURSOR',409);}
  if(token.signature!==signature||token.expires<Date.now()||!['current','archive'].includes(token.stage))C.fail('IMPORT_BESTELL_CURSOR',409);stage=token.stage;after=token.after===''?'':C.id(token.after);}
 const records=stage==='archive'?await reader.archive({after,limit:101}):await tx.queryAll(MS.listMappings,{scopeId,sourceInstance:'tradefoto-trade',sourceTable:CURRENT,after,status:'all',limit:101});
 if(stage==='current')await require('../../sales-article-reader-batch').prefetch(tx,MS.segments,records.slice(0,100).map(r=>({recordId:r.id})));
 const rows=[],candidates=[];
 for(const record of records.slice(0,100))candidates.push(stage==='archive'?await reader.archived(record):await reader.current(record));
 await reader.prefetch(candidates.filter(Boolean).map(c=>c.articleNumber));
 for(const c of candidates){
  if(!c)continue;
  const resolved=await reader.resolve(c.articleNumber);
  if(!Search.matches([c.articleNumber,env.articleEan?.(c.articleNumber),...resolved.candidates.flatMap(v=>[v.label,v.group])],q.query))continue;
  // On the combined search, an archive/current collision is emitted once with both provenances.
  if(stage==='current'&&['all','ambiguous'].includes(q.status)&&resolved.candidates.some(v=>v.origin==='archive'))continue;
  if(q.status==='ambiguous'&&resolved.status!=='ambiguous')continue;
  rows.push({...resolved,label:resolved.label||c.label,group:c.group});
 }
 let next=null;
 if(records.length>100)next={stage,after:records[99].id};
 else if(stage==='archive'&&['all','ambiguous'].includes(q.status))next={stage:'current',after:''};
 return {available:!!(sources.currentImports||sources.archiveImports),rows,scanned:Math.min(records.length,100),sources,
  next:next?protection.seal({...next,signature,expires:Date.now()+900000},context):null,
  note:'Artikelreferenzen aus übernommenen Quellen. Archivierte Artikel werden nicht aktiviert. Bei mehreren Referenzen bleibt die Zuordnung offen.'};
}
module.exports={createTradeArticleReader,articleHistoryPage};
