'use strict';
// One typed table per imported Access table. A row is stored once and names the
// loads it belongs to, so an import writes only what the new file changed:
//   _first   load that brought the row; 0 and below for files that were only
//            in the former storage
//   _last    last load that contained it, NULL while it is still valid
//   _absent  first load whose file no longer contains the key of a kept row
// The cash file is always shown exactly as its newest load.
const crypto = require('node:crypto');
const { definitions } = require('../../../tradefoto-full-import-source');
const { SOURCE_KINDS } = require('../../../data-import-source-catalog');
const { schemaFingerprint } = require('../core/fingerprint');
const { SCHEMAS } = require('./layout');

const TYPES = Object.freeze({ identifier: 'text COLLATE "C"', text: 'text COLLATE "C"', source_text: 'text COLLATE "C"', guid: 'uuid',
  integer: 'bigint', boolean: 'boolean', source_decimal: 'numeric', decimal: 'numeric', civil_datetime: 'timestamp(3) without time zone' });
// Only the newest complete file is shown for these keyed tables; every other
// keyed table keeps rows that a later file no longer contains.
const CURRENT_FILE_ONLY = Object.freeze({ trade: ['ARTIKEL_FILIALEN'], bestell: ['Rechnungsdetails_Z'],
  inventur: ['Inventur', 'Inventurdetails'], lieferantenrechnungen: ['Rechnung_A', 'Rechnungsdetails_A'] });
