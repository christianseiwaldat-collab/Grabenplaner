'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createPairedSnapshot}=require('./paired-backup');
const {safeRoot,safePath}=require('./paired-bundle');
const {verifyCoreSchema}=require('../boundary/migrate');
const {schemaFingerprint}=require('../core/fingerprint');
const {SCHEMAS,SEARCH_PATH}=require('../sales/layout');
const {readPairedDatabaseStatus}=require('./paired-monitor');
const {phaseTimer}=require('./phase-timing');
const {createBackupBudget,boundedSnapshotClient,runBackupTool,lifecycleRequestCurrent}=require('./backup-budget');
const FORMAT='grabenplaner-postgresql-operations-v1';
const DEVELOPMENT='/home/gpadmin/grabenplaner-pg-migration-20260912';
const BIN='/usr/lib/postgresql/18/bin';
// pg_dump compresses on one core, and gzip was the slowest part of the nightly pair.
// pg_restore reads the method from each dump, so older gzip points stay restorable.
const DUMP_COMPRESSION='--compress=zstd:1';
function transientRecoveryFile(sourceRoot,target){
 const relative=path.relative(sourceRoot,target).split(path.sep).join('/');
 if(!/^private\/import-sources\/(?:\.[a-f0-9]{32}\.tmp|[a-f0-9]{32}\.pending)$/.test(relative))return false;
 const stat=fs.lstatSync(target);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw new Error('PG_PAIR_COMPONENT_TYPE');
 return true;
}
function copyRecoveryFiles(sourceRoot,directory,checkBudget=()=>{},{scope='full',basis}={}){
 const volatileRoot=path.join(sourceRoot,'private','amu','tmp');
 const include=source=>{checkBudget();const relative=path.relative(sourceRoot,source).split(path.sep).join('/');return source!==volatileRoot&&!source.startsWith(volatileRoot+path.sep)&&!transientRecoveryFile(sourceRoot,source)
  && !(scope!=='full'&&(basis==='fresh-source-rebuild'?relative==='private/import-sources'||relative.startsWith('private/import-sources/'):relative.startsWith('private/import-sources/')&&relative!=='private/import-sources/index.source-archive'));};
 for(const name of ['private','branding-kits']){
  const source=path.join(sourceRoot,name);if(fs.existsSync(source))fs.cpSync(source,path.join(directory,name),{recursive:true,errorOnExist:true,force:false,dereference:false,filter:include});
 }
 const archive=path.join(directory,'private','import-sources');
 if(process.platform==='win32'||!fs.existsSync(archive))return;
 // A native copy can retain the original file owner while the new directory
 // belongs to the backup process. The archive verifier requires a single owner.
 const owner=fs.lstatSync(archive);
 if(!owner.isDirectory()||(owner.mode&0o077))throw new Error('PG_PAIR_IMPORT_ARCHIVE_PERMISSIONS');
 for(const name of fs.readdirSync(archive)){
  checkBudget();
  const file=safePath(archive,name),entry=fs.lstatSync(file);
  if(!entry.isFile()||entry.nlink!==1||(entry.mode&0o077))throw new Error('PG_PAIR_IMPORT_ARCHIVE_PERMISSIONS');
  if(entry.uid!==owner.uid||entry.gid!==owner.gid)fs.chownSync(file,owner.uid,owner.gid);
 }
}
function recoveryFilesPreflight(sourceRoot,checkBudget=()=>{}){
 const volatileRoot=path.join(sourceRoot,'private','amu','tmp');
 let files=0,bytes=0;
 function inspect(target){
  checkBudget();
  if(target===volatileRoot||target.startsWith(volatileRoot+path.sep))return;
  if(transientRecoveryFile(sourceRoot,target))return;
  const relative=path.relative(sourceRoot,target).split(path.sep).join('/');
  safePath(sourceRoot,relative);
  const stat=fs.lstatSync(target);
  if(stat.isSymbolicLink())throw new Error('PG_PAIR_COMPONENT_TYPE');
  if(stat.isDirectory()){
   for(const name of fs.readdirSync(target).sort())inspect(path.join(target,name));
   return;
  }
  if(!stat.isFile()||stat.nlink!==1)throw new Error('PG_PAIR_COMPONENT_TYPE');
  files+=1;bytes+=stat.size;
 }
 for(const name of ['private','branding-kits']){
  const source=path.join(sourceRoot,name);if(fs.existsSync(source))inspect(source);
 }
 return {verified:true,files,bytes,excluded:['private/amu/tmp']};
}
function privateFile(file,{rootOnly=false}={}){
 if(!path.isAbsolute(file)||fs.realpathSync(file)!==file)throw new Error('PG_OPERATIONS_PATH');
 const info=fs.lstatSync(file);
 if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||(info.mode&0o077)||rootOnly&&info.uid!==0)throw new Error('PG_OPERATIONS_PRIVATE_FILE');
 return file;
}
function loadConfiguration(file){
 if(process.platform!=='linux')throw new Error('PG_OPERATIONS_LINUX');
 privateFile(file);if(fs.statSync(file).size>65536)throw new Error('PG_OPERATIONS_CONFIG_SIZE');
 const config=JSON.parse(fs.readFileSync(file,'utf8'));
 if(config.format!==FORMAT||!['qualification','productive'].includes(config.mode)||!/^[0-9]+$/.test(config.clusterId||''))throw new Error('PG_OPERATIONS_CONFIG');
 if(config.mode==='qualification'){
  if(process.getuid()===0||file!==DEVELOPMENT+'/recovery-10/operations-config.json'||fs.readFileSync(DEVELOPMENT+'/ownership-marker','utf8').trim()!=='grabenplaner-postgresql-migration-development-v1')throw new Error('PG_OPERATIONS_QUALIFICATION');
 }else if(process.getuid()!==0||file!=='/etc/grabenplaner/postgresql-operations.json'||!config.activationReceipt||config.activationReceipt.productActivation!==true)throw new Error('PG_OPERATIONS_PRODUCTIVE_CONFIG');
 if(config.mode==='productive')privateFile(file,{rootOnly:true});
 if(config.host!=='127.0.0.1'||config.port!==(config.mode==='qualification'?55482:55486))throw new Error('PG_OPERATIONS_ENDPOINT');
 for(const name of ['backupDirectory','workDirectory'])safeRoot(config[name]);
 if(config.mode==='productive'&&['backupDirectory','workDirectory'].some(name=>fs.statSync(config[name]).uid!==0))throw new Error('PG_OPERATIONS_PRIVATE_OWNER');
 if(!path.isAbsolute(config.sourceFiles)||fs.realpathSync(config.sourceFiles)!==config.sourceFiles||!fs.statSync(config.sourceFiles).isDirectory()||(fs.statSync(config.sourceFiles).mode&0o022))throw new Error('PG_OPERATIONS_SOURCE_ROOT');
 if(config.mode==='qualification'&&['sourceFiles','backupDirectory','workDirectory','environmentFile'].some(name=>!config[name]?.startsWith(DEVELOPMENT+'/')))throw new Error('PG_OPERATIONS_QUALIFICATION_PATH');
 if(config.mode==='productive'&&(config.sourceFiles!=='/var/lib/grabenplaner'||config.environmentFile!=='/etc/grabenplaner/grabenplaner.env'||config.workDirectory!=='/var/lib/grabenplaner-postgresql/operations'))throw new Error('PG_OPERATIONS_PRODUCTIVE_PATH');
 privateFile(config.environmentFile,{rootOnly:config.mode==='productive'});
 if(config.domains?.map(d=>d.domain).join(',')!=='core,sales')throw new Error('PG_OPERATIONS_DOMAINS');
 for(const d of config.domains){
  if(d.database!==(config.mode==='qualification'?'gp_migration_':'grabenplaner_')+d.domain||d.role!=='gp_'+d.domain+'_migrator'||typeof d.password!=='string'||d.password.length<24||!d.environmentId||!d.profile)throw new Error('PG_OPERATIONS_DOMAIN');
 }
 if(config.administrator?.role!=='gp_migration_admin'||typeof config.administrator.password!=='string'||config.administrator.password.length<24)throw new Error('PG_OPERATIONS_ADMINISTRATOR');
 if(config.monitor?.role!=='gp_operations_monitor'||typeof config.monitor.password!=='string'||config.monitor.password.length<24||!config.recoveryAccounts||Object.keys(config.recoveryAccounts).length!==8||Object.keys(config.recoveryAccounts).some(name=>!/^gp_(?:(?:core|sales)_(?:app|reader|migrator)|migration_admin|operations_monitor)$/.test(name)))throw new Error('PG_OPERATIONS_RECOVERY_ACCOUNTS');
 for(const domain of ['core','sales'])for(const purpose of ['app','reader','migrator'])if(typeof config.recoveryAccounts?.['gp_'+domain+'_'+purpose]!=='string'||config.recoveryAccounts['gp_'+domain+'_'+purpose].length<24)throw new Error('PG_OPERATIONS_RECOVERY_ACCOUNTS');
 if(config.recoveryAccounts.gp_migration_admin!==config.administrator.password||config.domains.some(d=>config.recoveryAccounts[d.role]!==d.password)||config.recoveryAccounts[config.monitor?.role]!==config.monitor?.password)throw new Error('PG_OPERATIONS_RECOVERY_BINDING');
 if(config.mode==='productive'){
  const binding=require('../runtime-binding').validateBinding(config.binding);
  if(binding.clusterId!==config.clusterId||config.domains.some(d=>d.environmentId!==binding.environmentId||d.profile!==binding.profile))throw new Error('PG_OPERATIONS_RUNTIME_BINDING');
  const app=require('../productive-configuration');
  const document=app.readProtectedJson(app.FILE),anchor=app.readProtectedJson(app.ANCHOR);
  app.resolveDocument(document,anchor);
  if(document.binding.environmentId!==binding.environmentId||document.binding.clusterId!==binding.clusterId||Object.keys(document.accounts).some(name=>document.accounts[name]!==config.recoveryAccounts[name]))throw new Error('PG_OPERATIONS_APPLICATION_BINDING');
 }
 return Object.freeze(config);
}
function url(config,domain,purpose='migration'){
 const account=purpose==='administrator'?config.administrator:purpose==='monitor'?config.monitor:domain;
 if(!account?.role||!account?.password)throw new Error('PG_OPERATIONS_ACCOUNT');
 return {host:config.host,port:config.port,database:domain?.database||'postgres',user:account.role,password:account.password,connectionTimeoutMillis:5000,max:1};
}
async function nativeTool(config,name,args,{outputFile,errorFile,budget=createBackupBudget()}={}){
 if(!['pg_dump','pg_dumpall','pg_restore'].includes(name))throw new Error('PG_OPERATIONS_TOOL');
 const binary=BIN+'/'+name,info=fs.lstatSync(binary);if(!info.isFile()||info.uid!==0||(info.mode&0o022)||fs.realpathSync(binary)!==binary)throw new Error('PG_OPERATIONS_BINARY');
 for(const file of [outputFile,errorFile])if(!file?.startsWith(config.workDirectory+'/')&&!file?.startsWith(config.backupDirectory+'/'))throw new Error('PG_OPERATIONS_TOOL_OUTPUT');
 const account=args.account,argv=args.argv;
 let out,err;
 try{
  out=fs.openSync(outputFile,'wx',0o600);err=fs.openSync(errorFile,'wx',0o600);
  await runBackupTool(binary,argv,{environment:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',PGHOST:config.host,PGPORT:String(config.port),PGDATABASE:args.database,PGUSER:account.role,PGPASSWORD:account.password,PGCONNECT_TIMEOUT:'10'},output:out,error:err,timeoutMs:budget.toolMilliseconds()});
 }finally{if(out!==undefined)fs.closeSync(out);if(err!==undefined)fs.closeSync(err);}
 budget.remaining();
}
async function inspectPair(config,{budget}={}){
 const {Client}=require('pg');
 const connectOptions=(domain,purpose)=>({...url(config,domain,purpose),...(budget?{connectionTimeoutMillis:Math.min(5000,budget.remaining()),statement_timeout:budget.statementMilliseconds()}:{} )});
 const admin=new Client(connectOptions(null,'administrator')),result={};
 try{
  await admin.connect();if(budget)await admin.query('BEGIN READ ONLY');
  const boundedAdmin=budget?boundedSnapshotClient(admin,budget):admin;
  const id=(await boundedAdmin.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0].id;
  if(id!==config.clusterId)throw new Error('PG_OPERATIONS_CLUSTER_IDENTITY');
  const unexpected=(await boundedAdmin.query("SELECT datname FROM pg_database WHERE NOT datistemplate AND datname<>ALL($1::text[])",[['postgres',...config.domains.map(d=>d.database)]])).rows;
  if(unexpected.length)throw new Error('PG_OPERATIONS_SHARED_CLUSTER');
  for(const domain of config.domains){
   const raw=new Client(connectOptions(domain));
   try{
    await raw.connect();await raw.query('BEGIN READ ONLY');
    const client=budget?boundedSnapshotClient(raw,budget):raw;
    await client.query('SET LOCAL search_path='+(domain.domain==='core'?'pg_catalog,gp':SEARCH_PATH));
    const role=(await client.query('SELECT current_user AS name,rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS elevated FROM pg_roles WHERE rolname=current_user')).rows[0];
    if(role?.name!==domain.role||role.elevated)throw new Error('PG_OPERATIONS_ROLE');
    const environment=(await client.query('SELECT environment_id,profile,domain FROM gp.environment_contract')).rows;
    if(environment.length!==1||environment[0].environment_id!==domain.environmentId||environment[0].profile!==domain.profile||environment[0].domain!==domain.domain)throw new Error('PG_OPERATIONS_ENVIRONMENT');
    if(domain.domain==='core')await verifyCoreSchema(client);
    const digest=await schemaFingerprint(client,domain.domain==='core'?['gp']:SCHEMAS);
    if(domain.domain==='sales'&&await require('../sales/import-delete').target(client,(await client.query('SELECT target_sha256 FROM gp.sales_migration_history ORDER BY stage DESC LIMIT 1')).rows[0]?.target_sha256)!==digest)throw new Error('PG_OPERATIONS_SCHEMA');
    result[domain.domain]={clusterId:id,database:domain.database,environmentId:domain.environmentId,schemaSha256:digest};await client.query('COMMIT');
   }finally{await raw.end();}
  }
  return result;
 }finally{await admin.end();}
}
async function verifyPriceLabelImageFiles(client,{sourceDirectory,environment,keyPayload,checkBudget=()=>{}}={}){
 checkBudget();
 // Restored historical points may predate the additive annotation table.
 // Their complete schema is independently bound by the paired checkpoint.
 const relation=(await client.query("SELECT to_regclass('gp.trade_annotations') IS NOT NULL AS present")).rows;
 if(relation.length!==1||typeof relation[0].present!=='boolean')throw new Error('PG_PAIR_IMAGE_SCHEMA');
 if(!relation[0].present)return 0;
 const rows=(await client.query("SELECT id,scope_id AS \"scopeId\",kind,revision,payload FROM gp.trade_annotations WHERE kind IN ('price-label-image','price-label-image-storage-v1') ORDER BY id")).rows;
 if(!rows.length)return 0;
 const {encryptionConfiguration}=require('../../../../server-tools/linux/recovery/lib/recovery-shared');
 const keys=encryptionConfiguration(new Map(Object.entries(environment)));
 const vault=require('../../../integration-secret-vault').createIntegrationSecretVault({activeKeyId:keys.integrationKeyId,keys:keys.integrationKeys});
 if(keyPayload===undefined){
  const keyRows=(await client.query("SELECT payload FROM gp.data_import_runtime_keys WHERE id='data-import-v1'")).rows;
  keyPayload=keyRows.length===1?keyRows[0].payload:null;
 }
 const requiredFiles=await require('../../../sales-price-label-image-references').verifyPriceLabelImageRows({rows,keyPayload,vault});
 checkBudget();
 require('../../../amu-storage').verifyProtectedFileReferences({sourceDirectory,encryptionKeys:{[keys.amuKeyId]:keys.amuKey},activeKeyId:keys.amuKeyId,requiredFiles,checkBudget});
 checkBudget();
 return requiredFiles.length;
}
async function createBackup(config,{scope='full',basis='fresh-source-rebuild',standaloneCore=false,onSnapshotReady}={}){
 require('./deploy-data-policy').normalizeScope(scope);
 if(standaloneCore&&scope!=='deploy-owned')throw new Error('PG_BACKUP_STANDALONE_CORE_SCOPE');
 if(onSnapshotReady!==undefined&&(!standaloneCore||typeof onSnapshotReady!=='function'))throw new Error('PG_BACKUP_SNAPSHOT_CALLBACK');
 const {Pool}=require('pg');
 const budget=createBackupBudget({standaloneCore});
 const started=performance.now(),preparationTimings=[],measure=phaseTimer(entry=>preparationTimings.push(entry));
 await measure('source-file-preflight',()=>recoveryFilesPreflight(config.sourceFiles,budget.remaining));
 const identity=await measure('database-identity',()=>inspectPair(config,{budget})),runId=require('node:crypto').randomUUID();
 const domains=config.domains.map(d=>({...d,ownerRole:'gp_'+d.domain+'_owner',pool:new Pool({...url(config,d),max:onSnapshotReady?2:1,statement_timeout:budget.statementMilliseconds(),connectionTimeoutMillis:Math.min(5000,budget.remaining())})}));
 budget.remaining();
 let coreSnapshotClient,salesSnapshotClient,recovery,originalCoreBytes,frozenSalesPlan,frozenSequences,filesCaptured=false,protectedPriceLabelImages=0,protectedRecoveryFiles,protectedImportSources;
 function captureFileSet(directory){
  recoveryFilesPreflight(config.sourceFiles,budget.remaining);
  copyRecoveryFiles(config.sourceFiles,directory,budget.remaining,{scope,basis:recovery?.basis??basis});
  fs.copyFileSync(config.environmentFile,directory+'/configuration.env',fs.constants.COPYFILE_EXCL);fs.chmodSync(directory+'/configuration.env',0o600);
  fs.writeFileSync(directory+'/postgresql-operations.json',JSON.stringify(config)+'\n',{flag:'wx',mode:0o600});
  if(config.mode==='productive')for(const [name,source] of [['postgresql-application.json','/etc/grabenplaner/postgresql-application.json'],['postgresql-pair.json','/var/lib/grabenplaner/data/postgresql-pair.json']]){
   fs.copyFileSync(source,directory+'/'+name,fs.constants.COPYFILE_EXCL);fs.chmodSync(directory+'/'+name,0o600);
  }
  filesCaptured=true;
 }
 try{const result=await createPairedSnapshot({backupDirectory:config.backupDirectory,domains,budget,scope,
  recoveryContract:async()=>recovery,
  ...(onSnapshotReady?{freezeEarly:{
   async capture({directory,core,sales,onTiming}){
    const measure=phaseTimer(onTiming);
    frozenSalesPlan=await require('./owned-recovery').salesPlan(sales,{basis});
    frozenSequences={core:await require('./paired-checkpoint').captureSequences(core,'core'),sales:await require('./paired-checkpoint').captureSequences(sales,'sales')};
    await measure('file-copy',()=>captureFileSet(directory));
   },
   resume:onSnapshotReady,
  }}:{}),
  ...(scope==='full'?{}:{async databaseSize({domain,client,directory}){
   if(domain==='core'){originalCoreBytes=Number((await client.query('SELECT pg_database_size(current_database())::text AS bytes')).rows[0]?.bytes);return originalCoreBytes;}
   salesSnapshotClient=client;
   const environment=require('node:util').parseEnv(fs.readFileSync(filesCaptured?directory+'/configuration.env':config.environmentFile,'utf8'));
   recovery=await require('./owned-recovery').prepareOwnedRecovery({core:coreSnapshotClient,sales:client,sourceRoot:config.sourceFiles,environment,directory,basis,checkBudget:budget.remaining});
   recovery.rehydrationDatabaseBytes={core:originalCoreBytes,sales:Number((await client.query('SELECT pg_database_size(current_database())::text AS bytes')).rows[0]?.bytes)};
   const excluded=recovery.salesPlan.excludedTables.map(t=>t.schema+'.'+t.table);
   return Number((await client.query("SELECT (COALESCE(sum(pg_total_relation_size(format('%I.%I',schemaname,tablename)::regclass)),0)+67108864)::text AS bytes FROM pg_tables WHERE schemaname=ANY($1::text[]) AND NOT (schemaname||'.'||tablename=ANY($2::text[]))",[SCHEMAS,excluded])).rows[0]?.bytes);
  }}),
  async withQuiescedWrites(work){
   // Installed wrappers must stop/drain the application under the existing
   // maintenance lease. This second check rejects surviving application clients.
   for(const d of domains){const raw=await d.pool.connect();try{
    await raw.query('BEGIN READ ONLY');const client=boundedSnapshotClient(raw,budget);
    const others=(await client.query("SELECT count(*)::integer AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'",[])).rows[0].n;
    if(others)throw new Error('PG_OPERATIONS_ACTIVE_CLIENTS');
   }finally{let failure;try{await raw.query('ROLLBACK');}catch(error){failure=error;throw error;}finally{raw.release(failure);}}}
   return work({active:true,pendingMutations:0});
  },
  async readCheckpoint({domain,client,onTiming}){if(domain==='core')coreSnapshotClient=client;return {...identity[domain],restore:await require('./paired-checkpoint').captureCheckpoint(client,domain,{onTiming,...(frozenSequences?{frozenSequences:frozenSequences[domain]}:{}),...(scope!=='full'&&domain==='sales'?{excludedTables:recovery.salesPlan.excludedTables,projectedTables:recovery.accessPlan.tables}:{})})};},
  async runDump({domain,database,snapshotId,targetFile,onTiming}){
   const measure=phaseTimer(onTiming);
   const account=domains.find(d=>d.domain===domain);
   const excluded=scope!=='full'&&domain==='sales'?require('./deploy-data-policy').excludedTableDataArguments(frozenSalesPlan??recovery.salesPlan):[];
   await measure('dump',()=>nativeTool(config,'pg_dump',{account,database,argv:['--format=custom',DUMP_COMPRESSION,'--snapshot='+snapshotId,'--role=gp_'+domain+'_owner',...excluded]},{outputFile:targetFile,errorFile:config.workDirectory+'/'+runId+'-'+domain+'-dump.error',budget}));
   await measure('dump-catalog',()=>nativeTool(config,'pg_restore',{account,database,argv:['--list',targetFile]},{outputFile:config.workDirectory+'/'+runId+'-'+domain+'-catalog',errorFile:config.workDirectory+'/'+runId+'-'+domain+'-catalog.error',budget}));
  },
  async captureRecoveryFiles({directory,onTiming}){
   const measure=phaseTimer(onTiming);
   if(!filesCaptured)await measure('file-copy',()=>captureFileSet(directory));
   // Use the same retained snapshot as core.dump. No marker may be published
   // unless every required protected file and record authenticates in the copy.
   const environment=require('node:util').parseEnv(fs.readFileSync(directory+'/configuration.env','utf8'));
   await measure('import-source-archive',async()=>{
    protectedImportSources=recovery?.basis==='fresh-source-rebuild'?{available:false,requiresFreshAccess:true,basis:recovery.basis}:await require('./owned-recovery').sourceArchive(directory,environment,{referenceOnly:scope!=='full'});
    if(scope!=='full')await require('./owned-recovery').verifyOwnedRecovery({core:coreSnapshotClient,sales:salesSnapshotClient,sourceRoot:directory,environment,recovery});
   });
   await measure('protected-file-references',async()=>{
    if(!coreSnapshotClient)throw new Error('PG_PAIR_PROTECTED_SNAPSHOT_REQUIRED');
    protectedRecoveryFiles=await require('./protected-files').verifyProtectedRecoveryFiles(coreSnapshotClient,{sourceDirectory:directory+'/private/amu',environment,checkBudget:budget.remaining});
   });
   await measure('price-label-image-references',async()=>{
    if(!coreSnapshotClient)throw new Error('PG_PAIR_IMAGE_SNAPSHOT_REQUIRED');
    protectedPriceLabelImages=await verifyPriceLabelImageFiles(coreSnapshotClient,{sourceDirectory:directory+'/private/amu',environment,checkBudget:budget.remaining});
   });
   await measure('roles-dump',()=>nativeTool(config,'pg_dumpall',{account:config.administrator,database:'postgres',argv:['--roles-only','--no-role-passwords']},{outputFile:directory+'/roles.sql',errorFile:config.workDirectory+'/'+runId+'-roles.error',budget}));
  }
 });
 if(config.mode==='productive'&&scope==='full'){
  const status=require('./status'),previous=status.readStatus(config.binding);
  const pending=lifecycleRequestCurrent(previous);
  status.writeStatus(config,{state:pending?'preparing':'ok',code:null,...(pending?{}:{action:null,requestId:null,acceptedAt:null}),
   backup:{verified:true,createdAt:result.createdAt,manifestSha256:result.sha256,provider:'postgresql',databaseCount:2}});
 }
 return {ok:true,...result,protectedRecoveryFiles,protectedPriceLabelImages,protectedImportSources,phaseTimings:[...preparationTimings,...result.phaseTimings],operationMilliseconds:Math.round(performance.now()-started),path:result.bundle,amuBackup:result.bundle+'/private/amu'};}finally{await Promise.allSettled(domains.map(d=>d.pool.end()));}
}
async function monitor(config){
 const {Pool}=require('pg');
 const result={};for(const d of config.domains){const pool=new Pool(url(config,d,'monitor'));try{result[d.domain]=await readPairedDatabaseStatus({pool,database:d.database,role:config.monitor.role});}finally{await pool.end();}}return result;
}
async function readDeployBackupScope(config){
 const preference=require('../../../deploy-backup-scope'),domain=config.domains.find(domain=>domain.domain==='core');
 if(!domain)throw new Error('PG_OPERATIONS_DOMAINS');
 const {Client}=require('pg'),client=new Client({...url(config,domain),statement_timeout:5000});
 try{
  await client.connect();await client.query('BEGIN READ ONLY');
  const rows=(await client.query('SELECT environment_id,profile,domain FROM gp.environment_contract')).rows;
  if(rows.length!==1||rows[0].domain!=='core'||rows[0].environment_id!==domain.environmentId||rows[0].profile!==domain.profile)throw new Error('PG_OPERATIONS_ENVIRONMENT');
  const values=(await client.query('SELECT value FROM gp.settings WHERE key=$1',[preference.KEY])).rows;
  if(values.length>1)throw new Error('PG_OPERATIONS_SETTINGS');
  const state=preference.read(values[0]?.value);await client.query('COMMIT');
  // Files in the plain Access tables are part of every full point only. The
  // reduced deploy also never creates these tables, which this release reads.
  const access=state.scope==='deploy-owned'?await plainAccessState(config):'empty';
  if(access!=='empty')return {...preference.response({...state,scope:'full'}),requested:state.scope,reason:access==='missing'?'ACCESS_TABLES_MISSING':'PLAIN_ACCESS_FILES'};
  return preference.response(state);
 }finally{await client.end();}
}
async function plainAccessState(config){
 const domain=config.domains.find(domain=>domain.domain==='sales');if(!domain)throw new Error('PG_OPERATIONS_DOMAINS');
 const {Client}=require('pg'),client=new Client({...url(config,domain),statement_timeout:5000});
 try{
  await client.connect();await client.query('BEGIN READ ONLY');
  const state=await require('./owned-recovery').plainAccessState(client);await client.query('COMMIT');return state;
 }finally{await client.end();}
}
async function latestBackup(config,{short=false,maximumAgeHours=36}={}){
 if(!Number.isInteger(maximumAgeHours)||maximumAgeHours<1||maximumAgeHours>168)throw new Error('PG_OPERATIONS_BACKUP_AGE');
 // Installed maintenance probes may use the exact Core Plus point already
 // restored with this package. A long snapshot remains eligible after its
 // recent successful qualification; never replace its real capture time.
 // Full/content probes still require a complete .pair bundle below.
 if(short&&config.mode==='productive'&&config.sourceFiles==='/var/lib/grabenplaner'
   &&process.platform==='linux'&&process.getuid?.()===0){
  try{
   const app=path.resolve(__dirname,'../../../..');
   const checked=await require('../../../../server-tools/linux/lib/core-deploy-proof').readProof(app,app,'/etc/grabenplaner/grabenplaner.env');
   const backup=checked.backup,qualified=Date.parse(checked.ownedRecovery?.verifiedAt),age=Date.now()-qualified;
   if(checked.verified!==true||checked.scope!=='deploy-owned'||checked.ownedRecovery?.verified!==true
     ||backup?.providerId!=='postgresql-deploy-owned'||backup.recoveryScope!=='deploy-owned'
     ||checked.ownedRecovery.manifestSha256!==backup.sha256
     ||path.dirname(backup.bundle)!==config.backupDirectory
     ||!Number.isFinite(age)||age< -300000||age>maximumAgeHours*3600000)throw new Error('PG_OPERATIONS_CORE_BACKUP_INVALID');
   return {verified:true,providerId:backup.providerId,recoveryScope:'deploy-owned',verificationScope:'qualified-core-plus',
    manifestSha256:backup.sha256,createdAt:backup.createdAt,qualificationVerifiedAt:checked.ownedRecovery.verifiedAt,
    ageSeconds:Math.max(0,Math.floor((Date.now()-Date.parse(backup.createdAt))/1000)),
    qualificationAgeSeconds:Math.max(0,Math.floor(age/1000)),files:null};
  }catch{
   // Missing, stale or mismatched Core evidence never qualifies a backup.
   // A genuinely recent complete pair remains a valid independent fallback.
  }
 }
 const markers=fs.readdirSync(config.backupDirectory).filter(n=>/^[a-f0-9-]{36}\.pair\.complete\.json$/.test(n)).map(n=>path.join(config.backupDirectory,n)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
 if(!markers.length)throw new Error('PG_OPERATIONS_BACKUP_MISSING');
 const marker=markers[0],directory=marker.replace(/\.complete\.json$/,'');
 const proof=await require('./paired-bundle').verifyPairBundle(directory,marker,{verifyContent:!short});
 const age=Date.now()-Date.parse(proof.manifest.createdAt);
 if(!Number.isFinite(age)||age< -300000||age>maximumAgeHours*3600000)throw new Error('PG_OPERATIONS_BACKUP_STALE');
 return {verified:true,verificationScope:proof.verificationScope,manifestSha256:proof.manifestSha256,createdAt:proof.manifest.createdAt,ageSeconds:Math.max(0,Math.floor(age/1000)),files:proof.files};
}
module.exports={FORMAT,DUMP_COMPRESSION,loadConfiguration,inspectPair,createBackup,monitor,readDeployBackupScope,nativeTool,url,latestBackup,copyRecoveryFiles,recoveryFilesPreflight,verifyPriceLabelImageFiles};
