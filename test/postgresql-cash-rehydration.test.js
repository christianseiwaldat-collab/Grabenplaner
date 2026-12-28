'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const C = require('../lib/data-import-contract'), H = require('../lib/tradefoto-history-profiles');
const { withSalesFixture } = require('../test-support/postgresql-migration/sales-fixture');
const { createCashSnapshotStore } = require('../lib/persistence/repositories/cash-snapshots');
const { CASH_SNAPSHOT_TABLES: TABLES } = require('../lib/persistence/statements/cash-snapshots');
const { readTradeFotoFullSource } = require('../lib/tradefoto-full-import-source');
const { planCashRecovery, validateCashPlan, rehydrateCash } = require('../lib/persistence/postgresql/operations/cash-rehydration');
const TIME = '2026-11-16T12:00:00.000Z';
const raw = (name, extra) => ({ ...Object.fromEntries(H.tableFor('cash', name).columns.map(c => [c.name, null])), ...extra });
const live = { skip: process.env.GP_PG_MIGRATION_LIVE !== '1' };
const checksum = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
// Native Sales database through the recovery transport. Only the isolated
// recovery socket identity is presented; SQL, keys and transactions are real.
function recoveryClient(pg) {
  return { connectionParameters: { host: '/tmp/gp-pg-recovery-synthetic', port: 55484 }, async query(sql, parameters = []) {
    if (sql.startsWith("SELECT current_setting('unix_socket_directories')")) return { rows: [{ socket: this.connectionParameters.host, port: '55484', listen: '' }] };
    const result = await pg.query(sql, parameters); return { rows: result.rows, rowCount: result.rowCount };
  } };
}
function fixture(work) { return withSalesFixture(8, async sales => {
  const protection = sales.protection, db = sales.client;
  const all = async (sql, params = []) => (await db.query(sql, params)).rows;
  const buffer = Buffer.alloc(4096); buffer.write('Standard ACE DB', 4); buffer[0x14] = 3;
  const fileSha256 = checksum(buffer), actor = { scopeId: 'synthetic', ownerId: 'person-1' };
  const id = protection.digest(['source', actor, 'cash', fileSha256]);
  const values = { KassenJournal: [raw('KassenJournal', { Vorgang: 'journal-1', Filiale: '18', Datum: '2010-01-02T00:00:00.000' })],
  KassenJournal_Details: [raw('KassenJournal_Details', { Vorgang: 'journal-1', Filiale: '18', Beleg: 'journal-receipt', Datum: '2010-01-02T00:00:00.000', Einzahlung: '0.300000000001' })],
  Umsatz_KASSE: [raw('Umsatz_KASSE', { Bonnr: '000001', Filialid: '18', Kassenid: '01', Bondatum: '2010-01-02T00:00:00.000',
    KUND_NR: 'private-customer', VerkäuferID: 'private-seller', RechnungsBetrag: '0.300000000001' })],
  Umsatz_Kasse_Details: [raw('Umsatz_Kasse_Details', { Bonnr: '000001', Filialid: '18', Kassenid: '01', Bondatum: '2010-01-02T00:00:00.000',
    RepID: '00000000-0000-0000-0000-000000000001', EAN: '000042', VKMenge: '1', VK_Preis: '0.300000000001' })],
  Tagesbericht: [raw('Tagesbericht', { Bondatum: null })] };
  const store = createCashSnapshotStore({ access: sales.postgres, protection, actor, clock: () => TIME });
  await store.begin(id, { kind: 'cash', fileSha256, bytes: buffer.length, tables: TABLES.map(table => ({ name: table.name, profileHash: table.profile.fingerprint, declaredRows: values[table.name]?.length || 0 })) });
  for (const table of TABLES) {
    const rows = values[table.name] || []; await store.startTable(id, table.name, rows.length);
    if (rows.length) await store.append(id, table.name, 1, rows.map((row, i) => H.prepareTradeFotoHistoryRow('cash', table.name, row, { fileSha256, rowNumber: i + 1 })));
    await store.finishTable(id, table.name);
  }
  await store.seal(id, { tables: TABLES.length, rows: 5 });
  let reviewed; do { reviewed = await store.review(id); } while (reviewed.status === 'reviewing');
  const source = { kind: 'cash', sourceId: id, fileSha256, bytes: buffer.length };
  const archiveProof = { version: 1, available: true, generationSha256: 'a'.repeat(64), kinds: [{ kind: 'cash', current: source, previous: null }] };
  const client = recoveryClient(db);
  const readerFactory = () => ({ getTableNames: () => TABLES.map(t => t.name), getTable(name) { const table = TABLES.find(t => t.name === name), rows = values[name] || [];
    return { rowCount: rows.length, getColumnNames: () => table.columns.map(c => c.name), getColumns: () => table.columns.map(c => ({ name: c.name, type: c.type })),
      getData: ({ columns, rowOffset = 0, rowLimit = Infinity }) => rows.slice(rowOffset, rowOffset + rowLimit).map(row => Object.fromEntries(columns.map(name => [name, row[name] ?? null]))) }; } });
  const seenBuffers = [], passwords = [];
  const archive = { verify: async () => archiveProof, async useSource(kind, options, work) { assert.equal(kind, 'cash'); assert.equal(options.generation, 'current');
    const bytes = Buffer.from(buffer); seenBuffers.push(bytes); return work({ buffer: bytes, password: 'synthetic-unlock-password', source }); } };
  const readSource = options => { passwords.push(options.password); return readTradeFotoFullSource({ ...options, readerFactory }); };
  const plan = await planCashRecovery(client, { protection, archiveProof });
  const inventoryRows = () => all('SELECT * FROM kassa.cash_snapshot_inventory ORDER BY dataset_slot,table_index');
  const metadataRows = () => all('SELECT * FROM kassa.cash_snapshot_datasets ORDER BY slot');
  const tableRows = table => all(`SELECT * FROM kassa.${table.sqlName} ORDER BY source_row`);
  const count = async table => (await all(`SELECT count(*)::int AS n FROM kassa.${table.sqlName}`))[0].n;
  const inventory = await inventoryRows(), metadata = await metadataRows(), original = [];
  for (const table of TABLES) original.push(await tableRows(table));
  // Owned recovery restores the cash tables without their rows; the inventory
  // keeps the original counts and generations.
  async function omit() {
    for (const table of [...TABLES].reverse()) await db.query(`DELETE FROM kassa.${table.sqlName}`);
    for (const row of inventory) await db.query('UPDATE kassa.cash_snapshot_inventory SET row_count=$1,generation=$2 WHERE dataset_slot=$3 AND table_index=$4', [row.row_count, row.generation, row.dataset_slot, row.table_index]);
  }
  await work({ client, protection, archiveProof, archive, readSource, plan, inventory, metadata, original, omit, values, seenBuffers, passwords, store, id, inventoryRows, metadataRows, tableRows, count, all });
}); }
test('cash recovery authenticates complete retained datasets and refuses missing historical source coverage on native PostgreSQL', live, () => fixture(async f => { assert.equal(validateCashPlan(f.plan, { archiveProof: f.archiveProof }), f.plan); assert.equal(f.plan.datasets.length, 1);
  assert.doesNotMatch(JSON.stringify(f.plan), /private|0\.300|000042|password/);
  const incomplete = structuredClone(f.archiveProof); incomplete.kinds[0].current = null;
  await assert.rejects(planCashRecovery(f.client, { protection: f.protection, archiveProof: incomplete }), /PG_CASH_RECOVERY_SOURCE_COVERAGE/);
  for (const mutate of [p => { p.datasets[0].slot++; }, p => { p.datasets[0].tables[0].expectedRows++; }, p => { p.extra = true; }, p => { p.datasets[0].inventory[0].generation++; }]) {
    const plan = structuredClone(f.plan); mutate(plan); assert.throws(() => validateCashPlan(plan, { archiveProof: f.archiveProof }));
  }
}));
test('isolated recovery rebuilds exact encrypted cash values and parent keys without modifying metadata or inventory generations on native PostgreSQL', live, () => fixture(async f => { await f.omit();
  const result = await rehydrateCash(f.client, { protection: f.protection, archive: f.archive, plan: f.plan, isolatedRecovery: true, readSource: f.readSource });
  assert.equal(result.verified, true); assert.equal(result.rowsRestored, 5);
  assert.deepEqual(await f.metadataRows(), f.metadata);
  assert.deepEqual(await f.inventoryRows(), f.inventory);
  for (const [index, table] of TABLES.entries()) {
    const rows = await f.tableRows(table);
    assert.deepEqual(rows.map(({ payload, ...row }) => row), f.original[index].map(({ payload, ...row }) => row));
    for (const row of rows) assert.doesNotMatch(row.payload, /private|0\.300|000042/);
  }
  // Native foreign keys stayed enforced throughout the rebuild.
  assert.equal((await f.store.summary(f.id)).status, 'ready');
  assert.deepEqual(f.passwords, ['synthetic-unlock-password']); assert.ok(f.seenBuffers.every(buffer => buffer.every(byte => byte === 0)));
}));
test('cash recovery refuses product endpoints, populated restores and stale source plans without overwriting data on native PostgreSQL', live, () => fixture(async f => {
  await assert.rejects(rehydrateCash(f.client, { protection: f.protection, archive: f.archive, plan: f.plan }), /PG_CASH_RECOVERY_ISOLATION_REQUIRED/);
  f.client.connectionParameters.host = '/var/run/postgresql';
  await assert.rejects(rehydrateCash(f.client, { protection: f.protection, archive: f.archive, plan: f.plan, isolatedRecovery: true }), /PG_CASH_RECOVERY_ISOLATION_REQUIRED/);
  f.client.connectionParameters.host = '/tmp/gp-pg-recovery-synthetic';
  await assert.rejects(rehydrateCash(f.client, { protection: f.protection, archive: f.archive, plan: f.plan, isolatedRecovery: true }), /PG_CASH_RECOVERY_NOT_EMPTY/);
  const stale = structuredClone(f.plan); stale.datasets[0].revision++;
  await assert.rejects(rehydrateCash(f.client, { protection: f.protection, archive: f.archive, plan: stale, isolatedRecovery: true }), /PG_CASH_RECOVERY_INTEGRITY/);
  assert.equal(await f.count(TABLES[0]), f.original[0].length);
}));
test('a changed source value rolls back all rebuilt rows and inventory writes and clears decrypted bytes on native PostgreSQL', live, () => fixture(async f => { await f.omit(); f.values.Umsatz_KASSE[0].RechnungsBetrag = '999';
  await assert.rejects(rehydrateCash(f.client, { protection: f.protection, archive: f.archive, plan: f.plan, isolatedRecovery: true, readSource: f.readSource }), /PG_CASH_RECOVERY_INTEGRITY/);
  for (const table of TABLES) assert.equal(await f.count(table), 0);
  assert.deepEqual(await f.inventoryRows(), f.inventory);
  assert.deepEqual(await f.metadataRows(), f.metadata);
  assert.ok(f.seenBuffers.every(buffer => buffer.every(byte => byte === 0)));
}));

test('cash journal detail replay preserves parent lookup guards and rolls back earlier tables on missing parents on native PostgreSQL', live, () => fixture(async f => { await f.omit(); f.values.KassenJournal_Details[0].Vorgang = 'missing-parent';
  await assert.rejects(rehydrateCash(f.client, { protection: f.protection, archive: f.archive, plan: f.plan, isolatedRecovery: true, readSource: f.readSource }), /PG_CASH_RECOVERY_PARENT_MISSING/);
  for (const table of TABLES) assert.equal(await f.count(table), 0);
  assert.deepEqual(await f.inventoryRows(), f.inventory);
  assert.ok(f.seenBuffers.every(buffer => buffer.every(byte => byte === 0)));
}));
