'use strict';
// The source system marks used goods in three columns that the qualified source
// profiles do not contain. They are read beside the profiles and kept beside
// the rows, so that no stored row, identity or fingerprint changes.
const C=require('./data-import-contract');
const {gpNumber}=require('../public/article-number');
const GROUP_TABLE='ARTIKEL_Sortimente',GROUP_FLAG='GelegSortiment',LINE_TABLE='Umsatz_Kasse_Details',LINE_FLAG='UGelegenheit',CHECKED_FLAG='UGelGeprueft';
// Two articles collect used goods that have no article of their own: sold for
// the shop's own account and sold on commission.
const COLLECTIVE_ARTICLES=new Set(['0000000069877','0000000000036']);
const COLUMNS_READ=Object.freeze({trade:Object.freeze({[GROUP_TABLE]:[GROUP_FLAG]}),cash:Object.freeze({[LINE_TABLE]:[LINE_FLAG,CHECKED_FLAG]})});
// Beside the number, these fields of an article decide its kind.
const ARTICLE_FIELDS=Object.freeze(['Sortiment','Gelegenheit']);
const MAX_GROUPS=2000,MAX_LINES=300000,MAX_ARTICLES=25000;
const text=value=>value===null||value===undefined?'':String(value);
const columnsRead=(kind,table)=>COLUMNS_READ[kind]?.[table]||[];

// Reader side. A file from before the source system knew these flags sends nothing.
async function readUsedGoods({reader,kind,send,pageRows,maximumRows}) {
  const table=kind==='trade'?GROUP_TABLE:kind==='cash'?LINE_TABLE:null;
  if(!table)return;
  const source=reader.getTable(table),names=new Set(source.getColumns().map(column=>column.name));
  if(kind==='trade') {
    if(!names.has(GROUP_FLAG))return;
    const groups=source.getData({columns:['Sortiment',GROUP_FLAG],rowOffset:0,rowLimit:maximumRows+1})
      .filter(row=>row[GROUP_FLAG]===true&&text(row.Sortiment)).map(row=>text(row.Sortiment));
    await send({type:'used-goods',groups:[...new Set(groups)].sort()});
    return;
  }
  if(!names.has(LINE_FLAG)||!names.has(CHECKED_FLAG))return;
  const lines=[];let total=0,unchecked=0;
  for(let rowOffset=0;rowOffset<=maximumRows;rowOffset+=pageRows) {
    const rows=source.getData({columns:[LINE_FLAG,CHECKED_FLAG],rowOffset,rowLimit:pageRows});
    rows.forEach((row,index)=>{total++;if(row[LINE_FLAG]===true)lines.push(rowOffset+index+1);if(row[CHECKED_FLAG]!==true)unchecked++;});
    if(rows.length<pageRows)break;
  }
  if(!lines.length&&unchecked===total)return;
  await send({type:'used-goods',lines,unchecked});
}
function normalizeUsedGoods(kind,message) {
  const invalid=()=>C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
  if(kind==='trade') {
    C.exact(message,['type','groups']);
    if(!Array.isArray(message.groups)||message.groups.length>MAX_GROUPS)invalid();
    message.groups.forEach((group,index)=>{if(!/^\d{1,12}$/.test(group)||index&&!(message.groups[index-1]<group))invalid();});
    return {groups:[...message.groups]};
  }
  if(kind!=='cash')invalid();
  C.exact(message,['type','lines','unchecked']);C.integer(message.unchecked);
  if(!Array.isArray(message.lines)||message.lines.length>MAX_LINES)invalid();
  message.lines.forEach((line,index)=>{C.integer(line,1);if(index&&message.lines[index-1]>=line)invalid();});
  return {lines:message.lines,unchecked:message.unchecked};
}
// Four bytes per marked line, kept with the cash snapshot.
function packLines(lines) {
  const bytes=Buffer.alloc(lines.length*4);lines.forEach((line,index)=>bytes.writeUInt32BE(line,index*4));
  return {version:1,count:lines.length,lines:bytes.toString('base64')};
}
function unpackLines(packed) {
  if(packed===undefined||packed===null)return new Set();
  C.exact(packed,['version','count','lines']);
  const bytes=Buffer.from(typeof packed.lines==='string'?packed.lines:'','base64');
  if(packed.version!==1||bytes.length!==packed.count*4||packed.count>MAX_LINES)C.fail('IMPORT_SOURCE_INTEGRITY');
  return new Set(Array.from({length:packed.count},(_value,index)=>bytes.readUInt32BE(index*4)));
}

// 'used': used goods. 'flagged': the source system calls the article a special
// offer ("Gelegenheit"), which also covers demo and B stock.
function articleKind({article,group,flagged},groups) {
  if(COLLECTIVE_ARTICLES.has(text(article).padStart(13,'0'))||groups.has(text(group)))return 'used';
  return flagged===true?'flagged':null;
}
// What a receipt line says about itself.
const lineKind=(article,flagged)=>articleKind({article,flagged},new Set());
function articleKinds(rows,groups) {
  const known=new Set(groups),result=[];
  for(const row of rows) {
    const kind=articleKind({article:row.EAN,group:row.Sortiment,flagged:row.Gelegenheit},known);
    if(kind)result.push([gpNumber(row.EAN),kind]);
  }
  if(result.length>MAX_ARTICLES)C.fail('IMPORT_ARTICLE_CATALOG_LIMIT',413);
  return result.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
}
const groupLabel=(label,used)=>used?`${label||'Ohne Bezeichnung'} (gebraucht)`:label;
module.exports={COLLECTIVE_ARTICLES,ARTICLE_FIELDS,columnsRead,readUsedGoods,normalizeUsedGoods,packLines,unpackLines,articleKind,articleKinds,lineKind,groupLabel};
