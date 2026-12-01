'use strict';
// Native PostgreSQL qualification of the sparse Access-owned state export and
// restore. Every fixture owns a fresh synthetic database on the loopback test
// server (TEST_POSTGRESQL_URL). Only the isolated recovery socket identity is
// presented by the client wrapper; all SQL, constraints and cursors are real.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { Client } = require('pg');
const C = require('../lib/data-import-contract'), M = require('../lib/tradefoto-master-profiles'), H = require('../lib/tradefoto-history-profiles');
const { definitions } = require('../lib/tradefoto-full-import-source'), { SOURCE_KINDS } = require('../lib/data-import-source-catalog');
const { createDataImportProtection } = require('../lib/data-import-protection');
const { isLoopbackHostname } = require('../lib/persistence/postgresql/policy');
const P = require('../lib/persistence/postgresql/operations/access-owned-state');
const TIME = '2026-11-16T12:00:00.000Z', sha = value => crypto.createHash('sha256').update(value).digest('hex');
const uuid = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const ADMIN_URL = String(process.env.TEST_POSTGRESQL_URL || '').trim();
const live = { skip: ADMIN_URL ? false : 'TEST_POSTGRESQL_URL is required for the native PostgreSQL qualification' };
const SOCKET = '/tmp/gp-pg-recovery-ownedfixture';
const schemaOf = name => name.startsWith('sales_article') || name === 'sales_articles' || name.startsWith('import_master') ? 'trade' : 'integration';
const rel = name => schemaOf(name) + '.' + name;

// Release fixture schema. Columns keep the historical spelling so strict run
// keys can be applied exactly as before; foreign keys are added separately
// (post-data), as in a real dump restore.
const TABLES = [
  ['data_import_runs', "id TEXT PRIMARY KEY,scope_id TEXT,owner_id TEXT,profile_hash TEXT,manifest TEXT,status TEXT,attempt_id TEXT NOT NULL DEFAULT 'default'", []],
  ['data_import_events', 'id TEXT PRIMARY KEY,run_id TEXT,action TEXT', [['run_id', 'data_import_runs', 'id']]],
  ['data_import_rows', 'run_id TEXT,row_number INTEGER,identity_hash TEXT,payload TEXT,state TEXT,@ROWS_KEY', [['run_id', 'data_import_runs', 'id']]],
  ['data_import_changes', 'run_id TEXT,row_number INTEGER,identity_hash TEXT,payload TEXT,reverted_at TEXT,PRIMARY KEY(run_id,row_number)', [['run_id,row_number', 'data_import_rows', 'run_id,row_number']]],
  ['data_import_links', 'id TEXT PRIMARY KEY,scope_id TEXT,entity TEXT,target_id TEXT,revision INTEGER,last_run_id TEXT,payload TEXT', [['last_run_id', 'data_import_runs', 'id']]],
  ['data_import_payload_blocks', 'id TEXT PRIMARY KEY,scope_id TEXT,owner_id TEXT,profile_hash TEXT,source_system TEXT,source_instance TEXT,source_table TEXT,entity TEXT,block_type TEXT,payload TEXT', []],
  ['data_import_row_payload_refs', 'run_id TEXT,row_number INTEGER,slot TEXT,block_id TEXT,PRIMARY KEY(run_id,row_number,slot)', [['block_id', 'data_import_payload_blocks', 'id'], ['run_id,row_number', 'data_import_rows', 'run_id,row_number']]],
  ['data_import_change_payload_refs', 'run_id TEXT,row_number INTEGER,slot TEXT,block_id TEXT,PRIMARY KEY(run_id,row_number,slot)', [['block_id', 'data_import_payload_blocks', 'id'], ['run_id,row_number', 'data_import_changes', 'run_id,row_number']]],
  ['data_import_run_state_counts', 'run_id TEXT,state TEXT,count INTEGER,PRIMARY KEY(run_id,state)', [['run_id', 'data_import_runs', 'id']]],
  ['import_master_records', 'id TEXT PRIMARY KEY,scope_id TEXT,source_instance TEXT,source_table TEXT,profile_hash TEXT,identity_hash TEXT UNIQUE,revision INTEGER,updated_by TEXT,updated_at TEXT', []],
  ['import_master_segments', 'record_id TEXT,kind TEXT,data_class TEXT,payload TEXT,PRIMARY KEY(record_id,kind,data_class)', [['record_id', 'import_master_records', 'id']]],
  ['import_master_relations', 'record_id TEXT,slot INTEGER,parent_table TEXT,identity_hash TEXT,state TEXT,evidence TEXT,PRIMARY KEY(record_id,slot)', [['record_id', 'import_master_records', 'id']]],
  ['import_master_bindings', 'record_id TEXT PRIMARY KEY', [['record_id', 'import_master_records', 'id']]],
  ['import_master_events', 'id TEXT PRIMARY KEY,record_id TEXT', []],
  ['import_master_holds', 'record_id TEXT,consumer_id TEXT,PRIMARY KEY(record_id,consumer_id)', [['record_id', 'import_master_records', 'id']]],
  ['import_history_records', 'id TEXT PRIMARY KEY,scope_id TEXT,source_instance TEXT,source TEXT,source_table TEXT,profile_hash TEXT,identity_hash TEXT UNIQUE,revision INTEGER', []],
  ['import_history_versions', 'record_id TEXT,revision INTEGER,file_sha256 TEXT,snapshot_at TEXT,imported_by TEXT,imported_at TEXT,run_id TEXT,master_source_instance TEXT,business_date TEXT,parent_id TEXT,parent_revision INTEGER,payload TEXT,PRIMARY KEY(record_id,revision)',
    [['record_id', 'import_history_records', 'id'], ['parent_id,parent_revision', 'import_history_versions', 'record_id,revision']]],
  ['import_history_segments', 'record_id TEXT,revision INTEGER,data_class TEXT,payload TEXT,PRIMARY KEY(record_id,revision,data_class)', [['record_id,revision', 'import_history_versions', 'record_id,revision']]],
  ['import_history_references', 'record_id TEXT,revision INTEGER,role TEXT,data_class TEXT,master_record_id TEXT,lookup_hash TEXT,PRIMARY KEY(record_id,revision,role)',
    [['master_record_id', 'import_master_records', 'id'], ['record_id,revision', 'import_history_versions', 'record_id,revision']]],
  ['import_history_holds', 'record_id TEXT,consumer_id TEXT,PRIMARY KEY(record_id,consumer_id)', [['record_id', 'import_history_records', 'id']]],
  ['import_history_snapshots', 'run_id TEXT PRIMARY KEY,scope_id TEXT,source_instance TEXT,profile_hash TEXT,file_sha256 TEXT,snapshot_at TEXT,owner_id TEXT,expected_rows INTEGER,status TEXT,payload TEXT', []],
  ['import_history_snapshot_members', 'run_id TEXT,row_number INTEGER,record_id TEXT,revision INTEGER,payload TEXT,PRIMARY KEY(run_id,row_number)',
    [['run_id', 'import_history_snapshots', 'run_id'], ['record_id,revision', 'import_history_versions', 'record_id,revision']]],
  ['import_history_snapshot_attestations', 'run_id TEXT PRIMARY KEY,header_payload TEXT', [['run_id', 'import_history_snapshots', 'run_id']]],
  ['sales_article_import_snapshots', 'id TEXT PRIMARY KEY,source_system TEXT,source_file_sha256 TEXT', []],
  ['sales_articles', 'product_id TEXT PRIMARY KEY,article_number TEXT,current_revision INTEGER', [['product_id,current_revision', 'sales_article_revisions', 'product_id,revision']]],
  ['sales_article_revisions', 'product_id TEXT,revision INTEGER,article_number TEXT,description TEXT,active INTEGER,source_snapshot_id TEXT,PRIMARY KEY(product_id,revision),UNIQUE(source_snapshot_id,product_id)',
    [['product_id', 'sales_articles', 'product_id'], ['source_snapshot_id', 'sales_article_import_snapshots', 'id']]],
  ['sales_article_price_snapshots', 'id TEXT PRIMARY KEY,product_id TEXT,source_snapshot_id TEXT,amount TEXT,source_field TEXT', [['source_snapshot_id,product_id', 'sales_article_revisions', 'source_snapshot_id,product_id']]],
  ['sales_article_identifiers', 'id TEXT PRIMARY KEY,product_id TEXT,source_snapshot_id TEXT,identifier_value TEXT', [['product_id', 'sales_articles', 'product_id'], ['source_snapshot_id', 'sales_article_import_snapshots', 'id']]],
  ['sales_article_import_impacts', 'snapshot_id TEXT,ordinal INTEGER,product_id TEXT,imported_revision INTEGER,previous_current_revision INTEGER,PRIMARY KEY(snapshot_id,ordinal)',
    [['snapshot_id', 'sales_article_import_snapshots', 'id'], ['product_id,imported_revision', 'sales_article_revisions', 'product_id,revision'], ['product_id,previous_current_revision', 'sales_article_revisions', 'product_id,revision']]],
  ['sales_article_import_findings', 'snapshot_id TEXT,ordinal INTEGER,code TEXT,PRIMARY KEY(snapshot_id,ordinal)', [['snapshot_id', 'sales_article_import_snapshots', 'id']]],
  ['sales_article_own_images', 'article_number TEXT PRIMARY KEY,content BLOB', []],
  ['own_unknown_notes', 'id TEXT PRIMARY KEY,note TEXT', []],
];
// PostgreSQL types matching the native Sales source: binary text collation and
// exact integers. Historical SQLite primary keys allowed NULL; the nullable
// fixture therefore uses a unique key for staged rows.
const pgTypes = columns => columns.replace(/\bTEXT\b/g, 'text COLLATE "C"').replace(/\bINTEGER\b/g, 'integer').replace(/\bBLOB\b/g, 'bytea');
function createSql({ strictRunKeys }) {
  return TABLES.map(([name, columns]) => {
    let body = columns.replace('@ROWS_KEY', strictRunKeys ? 'PRIMARY KEY(run_id,row_number)' : 'UNIQUE(run_id,row_number)');
    if (strictRunKeys) body = body.replaceAll('run_id TEXT', 'run_id TEXT NOT NULL').replaceAll('row_number INTEGER', 'row_number INTEGER NOT NULL');
    return `CREATE TABLE ${rel(name)}(${pgTypes(body)});`;
  }).join('\n');
}
const foreignKeySql = () => TABLES.flatMap(([name, , fks]) => fks.map(([columns, parent, parentColumns]) =>
  `ALTER TABLE ${rel(name)} ADD FOREIGN KEY(${columns}) REFERENCES ${rel(parent)}(${parentColumns});`)).join('\n');
