'use strict';
// Reads one published cash file from the plain Access tables.
const C = require('../../data-import-contract');
const { ACCESS_CASH_STATEMENTS: S, ACCESS_CASH_TABLES: TABLES } = require('../statements/access-cash');
const { createCashRowIds, numberVariants } = require('./cash-compact-store');
const MAXIMUM_ROW = 9_999_999_998;

// Stored values were validated by the import. Their meaning is applied again,
// so that every reader receives exactly the values of the import contract.
function decodeAccessRow(table, row, fileSha256) {
  const values = JSON.parse(row.payload);
  if (!Array.isArray(values) || values.length !== table.columns.length) C.fail('IMPORT_SOURCE_INTEGRITY');
  const source = Object.fromEntries(table.columns.map((column, i) => [column.name, values[i]]));
  if (!table.keys) { source._source_snapshot_sha256 = fileSha256; source._source_row = 1; }
  return { values, normalized: C.normalizeDataImportRow(table.profile, source, true) };
}
function createAccessCashStore({ publication }) {
  const load = publication.dataset.row.slot, cache = new Map();
  const ids = createCashRowIds({ publicationId: publication.row.id, tables: TABLES, maximum: MAXIMUM_ROW });
  const decode = (table, row) => decodeAccessRow(table, row, publication.data.fileSha256);
  async function bindings(tx, kind) {
    if (!cache.has(kind)) cache.set(kind, (await tx.queryAll(S.bindings, { load, kind })).map(b => ({ ...b, kind })));
    return cache.get(kind);
  }
  const numbersOf = async (tx, kind, targetId) => (await bindings(tx, kind)).filter(b => targetId === null || b.targetId === targetId).map(b => b.sourceId);
  const places = async (tx, p) => ({ unassigned: !!p.unassigned, locations: await numbersOf(tx, 'FILIALEN', p.unassigned ? null : p.locationId) });
  const cursor = p => ({ load, dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate, afterRow: p.afterRow, limit: p.limit });
  return Object.freeze({ ...ids, tables: TABLES, decode, bindings, canPrefetch: true,
    async row(tx, table, sourceRow) {
      const row = await tx.queryOne(table.statements.row, { load, sourceRow });
      if (!row) C.fail('IMPORT_HISTORY_INTEGRITY');
      return { row, ...decode(table, row) };
    },
    reference: (tx, kind, value) => accessCashReference(tx, load, kind, value),
    usedGoods: row => row.used,
    customerKey: sourceId => String(sourceId),
    children: (tx, parentRow, limit) => tx.queryAll(S.children, { load, parentRow, limit }),
    prefetch: (tx, kind, ordinals, limit) => tx.queryAll(kind === 'heads' ? S.heads : S.lines, { load, ordinals, limit }),
    bounds: tx => tx.queryOne(S.bounds, { load }),
    articleRows: (tx, article, range) => tx.queryAll(S.articleRows, { load, keys: [...new Set(numberVariants(article))], ...range }),
    customerRows: (tx, customer, range) => tx.queryAll(S.customerRows, { load, keys: [...new Set(numberVariants(customer))], ...range }),
    issues: (tx, page) => tx.queryAll(S.issues, { load, ...page }),
    receipts: (tx, location, page) => tx.queryAll(S.receipts, { load, location, ...page }),
    online: (tx, location, page) => tx.queryAll(S.search.Umsatz_Kasse_Details, { load, locations: [location], unassigned: false, ...page }),
    async searchArticle(tx, p) { return tx.queryAll(S.searchArticle, { ...cursor(p), ...await places(tx, p), article: p.articleNumber }); },
    async search(tx, table, p) {
      const parameters = { ...cursor(p), ...await places(tx, p) };
      if (p.sellerMode === 'none' && !p.customerId) return tx.queryAll(S.search[table.name], parameters);
      Object.assign(parameters, { sellerRole: p.sellerRole || 'seller',
        sellers: p.sellerMode === 'none' ? [] : await numbersOf(tx, 'MITARBEITER', p.sellerMode === 'unassigned' ? null : p.sellerId) });
      if (!p.customerId) return tx.queryAll(S.searchSeller[table.name], { ...parameters, sellerMissing: p.sellerMode === 'unassigned' });
      // An explicit assignment of a customer number wins over the CRM card.
      const explicit = await bindings(tx, 'KUNDEN'), customers = explicit.filter(b => b.targetId === p.customerId).map(b => b.sourceId);
      if (p.customerKey && !explicit.some(b => b.sourceId === p.customerKey)) customers.push(p.customerKey);
      return tx.queryAll(S.searchCustomer[table.name], { ...parameters, sellerMode: p.sellerMode, customers });
    },
  });
}
async function accessCashReference(tx, load, kind, value) {
  const row = value === null || value === undefined || value === '' || (value === '0' && kind !== 'FILIALEN') ? null
    : await tx.queryOne(S.binding, { load, kind, sourceId: String(value) });
  return row ? { status: row.historical ? 'historical_mapping' : 'linked', targetId: row.targetId } : { status: 'unassigned', targetId: null };
}
module.exports = { createAccessCashStore, accessCashReference, decodeAccessRow };
