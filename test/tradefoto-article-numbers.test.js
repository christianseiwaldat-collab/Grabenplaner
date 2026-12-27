'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const N=require('../lib/tradefoto-article-numbers');
const {readTradeFotoFullSource,definitions}=require('../lib/tradefoto-full-import-source');
const F=require('./fixtures/trade-supplement-source');
const code=wanted=>error=>error?.code===wanted;
const old=n=>String(n).padStart(13,'0');
const alias=(EAN,ZweitEAN,Rang)=>({EAN,ZweitEAN,Rang});

test('a Trade file translates every renumbered article to the number GP knows',()=>{
  const result=N.tradeArticleNumbers({
    articles:[{EAN:'4548736173811',OldEAN:old(42)},{EAN:old(43),OldEAN:old(43)},{EAN:'4006381333931',OldEAN:null},{EAN:'4960759149176',OldEAN:'123870\ufeff'}],
    aliases:[alias('4548736173811','4548736173811',0),alias('4548736173811',old(42),99),
      // The master row of this article is damaged, its aliases still name both numbers.
      alias('4549292254600','4549292254600',0),alias('4549292254600',old(106466),99)]});
  assert.deepEqual([...result.translations],[['4548736173811',old(42)],['4549292254600',old(106466)]]);
  assert.equal(result.conflicts,0);assert.deepEqual(result.leading,[]);
  assert.deepEqual(result.own,['4006381333931','4960759149176']);
});

test('a reused sequential number is resolved and contradictions are never guessed',()=>{
  // 20877 is the new number of article 100460 although it looks like an old one.
  const reused=N.tradeArticleNumbers({articles:[{EAN:old(20877),OldEAN:old(100460)}],aliases:[]});
  assert.deepEqual([...reused.translations],[[old(20877),old(100460)]]);
  const twice=N.tradeArticleNumbers({articles:[{EAN:'4548736173811',OldEAN:old(1)},{EAN:'4006381333931',OldEAN:old(1)}],aliases:[]});
  assert.equal(twice.translations.size,0);assert.equal(twice.conflicts,2);
  const occupied=N.tradeArticleNumbers({articles:[{EAN:'4548736173811',OldEAN:old(1)},{EAN:old(1),OldEAN:null}],aliases:[]});
  assert.equal(occupied.translations.size,0);assert.equal(occupied.conflicts,1);
});

test('the leading number follows the alias ranks and exceptions travel separately',()=>{
  assert.equal(N.leadingNumberFromAliases(old(1),[alias(old(1),'4548736173811',0),alias(old(1),old(1),99)]),'4548736173811');
  assert.equal(N.leadingNumberFromAliases(old(1),[alias(old(1),old(1),0),alias(old(1),'4548736173811',1)]),old(1));
  assert.equal(N.leadingNumberFromAliases(old(1),[alias(old(1),'4548736173811',0),alias(old(1),'4006381333931',0),alias(old(1),old(1),99)]),old(1));
  assert.equal(N.leadingNumberFromAliases('4548736173811',[]),'4548736173811');
  const ambiguous=N.tradeArticleNumbers({articles:[{EAN:'4548736173811',OldEAN:old(1)}],
    aliases:[alias('4548736173811','4548736173811',0),alias('4548736173811','4006381333931',0),alias('4548736173811',old(1),99)]});
  assert.deepEqual(ambiguous.leading,[[old(1),'4548736173811']]);
});

test('answers are bounded, reproducible and bound to exactly the requested keys',()=>{
  const keys=[old(5),'4006381333931','4548736173811','x'];
  const values=N.answersFrom(keys,new Map([['4548736173811',old(42)],['4006381333931','4006381333931']]));
  assert.deepEqual(values,[0,0,42,-1]);assert.deepEqual(N.acceptUnknown(values),[0,0,42,0]);
  const {translations,unknown}=N.translationsFromAnswers(keys,values);
  assert.deepEqual([...translations],[['4548736173811',old(42)]]);assert.equal(unknown,1);
  const packed=N.packAnswers(keys,values);assert.deepEqual(N.unpackAnswers(keys,packed),[0,0,42,0]);
  assert.throws(()=>N.unpackAnswers([...keys.slice(0,3),'y'],packed),code('IMPORT_SOURCE_INTEGRITY'));
  assert.throws(()=>N.unpackAnswers(keys,{...packed,numbers:'AAAA'}),code('IMPORT_SOURCE_INTEGRITY'));
  for(const invalid of [[],['b','a'],['a','a'],[''],[1],['x'.repeat(161)],'a'])assert.throws(()=>N.normalizeArticleKeys(invalid),code('IMPORT_SOURCE_PROTOCOL_INVALID'));
  for(const invalid of [[1],[0,0,0,1000000],[0,0,0,-2],[0,0,0,'1']])assert.throws(()=>N.translationsFromAnswers(keys,invalid),error=>/^IMPORT_/.test(error.code));
});

test('reports and leading numbers are accepted only in their exact bounded shape',()=>{
  const report={translated:1,unresolved:0,conflicts:0,withoutNumber:[{table:'WE',rows:3}]};
  assert.deepEqual(N.normalizeArticleKeyReport(report),report);
  for(const invalid of [{...report,extra:1},{...report,withoutNumber:[{table:'a\u0000',rows:1}]},{...report,withoutNumber:[{table:'WE',rows:0}]},{...report,translated:-1}])
    assert.throws(()=>N.normalizeArticleKeyReport(invalid),error=>/^IMPORT_/.test(error.code));
  assert.deepEqual(N.normalizeLeadingNumbers([[old(1),'4548736173811']]),[[old(1),'4548736173811']]);
  for(const invalid of [[['1','2']],[[old(1),'']],[[old(1),'2'],[old(1),'3']],[[old(1)]],{}])assert.throws(()=>N.normalizeLeadingNumbers(invalid),code('IMPORT_SOURCE_PROTOCOL_INVALID'));
});