const NORMAL_TABLES = TABLES.map(([name]) => name).filter(name => !P.PROJECTED_TABLES.some(t => t.table === name));

async function adminQuery(sql) {
  const admin = new Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 5000 }); await admin.connect();
  try { return await admin.query(sql); } finally { await admin.end(); }
}
// One fresh synthetic database. Dropped with FORCE after the test.
async function database(t, { strictRunKeys = false, foreignKeys = true } = {}) {
  const url = new URL(ADMIN_URL);
  assert.ok(isLoopbackHostname(url.hostname), 'This synthetic test requires a loopback PostgreSQL server');
  assert.match(decodeURIComponent(url.pathname.slice(1)), /(?:^|_)test(?:_|$)/, 'Use a separately designated test database');
  const name = 'gp_owned_state_test_' + crypto.randomBytes(6).toString('hex'), clients = [];
  await adminQuery(`CREATE DATABASE ${name}`);
  t.after(async () => { for (const c of clients) await c.end().catch(() => {}); await adminQuery(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); });
  url.pathname = '/' + name;
  const open = async () => { const c = new Client({ connectionString: url.href }); await c.connect(); clients.push(c); return c; };
  const raw = await open();
  await raw.query('CREATE SCHEMA trade; CREATE SCHEMA integration; CREATE SCHEMA gp;' + createSql({ strictRunKeys }));
  const db = {
    raw, open,
    async all(sql, params = []) { return (await raw.query(sql, params)).rows; },
    async get(sql, params = []) { return (await raw.query(sql, params)).rows[0]; },
    async run(sql, params = []) { return raw.query(sql, params); },
    async insert(table, row) {
      const fields = Object.keys(row);
      await raw.query(`INSERT INTO ${rel(table)}(${fields.join(',')}) VALUES(${fields.map((_, i) => '$' + (i + 1)).join(',')})`, fields.map(f => row[f]));
    },
    async count(table, where = '', params = []) { return (await raw.query(`SELECT count(*)::int AS n FROM ${rel(table)} ${where}`, params)).rows[0].n; },
    // Post-data: adding constraints validates every existing row.
    async addForeignKeys() { await raw.query(foreignKeySql()); },
    // PostgreSQL equivalent of SQLite's foreign_key_check for bypassed rows.
    async foreignKeyCheck() {
      const violations = [];
      for (const [name, , fks] of TABLES) for (const [columns, parent, parentColumns] of fks) {
        const cs = columns.split(','), ps = parentColumns.split(',');
        const missing = (await raw.query(`SELECT count(*)::int AS n FROM ${rel(name)} c WHERE ${cs.map(c => 'c.' + c + ' IS NOT NULL').join(' AND ')}
          AND NOT EXISTS(SELECT 1 FROM ${rel(parent)} p WHERE ${cs.map((c, i) => 'p.' + ps[i] + '=c.' + c).join(' AND ')})`)).rows[0].n;
        if (missing) violations.push({ table: name, parent, missing });
      }
      return violations;
    },
    // PRAGMA foreign_keys=OFF for one relation: its constraint triggers stop.
    async disableForeignKeys(table) { await raw.query(`ALTER TABLE ${rel(table)} DISABLE TRIGGER ALL`); },
    async enableForeignKeys(table) { await raw.query(`ALTER TABLE ${rel(table)} ENABLE TRIGGER ALL`); },
  };
  if (foreignKeys) await db.addForeignKeys();
  return db;
}
// Exact recovery transport contract around a real pg client. Export runs in a
// repeatable-read snapshot as in owned recovery; restore owns its transaction.
function wrap(pg) {
  const cursors = new Map(); let inTransaction = false, implicit = null;
  return { cursors, writes: 0, connectionParameters: { host: SOCKET, port: 55484 }, async query(sql, args = []) {
    if (sql.startsWith("SELECT current_setting('unix_socket_directories')")) return { rows: [{ socket: this.connectionParameters.host, port: '55484', listen: '' }] };
    if (sql.startsWith('DECLARE ')) {
      const match = /^DECLARE "(gp_owned_export_[a-f0-9]{16})" NO SCROLL CURSOR FOR (SELECT .*)$/s.exec(sql);
      assert.ok(match); assert.equal(match[2].includes('LIMIT'), false); assert.equal(cursors.has(match[1]), false); cursors.set(match[1], true);
    } else if (sql.startsWith('FETCH FORWARD ')) {
      const match = /^FETCH FORWARD 100 FROM "(gp_owned_export_[a-f0-9]{16})"$/.exec(sql); assert.ok(match); assert.ok(cursors.has(match[1]));
    } else if (sql.startsWith('CLOSE ')) {
      const match = /^CLOSE "(gp_owned_export_[a-f0-9]{16})"$/.exec(sql); assert.ok(match); assert.equal(cursors.delete(match[1]), true);
    } else if (sql.startsWith('CREATE TEMP TABLE ')) assert.equal(/\btext\b(?! COLLATE "C")/.test(sql), false, 'temporary text keys must match the source C collation for recursive closure');
    else if (sql.includes('FROM pg_constraint f')) assert.ok(sql.includes('array_agg(ca.attname::text ORDER BY k.ord)') && sql.includes('array_agg(pa.attname::text ORDER BY k.ord)'), 'native pg must receive parsed text[] rather than unparsed name[] metadata');
    if (sql === 'BEGIN') inTransaction = true;
    const savepoint = /^SAVEPOINT ("gp_owned_[a-f0-9]{16}")$/.exec(sql);
    if (savepoint && !inTransaction) { await pg.query('BEGIN ISOLATION LEVEL REPEATABLE READ'); inTransaction = true; implicit = savepoint[1]; }
    try {
      const result = await pg.query(sql, args);
      if (sql.includes('jsonb_populate_recordset')) this.writes += result.rowCount;
      return { rows: result.rows, rowCount: result.rowCount };
    } finally {
      if (sql === 'COMMIT' || sql === 'ROLLBACK') inTransaction = false;
      if (implicit && sql === 'RELEASE SAVEPOINT ' + implicit) { implicit = null; inTransaction = false; await pg.query('ROLLBACK'); }
    }
  } };
}
// Pre-data restore target: tables without constraints, normal rows copied.
async function target(t, f) {
  const db = await database(t, { foreignKeys: false });
  for (const name of NORMAL_TABLES) {
    const rows = (await f.raw.query(`SELECT coalesce(jsonb_agg(t),'[]'::jsonb)::text AS rows FROM ${rel(name)} t`)).rows[0].rows;
    await db.raw.query(`INSERT INTO ${rel(name)} SELECT * FROM jsonb_populate_recordset(NULL::${rel(name)},$1::jsonb)`, [rows]);
  }
  db.sales = wrap(db.raw);
  db.client = () => wrap(db.raw);
  db.foreignKeyCheck = async () => { await db.addForeignKeys(); return []; };
  return db;
}

