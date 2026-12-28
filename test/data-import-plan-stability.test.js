'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {IMPORT_BATCHES:B}=require('../lib/persistence/statements/import-batches');

test('import transactions of a packet-capable provider fix their query plans before any import statement',()=>{
 const entry=require('../lib/persistence/postgresql/sales/import-batches').IMPORT_BATCH_CATALOG.find(candidate=>candidate.statement===B.genericPlans);
 // Transaction-local: the pooled connection returns to automatic planning.
 assert.equal(entry.sql,"SELECT set_config('plan_cache_mode','force_generic_plan',true) AS mode");
 assert.deepEqual([...entry.parameterOrder],[]);assert.equal(B.genericPlans.operation,'queryOne');
 const source=fs.readFileSync(path.join(__dirname,'../lib/persistence/repositories/data-import.js'),'utf8');
 const setting=source.indexOf('executor.queryOne(B.genericPlans'),cache=source.indexOf("require('./import-reader-cache').start(executor");
 assert.ok(setting>0&&cache>setting,'the plan setting precedes every packet statement');
 assert.match(source.slice(setting-40,setting+140),/mode !== 'force_generic_plan'\) fail\("IMPORT_ATOMIC_STORAGE_REQUIRED"\)/);
});
