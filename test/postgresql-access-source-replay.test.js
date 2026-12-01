'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto'), fs = require('node:fs'), Module = require('node:module'), path = require('node:path');
const C = require('../lib/data-import-contract'), S = require('../lib/tradefoto-full-import-source');
const { SOURCE_KINDS } = require('../lib/data-import-source-catalog');
const { createDataImportProtection } = require('../lib/data-import-protection');
const { createIntegrationSecretVault } = require('../lib/integration-secret-vault');
const { validateImportSourceArchiveProof } = require('../lib/data-import-source-archive');
const real = require('../lib/persistence/postgresql/operations/access-source-replay');
const sha = value => crypto.createHash('sha256').update(value).digest('hex'), AT = '2026-11-16T12:00:00.000Z';
const actor = { scopeId: 'synthetic-replay', ownerId: '00001' };
function isolatedModule(overrides = {}) {
  const file = path.resolve(__dirname, '../lib/persistence/postgresql/operations/access-source-replay.js'), subject = new Module(file, module); subject.filename = file; subject.paths = Module._nodeModulePaths(path.dirname(file));
  const original = subject.require.bind(subject); subject.require = name => name === 'node:os' ? { networkInterfaces: () => ({ lo: [{ internal: true }] }) } : Object.hasOwn(overrides, name) ? overrides[name] : original(name);
  subject._compile(fs.readFileSync(file, 'utf8'), file); return subject.exports;
}
function fixture({ kinds = SOURCE_KINDS, protection = createDataImportProtection({ encryptionKey: Buffer.alloc(32, 4), indexKey: Buffer.alloc(32, 5), keyId: 'synthetic' }) } = {}) {
  const objects = kinds.map(kind => {
    const buffer = Buffer.alloc(4096); buffer.write('Standard ACE DB', 4); buffer[0x14] = 3; buffer.write(kind, 256); const fileSha256 = sha(buffer);
    const id = protection.digest(['source', actor, kind, fileSha256]), runs = [], tables = S.definitions(kind).map((def, index) => {
      const expectedRows = kind === 'trade' && index === 0 ? 4 : 0, manifest = { sourceInstance: 'tradefoto-' + kind, fileSha256, schemaSha256: def.profile.schemaSha256,
        expectedRows, declaredRows: expectedRows, snapshotAt: AT, gates: [] };
      const runId = protection.digest(['run', C.VERSION, actor, def.profile.fingerprint, manifest, 'default']);
      runs.push({ id: runId, ...actor, profileHash: def.profile.fingerprint, manifest, attemptId: 'default', status: 'applied', receivedCount: String(expectedRows) });
      return { name: def.name, profileHash: def.profile.fingerprint, declaredRows: expectedRows, run: { id: runId, expectedRows, receivedRows: expectedRows, status: 'applied' } };
    });
    const data = { kind, fileSha256, bytes: buffer.length, fileName: 'synthetic-' + kind + '.accdb', complete: true, status: kind === 'cash' ? 'ready' : 'applied', tables,
      ...(kind === 'cash' ? { storage: 'cash-compact-v1' } : {}), progress: { operation: 'apply', finishedAt: AT } };
    const row = { id, ...actor, revision: 5, createdAt: AT, updatedAt: AT, payload: protection.seal(data, ['source', actor.scopeId, actor.ownerId, id, 5]) };
    const entry = { kind, sourceId: id, fileSha256, bytes: buffer.length, fileName: data.fileName, capturedAt: 1, appliedAt: 2, revision: 5, requiresPassword: false, file: sha(kind + '-cipher') + '.source' };
    return { buffer, data, row, entry, runs };
  });
  const proof = { version: 1, available: !!objects.length, generation: 1, kinds: SOURCE_KINDS.map(kind => ({ kind, current: objects.find(o => o.entry.kind === kind)?.entry || null, previous: null })), candidates: [],
    files: [{ file: 'index.source-archive', bytes: 100, sha256: sha('sealed-index') }, ...objects.map(o => ({ file: o.entry.file, bytes: o.entry.bytes, sha256: sha(o.entry.file) }))] };
  proof.generationSha256 = sha(JSON.stringify({ generation: proof.generation, kinds: proof.kinds, candidates: proof.candidates, files: proof.files })); validateImportSourceArchiveProof(proof);
  const rows = objects.map(o => o.row), exceptions = new Map(objects.flatMap(o => o.runs.map((r, i) => [r.id, o.entry.kind === 'trade' && i === 0 ? [{ ordinal: '2' }, { ordinal: '3' }] : []]))), queries = [];
  const parameters = { host: '/tmp/gp-pg-recovery-unit', port: 55484 };
  const core = { connectionParameters: parameters, async query(sql, args) {
    queries.push({ domain: 'core', sql, args });
    if (sql.includes("current_setting('unix_socket_directories')")) return { rows: [{ socket: parameters.host, port: '55484', listen: '', domain: 'core' }] };
    if (sql.includes('FROM gp.data_import_sources')) return { rows: sql.includes('WHERE id=$1') ? rows.filter(row => row.id === args[0]) : rows };
    throw new Error('Unexpected synthetic Core query');
  } };
  let genericRuns = [], publications = [];
  const sales = { connectionParameters: parameters, async query(sql, args) {
    queries.push({ domain: 'sales', sql, args });
    if (sql.includes("current_setting('unix_socket_directories')")) return { rows: [{ socket: parameters.host, port: '55484', listen: '', domain: 'sales' }] };
    if (sql.includes('SELECT DISTINCT r.id')) return { rows: genericRuns };
    if (sql.includes('FROM integration.data_import_runs WHERE id=$1')) return { rows: objects.flatMap(o => o.runs).filter(run => run.id === args[0]) };
    if (sql.includes('FROM integration.data_import_rows WHERE run_id=$1')) return { rows: exceptions.get(args[0]) || [] };
    if (sql.includes('FROM trade.import_master_records')) return { rows: [] };
    if (sql.includes('FROM integration.import_history_records ORDER BY id')) return { rows: [] };
    if (sql.includes('FROM integration.import_history_snapshots')) return { rows: publications };
    throw new Error('Unexpected synthetic Sales query');
  } };
  const archive = { async verify() { return proof; }, async useFile(id, consume) { const source = objects.find(o => o.row.id === id), buffer = Buffer.from(source.buffer); try { return await consume({ buffer, password: '', source: source.entry }); } finally { buffer.fill(0); } } };
  return { objects, rows, proof, core, sales, archive, protection, exceptions, queries, setGenericRuns(value) { genericRuns = value; }, setPublications(value) { publications = value; } };
}

