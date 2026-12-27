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