async function fixture(t, { bulk = 1000, authenticated = false, strictRunKeys = false } = {}) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gp-owned-state-test-'))); await fs.chmod(directory, 0o700);
  const db = await database(t, { strictRunKeys, foreignKeys: false });
  await db.raw.query('CREATE TABLE gp.trade_source_references(id text COLLATE "C" PRIMARY KEY); CREATE TABLE gp.import_master_holds(record_id text COLLATE "C",consumer_id text COLLATE "C"); CREATE TABLE gp.article_reference_snapshots(product_id text COLLATE "C",revision integer);');
  const protection = createDataImportProtection({ encryptionKey: Buffer.alloc(32, 6), indexKey: Buffer.alloc(32, 17), keyId: 'owned-state' });
  t.after(async () => { protection.destroy(); await fs.rm(directory, { recursive: true, force: true }); });
  const insert = db.insert;
  const defs = definitions('trade'), masterDef = defs.find(d => d.name === 'ARTIKEL_STAMM'), historyDef = defs.find(d => d.name === 'ARTIKEL_FILIALEN'), fileSha256 = 'a'.repeat(64);
  const sourceId = protection.digest(['source', { scopeId: 'scope', ownerId: 'owner' }, 'trade', fileSha256]);
  const source = { kind: 'trade', sourceId, fileSha256, bytes: 4096, fileName: 'Trade.accdb', capturedAt: 1, appliedAt: 2, revision: 1, requiresPassword: false, file: sourceId + '.source' };
  const proof = { version: 1, available: true, generation: 1, kinds: SOURCE_KINDS.map(kind => ({ kind, current: kind === 'trade' ? source : null, previous: null })), candidates: [],
    files: [{ file: 'index.source-archive', bytes: 1, sha256: 'c'.repeat(64) }, { file: source.file, bytes: 4096, sha256: 'd'.repeat(64) }] };
  proof.generationSha256 = sha(JSON.stringify({ generation: proof.generation, kinds: proof.kinds, candidates: proof.candidates, files: proof.files }));
  const sourceReplayPlan = { format: 'grabenplaner-access-source-replay-v1', archiveGenerationSha256: proof.generationSha256, stockPublications: [], sources: [{ sourceId, kind: 'trade', fileSha256, bytes: 4096, strategy: 'normal-import',
    scopeId: 'scope', ownerId: 'owner', createdAt: TIME, appliedAt: TIME, orderBasis: 'apply-progress', retirement: null, sourceRevision: 1, sourceMetadataSha256: 'e'.repeat(64), genericCash: false, genericCashBatches: [],
    tables: defs.map(d => ({ name: d.name, profileHash: d.profile.fingerprint, declaredRows: 1, expectedRows: 1, runId: sha('run-' + d.name), deferred: null, countApproved: false, exceptionRanges: [] })) }] };
  sourceReplayPlan.planSha256 = sha(C.canonical(sourceReplayPlan));
  const runManifest = (def, sourceInstance = 'tradefoto-trade', file = fileSha256) => ({ sourceInstance, fileSha256: file,
    ...(authenticated ? { schemaSha256: def.profile.schemaSha256, expectedRows: bulk, declaredRows: bulk, snapshotAt: TIME, gates: [] } : {}) });
  const run = (id, def, status = 'applied', sourceInstance = 'tradefoto-trade', file = fileSha256) => insert('data_import_runs', { id, scope_id: 'scope', owner_id: 'owner', profile_hash: def.profile.fingerprint,
    manifest: JSON.stringify(runManifest(def, sourceInstance, file)), status });
  const undoProfile = H.profileFor('cash', 'Umsatz_Kasse_Details');
  const runId = (label, def, sourceInstance = 'tradefoto-trade', file = fileSha256) => authenticated
    ? protection.digest(['run', C.VERSION, { scopeId: 'scope', ownerId: 'owner' }, def.profile.fingerprint, runManifest(def, sourceInstance, file), 'default']) : sha(label);
  const masterRun = runId('run-ARTIKEL_STAMM', masterDef), historyRun = runId('run-ARTIKEL_FILIALEN', historyDef), pendingRun = sha('pending'), unknownRun = sha('unknown'), undoRun = runId('undo', { profile: undoProfile }, 'tradefoto-cash', 'b'.repeat(64));
  await run(masterRun, masterDef); await run(historyRun, historyDef); await run(pendingRun, masterDef, 'needs_review'); await run(unknownRun, masterDef, 'applied', 'own-source');
  await run(undoRun, { profile: undoProfile }, 'reverted', 'tradefoto-cash', 'b'.repeat(64));
  await insert('data_import_events', { id: uuid(90), run_id: undoRun, action: 'import.undo' });
  const masters = [], masterValues = new Map(), historyValues = new Map();
  for (const n of [1, 2, 3, 4, 5]) {
    const raw = Object.fromEntries(masterDef.profile.fields.map(field => [field.source, null])); raw.EAN = String(n); raw.Artikelbezeichnung = n === 1 ? 'Own protected anchor' : 'Source ' + n;
    const normalized = C.normalizeDataImportRow(masterDef.profile, raw), header = { id: uuid(n), scope_id: 'scope', source_instance: n === 4 ? 'own-source' : 'tradefoto-trade', source_table: masterDef.name,
      profile_hash: masterDef.profile.fingerprint, identity_hash: M.masterIdentity(protection, { scopeId: 'scope', sourceInstance: n === 4 ? 'own-source' : 'tradefoto-trade' }, masterDef.name, normalized.key), revision: 3, updated_by: 'owner', updated_at: TIME };
    await insert('import_master_records', header);
    masterValues.set(header.id, normalized);
    for (const segment of M.masterSegments(masterDef.name, normalized.data)) await insert('import_master_segments', { record_id: header.id, kind: segment.kind, data_class: segment.dataClass,
      payload: protection.seal(segment.data, ['master-segment', 'scope', header.source_instance, masterDef.name, header.identity_hash, header.id, header.profile_hash, 3, segment.kind, segment.dataClass]) });
    const linkRun = n === 3 ? pendingRun : n === 4 ? unknownRun : masterRun;
    await insert('data_import_links', { id: sha('link-' + n), scope_id: 'scope', entity: masterDef.profile.entity, target_id: header.id, revision: 1, last_run_id: linkRun, payload: 'kept opaque link-' + n }); masters.push(header);
  }
  await db.raw.query('INSERT INTO gp.import_master_holds VALUES($1,$2)', [uuid(1), 'own-repair-decision']);
  await insert('import_master_relations', { record_id: uuid(1), slot: 0, parent_table: masterDef.name, identity_hash: masters[4].identity_hash, state: 'candidate', evidence: 'own anchor parent' });
  for (const [id, payload] of [[pendingRun, 'Own pending review'], [unknownRun, 'Own Core-target undo']]) {
    await insert('data_import_rows', { run_id: id, row_number: 1, identity_hash: sha('link-' + (id === pendingRun ? 3 : 4)), payload, state: 'conflict' });
    await insert('data_import_changes', { run_id: id, row_number: 1, identity_hash: sha('link-' + (id === pendingRun ? 3 : 4)), payload: payload + ' before-image', reverted_at: null });
    await insert('data_import_run_state_counts', { run_id: id, state: 'conflict', count: 1 });
  }
  const history = async (id, def, runId, revision = 1, parent = null, file = fileSha256, ownUndo = false, actor = 'owner') => {
    const sourceName = def.source || 'cash', raw = Object.fromEntries(def.profile.fields.map(field => [field.source, null]));
    if (def.name === 'ARTIKEL_FILIALEN') { raw.EAN = id; raw.FilialID = '18'; }
    else if (def.name === 'Umsatz_KASSE') Object.assign(raw, { Bonnr: id, Filialid: '18', Kassenid: '1', Bondatum: '2010-01-02T00:00:00.000' });
    else raw.RepID = id;
    const normalized = C.normalizeDataImportRow(def.profile, raw), header = { id, scope_id: 'scope', source_instance: sourceName === 'cash' ? 'tradefoto-cash' : 'tradefoto-trade', source: sourceName,
      source_table: def.name, profile_hash: def.profile.fingerprint, identity_hash: H.historyIdentity(protection, { scopeId: 'scope', sourceInstance: sourceName === 'cash' ? 'tradefoto-cash' : 'tradefoto-trade' }, sourceName, def.name, normalized.key, def.profile.fingerprint), revision };
    await insert('import_history_records', header);
    historyValues.set(header.id, normalized);
    for (let rev = 1; rev <= revision; rev++) {
      const v = { record_id: id, revision: rev, file_sha256: rev === revision ? file : fileSha256, snapshot_at: TIME, imported_by: actor, imported_at: TIME,
        run_id: rev === revision ? runId : historyRun, master_source_instance: 'tradefoto-trade', business_date: null, parent_id: parent, parent_revision: parent ? 1 : null };
      const context = ['history-version', 'scope', header.source_instance, sourceName, def.name, id, header.identity_hash, header.profile_hash, rev, v.file_sha256, TIME, actor, TIME, v.run_id, 'tradefoto-trade', null, parent, parent ? 1 : null];
      await insert('import_history_versions', { ...v, payload: protection.seal({ references: [], dependencyToken: 'f'.repeat(64), dataHash: protection.digest(normalized.data), restoredFromRevision: ownUndo && rev === revision ? 1 : null }, context) });
      for (const segment of H.historySegments(sourceName, def.name, normalized.data, def.profile.fingerprint)) await insert('import_history_segments', { record_id: id, revision: rev, data_class: segment.dataClass, payload: protection.seal(segment.data, [...context, 'segment', segment.dataClass]) });
      if (ownUndo && rev === revision) masters.undoContext = context;
    }
  };
  await history(uuid(22), { source: 'cash', name: 'Umsatz_KASSE', profile: H.profileFor('cash', 'Umsatz_KASSE') }, historyRun);
  await history(uuid(23), { source: 'cash', name: 'Umsatz_Kasse_Details', profile: undoProfile }, undoRun, 2, uuid(22), 'b'.repeat(64), true);
  for (let i = 0; i < bulk; i++) await history(uuid(1000 + i), historyDef, historyRun);
  for (const [index, system] of ['tradefoto.artikel_stamm', 'manual.article-catalog', 'tradefoto.article.import.undo', 'unknown.future'].entries()) {
    const snap = sha('snapshot-' + index), product = uuid(200 + index);
    await insert('sales_article_import_snapshots', { id: snap, source_system: system, source_file_sha256: fileSha256 });
    await insert('sales_articles', { product_id: product, article_number: 'A' + index, current_revision: 2 });
    await insert('sales_article_import_snapshots', { id: sha('old-' + index), source_system: 'tradefoto.artikel_stamm', source_file_sha256: fileSha256 });
    for (const revision of [1, 2]) await insert('sales_article_revisions', { product_id: product, revision, article_number: 'A' + index, description: system + ' original ' + revision, active: 1, source_snapshot_id: revision === 2 ? snap : sha('old-' + index) });
    for (const snapshot of [snap, sha('old-' + index)]) await insert('sales_article_price_snapshots', { id: sha('price-' + snapshot), product_id: product, source_snapshot_id: snapshot, amount: '0.300000000001', source_field: 'Vkp1' });
    await insert('sales_article_identifiers', { id: uuid(300 + index), product_id: product, source_snapshot_id: snap, identifier_value: 'own-' + index });
    await insert('sales_article_import_impacts', { snapshot_id: snap, ordinal: 1, product_id: product, imported_revision: 2, previous_current_revision: 1 });
    await insert('sales_article_import_findings', { snapshot_id: snap, ordinal: 1, code: 'source_detail' });
  }
  await db.raw.query('INSERT INTO gp.article_reference_snapshots VALUES($1,1)', [uuid(200)]);
  await insert('sales_article_own_images', { article_number: 'A1', content: Buffer.from('original own photo') });
  await insert('own_unknown_notes', { id: 'own-note', note: 'Never part of an import' });
  // Post-data constraints validate the complete fixture (foreign_key_check).
  await db.addForeignKeys(); assert.deepEqual(await db.foreignKeyCheck(), []);
  const sales = wrap(await db.open()), core = wrap(await db.open());
  return { ...db, directory, sales, core, protection, archiveProof: proof, sourceReplayPlan, masters, masterValues, historyValues, masterRun, historyRun, pendingRun, undoRun, addHistory: history, addRun: run };
}
// Plain export inputs: the database helpers are not part of the operation API.
const inputs = f => ({ core: f.core, sales: f.sales, protection: f.protection, directory: f.directory, archiveProof: f.archiveProof, sourceReplayPlan: f.sourceReplayPlan });
const fresh = f => ({ core: f.core, sales: f.sales, protection: f.protection, directory: f.directory, basis: P.FRESH_BASIS });
const restore = (f, sales, plan, extra = {}) => P.restoreOwnedState({ sales, protection: f.protection, plan, directory: f.directory, isolatedRecovery: true, ...extra });
const cursorOn = (sql, table) => sql.startsWith('DECLARE ') && sql.includes('CURSOR FOR SELECT t.* FROM "integration"."' + table + '"');