test('compact six-source plans bind original actors, profiles and counts, with only exception ranges', async () => {
  const f = fixture(); try {
    const plan = await real.createReplayPlan({ ...f, archiveProof: f.proof }); real.validateReplayPlan(plan, { archiveProof: f.proof });
    assert.equal(plan.sources.length, 6); assert.equal(plan.sources[0].kind, 'trade');
    assert.deepEqual(plan.sources[0].tables[0].exceptionRanges, [{ first: 2, last: 3 }]);
    assert.equal(plan.sources.find(s => s.kind === 'cash').strategy, 'cash-snapshot-plan');
    assert.ok(Buffer.byteLength(JSON.stringify(plan)) < 100000);
    for (const forbidden of ['payload', 'password', 'sourceValues', 'description']) assert.equal(JSON.stringify(plan).includes('"' + forbidden + '"'), false);
    assert.ok(f.queries.filter(q => q.sql.includes('data_import_rows')).every(q => q.sql.includes("state NOT IN ('applied','unchanged','duplicate')")));
  } finally { f.protection.destroy(); }
});

test('obsolete and pending nonarchived Core source headers stay opaque rather than becoming replay obligations', async () => {
  const f = fixture({ kinds: ['trade'] }); try {
    for (const status of ['ready', 'applied', 'reverted']) {
      const id = sha('obsolete-' + status), data = { kind: 'trade', complete: true, status };
      f.rows.push({ id, ...actor, revision: 1, createdAt: AT, updatedAt: AT, payload: f.protection.seal(data, ['source', actor.scopeId, actor.ownerId, id, 1]) });
    }
    const plan = await real.createReplayPlan({ ...f, archiveProof: f.proof }); assert.equal(plan.sources.length, 1);
  } finally { f.protection.destroy(); }
});

