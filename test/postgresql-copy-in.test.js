'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { Client } = require('pg');
const { copyRows, copyField } = require('../lib/persistence/postgresql/copy-in');
const live = process.env.GP_PG_MIGRATION_LIVE === '1' && !!process.env.GP_SALES_MIGRATOR_URL;
async function withClient(work) {
  const client = new Client({ connectionString: process.env.GP_SALES_MIGRATOR_URL }); await client.connect();
  try { return await work(client); } finally { await client.end(); }
}

test('COPY values keep NULL, empty text and control characters apart', () => {
  assert.equal(copyField(null), '\\N'); assert.equal(copyField(''), ''); assert.equal(copyField('\\N'), '\\\\N');
  assert.equal(copyField('a\tb\nc\rd\\'), 'a\\tb\\nc\\rd\\\\'); assert.equal(copyField(true), 't');
  assert.throws(() => copyField('a\u0000b'), /COPY_VALUE_INVALID/); assert.throws(() => copyField(NaN), /COPY_VALUE_INVALID/);
  assert.throws(() => copyField({}), /COPY_VALUE_INVALID/); assert.throws(() => copyField(new Date(NaN)), /COPY_VALUE_INVALID/);
});

test('COPY refuses names that could leave the identifier', async () => {
  assert.throws(() => copyRows({}, { schema: 'x"', table: 't', columns: ['a'], rows: [] }), /COPY_NAME_INVALID/);
  assert.throws(() => copyRows({}, { schema: 'x', table: 't', columns: ['a', 'a'], rows: [] }), /COPY_COLUMNS_INVALID/);
  for (const name of ['', 'a"b', 'a\nb', 'a;b', '--', 'ä'.repeat(32)]) assert.throws(() => copyRows({}, { schema: 'x', table: 't', columns: [name], rows: [] }), /COPY_NAME_INVALID/, name);
});

test('COPY returns exactly the values that were sent', { skip: !live }, () => withClient(async client => {
  await client.query('CREATE TEMP TABLE copy_values(n int, "Straße" text, d float8, m numeric(19,4), t timestamp(3), b bool, x bytea)');
  const rows = [
    [1, '', 0.1, '12.3400', new Date('2026-12-28T17:46:33.123Z'), true, Buffer.from([0, 9, 10, 92, 255])],
    [2, null, null, null, null, null, null],
    [3, 'Tab\tZeile\nRück\r\\N „Größe“ 😀', 1e-300, '-922337203685477.5808', new Date('1899-12-30T09:30:00.000Z'), false, Buffer.alloc(0)],
    [4, '\\.', 5e-324, '0.0000', new Date('0100-01-01T00:00:00.000Z'), true, null], [5, '\\N', 1.7976931348623157e308, '1', null, false, null],
    [6, ' ', 0.30000000000000004, null, null, null, null],
  ];
  assert.deepEqual(await copyRows(client, { schema: 'pg_temp', table: 'copy_values', columns: ['n', 'Straße', 'd', 'm', 't', 'b', 'x'], rows }), { rowCount: 6 });
  const back = (await client.query(`SELECT n,"Straße" s,d,m::text m,to_char(t,'YYYY-MM-DD"T"HH24:MI:SS.MS') t,b,x FROM copy_values ORDER BY n`)).rows;
  assert.deepEqual(back.map(r => [r.n, r.s, r.d, r.b, r.x === null ? null : r.x.toString('hex'), r.t]),
    rows.map(r => [r[0], r[1], r[2], r[5], r[6] === null ? null : r[6].toString('hex'), r[4] === null ? null : r[4].toISOString().slice(0, 23)]));
  assert.deepEqual(back.map(r => r.m), ['12.3400', null, '-922337203685477.5808', '0.0000', '1.0000', null]);
}));

test('unusual Access column names stay one column each', { skip: !live }, () => withClient(async client => {
  await client.query('CREATE TEMP TABLE copy_names("%A" int,"B+-" int,"R2+" int,"1Preis" int,"Feiertage-Standard" int)');
  assert.equal((await copyRows(client, { schema: 'pg_temp', table: 'copy_names', columns: ['%A', 'B+-', 'R2+', '1Preis', 'Feiertage-Standard'], rows: [[1, 2, 3, 4, 5]] })).rowCount, 1);
  assert.deepEqual((await client.query('SELECT * FROM copy_names')).rows, [{ '%A': 1, 'B+-': 2, 'R2+': 3, '1Preis': 4, 'Feiertage-Standard': 5 }]);
}));

test('a failing source stores nothing and leaves the connection usable', { skip: !live, timeout: 20000 }, () => withClient(async client => {
  await client.query('CREATE TEMP TABLE copy_failure(n int, s text)');
  async function* broken() { for (let i = 0; i < 60000; i++) yield [i, 'x'.repeat(50)]; throw new Error('SOURCE_BROKEN'); }
  await assert.rejects(copyRows(client, { schema: 'pg_temp', table: 'copy_failure', columns: ['n', 's'], rows: broken() }), /SOURCE_BROKEN/);
  assert.equal((await client.query('SELECT count(*)::int n FROM copy_failure')).rows[0].n, 0);
  await assert.rejects(copyRows(client, { schema: 'pg_temp', table: 'copy_failure', columns: ['n', 's'], rows: [[1]] }), /COPY_ROW_INVALID/);
  assert.equal((await copyRows(client, { schema: 'pg_temp', table: 'copy_failure', columns: ['n', 's'], rows: [] })).rowCount, 0);
}));

test('a server error ends the load at once and is reported', { skip: !live, timeout: 20000 }, () => withClient(async client => {
  await client.query('CREATE TEMP TABLE copy_check(n int CHECK(n<>5), s text)');
  let produced = 0;
  async function* endless() { for (let i = 0; i < 5000000; i++) { produced++; yield [i, 'x'.repeat(100)]; } }
  await assert.rejects(copyRows(client, { schema: 'pg_temp', table: 'copy_check', columns: ['n', 's'], rows: endless() }), error => error.code === '23514');
  assert.equal((await client.query('SELECT 7 n')).rows[0].n, 7);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.ok(produced < 1000000, 'the source stopped after ' + produced + ' rows');
  assert.equal((await copyRows(client, { schema: 'pg_temp', table: 'copy_check', columns: ['n', 's'], rows: [[1, 'a'], [2, 'b']] })).rowCount, 2);
}));
