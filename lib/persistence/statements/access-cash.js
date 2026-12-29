'use strict';
// Reads of the cash tables that hold every Access row once. `load` names the
// imported file whose state is read; references are the plain source numbers.
const { definePersistenceStatement } = require('../contract');
const { definitions } = require('../../tradefoto-full-import-source');
const nullable = kind => ({ kind, nullable: true });
const def = (id, operation, parameters, columns = {}) => definePersistenceStatement({ id: 'access-cash.' + id, operation, parameters, columns });
const ROW = Object.freeze({ sourceRow: 'safe_integer', businessDate: nullable('date'), parentRow: nullable('safe_integer'), used: 'boolean', payload: 'text' });
const FOUND = Object.freeze({ sourceRow: 'safe_integer', businessDate: nullable('date') });
const PAGE = Object.freeze({ load: 'safe_integer', dateFrom: 'date', dateTo: 'date', afterDate: 'date', afterRow: 'safe_integer', limit: 'safe_integer' });
const SEARCHED = Object.freeze(['Umsatz_Kasse_Details', 'Tagesbericht', 'KassenJournal_Details', 'Umsatz_KASSE']);
const TABLES = Object.freeze(definitions('cash').map((table, index) => Object.freeze({ ...table, statements: Object.freeze({
  row: def('row.' + index, 'queryOne', { load: 'safe_integer', sourceRow: 'safe_integer' }, ROW) }) })));
const LISTS = Object.freeze({ locations: 'json', unassigned: 'boolean' });
const S = Object.freeze({
  children: def('children', 'queryAll', { load: 'safe_integer', parentRow: 'safe_integer', limit: 'safe_integer' }, ROW),
  heads: def('prefetch.heads', 'queryAll', { load: 'safe_integer', ordinals: 'json', limit: 'safe_integer' }, ROW),
  lines: def('prefetch.lines', 'queryAll', { load: 'safe_integer', ordinals: 'json', limit: 'safe_integer' }, ROW),
  // Seller and customer conditions need the receipt head only in some searches.
  search: Object.freeze(Object.fromEntries(SEARCHED.map(name => [name, def('search.' + SEARCHED.indexOf(name), 'queryAll', { ...PAGE, ...LISTS }, FOUND)]))),
  searchSeller: Object.freeze(Object.fromEntries(SEARCHED.map(name => [name, def('search-seller.' + SEARCHED.indexOf(name), 'queryAll',
    { ...PAGE, ...LISTS, sellers: 'json', sellerMissing: 'boolean', sellerRole: 'text' }, FOUND)]))),
  searchCustomer: Object.freeze(Object.fromEntries(['Umsatz_Kasse_Details', 'Umsatz_KASSE'].map(name => [name, def('search-customer.' + SEARCHED.indexOf(name), 'queryAll',
    { ...PAGE, ...LISTS, sellers: 'json', sellerMode: 'text', sellerRole: 'text', customers: 'json' }, FOUND)]))),
  searchArticle: def('search-article', 'queryAll', { ...PAGE, ...LISTS, article: 'text' }, { ...FOUND, parentRow: 'safe_integer' }),
  issues: def('receipt-issues', 'queryAll', { ...PAGE, afterDate: nullable('date') }, FOUND),
  receipts: def('receipts', 'queryAll', { ...PAGE, location: 'text' }, ROW),
  articleRows: def('article-rows', 'queryAll', { load: 'safe_integer', keys: 'json', dateFrom: 'date', dateTo: 'date', after: 'safe_integer', limit: 'safe_integer' }, ROW),
  customerRows: def('customer-rows', 'queryAll', { load: 'safe_integer', keys: 'json', dateFrom: 'date', dateTo: 'date', after: 'safe_integer', limit: 'safe_integer' }, ROW),
  bounds: def('bounds', 'queryOne', { load: 'safe_integer' }, { dateFrom: nullable('date'), dateTo: nullable('date') }),
  sources: Object.freeze(Object.fromEntries(['FILIALEN', 'MITARBEITER', 'ARTIKEL_STAMM', 'KUNDEN'].map(kind => [kind,
    def('sources.' + kind.toLowerCase().replace('_', '-'), 'queryAll', { load: 'safe_integer' }, { sourceId: 'text' })]))),
  bindings: def('bindings', 'queryAll', { load: 'safe_integer', kind: 'text' },
    { sourceId: 'text', targetId: 'text', historical: 'boolean', sourceOnly: 'boolean' }),
  binding: def('binding', 'queryOne', { load: 'safe_integer', kind: 'text', sourceId: 'text' }, { targetId: 'text', historical: 'boolean' }),
  clearBindings: def('bindings.clear', 'execute', { load: 'safe_integer' }),
  insertBindings: def('bindings.insert', 'execute', { load: 'safe_integer', rows: 'json' }),
});
module.exports = { ACCESS_CASH_STATEMENTS: S, ACCESS_CASH_TABLES: TABLES, ACCESS_CASH_ROW: ROW };
