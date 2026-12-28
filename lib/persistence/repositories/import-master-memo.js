'use strict';
// Every import packet refers to the same articles and branches again. Opening
// and checking such a master record always gives the same result for the same
// stored bytes, so the import may remember that result. Each transaction still
// reads the current header and all encrypted segments itself: one changed byte
// is a different entry. Neither rights nor "unchanged" decisions are remembered.
// Customer and personnel records are never kept.
const crypto=require('node:crypto');
const C=require('../../data-import-contract');
const TABLES=new Set(['ARTIKEL_STAMM','FILIALEN']);
const memos=new WeakMap();
function createImportMasterMemo({maximumBytes=16*1024*1024,idleMs=60000}={}){
  C.integer(maximumBytes,1,Number.MAX_SAFE_INTEGER);C.integer(idleMs,1,2147483647);
  const entries=new Map();let bytes=0,used=0,timer=null;
  function clear(){entries.clear();bytes=0;clearTimeout(timer);timer=null;}
  // The decoded values live only while an import is working.
  function watch(){
    if(timer)return;
    timer=setTimeout(()=>{timer=null;if(performance.now()-used>=idleMs)clear();else watch();},idleMs);
    timer.unref?.();
  }
  return Object.freeze({
    clear,
    get size(){return entries.size;},
    get bytes(){return bytes;},
    get(id){
      const saved=entries.get(id);if(!saved)return null;
      used=performance.now();entries.delete(id);entries.set(id,saved);return saved.value;
    },
    put(id,value,size){
      if(entries.has(id)||size>maximumBytes)return;
      used=performance.now();entries.set(id,{value,size});bytes+=size;
      for(const [oldest,saved] of entries){if(bytes<=maximumBytes)break;entries.delete(oldest);bytes-=saved.size;}
      watch();
    },
  });
}
// The import binds its memo to the protection of one operation. Readers outside
// an import have no memo. The keyed tag separates different import keys.
function bindImportMasterMemo(protection,memo){memos.set(protection,{memo,tag:protection.digest(['import-master-memo-v1'])});}
function importMasterMemo(protection,record,segments){
  const bound=memos.get(protection);
  if(!bound||!TABLES.has(record.sourceTable))return null;
  const hash=crypto.createHash('sha256').update(bound.tag).update(C.canonical(record));let size=0;
  for(const segment of segments){const encoded=C.canonical(segment);size+=encoded.length;hash.update('\n').update(encoded);}
  const id=hash.digest('hex');
  return {get:()=>bound.memo.get(id),put:value=>bound.memo.put(id,value,size)};
}
module.exports={createImportMasterMemo,bindImportMasterMemo,importMasterMemo};
