'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { Client } = require('pg');
const { tableFor } = require('../lib/persistence/postgresql/sales/access-tables');
const { prune, selectColumn, ACCESS_VISIBLE } = require('../lib/access-load');
const { activateLoad, rollbackLoad } = require('../lib/persistence/repositories/access-loads');
const { openSalesDevelopmentApplication } = require('../lib/persistence/postgresql/sales/application');
const { loadError } = require('../lib/persistence/postgresql/sales/load-connection');
const { PROFILE } = require('../lib/persistence/postgresql/core/environment');
const { loadRows, withLoads: withFixture } = require('../test-support/postgresql-migration/access-fixture');
let activate, rollback;
const live = process.env.GP_PG_MIGRATION_LIVE === '1' && !!process.env.GP_SALES_APP_URL;
const GOODS = tableFor('weum', 'WE'), DELETED = tableFor('weum', 'ARTIKEL_STAMMGelöscht');
const HEAD = tableFor('lieferantenrechnungen', 'Rechnung_A'), LINE = tableFor('lieferantenrechnungen', 'Rechnungsdetails_A');

async function withLoads(kinds, work) {
  const client = new Client({ connectionString: process.env.GP_SALES_APP_URL }); await client.connect();
  let application;
  try {
    application = await openSalesDevelopmentApplication({ profile: PROFILE, databaseUrl: process.env.GP_SALES_APP_URL, tlsMode: 'disable-local-only', stage: 8 });
    const takeover = work => application.provider.transaction(work, { isolation: 'serializable' });
    activate = (_client, input) => takeover(tx => activateLoad(tx, { ...input, at: '2026-12-01T10:00:00.000Z' }));
    rollback = (_client, input) => takeover(tx => rollbackLoad(tx, input));
    await withFixture(client, kinds, () => work(client));
  } finally { await application?.close(); await client.end(); }
}
const blank = table => Object.fromEntries(table.columns.map(column => [column.name, column.type === 'boolean' ? false : null]));
const goods = (id, change = {}) => ({ ...blank(GOODS), We_ID: String(id), EAN: '0000000000' + (100 + id), Menge: '1', WEDatum: '2026-12-01T08:00:00.000', ...change });
const deleted = (ean, change = {}) => ({ ...blank(DELETED), EAN: ean, Artikelbezeichnung: 'Artikel ' + ean, ...change });
const head = (number, change = {}) => ({ ...blank(HEAD), Rechnungsnr: number, Suchname: 'LIEFERANT', ID: 1, ...change });
const line = (id, number, change = {}) => ({ ...blank(LINE), ID: String(id), we_id: String(id), Rechnungsnr: number, Suchname: 'lieferant', menge: '2', ...change });

const send = (client, kind, contents, options) => loadRows(client, kind, contents, options);
const active = async (client, kind) => (await client.query('SELECT load FROM integration.access_active WHERE kind=$1', [kind])).rows[0]?.load ?? 0;
async function read(client, table, columns, load = null) {
  const rows = (await client.query({ text: `SELECT ${columns.map(name => selectColumn(table, name)).join(',')} FROM ${table.relation} WHERE ${ACCESS_VISIBLE} ORDER BY 1`, values: [load ?? await active(client, table.kind)], rowMode: 'array' })).rows;
  return rows.map(row => row.join('|'));
}
const findings = async (client, kind, load) => (await client.query('SELECT table_name,source_row,code FROM integration.access_findings WHERE kind=$1 AND load=$2 ORDER BY 1,2', [kind, load])).rows.map(r => [r.table_name, r.source_row, r.code].join('|'));

