'use strict';
// Asks two publications of the same cash file every question GP can ask and
// returns the answers in a form that no longer names the storage.
const { createCashHistoryBackend } = require('../../lib/persistence/repositories/cash-history-backend');
const { numberVariants } = require('../../lib/persistence/repositories/cash-compact-store');
const DAY = { first: '1900-01-01', last: '2999-12-31' };
async function answers(tx, { publications, publication, customerReferenceReader = null }, { from = DAY.first, to = DAY.last, limit = 7, sellers = [], customers = [], articles = [], locations = [], details = Infinity } = {}) {
  const backend = createCashHistoryBackend({ publication, publications, scopeId: publication.row.scopeId, customerReferenceReader }), { store } = backend, result = {}, names = new Map();
  const everything = backend.service(tx, () => true);
  // Rows are named by table and position in reading order, not by their IDs.
  const nameOf = async id => {
    if (names.has(id)) return names.get(id);
    const detail = await everything.detail(id), name = detail.table + ':' + JSON.stringify(detail.fields); names.set(id, name); return name;
  };
  const pages = async (read, table) => {
    const rows = []; let afterDate = '9999-12-31', afterId = '~';
    for (;;) {
      const page = await read({ dateFrom: from, dateTo: to, afterDate, afterId, limit });
      for (const row of page) rows.push(row.businessDate + ' ' + await nameOf(row.id));
      if (page.length < limit) return rows;
      afterDate = page.at(-1).businessDate; afterId = page.at(-1).id;
    }
  };
  const places = [...locations.map(locationId => ({ locationId, unassigned: false })), { locationId: 'unassigned', unassigned: true }];
  for (const place of places) {
    for (const sourceTable of ['Umsatz_Kasse_Details', 'Umsatz_KASSE', 'Tagesbericht', 'KassenJournal_Details'])
      for (const seller of [{ sellerMode: 'none' }, { sellerMode: 'unassigned' }, ...sellers.map(sellerId => ({ sellerMode: 'target', sellerId }))])
        for (const sellerRole of seller.sellerMode === 'none' ? ['seller'] : ['seller', 'header_seller'])
          result[JSON.stringify(['search', sourceTable, place, seller, sellerRole])] = await pages(p => backend.search(tx, { ...p, ...place, ...seller, sellerRole, sourceTable }));
    for (const customerId of customers) {
      const customerAssignment = await backend.customerAssignment(tx, customerId);
      for (const seller of [{ sellerMode: 'none' }, ...sellers.map(sellerId => ({ sellerMode: 'target', sellerId }))])
        result[JSON.stringify(['customer', customerId, place, seller])] = await pages(p => backend.search(tx, { ...p, ...place, ...seller, sellerRole: 'seller', customerId, customerAssignment, sourceTable: 'Umsatz_Kasse_Details' }));
    }
    for (const articleNumber of articles) result[JSON.stringify(['article', articleNumber, place])] = await pages(async p => {
      const rows = await backend.searchArticle(tx, { ...p, ...place, articleNumber });
      for (const row of rows) if ((await everything.detail(row.id)).provenance.parentId !== row.parentId) throw new Error('Wrong receipt of an article line');
      return rows;
    });
  }
  const online = await backend.searchReportOnline(tx, { dateFrom: from, dateTo: to, afterDate: '9999-12-31', afterId: '~', limit: 5000 });
  result.online = []; for (const row of online) if (await backend.isReportOnline(tx, row.id)) result.online.push(row.businessDate + ' ' + await nameOf(row.id));
  result.issues = []; await backend.reportReceiptIssueCandidates(tx, { dateFrom: from, dateTo: to, locationIds: [...locations, 'online'] },
    async row => { result.issues.push([row.businessDate, row.locationId, await nameOf(row.id)].join(' ')); });
  result.bounds = await store.bounds(tx); result.sellers = await backend.reportSellerOptions(tx);
  result.assignments = {}; for (const kind of ['FILIALEN', 'MITARBEITER', 'ARTIKEL_STAMM', 'KUNDEN'])
    result.assignments[kind] = (await store.bindings(tx, kind)).map(b => [b.sourceId, b.targetId, b.historical, b.sourceOnly === true].join('|')).sort();
  const range = { dateFrom: from, dateTo: to, after: 0, limit: 5000 }, table = name => store.tables.find(t => t.name === name);
  for (const article of articles) result['rows of article ' + article] = (await store.articleRows(tx, article, range)).map(row => JSON.stringify(store.decode(table('Umsatz_Kasse_Details'), row).values));
  for (const customer of [...new Set(customers.flatMap(id => numberVariants(id).slice(0, 1)))]) result['receipts of customer ' + customer] = (await store.customerRows(tx, customer, range)).map(row => JSON.stringify(store.decode(table('Umsatz_KASSE'), row).values));
  // Complete documents: fields, references, used goods and the calculation.
  const heads = [...names.keys()].filter(id => id.startsWith('c' + store.tables.indexOf(table('Umsatz_KASSE')) + '-')).slice(0, details); result.receipts = {};
  for (const id of heads) {
    const receipt = await everything.receipt(id), children = await everything.children(id), lines = [];
    for (const child of children) { const d = await everything.detail(child); lines.push({ fields: d.fields, references: d.references, usedGoods: d.usedGoods, date: d.provenance.businessDate, parent: d.provenance.parentId === id }); }
    const head = await everything.detail(id); result.receipts[names.get(id)] = JSON.stringify({ receipt: { ...receipt, coverage: undefined, fingerprint: undefined }, head: { fields: head.fields, references: head.references }, lines });
  }
  return { result, names: names.size, heads: heads.length };
}
module.exports = { answers };
