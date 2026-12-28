'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const A=require('../lib/article-catalog'),{normalizeLoanIssueItems}=require('../lib/loan-workflow');
const html=number=>`<ul><li class="search-suggest-product"><a href="https://shop.example/Test/${number}" title="Test-Kamera"><img alt="${number}"></a></li></ul>`;
const parse=(number,search)=>A.parseShopwareSuggestHtml(html(number),search,'https://shop.example')?.articleNumber??null;

test('the shop article is never derived from the last digits of an EAN',()=>{
  // 5025232978748 ends with 978748, which can be the former number of another article.
  assert.equal(parse('5025232978748','978748'),null);
  assert.equal(parse('0000000978748','978748'),'978748');assert.equal(parse('978748','978748'),'978748');
  assert.equal(parse('5025232978748','5025232978748'),'5025232978748');
  assert.equal(parse('5025232978749','5025232978748'),null,'an invalid EAN identifies nothing');
  assert.equal(parse('0000000000000','5025232978748'),null);
  assert.equal(A.candidateMatchesArticle('5025232978748','978748'),false);assert.equal(A.candidateMatchesArticle('0000000978748','978748'),true);
});

test('loans accept former numbers and articles that only have an EAN',()=>{
  const item=articleNumber=>normalizeLoanIssueItems([{articleNumber}])[0].articleNumber;
  assert.equal(item('000042'),'000042');assert.equal(item('0000000000042'),'000042');
  assert.deepEqual(A.normalizeArticleIdentifier('0000000010300'),{type:'internal',value:'010300'});assert.equal(item('5025232978748'),'5025232978748');
  for(const invalid of ['42','1234567','ABC123','',null,'123456789012345'])assert.throws(()=>item(invalid),{code:'LOAN_ARTICLE_NUMBER_INVALID'});
});

test('six digits lead to a selection when they also end the EAN of another article',async()=>{
  const {loanArticleChoice}=require('../lib/loan-article-selection');
  const all=[{article_number:'978748',description:'Former number'},{article_number:'000042',description:'EAN 5025232978748',ean:'5025232978748'},{article_number:'000043',description:'Other',ean:'4548736173811'}];
  const repository={searchArticles:async q=>all.filter(row=>row.article_number===q.articlePrefix||row.ean?.endsWith(q.identifierPrefix.slice(1)))};
  const choice=(value,options)=>loanArticleChoice(repository,{type:/^\d{6}$/.test(value)?'internal':'ean13',value},options);
  assert.deepEqual((await choice('978748')).map(row=>row.article_number),['978748','000042']);
  assert.deepEqual((await choice('173811')).map(row=>row.article_number),['000043'],'the end of an EAN is only offered, never assigned');
  assert.equal(await choice('000042'),null,'an unambiguous former number needs no question');
  assert.equal(await choice('978748',{confirmed:true}),null);assert.equal(await choice('978748',{manualDescription:'x'}),null);
  assert.equal(await choice('5025232978748'),null);assert.equal(await choice('999999'),null);
});