test('sparse state preserves own/unknown/pending rows, Core master hold, native catalog values and a real undo version', live, async t => {
  const f = await fixture(t), plan = await P.exportOwnedState(inputs(f)), targetDb = await target(t, f);
  assert.equal(P.validateOwnedPlan(plan), plan); assert.ok(plan.rows < 100); assert.equal(plan.stats.masterAnchors, 4); assert.equal(plan.stats.historyAnchors, 2);
  const result = await restore(f, targetDb.sales, plan); assert.equal(result.verified, true); assert.equal(result.rehydrated, false);
  assert.deepEqual(await targetDb.foreignKeyCheck(), []);
  assert.deepEqual((await targetDb.all('SELECT id FROM trade.import_master_records ORDER BY id')).map(r => r.id), [1, 3, 4, 5].map(uuid));
  assert.equal(await targetDb.count('import_history_records'), 2);
  const undone = await targetDb.get('SELECT payload FROM integration.import_history_versions WHERE record_id=$1 AND revision=2', [uuid(23)]);
  assert.equal(f.protection.open(undone.payload, f.masters.undoContext).restoredFromRevision, 1);
  assert.deepEqual((await targetDb.all('SELECT run_id,payload FROM integration.data_import_rows ORDER BY run_id')).map(r => r.payload).sort(), ['Own Core-target undo', 'Own pending review'].sort());
  assert.equal(await targetDb.count('sales_article_price_snapshots'), 7);
  const price = id => targetDb.get('SELECT amount FROM trade.sales_article_price_snapshots WHERE id=$1', [id]);
  assert.equal((await price(sha('price-' + sha('old-0')))).amount, '0.300000000001', 'Core loan snapshot retains its original imported prices');
  assert.equal((await price(sha('price-' + sha('old-2')))).amount, '0.300000000001', 'native undo retains prices of its previous imported revision');
  assert.equal(await price(sha('price-' + sha('snapshot-0'))), undefined, 'ordinary current imported prices await replay');
  assert.equal(await targetDb.count('sales_article_revisions'), 8);
  assert.equal(Buffer.from((await targetDb.get('SELECT content FROM trade.sales_article_own_images WHERE article_number=$1', ['A1'])).content).toString(), 'original own photo');
  assert.equal((await targetDb.get('SELECT note FROM integration.own_unknown_notes')).note, 'Never part of an import');
  assert.equal((await targetDb.get('SELECT action FROM integration.data_import_events')).action, 'import.undo');
  assert.ok(!(await fs.readFile(path.join(f.directory, plan.file), 'utf8')).includes('Own pending review'));
});
test('completed imported row volume does not enlarge the sparse state file or manifest', live, async t => {
  const small = await fixture(t, { bulk: 1 }), large = await fixture(t, { bulk: 2000 });
  const a = await P.exportOwnedState(inputs(small)), b = await P.exportOwnedState(inputs(large));
  assert.equal(a.rows, b.rows); assert.equal(a.bytes, b.bytes); assert.equal(JSON.stringify(a).length, JSON.stringify(b).length);
  assert.equal(a.tables.find(t => t.table === 'import_history_records').rows, 2);
});

test('retained pending work crosses cursor batches without gaps and closes its portal', live, async t => {
  const f = await fixture(t, { bulk: 1 });
  for (let number = 2; number <= 251; number++) await f.insert('data_import_rows', { run_id: f.pendingRun,
    row_number: number, identity_hash: sha('link-3'), payload: 'pending-' + number, state: 'conflict' });
  const plan = await P.exportOwnedState(inputs(f)), targetDb = await target(t, f);
  await restore(f, targetDb.sales, plan);
  const rows = db => db.all('SELECT row_number,payload FROM integration.data_import_rows WHERE run_id=$1 ORDER BY row_number', [f.pendingRun]);
  assert.deepEqual(await rows(targetDb), await rows(f), 'same rows and original order');
  assert.equal(f.sales.cursors.size, 0);
});

test('a cursor fetch failure retains its original error and removes the incomplete export', live, async t => {
  const f = await fixture(t, { bulk: 1 }), query = f.sales.query.bind(f.sales), failure = new Error('synthetic cursor read failure');
  f.sales.query = async (...args) => { if (args[0].startsWith('FETCH FORWARD ')) throw failure; return query(...args); };
  await assert.rejects(P.exportOwnedState(inputs(f)), error => error === failure);
  assert.equal(f.sales.cursors.size, 0);
  await assert.rejects(fs.access(path.join(f.directory, P.FILE)), { code: 'ENOENT' });
});

