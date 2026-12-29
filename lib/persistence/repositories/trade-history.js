'use strict';
// Every reader of orders, goods movements, stock, stocktakes, invoices and
// repairs starts here. A table is read from the plain Access tables as soon as
// a file of its kind was taken over there; until then the sealed records stay.
const { ACCESS_HISTORY_TABLES: TABLES } = require('../statements/access-history');
const { createSealedHistoryStore } = require('./sealed-history-store');
const { createAccessHistoryStore, isAccessId } = require('./access-history-store');
const { plainLoads } = require('./access-masters');

// Changes with every takeover and every undo of a plain file.
async function historyRevision(access, tx) {
  return [...(await plainLoads(access, tx)).values()].map(state => [state.kind, state.load, state.revision]);
}
// reads(table, dataClass) decides what the caller may see: null asks for the
// table itself, a missing table for referenced customers or articles.
function createTradeHistory({ access, tx, protection, scopeId, ownerId, reads }) {
  const sealed = createSealedHistoryStore({ access, tx, protection, scopeId, ownerId, reads });
  let started = null;
  const stores = () => started ||= plainLoads(access, tx).then(loads => ({ loads, plain: createAccessHistoryStore({ tx, loads, reads }) }));
  const of = async table => {
    const { loads, plain } = await stores(); if (!loads.has(TABLES[table]?.kind)) return sealed;
    // The first plain file may hold no usable stock. The former picture stays.
    return table !== 'ARTIKEL_FILIALEN' || await plain.holds(table) ? plain : sealed;
  };
  const holding = async record => record && isAccessId(record.id) ? (await stores()).plain : sealed;
  const forward = (table, name) => async (...parameters) => (await of(table))[name](...parameters);
  const store = {
    source: async table => (await of(table)).source(table),
    state: async table => (await of(table)).state(table),
    // Nothing is shown from sources whose takeover has not finished.
    async pending(...tables) {
      const waiting = []; for (const table of tables) if (await of(table) === sealed) waiting.push(table);
      return waiting.length > 0 && sealed.pending(waiting);
    },
    document: async record => (await holding(record)).document(record),
    record: async (table, id) => { const target = await of(table); return (target === sealed) === isAccessId(id) ? null : target.record(table, id); },
    page: async (table, options) => (await of(table)).page(table, options),
    find: async (table, keys) => (await of(table)).find(table, keys),
    async prefetch(requests) {
      const keys = new Map();
      for (const { table, key } of requests) { if (!keys.has(table)) keys.set(table, []); keys.get(table).push(key); }
      for (const [table, wanted] of keys) await store.find(table, wanted);
    },
    async byKey(table, key) { const [record] = await store.find(table, [key]); return record ? store.document(record) : null; },
    movements: forward('WE', 'movements'), articleMovements: forward('WE', 'articleMovements'),
    movementDate: async record => (await holding(record)).movementDate(record),
    stocktakeLines: forward('Inventurdetails', 'stocktakeLines'), invoiceLines: forward('Rechnungsdetails_A', 'invoiceLines'),
    articleStock: forward('ARTIKEL_FILIALEN', 'articleStock'), branchStock: forward('ARTIKEL_FILIALEN', 'branchStock'),
    onlyStock: forward('ARTIKEL_FILIALEN', 'onlyStock'), reportStock: forward('ARTIKEL_FILIALEN', 'reportStock'),
    articleOrders: forward('BESTELLDETAILS', 'articleOrders'), orderCandidates: forward('BESTELLDETAILS', 'orderCandidates'), orderFields: forward('BESTELLDETAILS', 'orderFields'),
    inLatestFile: async (record, value) => (await holding(record)).inLatestFile(record, value),
    // Name of the same document in the sealed records. Entries saved by staff before the change still carry it.
    formerId: async (value, key) => isAccessId(value.id) ? (await sealed.find(value.table, [key]))[0]?.id ?? null : value.id,
    belongsTo: async (line, head) => (await holding(line)).belongsTo(line, head),
  };
  return Object.freeze(store);
}
module.exports = { createTradeHistory, historyRevision };
