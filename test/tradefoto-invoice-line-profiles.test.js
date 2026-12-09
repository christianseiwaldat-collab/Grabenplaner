'use strict';
// Invoice lines have no declared Access key. Their stable identity must survive
// a new file, and the former file/row identity must stay readable unchanged.
const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../lib/data-import-contract'),H=require('../lib/tradefoto-history-profiles');
const {definitions,readTradeFotoFullSource}=require('../lib/tradefoto-full-import-source');
const {withTradeInsights,enabled}=require('../test-support/postgresql-trade-insights');
const name='Rechnungsdetails_Z',legacyHash='d205df287640c36d8b76861d417909995f44b249dd1e385455c8b013b1037d01';
const raw=extra=>({...Object.fromEntries(H.tableFor('trade',name).columns.map(column=>[column.name,null])),aid:1,Rechnungsnr:7,Filialid:18,...extra});

test('the former invoice line profile stays byte-compatible next to the stable one',()=>{
 const [current,legacy]=H.profilesFor('trade',name);
 assert.equal(legacy.fingerprint,legacyHash);assert.equal(legacy.version,1);assert.equal(current.version,2);
 assert.notEqual(current.entity,legacy.entity);
 assert.deepEqual(legacy.keyFields,['_source_snapshot_sha256','_source_row']);
 assert.deepEqual(current.keyFields,['Rechnungsnr','aid','_source_occurrence']);
 assert.equal(H.profileFor('trade',name,legacyHash),legacy);assert.equal(H.usesSnapshotMembership(current),false);
 assert.equal(H.sourceOccurrences(legacy),null);assert.equal(H.sourceOccurrences(H.profileFor('trade','Reparatur')),null);
 assert.equal(H.TRADEFOTO_HISTORY_READABLE_PROFILES.filter(p=>p.sourceTable===name).length,2);
});

test('identity depends on the invoice and line number only, never on the file, the row or an edit',()=>{
 const profile=H.profileFor('trade',name),prepare=(extra,context)=>C.normalizeDataImportRow(profile,H.prepareTradeFotoHistoryRow('trade',name,raw(extra),context));
 const first=prepare({menge:1},{fileSha256:'a'.repeat(64),rowNumber:1,occurrence:1}),later=prepare({menge:2},{fileSha256:'b'.repeat(64),rowNumber:99,occurrence:1});
 assert.deepEqual(first.key,[7,1,1]);assert.deepEqual(later.key,first.key);assert.equal(Object.hasOwn(first.data,'snapshot'),false);
 assert.notDeepEqual(prepare({},{occurrence:2}).key,first.key);
 assert.deepEqual(H.historySegments('trade',name,first.data,profile.fingerprint).map(s=>s.dataClass).sort(),['catalog_costs','customer_restricted','internal_business','personnel_restricted']);
 assert.throws(()=>prepare({},{}),C.DataImportError);
 assert.throws(()=>prepare({aid:null},{occurrence:1}),e=>e.code==='IMPORT_KEY_MISSING');
});

