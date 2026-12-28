'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const L=require('../lib/article-leading-numbers'),V=require('../public/article-number');
const {ARTICLE_LEADING_NUMBER_STATEMENTS:S}=require('../lib/persistence/statements/article-leading-numbers');
const articles=[['000042','4548736173811'],['000043',null],['4960759149176','4960759149176']];
const access={queryAll:async(statement,parameters)=>articles.filter(([number,ean])=>statement===S.byNumber?parameters.articleNumbers.includes(number):ean&&ean.padStart(14,'0')===parameters.canonicalGtin14)
  .map(([articleNumber,primaryIdentifier])=>({articleNumber,primaryIdentifier}))};

test('the EAN leads and the former number stays visible beside it',()=>{
  assert.equal(V.text({articleNumber:'000042',leadingNumber:'4548736173811'}),'4548736173811 (alt 000042)');
  assert.equal(V.text({articleNumber:'0000000000042',primaryIdentifier:'4548736173811'}),'4548736173811 (alt 000042)');
  assert.equal(V.text({articleNumber:'000043'}),'000043');assert.equal(V.text({articleNumber:'4960759149176',leadingNumber:'4960759149176'}),'4960759149176');
  assert.equal(V.text({}),'');assert.equal(V.gpNumber('0000000000000'),'0000000000000');
  assert.equal(V.view({articleNumber:'<a>',leadingNumber:'"1"'}),'<span class="gp-article-number">&quot;1&quot; <small>alt &lt;a&gt;</small></span>');
});

test('responses receive the leading number at every depth without changing any existing value',async()=>{
  const body=Object.freeze({rows:[{articleNumber:'0000000000042',label:'A'},{articleNumber:'000043'},{articleNumber:null},{articleNumber:'000042',leadingNumber:'kept'}],article:{articleNumber:'000042',nested:[{articleNumber:'unknown'}]}});
  const result=await L.decorate(access,body);
  assert.equal(result.rows[0].leadingNumber,'4548736173811');assert.equal(result.rows[0].articleNumber,'0000000000042');
  assert.ok(!('leadingNumber' in result.rows[1])&&!('leadingNumber' in result.rows[2]));assert.equal(result.rows[3].leadingNumber,'kept');
  assert.equal(result.article.leadingNumber,'4548736173811');assert.deepEqual(result.article.nested,[{articleNumber:'unknown'}]);
  assert.ok(!('leadingNumber' in body.rows[0]));
  const untouched={rows:[1,2]};assert.equal(await L.decorate(access,untouched),untouched);
});

test('an entered number is the former number or a complete barcode, never the end of an EAN',async()=>{
  for(const [value,expected] of [['000042','000042'],['0000000000042','000042'],['4548736173811','000042'],['04548736173811','000042'],['4960759149176','4960759149176'],
    ['173811',null],['4548736173812',null],['',null],[null,null],['x'.repeat(200),null]])assert.equal(await L.resolveArticleNumber(access,value),expected,String(value));
});

test('one damaged number does not withhold the EAN of all others',async()=>{
  const asked=[],strict={queryAll:async(statement,parameters)=>{asked.push(...parameters.articleNumbers||[]);return access.queryAll(statement,parameters);}};
  const result=await L.decorate(strict,[{articleNumber:'\u0000\u00004549292'},{articleNumber:'000042'}]);
  assert.deepEqual(asked,['000042']);assert.equal(result[1].leadingNumber,'4548736173811');assert.ok(!('leadingNumber' in result[0]));
  assert.equal(await L.resolveArticleNumber({queryAll:()=>assert.fail('not asked')},'\u000042'),null);
});

test('a failed lookup or an error response passes the original answer through',async()=>{
  const run=async(provider,status,body)=>{let sent;const response={statusCode:status,json(value){sent=value;return this;}};
    L.articleNumberResponses(()=>provider)({},response,error=>{if(error)throw error;});response.json(body);await new Promise(resolve=>setImmediate(()=>setImmediate(resolve)));return sent;};
  const body={articleNumber:'000042'};
  assert.equal((await run(access,200,body)).leadingNumber,'4548736173811');
  assert.equal(await run({queryAll:async()=>{throw new Error('down');}},200,body),body);
  assert.equal(await run(access,404,body),body);
});
