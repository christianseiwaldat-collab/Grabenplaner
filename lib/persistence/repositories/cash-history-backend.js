'use strict';
const C = require('../../data-import-contract');
const H = require('../../tradefoto-history-profiles');
const { defineTradeFotoReceiptCoverage, reconcileTradeFotoReceipt } = require('../../tradefoto-sales-rules');
const { ONLINE_LOCATION, isOnlineSource } = require('../../sales-report-locations');
const { createCompactCashStore } = require('./cash-compact-store');
// This adapter reads immutable compact rows directly. It writes no generic
// history, undo copies, or duplicated customer/receipt payloads.
const SEARCHABLE = new Set(['Umsatz_Kasse_Details', 'Tagesbericht', 'KassenJournal_Details', 'Umsatz_KASSE']);
function createCashHistoryBackend({ publication, publications, scopeId, prefetchRows = null, customerReferenceReader = null }) {
  const { row: pub, data, dataset, policy } = publication;
  const store = publication.createStore ? publication.createStore() : createCompactCashStore({ publication, publications, prefetchRows });
  const { rowId, parseId } = store, TABLES = store.tables;
  const HEADS = TABLES.find(t => t.name === 'Umsatz_KASSE'), LINES = TABLES.find(t => t.name === 'Umsatz_Kasse_Details');
  const position = (table, afterId) => afterId === '~' ? store.maximum + 1 : parseId(afterId, table);
  return Object.freeze({
    source: { id: 'compact-cash', scopeId, sourceInstance: 'tradefoto-cash', label: data.label,
      locations: data.locations, snapshots: [{ id: data.fileSha256, label: data.label }],
      coverageLabel: 'Historischer Kassenstand · bereitgestellt am ' + dataset.row.createdAt.slice(0, 10), coverageRevision: pub.id },
    policy, store,
    async reportReceiptIssueCandidates(tx, p, onCandidate) {
      await store.bindings(tx, 'FILIALEN');
      let afterDate = '9999-12-31', afterRow = store.maximum + 1;
      for (;;) {
        const rows = await store.issues(tx, { dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate, afterRow, limit: 201 });
        for (const row of rows) {
          const entry = await store.row(tx, HEADS, row.sourceRow), source = entry.normalized.source;
          if (entry.row.businessDate !== row.businessDate) C.fail('IMPORT_HISTORY_INTEGRITY');
          const ref = await store.reference(tx, 'FILIALEN', source.Filialid);
          const locationId = p.locationIds.includes(ONLINE_LOCATION.id) && isOnlineSource(source.Filialid)
            ? ONLINE_LOCATION.id : ref.targetId;
          if (locationId && p.locationIds.includes(locationId)) await onCandidate({
            id: rowId(HEADS, row.sourceRow), businessDate: row.businessDate, locationId });
        }
        if (rows.length < 201) break;
        afterDate = rows.at(-1).businessDate; afterRow = rows.at(-1).sourceRow;
      }
    },
    async searchArticle(tx, p) {
      const rows = await store.searchArticle(tx, { ...p, afterRow: position(LINES, p.afterId) });
      return rows.map(r => ({ id: rowId(LINES, r.sourceRow), businessDate: r.businessDate, parentId: rowId(HEADS, r.parentRow) }));
    },
    async searchReportOnline(tx, p) {
      const result = [];
      for (const sourceId of ONLINE_LOCATION.sourceIds) {
        const rows = await store.online(tx, sourceId, { dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate,
          afterRow: position(LINES, p.afterId), limit: p.limit });
        result.push(...rows.map(r => ({ id: rowId(LINES, r.sourceRow), businessDate: r.businessDate, onlineCandidate: true })));
      }
      return result;
    },
    async isReportOnline(tx, id) {
      return isOnlineSource((await store.row(tx, LINES, parseId(id, LINES))).normalized.source.Filialid);
    },
    async reportSellerOptions(tx) {
      const bindings = await store.bindings(tx, 'MITARBEITER');
      return [...new Set(bindings.map(b => b.targetId))].sort((a, b) => a.localeCompare(b, 'de-AT', { numeric: true }))
        .map(id => ({ id, label: `MA ${id}` }));
    },
    async epoch(tx) {
      const current = await publications.state(tx);
      if (current.data.active !== pub.id) C.fail('IMPORT_HISTORY_RESULTS_CHANGED', 409);
      const fresh = await publications.load(tx, pub.id);
      if (fresh.dataset.row.revision !== dataset.row.revision || fresh.row.payload !== pub.payload) C.fail('IMPORT_HISTORY_RESULTS_CHANGED', 409);
      return [pub.id, current.row.revision, dataset.row.revision, policy.fingerprint, C.fingerprint(pub.payload)];
    },
    async customerAssignment(tx, customerId) {
      C.id(customerId);
      const bindings = await store.bindings(tx, 'KUNDEN');
      const explicit = bindings.filter(binding => binding.targetId === customerId);
      const master = customerReferenceReader ? await customerReferenceReader(tx, customerId) : null;
      const candidate = master && ['linked', 'historical_mapping'].includes(master.status) && master.targetId === customerId
        && typeof master.sourceId === 'string' && master.sourceId !== '' && master.sourceId !== '0';
      const existing = candidate ? await store.reference(tx, 'KUNDEN', master.sourceId) : null;
      const conflict = existing?.targetId && existing.targetId !== customerId;
      const confirmed = candidate && !conflict;
      return {
        targetId: customerId, sourceId: confirmed ? master.sourceId : null,
        customerKey: confirmed ? store.customerKey(master.sourceId) : null,
        revisionFingerprint: master?.revisionFingerprint || null,
        status: confirmed ? master.status : explicit.length ? explicit.some(binding => !binding.historical) ? 'linked' : 'historical_mapping' : conflict ? 'unlinked' : master?.status || 'unlinked',
        method: confirmed ? 'master' : explicit.length ? 'publication' : null,
      };
    },
    async search(tx, p) {
      const table = TABLES.find(t => t.name === p.sourceTable);
      if (!table || !SEARCHABLE.has(table.name)) C.fail('IMPORT_HISTORY_KIND');
      if (p.snapshot && p.snapshot !== data.fileSha256) C.fail('IMPORT_HISTORY_SNAPSHOT_UNKNOWN');
      if (p.customerId && (table !== LINES || p.customerAssignment?.targetId !== p.customerId)) C.fail('IMPORT_COMPOSITION_INVALID');
      const rows = await store.search(tx, table, { dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate, afterRow: position(table, p.afterId),
        locationId: p.locationId === 'unassigned' ? null : p.locationId, unassigned: p.unassigned,
        sellerId: p.sellerId || null, sellerMode: p.sellerMode, sellerRole: p.sellerRole,
        customerId: p.customerId || null, customerKey: p.customerId ? p.customerAssignment.customerKey : null, limit: p.limit });
      return rows.map(r => ({ id: rowId(table, r.sourceRow), businessDate: r.businessDate }));
    },
    service(tx, authorize, { customerAssignment = null } = {}) {
      const cache = new Map(), referenceCache = new Map(), bindingCache = new Map(), childrenCache = new Map();
      async function loadId(id) {
        if (cache.has(id)) return cache.get(id);
        const table = TABLES[Number(id?.[1])];
        if (!table || !/^c\d-/.test(id)) C.fail('IMPORT_HISTORY_NOT_FOUND', 404);
        const entry = { table, ...await store.row(tx, table, parseId(id, table)) };
        cache.set(id, entry); return entry;
      }
      const allowed = async (table, action, dataClasses = [], extra = {}) => await authorize({ scopeId, source: 'cash', sourceInstance: 'tradefoto-cash', sourceTable: table.name, action, dataClasses, ...extra });
      async function references(entry) {
        if (referenceCache.has(entry)) return referenceCache.get(entry);
        const requests = H.historyReferenceRequests('cash', entry.table.name, entry.normalized.data);
        if (entry.table.name === 'Umsatz_Kasse_Details') {
          const table = TABLES.find(t => t.name === 'Umsatz_KASSE'), parent = await loadId(rowId(table, entry.row.parentRow));
          requests.push(...H.historyReferenceRequests('cash', table.name, parent.normalized.data).filter(r => ['header_seller', 'customer'].includes(r.role)));
        }
        const kinds = { FILIALEN: 'location', MITARBEITER: 'employee', ARTIKEL_STAMM: 'sales_article', KUNDEN: 'crm_customer' };
        const refs = [];
        for (const r of requests) {
          const value = r.key?.[0] ?? null, key = C.canonical([r.table, value]);
          if (!bindingCache.has(key)) {
            let binding = await store.reference(tx, r.table, value);
            // The original sealed cash key must exactly match the authenticated
            // master identity used by the indexed search. Explicit cash links
            // always take precedence, including a link to a different customer.
            if (r.table === 'KUNDEN' && !binding.targetId && customerAssignment?.customerKey
              && value === customerAssignment.sourceId) binding = { status: customerAssignment.status, targetId: customerAssignment.targetId };
            bindingCache.set(key, binding);
          }
          refs.push({ role: r.role, dataClass: r.dataClass, targetKind: kinds[r.table], ...bindingCache.get(key) });
        }
        referenceCache.set(entry, refs);
        return refs;
      }
      async function childEntries(head) {
        if (!childrenCache.has(head)) {
          const table = TABLES.find(t => t.name === 'Umsatz_Kasse_Details');
          const rows = await store.children(tx, head.row.sourceRow, 1001);
          if (rows.length > 1000) C.fail('IMPORT_SALES_LINES_LIMIT');
          const entries = rows.map(row => {
            const id = rowId(table, row.sourceRow);
            if (!cache.has(id)) cache.set(id, { table, row, ...store.decode(table, row) });
            return cache.get(id);
          });
          childrenCache.set(head, entries);
        }
        return childrenCache.get(head);
      }
      async function scope(entry, refs) {
        if (!await allowed(entry.table, 'history.scope', [], { locations: refs.filter(r => r.targetKind === 'location'), sourceLocationId: entry.normalized.source.Filialid })) C.fail('IMPORT_FORBIDDEN', 403);
      }
      async function prefetch(ids, childrenIds=ids) {
          // Only this transaction owns these caches. Authorization still runs
          // through detail/children/receipt before any value leaves the service.
          const heads = TABLES.find(t => t.name === 'Umsatz_KASSE');
          if (!Array.isArray(ids) || ids.length > 20) C.fail('IMPORT_COMPOSITION_INVALID');
          const ordinals = ids.map(id => parseId(id, heads));
          if (!ordinals.length) return;
          const rows = await store.prefetch(tx, 'heads', ordinals, 20);
          for (const row of rows) cache.set(rowId(heads,row.sourceRow), {table:heads,row,...store.decode(heads,row)});
          if(!Array.isArray(childrenIds)||childrenIds.some(id=>!ids.includes(id)))C.fail('IMPORT_COMPOSITION_INVALID');
          const childOrdinals=childrenIds.map(id=>parseId(id,heads));if(!childOrdinals.length)return;
          const details = TABLES.find(t => t.name === 'Umsatz_Kasse_Details');
          const children = await store.prefetch(tx, 'children', childOrdinals, 2001);
          // A bounded partial preload is never mistaken for complete coverage.
          // Oversized batches use the existing per-receipt bound and validation.
          if (children.length >= 2001) return;
          const grouped = new Map(childOrdinals.map(n => [n,[]]));
          for (const row of children) {
            if (!grouped.has(row.parentRow)) C.fail('IMPORT_HISTORY_INTEGRITY');
            grouped.get(row.parentRow).push(row);
          }
          for (const [ordinal, values] of grouped) {
            if(values.length > 1000) continue;
            const head=cache.get(rowId(heads,ordinal));if(!head)continue;
            childrenCache.set(head,values.map(row=>{
              const id=rowId(details,row.sourceRow),entry={table:details,row,...store.decode(details,row)};
              cache.set(id,entry);return entry;
            }));
          }
      }
      return Object.freeze({
        ...(store.canPrefetch ? { prefetch, async prefetchDocuments(ids) {
          if (!Array.isArray(ids) || ids.length > 20) C.fail('IMPORT_COMPOSITION_INVALID');
          // Export selections may also contain daily/journal documents. Only
          // receipt heads use these two qualified batch statements; all other
          // IDs still pass through the normal scoped detail validation below.
          const heads = TABLES.find(t => t.name === 'Umsatz_KASSE');
          const prefix = 'c' + TABLES.indexOf(heads) + '-' + pub.id + '-';
          await prefetch(ids.filter(id => typeof id === 'string' && id.startsWith(prefix)));
        } } : {}),
        async children(id) {
          const head = await loadId(id);
          if (head.table.name !== 'Umsatz_KASSE' || !await allowed(head.table, 'history.reconcile')) C.fail('IMPORT_FORBIDDEN', 403);
          await scope(head, await references(head));
          return (await childEntries(head)).map(entry => rowId(entry.table, entry.row.sourceRow));
        },
        async detail(id) {
          const entry = await loadId(id), refs = await references(entry); await scope(entry, refs);
          const fields = {}, safeRefs = [], grants = new Map();
          async function grant(kind) { if (!grants.has(kind)) grants.set(kind, await allowed(entry.table, 'history.read', [kind])); return grants.get(kind); }
          for (const column of entry.table.columns) if (await grant(column.dataClass)) fields[column.name] = entry.normalized.source[column.name];
          for (const ref of refs) if (await grant(ref.dataClass) && await allowed(entry.table, 'history.reference', [ref.dataClass], { targetKind: ref.targetKind, targetId: ref.targetId })) safeRefs.push(ref);
          const parent = entry.table.name === 'Umsatz_Kasse_Details' ? TABLES.find(t => t.name === 'Umsatz_KASSE') : null;
          return { id, revision: 1, table: entry.table.name, fields, references: safeRefs,
            ...(parent && store.usedGoods(entry.row) ? { usedGoods: true } : {}),
            provenance: { businessDate: entry.row.businessDate, fileSha256: data.fileSha256, importedAt: dataset.row.createdAt,
              snapshotAt: dataset.row.createdAt, parentId: parent ? rowId(parent, entry.row.parentRow) : null } };
        },
        async receipt(id) {
          const head = await loadId(id);
          if (head.table.name !== 'Umsatz_KASSE' || !await allowed(head.table, 'history.reconcile')) C.fail('IMPORT_FORBIDDEN', 403);
          await scope(head, await references(head));
          const table = TABLES.find(t => t.name === 'Umsatz_Kasse_Details');
          const lines = (await childEntries(head)).map(entry => ({ source: entry.normalized.source, parentRevision: 1 }));
          const state = dataset.data.tables.find(t => t.name === table.name);
          const coverage = defineTradeFotoReceiptCoverage({ scopeId, sourceInstance: 'tradefoto-cash', fileSha256: data.fileSha256,
            schemaSha256: table.profile.schemaSha256, evidenceSha256: data.sourceEvidence,
            expectedSourceRows: state.expectedRows, verifiedSourceRows: state.verifiedRows, head: head.normalized.source, lines: lines.map(l => l.source) });
          return reconcileTradeFotoReceipt({ head: head.normalized.source, lines, headRevision: 1, snapshotDate: dataset.row.createdAt.slice(0, 10),
            policy, coverage, scopeId, sourceInstance: 'tradefoto-cash' });
        },
      });
    },
  });
}
module.exports = { createCashHistoryBackend };
