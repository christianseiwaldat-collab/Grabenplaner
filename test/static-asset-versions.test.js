'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const express=require('express');
const {createStaticAssetVersions,ONE_YEAR,REVALIDATE}=require('../lib/static-asset-versions');
const PUBLIC=path.join(__dirname,'..','public');
async function serve(t,root){
  const versions=createStaticAssetVersions(root),app=express();
  app.use(versions.pages);app.use(express.static(root,{setHeaders:versions.setHeaders}));
  const server=await new Promise(resolve=>{const value=app.listen(0,'127.0.0.1',()=>resolve(value));});
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const get=(address,options)=>fetch('http://127.0.0.1:'+server.address().port+address,options);
  // fetch adds "no-cache" to a conditional request, a browser does not.
  get.status=(address,etag)=>new Promise((resolve,reject)=>require('node:http').get({host:'127.0.0.1',port:server.address().port,path:address,headers:{'If-None-Match':etag}},response=>{response.resume();resolve(response.statusCode);}).on('error',reject));
  return get;
}
function folder(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gp-assets-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'a.js'),'one');fs.writeFileSync(path.join(root,'a.css'),'body{}');
  fs.writeFileSync(path.join(root,'index.html'),'<link rel="stylesheet" href="/a.css"><link rel="icon" href="/a.svg"><script src="/a.js"></script><script src="/vendor/x.js"></script><script src="/../a.js"></script><a href="/a.js">Text</a>');
  return root;
}

test('a page names its own files by content and leaves everything else alone',async t=>{
  const get=await serve(t,folder(t)),html=await (await get('/')).text(),v='[0-9a-f]{16}';
  assert.match(html,new RegExp('^<link rel="stylesheet" href="/a\\.css\\?v='+v+'"><link rel="icon" href="/a\\.svg"><script src="/a\\.js\\?v='+v+'"></script><script src="/vendor/x\\.js"></script>'));
  assert.ok(html.endsWith('<a href="/a.js">Text</a>'));
  assert.equal(await (await get('/index.html')).text(),html);
});

test('only the version being served stays in the browser; a page is always asked for again',async t=>{
  const root=folder(t),get=await serve(t,root),page=await get('/'),html=await page.text(),address=/\/a\.js\?v=\w+/.exec(html)[0];
  assert.equal(page.headers.get('cache-control'),REVALIDATE);assert.match(page.headers.get('content-type'),/^text\/html; charset=utf-8/);
  assert.equal(await get.status('/',page.headers.get('etag')),304);
  const head=await get('/',{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
  const current=await get(address);assert.equal(current.headers.get('cache-control'),ONE_YEAR);assert.equal(await current.text(),'one');
  for(const other of ['/a.js','/a.js?v=','/a.js?v=0000000000000000','/a.js?v=1&v=2'])assert.doesNotMatch((await get(other)).headers.get('cache-control'),/immutable/,other);
  fs.writeFileSync(path.join(root,'a.js'),'second');
  const next=/\/a\.js\?v=\w+/.exec(await (await get('/')).text())[0];assert.notEqual(next,address);
  const old=await get(address);assert.doesNotMatch(old.headers.get('cache-control'),/immutable/);assert.equal(await old.text(),'second');
  assert.equal((await get(next)).headers.get('cache-control'),ONE_YEAR);
  assert.equal(await get.status('/',page.headers.get('etag')),200);
  assert.equal((await get('/missing.html')).status,404);assert.equal((await get('/',{method:'POST'})).status,404);
});

test('every script and stylesheet of the real pages is covered, in the same order',()=>{
  const versions=createStaticAssetVersions(PUBLIC);
  for(const name of ['index.html','portal.html']){
    const html=fs.readFileSync(path.join(PUBLIC,name),'utf8'),result=versions.versioned(html);
    assert.equal(result.replace(/\?v=[0-9a-f]{16}(?=")/g,''),html,name);
    const own=[...html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="(\/[^"]+\.(?:js|css))"/g)].map(match=>match[1]).filter(address=>!address.startsWith('/vendor/'));
    assert.ok(own.length>40,name);assert.equal([...result.matchAll(/\?v=[0-9a-f]{16}"/g)].length,own.length,name);
  }
});
