'use strict';
const C = require('./data-import-contract');
const D = require('./tradefoto-bestell/decimal');
const { supplyState } = require('./tradefoto-bestell/purchasing');
const { projectionFor } = require('./tradefoto-bestell/access');
const { IMPORT_MASTER_STATEMENTS: M } = require('./persistence/statements/import-master-data');
const { createTradeHistory } = require('./persistence/repositories/trade-history');
const LIMIT = 400, ITEM_LIMIT = 20;
const key = value => value === null || value === undefined ? '' : String(value);
const branchKey = value => key(value).replace(/^0+(?=\d)/u, '');
const initial = state => ({ state, items: [], sourceAt: null, truncated: false, matched: null });

async function loadSalesArticleBranchOrders({ access, tx, protection, article, scopeId, masterRecordId, rows, session, deferDetails = false }) {
  const projection = projectionFor(session);
  const result = rows.map(row => ({ ...row, ordered: null, orders: initial('restricted') }));
  if (!projection.purchasing) return result;
  // This explicit capability covers both mapped and unmapped branches. The
  // authenticated stock quantity already belongs to the selected article;
  // resolving each branch cannot narrow this caller's initial quantity view.
  // Restricted scopes still take the complete authenticated mapping path below.
  // No permission or decrypted data is cached across requests.
  if (deferDetails && projection.company && projection.unassigned) {
    return rows.map(row => ({...row, ordered:row.ambiguous ? null : row.ordered,
      orders:initial(masterRecordId ? 'deferred' : 'unavailable')}));
  }
  const readMaster = require('./persistence/repositories/import-master-data').createImportMasterReferenceReader({ protection, authorize: () => true });
  const publications = require('./persistence/repositories/cash-sources').createCashSources({ access, protection, scopeId });
  let publication;
  const resolve = require('./persistence/repositories/trade-location-reader').createTradeLocationResolver({
    readMaster: id => readMaster(tx, { scopeId, ownerId: String(session.employeeNumber), sourceInstance: 'tradefoto-trade' }, 'FILIALEN', [id]),
    readCash: async id => { publication ||= publications.active(tx); const active = await publication;
      return active ? publications.reference(tx, active.row.id, 'FILIALEN', id) : null; },
    readTarget: id => tx.queryOne(M.location, { id }),
  });
  const visible = new Map();
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index], location = await resolve(row.id);
    if (!(location ? projection.company || projection.locationIds.includes(location) : projection.company && projection.unassigned)) continue;
    result[index].ordered = row.ambiguous ? null : row.ordered;
    result[index].orders = initial('unavailable');
    visible.set(branchKey(row.id), result[index]);
  }
  if (!visible.size || !masterRecordId) return result;
  // The initial article view needs the authenticated quantity, not every
  // historical purchase document. Keep the same branch authorization above;
  // detailed provenance is authenticated when its disclosure is opened.
  if (deferDetails) {
    for (const row of visible.values()) row.orders = initial('deferred');
    return result;
  }

  // The fixed article-reference index bounds all work. Historical unchanged
  // rows retain earlier provenance; filtering them by the newest file loses
  // real assignments. These are explicitly last recorded assignments instead.
  const history = createTradeHistory({ access, tx, protection, scopeId, ownerId: String(session.employeeNumber),
    reads: (_table, dataClass) => dataClass === null || dataClass === 'internal_business' });
  const candidates = await history.orderCandidates({ number: article.sourceArticleKey, masterId: masterRecordId }, LIMIT + 1);
  const truncated = candidates.length > LIMIT;
  const available = new Set();
  for (const table of ['BestellVerteilung', 'BESTELLDETAILS', 'BESTELLUNGEN']) if (await history.source(table)) available.add(table);
  if (!available.has('BESTELLDETAILS') || !available.has('BESTELLUNGEN')) return result;
  const documents = new Map();
  let incomplete = false;
  async function readRecords(records) {
    const missing = [...new Map(records.filter(record => record && !documents.has(record.id)).map(record => [record.id, record])).values()];
    const values = missing.length ? await history.orderFields(missing) : [];
    missing.forEach((record, i) => { if (!values[i]) incomplete = true; documents.set(record.id, values[i]); });
  }
  const records = candidates.slice(0, LIMIT);
  await readRecords(records);
  const selected = records.map(record => documents.get(record.id)).filter(Boolean);
  if (selected.some(value => value.fields.EAN !== article.sourceArticleKey)) C.fail('IMPORT_HISTORY_INTEGRITY');
  async function parents(table, values) {
    const keys = [...new Set(values.map(key).filter(Boolean))], found = await history.find(table, keys.map(value => [value]));
    if (found.some(record => !record)) incomplete = true;
    await readRecords(found);
    return new Map(keys.map((value, index) => [value, found[index] ? documents.get(found[index].id) : null]));
  }
  const distributions = selected.filter(value => value.record.sourceTable === 'BestellVerteilung');
  const details = await parents('BESTELLDETAILS', distributions.map(value => value.fields.BestellId));
  for (const value of selected.filter(value => value.record.sourceTable === 'BESTELLDETAILS')) details.set(key(value.fields.BestellId), value);
  const heads = await parents('BESTELLUNGEN', [...details.values()].filter(Boolean).map(value => value.fields.BestellNr));
  const allocated = new Set(distributions.map(value => key(value.fields.BestellId))), contributions = new Map();
  const problem = row => { if (row) row.orders.state = 'review'; };
  for (const row of visible.values()) row.orders = { ...initial('recorded'), truncated, state: truncated || incomplete ? 'review' : 'recorded' };
  function add(row, value, detail, head, ordered, delivered) {
    if (!row) return;
    if (!detail || !head || detail.fields.EAN !== article.sourceArticleKey || key(detail.fields.BestellNr) !== key(head.fields.BestellNr)
      || value.fields.EAN !== article.sourceArticleKey || key(value.fields.BestellNr) !== key(head.fields.BestellNr)) { problem(row); return; }
    if (head.fields.erledigt === true) return;
    const supply = supplyState(ordered, delivered);
    if (['quantity_fulfilled', 'zero_order'].includes(supply.state)) return;
    const valid = head.fields.erledigt === false && ['partial_quantity', 'undelivered_quantity'].includes(supply.state);
    if (!valid) problem(row);
    const sourceAt = [value.sourceAt, detail.sourceAt, head.sourceAt].sort()[0];
    const itemKey = row.id + ':' + key(head.fields.BestellNr), previous = contributions.get(itemKey);
    contributions.set(itemKey, { row, number: key(head.fields.BestellNr), sourceAt: previous && previous.sourceAt < sourceAt ? previous.sourceAt : sourceAt,
      state: valid && (!previous || previous.state === 'recorded') ? 'recorded' : 'review',
      remaining: valid && (!previous || previous.remaining !== null) ? D.add(previous?.remaining || '0', supply.remaining) : null });
  }
  for (const value of distributions) {
    const detail = details.get(key(value.fields.BestellId)), head = detail && heads.get(key(detail.fields.BestellNr));
    add(visible.get(branchKey(value.fields.FilialID)), value, detail, head, value.fields.Menge, value.fields.GelMenge);
  }
  for (const detail of details.values()) {
    if (!detail || allocated.has(key(detail.fields.BestellId))) continue;
    const head = heads.get(key(detail.fields.BestellNr)), row = head && visible.get(branchKey(head.fields.LFilialID));
    // A bounded cut or absent allocation import cannot establish absence of a
    // distribution. Never substitute the delivery branch for missing demand.
    if (truncated || incomplete || !available.has('BestellVerteilung') || detail.fields.Verteiler !== false) { problem(row); continue; }
    add(row, detail, detail, head, detail.fields.BMenge, detail.fields.gMenge);
  }
  for (const { row, ...item } of contributions.values()) row.orders.items.push(item);
  for (const row of visible.values()) {
    const orders = row.orders;
    orders.items.sort((a, b) => b.sourceAt.localeCompare(a.sourceAt) || a.number.localeCompare(b.number, 'de', { numeric: true }));
    orders.sourceAt = orders.items.length ? orders.items.map(item => item.sourceAt).sort()[0] : null;
    if (orders.items.length > ITEM_LIMIT) { orders.items = orders.items.slice(0, ITEM_LIMIT); orders.truncated = true; orders.state = 'review'; }
    if (row.ordered !== null && orders.state === 'recorded') {
      orders.matched = D.compare(row.ordered, orders.items.reduce((sum, item) => D.add(sum, item.remaining), '0')) === 0;
      if (!orders.matched) orders.state = 'review';
    }
  }
  return result;
}
module.exports = { loadSalesArticleBranchOrders, LIMIT, ITEM_LIMIT };
