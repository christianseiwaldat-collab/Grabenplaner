'use strict';
// Orders, goods movements, stock, stocktakes, invoices and repairs read from the
// plain Access tables. Counterpart of sealed-history-store.js.
const C = require('../../data-import-contract');
const H = require('../../tradefoto-history-profiles');
const { ACCESS_HISTORY_STATEMENTS: S, ACCESS_HISTORY_TABLES: TABLES } = require('../statements/access-history');
const { ACCESS_LOAD_STATEMENTS: L } = require('../statements/access-loads');
const { decodeAccessRow } = require('./access-cash-store');
const { numberVariants } = require('./cash-compact-store');
const PREFIX = 'access', WIDTH = 10;

const rowId = (table, row) => [PREFIX, table.kind, String(table.index).padStart(3, '0'), String(row).padStart(WIDTH, '0')].join('.');
const isAccessId = id => typeof id === 'string' && id.startsWith(PREFIX + '.');
function rowOf(table, id) {
  const prefix = rowId(table, 0).slice(0, -WIDTH), digits = String(id).slice(prefix.length);
  if (!String(id).startsWith(prefix) || !/^\d{10}$/u.test(digits)) return null;
  return Number(digits) || null;
}
// A value that cannot occur in the column finds nothing instead of failing.
const fits = (table, column, value) => value !== null && value !== undefined && value !== ''
  && (table.columns.find(item => item.name === column).type !== 'integer' || /^-?\d{1,18}$/u.test(String(value)));

