'use strict';
const C=require('./data-import-contract');
const MAX_TABLES=64,MAX_COLUMNS=64,MAX_NAME=128;

// Additive source changes only. The source system adds columns and tables with
// its own updates. Whatever the reviewed profile does not know is never opened
// or read, so nothing unreviewed can reach GP; it is reported with the source
// instead of blocking every known table. A missing, renamed, retyped or
// reordered known column still fails closed.
const label=value=>typeof value==='string'&&value?value.replace(/[\u0000-\u001f\u007f]/gu,'?').slice(0,MAX_NAME):'?';
function unreadColumns(table,expected) {
  const known=new Set(expected.map(column=>column.name)),extra=[];
  let next=0;
  for(const column of table.getColumns()) {
    if(next<expected.length&&column.name===expected[next].name) {
      if(column.type!==expected[next].type)C.fail('IMPORT_SOURCE_SCHEMA_CHANGED');
      next++;
    } else if(known.has(column.name))C.fail('IMPORT_SOURCE_SCHEMA_CHANGED');
    else extra.push(label(column.name));
  }
  if(next!==expected.length)C.fail('IMPORT_SOURCE_SCHEMA_CHANGED');
  return extra;
}
// Names only, bounded, in a stable order. Never row counts or field values of
// something that was not reviewed.
function sourceAdditions(tables,columns) {
  const result={tables:[...new Set(tables.map(label))].sort().slice(0,MAX_TABLES),
    columns:columns.filter(entry=>entry.columns.length).slice(0,MAX_TABLES)
      .map(entry=>({table:label(entry.table),columns:entry.columns.slice(0,MAX_COLUMNS)}))};
  return result.tables.length||result.columns.length?result:null;
}
// The reader runs in a worker. Its report is data, not a decision: accept only
// the bounded shape above before it is stored with the protected source.
function normalizeSourceAdditions(value) {
  if(value===null||value===undefined)return null;
  C.exact(value,['tables','columns']);
  if(!Array.isArray(value.tables)||value.tables.length>MAX_TABLES||!Array.isArray(value.columns)||value.columns.length>MAX_TABLES)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
  const text=item=>{if(typeof item!=='string'||!item||item.length>MAX_NAME||/[\u0000-\u001f\u007f]/u.test(item))C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');return item;};
  return sourceAdditions(value.tables.map(text),value.columns.map(entry=>{
    C.exact(entry,['table','columns']);
    if(!Array.isArray(entry.columns)||!entry.columns.length||entry.columns.length>MAX_COLUMNS)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
    return {table:text(entry.table),columns:entry.columns.map(text)};
  }));
}
module.exports={unreadColumns,sourceAdditions,normalizeSourceAdditions};
