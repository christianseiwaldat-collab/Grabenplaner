'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const U=require('../lib/tradefoto-used-goods'),V=require('../public/article-number'),L=require('../lib/article-leading-numbers');
const Index=require('../lib/persistence/repositories/used-goods-index');
const old=n=>String(n).padStart(13,'0');
const table=(columns,rows)=>({getColumns:()=>columns.map(name=>({name})),getData:({columns:names,rowOffset=0,rowLimit=Infinity})=>rows.slice(rowOffset,rowOffset+rowLimit).map(row=>Object.fromEntries(names.map(name=>[name,row[name]??null])))});
const read=async(kind,name,columns,rows,pageRows=2)=>{const sent=[];await U.readUsedGoods({reader:{getTable:wanted=>{assert.equal(wanted,name);return table(columns,rows);}},kind,pageRows,maximumRows:100,send:async message=>{sent.push(message);}});return sent;};

test('the flags are read beside the source profiles and only where the file has them',async()=>{
  const groups=[{Sortiment:130102,GelegSortiment:true},{Sortiment:130001,GelegSortiment:false},{Sortiment:130101,GelegSortiment:true},{Sortiment:null,GelegSortiment:true}];
  assert.deepEqual(await read('trade','ARTIKEL_Sortimente',['Sortiment','GelegSortiment'],groups),[{type:'used-goods',groups:['130101','130102']}]);
  assert.deepEqual(await read('trade','ARTIKEL_Sortimente',['Sortiment'],groups),[]);
  const lines=[[false,true],[true,true],[false,false],[true,true],[true,true]].map(([UGelegenheit,UGelGeprueft])=>({UGelegenheit,UGelGeprueft}));
  assert.deepEqual(await read('cash','Umsatz_Kasse_Details',['UGelegenheit','UGelGeprueft'],lines),[{type:'used-goods',lines:[2,4,5],unchecked:1}]);
  // The columns exist, but the source system has not filled them yet.
  assert.deepEqual(await read('cash','Umsatz_Kasse_Details',['UGelegenheit','UGelGeprueft'],lines.map(()=>({}))),[]);
  assert.deepEqual(await read('cash','Umsatz_Kasse_Details',['UGelegenheit'],lines),[]);
  await U.readUsedGoods({reader:{getTable:()=>assert.fail('not opened')},kind:'weum',send:()=>assert.fail('nothing to send')});
  assert.deepEqual(U.columnsRead('trade','ARTIKEL_Sortimente'),['GelegSortiment']);assert.deepEqual(U.columnsRead('trade','ARTIKEL_STAMM'),[]);
});

test('only ordered, bounded messages of the right source are accepted',()=>{
  assert.deepEqual(U.normalizeUsedGoods('trade',{type:'used-goods',groups:['1','2']}),{groups:['1','2']});
  assert.deepEqual(U.normalizeUsedGoods('cash',{type:'used-goods',lines:[1,9],unchecked:0}),{lines:[1,9],unchecked:0});
  for(const [kind,message] of [['trade',{groups:['2','1']}],['trade',{groups:['1','1']}],['trade',{groups:['a']}],['trade',{lines:[1],unchecked:0}],['cash',{groups:[]}],
    ['cash',{lines:[2,2],unchecked:0}],['cash',{lines:[0],unchecked:0}],['cash',{lines:['1'],unchecked:0}],['cash',{lines:[1]}],['weum',{groups:[]}]])
    assert.throws(()=>U.normalizeUsedGoods(kind,{type:'used-goods',...message}),undefined,JSON.stringify(message));
  assert.deepEqual([...U.unpackLines(U.packLines([1,70000,2000000]))],[1,70000,2000000]);assert.equal(U.unpackLines(undefined).size,0);
  assert.throws(()=>U.unpackLines({version:1,count:2,lines:'AAAAAQ=='}),{code:'IMPORT_SOURCE_INTEGRITY'});
});

test('group, collective article and flag decide the kind of an article',()=>{
  const rows=[{EAN:old(42),Sortiment:130102},{EAN:'2200500000014',Sortiment:130102,Gelegenheit:true},{EAN:old(7),Sortiment:110,Gelegenheit:true},{EAN:old(8),Sortiment:130001,Gelegenheit:false},{EAN:old(69877),Sortiment:130001},{EAN:old(36),Sortiment:null}];
  assert.deepEqual(U.articleKinds(rows,['130102']),[['000007','flagged'],['000036','used'],['000042','used'],['069877','used'],['2200500000014','used']]);
  assert.equal(U.lineKind(old(42),true),'flagged');assert.equal(U.lineKind(old(42),false),null);assert.equal(U.lineKind('69877',false),'used');
  assert.equal(U.groupLabel('Systemkameras',true),'Systemkameras (gebraucht)');assert.equal(U.groupLabel(null,false),null);
});

