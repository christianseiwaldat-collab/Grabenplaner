'use strict';
// Trade documents are stored under the number GP has always used. People may
// type that number, today's EAN or a part of either one.
const Search=require('../../flexible-search');
const {ARTICLE_LEADING_NUMBER_STATEMENTS:S}=require('../statements/article-leading-numbers');
const {resolveArticleNumber}=require('../../article-leading-numbers');
const {resolveArticleSalesIdentity}=require('../../sales-article-sales-identity');
const {gpNumber}=require('../../../public/article-number');
const LIMIT=20000;
// Returns the EAN of an article for text matching, but only when a digit term
// of the query really occurs in it. Without digits nothing is read.
async function searchNumbers(tx,query) {
  const numbers=new Map();let terms=[];
  try{terms=Search.terms(query).filter(term=>/\d{3}/.test(term));}catch{}
  for(const term of terms)for(const row of await tx.queryAll(S.bySearch,{pattern:Search.parameters(term).query0,limit:LIMIT}))numbers.set(row.articleNumber,row.primaryIdentifier);
  return value=>numbers.get(gpNumber(value))||'';
}
// An exact article filter addresses the stored number. Anything that is not
// uniquely known stays exactly as entered and simply finds nothing.
async function storedArticleKey(tx,value) {
  if(typeof value!=='string'||!value.trim()||value.length>150)return value;
  const number=await resolveArticleNumber(tx,value.trim());
  if(!number)return value;
  const {sourceKeys}=await resolveArticleSalesIdentity(tx,number);
  return sourceKeys.includes(value.trim())||sourceKeys.length!==1?value:sourceKeys[0];
}
module.exports={searchNumbers,storedArticleKey};