test('pending rows and changes retain their original links even when the last linked run is reconstructible', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true });
  for (const [number, link] of [[2, 2], [3, 2], [4, 5]]) await f.insert('data_import_rows', { run_id: f.pendingRun, row_number: number, identity_hash: sha('link-' + link), payload: 'own pending association', state: 'conflict' });
  for (const [number, link] of [[3, 2], [4, 5]]) await f.insert('data_import_changes', { run_id: f.pendingRun, row_number: number, identity_hash: sha('link-' + link), payload: 'own pending before-image', reverted_at: null });
  const plan = await P.exportOwnedState(fresh(f)), targetDb = await target(t, f);
  await restore(f, targetDb.sales, plan);
  assert.deepEqual((await targetDb.all('SELECT id FROM integration.data_import_links ORDER BY id')).map(row => row.id), [2, 3, 4, 5].map(n => sha('link-' + n)).sort());
  assert.deepEqual((await targetDb.all('SELECT id FROM trade.import_master_records ORDER BY id')).map(row => row.id), [1, 2, 3, 4, 5].map(uuid));
  assert.equal(await targetDb.count('data_import_rows'), 5);
  assert.deepEqual(await targetDb.foreignKeyCheck(), []);
});
test('uncovered current source facts and unexpected incoming GP foreign keys refuse the reduced point', live, async t => {
  const f = await fixture(t, { bulk: 1 }); f.sourceReplayPlan.sources[0].tables.find(t => t.name === 'ARTIKEL_FILIALEN').runId = sha('not-the-current-run');
  const { planSha256, ...body } = f.sourceReplayPlan; f.sourceReplayPlan.planSha256 = sha(C.canonical(body));
  await assert.rejects(P.exportOwnedState(inputs(f)), error => error.code === 'PG_DEPLOY_ACCESS_SOURCE_COVERAGE');
  await assert.rejects(fs.access(path.join(f.directory, P.FILE)), { code: 'ENOENT' });
  const master = await fixture(t, { bulk: 1 }); await master.run('DELETE FROM integration.data_import_links WHERE target_id=$1', [uuid(2)]);
  await assert.rejects(P.exportOwnedState(inputs(master)), error => error.code === 'PG_DEPLOY_ACCESS_SOURCE_COVERAGE');
  const price = await fixture(t, { bulk: 1 }); await price.run('UPDATE trade.sales_article_import_snapshots SET source_file_sha256=$1 WHERE id=$2', ['b'.repeat(64), sha('snapshot-0')]);
  await assert.rejects(P.exportOwnedState(inputs(price)), error => error.code === 'PG_DEPLOY_ACCESS_SOURCE_COVERAGE');
  const g = await fixture(t, { bulk: 1 });
  await g.run('CREATE TABLE integration.own_new_history_reference(id text COLLATE "C" PRIMARY KEY,record_id text COLLATE "C" REFERENCES integration.import_history_records(id))');
  await g.run('INSERT INTO integration.own_new_history_reference VALUES($1,$2)', ['own', uuid(1000)]);
  await assert.rejects(P.exportOwnedState(inputs(g)), error => error.code === 'PG_DEPLOY_OWNED_FK_CLOSURE');
});
test('component hardlinks, ancestor junctions, corrupted bytes and live sockets are rejected before inserts', live, async t => {
  const f = await fixture(t, { bulk: 1 }), plan = await P.exportOwnedState(inputs(f)), empty = await database(t, { foreignKeys: false }), sales = wrap(empty.raw);
  const component = path.join(f.directory, P.FILE), linked = path.join(f.directory, 'extra-hardlink'); await fs.link(component, linked);
  await assert.rejects(restore(f, sales, plan), /OWNED_FILE/); await fs.unlink(linked);
  const ancestor = path.join(f.directory, 'alias'); await fs.symlink(f.directory, ancestor, 'junction');
  await assert.rejects(restore(f, sales, plan, { directory: ancestor }), /OWNED_DIRECTORY/);
  const remote = wrap(empty.raw); remote.connectionParameters.host = '127.0.0.1';
  await assert.rejects(restore(f, remote, plan), /ISOLATION_REQUIRED/);
  const bytes = await fs.readFile(component); bytes[20] ^= 1; await fs.writeFile(component, bytes);
  await assert.rejects(restore(f, sales, plan), /FILE_HASH/); assert.equal(sales.writes, 0);
});
test('failed sparse insertion rolls back every projected row and retains normal own state', live, async t => {
  const f = await fixture(t, { bulk: 1 }), plan = await P.exportOwnedState(inputs(f)), targetDb = await target(t, f);
  const sales = targetDb.sales, query = sales.query.bind(sales); let inserts = 0;
  sales.query = async (sql, args) => { if (sql.includes('jsonb_populate_recordset') && ++inserts === 3) throw new Error('synthetic sparse insert failure'); return query(sql, args); };
  await assert.rejects(restore(f, sales, plan), /synthetic sparse insert failure/);
  for (const table of P.PROJECTED_TABLES) assert.equal(await targetDb.count(table.table), 0, table.table);
  assert.equal((await targetDb.get('SELECT note FROM integration.own_unknown_notes')).note, 'Never part of an import');
});
test('large unknown GP evidence is chunked without exposing or changing its original bytes', live, async t => {
  const f = await fixture(t, { bulk: 1 }), value = 'own-protected-opaque-' + 'q'.repeat(1_200_000);
  await f.run('UPDATE integration.data_import_rows SET payload=$1 WHERE run_id=$2', [value, f.pendingRun]);
  const plan = await P.exportOwnedState(inputs(f)), targetDb = await target(t, f);
  assert.ok(!(await fs.readFile(path.join(f.directory, plan.file), 'utf8')).includes('own-protected-opaque-'));
  await restore(f, targetDb.sales, plan);
  assert.equal((await targetDb.get('SELECT payload FROM integration.data_import_rows WHERE run_id=$1', [f.pendingRun])).payload, value);
});
test('legacy cash omission is covered by its actual batch actor and never by the compact source checkpoint alone', live, async t => {
  const f = await fixture(t, { bulk: 1 }), cashProfile = H.profileFor('cash', 'Umsatz_KASSE'), runId = sha('legacy-cash-run'), fileSha256 = 'a'.repeat(64);
  await f.addRun(runId, { profile: cashProfile }, 'applied', 'tradefoto-cash'); await f.run('UPDATE integration.data_import_runs SET owner_id=$1 WHERE id=$2', ['legacy-owner', runId]);
  await f.addHistory(uuid(700), { source: 'cash', name: 'Umsatz_KASSE', profile: cashProfile }, runId, 1, null, fileSha256, false, 'legacy-owner');
  const sourceId = f.protection.digest(['source', { scopeId: 'scope', ownerId: 'owner' }, 'cash', fileSha256]);
  const source = { ...f.archiveProof.kinds[0].current, kind: 'cash', sourceId, file: sourceId + '.source' };
  f.archiveProof.kinds.find(s => s.kind === 'cash').current = source; f.archiveProof.files.push({ file: source.file, bytes: 4096, sha256: 'f'.repeat(64) });
  f.archiveProof.generationSha256 = sha(JSON.stringify({ generation: f.archiveProof.generation, kinds: f.archiveProof.kinds, candidates: f.archiveProof.candidates, files: f.archiveProof.files }));
  f.sourceReplayPlan.archiveGenerationSha256 = f.archiveProof.generationSha256;
  const oldTable = { name: 'Umsatz_KASSE', profileHash: cashProfile.fingerprint, declaredRows: 1, expectedRows: 1, runId, deferred: null, countApproved: false, exceptionRanges: [] };
  const cash = { sourceId, kind: 'cash', fileSha256, bytes: 4096, strategy: 'cash-snapshot-plan', scopeId: 'scope', ownerId: 'owner', createdAt: TIME, appliedAt: TIME, orderBasis: 'apply-progress', retirement: null, sourceRevision: 1, sourceMetadataSha256: 'e'.repeat(64),
    tables: definitions('cash').map(d => ({ name: d.name, profileHash: d.profile.fingerprint, declaredRows: 0, expectedRows: 0, runId: sha('compact-' + d.name), deferred: null, countApproved: false, exceptionRanges: [] })),
    genericCash: true, genericCashBatches: [{ scopeId: 'scope', ownerId: 'legacy-owner', snapshotAt: TIME, appliedAt: TIME, tables: [oldTable] }] };
  f.sourceReplayPlan.sources.push(cash); const rehash = () => { const { planSha256, ...body } = f.sourceReplayPlan; f.sourceReplayPlan.planSha256 = sha(C.canonical(body)); }; rehash();
  const plan = await P.exportOwnedState(inputs(f)); assert.equal(plan.stats.historyAnchors, 2);
  const bytes = await fs.readFile(path.join(f.directory, P.FILE));
  cash.genericCashBatches[0].ownerId = 'owner'; rehash();
  await assert.rejects(P.exportOwnedState(inputs(f)), error => error.code === 'PG_DEPLOY_ACCESS_SOURCE_COVERAGE');
  assert.deepEqual(await fs.readFile(path.join(f.directory, P.FILE)), bytes, 'an admission failure must never unlink an existing component');
  cash.genericCashBatches[0].ownerId = 'legacy-owner'; rehash();
  await assert.rejects(P.exportOwnedState(inputs(f)), { code: 'EEXIST' }); assert.deepEqual(await fs.readFile(path.join(f.directory, P.FILE)), bytes);
});