test('authentic retired sources are skipped before confirmed successors and never regain Apply time or active registry state', async () => {
  const f = fixture({ kinds: ['bestell'] });
  try {
    const next = f.objects[0], old = structuredClone(next); old.buffer = Buffer.from(next.buffer); old.buffer.write('retired', 512);
    const fileSha256 = sha(old.buffer), id = f.protection.digest(['source', actor, 'bestell', fileSha256]);
    old.data = { ...old.data, fileSha256, status: 'purged', progress: undefined,
      retirement: { successorId: next.row.id, startedAt: AT, complete: true, completedAt: AT } };
    delete old.data.progress;
    old.row = { ...old.row, id, updatedAt: '2026-11-17T12:00:00.000Z', payload: f.protection.seal(old.data, ['source', actor.scopeId, actor.ownerId, id, old.row.revision]) };
    old.entry = { ...old.entry, sourceId: id, fileSha256, file: sha('retired-cipher') + '.source' };
    f.objects.push(old); f.rows.push(old.row); f.proof.kinds.find(k => k.kind === 'bestell').previous = old.entry;
    f.proof.files.push({ file: old.entry.file, bytes: old.entry.bytes, sha256: sha(old.entry.file) });
    f.proof.generationSha256 = sha(JSON.stringify({ generation: f.proof.generation, kinds: f.proof.kinds, candidates: f.proof.candidates, files: f.proof.files }));
    const plan = await real.createReplayPlan({ ...f, archiveProof: f.proof });
    assert.equal(plan.sources[0].sourceId, id); assert.equal(plan.sources[0].strategy, 'skip-retired-obsolete');
    assert.equal(plan.sources[0].appliedAt, null); assert.equal(plan.sources[0].orderBasis, 'retirement-successor');
    assert.deepEqual(plan.sources[0].retirement, old.data.retirement);
    assert.equal(f.queries.filter(q => q.sql.includes('data_import_runs WHERE') && old.runs.some(run => run.id === q.args[0])).length, next.runs.length, 'only successor run evidence is queried');
    const originalOld = { ...old.row }, originalQuery = f.core.query.bind(f.core);
    f.core.query = async (sql, args) => {
      if (sql.startsWith('UPDATE gp.data_import_sources')) {
        assert.notEqual(args[0], id, 'retired Core provenance is not rewritten');
        const row = f.rows.find(row => row.id === args[0]); Object.assign(row, { revision: args[1], updatedAt: args[2], payload: args[3] }); return { rowCount: 1 };
      }
      return originalQuery(sql, args);
    };
    const subject = isolatedModule({ '../../../data-import-managed-protection': { loadManagedDataImportProtection: async () => f.protection },
      '../../repositories/data-import-runtime': { createDataImportRuntime: () => ({ sourceOperation: async () => ({ complete: true, status: 'applied', tables: [], catalogUpdatePending: false }), stop: async () => {} }) } });
    const result = await subject.replaySources({ ...f, plan, access: { transaction() {} }, vault: {}, isolatedRecovery: true });
    assert.deepEqual(result.sources[0], { sourceId: id, kind: 'bestell', strategy: 'skip-retired-obsolete', replayed: false, retirementPreserved: true });
    assert.deepEqual(old.row, originalOld);
  } finally { f.protection.destroy(); }
});