test('a follow-up import writes only what changed and readers notice it only at the takeover', { skip: !live }, () => withLoads(['weum'], async client => {
  const first = await send(client, 'weum', { WE: [goods(1), goods(2), goods(3)] });
  assert.deepEqual([first.load, first.status, await active(client, 'weum')], [1, 'loaded', 0]);
  // Refused statistics would only be a warning, so look at their result.
  const counted = async () => (await client.query('SELECT reltuples::int n FROM pg_class WHERE oid=$1::regclass', [GOODS.relation])).rows[0].n;
  assert.equal(await counted(), 3, 'the import refreshes the statistics with the rights of the application');
  await activate(client, { kind: 'weum', load: 1 });
  const before = await read(client, GOODS, ['We_ID', 'Menge']); assert.deepEqual(before, ['1|1', '2|1', '3|1']);
  const second = await send(client, 'weum', { WE: [goods(1), goods(2, { Menge: '7.5' }), goods(3), goods(4)] });
  const { unchanged, inserted, ended, absent } = second.info.tables.WE; assert.deepEqual({ unchanged, inserted, ended, absent }, { unchanged: 2, inserted: 2, ended: 1, absent: 0 });
  assert.deepEqual(await read(client, GOODS, ['We_ID', 'Menge']), before, 'the active state stays complete until the takeover');
  await activate(client, { kind: 'weum', load: second.load });
  assert.deepEqual(await read(client, GOODS, ['We_ID', 'Menge']), ['1|1', '2|7.5', '3|1', '4|1']);
  assert.equal((await client.query(`SELECT count(*)::int n FROM ${GOODS.relation}`)).rows[0].n, 5, 'unchanged rows are stored once');
  assert.equal(await counted(), 5);
}));

test('rows missing from a later file stay visible in keyed tables and return as a new version', { skip: !live }, () => withLoads(['weum'], async client => {
  await activate(client, { kind: 'weum', load: (await send(client, 'weum', { 'ARTIKEL_STAMMGelöscht': [deleted('A'), deleted('B')] })).load });
  const second = await send(client, 'weum', { 'ARTIKEL_STAMMGelöscht': [deleted('A')] }); assert.equal(second.info.tables['ARTIKEL_STAMMGelöscht'].absent, 1);
  await activate(client, { kind: 'weum', load: second.load }); assert.deepEqual(await read(client, DELETED, ['EAN']), ['A', 'B']);
  const third = await send(client, 'weum', { 'ARTIKEL_STAMMGelöscht': [deleted('A'), deleted('B')] });
  await activate(client, { kind: 'weum', load: third.load });
  assert.deepEqual(await read(client, DELETED, ['EAN']), ['A', 'B']);
  assert.equal((await client.query(`SELECT count(*)::int n FROM ${DELETED.relation} WHERE ${ACCESS_VISIBLE} AND _absent IS NOT NULL`, [third.load])).rows[0].n, 0);
  await rollback(client, { kind: 'weum' });
  assert.equal((await client.query(`SELECT count(*)::int n FROM ${DELETED.relation} WHERE ${ACCESS_VISIBLE} AND _absent<=$1`, [second.load])).rows[0].n, 1, 'the former state still knows that B was missing');
}));

test('an interrupted import leaves no trace', { skip: !live }, () => withLoads(['weum'], async client => {
  await activate(client, { kind: 'weum', load: (await send(client, 'weum', { 'ARTIKEL_STAMMGelöscht': [deleted('A'), deleted('B')], WE: [goods(1), goods(2)] })).load });
  const state = async () => (await client.query(`SELECT _hash,_first,_last,_absent FROM ${GOODS.relation} ORDER BY _row`)).rows.concat((await client.query(`SELECT _hash,_first,_last,_absent FROM ${DELETED.relation} ORDER BY _row`)).rows);
  const before = await state();
  assert.equal(await send(client, 'weum', { 'ARTIKEL_STAMMGelöscht': [deleted('A', { Artikelbezeichnung: 'neu' })], WE: [goods(1, { Menge: '9' }), goods(5)] }, { stopAfter: 'WE' }), null);
  assert.notDeepEqual(await state(), before);
  const repeated = await send(client, 'weum', { 'ARTIKEL_STAMMGelöscht': [deleted('A'), deleted('B')], WE: [goods(1), goods(2)] });
  assert.equal(repeated.load, 2); assert.deepEqual(await state(), before);
}));

