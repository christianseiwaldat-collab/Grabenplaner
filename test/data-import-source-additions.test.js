'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {unreadColumns,sourceAdditions,normalizeSourceAdditions}=require('../lib/data-import-source-additions');
const code=wanted=>error=>error?.code===wanted;
const table=columns=>({getColumns:()=>columns});
const known=[{name:'A',type:'text'},{name:'B',type:'long'}];

test('additional source columns are listed and every change of a known column fails closed',()=>{
  assert.deepEqual(unreadColumns(table(known),known),[]);
  assert.deepEqual(unreadColumns(table([...known,{name:'New',type:'boolean'}]),known),['New']);
  assert.deepEqual(unreadColumns(table([{name:'First',type:'text'},known[0],{name:'Mid',type:'memo'},known[1]]),known),['First','Mid']);
  for(const columns of [[known[0]],[known[1],known[0]],[known[0],{name:'B',type:'text'}],[known[0],{name:'b',type:'long'}],[...known,known[0]],[]])
    assert.throws(()=>unreadColumns(table(columns),known),code('IMPORT_SOURCE_SCHEMA_CHANGED'));
});

test('reported additions are bounded names without control characters',()=>{
  assert.equal(sourceAdditions([],[{table:'T',columns:[]}]),null);
  const many=Array.from({length:100},(_,index)=>'T'+String(index).padStart(3,'0'));
  const result=sourceAdditions([...many,'T000'],[{table:'X',columns:['c'.repeat(300)]}]);
  assert.equal(result.tables.length,64);assert.equal(result.tables[0],'T000');assert.equal(new Set(result.tables).size,64);
  assert.equal(unreadColumns(table([...known,{name:'bad\nname'+'x'.repeat(200),type:'text'}]),known)[0].length,128);
  assert.ok(!/[\n]/.test(unreadColumns(table([...known,{name:'bad\nname',type:'text'}]),known)[0]));
});

test('a worker report is accepted only in its exact bounded shape',()=>{
  assert.equal(normalizeSourceAdditions(null),null);assert.equal(normalizeSourceAdditions(undefined),null);
  assert.equal(normalizeSourceAdditions({tables:[],columns:[]}),null);
  const value={tables:['New'],columns:[{table:'T',columns:['c']}]};
  assert.deepEqual(normalizeSourceAdditions(value),value);
  for(const invalid of [{tables:['New']},{tables:['New'],columns:[],rows:1},{tables:[1],columns:[]},{tables:['a\u0000'],columns:[]},
    {tables:[],columns:[{table:'T',columns:[]}]},{tables:[],columns:[{table:'T',columns:['c'],rows:[1]}]},{tables:'New',columns:[]},
    {tables:Array.from({length:65},(_,i)=>'t'+i),columns:[]},{tables:['x'.repeat(129)],columns:[]}])
    assert.throws(()=>normalizeSourceAdditions(invalid),error=>/^IMPORT_/.test(error?.code||''));
});

test('a Trade file with renumbered article keys is stopped before anything is sent for storage',async()=>{
  const {readTradeFotoFullSource,definitions}=require('../lib/tradefoto-full-import-source');
  const defs=definitions('trade'),buffer=Buffer.alloc(4096);buffer.write('Standard ACE DB',4);buffer[0x14]=3;
  const reader=keys=>()=>({getTableNames:()=>defs.map(d=>d.name),getTable:name=>{
    const def=defs.find(d=>d.name===name),rows=name==='ARTIKEL_STAMM'?keys.map(EAN=>({EAN})):[];
    return {rowCount:rows.length,getColumns:()=>def.columns.map(c=>({name:c.name,type:c.type})),
      getData:({columns,rowOffset=0,rowLimit=Infinity})=>rows.slice(rowOffset,rowOffset+rowLimit).map(row=>Object.fromEntries(columns.map(key=>[key,row[key]??null])))};
  }});
  const sequential=Array.from({length:6000},(_,i)=>String(i+1).padStart(13,'0'));
  const read=async keys=>{const messages=[];await readTradeFotoFullSource({buffer,kind:'trade',readerFactory:reader(keys),send:async message=>{messages.push(message.type);}});return messages;};
  // A few EAN-keyed trial articles do not stop the import: 1 % of 6000 is 60.
  const trial=[...sequential.slice(0,5940),...Array.from({length:60},(_,i)=>String(4548736173811+i))];
  assert.equal((await read(trial))[0],'manifest');
  const switched=[...sequential.slice(0,5939),...Array.from({length:61},(_,i)=>String(4548736173811+i))];
  const sent=[];
  await assert.rejects(readTradeFotoFullSource({buffer,kind:'trade',readerFactory:reader(switched),send:async message=>{sent.push(message);}}),{code:'IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED'});
  assert.deepEqual(sent,[]);
  // Small files keep an absolute allowance of 50 keys.
  assert.equal((await read(Array.from({length:50},(_,i)=>String(4548736173811+i))))[0],'manifest');
  await assert.rejects(read(Array.from({length:51},(_,i)=>String(4548736173811+i))),{code:'IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED'});
});
