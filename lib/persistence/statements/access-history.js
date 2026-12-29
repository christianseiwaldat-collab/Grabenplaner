'use strict';
// Reads of the plain tables for orders, goods movements, stock, stocktakes,
// invoices and repairs. `load` names the imported file whose state is read.
const { definePersistenceStatement } = require('../contract');
const { definitions } = require('../../tradefoto-full-import-source');
const nullable = kind => ({ kind, nullable: true });
const def = (id, operation, parameters, columns) => definePersistenceStatement({ id: 'access-history.' + id, operation, parameters, columns });
// absent: first file that no longer contained this kept row.
const ROW = Object.freeze({ row: 'safe_integer', first: 'safe_integer', absent: nullable('safe_integer'), businessDate: nullable('date'), payload: 'text' });
const PAGE = Object.freeze({ load: 'safe_integer', after: 'safe_integer', limit: 'safe_integer' });
// Every table with a reader, and the columns by which its rows are looked up.
const READ = Object.freeze({
  trade: { ARTIKEL_FILIALEN: ['EAN'] },
  bestell: { ANGEBOTE: ['Kund_Nr'], Auftrag: ['KUND_NR'], BESTELLDETAILS: ['BestellNr', 'EAN'], BESTELLKORB: [], BESTELLUNGEN: [], BestellVerteilung: ['BestellNr', 'EAN'],
    Rechnung_Z: ['KUND_NR'], Rechnungsdetails_Z: ['KameraNr'], Reparatur: ['KUND_NR', 'ANr'], Teilzahlungen: ['Kund_Nr'] },
  weum: { 'ARTIKEL_STAMMGelöscht': [], WE: ['Bestellnr'] },
  inventur: { Inventur: [], Inventurdetails: [] },
  lieferantenrechnungen: { Rechnung_A: [], Rechnungsdetails_A: ['EAN'] },
});
const TABLES = Object.freeze(Object.fromEntries(Object.entries(READ).flatMap(([kind, tables]) => definitions(kind).flatMap((definition, index) => {
  if (!Object.hasOwn(tables, definition.name)) return [];
  const { profile, name } = definition, id = kind + '.' + index, keyed = !profile.keyFields.includes('_source_snapshot_sha256');
  const columns = profile.fields.filter(field => !field.source.startsWith('_source_') || field.source === '_source_occurrence')
    .sort((a, b) => a.source.startsWith('_source_') - b.source.startsWith('_source_')).map(field => Object.freeze({ name: field.source, type: field.type }));
  return [[name, Object.freeze({ kind, index, name, id, profile, columns: Object.freeze(columns), keys: keyed ? Object.freeze([...profile.keyFields]) : null, statements: Object.freeze({
    row: def('row.' + id, 'queryOne', { load: 'safe_integer', row: 'safe_integer' }, ROW),
    page: def('page.' + id, 'queryAll', PAGE, ROW),
    find: keyed ? def('find.' + id, 'queryAll', { load: 'safe_integer', keys: 'json' }, { ordinal: 'safe_integer', ...ROW }) : null,
    by: Object.freeze(Object.fromEntries(tables[name].map((column, i) => [column, def('by.' + id + '.' + i, 'queryAll', { ...PAGE, values: 'json' }, ROW)]))),
  }) })]];
}))));
const PERIOD = Object.freeze({ dateFrom: nullable('date'), dateTo: nullable('date') });
const S = Object.freeze({
  movements: def('movements', 'queryAll', { ...PAGE, ...PERIOD, missingDate: 'boolean' }, ROW),
  articleMovements: def('article-movements', 'queryAll', { load: 'safe_integer', ...PERIOD, afterDate: 'date', afterRow: 'safe_integer', limit: 'safe_integer', values: 'json' }, ROW),
  stocktakeLines: def('stocktake-lines', 'queryAll', { ...PAGE, number: 'text', location: 'text' }, ROW),
  branchStock: def('branch-stock', 'queryAll', { ...PAGE, branches: 'json' }, ROW),
  articleBranchStock: def('article-branch-stock', 'queryAll', { ...PAGE, values: 'json', branches: 'json' }, ROW),
});
module.exports = { ACCESS_HISTORY_STATEMENTS: S, ACCESS_HISTORY_TABLES: TABLES };