test('an undo while a later file waits leaves every row valid for the next import', { skip: !live }, () => withLoads(['weum'], async client => {
  const kind = 'weum', first = { 'ARTIKEL_STAMMGelöscht': [deleted('A')], WE: [goods(1), goods(2), goods(3)] };
  await activate(client, { kind, load: (await send(client, kind, first)).load });
  await activate(client, { kind, load: (await send(client, kind, { ...first, WE: [goods(1, { Menge: '5' }), goods(2), goods(3)] })).load });
  // The waiting file was compared with the second one, which is then withdrawn.
  const waiting = await send(client, kind, { 'ARTIKEL_STAMMGelöscht': [], WE: [goods(1), goods(2, { Menge: '7' })] }); assert.equal(waiting.info.base, 2);
  await rollback(client, { kind });
  await assert.rejects(activate(client, { kind, load: waiting.load }), error => error.code === 'IMPORT_STATE_CONFLICT');
  const next = await send(client, kind, { ...first, WE: [goods(1), goods(2), goods(3, { Menge: '8' })] }); assert.deepEqual([next.load, next.info.base], [2, 1]);
  assert.deepEqual([next.info.tables.WE.unchanged, next.info.tables.WE.inserted, next.info.tables['ARTIKEL_STAMMGelöscht'].unchanged], [2, 1, 1]);
  await activate(client, { kind, load: next.load }); await prune(client, { kind });
  assert.deepEqual([await read(client, GOODS, ['We_ID', 'Menge']), await read(client, DELETED, ['EAN'])], [['1|1', '2|1', '3|8'], ['A']]);
  assert.equal((await client.query(`SELECT count(*)::int n FROM ${DELETED.relation} WHERE _absent IS NOT NULL`)).rows[0].n, 0);
}));

test('a damaged text is reported instead of stopping the file', { skip: !live }, () => withLoads(['weum'], async client => {
  const loaded = await send(client, 'weum', { WE: [goods(1, { EAN: 'kaputt\u0000\ud800' }), goods(2)] });
  assert.equal(loaded.info.tables.WE.invalid, 1);
  const [{ detail }] = (await client.query("SELECT detail FROM integration.access_findings WHERE kind='weum'")).rows;
  assert.equal(detail.fields.EAN ?? detail.invalidFields.find(field => (field.field ?? field.name) === 'EAN')?.value ?? 'kaputt\ufffd\ufffd', 'kaputt\ufffd\ufffd');
}));

