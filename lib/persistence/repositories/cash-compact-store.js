'use strict';
// Reads one published cash file from the sealed compact rows. access-cash-store
// offers the same functions for the plain Access tables.
const C = require('../../data-import-contract');
const H = require('../../tradefoto-history-profiles');
const { CASH_PUBLICATION_STATEMENTS: S } = require('../statements/cash-publications');
const { CASH_SNAPSHOT_TABLES: TABLES } = require('../statements/cash-snapshots');
const { CASH_LOCATION_READS } = require('../statements/cash-location-reads');
const { CASH } = require('../statements/trade-insights');
const { unpackLines } = require('../../tradefoto-used-goods');
const HEAD = TABLES.find(t => t.name === 'Umsatz_KASSE'), LINE = TABLES.find(t => t.name === 'Umsatz_Kasse_Details');

function createCashRowIds({ publicationId, tables, maximum }) {
  const prefix = table => 'c' + tables.indexOf(table) + '-' + publicationId + '-';
  return { maximum,
    rowId: (table, ordinal) => prefix(table) + String(ordinal).padStart(10, '0'),
    parseId(id, table) {
      if (!id.startsWith(prefix(table)) || !/^\d{10}$/.test(id.slice(prefix(table).length))) C.fail('IMPORT_HISTORY_CURSOR');
      return C.integer(Number(id.slice(prefix(table).length)), 1, maximum);
    } };
}
// Article and customer numbers may carry a different number of leading zeros.
function numberVariants(value) {
  const source = String(value ?? '').trim(), numeric = /^\d+$/.test(source), base = numeric ? source.replace(/^0+(?=\d)/, '') : source;
  return Array.from({ length: 14 }, (_, i) => i === 0 ? source : numeric ? base.padStart(i, '0') : source);
}
function createCompactCashStore({ publication, publications, prefetchRows = null }) {
  const { row: pub, dataset, reader } = publication, slot = dataset.row.slot;
  const ids = createCashRowIds({ publicationId: pub.id, tables: TABLES, maximum: C.LIMITS.rows });
  const verified = new Map();
  let markedLines = null;
  const key = (kind, value) => publications.referenceKey(kind, value);
  const keys = (kind, value) => Object.fromEntries(numberVariants(value).map((variant, i) => ['key' + (i + 1), key(kind, variant)]));
  const decode = (table, row) => reader.decode(dataset, table, row);
  async function row(tx, table, sourceRow) {
    const found = await tx.queryOne(table.statements.row, { datasetSlot: slot, sourceRow });
    if (!found) C.fail('IMPORT_HISTORY_INTEGRITY');
    return { row: found, ...decode(table, found) };
  }
  async function bindings(tx, kind) {
    if (!verified.has(kind)) verified.set(kind, await publications.verifyFilterBindings(tx, publication, kind));
    return verified.get(kind);
  }
  const reference = (tx, kind, value) => publications.reference(tx, pub.id, kind, value);
  return Object.freeze({ ...ids, tables: TABLES, decode, row, bindings, reference, canPrefetch: !!prefetchRows,
    usedGoods: value => (markedLines ??= unpackLines(dataset.data.usedGoods)).has(value.sourceRow),
    customerKey: sourceId => key('KUNDEN', sourceId),
    children: (tx, parentRow, limit) => tx.queryAll(LINE.statements.children, { datasetSlot: slot, parentRow, limit }),
    prefetch: (tx, kind, ordinals, limit) => prefetchRows(tx, kind, slot, ordinals, limit),
    bounds: tx => tx.queryOne(CASH.bounds, { datasetSlot: slot }),
    articleRows: (tx, article, range) => tx.queryAll(CASH.article, { datasetSlot: slot, ...keys('ARTIKEL_STAMM', article), ...range }),
    customerRows: (tx, customer, range) => tx.queryAll(CASH.customer, { datasetSlot: slot, ...keys('KUNDEN', customer), ...range }),
    issues: (tx, cursor) => tx.queryAll(require('../../sales-report-receipt-issues').statement, { datasetSlot: slot, ...cursor }),
    receipts: (tx, location, cursor) => tx.queryAll(require('../statements/branch-receipt').sourceSearch,
      { datasetSlot: slot, locationKey: location === '0' ? null : key('FILIALEN', location), ...cursor }),
    online: (tx, location, cursor) => tx.queryAll(S.reportSourceSearch,
      { datasetSlot: slot, locationKey: location === '0' ? null : key('FILIALEN', location), ...cursor }),
    async searchArticle(tx, p) {
      await bindings(tx, 'FILIALEN');
      const zero = await reference(tx, 'FILIALEN', '0');
      const parameters = { publicationId: pub.id, datasetSlot: slot, articleKey: key('ARTIKEL_STAMM', p.articleNumber),
        locationId: p.unassigned ? null : p.locationId, unassigned: !!p.unassigned, includeZero: !!zero.targetId && zero.targetId === p.locationId,
        dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate, afterRow: p.afterRow, limit: p.limit };
      const result = [];
      for (;;) {
        const rows = await tx.queryAll(require('../../sales-article-sales-statements').searchArticle, parameters);
        for (const found of rows) {
          // NULL is also used for branch zero. Authenticate the source value
          // before distinguishing a mapped warehouse from missing assignments.
          if (found.locationKey === null) {
            const entry = await row(tx, LINE, found.sourceRow), source = entry.normalized.source;
            if (source.EAN !== p.articleNumber || entry.row.businessDate !== found.businessDate) C.fail('IMPORT_HISTORY_INTEGRITY');
            const mapped = source.Filialid === '0' && zero.targetId;
            if (p.unassigned ? mapped : !mapped || zero.targetId !== p.locationId) continue;
          }
          result.push(found);
        }
        if (result.length >= p.limit || rows.length < p.limit) break;
        parameters.afterDate = rows.at(-1).businessDate; parameters.afterRow = rows.at(-1).sourceRow;
      }
      return result.slice(0, p.limit);
    },
    async search(tx, table, p) {
      for (const kind of ['FILIALEN', ...(p.sellerId ? ['MITARBEITER'] : []), ...(p.customerId ? ['KUNDEN'] : [])]) await bindings(tx, kind);
      const zero = await reference(tx, 'FILIALEN', '0');
      const parameters = { publicationId: pub.id, datasetSlot: slot, dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate, afterRow: p.afterRow,
        locationId: p.locationId, unassigned: p.unassigned, sellerId: p.sellerId, sellerMode: p.sellerMode, sellerRole: p.sellerRole,
        customerId: p.customerId, limit: p.limit };
      if (p.customerId) parameters.customerKey = p.customerKey;
      const search = p.customerId ? S.searchCustomer : S.search;
      const assigned = p.customerId ? S.searchCustomerAssigned : S.searchAssigned;
      const nonNull = p.customerId ? CASH_LOCATION_READS.nonNullCustomerSearch : CASH_LOCATION_READS.nonNullSearch;
      const nullSearch = p.customerId ? CASH_LOCATION_READS.nullCustomerSearch : CASH_LOCATION_READS.nullSearch;
      const rows = [...await tx.queryAll((p.unassigned ? zero.targetId ? nonNull : search : assigned)[table.name], parameters)];
      if (zero.targetId && (p.unassigned || zero.targetId === p.locationId)) {
        const { locationId, unassigned, ...cursor } = parameters;
        const selected = [], field = table.columns.some(c => c.name === 'Filiale') ? 'Filiale' : 'Filialid';
        // NULL also contains genuinely missing source numbers. Decode before
        // assigning branch 0, and keep scanning past rejected candidates so
        // pagination and totals remain complete.
        for (;;) {
          const candidates = await tx.queryAll(nullSearch[table.name], cursor);
          for (const candidate of candidates) {
            const value = (await row(tx, table, candidate.sourceRow)).normalized.source[field];
            if ((value === '0') !== p.unassigned) selected.push(candidate);
          }
          if (selected.length >= p.limit || candidates.length < p.limit) break;
          cursor.afterDate = candidates.at(-1).businessDate; cursor.afterRow = candidates.at(-1).sourceRow;
        }
        rows.push(...selected);
        rows.sort((a, b) => b.businessDate.localeCompare(a.businessDate) || b.sourceRow - a.sourceRow);
        rows.splice(p.limit);
      }
      return rows;
    },
  });
}
module.exports = { createCompactCashStore, createCashRowIds, numberVariants };