async function read({rows,legacy=false,resumeAfter=0}){
 const defs=definitions('bestell'),buffer=Buffer.alloc(4096);buffer.write('Standard ACE DB',4);buffer[0x14]=3;
 const readerFactory=()=>({getTableNames:()=>defs.map(d=>d.name),getTable:table=>{
  const d=defs.find(item=>item.name===table),data=table===name?rows:[];
  return {rowCount:data.length,getColumnNames:()=>d.columns.map(c=>c.name),getColumns:()=>d.columns.map(c=>({name:c.name,type:c.type})),
   getData:({columns,rowOffset=0,rowLimit=Infinity})=>data.slice(rowOffset,rowOffset+rowLimit).map(r=>Object.fromEntries(columns.map(k=>[k,r[k]])))};
 }});
 const result=[];
 await readTradeFotoFullSource({buffer,kind:'bestell',readerFactory,profileSelection:defs.map(d=>({name:d.name,profileHash:legacy&&d.name===name?legacyHash:d.profile.fingerprint})),
  send:async message=>{if(message.type==='rows'&&message.name===name)result.push(...message.rows);return message.type==='table'&&message.name===name?{resumeAfter}:undefined;}});
 return result;
}
test('the reader numbers only lines sharing invoice and line number, also when an interrupted upload resumes',async()=>{
 // More rows than one batch, so counting has to continue across batches.
 const rows=Array.from({length:450},(_,i)=>raw({aid:i%150+1,Rechnungsnr:i<300?7:8,menge:i}));
 const all=await read({rows}),key=row=>[row.Rechnungsnr,row.aid,row._source_occurrence].join(':');
 assert.equal(all.length,450);assert.equal(new Set(all.map(key)).size,450);
 assert.deepEqual([0,149,150,299,300,449].map(i=>all[i]._source_occurrence),[1,1,2,2,1,1]);
 for(const resumeAfter of [1,200,299])assert.deepEqual((await read({rows,resumeAfter})).map(key),all.slice(resumeAfter).map(key));
 const legacy=await read({rows,legacy:true});assert.equal(legacy[4]._source_row,5);assert.equal(Object.hasOwn(legacy[4],'_source_occurrence'),false);
});

test('a later file stores only changed invoice lines and device history shows only what that file contains',{skip:!enabled},()=>withTradeInsights(async f=>{
 const line=(aid,serial,extra={})=>({aid,Rechnungsnr:11,Filialid:18,Ean:'00042',KameraNr:serial,menge:1,...extra});
 const heads=[{Rechnungsnr:11,KUND_NR:42,Filialid:18,Anlegedatum:'2026-07-01T10:00:00.000',Gutschrift:false}];
 const devices=async serial=>{const rows=[];let page=await f.run('device-history',{serial});rows.push(...page.rows);while(page.next){page=await f.run('device-history',{serial,cursor:page.next});rows.push(...page.rows);}return rows;};
 await f.ingest('Rechnung_Z',heads);
 await f.ingest(name,[line(1,'A'),line(2,'B')],{legacy:true,snapshotAt:'2026-09-14T10:00:00.000Z'});
 assert.equal((await devices('A')).length,1,'lines of the former profile stay visible until a newer import');
 // Two lines share invoice and line number, as about nine percent of the real lines do.
 let run=await f.ingest(name,[line(1,'A'),line(2,'B'),line(3,'C'),line(3,'D')],{snapshotAt:'2026-09-15T10:00:00.000Z'});
 assert.deepEqual(run.counts,{applied:4});
 for(const serial of ['A','B','C','D'])assert.equal((await devices(serial)).length,1,'no second hit from the former profile: '+serial);
 // Next file: 1 unchanged, 2 deleted, 3 unchanged, 3 edited, 4 new.
 run=await f.ingest(name,[line(1,'A'),line(3,'C'),line(3,'D',{menge:5}),line(4,'E')],{snapshotAt:'2026-09-16T10:00:00.000Z'});
 assert.deepEqual(run.counts,{applied:2,unchanged:2});
 assert.equal((await devices('B')).length,0,'a line missing in the latest file is not shown');
 const [a]=await devices('A');assert.equal(a.sourceDate,'2026-09-16T10:00:00.000Z');assert.equal(a.olderSource,false);
 assert.equal((await devices('D'))[0].quantity==='5'||(await devices('D'))[0].quantity===5,true);assert.equal((await devices('E')).length,1);
 // The deleted line returns with its former identity instead of a second record.
 run=await f.ingest(name,[line(1,'A'),line(2,'B'),line(3,'C'),line(3,'D',{menge:5}),line(4,'E')],{snapshotAt:'2026-09-17T10:00:00.000Z'});
 assert.deepEqual(run.counts,{unchanged:5});assert.equal((await devices('B')).length,1);
}));