test('a retained stock anchor must be an authenticated current member of the required published snapshot', live, async t => {
  const make = async (ownUndo = false) => {
    const f = await fixture(t, { bulk: 0 }), recordId = uuid(1000), def = definitions('trade').find(d => d.name === 'ARTIKEL_FILIALEN'), profileHash = def.profile.fingerprint;
    await f.addHistory(recordId, def, ownUndo ? f.undoRun : f.historyRun, ownUndo ? 2 : 1, null, 'a'.repeat(64), ownUndo);
    await f.insert('import_history_holds', { record_id: recordId, consumer_id: 'own-stock-decision' });
    const stock = { scopeId: 'scope', sourceInstance: 'tradefoto-trade', profileHash, fileSha256: 'a'.repeat(64), snapshotAt: TIME, ownerId: 'owner', expectedRows: 1, originalRunId: f.historyRun };
    const header = ['history-snapshot', f.historyRun, 'scope', 'tradefoto-trade', profileHash, stock.fileSha256, TIME, 'owner', 1];
    await f.insert('import_history_snapshots', { run_id: f.historyRun, scope_id: 'scope', source_instance: 'tradefoto-trade', profile_hash: profileHash, file_sha256: stock.fileSha256,
      snapshot_at: TIME, owner_id: 'owner', expected_rows: 1, status: 'published', payload: f.protection.seal({ version: 1 }, [...header, 'published']) });
    const record = await f.get('SELECT r.*,v.file_sha256,v.snapshot_at,v.imported_by,v.imported_at,v.run_id,v.master_source_instance,v.business_date,v.parent_id,v.parent_revision,v.payload FROM integration.import_history_records r JOIN integration.import_history_versions v ON v.record_id=r.id AND v.revision=1 WHERE r.id=$1', [recordId]);
    const version = f.protection.open(record.payload, ['history-version', 'scope', 'tradefoto-trade', 'trade', 'ARTIKEL_FILIALEN', recordId, record.identity_hash, profileHash, 1, stock.fileSha256, TIME, 'owner', TIME, f.historyRun, 'tradefoto-trade', null, null, null]);
    await f.insert('import_history_snapshot_members', { run_id: f.historyRun, row_number: 1, record_id: recordId, revision: 1, payload: f.protection.seal({ dataHash: version.dataHash }, [...header, 'building', 'member', 1, recordId, 1]) });
    f.sourceReplayPlan.stockPublications.push(stock); const { planSha256, ...body } = f.sourceReplayPlan; f.sourceReplayPlan.planSha256 = sha(C.canonical(body));
    return f;
  };
  const positive = await make(), plan = await P.exportOwnedState(inputs(positive)); assert.equal(plan.stats.historyAnchors, 3);
  const mismatch = await make(true); assert.deepEqual(await mismatch.foreignKeyCheck(), []);
  await assert.rejects(P.exportOwnedState(inputs(mismatch)), { code: 'PG_DEPLOY_ACCESS_STOCK_ANCHOR' });
  await assert.rejects(fs.access(path.join(mismatch.directory, P.FILE)), { code: 'ENOENT' });
  const corrupt = await make(); await corrupt.run('UPDATE integration.import_history_snapshots SET payload=$1', ['corrupt-publication-proof']);
  await assert.rejects(P.exportOwnedState(inputs(corrupt)));
  const stale = await make(); await stale.insert('import_history_snapshots', { ...(await stale.get('SELECT * FROM integration.import_history_snapshots')), run_id: sha('newer-publication'), snapshot_at: '2026-11-16T13:00:00.000Z' });
  await assert.rejects(P.exportOwnedState(inputs(stale)), { code: 'PG_DEPLOY_ACCESS_STOCK_ANCHOR' });
  const omitted = await make(); omitted.sourceReplayPlan.stockPublications = []; const { planSha256, ...body } = omitted.sourceReplayPlan; omitted.sourceReplayPlan.planSha256 = sha(C.canonical(body));
  await assert.rejects(P.exportOwnedState(inputs(omitted)), { code: 'PG_DEPLOY_ACCESS_STOCK_ANCHOR' });
});

test('fresh-generation V4 creates and restores sparse GP state without old originals or a future source plan', live, async t => {
  const f = await fixture(t, { bulk: 2000, authenticated: true });
  const plan = await P.exportOwnedState(fresh(f));
  assert.equal(plan.format, P.FRESH_FORMAT); assert.equal(plan.basis, 'fresh-source-rebuild'); assert.equal(Object.hasOwn(plan, 'archiveGenerationSha256'), false);
  assert.equal(plan.stats.completedAccessRuns, 3); assert.equal(plan.stats.masterAnchors, 4); assert.equal(plan.stats.historyAnchors, 2); assert.ok(plan.rows < 100);
  const targetDb = await target(t, f);
  const restored = await restore(f, targetDb.sales, plan);
  assert.equal(restored.verified, true); assert.equal(restored.requiresFreshAccess, true); assert.equal(restored.rehydrated, false);
  assert.deepEqual(await targetDb.foreignKeyCheck(), []);
  assert.equal(await targetDb.count('import_history_records'), 2, 'bulk Access facts can be regenerated from a new generation');
  assert.equal((await targetDb.get('SELECT payload FROM integration.data_import_rows WHERE run_id=$1', [f.pendingRun])).payload, 'Own pending review');
  assert.equal((await targetDb.get('SELECT payload FROM integration.data_import_changes WHERE run_id=$1', [sha('unknown')])).payload, 'Own Core-target undo before-image');
  assert.equal((await targetDb.get('SELECT description FROM trade.sales_article_revisions WHERE product_id=$1 AND revision=2', [uuid(201)])).description, 'manual.article-catalog original 2');
  assert.equal((await targetDb.get('SELECT amount FROM trade.sales_article_price_snapshots WHERE id=$1', [sha('price-' + sha('old-0'))])).amount, '0.300000000001');
  assert.equal(Buffer.from((await targetDb.get('SELECT content FROM trade.sales_article_own_images')).content).toString(), 'original own photo');
  const tampered = { ...plan, archiveGenerationSha256: 'f'.repeat(64) }; assert.throws(() => P.validateOwnedPlan(tampered), /OWNED_SHAPE/);
  assert.throws(() => P.validateOwnedPlan({ ...plan, basis: 'archived-originals' }), /OWNED_PLAN/);
  await assert.rejects(P.exportOwnedState({ ...fresh(f), basis: 'archive-optional' }), /OWNED_BASIS/);
});

test('fresh omission requires actual completed run HMAC, exact schema and recognized profile namespace', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true }), row = await f.get('SELECT * FROM integration.data_import_runs WHERE id=$1', [f.masterRun]);
  const options = { basis: P.FRESH_BASIS, protection: f.protection };
  assert.equal(P.classifyRun(row, options).omit, true);
  for (const mutate of [copy => copy.id = sha('forged-run'), copy => copy.owner_id = 'other-owner', copy => copy.attempt_id = 'other-attempt',
    copy => copy.profile_hash = 'f'.repeat(64), copy => copy.status = 'needs_review',
    copy => { const data = JSON.parse(copy.manifest); data.schemaSha256 = 'f'.repeat(64); copy.manifest = JSON.stringify(data); },
    copy => { const data = JSON.parse(copy.manifest); data.sourceInstance = 'own-source'; copy.manifest = JSON.stringify(data); }]) {
    const copy = { ...row }; mutate(copy); assert.equal(P.classifyRun(copy, options).omit, false);
  }
  const forgedRun = sha('own-evidence-with-copied-source-profile'); await f.addRun(forgedRun, definitions('trade').find(d => d.name === 'ARTIKEL_STAMM'));
  await f.insert('data_import_rows', { run_id: forgedRun, row_number: 1, identity_hash: sha('own-row'), payload: 'own evidence with copied Access profile', state: 'conflict' });
  const plan = await P.exportOwnedState(fresh(f));
  assert.equal(plan.stats.retainedPendingOrUnknownRuns, 3); assert.equal(plan.tables.find(table => table.table === 'data_import_rows').rows, 3);
});

test('fresh-generation mode still rejects missing retained foreign-key anchors before sealing', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true });
  await f.run('CREATE TABLE integration.own_future_history_link(id text COLLATE "C" PRIMARY KEY,record_id text COLLATE "C" REFERENCES integration.import_history_records(id))');
  await f.run('INSERT INTO integration.own_future_history_link VALUES($1,$2)', ['own', uuid(1000)]);
  await assert.rejects(P.exportOwnedState(fresh(f)), { code: 'PG_DEPLOY_OWNED_FK_CLOSURE' });
  await assert.rejects(fs.access(path.join(f.directory, P.FILE)), { code: 'ENOENT' });
});

