"use strict";
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),express=require('express');
const {registerDataImportRoutes}=require('../lib/data-import-routes');
const {DATA_IMPORT_PERMISSIONS:P,DATA_IMPORT_PERMISSION_CATALOG,buildDataImportProjection}=require('../lib/data-import-access');
const {streamTradeFotoFullSource}=require('../lib/tradefoto-full-import-reader');
const UI=require('../public/data-import');
const MappingUI=require('../public/import-mappings');
const session=()=>({employeeNumber:'synthetic',accountId:'synthetic-account',permissions:[...Object.values(P),'sales:analytics:access','sales:analytics:company:read']});
test('shutdown drains upload work after HTTP 202, blocks admission and records only sanitized errors',async t=>{
  const {createDataImportLifecycle}=require('../lib/data-import-lifecycle');
  const {DataImportError}=require('../lib/data-import-contract');
  const lifecycle=createDataImportLifecycle(),app=express(),logged=[];
  let release,saved=false,bytes;
  const checkpoint=new Promise(r=>release=r);
  const runtime={context:async()=>({available:true}),upload:async(_get,{buffer,onStarted})=>lifecycle.run(async signal=>{
    bytes=buffer;onStarted({id:'b'.repeat(64),status:'reading'});
    await new Promise(r=>{if(signal.aborted)r();else signal.addEventListener('abort',r,{once:true});});
    await checkpoint;saved=true;throw new DataImportError('IMPORT_SOURCE_INTERRUPTED',409);
  })};
  const routes=registerDataImportRoutes(app,{runtime,lifecycle,onBackgroundError:code=>logged.push(code),requireSession:session,refreshSession:session,assertCsrf:()=>{}});
  const listener=app.listen(0,'127.0.0.1');await new Promise(r=>listener.once('listening',r));
  t.after(async()=>{release();await routes.stop();await new Promise(r=>listener.close(r));});
  const upload=()=>fetch(`http://127.0.0.1:${listener.address().port}/api/data-import/upload/trade`,{
    method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.alloc(4096,3)});
  const response=await upload();assert.equal(response.status,202);await response.json();
  let drained=false;const stopping=routes.stop().then(()=>{drained=true;});
  await new Promise(r=>setImmediate(r));assert.equal(drained,false);assert.equal(saved,false);
  const rejected=await upload();assert.equal(rejected.status,503);assert.equal((await rejected.json()).code,'IMPORT_MAINTENANCE');
  release();await stopping;await new Promise(r=>setImmediate(r));
  assert.equal(saved,true);assert.ok(bytes.every(b=>b===0));assert.deepEqual(logged,['IMPORT_SOURCE_INTERRUPTED']);
});
async function fixture(t,{jobs=null,cashPublications=null}={}) {
  const state={session:session(),calls:0,csrf:true,available:true,password:null},app=express();app.use(express.json({limit:'16kb'}));
  const runtime={context:async get=>({available:state.available,projection:buildDataImportProjection(await get()),message:state.available?'ready':'Protected key unavailable'}),
    list:async get=>{await get();return {items:[]};},overview:async get=>{await get();return {items:[],complete:true};},sourceOperation:async(get,_id,action,body)=>{await get();state.calls++;return {action,body};},
    upload:async(get,{buffer,kind,fileName,password,onStarted})=>{await get();state.calls++;state.kind=kind;state.fileName=fileName;state.password=password;assert.ok(Buffer.isBuffer(buffer));onStarted({id:'a'.repeat(64),status:'reading'});buffer.fill(0);}};
  const mappings={operation:async(get,action,body)=>{await get();state.calls++;return {action,body};}};
  registerDataImportRoutes(app,{runtime,mappings,jobs,cashPublications,requireSession(_r,permission){if(!state.session)throw Object.assign(new Error('private'),{status:401});
    if(!state.session.permissions.includes(permission))throw Object.assign(new Error('private'),{status:403});return state.session;},
    refreshSession:async()=>state.session,assertCsrf(){if(!state.csrf)throw Object.assign(new Error('csrf-secret'),{status:403});}});
  const listener=app.listen(0,'127.0.0.1');await new Promise(r=>listener.once('listening',r));
  t.after(()=>new Promise(r=>listener.close(r)));
  const request=(url,options={})=>fetch(`http://127.0.0.1:${listener.address().port}${url}`,options);
  return {state,request};
}

test('background upload acknowledges durable acceptance before any reader work and protects its controls',async t=>{
  let durable=false,admitted=false,held=false,released=false;
  const jobs={beginUpload(){admitted=true;held=true;return ()=>{held=false;released=true;};},
    async enqueue(get,{buffer}){assert.ok(held);assert.ok(Buffer.isBuffer(buffer));await get();durable=true;return {id:'a'.repeat(64),status:'queued',background:{status:'queued'}};},
    overlay:async source=>source,async action(get,id,action){await get();return {id,action};}};
  const f=await fixture(t,{jobs}),res=await f.request('/api/data-import/upload/trade',{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.alloc(4096)});
  assert.equal(res.status,202);assert.equal((await res.json()).background.status,'queued');assert.ok(durable&&admitted&&released);assert.equal(f.state.calls,0);
  f.state.available=false;const context=await (await f.request('/api/data-import/context')).json();
  assert.equal(context.available,false);assert.equal(context.message,'Protected key unavailable');
  f.state.csrf=false;assert.equal((await f.request('/api/data-import/sources/'+ 'a'.repeat(64)+'/pause',{method:'POST'})).status,403);
  assert.equal((await f.request('/api/data-import/sources/'+ 'a'.repeat(64)+'/retry',{method:'POST'})).status,403);
});

test('permanent source deletion has a separate CSRF boundary and applied sources do not expose its control',async t=>{
 let calls=0;const f=await fixture(t,{jobs:{deleteSource:async(get,id,input,preview)=>{await get();calls++;return {id,preview,revision:input.expectedRevision};}}});
 const url='/api/data-import/sources/'+'a'.repeat(64),options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:4})};
 assert.equal((await (await f.request(url+'/delete-preview',options)).json()).preview,true);
 assert.equal((await (await f.request(url+'/delete',options)).json()).preview,false);
 f.state.csrf=false;assert.equal((await f.request(url+'/delete',options)).status,403);assert.equal(calls,2);
 assert.doesNotMatch(UI.renderSource({status:'applied',tables:[]},{prepare:true}),/data-i-delete-source/);
 assert.match(UI.renderSource({status:'deleting',tables:[]},{prepare:true}),/Endgültige Löschung fortsetzen/);
});

