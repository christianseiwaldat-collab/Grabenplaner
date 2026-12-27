'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../lib/tradefoto-article-source-profile');
const {createTradeFotoArticleImportInspectionSession:session}=require('../lib/tradefoto-article-import');
const {createDataImportArticleSync}=require('../lib/data-import-article-sync');
const old=n=>String(n).padStart(13,'0');
const alias=(EAN,ZweitEAN,Rang)=>({EAN,ZweitEAN,Rang});

test('former numbers keep six digits and new EAN articles are led by exactly the supplied number',()=>{
  const key=value=>P.normalizeTradeFotoSourceArticleKey(value).articleNumber;
  assert.equal(key(old(42)),'000042');assert.equal(key('4548736173811'),'4548736173811');assert.equal(key('018208041152'),'018208041152');
  for(const invalid of ['01','000042','0000000000000','00000042','123456789012345','ABC4548736173',null,42])assert.throws(()=>key(invalid),{code:'TRADEFOTO_SOURCE_KEY_INVALID'});
});

test('a renumbered article keeps its GP number and gets the EAN as primary barcode',()=>{
  const list=[alias(old(42),'4006381333931',1),alias(old(42),'4548736173811',0),alias(old(42),old(42),99)];
  const result=P.inspectTradeFotoArticleSourceAliases(old(42),list);
  assert.deepEqual(result.quarantined,[]);
  assert.deepEqual(result.identifiers.map(i=>[i.identifierValue,i.isPrimary]),[['4548736173811',true],['4006381333931',false]]);
  // An article created under its EAN has this EAN as barcode as well.
  const own=P.inspectTradeFotoArticleSourceAliases('4548736173811',[alias('4548736173811','4548736173811',0)]);
  assert.deepEqual(own.identifiers.map(i=>[i.identifierValue,i.isPrimary]),[['4548736173811',true]]);
  assert.deepEqual(P.inspectTradeFotoArticleSourceAliases('4548736173812',[alias('4548736173812','4548736173812',0)]).quarantined,[]);
});

test('the number of the source system wins between several barcodes of the same rank',async()=>{
  const article=EAN=>({...Object.fromEntries(P.TRADEFOTO_ARTICLE_ROW_FIELDS.map(field=>[field,null])),EAN,Artikelbezeichnung:'Test',MWST:1});
  const rows={ARTIKEL_STAMM:[{...article(old(42)),Änderungsdatum:'2026-12-24T10:00:00.000'},{...article('4960759149176'),Änderungsdatum:null}],
    ARTIKEL_ZWEITEAN:[alias(old(42),'4006381333931',0),alias(old(42),'4548736173811',0),alias(old(42),old(42),99),alias('4960759149176','4960759149176',0)]};
  const source=(id,articleNumbers)=>({id,fileSha256:id,fileName:'Trade_Daten.accdb',createdAt:'2026-12-24T10:00:00.000Z',tables:[],articleNumbers});
  const primary=async value=>(await createDataImportArticleSync().prepareSource(value,async name=>({rows:rows[name].map(row=>({...row})),complete:true,after:0}),async()=>{}))
    .normalizedArticles.map(a=>[a.articleNumber,a.identifiers.find(i=>i.isPrimary)?.identifierValue]);
  assert.deepEqual(await primary(source('a'.repeat(64),[])),[['000042','4006381333931'],['4960759149176','4960759149176']]);
  assert.deepEqual(await primary(source('b'.repeat(64),[[old(42),'4548736173811']])),[['000042','4548736173811'],['4960759149176','4960759149176']]);
});