// Readers find documents by these columns: an order by its number, a customer by theirs.
const LOOKUPS = Object.freeze({ bestell: ['BestellNr', 'KUND_NR', 'Kund_Nr', 'ANr', 'KameraNr'], weum: ['Bestellnr'] });
// Access compares the keys of supplier invoices without regard to upper and lower case.
const folds = t => t.name === 'Rechnung_A';
const folded = expression => `lower(${expression} COLLATE "pg_c_utf8")`;
// Backup, restore and older GP versions accept only plain lower-case table names.
const TABLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const plainName = name => name.toLowerCase().replace(/[äöüß]/gu, letter => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' })[letter]);
const quote = name => '"' + name.replace(/"/gu, '""') + '"';

function describe(kind, definition, index) {
  const synthetic = field => field.source.startsWith('_source_'), profile = definition.profile;
  const columns = profile.fields.filter(field => !synthetic(field)).map(field => {
    if (!TYPES[field.type]) throw new Error('Access column type without storage ' + field.type);
    return Object.freeze({ name: field.source, type: field.type, scale: field.scale ?? null, sql: TYPES[field.type] });
  });
  // The position among equal keys belongs to the identity of an invoice line.
  if (profile.fields.some(field => field.source === '_source_occurrence')) columns.push(Object.freeze({ name: '_source_occurrence', type: 'integer', scale: null, sql: 'bigint' }));
  const keys = profile.keyFields.includes('_source_snapshot_sha256') ? null : Object.freeze([...profile.keyFields]);
  const schema = kind === 'cash' ? 'kassa' : 'trade', table = 'access_' + kind + '_' + plainName(definition.name);
  if (!TABLE_NAME.test(table)) throw new Error('Access table name not usable ' + table);
  const dated = columns.find(column => ['Bondatum', 'Datum', 'Aenderung', 'WEDatum', 'Anlegedatum', 'Bestandsänderungsdatum', 'LDatum',
    'InventurDatum', 'Löschdatum'].includes(column.name) && column.type === 'civil_datetime');
  return Object.freeze({ kind, name: definition.name, index, profile, source: definition.master ? null : definition.source, columns: Object.freeze(columns), keys, schema, table,
    relation: schema + '.' + quote(table), dated: !definition.master && !!dated,
    keep: !!keys && kind !== 'cash' && !(CURRENT_FILE_ONLY[kind] || []).includes(definition.name),
    marksUsedGoods: kind === 'cash' && definition.name === 'Umsatz_Kasse_Details' });
}
const TABLES = Object.freeze(Object.fromEntries(SOURCE_KINDS.map(kind => [kind,
  Object.freeze(definitions(kind).map((definition, index) => describe(kind, definition, index)))])));
if (new Set(Object.values(TABLES).flat().map(table => table.relation)).size !== Object.values(TABLES).flat().length) throw new Error('Access table names collide');
const tableFor = (kind, name) => {
  const found = TABLES[kind]?.find(table => table.name === name);
  if (!found) throw new Error('Unknown Access table ' + kind + ':' + name);
  return found;
};

const hash = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 24);
function tableStatements(t) {
  const index = (columns, suffix = '', method = '') => `CREATE INDEX "access_${hash(t.table + columns + suffix)}" ON ${t.relation}${method}(${columns})${suffix}`;
  const articles = t.columns.filter(column => /^(?:EAN|PEAN|KEAN|SETEAN)$/u.test(column.name));
  const statements = [`CREATE TABLE ${t.relation}(
  _row bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, _hash bytea NOT NULL CHECK(length(_hash)=16), _occ integer NOT NULL CHECK(_occ>0),
  _first integer NOT NULL, _last integer CHECK(_last>=_first), _absent integer CHECK(_absent>_first), _date date,${t.marksUsedGoods ? ' _used boolean NOT NULL,' : ''}
  ${t.columns.map(column => quote(column.name) + ' ' + column.sql).join(',\n  ')})`, index('_first', '', ' USING brin'), index('_last', ' WHERE _last IS NOT NULL')];
  if (t.keys) statements.push(index(t.keys.map(key => folds(t) ? folded(quote(key)) : quote(key)).join(',')));
  if (t.dated) statements.push(index('_date,_row'));
  for (const column of articles) if (t.keys?.[0] !== column.name) statements.push(index(quote(column.name)));
  for (const column of LOOKUPS[t.kind] || []) if (t.keys?.[0] !== column && t.columns.some(item => item.name === column)) statements.push(index(quote(column)));
  if (t.name === 'Inventurdetails') statements.push(index('"Inventurnummer","InventurFilialid"'));
  if (t.kind === 'cash' && ['Umsatz_Kasse_Details', 'Umsatz_KASSE'].includes(t.name)) statements.push(index('"Filialid",_date,_row'));
  if (t.kind === 'cash' && t.name === 'Umsatz_Kasse_Details') statements.push(index('"Bonnr","Filialid","Kassenid","Bondatum"'));
  if (t.kind === 'cash' && t.name === 'Umsatz_KASSE') statements.push(index('"KUND_NR"'));
  return statements;
}
const relations = Object.freeze(['integration.access_loads', 'integration.access_active', 'integration.access_findings', 'kassa.access_cash_bindings',
  ...Object.values(TABLES).flat().map(table => table.relation)]);
const statements = Object.freeze([
  `CREATE TABLE integration.access_loads(kind text COLLATE "C" NOT NULL, load integer NOT NULL, file_sha256 text COLLATE "C" NOT NULL CHECK(length(file_sha256)=64),
  bytes bigint NOT NULL CHECK(bytes>=0), owner_id text COLLATE "C" NOT NULL, status text COLLATE "C" NOT NULL CHECK(status IN ('loading','loaded','held','applying','active','reverting','withdrawn','superseded')),
  created_at timestamp(3) with time zone NOT NULL, finished_at timestamp(3) with time zone, activated_at timestamp(3) with time zone, info jsonb NOT NULL, PRIMARY KEY(kind,load))`,
  `CREATE TABLE integration.access_active(kind text COLLATE "C" PRIMARY KEY, load integer NOT NULL, previous integer, revision bigint NOT NULL CHECK(revision>0),
  FOREIGN KEY(kind,load) REFERENCES integration.access_loads(kind,load), FOREIGN KEY(kind,previous) REFERENCES integration.access_loads(kind,load))`,
  `CREATE TABLE integration.access_findings(kind text COLLATE "C" NOT NULL, load integer NOT NULL, table_name text COLLATE "C" NOT NULL, source_row integer NOT NULL CHECK(source_row>0),
  code text COLLATE "C" NOT NULL, detail jsonb NOT NULL, PRIMARY KEY(kind,load,table_name,source_row), FOREIGN KEY(kind,load) REFERENCES integration.access_loads(kind,load) ON DELETE CASCADE)`,
  // Assignment of the numbers in one cash file to GP branches, staff, articles and customers.
  `CREATE TABLE kassa.access_cash_bindings(load integer NOT NULL CHECK(load>0), kind text COLLATE "C" NOT NULL CHECK(kind IN ('FILIALEN','MITARBEITER','ARTIKEL_STAMM','KUNDEN')),
  source_id text COLLATE "C" NOT NULL, target_id text COLLATE "C" NOT NULL, historical boolean NOT NULL, source_only boolean NOT NULL, PRIMARY KEY(load,kind,source_id))`,
  ...Object.values(TABLES).flat().flatMap(tableStatements),
  // MAINTAIN lets the import refresh the statistics of the tables it has just filled.
  ...relations.flatMap(relation => [`REVOKE ALL ON ${relation} FROM PUBLIC`,
    `GRANT SELECT,INSERT,UPDATE,DELETE,MAINTAIN ON ${relation} TO gp_sales_app`, `GRANT SELECT ON ${relation} TO gp_sales_reader`]),
  'CREATE TABLE gp.access_tables_migration_history(version INTEGER PRIMARY KEY CHECK(version=1),plan_sha256 TEXT NOT NULL,base_target_sha256 TEXT NOT NULL,target_sha256 TEXT NOT NULL)',
  'REVOKE ALL ON gp.access_tables_migration_history FROM PUBLIC,gp_sales_app,gp_sales_reader',
  'GRANT SELECT ON gp.access_tables_migration_history TO gp_sales_app,gp_sales_reader',
]);
const digest = crypto.createHash('sha256').update(JSON.stringify(statements)).digest('hex');
async function target(client, base) {
  if (!(await client.query("SELECT to_regclass('gp.access_tables_migration_history') AS name")).rows[0].name) return base;
  const rows = (await client.query('SELECT * FROM gp.access_tables_migration_history')).rows;
  if (rows.length !== 1 || rows[0].version !== 1 || rows[0].plan_sha256 !== digest || rows[0].base_target_sha256 !== base) throw new Error('Access tables migration contract mismatch');
  return rows[0].target_sha256;
}
// The orchestrator in import-delete.js holds the lock and the transaction.
async function migrateWithinTransaction(client, base) {
  const current = await schemaFingerprint(client, SCHEMAS), expected = await target(client, base);
  if (current !== expected) throw new Error('Access tables schema drift');
  if (expected !== base) return { applied: false, target: expected };
  for (const sql of statements) await client.query(sql);
  const result = await schemaFingerprint(client, SCHEMAS);
  await client.query('INSERT INTO gp.access_tables_migration_history VALUES(1,$1,$2,$3)', [digest, base, result]);
  return { applied: true, target: result };
}
// Only tables without any imported file are removed again.
async function rollbackWithinTransaction(client) {
  const row = (await client.query("SELECT to_regclass('gp.access_tables_migration_history') AS name")).rows[0].name
    && (await client.query('SELECT base_target_sha256 FROM gp.access_tables_migration_history')).rows[0];
  if (!row) return { applied: false };
  const base = row.base_target_sha256;
  if (await schemaFingerprint(client, SCHEMAS) !== await target(client, base)) throw new Error('Access tables rollback schema drift');
  if ((await client.query('SELECT 1 FROM integration.access_loads LIMIT 1')).rowCount) throw new Error('Access tables hold imported files');
  await client.query('DROP TABLE ' + [...relations, 'gp.access_tables_migration_history'].join(','));
  if (await schemaFingerprint(client, SCHEMAS) !== base) throw new Error('Access tables rollback mismatch');
  return { applied: true, target: base };
}
module.exports = { TABLES, tableFor, quote, folds, folded, statements, digest, target, migrateWithinTransaction, rollbackWithinTransaction };
