'use strict';
// The source system replaced its sequential article numbers by the EAN, also in
// all existing documents. GP keeps recognizing an article by the number it has
// always used: every article key is translated back while a file is read. The
// number the source system uses today is kept separately as the leading number.
const crypto=require('node:crypto');
const C=require('./data-import-contract');
// Sequential article numbers are 13 digits with a value of 1 to 999999.
const SEQUENTIAL=/^0{7}(?!0{6})[0-9]{6}$/;
const OLD_NUMBER_FIELD='OldEAN',OLD_NUMBER_RANK=99,NO_NUMBER=0,UNKNOWN_NUMBER=-1;
const MAX_KEYS=200000,MAX_KEY_LENGTH=160,MAX_LEADING_EXCEPTIONS=2000,UNRESOLVED_ALLOWANCE=50;
// Columns that hold an article key. Deliberately not ZweitEAN and ScanEAN: these
// are barcodes and must stay exactly as supplied.
const KEY_FIELDS=new Set(['EAN','Ean','PEAN','SETEAN','SEAN','ZEAN','KEAN','HauptEAN','UnterEAN','StammEAN','RabattEAN','EAN_Rabatt','VertragsEAN','NachfolgeEAN']);
const isSequential=value=>typeof value==='string'&&SEQUENTIAL.test(value);
const articleKeyFields=columns=>columns.filter(column=>!column.excluded&&KEY_FIELDS.has(column.name)).map(column=>column.name);
const filled=value=>typeof value==='string'&&value!=='';
const allowance=count=>Math.max(UNRESOLVED_ALLOWANCE,count/100);