test('background progress explains automatic retry without asking for another upload and escapes its error',()=>{
  const html=UI.renderSource({kind:'trade',status:'interrupted',error:'IMPORT_SOURCE_READ_TIMEOUT',tables:[],background:{status:'retrying',retries:1,maxRetries:3,nextAt:'2026-09-14T10:00:00.000Z',error:'<script>bad</script>'}},{prepare:true});
  assert.match(html,/kein erneuter Upload nötig/);assert.doesNotMatch(html,/Bitte denselben Dateistand erneut auswählen|<script>/);
  assert.match(html,/data-i-job="pause"/);
});

test('source count approval has a separate CSRF protected idle-only endpoint',async t=>{
  let busy=false,idle=0;
  const f=await fixture(t,{jobs:{async assertIdle(){idle++;if(busy)throw Object.assign(new Error(),{code:'IMPORT_SOURCE_BUSY',status:409});}}});
  const url='/api/data-import/sources/'+'a'.repeat(64)+'/approve-counts';
  const options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:4})};
  const response=await f.request(url,options);assert.equal(response.status,200);
  assert.equal((await response.json()).action,'approve-counts');assert.match(response.headers.get('cache-control'),/private, no-store/);
  f.state.csrf=false;assert.equal((await f.request(url,options)).status,403);assert.equal(idle,1);assert.equal(f.state.calls,1);
  f.state.csrf=true;busy=true;assert.equal((await f.request(url,options)).status,409);assert.equal(f.state.calls,1);
  f.state.session=null;assert.equal((await f.request(url,options)).status,401);assert.equal(f.state.calls,1);
});

test('issue preview is CSRF protected, never cached and available while the import is busy',async t=>{
 let idle=0;const f=await fixture(t,{jobs:{async assertIdle(){idle++;throw Object.assign(new Error(),{code:'IMPORT_SOURCE_BUSY',status:409});}}});
 const url='/api/data-import/sources/'+'a'.repeat(64)+'/issues',options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({runId:'b'.repeat(64),limit:25})};
 const response=await f.request(url,options);assert.equal(response.status,200);assert.equal((await response.json()).action,'issues');assert.equal(idle,0);
 assert.match(response.headers.get('cache-control'),/private, no-store/);
 f.state.csrf=false;assert.equal((await f.request(url,options)).status,403);assert.equal(f.state.calls,1);
 f.state.csrf=true;f.state.session=null;assert.equal((await f.request(url,options)).status,401);assert.equal(f.state.calls,1);
});

test('background takeover admission is a separate authenticated CSRF action, while its worker excludes interactive mutations',async t=>{
  let admitted=0;
  const jobs={async enqueueApply(get,id,input){await get();admitted++;return {id,background:{phase:'applying'},revision:input.expectedRevision};},
    async assertIdle(){throw Object.assign(new Error(),{code:'IMPORT_SOURCE_BUSY',status:409});}};
  const f=await fixture(t,{jobs}),url='/api/data-import/sources/'+'a'.repeat(64),options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:4})};
  assert.equal((await f.request(url+'/apply-background',options)).status,200);assert.equal(admitted,1);
  f.state.csrf=false;assert.equal((await f.request(url+'/apply-background',options)).status,403);assert.equal(admitted,1);
  f.state.csrf=true;assert.equal((await f.request(url+'/undo',options)).status,409);assert.equal(f.state.calls,0);
  const html=UI.renderSource({kind:'trade',status:'applying',currentStep:{table:'ARTIKEL_BILDER_V2',phase:'rechecking'},tables:[{name:'table',declaredRows:100,run:{receivedRows:100,status:'applying',counts:{applied:25},gates:[]}}],background:{phase:'applying',status:'applying'}},{prepare:true,apply:true});
  assert.match(html,/25 \/ 100 Zeilen/);assert.match(html,/Sie können den GP schließen/);assert.match(html,/Übernahme pausieren/);assert.match(html,/Prüfung wird vorbereitet/);
});

test('cash takeover HTTP acknowledges the durable job instead of holding the request open for publication',async t=>{
  let admitted=0,published=0;
  const id='b'.repeat(64),input={sourceId:id,expectedRevision:0};
  const f=await fixture(t,{jobs:{async enqueueCashApply(get,body){await get();assert.deepEqual(body,input);admitted++;return {id,background:{status:'queued',phase:'applying'}};}},
    cashPublications:{async operation(){published++;throw new Error('Publication belongs to the background worker');}}});
  const send=()=>f.request('/api/data-import/cash/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  const response=await send();assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/private, no-store/);
  assert.equal((await response.json()).background.status,'queued');assert.equal(admitted,1);assert.equal(published,0);
  f.state.csrf=false;assert.equal((await send()).status,403);
  f.state.csrf=true;f.state.session=null;assert.equal((await send()).status,401);assert.equal(admitted,1);assert.equal(published,0);
});

test('legacy direct Apply and manual cash activation use the guarded job admissions and sanitize archive failures',async t=>{
 let direct=0,manual=0;const code='IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED';
 const f=await fixture(t,{jobs:{async assertIdle(){},async enqueueApply(){direct++;throw Object.assign(new Error('private/path/key/password'),{code,status:409});},
   async activateCashPublication(){manual++;throw Object.assign(new Error('private/path/key/password'),{code:'IMPORT_SOURCE_ARCHIVE_INVALID',status:503});}},
   cashPublications:{operation(){throw new Error('unguarded publication must never run');}}});
 const options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:4})};
 const apply=await f.request('/api/data-import/sources/'+'a'.repeat(64)+'/apply',options),message=await apply.json();
 assert.equal(apply.status,409);assert.equal(message.code,code);assert.match(message.error,/dieselbe Access-Datei erneut hochladen/);assert.doesNotMatch(message.error,/private\/path|password/);assert.equal(direct,1);assert.equal(f.state.calls,0);
 const activate=await f.request('/api/data-import/cash/activate',options),failure=await activate.json();assert.equal(activate.status,503);assert.match(failure.error,/Verwaltung verständigen/);assert.doesNotMatch(failure.error,/private\/path|password/);assert.equal(manual,1);
 f.state.csrf=false;assert.equal((await f.request('/api/data-import/cash/activate',options)).status,403);assert.equal(manual,1);
});
test('Productive Block 1: routes require personal company rights, CSRF and no-store, with no role-only grants',async t=>{
  const f=await fixture(t);let res=await f.request('/api/data-import/context');assert.equal(res.status,200);assert.match(res.headers.get('cache-control'),/no-store/);
  f.state.csrf=false;res=await f.request('/api/data-import/sources/search',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});assert.equal(res.status,403);
  f.state.session.isEmployee=false;assert.equal((await f.request('/api/data-import/context')).status,403);
  assert.ok(DATA_IMPORT_PERMISSION_CATALOG.every(p=>!p.eligibleRoles.includes('manager')&&!p.eligibleRoles.includes('it_admin')));
});
test('Productive Block 1: upload is authenticated before accepting large bodies and returns 202 with no credentials',async t=>{
  const f=await fixture(t),options={method:'POST',headers:{'Content-Type':'application/octet-stream','X-Import-Password':Buffer.from('Synthetisch-ä').toString('base64')},body:Buffer.alloc(4096)};
  const res=await f.request('/api/data-import/upload/cash',options);assert.equal(res.status,202);assert.equal(f.state.password,'Synthetisch-ä');
  assert.doesNotMatch(await res.text(),/Synthetisch|Password/);
  f.state.csrf=false;assert.equal((await f.request('/api/data-import/upload/cash',options)).status,403);assert.equal(f.state.calls,1);
  f.state.csrf=true;f.state.session.permissions=f.state.session.permissions.filter(p=>p!==P.PREPARE);
  assert.equal((await f.request('/api/data-import/upload/cash',options)).status,403);
});
test('Productive Block 1: wrong kinds, compression, MIME and missing vault cannot enter the reader',async t=>{
  const f=await fixture(t),send=(kind,headers={})=>f.request(`/api/data-import/upload/${kind}`,{method:'POST',headers:{'Content-Type':'application/octet-stream',...headers},body:Buffer.alloc(4096)});
  assert.equal((await send('all')).status,422);assert.equal((await send('trade',{'Content-Encoding':'gzip'})).status,422);
  assert.equal((await send('trade',{'Content-Type':'text/plain'})).status,422);
  f.state.available=false;assert.equal((await send('cash')).status,503);assert.equal(f.state.calls,0);
});