test('every view shows the mark beside the number and a receipt line keeps its own',()=>{
  const plain=V.view({articleNumber:'000042'});assert.doesNotMatch(plain,/gp-used-goods/);
  assert.equal(V.view({articleNumber:'000042',usedGoods:'used'}),plain+' <span class="gp-used-goods">Gebraucht</span>');
  for(const value of ['<b>','constructor',true,undefined])assert.equal(V.usedGoods({usedGoods:value}),'');
  assert.equal(V.marked('Filter',{usedGoods:'flagged'}),'Filter (Gelegenheit)');assert.equal(V.marked('Filter',{}),'Filter');
  const line=(own,article)=>V.usedGoods(V.receiptLine({article:'000042',...(own?{usedGoods:own}:{}),...(article?{articleDisplay:{leadingNumber:'1',usedGoods:article}}:{})}));
  assert.equal(line(),'');assert.equal(line('flagged'),'Gelegenheit');assert.equal(line(null,'flagged'),'Gelegenheit');assert.equal(line('flagged','used'),'Gebraucht');
});

test('responses carry the mark at every depth; a failed lookup changes nothing',async()=>{
  const access={queryAll:async()=>[]},used=async()=>({articles:new Map([['000042','used'],['000007','flagged']])});
  const result=await L.decorate(access,{rows:[{articleNumber:old(42)},{articleNumber:'000007',usedGoods:'used'},{articleNumber:'000001'}]},used);
  assert.deepEqual(result.rows.map(row=>row.usedGoods),['used','used',undefined]);assert.ok(!('leadingNumber' in result.rows[0]));
  const body={articleNumber:'000001'};assert.equal(await L.decorate(access,body,used),body);
  const failing=Index.createUsedGoodsIndex({access:()=>{throw new Error('offline');},vault:()=>null});assert.equal((await failing()).articles.size,0);
});

const live={skip:process.env.GP_PG_MIGRATION_LIVE!=='1',timeout:150000};
test('native PostgreSQL keeps marked cash lines and the article index through receipts, reports and undo',live,()=>require('../test-support/postgresql-migration/report-fixture').withReportFixture(async f=>{
  const {receipt,sourceRows}=require('../test-support/postgresql-migration/cash-fixture');
  const data=sourceRows([receipt(1,'240',[{},{}]),receipt(2,'120',[{}])]),source=f.cash.manifest(data),id='d'.repeat(64);
  await f.cash.store.begin(id,source);await f.cash.store.saveUsedGoods(id,U.packLines([2]));
  const built=await f.cash.build(data,id);await f.cash.store.saveUsedGoods(id,U.packLines([2]));
  await assert.rejects(f.cash.store.saveUsedGoods(id,U.packLines([1])));
  await f.cash.activate(f.cash.request(built.id));
  const session=await f.resolvePrincipal('00001'),get=async()=>session,query={sourceId:'compact-cash',dateFrom:'2026-08-01',dateTo:'2026-08-31'};
  const found=await f.runtime.run(get,w=>w.receipts.search({...query,query:'Gelegenheit'}));assert.equal(found.items.length,1);
  assert.equal((await f.runtime.run(get,w=>w.receipts.search(query))).items.length,2);
  const item=(await f.runtime.run(get,w=>w.receipts.documents({ids:[found.items[0].id]}))).items[0];
  assert.deepEqual(item.lines.map(line=>line.usedGoods),[undefined,'flagged']);
  const {protection}=f,scopeId='synthetic-migration',actor='00001',write=work=>f.access.transaction(work,{isolation:'serializable'});
  const save=(sourceId,groups,articles)=>write(tx=>Index.saveUsedGoodsIndex(tx,{protection,scopeId,sourceId,groups,articles,actor}));
  const undo=sourceId=>write(tx=>Index.undoUsedGoodsIndex(tx,{protection,scopeId,sourceId,actor}));
  const current=()=>Index.createUsedGoodsIndex({access:()=>f.access,vault:()=>f.vault,scopeId})();
  assert.equal((await current()).groups.size,0);
  assert.equal(await save('a',['130'],[['000042','used']]),true);assert.equal(await save('a',['130'],[['000042','used']]),false);
  await save('b',['131'],[]);await save('b',['131'],[['000007','flagged']]);assert.deepEqual([...(await current()).articles],[['000007','flagged']]);
  assert.equal(await undo('a'),false);assert.equal(await undo('b'),true);
  assert.deepEqual([[...(await current()).groups],[...(await current()).articles]],[['130'],[['000042','used']]]);
  assert.equal((await L.decorate(f.access,{articleNumber:old(42)},current)).usedGoods,'used');
  assert.equal(await undo('a'),true);assert.equal((await current()).articles.size,0);
},{warmWorkers:false}));

