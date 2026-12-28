'use strict';
// Which groups and articles are used goods, taken over with the Trade file.
// One protected document per scope; it describes articles, never changes them.
const C=require('../../data-import-contract');
const {annotations}=require('./trade-annotations');
const {loadManagedDataImportProtection}=require('../../data-import-managed-protection');
const KIND='used-goods-index',KEY='current';
const EMPTY=Object.freeze({groups:new Set(),articles:new Map()});
const scope=scopeId=>C.id(scopeId)+':used-goods';
const content=value=>value?{sourceId:value.sourceId,groups:value.groups,articles:value.articles}:null;
function lookup(value) {
  if(!value)return EMPTY;
  C.exact(value,['schemaVersion','sourceId','groups','articles','previous']);
  if(value.schemaVersion!==1||!Array.isArray(value.groups)||!Array.isArray(value.articles))C.fail('IMPORT_SOURCE_INTEGRITY');
  return Object.freeze({groups:new Set(value.groups),articles:new Map(value.articles)});
}
const store=({protection,scopeId})=>annotations({protection,scopeId:scope(scopeId)});
async function readUsedGoodsIndex(tx,context) {
  return lookup((await store(context).read(tx,KIND,KEY)).value);
}
async function saveUsedGoodsIndex(tx,{protection,scopeId,sourceId,groups,articles,actor}) {
  const saved=await store({protection,scopeId}).read(tx,KIND,KEY),next={sourceId,groups,articles};
  if(C.equal(content(saved.value),next))return false;
  // Taking the same file over again keeps the state from before that file.
  const previous=saved.value?.sourceId===sourceId?saved.value.previous:content(saved.value);
  await store({protection,scopeId}).write(tx,KIND,KEY,{schemaVersion:1,...next,previous},saved.revision,actor);
  return true;
}
async function undoUsedGoodsIndex(tx,{protection,scopeId,sourceId,actor}) {
  const saved=await store({protection,scopeId}).read(tx,KIND,KEY);
  if(saved.value?.sourceId!==sourceId)return false;
  await store({protection,scopeId}).write(tx,KIND,KEY,{schemaVersion:1,...(saved.value.previous||{sourceId:'',groups:[],articles:[]}),previous:null},saved.revision,actor);
  return true;
}
// Every response with articles asks for this index. It changes only with an
// import, so a short memory is enough. A failure never withholds the response.
function createUsedGoodsIndex({access,vault,scopeId='grabenplaner-main',now=()=>Date.now(),keepMs=30000}) {
  let saved=null,pending=null;
  async function load() {
    const protection=await loadManagedDataImportProtection({access:access(),vault:vault(),create:false});
    if(!protection)return EMPTY;
    try{return await access().transaction(tx=>readUsedGoodsIndex(tx,{protection,scopeId}),{readOnly:true});}finally{protection.destroy();}
  }
  return async function current() {
    if(saved&&saved.until>now())return saved.value;
    pending||=load().catch(()=>saved?.value||EMPTY).then(value=>{saved={value,until:now()+keepMs};return value;}).finally(()=>{pending=null;});
    return pending;
  };
}
module.exports={EMPTY,readUsedGoodsIndex,saveUsedGoodsIndex,undoUsedGoodsIndex,createUsedGoodsIndex};