test('indexed history closure checks the complete composite key of retained segments', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true });
  const retained = uuid(1000);
  await f.insert('import_history_holds', { record_id: retained, consumer_id: 'own-revision-link' });
  // Disabled constraint triggers: the orphan is stored and the edge is no
  // longer enforced, so only the exact composite row check can find it.
  await f.disableForeignKeys('import_history_segments');
  await f.insert('import_history_segments', { record_id: retained, revision: 900000, data_class: 'sales', payload: 'missing revision fixture' });
  await assert.rejects(P.exportOwnedState(fresh(f)), { code: 'PG_DEPLOY_OWNED_FK_CLOSURE' });
  await assert.rejects(fs.access(path.join(f.directory, P.FILE)), { code: 'ENOENT' });
});

test('matching retained selectors use enforced foreign keys while disabled or unknown constraints require row checks', live, async t => {
  for (const change of [null, { enforced: false }, { validated: false }, { deferrable: true }, { noInheritance: false }]) {
    const f = await fixture(t, { bulk: 1, authenticated: true }), native = f.sales.query.bind(f.sales);
    let checkedSegments = 0;
    f.sales.query = async (sql, args) => {
      if (sql.startsWith('SELECT EXISTS(') && sql.includes('FROM "integration"."import_history_segments" c')) checkedSegments++;
      const result = await native(sql, args);
      if (change && sql.includes('FROM pg_constraint f')) result.rows = result.rows.map(edge => ({ ...edge, ...change }));
      return result;
    };
    await P.exportOwnedState(fresh(f));
    assert.equal(checkedSegments > 0, Boolean(change), JSON.stringify(change));
  }
});

async function onlyCompletedRuns(t, { strictRunKeys = true } = {}) {
  const f = await fixture(t, { bulk: 1, authenticated: true, strictRunKeys });
  await f.run('DELETE FROM integration.data_import_change_payload_refs; DELETE FROM integration.data_import_row_payload_refs; DELETE FROM integration.data_import_changes; DELETE FROM integration.data_import_rows; DELETE FROM integration.data_import_run_state_counts; DELETE FROM integration.data_import_events;');
  await f.run('DELETE FROM integration.data_import_links WHERE last_run_id NOT IN ($1,$2)', [f.masterRun, f.historyRun]);
  await f.run('DELETE FROM integration.data_import_runs WHERE id NOT IN ($1,$2)', [f.masterRun, f.historyRun]);
  await f.insert('data_import_rows', { run_id: f.masterRun, row_number: 1, identity_hash: sha('rebuild-row'), payload: 'derived source row', state: 'unchanged' });
  await f.insert('data_import_changes', { run_id: f.masterRun, row_number: 1, identity_hash: sha('rebuild-row'), payload: 'derived change', reverted_at: null });
  await f.insert('data_import_payload_blocks', { id: 'block', scope_id: 'scope', owner_id: 'owner', profile_hash: 'unknown', source_system: 'own', source_instance: 'own', source_table: 'own', entity: 'own', block_type: 'source', payload: 'own block' });
  for (const name of ['data_import_row_payload_refs', 'data_import_change_payload_refs']) await f.insert(name, { run_id: f.masterRun, row_number: 1, slot: 'source', block_id: 'block' });
  await f.insert('data_import_run_state_counts', { run_id: f.masterRun, state: 'unchanged', count: 1 });
  await f.insert('import_history_snapshots', { run_id: f.historyRun, scope_id: 'scope', source_instance: 'tradefoto-trade', profile_hash: definitions('trade').find(d => d.name === 'ARTIKEL_FILIALEN').profile.fingerprint, file_sha256: 'a'.repeat(64), snapshot_at: TIME, owner_id: 'owner', expected_rows: 1, status: 'published', payload: 'source snapshot' });
  await f.insert('import_history_snapshot_members', { run_id: f.historyRun, row_number: 1, record_id: uuid(1000), revision: 1, payload: 'source member' });
  return f;
}

test('proven empty source selections avoid source export/FK scans including composite FK run chains', live, async t => {
  const f = await onlyCompletedRuns(t), queries = [], query = f.sales.query.bind(f.sales);
  f.sales.query = async (sql, args) => { queries.push(sql); return query(sql, args); };
  const plan = await P.exportOwnedState(fresh(f));
  for (const table of ['data_import_rows', 'data_import_changes', 'data_import_run_state_counts', 'data_import_row_payload_refs', 'data_import_change_payload_refs', 'import_history_snapshots', 'import_history_snapshot_members', 'import_history_snapshot_attestations']) {
    assert.equal(plan.tables.find(t => t.table === table).rows, 0, table);
    assert.equal(queries.some(sql => cursorOn(sql, table)), false, table + ' export');
    assert.equal(queries.some(sql => sql.startsWith('SELECT EXISTS(SELECT 1 FROM "integration"."' + table + '" c')), false, table + ' FK');
  }
  assert.equal(plan.tables.find(t => t.table === 'data_import_payload_blocks').rows, 1, 'unknown own block remains');
});

test('run empty shortcut requires validated enforced non-deferrable NOT NULL FKs without inheritance', live, async t => {
  for (const kind of ['nullable', 'unvalidated', 'deferrable', 'disabled', 'inherited', 'wrong-parent-column', 'missing-edge']) {
    const f = await onlyCompletedRuns(t, { strictRunKeys: kind !== 'nullable' }), queries = [], query = f.sales.query.bind(f.sales);
    f.sales.query = async (sql, args) => {
      queries.push(sql); const result = await query(sql, args);
      if (sql.includes('FROM pg_constraint f')) {
        const edge = result.rows.find(edge => edge.table === 'data_import_rows' && edge.parentTable === 'data_import_runs');
        if (kind === 'unvalidated') edge.validated = false;
        if (kind === 'deferrable') edge.deferrable = true;
        if (kind === 'disabled') edge.enforced = false;
        if (kind === 'inherited') edge.noInheritance = false;
        if (kind === 'wrong-parent-column') edge.parentColumns = ['scope_id'];
        if (kind === 'missing-edge') result.rows = result.rows.filter(row => row !== edge);
      }
      return result;
    };
    await P.exportOwnedState(fresh(f));
    assert.equal(queries.some(sql => cursorOn(sql, 'data_import_rows')), true, kind);
  }
});

test('nullable and orphan run rows remain conservative when the FK shortcut cannot be proven', live, async t => {
  const f = await onlyCompletedRuns(t, { strictRunKeys: false });
  await f.disableForeignKeys('data_import_rows');
  await f.insert('data_import_rows', { run_id: 'missing-own-run', row_number: 3, identity_hash: sha('own3'), payload: 'own unresolved 3', state: 'conflict' });
  await f.enableForeignKeys('data_import_rows');
  const plan = await P.exportOwnedState(fresh(f));
  assert.equal(plan.tables.find(table => table.table === 'data_import_rows').rows, 1, 'an unresolved own row is not classified as reconstructible');
  // PostgreSQL sorts a NULL key last. Such a row can never be exported or
  // dropped as reconstructible: the export refuses instead of guessing.
  const nullable = await onlyCompletedRuns(t, { strictRunKeys: false });
  await nullable.insert('data_import_rows', { run_id: null, row_number: 2, identity_hash: sha('own2'), payload: 'own unresolved 2', state: 'conflict' });
  await assert.rejects(P.exportOwnedState(fresh(nullable)), { code: 'PG_ACCESS_OWNED_KEY' });
  await assert.rejects(fs.access(path.join(nullable.directory, P.FILE)), { code: 'ENOENT' });
});

async function addAuthenticatedPending(f, { status = 'ready', attempt = 'pending-source-only', state = 'create', change = false } = {}) {
  const original = await f.get('SELECT * FROM integration.data_import_runs WHERE id=$1', [f.masterRun]), manifest = JSON.parse(original.manifest);
  const id = f.protection.digest(['run', C.VERSION, { scopeId: original.scope_id, ownerId: original.owner_id }, original.profile_hash, manifest, attempt]);
  await f.insert('data_import_runs', { ...original, id, attempt_id: attempt, status });
  await f.insert('data_import_rows', { run_id: id, row_number: 1, identity_hash: sha('link-2'), payload: 'Access-derived uncommitted preview', state });
  await f.insert('data_import_events', { id: crypto.randomUUID(), run_id: id, action: 'import.source-tolerance.accepted:' + sha('own-count-decision') });
  if (change) await f.insert('data_import_changes', { run_id: id, row_number: 1, identity_hash: sha('link-2'), payload: 'GP before-image must survive', reverted_at: null });
  return id;
}