test('backup and restore accept the name of every table and its row counter', () => {
  const { TABLES } = require('../lib/persistence/postgresql/sales/access-tables'), fs = require('node:fs'), path = require('node:path');
  const names = Object.values(TABLES).flat().flatMap(table => [table.table, table.table + '__row_seq']);
  assert.equal(new Set(names).size, 272);
  for (const file of ['paired-backup', 'paired-checkpoint', 'paired-restore']) {
    const source = fs.readFileSync(path.join(__dirname, '../lib/persistence/postgresql/operations', file + '.js'), 'utf8');
    const rule = /const quote=value=>\{if\(!\/(.+?)\/\.test\(value\)\)/.exec(source); assert.ok(rule, 'Review required: the name rule moved in ' + file);
    assert.deepEqual(names.filter(name => !new RegExp(rule[1]).test(name)), []);
  }
  assert.deepEqual([tableFor('trade', 'ARTIKEL_Zubehör').table, tableFor('trade', 'MWST_Sätze').name], ['access_trade_artikel_zubehoer', 'MWST_Sätze']);
});
test('errors of the load connection are told apart from errors of the file', () => {
  const codeOf = error => loadError(error).code, driver = (code, message = 'x') => Object.assign(new Error(message), code ? { code } : {});
  assert.deepEqual([driver('57P01'), driver('55P03'), driver('57014'), driver('ECONNRESET'), driver('', 'Connection terminated unexpectedly'), driver('', 'Query read timeout')].map(codeOf),
    ['PERSISTENCE_CONNECTION_UNAVAILABLE', 'PERSISTENCE_BUSY', 'PERSISTENCE_TIMEOUT', 'PERSISTENCE_CONNECTION_UNAVAILABLE', 'PERSISTENCE_CONNECTION_UNAVAILABLE', 'PERSISTENCE_TIMEOUT']);
  for (const error of [driver('IMPORT_ROW_TOO_LARGE'), new TypeError('COPY_VALUE_INVALID'), driver('', 'COPY_COUNT_MISMATCH')]) assert.equal(loadError(error), error);
});

test('faulty and contradictory rows are held back without losing the stored ones', { skip: !live }, () => withLoads(['weum'], async client => {
  await activate(client, { kind: 'weum', load: (await send(client, 'weum', { WE: [goods(1), goods(2), goods(3)] })).load });
  const second = await send(client, 'weum', { WE: [goods(1, { Menge: 'viel' }), goods(2, { Menge: '5' }), goods(2, { Menge: '6' }), goods(3), goods(3), goods(4)] });
  assert.deepEqual(await findings(client, 'weum', second.load), ['WE|1|IMPORT_SOURCE_DECIMAL_INVALID', 'WE|3|IMPORT_DUPLICATE_KEY', 'WE|5|IMPORT_DUPLICATE_ROW']);
  await activate(client, { kind: 'weum', load: second.load });
  assert.deepEqual(await read(client, GOODS, ['We_ID', 'Menge']), ['1|1', '2|1', '3|1', '4|1']);
  assert.equal((await client.query(`SELECT count(*)::int n FROM ${GOODS.relation} WHERE _absent IS NOT NULL`)).rows[0].n, 0);
}));

test('invoice lines need their invoice and only the newest file is shown', { skip: !live }, () => withLoads(['lieferantenrechnungen'], async client => {
  const kind = 'lieferantenrechnungen';
  const first = await send(client, kind, { Rechnung_A: [head('R1'), head('R2')], Rechnungsdetails_A: [line(1, 'R1'), line(2, 'R2'), line(3, 'FEHLT')] });
  assert.deepEqual(await findings(client, kind, first.load), ['Rechnungsdetails_A|3|IMPORT_HISTORY_PARENT_MISSING']);
  await activate(client, { kind, load: first.load }); assert.deepEqual(await read(client, LINE, ['ID', 'Rechnungsnr']), ['1|R1', '2|R2']);
  const second = await send(client, kind, { Rechnung_A: [head('R2')], Rechnungsdetails_A: [line(2, 'R2')] });
  await activate(client, { kind, load: second.load });
  assert.deepEqual([await read(client, HEAD, ['Rechnungsnr']), await read(client, LINE, ['ID'])], [['R2'], ['2']]);
  // A line that cannot be read is not replaced by the amount of an older file.
  const third = await send(client, kind, { Rechnung_A: [head('R2')], Rechnungsdetails_A: [line(2, 'R2', { menge: 'viel' }), line(4, 'R2')] });
  await activate(client, { kind, load: third.load }); assert.deepEqual(await read(client, LINE, ['ID']), ['4']);
}));

test('a row count mismatch needs an approval', { skip: !live }, () => withLoads(['weum'], async client => {
  const held = await send(client, 'weum', { WE: [goods(1)] }, { declared: { WE: 2 } });
  assert.deepEqual([held.status, held.info.gates], ['held', [{ code: 'SOURCE_ROW_COUNT_MISMATCH', table: 'WE', readable: 1, declared: 2 }]]);
  await assert.rejects(activate(client, { kind: 'weum', load: held.load }), error => error.code === 'IMPORT_DECISION_GATE');
  assert.equal(await active(client, 'weum'), 0);
  await activate(client, { kind: 'weum', load: held.load, approved: true }); assert.deepEqual(await read(client, GOODS, ['We_ID']), ['1']);
}));

test('undo, repeat and clean-up keep exactly two states', { skip: !live }, () => withLoads(['weum'], async client => {
  for (const amount of ['1', '2', '3']) await activate(client, { kind: 'weum', load: (await send(client, 'weum', { WE: [goods(1, { Menge: amount }), goods(2)] })).load });
  assert.deepEqual(await prune(client, { kind: 'weum' }), { removed: 1 });
  assert.deepEqual(await read(client, GOODS, ['We_ID', 'Menge']), ['1|3', '2|1']);
  assert.deepEqual(await rollback(client, { kind: 'weum' }), { kind: 'weum', load: 2, withdrawn: 3, revision: 4 });
  assert.deepEqual(await read(client, GOODS, ['We_ID', 'Menge']), ['1|2', '2|1']);
  await assert.rejects(rollback(client, { kind: 'weum' }), error => error.code === 'IMPORT_UNDO_UNAVAILABLE');
  await activate(client, { kind: 'weum', load: 3 }); assert.deepEqual(await read(client, GOODS, ['We_ID', 'Menge']), ['1|3', '2|1']);
  await rollback(client, { kind: 'weum' });
  const next = await send(client, 'weum', { WE: [goods(1, { Menge: '4' })] }); assert.deepEqual([next.load, next.info.base], [3, 2]);
  await activate(client, { kind: 'weum', load: next.load }); assert.deepEqual(await read(client, GOODS, ['We_ID', 'Menge']), ['1|4', '2|1']);
  await assert.rejects(activate(client, { kind: 'weum', load: 2 }), error => error.code === 'IMPORT_STATE_CONFLICT');
}));