test('Central imports: all six supported source kinds use the same protected upload route',async t=>{
  const f=await fixture(t),options={method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.alloc(4096)};
  for(const kind of ['cash','trade','bestell','weum','inventur','lieferantenrechnungen']) {
    const result=await f.request(`/api/data-import/upload/${kind}`,options);
    assert.equal(result.status,202);assert.equal(f.state.kind,kind);
    assert.deepEqual(await result.json(),{id:'a'.repeat(64),status:'reading'});
  }
  f.state.csrf=false;
  assert.equal((await f.request('/api/data-import/upload/bestell',options)).status,403);
  assert.equal(f.state.calls,6);
});

test('upload preserves a Unicode basename for both direct and background imports and rejects malformed names',async t=>{
  const send=(f,name)=>f.request('/api/data-import/upload/cash',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Import-File-Name':name},body:Buffer.alloc(4096)});
  const direct=await fixture(t);
  assert.equal((await send(direct,encodeURIComponent('C:\\fakepath\\Kassen_Umsätze 16.09.accdb'))).status,202);
  assert.equal(direct.state.fileName,'Kassen_Umsätze 16.09.accdb');
  for(const name of ['%broken',encodeURIComponent('wrong.txt'),encodeURIComponent('Kasse\u0000.accdb')])assert.equal((await send(direct,name)).status,422);
  assert.equal(direct.state.calls,1);
  let received;
  const background=await fixture(t,{jobs:{beginUpload(){return()=>{};},async enqueue(get,input){await get();received=input.fileName;return{id:'a'.repeat(64),status:'queued'};}}});
  assert.equal((await send(background,encodeURIComponent('Kassen_Umsätze.accdb'))).status,202);
  assert.equal(received,'Kassen_Umsätze.accdb');
});

test('source overview shows two columns with the date from contents, never the processing or upload date',()=>{
  const items=[{id:'one',kind:'cash',fileName:'Kasse <script>.accdb',createdAt:'2026-09-14T10:00:00.000Z',updatedAt:'2026-09-16T11:12:00.000Z',status:'ready',complete:true,contentDate:{status:'complete',value:'2026-09-12T23:58:01.000'}},
    {id:'two',kind:'bestell',createdAt:'2026-09-13T10:00:00.000Z',status:'reading'}];
  const html=UI.renderSources(items,'one');
  assert.match(html,/<th scope="col">Datenquelle<\/th><th scope="col">Datenstand<\/th>/);
  assert.match(html,/datetime="2026-09-12T23:58:01.000">12.09.2026/);assert.match(html,/aria-current="true"/);
  assert.match(html,/Trade_DatenBestell.accdb/);assert.match(html,/ohne Originalnamen/);
  assert.doesNotMatch(html,/14.09.2026|16.09.2026|2026-09-16|2026-09-14|<script>/);
  assert.match(UI.renderSources([]),/Noch keine/);
  assert.equal(UI.contentDate({complete:true}), 'Noch nicht ermittelt');
  assert.equal(UI.contentDate({complete:true,active:true,background:{phase:'content-date'}}), 'Wird ermittelt …');
  assert.equal(UI.contentDate({complete:true,active:false,background:{phase:'content-date',status:'failed'}}), 'Noch nicht ermittelt');
  assert.equal(UI.contentDate({complete:true,contentDate:{status:'complete',value:null}}),'Kein fachliches Datum');
});

test('database overview keeps one row per source, distinguishes business date/upload/status and only enables supported authorized uploads',()=>{
 const {SOURCE_CATALOG}=require('../lib/data-import-source-catalog');
 const source={id:'one',kind:'weum',fileName:'WEUM <script>.accdb',createdAt:'2026-09-25T10:00:00.000Z',updatedAt:'2099-12-31T10:00:00.000Z',status:'ready',complete:true,contentDate:{status:'complete',value:'2026-09-18T23:00:00.000'}};
 const context={sourceCatalog:SOURCE_CATALOG,available:true,projection:{prepare:true}};
 const html=UI.renderOverview([source],'one',context);
 assert.match(html,/Datenbank<\/th>.*Datenstand<\/th>.*Hochgeladen am<\/th>.*Status<\/th>.*Aktion<\/th>/);
 assert.match(html,/18.09.2026/);assert.match(html,/datetime="2026-09-25T10:00:00.000Z"/);assert.doesNotMatch(html,/2099|<script>/);
 assert.equal((html.match(/data-i-upload="/g)||[]).length,6);assert.match(html,/data-i-upload="weum"/);assert.match(html,/data-i-upload="inventur"/);
 assert.doesNotMatch(html,/data-i-upload="(?:email|fehler|rio|belieferung)"/);assert.match(html,/Lokal behalten/);assert.match(html,/aria-current="true"/);
 const readOnly=UI.renderOverview([],null,{...context,projection:{prepare:false}});
 assert.equal((readOnly.match(/hochladen" disabled/g)||[]).length,6);
 assert.match(UI.renderOverview([],null,context,false),/Ältere Importe noch ungeprüft/);
 assert.doesNotMatch(UI.renderOverview([],null,context,false),/Noch nicht hochgeladen/);
});

test('overview route retains personal authorization and private no-store responses',async t=>{
 const f=await fixture(t);const response=await f.request('/api/data-import/overview');
 assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/private, no-store/);assert.deepEqual(await response.json(),{items:[],complete:true});
 f.state.session.permissions=[];assert.equal((await f.request('/api/data-import/overview')).status,403);
});

test('row upload keeps its chosen database and rejects a mismatched filename before sending any bytes',async()=>{
 const {SOURCE_CATALOG}=require('../lib/data-import-source-catalog');
 const fields=Object.fromEntries(['next','sources','detail','message','log','form','kind','kind-hint','file','password','file-name','upload','upload-title'].map(n=>[n,{hidden:true,innerHTML:'',textContent:'',value:'',files:[],dataset:{},hasAttribute:()=>false,querySelector:()=>null,replaceChildren(){},click(){this.clicked=true;}}]));
 const handlers={},uploads=[],body={innerHTML:'',querySelector:s=>fields[/data-i="([^"]+)"/.exec(s)?.[1]],addEventListener:(n,h)=>handlers[n]=h,removeEventListener(){},replaceChildren(){}};
 const root={open:true,querySelector:()=>body,addEventListener(){},removeEventListener(){}};
 const context={sourceCatalog:SOURCE_CATALOG,available:true,maxBytes:512*1024*1024,projection:{prepare:true},backgroundEnabled:true};
 const view=UI.mount(root,{api:async(url,options)=>{
  if(url.endsWith('/context'))return context;
  if(url.endsWith('/overview'))return {items:[],complete:true};
  if(url.endsWith('/sources/search'))return {items:[],next:null};
  if(url.includes('/upload/')){uploads.push({url,options});return{id:'new'};}
  return{id:'new',kind:'weum',status:'queued',tables:[]};
 }});
 await new Promise(r=>setImmediate(r));
 await handlers.click({target:{closest:()=>({dataset:{iUpload:'weum'},hasAttribute:()=>false})}});
 assert.equal(fields.kind.value,'weum');assert.equal(fields.file.clicked,true);assert.equal(fields.upload.hidden,false);
 fields.file.files=[{name:'Kassen_Umsätze.accdb',size:4096}];
 handlers.change({target:fields.file});assert.equal(fields.kind.value,'weum');
 await handlers.submit({target:fields.form,preventDefault(){}});assert.equal(uploads.length,0);assert.match(fields.message.textContent,/andere.*Datenbank/);
 fields.file.files=[{name:'WEUM.accdb',size:4096}];
 await handlers.submit({target:fields.form,preventDefault(){}});
 assert.equal(uploads.length,1);assert.equal(uploads[0].url,'/api/data-import/upload/weum');assert.equal(fields.upload.hidden,true);assert.equal(fields.password.value,'');
 view.destroy();
});

test('temporary file deletion uses its own CSRF-protected route, without a GP-source deletion operation',async t=>{
  let calls=0;
  const f=await fixture(t,{jobs:{deleteUpload:async(get,id,input)=>{await get();calls++;return{id,revision:input.expectedRevision,uploadFileAvailable:false};}}});
  const url='/api/data-import/sources/'+'a'.repeat(64)+'/delete-upload',options={method:'POST',headers:{'Content-Type':'application/json'},body:'{"expectedRevision":4}'};
  f.state.csrf=false;assert.equal((await f.request(url,options)).status,403);assert.equal(calls,0);
  f.state.csrf=true;const result=await f.request(url,options);assert.equal(result.status,200);assert.equal((await result.json()).uploadFileAvailable,false);
  assert.equal(f.state.calls,0);assert.equal(calls,1);
  const html=UI.renderSource({kind:'trade',status:'interrupted',tables:[],uploadFileAvailable:true,background:{status:'paused',phase:'reading'}},{prepare:true});
  assert.match(html,/>Access-Datei löschen<\/button>/);assert.match(html,/Daten und Importprotokolle im GP bleiben erhalten/);
  assert.doesNotMatch(UI.renderSource({kind:'trade',status:'applied',complete:true,tables:[],uploadFileAvailable:false},{prepare:true}),/data-i-delete-upload/);
});

test('selecting an older uploaded database retains its table page and selected row',async()=>{
  const fields=Object.fromEntries(['next','sources','detail','message','log'].map(name=>[name,{hidden:true,innerHTML:'',textContent:'',dataset:{},hasAttribute:()=>false,querySelector:()=>null,replaceChildren(){}}]));
  const handlers={},requests=[],next={beforeAt:'2026-09-15T00:00:00.000Z',beforeId:'a'.repeat(64)};
  const source={id:'b'.repeat(64),kind:'trade',createdAt:'2026-09-14T00:00:00.000Z',status:'ready',tables:[]};
  const body={innerHTML:'',querySelector:s=>fields[/data-i="([^"]+)"/.exec(s)?.[1]],addEventListener:(n,h)=>handlers[n]=h,removeEventListener(){},replaceChildren(){}};
  const root={open:true,querySelector:()=>body,addEventListener(){},removeEventListener(){}};
  const view=UI.mount(root,{api:async(url,options)=>{
    if(url.endsWith('/context'))return{available:true,projection:{read:true},message:'Test'};
    if(url.endsWith('/sources/search')){const input=JSON.parse(options.body);requests.push(input);return{items:input.beforeId?[source]:[],next:input.beforeId?null:next};}
    return source;
  }});
  await new Promise(r=>setImmediate(r));
  await handlers.click({target:{closest:()=>fields.next}});
  const button={hasAttribute:()=>false,dataset:{iSource:source.id}};
  await handlers.click({target:{closest:()=>button}});
  assert.deepEqual(requests,[{},next,next]);assert.match(fields.sources.innerHTML,/aria-current="true"/);
  view.destroy();
});
test('Productive Block 1: real isolated reader reports malformed ACE files without leaking reader internals',async()=>{
  const buffer=Buffer.alloc(4096);buffer.write('Standard ACE DB',4);buffer[0x14]=3;
  await assert.rejects(streamTradeFotoFullSource({buffer,kind:'cash',onMessage:()=>{},timeoutMs:10000}),e=>/^IMPORT_/.test(e.code)&&!/SELECT|password/i.test(e.message));
});

test('Central imports: the reader consumes owned upload bytes without detaching neighboring data',async()=>{
  const makeHeader=buffer=>{buffer.fill(0);buffer.write('Standard ACE DB',4);buffer[0x14]=3;return buffer;};
  const owned=makeHeader(Buffer.alloc(4096));
  const reading=streamTradeFotoFullSource({buffer:owned,kind:'bestell',consumeBuffer:true,onMessage:()=>{},timeoutMs:10000});
  assert.equal(owned.byteLength,0);
  await assert.rejects(reading,e=>/^IMPORT_/.test(e.code));
  const allocation=Buffer.alloc(4160,29),slice=makeHeader(allocation.subarray(32,4128));
  const slicedReading=streamTradeFotoFullSource({buffer:slice,kind:'bestell',consumeBuffer:true,onMessage:()=>{},timeoutMs:10000});
  assert.equal(slice.byteLength,4096);assert.ok(slice.every(byte=>byte===0));
  assert.ok(allocation.subarray(0,32).every(byte=>byte===29));
  assert.ok(allocation.subarray(4128).every(byte=>byte===29));
  await assert.rejects(slicedReading,e=>/^IMPORT_/.test(e.code));
});
test('Productive Block 1: preview markup escapes fields, exposes blocked counts, and cannot activate itself',()=>{
  const html=UI.renderSource({kind:'trade',fileSha256:'<script>secret</script>',status:'needs_review',tables:[{name:'<img>',declaredRows:2,run:{id:'a',receivedRows:1,status:'needs_review',counts:{invalid:1},gates:['SOURCE_ROW_COUNT_MISMATCH']}}],activationEnabled:false},{});
  assert.doesNotMatch(html,/<script>|<img>/);assert.match(html,/SOURCE_ROW_COUNT_MISMATCH/);assert.match(html,/data-i-action="apply" disabled/);
  const app=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');assert.match(app,/dataImportWorkspace\?\.destroy/);
  const ui=fs.readFileSync(path.join(__dirname,'../public/data-import.js'),'utf8');assert.doesNotMatch(ui,/localStorage|sessionStorage/);
  assert.match(ui,/visibilitychange/);assert.match(ui,/controller\?\.abort/);
  const server=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');assert.equal(server.split('...DATA_IMPORT_PERMISSION_CATALOG').length-1,2);
  assert.match(server,/createDataImportRuntime\(\{[^}]*allowApply: true, sharedPayloads: true/);assert.match(server,/refreshSession: async \(request\) => loadPortalSessionFromRequest\(request, \{\s+touch: false,/);
});

test('compact cash preview shows full history and value verification without unsupported row undo or audit actions',()=>{
  const html=UI.renderSource({kind:'cash',storage:'cash-compact-v1',scope:'full',fileSha256:'a'.repeat(64),status:'ready',complete:true,
    verifiedRows:3,activationEnabled:false,tables:[{name:'Umsatz_KASSE',declaredRows:3,run:{id:'b'.repeat(64),receivedRows:3,status:'ready',counts:{},gates:[]}}]},
    {read:true,prepare:true,apply:true,undo:true});
  assert.match(html,/Gesamte Kassenhistorie · alle Zeiträume/);
  assert.match(html,/3 gespeicherte Zeilen vollständig zurückgelesen/);
  assert.match(html,/data-i-publish/);assert.match(html,/data-i-action="apply"/);
  assert.match(html,/data-i-rows=/);assert.doesNotMatch(html,/data-i-log=|data-i-undo-preview=/);
});

test('a file in the plain tables shows what it changes, who decided and what undo can do',()=>{
  const table=(name,counts,more={})=>({name,declaredRows:5,run:{id:'b'.repeat(64),receivedRows:5,expectedRows:5,status:'ready',counts,gates:[]},...more});
  const source={id:'a'.repeat(64),kind:'trade',storage:'access-tables-v1',status:'ready',complete:true,revision:3,activationEnabled:true,fileSha256:'c'.repeat(64),
    tables:[table('KUNDEN',{create:1,update:2,unchanged:1000}),table('Marken',{create:3})],publication:{current:false,undoAvailable:false}};
  const projection={read:true,prepare:true,apply:true,undo:true},show=(more={},rights=projection)=>UI.renderSource({...source,...more},rights);
  assert.match(show(),/4 neue · 2 geänderte · 1.000 unveränderte Zeilen/);assert.match(show(),/data-i-action="apply" >Übernehmen/);
  // Another count in the file itself: nothing is taken over until a person agrees.
  const held=[{...table('<b>KUNDEN',{}),declaredRows:7,run:{...table('x',{}).run,status:'needs_review',gates:['SOURCE_ROW_COUNT_MISMATCH']}}];
  const waiting=show({status:'needs_review',tables:held});
  assert.match(waiting,/&lt;b&gt;KUNDEN: 5 Zeilen gelesen, laut Datei 7/);assert.match(waiting,/data-i-action="approve-counts" >Gelesene Zeilen trotzdem verwenden/);assert.match(waiting,/data-i-action="apply" disabled/);
  assert.match(show({status:'needs_review',tables:held},{...projection,apply:false}),/data-i-action="approve-counts" disabled/);
  const approved=show({tables:[table('KUNDEN',{},{acceptedCount:{readable:5,declared:7,by:'<i>9',at:'2026-12-28T10:00:00.000Z'}})]});
  assert.match(approved,/5 gelesene statt 7 angegebener Zeilen bestätigt/);assert.match(approved,/Personalnummer &lt;i&gt;9/);assert.doesNotMatch(approved,/approve-counts/);
  // Undo always means the newest state, and the very first one has none before it.
  const undo=(publication,status='applied')=>/data-i-action="undo" (disabled)?/.exec(show({status,publication}))[1]!=='disabled';
  assert.deepEqual([undo({current:true,undoAvailable:true}),undo({current:true,undoAvailable:false}),undo({current:false,undoAvailable:false}),undo({current:false,undoAvailable:false},'reverting')],[true,false,false,true]);
  assert.match(show({status:'applied',publication:{current:true,undoAvailable:false}}),/Dieser Stand ist der erste im neuen Speicher/);
  const former=show({status:'applied',publication:{current:false,undoAvailable:false}});assert.match(former,/Übernommen · inzwischen ersetzt/);assert.match(former,/nur der zuletzt übernommene Stand/);
  // The old preview of an undo reads the former storage and has no meaning here.
  const done={status:'applied',publication:{current:true,undoAvailable:true},tables:[table('KUNDEN',{},{run:{...table('x',{}).run,status:'applied'}})]};
  assert.doesNotMatch(show(done),/data-i-undo-preview/);assert.match(show({...done,storage:undefined}),/data-i-undo-preview/);
  assert.doesNotMatch(show(),/ältere Datensätze/);assert.match(show({tables:[table('WE',{},{former:1200}),table('Reparatur',{},{former:34})]}),/1.234 ältere Datensätze stehen nicht mehr in dieser Datei/);
  // Interrupted, replaced and refused files explain themselves without codes.
  assert.match(show({status:'interrupted',complete:false,error:'IMPORT_SOURCE_INTERRUPTED'}),/Der bisherige Datenstand gilt weiter/);
  assert.match(show({status:'interrupted',complete:false,error:'IMPORT_SOURCE_SUPERSEDED'}),/Inzwischen wurde eine andere Datei dieser Datenbank eingelesen oder der letzte Import zurückgenommen/);
  const refused=show({kind:'cash',status:'interrupted',complete:false,error:'IMPORT_FIELD_INVALID',errorAt:{table:'<u>Umsatz_KASSE',row:1234}});
  assert.match(refused,/&lt;u&gt;Umsatz_KASSE, Zeile 1.234/);assert.doesNotMatch(refused,/<u>/);
});

test('cash uses one apply action, keeps mapping controls in details and shows the persisted active state',async()=>{
  const source={id:'a'.repeat(64),kind:'cash',storage:'cash-compact-v1',status:'ready',complete:true,revision:9,tables:[],
    cashPublication:{active:false,available:true,revision:2}};
  const projection={read:true,prepare:true,apply:true};
  const html=UI.renderSource(source,projection),main=html.split('<details class="data-import-technical">')[0];
  assert.match(main,/data-i-action="apply" >Übernehmen/);assert.doesNotMatch(main,/data-i-publish/);
  assert.match(UI.renderSource(source,{...projection,apply:false}),/data-i-action="apply" disabled/);
  const fields=Object.fromEntries(['next','sources','detail','message','log','stop'].map(name=>[name,{hidden:true,innerHTML:'',textContent:'',dataset:{},querySelector:()=>null,replaceChildren(){},setAttribute(){},removeAttribute(){}}]));
  const handlers={},calls=[];let confirmations=0;
  const body={innerHTML:'',querySelector:s=>fields[/data-i="([^"]+)"/.exec(s)?.[1]],addEventListener:(n,h)=>handlers[n]=h,removeEventListener(){},replaceChildren(){}};
  const root={open:true,querySelector:()=>body,addEventListener(){},removeEventListener(){}};
  const view=UI.mount(root,{confirmAction:()=>{confirmations++;return true;},api:async(url,options)=>{
    calls.push(url);
    if(url==='/api/data-import/context')return{available:true,projection,backgroundEnabled:true};
    if(url.endsWith('/sources/search'))return{items:[source],next:null};
    if(url==='/api/data-import/cash/apply'){
      assert.deepEqual(JSON.parse(options.body),{sourceId:source.id,expectedRevision:2});
      source.cashPublication={active:true,available:true,revision:3};return{revision:3};
    }
    assert.equal(url,'/api/data-import/sources/'+source.id);return source;
  }});
  await new Promise(resolve=>setImmediate(resolve));
  const click=dataset=>handlers.click({target:{closest:()=>({dataset,hasAttribute:()=>false})}});
  await click({iSource:source.id});await click({iAction:'apply'});
  assert.equal(confirmations,1);assert.equal(calls.filter(url=>url==='/api/data-import/cash/apply').length,1);
  assert.ok(calls.every(url=>!url.endsWith('/preview')&&!url.endsWith('/activate')&&!url.endsWith('/apply-background')));
  assert.match(fields.detail.innerHTML,/Übernommen/);assert.doesNotMatch(fields.detail.innerHTML,/data-i-delete-source/);
  assert.match(fields.message.textContent,/Kassenstand übernommen/);
  assert.match(UI.renderOverview([source],source.id,{available:true,projection}),/>Übernommen</);
  view.destroy();
});
test('Productive Block 1: closing an account view cancels reads and ignores late private context',async()=>{
  let resolve;const wait=new Promise(r=>resolve=r),handlers={},body={textContent:'',querySelector:()=>null,replaceChildren(){this.textContent='';},addEventListener(){},removeEventListener(){}};
  const root={open:true,querySelector:()=>body,addEventListener:(n,f)=>handlers[n]=f,removeEventListener:n=>delete handlers[n]};
  let signal;const ui=UI.mount(root,{api:(_url,options)=>{signal=options.signal;return wait;}});ui.destroy();assert.equal(signal.aborted,true);
  resolve({available:false,message:'private late response'});await new Promise(r=>setImmediate(r));assert.equal(body.textContent,'');
});

test('Productive Block 2: mapping endpoints retain authentication, CSRF and private response boundaries',async t=>{
  const f=await fixture(t);
  const get=await f.request('/api/data-import/mappings/context');assert.equal(get.status,200);assert.match(get.headers.get('cache-control'),/private, no-store/);
  const post=action=>f.request('/api/data-import/mappings/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table:'KUNDEN'})});
  for(const action of ['search','targets','preview','apply','undo'])assert.equal((await post(action)).status,200);
  const before=f.state.calls;f.state.csrf=false;assert.equal((await post('apply')).status,403);assert.equal(f.state.calls,before);
  f.state.csrf=true;f.state.session.sessionKind='organization';assert.equal((await post('preview')).status,403);assert.equal(f.state.calls,before);
});

test('Productive Block 2: mapping UI escapes imported values and requires explicit decisions before confirming',()=>{
  const row={id:'source',revision:1,table:'KUNDEN',number:'000419',label:'<img onerror=secret>',customer:{firstName:'<script>secret</script>'},candidate:{id:'crm',revision:2,label:'Existing'},binding:null};
  const rows=MappingUI.renderRows([row]);assert.doesNotMatch(rows,/<img|<script/);assert.match(rows,/Sortierung der aktuellen Seite/);
  const editor=MappingUI.renderEditor(row,{write:true},false);assert.doesNotMatch(editor,/<img|<script/);assert.match(editor,/Nicht angegeben/);assert.doesNotMatch(editor, /data-m="type" required/);
  assert.match(editor,/Vorhandene CRM-Karte ausdrücklich verbinden/);assert.match(editor,/data-m="apply"[^>]*disabled/);
  const readOnly=MappingUI.renderEditor(row,{write:false},false);assert.doesNotMatch(readOnly,/data-m="edit"/);
  const source=fs.readFileSync(path.join(__dirname,'../public/import-mappings.js'),'utf8');assert.doesNotMatch(source,/localStorage|sessionStorage/);
  assert.match(source,/planHash: plan.planHash/);assert.match(source,/ticket === generation/);assert.match(source,/visibilitychange/);
  const server=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');assert.match(server,/createDataImportMappingRuntime\(\{[^}]*allowMapping: false/);
  assert.match(server,/createManagedSalesHistoryRuntime\(\{[^}]*cashEnabled: true, retainCompletedAnalyses: false/);
});

test('Productive Block 2: late mapping context is discarded after account view destruction',async()=>{
  let resolve;const response=new Promise(r=>resolve=r),handlers={};
  const body={textContent:'',querySelector:()=>null,replaceChildren(){this.textContent='';},addEventListener:(n,f)=>handlers[n]=f,removeEventListener:n=>delete handlers[n]};
  const root={open:true,querySelector:()=>body,addEventListener(){},removeEventListener(){}};
  let signal;const ui=MappingUI.mount(root,{api:(_url,options)=>{signal=options.signal;return response;}});ui.destroy();assert.equal(signal.aborted,true);
  resolve({projection:{read:false},message:'private late data'});await new Promise(r=>setImmediate(r));assert.equal(body.textContent,'');
});

test('Productive Block 2: closing during context loading permits a fresh reopen without resurrecting the old reply',async()=>{
  for(const module of [MappingUI,require('../public/sales-history')]) {
    let resolve,calls=0;const pending=new Promise(r=>resolve=r),events={};
    const body={textContent:'',querySelector:()=>null,replaceChildren(){this.textContent='';},addEventListener(){},removeEventListener(){}};
    const root={open:true,querySelector:()=>body,addEventListener:(n,f)=>events[n]=f,removeEventListener:n=>delete events[n],removeAttribute(){}};
    const ui=module.mount(root,{api:()=>++calls===1?pending:Promise.resolve({available:false,projection:{read:false},message:'fresh context'})});
    root.open=false;events.toggle();root.open=true;events.toggle();await new Promise(r=>setImmediate(r));assert.equal(calls,2);
    const text=body.textContent;resolve({available:false,projection:{read:false},message:'obsolete private context'});await new Promise(r=>setImmediate(r));assert.equal(body.textContent,text);
    ui.destroy();assert.equal(body.textContent,'');
  }
});

test('batch takeover route forwards one decision for several sources and announces an upload series',async t=>{
  const seen=[];
  const jobs={beginUpload(options){seen.push(['begin',options]);return()=>{};},async enqueue(get){await get();return{id:'a'.repeat(64),status:'queued'};},
    async enqueueBatch(get,input){await get();seen.push(['batch',input]);return{batchId:'b'.repeat(32),items:[{id:input.sourceIds[0],kind:'trade',fileName:null,queued:true,after:'apply'}]};}};
  const f=await fixture(t,{jobs});
  const context=await (await f.request('/api/data-import/context')).json();assert.equal(context.batchEnabled,true);
  const body=JSON.stringify({sourceIds:['a'.repeat(64)],notify:true});
  const response=await f.request('/api/data-import/batch',{method:'POST',headers:{'Content-Type':'application/json'},body});
  assert.equal(response.status,200);assert.equal((await response.json()).batchId,'b'.repeat(32));
  assert.deepEqual(seen,[['batch',{sourceIds:['a'.repeat(64)],notify:true}]]);
  f.state.csrf=false;assert.equal((await f.request('/api/data-import/batch',{method:'POST',headers:{'Content-Type':'application/json'},body})).status,403);f.state.csrf=true;
  const upload=more=>f.request('/api/data-import/upload/trade',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Import-File-Name':'Trade_Daten.accdb',...(more?{'X-Import-More-Files':more}:{})},body:Buffer.alloc(4096,3)});
  seen.length=0;
  assert.equal((await upload('1')).status,202);assert.equal((await upload('yes')).status,202);assert.equal((await upload()).status,202);
  assert.deepEqual(seen,[['begin',{moreFiles:true}],['begin',{moreFiles:false}],['begin',{moreFiles:false}]]);
  const plain=await fixture(t,{jobs:{beginUpload(){return()=>{};},async enqueue(){return{};}}});
  assert.equal((await (await plain.request('/api/data-import/context')).json()).batchEnabled,false);
  assert.equal((await plain.request('/api/data-import/batch',{method:'POST',headers:{'Content-Type':'application/json'},body})).status,404);
});

test('overview offers a joint takeover only with the takeover right and only for sources that can still be taken over',()=>{
  const {SOURCE_CATALOG}=require('../lib/data-import-source-catalog');
  const source=(kind,extra={})=>({id:kind,kind,createdAt:'2026-12-05T10:00:00.000Z',status:'ready',complete:true,...extra});
  const items=[source('trade'),source('bestell',{status:'reviewing',background:{status:'reviewing',phase:'reviewing'}}),source('weum',{status:'applied'}),
    source('cash',{cashPublication:{active:true}}),source('inventur',{status:'applying',background:{status:'queued',phase:'applying'}})];
  const context={sourceCatalog:SOURCE_CATALOG,available:true,batchEnabled:true,projection:{prepare:true,apply:true},batchSelection:new Set(['trade','weum'])};
  const html=UI.renderOverview(items,null,context);
  assert.deepEqual([...html.matchAll(/data-i-batch="([a-z]+)"( checked)?/g)].map(m=>[m[1],!!m[2]]),[['trade',true],['bestell',false]]);
  assert.match(html,/data-i-batch-start >Ausgewählte automatisch übernehmen \(1\)</);
  assert.match(UI.renderOverview(items,null,{...context,batchSelection:new Set()}),/data-i-batch-start disabled>Ausgewählte automatisch übernehmen</);
  for(const restricted of [{...context,batchEnabled:false},{...context,projection:{prepare:true,apply:false}}])
    assert.doesNotMatch(UI.renderOverview(items,null,restricted),/data-i-batch/);
  const text=UI.batchMessage({items:[{kind:'trade',queued:true},{kind:'bestell',queued:false,code:'IMPORT_DECISION_GATE'},{kind:'weum',queued:false,code:'IMPORT_OTHER'}]},SOURCE_CATALOG);
  assert.match(text,/Automatische Übernahme gestartet: Trade_Daten\.accdb\./);
  assert.match(text,/Trade_DatenBestell\.accdb braucht zuerst Ihre Entscheidung zur Quellenprüfung\./);assert.match(text,/WEUM\.accdb konnte nicht eingeplant werden \(IMPORT_OTHER\)\./);
});

test('source detail reports new unread source tables and columns and a joint takeover',()=>{
  const source={id:'a'.repeat(64),kind:'trade',fileName:'Trade_Daten.accdb',createdAt:'2026-12-05T10:00:00.000Z',status:'reviewing',complete:true,tables:[],
    background:{status:'reviewing',phase:'reviewing',batch:{id:'b'.repeat(32),position:0,autoApply:true,notify:true}},
    sourceAdditions:{tables:['HM_<b>Hinweise'],columns:[{table:'FILIALEN',columns:['Bankname','HRB']}]}};
  const html=UI.renderSource(source,{prepare:true,apply:true});
  assert.match(html,/Neu im Quellsystem, nicht übernommen:<\/strong> neue Tabellen: HM_&lt;b&gt;Hinweise · FILIALEN: Bankname, HRB\./);
  assert.match(html,/Teil einer gemeinsamen Übernahme · wird nach der Prüfung automatisch übernommen · Verständigung per E-Mail\./);
  const plain=UI.renderSource({...source,background:undefined,sourceAdditions:undefined,status:'ready'},{prepare:true,apply:true});
  assert.doesNotMatch(plain,/Neu im Quellsystem|gemeinsamen Übernahme/);
});

test('several files are recognized by name, sent in catalog order as one series and taken over together',async()=>{
 const {SOURCE_CATALOG}=require('../lib/data-import-source-catalog');
 const names=['next','sources','detail','message','log','form','kind','kind-hint','file','password','file-name','upload','upload-title','multi-file','multi-apply','batch-notify','overview','upload-timeout','upload-timeout-status'];
 const fields=Object.fromEntries(names.map(n=>[n,{hidden:true,innerHTML:'',textContent:'',value:'',files:[],checked:false,dataset:{},hasAttribute:()=>false,querySelector:()=>null,querySelectorAll:()=>[],contains:()=>false,replaceChildren(){},click(){this.clicked=true;}}]));
 const handlers={},calls=[],confirmations=[],body={innerHTML:'',querySelector:s=>fields[/data-i="([^"]+)"/.exec(s)?.[1]],addEventListener:(n,h)=>handlers[n]=h,removeEventListener(){},replaceChildren(){}};
 const root={open:true,querySelector:()=>body,addEventListener(){},removeEventListener(){}};
 const context={sourceCatalog:SOURCE_CATALOG,available:true,maxBytes:512*1024*1024,projection:{prepare:true,apply:true},backgroundEnabled:true,batchEnabled:true,uploadPolicy:{minutes:30,minMinutes:1,maxMinutes:120}};
 const reviewed=[{id:'t'.repeat(64),kind:'trade',status:'ready',complete:true,createdAt:'2026-12-05T10:00:00.000Z'},{id:'w'.repeat(64),kind:'weum',status:'ready',complete:true,createdAt:'2026-12-05T10:00:00.000Z'}];
 let fail=null;
 const view=UI.mount(root,{confirmAction:text=>{confirmations.push(text);return true;},api:async(url,options={})=>{
  if(url.endsWith('/context'))return context;
  if(url.endsWith('/overview'))return {items:reviewed,complete:true};
  if(url.endsWith('/sources/search'))return {items:[],next:null};
  if(url.endsWith('/upload-policy'))return context.uploadPolicy;
  if(url.includes('/upload/')){if(fail&&url.endsWith(fail))throw Object.assign(new Error('Zu groß'),{status:413});calls.push([url,options.headers['X-Import-More-Files']||null,options.headers['X-Import-Password']]);return{id:url.split('/').pop().padEnd(64,'0')};}
  if(url.endsWith('/batch')){const input=JSON.parse(options.body);calls.push(['batch',input]);return{batchId:'b'.repeat(32),items:input.sourceIds.map((id,index)=>({id,kind:['trade','bestell','weum'][index]||'weum',queued:true}))};}
  return{id:'new',kind:'weum',status:'queued',tables:[]};
 }});
 await new Promise(r=>setImmediate(r));
 fields['upload-timeout'].value='30';
 const pick=async files=>{fields['multi-file'].files=files;await handlers.change({target:fields['multi-file']});};
 await handlers.click({target:{closest:()=>({dataset:{},hasAttribute:name=>name==='data-i-multi'})}});
 assert.equal(fields['multi-file'].clicked,true);
 await pick([{name:'WEUM.accdb',size:4096},{name:'Urlaub.accdb',size:4096}]);
 assert.equal(calls.length,0);assert.match(fields.message.textContent,/Nichts übertragen\. Urlaub\.accdb: kein angebundener Import/);
 await pick([{name:'WEUM.accdb',size:4096},{name:'weum.ACCDB',size:4096}]);
 assert.equal(calls.length,0);assert.match(fields.message.textContent,/doppelt ausgewählt/);
 await pick([{name:'WEUM.accdb',size:4096},{name:'Trade_DatenBestell.accdb',size:4096},{name:'Trade_Daten.accdb',size:4096}]);
 assert.deepEqual(calls,[['/api/data-import/upload/trade','1',''],['/api/data-import/upload/bestell','1',''],['/api/data-import/upload/weum',null,'']]);
 assert.match(fields.message.textContent,/^3 Dateien sicher angenommen\. Der Server liest und prüft sie automatisch/);
 calls.length=0;fields['multi-apply'].checked=true;fields['batch-notify'].checked=false;
 await pick([{name:'WEUM.accdb',size:4096},{name:'Trade_Daten.accdb',size:4096}]);
 assert.deepEqual(calls[2],['batch',{sourceIds:['trade'.padEnd(64,'0'),'weum'.padEnd(64,'0')],notify:false}]);
 assert.match(fields.message.textContent,/2 Dateien sicher angenommen\. Automatische Übernahme gestartet: Trade_Daten\.accdb, Trade_DatenBestell\.accdb\./);
 calls.length=0;fail='/weum';
 await pick([{name:'WEUM.accdb',size:4096},{name:'Trade_Daten.accdb',size:4096}]);
 assert.deepEqual(calls.map(call=>call[0]),['/api/data-import/upload/trade']);
 assert.match(fields.message.textContent,/1 von 2 Dateien angenommen; diese werden weiter geprüft, aber nicht automatisch übernommen\. Unterbrochen bei WEUM\.accdb: Zu groß/);
 // Joint takeover of sources that were uploaded earlier.
 calls.length=0;fail=null;fields['batch-notify'].checked=true;
 await handlers.change({target:{dataset:{iBatch:'weum'},checked:true}});await handlers.change({target:{dataset:{iBatch:'trade'},checked:true}});await handlers.change({target:{dataset:{iBatch:'cash'},checked:true}});
 await handlers.click({target:{closest:()=>({dataset:{},hasAttribute:name=>name==='data-i-batch-start'})}});
 assert.deepEqual(calls,[['batch',{sourceIds:['t'.repeat(64),'w'.repeat(64)],notify:true}]]);
 assert.match(confirmations[0],/^Trade_Daten\.accdb, WEUM\.accdb jetzt gemeinsam übernehmen\?/);
 assert.match(fields.message.textContent,/Automatische Übernahme gestartet/);
 view.destroy();
});