test('retirement without a confirmed complete successor cannot authorize source replay', async () => {
  const f = fixture({ kinds: ['bestell'] }); try {
    const old = f.objects[0]; old.data.status = 'purged'; old.data.retirement = { successorId: sha('absent-successor'), startedAt: AT, complete: true, completedAt: AT };
    old.row.payload = f.protection.seal(old.data, ['source', actor.scopeId, actor.ownerId, old.row.id, old.row.revision]);
    await assert.rejects(real.createReplayPlan({ ...f, archiveProof: f.proof }), { code: 'PG_SOURCE_REPLAY_RETIREMENT_SUCCESSOR' });
    old.data.retirement.complete = false; old.row.payload = f.protection.seal(old.data, ['source', actor.scopeId, actor.ownerId, old.row.id, old.row.revision]);
    await assert.rejects(real.createReplayPlan({ ...f, archiveProof: f.proof }), { code: 'PG_SOURCE_REPLAY_RETIREMENT_UNCONFIRMED' });
  } finally { f.protection.destroy(); }
});

test('confirmed archive/file/profile/run mismatches and plan tampering fail closed', async () => {
  const f = fixture({ kinds: ['trade'] }); try {
    const plan = await real.createReplayPlan({ ...f, archiveProof: f.proof });
    for (const patch of [{ planSha256: 'f'.repeat(64) }, { archiveGenerationSha256: 'f'.repeat(64) }, { sources: [] }]) assert.throws(() => real.validateReplayPlan({ ...plan, ...patch }, { archiveProof: f.proof }));
    f.objects[0].runs[0].manifest.fileSha256 = 'f'.repeat(64);
    await assert.rejects(real.createReplayPlan({ ...f, archiveProof: f.proof }), { code: 'PG_SOURCE_REPLAY_RUN_INTEGRITY' });
  } finally { f.protection.destroy(); }
});

test('a forged private runtime policy is rejected and live endpoints are refused before mutation', async () => {
  assert.throws(() => real.assertReplayRuntimePolicy({ namespace: real.FORMAT, isolatedRecovery: true }), { code: 'IMPORT_COMPOSITION_INVALID' });
  const f = fixture({ kinds: ['trade'] }); try {
    const subject = isolatedModule(); f.core.connectionParameters = { host: '127.0.0.1', port: 5432 };
    await assert.rejects(subject.replaySources({ ...f, access: { transaction() {} }, vault: {}, plan: {}, isolatedRecovery: true }), { code: 'PG_SOURCE_REPLAY_ISOLATION_REQUIRED' });
    assert.equal(f.queries.length, 0);
  } finally { f.protection.destroy(); }
});

test('legacy generic cash is planned independently of a compact Core dataset checkpoint', async () => {
  const f = fixture({ kinds: ['cash'] }); try {
    f.setGenericRuns(f.objects[0].runs.slice(0, 2));
    const plan = await real.createReplayPlan({ ...f, archiveProof: f.proof }), source = plan.sources[0];
    assert.equal(source.strategy, 'cash-snapshot-plan'); assert.equal(source.genericCash, true); assert.equal(source.genericCashBatches.length, 1);
    assert.deepEqual(source.genericCashBatches[0].tables.map(t => t.runId), f.objects[0].runs.slice(0, 2).map(r => r.id));
    real.validateReplayPlan(plan, { archiveProof: f.proof });
  } finally { f.protection.destroy(); }
});

test('a nonempty purged generic cash run cannot infer its lost original exceptions from an empty row query', async () => {
  const f = fixture({ kinds: ['cash'] }); try {
    const actual = structuredClone(f.objects[0].runs[0]); actual.status = 'purged'; actual.receivedCount = '1';
    actual.manifest.expectedRows = actual.manifest.declaredRows = 1;
    actual.id = f.protection.digest(['run', C.VERSION, actor, actual.profileHash, actual.manifest, actual.attemptId]);
    f.setGenericRuns([actual]);
    await assert.rejects(real.createReplayPlan({ ...f, archiveProof: f.proof }), { code: 'PG_SOURCE_REPLAY_EXCEPTIONS_REQUIRED' });
    assert.equal(f.queries.some(q => q.sql.includes('data_import_rows') && q.args[0] === actual.id), false);
  } finally { f.protection.destroy(); }
});