// The number the source system uses today, derived from the aliases of one
// article: its own number has rank 0, a replaced number moves to rank 99.
function leadingNumberFromAliases(articleKey,aliases) {
  if(!isSequential(articleKey))return articleKey;
  if(!aliases.some(alias=>alias.ZweitEAN===articleKey&&alias.Rang===OLD_NUMBER_RANK))return articleKey;
  const current=aliases.filter(alias=>alias.Rang===0&&alias.ZweitEAN!==articleKey&&filled(alias.ZweitEAN));
  return current.length===1?current[0].ZweitEAN:articleKey;
}
// Everything a Trade file says about its own renumbering. Contradicting pairs
// are never guessed: such an article keeps the number of the file.
function tradeArticleNumbers({articles,aliases}) {
  const keys=new Set(articles.map(row=>row.EAN)),claims=new Map(),byArticle=new Map();
  const claim=(key,old)=>{if(!claims.has(old))claims.set(old,new Set());claims.get(old).add(key);};
  for(const row of articles)if(filled(row.EAN)&&isSequential(row[OLD_NUMBER_FIELD])&&row[OLD_NUMBER_FIELD]!==row.EAN)claim(row.EAN,row[OLD_NUMBER_FIELD]);
  const stated=new Set([...claims.values()].flatMap(set=>[...set]));
  for(const row of aliases) {
    if(!byArticle.has(row.EAN))byArticle.set(row.EAN,[]);
    byArticle.get(row.EAN).push(row);
    // A damaged master row loses its old number. The alias list still has it.
    if(row.Rang===OLD_NUMBER_RANK&&filled(row.EAN)&&row.EAN!==row.ZweitEAN&&isSequential(row.ZweitEAN)
      &&!keys.has(row.EAN)&&!stated.has(row.EAN)&&!claims.has(row.ZweitEAN))claim(row.EAN,row.ZweitEAN);
  }
  const translations=new Map(),seen=new Set(),repeated=new Set();let conflicts=0;
  for(const owners of claims.values())for(const key of owners){if(seen.has(key))repeated.add(key);seen.add(key);}
  for(const [old,owners] of claims) {
    const [key]=owners;
    if(owners.size!==1||repeated.has(key)||keys.has(old)&&!stated.has(old)){conflicts+=owners.size;continue;}
    translations.set(key,old);
  }
  // Only numbers the alias rule cannot reproduce travel with the source.
  const leading=[];
  for(const [key,old] of translations)if(keys.has(key)&&leadingNumberFromAliases(old,byArticle.get(key)||[])!==key)leading.push([old,key]);
  return {translations,conflicts,leading,own:[...keys].filter(key=>filled(key)&&!isSequential(key)&&!translations.has(key))};
}
// A translator changes only known article key columns of freshly read rows.
function createArticleKeyTranslator(translations) {
  return (row,fields)=>{
    for(const field of fields){const value=translations.get(row[field]);if(value!==undefined)row[field]=value;}
    return row;
  };
}
// Distinct article keys of a file and the rows that carry none, read once
// before the first row is stored. Only the key columns are decoded.
function scanArticleKeys(reader,tables,{pageRows,maximumRows}) {
  const keys=new Set(),withoutNumber=[];
  for(const {name,fields} of tables) {
    if(!fields.length)continue;
    const table=reader.getTable(name);let missing=0;
    for(let rowOffset=0;rowOffset<=maximumRows;rowOffset+=pageRows) {
      const rows=table.getData({columns:[...fields],rowOffset,rowLimit:pageRows});
      for(const row of rows) {
        if(!filled(row[fields[0]]))missing++;
        for(const field of fields)if(filled(row[field])&&row[field].length<=MAX_KEY_LENGTH)keys.add(row[field]);
      }
      if(rows.length<pageRows)break;
    }
    if(missing)withoutNumber.push({table:name,rows:missing});
  }
  if(keys.size>MAX_KEYS)C.fail('IMPORT_SOURCE_ROWS_LIMIT',413);
  return {keys:[...keys].sort(),withoutNumber};
}
function normalizeArticleKeys(value) {
  if(!Array.isArray(value)||!value.length||value.length>MAX_KEYS)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
  let previous=null;
  for(const key of value) {
    if(!filled(key)||key.length>MAX_KEY_LENGTH||previous!==null&&!(previous<key))C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
    previous=key;
  }
  return value;
}
// One answer per requested key: the old number, 0 for a key GP uses as it is,
// -1 for a key GP does not know at all.
function answerFor(key,owner) {
  if(owner===undefined)return isSequential(key)?NO_NUMBER:UNKNOWN_NUMBER;
  if(owner===key)return NO_NUMBER;
  return isSequential(owner)?Number(owner):isSequential(key)?NO_NUMBER:UNKNOWN_NUMBER;
}
function answersFrom(keys,owners) { return keys.map(key=>answerFor(key,owners.get(key))); }
// A rebuild from archived files repeats an accepted import. It must reproduce
// numbers GP never knew instead of asking for a decision a second time.
const acceptUnknown=values=>values.map(value=>value===UNKNOWN_NUMBER?NO_NUMBER:value);
function translationsFromAnswers(keys,values) {
  if(!Array.isArray(values)||values.length!==keys.length)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
  const translations=new Map();let unknown=0;
  values.forEach((value,index)=>{
    C.integer(value,UNKNOWN_NUMBER,999999);
    if(value===UNKNOWN_NUMBER)unknown++;
    else if(value!==NO_NUMBER)translations.set(keys[index],String(value).padStart(13,'0'));
  });
  return {translations,unknown};
}
// Reader side. Every other file asks GP, which knows the numbers from the Trade
// file. A file that still uses the known numbers needs no question at all.
async function requestTranslations({reader,tables,send,pageRows,maximumRows,reportMissing}) {
  const {keys,withoutNumber}=scanArticleKeys(reader,tables,{pageRows,maximumRows});
  let translations=new Map(),unknown=0;
  if(!keys.every(isSequential)) {
    const reply=await send({type:'article-keys',keys});
    ({translations,unknown}=translationsFromAnswers(keys,Array.isArray(reply?.values)?reply.values:answersFrom(keys,new Map())));
    if(unknown>allowance(keys.length))C.fail('IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED',409);
  }
  const missing=reportMissing?withoutNumber:[];
  if(translations.size||unknown||missing.length)await send({type:'article-numbers',leading:[],
    report:{translated:translations.size,unresolved:unknown,conflicts:0,withoutNumber:missing}});
  return translations;
}
// The Trade file names the old number itself. Only a file that lost this
// column is resolved like the others, so that known articles stay the same.
async function tradeTranslations({reader,send,maximumRows}) {
  const table=reader.getTable('ARTIKEL_STAMM'),known=table.getColumns().some(column=>column.name===OLD_NUMBER_FIELD);
  const page={rowOffset:0,rowLimit:maximumRows+1};
  const articles=table.getData({columns:known?['EAN',OLD_NUMBER_FIELD]:['EAN'],...page});
  if(articles.every(row=>isSequential(row.EAN)&&(!known||!filled(row[OLD_NUMBER_FIELD])||row[OLD_NUMBER_FIELD]===row.EAN)))return new Map();
  const aliases=reader.getTable('ARTIKEL_ZWEITEAN').getData({columns:['EAN','ZweitEAN','Rang'],...page});
  let result=tradeArticleNumbers({articles,aliases}),unknown=0;
  if(!result.translations.size&&result.own.length>allowance(articles.length)) {
    const keys=result.own.filter(key=>key.length<=MAX_KEY_LENGTH).sort(),reply=await send({type:'article-keys',keys});
    const answered=translationsFromAnswers(keys,Array.isArray(reply?.values)?reply.values:answersFrom(keys,new Map()));
    // An empty GP has no article that could be stored a second time.
    if(answered.unknown>allowance(articles.length)&&reply?.articles!==false)C.fail('IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED',409);
    unknown=answered.unknown;
    result=tradeArticleNumbers({articles:articles.map(row=>({EAN:row.EAN,[OLD_NUMBER_FIELD]:answered.translations.get(row.EAN)??null})),aliases});
  }
  if(result.leading.length>MAX_LEADING_EXCEPTIONS)C.fail('IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED',409);
  if(result.translations.size||result.conflicts||unknown)await send({type:'article-numbers',leading:result.leading,
    report:{translated:result.translations.size,unresolved:unknown,conflicts:result.conflicts,withoutNumber:[]}});
  return result.translations;
}
const keysSha256=keys=>crypto.createHash('sha256').update(JSON.stringify(keys)).digest('hex');
// Cash snapshots are rebuilt value by value from the original file. The answers
// used once are therefore kept with the snapshot, three bytes per key.
function packAnswers(keys,values) {
  const bytes=Buffer.alloc(values.length*3);
  values.forEach((value,index)=>bytes.writeUIntBE(value>0?value:0,index*3,3));
  return {version:1,count:keys.length,keysSha256:keysSha256(keys),numbers:bytes.toString('base64')};
}
function unpackAnswers(keys,packed) {
  C.exact(packed,['version','count','keysSha256','numbers']);
  if(packed.version!==1||packed.count!==keys.length||packed.keysSha256!==keysSha256(keys)||typeof packed.numbers!=='string')C.fail('IMPORT_SOURCE_INTEGRITY');
  const bytes=Buffer.from(packed.numbers,'base64');
  if(bytes.length!==keys.length*3)C.fail('IMPORT_SOURCE_INTEGRITY');
  return keys.map((_key,index)=>C.integer(bytes.readUIntBE(index*3,3),0,999999));
}
// Bounded numbers and names only, stored and shown with the source.
function normalizeArticleKeyReport(value) {
  C.exact(value,['translated','unresolved','conflicts','withoutNumber']);
  for(const field of ['translated','unresolved','conflicts'])C.integer(value[field]);
  if(!Array.isArray(value.withoutNumber)||value.withoutNumber.length>64)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
  return {translated:value.translated,unresolved:value.unresolved,conflicts:value.conflicts,withoutNumber:value.withoutNumber.map(entry=>{
    C.exact(entry,['table','rows']);C.text(entry.table,128);return {table:entry.table,rows:C.integer(entry.rows,1)};
  })};
}
function normalizeLeadingNumbers(value) {
  if(!Array.isArray(value)||value.length>MAX_LEADING_EXCEPTIONS)C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
  const seen=new Set();
  return value.map(entry=>{
    if(!Array.isArray(entry)||entry.length!==2||!isSequential(entry[0])||!filled(entry[1])||entry[1].length>80||seen.has(entry[0]))C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
    seen.add(entry[0]);return [entry[0],entry[1]];
  });
}
module.exports={OLD_NUMBER_FIELD,OLD_NUMBER_RANK,isSequential,articleKeyFields,allowance,leadingNumberFromAliases,tradeArticleNumbers,createArticleKeyTranslator,scanArticleKeys,requestTranslations,tradeTranslations,
  normalizeArticleKeys,answersFrom,acceptUnknown,translationsFromAnswers,packAnswers,unpackAnswers,normalizeArticleKeyReport,normalizeLeadingNumbers,MAX_LEADING_EXCEPTIONS};