function createAccessHistoryStore({ tx, loads, reads }) {
  const origin = new WeakMap(), values = new Map(), found = new Map(), files = new Map();
  const classes = new Map();
  const loadOf = table => loads.get(table.kind).load;
  // Which file a row was last contained in: the shown one, or for a row that is
  // only kept, the last file before it disappeared.
  async function file(kind, load) {
    const key = kind + ':' + load;
    if (!files.has(key)) files.set(key, tx.queryOne(L.get, { kind, load }).then(row => {
      if (!row) C.fail('IMPORT_HISTORY_INTEGRITY');
      return { ...row, info: JSON.parse(row.info) };
    }));
    return files.get(key);
  }
  // The file whose rows a table shows. Branch stock with a faulty row was not
  // taken from the newest file; its former picture keeps its own date.
  async function shown(table) {
    let row = await file(table.kind, loadOf(table));
    while (row.info.tables[table.name]?.held) { if (!row.info.base) return null; row = await file(table.kind, row.info.base); }
    return row;
  }
  async function containing(table, row) {
    if (row.absent === null) return shown(table);
    // A row that was copied from the former storage names its own file.
    return file(table.kind, (await file(table.kind, row.absent)).info.base || row.first);
  }
  function record(table, row) {
    const value = Object.freeze({ id: rowId(table, row.row), revision: Math.max(1, row.first), sourceTable: table.name, sourceInstance: 'tradefoto-' + table.kind });
    origin.set(value, { table, row }); return value;
  }
  const list = async (table, statement, parameters) => (await tx.queryAll(statement, { load: loadOf(table), ...parameters })).map(row => record(table, row));
  const after = (table, id) => id ? rowOf(table, id) ?? C.fail('IMPORT_HISTORY_NOT_FOUND', 404) : 0;
  const search = (table, column, wanted, { after: id = '', limit }) => {
    // 7 and 007 are the same whole number and must not be found twice.
    const whole = table.columns.find(item => item.name === column).type === 'integer';
    const accepted = [...new Set(wanted.filter(value => fits(table, column, value)).map(value => whole ? String(BigInt(value)) : String(value)))];
    return accepted.length ? list(table, table.statements.by[column], { values: accepted, after: after(table, id), limit }) : [];
  };
  function allowedColumns(table, permitted) {
    const key = table.name + (permitted === reads ? '' : ':internal');
    if (!classes.has(key)) {
      const omitted = new Set(), columns = [];
      for (const column of H.tableFor('trade', table.name).columns) if (permitted(table.name, column.dataClass)) columns.push(column.name); else omitted.add(column.dataClass);
      classes.set(key, { columns, omitted: [...omitted].sort() });
    }
    return classes.get(key);
  }
  function decoded(entry) {
    if (!entry.source) {
      const { normalized } = decodeAccessRow(entry.table, entry.row, '0'.repeat(64));
      entry.source = normalized.source;
    }
    return entry.source;
  }
  async function document(item) {
    if (!item) C.fail('IMPORT_HISTORY_NOT_FOUND', 404);
    if (values.has(item.id)) return values.get(item.id);
    const entry = origin.get(item); if (!entry) C.fail('IMPORT_HISTORY_INTEGRITY');
    const { table, row } = entry;
    if (!reads(table.name, null)) C.fail('IMPORT_FORBIDDEN', 403);
    const source = decoded(entry), { columns, omitted } = allowedColumns(table, reads), from = await containing(table, row);
    const value = { id: item.id, revision: item.revision, source: 'trade', table: table.name, group: H.tableFor('trade', table.name).group,
      fields: Object.fromEntries(columns.map(name => [name, source[name]])), references: [], omittedClasses: omitted, partial: omitted.length > 0,
      ...(source._source_occurrence ? { sourceOccurrence: source._source_occurrence } : {}),
      provenance: { sourceInstance: item.sourceInstance, fileSha256: from.fileSha256, snapshotAt: from.createdAt, importedAt: from.activatedAt || from.createdAt,
        runId: PREFIX + '.' + table.kind + '.' + from.load, businessDate: row.businessDate } };
    values.set(item.id, value); return value;
  }
  async function find(name, keys) {
    const table = TABLES[name], missing = [];
    for (const key of keys) {
      const id = C.canonical([name, key]);
      if (found.has(id)) continue;
      if (key.length === table.keys.length && key.every((value, i) => fits(table, table.keys[i], value))) missing.push([id, key.map(String)]);
    }
    for (let offset = 0; offset < missing.length; offset += 500) {
      const part = missing.slice(offset, offset + 500), rows = await tx.queryAll(table.statements.find, { load: loadOf(table), keys: part.map(([, key]) => key) });
      // Remembered only with the answer: the same key may be asked for twice at once.
      const answers = new Map(rows.map(({ ordinal, ...row }) => [ordinal, row]));
      part.forEach(([id], i) => { if (!found.has(id)) found.set(id, answers.has(i + 1) ? record(table, answers.get(i + 1)) : null); });
    }
    return keys.map(key => found.get(C.canonical([name, key])) ?? null);
  }
  const orderPages = async (numbers, { after: id = '', limit }) => {
    const result = [];
    for (const table of [TABLES.BESTELLDETAILS, TABLES.BestellVerteilung]) {
      if (result.length >= limit || id && rowOf(table, id) === null && id > rowId(table, 0)) continue;
      result.push(...await search(table, 'EAN', numbers, { after: rowOf(table, id) === null ? '' : id, limit: limit - result.length }));
    }
    return result;
  };
  return Object.freeze({
    async source(name) {
      const table = TABLES[name], row = await shown(table); if (!row) return null;
      const state = row.info.tables[name];
      if (!state) C.fail('IMPORT_HISTORY_INTEGRITY');
      return { id: PREFIX + '.' + table.kind + '.' + row.load, manifest: { snapshotAt: row.createdAt, fileSha256: row.fileSha256, sourceInstance: 'tradefoto-' + table.kind },
        receivedCount: state.expected - state.findings, createdAt: row.createdAt, updatedAt: row.activatedAt || row.createdAt };
    },
    // A plain file is taken over in one step; nothing half finished is ever visible.
    state: async name => ({ pending: 0, imports: 1, revision: loads.get(TABLES[name].kind).revision }),
    document, find,
    holds: async name => await shown(TABLES[name]) !== null,
    async record(name, id) {
      const table = TABLES[name], row = rowOf(table, id);
      const current = row && await tx.queryOne(table.statements.row, { load: loadOf(table), row });
      return current ? record(table, current) : null;
    },
    page(name, { after: id = '', limit, only = null }) {
      const table = TABLES[name];
      if (only && !table.statements.by[only.column]) C.fail('IMPORT_HISTORY_INTEGRITY');
      if (only) return search(table, only.column, only.numbers ? numberVariants(only.value) : [only.value], { after: id, limit });
      return list(table, table.statements.page, { after: after(table, id), limit });
    },
    movements: ({ after: id = '', limit, dateFrom, dateTo, missingDate }) => list(TABLES.WE, S.movements, { after: after(TABLES.WE, id), limit, dateFrom, dateTo, missingDate }),
    articleMovements: ({ numbers, afterDate, after: id, limit, dateFrom, dateTo }) => list(TABLES.WE, S.articleMovements,
      { values: numbers, afterDate, afterRow: id ? after(TABLES.WE, id) : 9_999_999_999, limit, dateFrom, dateTo }),
    movementDate: item => origin.get(item).row.businessDate,
    stocktakeLines(head, { after: id = '', limit }) {
      const source = decoded(origin.get(head));
      return list(TABLES.Inventurdetails, S.stocktakeLines, { number: source.InventurNummer, location: source.InventurFilialid, after: after(TABLES.Inventurdetails, id), limit });
    },
    invoiceLines: (number, limit) => search(TABLES.Rechnungsdetails_A, 'EAN', [number], { limit }),
    articleStock: ({ number }, limit) => search(TABLES.ARTIKEL_FILIALEN, 'EAN', [number], { limit }),
    branchStock: ({ branches, after: id = '', limit }) => list(TABLES.ARTIKEL_FILIALEN, S.branchStock, { branches: branches.map(branch => branch.sourceId), after: after(TABLES.ARTIKEL_FILIALEN, id), limit }),
    // Article and branch are the key of a stock row.
    onlyStock: async () => true,
    reportStock: ({ articles, branches, after: id = '', limit }) => list(TABLES.ARTIKEL_FILIALEN, S.articleBranchStock,
      { values: articles.map(article => article.number), branches: branches.map(branch => branch.sourceId), after: after(TABLES.ARTIKEL_FILIALEN, id), limit }),
    articleOrders: ({ numbers }, page) => orderPages(numbers, page),
    orderCandidates: ({ number }, limit) => orderPages([number], { limit }),
    async orderFields(items) {
      return Promise.all(items.map(async item => {
        const entry = origin.get(item), source = decoded(entry);
        const { columns } = allowedColumns(entry.table, (_table, dataClass) => dataClass === 'internal_business');
        return { record: item, fields: Object.fromEntries(columns.map(name => [name, source[name]])), sourceAt: (await containing(entry.table, entry.row)).createdAt };
      }));
    },
    inLatestFile: async item => origin.get(item).row.absent === null,
    belongsTo: () => true,
  });
}
module.exports = { createAccessHistoryStore, isAccessId };