function tradeReader(values,extra={}) {
  const defs=definitions('trade');
  return ()=>({getTableNames:()=>defs.map(d=>d.name),getTable:name=>{
    const def=defs.find(d=>d.name===name),rows=values[name]||[];
    return {rowCount:rows.length,getColumns:()=>[...def.columns.map(c=>({name:c.name,type:c.type})),...(extra[name]||[]).map(column=>({name:column,type:'text'}))],
      getData:({columns,rowOffset=0,rowLimit=Infinity})=>rows.slice(rowOffset,rowOffset+rowLimit).map(row=>Object.fromEntries(columns.map(key=>[key,row[key]??null])))};
  }});
}
async function readTrade(values,extra,answer) {
  const messages=[];
  await readTradeFotoFullSource({buffer:F.buffer(),kind:'trade',readerFactory:tradeReader(values,extra),send:async message=>{messages.push(message);return message.type==='article-keys'?answer?.(message.keys):undefined;}});
  const rows=name=>messages.filter(m=>m.type==='rows'&&m.name===name).flatMap(m=>m.rows);
  return {messages,rows,report:messages.find(m=>m.type==='article-numbers')?.report};
}

test('a renumbered Trade file is read with the numbers GP knows and barcodes stay as supplied',async()=>{
  const values={ARTIKEL_STAMM:[{EAN:'4548736173811',OldEAN:old(42)}],ARTIKEL_ZWEITEAN:[{EAN:'4548736173811',ZweitEAN:'4548736173811',Rang:0},{EAN:'4548736173811',ZweitEAN:old(42),Rang:99}]};
  const result=await readTrade(values,{ARTIKEL_STAMM:['OldEAN']});
  assert.deepEqual(result.rows('ARTIKEL_STAMM').map(r=>r.EAN),[old(42)]);assert.ok(!('OldEAN' in result.rows('ARTIKEL_STAMM')[0]));
  assert.deepEqual(result.rows('ARTIKEL_ZWEITEAN').map(r=>[r.EAN,r.ZweitEAN,r.Rang]),[[old(42),'4548736173811',0],[old(42),old(42),99]]);
  assert.deepEqual(result.report,{translated:1,unresolved:0,conflicts:0,withoutNumber:[]});
  assert.equal(result.messages[0].sourceAdditions,null);
  assert.ok(!(await readTrade({ARTIKEL_STAMM:[{EAN:old(1)}]})).messages.some(m=>/^article/.test(m.type)));
});

test('a Trade file without old numbers is resolved by GP or stopped before anything is stored',async()=>{
  const keys=Array.from({length:60},(_,i)=>String(4548736173811+i)),values={ARTIKEL_STAMM:keys.map(EAN=>({EAN}))};
  const known=await readTrade(values,{},asked=>({values:asked.map((_key,i)=>i+1),articles:true}));
  assert.deepEqual(known.rows('ARTIKEL_STAMM').map(r=>r.EAN),keys.map((_key,i)=>old(i+1)));
  await assert.rejects(readTrade(values,{},asked=>({values:asked.map(()=>-1),articles:true})),code('IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED'));
  await assert.rejects(readTrade(values),code('IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED'));
  // An empty GP cannot store an article a second time.
  assert.equal((await readTrade(values,{},asked=>({values:asked.map(()=>-1),articles:false}))).rows('ARTIKEL_STAMM').length,60);
});

test('every other file asks GP, keeps lines without number and stops when most numbers are unknown',async()=>{
  const line=(ID,EAN)=>({ID,we_id:ID,Rechnungsnr:'X',Suchname:'ABC',EAN,menge:1,Rechnungspreis:1});
  const read=async(details,answer)=>{const messages=[];await readTradeFotoFullSource({buffer:F.buffer(),kind:'lieferantenrechnungen',
    readerFactory:F.reader('lieferantenrechnungen',{Rechnung_A:[{ID:1,Rechnungsnr:'X',Suchname:'ABC'}],Rechnungsdetails_A:details}),
    send:async m=>{messages.push(m);return m.type==='article-keys'?answer?.(m.keys):undefined;}});return messages;};
  const messages=await read([line(1,'4548736173811'),line(2,null),line(3,old(7))],keys=>({values:N.answersFrom(keys,new Map([['4548736173811',old(42)]])),articles:true}));
  assert.deepEqual(messages.map(m=>m.type).slice(0,3),['manifest','article-keys','article-numbers']);
  assert.deepEqual(messages.filter(m=>m.type==='rows'&&m.name==='Rechnungsdetails_A').flatMap(m=>m.rows).map(r=>r.EAN),[old(42),null,old(7)]);
  assert.deepEqual(messages[2].report,{translated:1,unresolved:0,conflicts:0,withoutNumber:[{table:'Rechnungsdetails_A',rows:1}]});
  const many=Array.from({length:51},(_,i)=>line(i+1,String(4548736173811+i)));
  await assert.rejects(read(many,keys=>({values:keys.map(()=>-1),articles:true})),code('IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED'));
  // Known numbers only: no question, no report.
  assert.ok(!(await read([line(1,old(7))])).some(m=>/^article/.test(m.type)));
});