test('authenticated unapplied Access previews are omitted while their original decision headers and audit events remain', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true }), ids = [];
  for (const status of ['staging', 'reviewing', 'ready', 'needs_review', 'cancelled']) ids.push(await addAuthenticatedPending(f, { status, attempt: 'source-only-' + status }));
  const plan = await P.exportOwnedState(fresh(f)); assert.equal(plan.stats.omittedUnappliedAccessRuns, 5);
  const targetDb = await target(t, f);
  await restore(f, targetDb.sales, plan);
  for (const id of ids) {
    assert.equal(await targetDb.count('data_import_rows', 'WHERE run_id=$1', [id]), 0);
    for (const table of ['data_import_runs', 'data_import_events']) {
      const sql = `SELECT * FROM integration.${table} WHERE ${table === 'data_import_runs' ? 'id' : 'run_id'}=$1`;
      assert.deepEqual(await targetDb.get(sql, [id]), await f.get(sql, [id]));
    }
  }
  assert.equal(await targetDb.get('SELECT id FROM trade.import_master_records WHERE id=$1', [uuid(2)]), undefined, 'source-only previews must not pull reconstructible target graphs into the point');
  assert.equal((await targetDb.get('SELECT payload FROM integration.data_import_rows WHERE run_id=$1', [f.pendingRun])).payload, 'Own pending review', 'unauthenticated or unknown pending evidence remains protected');
  assert.deepEqual(await targetDb.foreignKeyCheck(), []);
});

test('pending Access status cannot omit actual before-images, applied rows, undo rows or an in-progress apply', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true }), ids = [
    await addAuthenticatedPending(f, { attempt: 'with-before-image', change: true }), await addAuthenticatedPending(f, { attempt: 'with-applied-row', state: 'applied' }),
    await addAuthenticatedPending(f, { attempt: 'with-undo-row', state: 'reverted' }), await addAuthenticatedPending(f, { attempt: 'partly-applying', status: 'applying' }),
  ];
  const plan = await P.exportOwnedState(fresh(f)); assert.equal(plan.stats.omittedUnappliedAccessRuns, 0);
  const targetDb = await target(t, f);
  await restore(f, targetDb.sales, plan);
  for (const id of ids) assert.equal(await targetDb.count('data_import_rows', 'WHERE run_id=$1', [id]), 1);
  assert.equal((await targetDb.get('SELECT payload FROM integration.data_import_changes WHERE run_id=$1', [ids[0]])).payload, 'GP before-image must survive');
  assert.ok(await targetDb.get('SELECT id FROM trade.import_master_records WHERE id=$1', [uuid(2)]));
  assert.deepEqual(await targetDb.foreignKeyCheck(), []);
});

async function sourceLink(f, { recordId, table, record, runId, revision }) {
  const def = definitions('trade').find(def => def.name === table), profile = def.profile;
  const id = f.protection.digest(['identity', 'scope', profile.sourceSystem, 'tradefoto-trade', table, profile.entity, profile.keyFields, record.key]);
  await f.run('DELETE FROM integration.data_import_links WHERE target_id=$1', [recordId]);
  await f.insert('data_import_links', { id, scope_id: 'scope', entity: profile.entity, target_id: recordId, revision: 1, last_run_id: runId,
    payload: f.protection.seal({ record, contentHash: f.protection.digest({ record }), targetRevision: revision }, ['link', id]) });
  return id;
}
test('V4 retains only genuine original import baselines of finite Core/master and held stock anchors', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true });
  const masterId = await sourceLink(f, { recordId: uuid(1), table: 'ARTIKEL_STAMM', record: f.masterValues.get(uuid(1)), runId: f.masterRun, revision: 3 });
  await f.insert('import_history_holds', { record_id: uuid(1000), consumer_id: 'own-original-stock-reference' });
  const historyId = await sourceLink(f, { recordId: uuid(1000), table: 'ARTIKEL_FILIALEN', record: f.historyValues.get(uuid(1000)), runId: f.historyRun, revision: 1 });
  const plan = await P.exportOwnedState(fresh(f)), targetDb = await target(t, f);
  await restore(f, targetDb.sales, plan);
  const link = id => ['SELECT * FROM integration.data_import_links WHERE id=$1', [id]];
  for (const id of [masterId, historyId]) assert.deepEqual(await targetDb.get(...link(id)), await f.get(...link(id)));
  assert.equal(plan.tables.find(table => table.table === 'data_import_links').rows, 4, 'only two protected anchor baselines join the two own pending/unknown links');
  assert.deepEqual(await targetDb.foreignKeyCheck(), []);
});

test('a held WEUM history uses its trade history domain when retaining the original update baseline', live, async t => {
  const f = await fixture(t, { bulk: 1, authenticated: true }), def = definitions('weum').find(def => def.name === 'WE'), fileSha256 = 'a'.repeat(64), actor = { scopeId: 'scope', ownerId: 'owner' };
  const raw = Object.fromEntries(def.profile.fields.map(field => [field.source, null])); Object.assign(raw, { We_ID: '501', Menge: '2.5' });
  const prepared = H.prepareTradeFotoHistoryRow(def.source, def.name, raw, { fileSha256, rowNumber: 1, profileHash: def.profile.fingerprint }), record = C.normalizeDataImportRow(def.profile, prepared);
  const manifest = C.normalizeDataImportManifest({ sourceInstance: 'tradefoto-weum', fileSha256, schemaSha256: def.profile.schemaSha256, expectedRows: 1, declaredRows: 1, snapshotAt: TIME, gates: [] }, def.profile);
  const runId = f.protection.digest(['run', C.VERSION, actor, def.profile.fingerprint, manifest, 'default']), id = uuid(901), identityHash = H.historyIdentity(f.protection, { scopeId: 'scope', sourceInstance: 'tradefoto-weum' }, def.source, def.name, record.key);
  await f.insert('data_import_runs', { id: runId, scope_id: 'scope', owner_id: 'owner', attempt_id: 'default', profile_hash: def.profile.fingerprint, manifest: JSON.stringify(manifest), status: 'applied' });
  await f.insert('import_history_records', { id, scope_id: 'scope', source_instance: 'tradefoto-weum', source: def.source, source_table: def.name, profile_hash: def.profile.fingerprint, identity_hash: identityHash, revision: 1 });
  const ctx = ['history-version', 'scope', 'tradefoto-weum', def.source, def.name, id, identityHash, def.profile.fingerprint, 1, fileSha256, TIME, 'owner', TIME, runId, 'tradefoto-trade', null, null, null];
  await f.insert('import_history_versions', { record_id: id, revision: 1, file_sha256: fileSha256, snapshot_at: TIME, imported_by: 'owner', imported_at: TIME, run_id: runId, master_source_instance: 'tradefoto-trade', business_date: null, parent_id: null, parent_revision: null,
    payload: f.protection.seal({ references: [], dependencyToken: 'f'.repeat(64), dataHash: f.protection.digest(record.data), restoredFromRevision: null }, ctx) });
  for (const segment of H.historySegments(def.source, def.name, record.data, def.profile.fingerprint)) await f.insert('import_history_segments', { record_id: id, revision: 1, data_class: segment.dataClass, payload: f.protection.seal(segment.data, [...ctx, 'segment', segment.dataClass]) });
  await f.insert('import_history_holds', { record_id: id, consumer_id: 'own-weum-reference' });
  const linkId = f.protection.digest(['identity', 'scope', def.profile.sourceSystem, 'tradefoto-weum', def.name, def.profile.entity, def.profile.keyFields, record.key]);
  const link = { id: linkId, scope_id: 'scope', entity: def.profile.entity, target_id: id, revision: 1, last_run_id: runId, payload: f.protection.seal({ record, contentHash: f.protection.digest({ record }), targetRevision: 1 }, ['link', linkId]) }; await f.insert('data_import_links', link);
  const plan = await P.exportOwnedState(fresh(f)), targetDb = await target(t, f);
  await restore(f, targetDb.sales, plan);
  assert.deepEqual({ ...(await targetDb.get('SELECT * FROM integration.data_import_links WHERE id=$1', [linkId])) }, link);
  assert.equal(await targetDb.count('import_history_versions', 'WHERE record_id=$1', [id]), 1);
  assert.deepEqual(await targetDb.foreignKeyCheck(), []);
});

test('V4 never retains a fresh update baseline for a GP undo, changed own value or stale original target revision', live, async t => {
  for (const kind of ['undo', 'changed-value', 'stale-revision']) {
    const f = await fixture(t, { bulk: 1, authenticated: true }), record = structuredClone(f.masterValues.get(uuid(1)));
    if (kind === 'changed-value') { record.source.Artikelbezeichnung = 'Earlier import description'; Object.assign(record, C.normalizeDataImportRow(M.profileFor('ARTIKEL_STAMM'), record.source)); }
    const id = await sourceLink(f, { recordId: uuid(1), table: 'ARTIKEL_STAMM', record, runId: f.masterRun, revision: kind === 'stale-revision' ? 2 : 3 });
    if (kind === 'undo') {
      await f.insert('data_import_rows', { run_id: f.undoRun, row_number: 1, identity_hash: id, payload: 'own undo row', state: 'reverted' });
      await f.insert('data_import_changes', { run_id: f.undoRun, row_number: 1, identity_hash: id, payload: 'own undo before-image', reverted_at: TIME });
    }
    const plan = await P.exportOwnedState(fresh(f));
    assert.equal(plan.tables.find(table => table.table === 'data_import_links').rows, 2, kind);
    assert.equal(plan.stats.masterAnchors, 4, 'the actual GP source anchor remains protected');
  }
});