// The whole way of a Trade file: read, staged, taken over and withdrawn.
test('native PostgreSQL takes the marks over with the Trade file and withdraws them with it',live,async()=>{
  const {withCoreFixture}=require('../test-support/postgresql-migration/core-fixture'),{withSalesFixture}=require('../test-support/postgresql-migration/sales-fixture');
  const {openTwoDatabaseDevelopmentApplication}=require('../lib/persistence/postgresql/boundary/application'),{createIntegrationSecretVault}=require('../lib/integration-secret-vault');
  const {createDataImportRuntime}=require('../lib/persistence/repositories/data-import-runtime'),{definitions,readTradeFotoFullSource}=require('../lib/tradefoto-full-import-source');
  const defs=definitions('trade'),columnsOf=name=>[...defs.find(def=>def.name===name).columns,...(name==='ARTIKEL_Sortimente'?[{name:'GelegSortiment',type:'boolean'}]:[])];
  const article=(EAN,Sortiment,Gelegenheit)=>({EAN,Artikelbezeichnung:'Synthetic '+EAN,MWST:1,Sortiment,Gelegenheit,'Änderungsdatum':new Date('2026-12-24T10:00:00.000Z')});
  const rows={ARTIKEL_Sortimente:[{Sortiment:110,Bezeichnung:'Neu',GelegSortiment:false},{Sortiment:130102,Bezeichnung:'Systemkameras',GelegSortiment:true}],
    ARTIKEL_STAMM:[article(old(42),130102,false),article(old(43),110,true),article(old(44),110,false)],
    FILIALEN:[{FilialID:1,FName:'Synthetic'}],ARTIKEL_FILIALEN:[42,43,44].map(n=>({EAN:old(n),FilialID:1,FBestand:n-40}))};
  const reader={getTableNames:()=>defs.map(def=>def.name),getTable:name=>({...table(columnsOf(name).map(column=>column.name),rows[name]||[]),getColumns:()=>columnsOf(name),rowCount:(rows[name]||[]).length})};
  await withCoreFixture(core=>withSalesFixture(8,async sales=>{
    const app=await openTwoDatabaseDevelopmentApplication({coreUrl:process.env.GP_CORE_APP_URL,salesUrl:process.env.GP_SALES_APP_URL,stage:8,authorize:async()=>true});
    await core.application.close();await sales.application.close();
    try{
      const vault=createIntegrationSecretVault({activeKeyId:'synthetic-used',keys:{'synthetic-used':Buffer.alloc(32,19)}}),session={employeeNumber:'00001',accountId:'synthetic-used',isEmployee:true,role:'developer',
        permissions:[...Object.values(require('../lib/data-import-access').DATA_IMPORT_PERMISSIONS),...Object.values(require('../lib/sales-article-catalog-access').SALES_ARTICLE_CATALOG_PERMISSIONS),'sales:analytics:access','sales:analytics:company:read']};
      const runtime=createDataImportRuntime({access:app.provider,vault,allowApply:true,sharedPayloads:true,compactCash:true,syncArticleCatalog:true,
        readSource:options=>readTradeFotoFullSource({...options,send:options.onMessage,readerFactory:()=>reader})});
      const current=Index.createUsedGoodsIndex({access:()=>app.provider,vault:()=>vault,keepMs:0}),buffer=Buffer.alloc(4096);buffer.write('Standard ACE DB',4);buffer[0x14]=3;
      const step=async(source,action,busy)=>{let count=0;do{source=await runtime.sourceOperation(async()=>session,source.id,action,{expectedRevision:source.revision});assert.ok(++count<2000);}while(source.status===busy);return source;};
      let source=await step(await runtime.upload(async()=>session,{kind:'trade',buffer}),'review','reviewing');
      assert.deepEqual(source.usedGoods,{groups:1});assert.equal(source.sourceAdditions,undefined);assert.equal((await current()).articles.size,0);
      source=await step(source,'apply','applying');assert.equal(source.status,'applied');assert.deepEqual(source.usedGoods,{groups:1,articles:2});
      const known=await current();assert.deepEqual([...known.groups],['130102']);assert.deepEqual([...known.articles],[['000042','used'],['000043','flagged']]);
      const insights=require('../lib/persistence/repositories/trade-insights').createTradeInsightRuntime({access:app.provider,vault}),viewer=async()=>({...session,permissions:[...session.permissions,...['../lib/sales-history-access','../lib/sales-analytics-access'].flatMap(name=>Object.entries(require(name)).filter(([key])=>/PERMISSIONS$/.test(key)).flatMap(([,list])=>Object.values(list))).filter(value=>typeof value==='string')]});
      const report=async assortment=>(await insights.run(viewer,'article-report-query',{assortment,stock:'all'})).rows.map(row=>row.articleNumber);
      assert.deepEqual(await report('all'),['000042','000043','000044']);assert.deepEqual(await report('used-goods'),['000042','000043']);
      const names=(await insights.run(viewer,'stock-metadata',{})).groups.map(group=>group.label).sort();assert.deepEqual(names,['Neu','Systemkameras (gebraucht)']);
      source=await step(source,'undo','reverting');assert.equal(source.status,'reverted');assert.equal((await current()).articles.size,0);
    }finally{await app.close();}
  }));
});
