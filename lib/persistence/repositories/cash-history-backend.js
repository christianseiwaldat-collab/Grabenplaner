'use strict';
const C = require('../../data-import-contract');
const H = require('../../tradefoto-history-profiles');
const { CASH_PUBLICATION_STATEMENTS: S } = require('../statements/cash-publications');
const { CASH_SNAPSHOT_TABLES: TABLES } = require('../statements/cash-snapshots');
const { defineTradeFotoReceiptCoverage, reconcileTradeFotoReceipt } = require('../../tradefoto-sales-rules');
const { ONLINE_LOCATION, isOnlineSource } = require('../../sales-report-locations');
const { CASH_LOCATION_READS } = require('../statements/cash-location-reads');
const { unpackLines } = require('../../tradefoto-used-goods');
// This adapter reads immutable compact rows directly. It writes no generic
// history, undo copies, or duplicated customer/receipt payloads.
function createCashHistoryBackend({ publication, publications, scopeId, prefetchRows = null, customerReferenceReader = null }) {
  const { row: pub, data, dataset, reader, policy } = publication;
  const verifiedFilters = new Map();
  async function filterBindings(tx, kind) {
    if (!verifiedFilters.has(kind)) verifiedFilters.set(kind, await publications.verifyFilterBindings(tx, publication, kind));
    return verifiedFilters.get(kind);
  }
  let markedLines = null;
  const usedGoodsLine = row => (markedLines ??= unpackLines(dataset.data.usedGoods)).has(row.sourceRow);
  const rowId = (table, ordinal) => 'c' + TABLES.indexOf(table) + '-' + pub.id + '-' + String(ordinal).padStart(10, '0');
  function parseId(id, table) {
    const prefix = 'c' + TABLES.indexOf(table) + '-' + pub.id + '-';
    if (!id.startsWith(prefix) || !/^\d{10}$/.test(id.slice(prefix.length))) C.fail('IMPORT_HISTORY_CURSOR');
    return C.integer(Number(id.slice(prefix.length)), 1, C.LIMITS.rows);
  }
  async function decoded(tx, table, sourceRow) {
    const row = await tx.queryOne(table.statements.row, { datasetSlot: dataset.row.slot, sourceRow });
    if (!row) C.fail('IMPORT_HISTORY_INTEGRITY');
    return { row, ...reader.decode(dataset, table, row) };
  }
  return Object.freeze({
    source: { id: 'compact-cash', scopeId, sourceInstance: 'tradefoto-cash', label: data.label,
      locations: data.locations, snapshots: [{ id: data.fileSha256, label: data.label }],
      coverageLabel: 'Historischer Kassenstand · bereitgestellt am ' + dataset.row.createdAt.slice(0, 10), coverageRevision: pub.id },
    policy,
    async reportReceiptIssueCandidates(tx, p, onCandidate) {
      await filterBindings(tx, 'FILIALEN');
      const table = TABLES.find(t => t.name === 'Umsatz_KASSE');
      let afterDate = '9999-12-31', afterRow = C.LIMITS.rows + 1;
      for (;;) {
        const rows = await tx.queryAll(require('../../sales-report-receipt-issues').statement,
          { datasetSlot: dataset.row.slot, dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate, afterRow, limit: 201 });
        for (const row of rows) {
          const entry = await decoded(tx, table, row.sourceRow), source = entry.normalized.source;
          if (entry.row.businessDate !== row.businessDate) C.fail('IMPORT_HISTORY_INTEGRITY');
          const ref = await publications.reference(tx, pub.id, 'FILIALEN', source.Filialid);
          const locationId = p.locationIds.includes(ONLINE_LOCATION.id) && isOnlineSource(source.Filialid)
            ? ONLINE_LOCATION.id : ref.targetId;
          if (locationId && p.locationIds.includes(locationId)) await onCandidate({
            id: rowId(table, row.sourceRow), businessDate: row.businessDate, locationId });
        }
        if (rows.length < 201) break;
        afterDate = rows.at(-1).businessDate; afterRow = rows.at(-1).sourceRow;
      }
    },
    async searchArticle(tx, p) {
      await filterBindings(tx, 'FILIALEN');
      const table = TABLES.find(t => t.name === 'Umsatz_Kasse_Details'), zero = await publications.reference(tx, pub.id, 'FILIALEN', '0');
      const parameters = { publicationId: pub.id, datasetSlot: dataset.row.slot,
        articleKey: publications.referenceKey('ARTIKEL_STAMM', p.articleNumber),
        locationId: p.unassigned ? null : p.locationId, unassigned: !!p.unassigned,
        includeZero: !!zero.targetId && zero.targetId === p.locationId,
        dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate,
        afterRow: p.afterId === '~' ? C.LIMITS.rows + 1 : parseId(p.afterId, table), limit: p.limit };
      const result = [];
      for (;;) {
        const rows = await tx.queryAll(require('../../sales-article-sales-statements').searchArticle, parameters);
        for (const row of rows) {
          // NULL is also used for branch zero. Authenticate the source value
          // before distinguishing a mapped warehouse from missing assignments.
          if (row.locationKey === null) {
            const entry = await decoded(tx, table, row.sourceRow), source = entry.normalized.source;
            if (source.EAN !== p.articleNumber || entry.row.businessDate !== row.businessDate) C.fail('IMPORT_HISTORY_INTEGRITY');
            const mapped = source.Filialid === '0' && zero.targetId;
            if (p.unassigned ? mapped : !mapped || zero.targetId !== p.locationId) continue;
          }
          result.push(row);
        }
        if (result.length >= p.limit || rows.length < p.limit) break;
        parameters.afterDate = rows.at(-1).businessDate; parameters.afterRow = rows.at(-1).sourceRow;
      }
      const heads=TABLES.find(t=>t.name==='Umsatz_KASSE');
      return result.slice(0,p.limit).map(r => ({ id: rowId(table,r.sourceRow),businessDate: r.businessDate,parentId:rowId(heads,r.parentRow) }));
    },
    async searchReportOnline(tx, p) {
      const table = TABLES.find(t => t.name === 'Umsatz_Kasse_Details'), result = [];
      for (const sourceId of ONLINE_LOCATION.sourceIds) {
        const rows = await tx.queryAll(S.reportSourceSearch, { datasetSlot: dataset.row.slot,
          locationKey: sourceId === '0' ? null : publications.referenceKey('FILIALEN', sourceId),
          dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate,
          afterRow: p.afterId === '~' ? C.LIMITS.rows + 1 : parseId(p.afterId, table), limit: p.limit });
        result.push(...rows.map(r => ({ id: rowId(table, r.sourceRow), businessDate: r.businessDate, onlineCandidate: true })));
      }
      return result;
    },
    async isReportOnline(tx, id) {
      const table = TABLES.find(t => t.name === 'Umsatz_Kasse_Details');
      return isOnlineSource((await decoded(tx, table, parseId(id, table))).normalized.source.Filialid);
    },
    async reportSellerOptions(tx) {
      await publications.verifyFilterBindings(tx, publication, 'MITARBEITER');
      const bindings = await tx.queryAll(S.bindings, { publicationId: pub.id, kind: 'MITARBEITER', limit: 10001 });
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
      const bindings = await filterBindings(tx, 'KUNDEN');
      const explicit = bindings.filter(binding => binding.targetId === customerId);
      const master = customerReferenceReader ? await customerReferenceReader(tx, customerId) : null;
      const candidate = master && ['linked', 'historical_mapping'].includes(master.status) && master.targetId === customerId
        && typeof master.sourceId === 'string' && master.sourceId !== '' && master.sourceId !== '0';
      const existing = candidate ? await publications.reference(tx, pub.id, 'KUNDEN', master.sourceId) : null;
      const conflict = existing?.targetId && existing.targetId !== customerId;
      const confirmed = candidate && !conflict;
      return {
        targetId: customerId, sourceId: confirmed ? master.sourceId : null,
        customerKey: confirmed ? publications.referenceKey('KUNDEN', master.sourceId) : null,
        revisionFingerprint: master?.revisionFingerprint || null,
        status: confirmed ? master.status : explicit.length ? explicit.some(binding => !binding.historical) ? 'linked' : 'historical_mapping' : conflict ? 'unlinked' : master?.status || 'unlinked',
        method: confirmed ? 'master' : explicit.length ? 'publication' : null,
      };
    },
    async search(tx, p) {
      for (const kind of ['FILIALEN', ...(p.sellerId ? ['MITARBEITER'] : []), ...(p.customerId ? ['KUNDEN'] : [])]) {
        await filterBindings(tx, kind);
      }
      const table = TABLES.find(t => t.name === p.sourceTable);
      if (!table || !S.search[table.name]) C.fail('IMPORT_HISTORY_KIND');
      if (p.snapshot && p.snapshot !== data.fileSha256) C.fail('IMPORT_HISTORY_SNAPSHOT_UNKNOWN');
      const zero = await publications.reference(tx, pub.id, 'FILIALEN', '0');
      const parameters = { publicationId: pub.id, datasetSlot: dataset.row.slot,
        dateFrom: p.dateFrom, dateTo: p.dateTo, afterDate: p.afterDate, afterRow: p.afterId === '~' ? C.LIMITS.rows + 1 : parseId(p.afterId, table),
        locationId: p.locationId === 'unassigned' ? null : p.locationId, unassigned: p.unassigned,
        sellerId: p.sellerId || null, sellerMode: p.sellerMode, sellerRole: p.sellerRole, customerId: p.customerId || null, limit: p.limit };
      if (p.customerId) {
        if (table.name !== 'Umsatz_Kasse_Details' || p.customerAssignment?.targetId !== p.customerId) C.fail('IMPORT_COMPOSITION_INVALID');
        parameters.customerKey = p.customerAssignment.customerKey;
      }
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
            const value = (await decoded(tx, table, candidate.sourceRow)).normalized.source[field];
            if ((value === '0') !== p.unassigned) selected.push(candidate);
          }
          if (selected.length >= p.limit || candidates.length < p.limit) break;
          cursor.afterDate = candidates.at(-1).businessDate; cursor.afterRow = candidates.at(-1).sourceRow;
        }
        rows.push(...selected);
        rows.sort((a, b) => b.businessDate.localeCompare(a.businessDate) || b.sourceRow - a.sourceRow);
        rows.splice(p.limit);
      }
      return rows.map(r => ({ id: rowId(table, r.sourceRow), businessDate: r.businessDate }));
    },
    service(tx, authorize, { customerAssignment = null } = {}) {
      const cache = new Map(), referenceCache = new Map(), bindingCache = new Map(), childrenCache = new Map();
      async function loadId(id) {
        if (cache.has(id)) return cache.get(id);
        const table = TABLES[Number(id?.[1])];
        if (!table || !/^c\d-/.test(id)) C.fail('IMPORT_HISTORY_NOT_FOUND', 404);
        const entry = { table, ...await decoded(tx, table, parseId(id, table)) };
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
            let binding = await publications.reference(tx, pub.id, r.table, value);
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
          const rows = await tx.queryAll(table.statements.children, { datasetSlot: dataset.row.slot, parentRow: head.row.sourceRow, limit: 1001 });
          if (rows.length > 1000) C.fail('IMPORT_SALES_LINES_LIMIT');
          const entries = rows.map(row => {
            const id = rowId(table, row.sourceRow);
            if (!cache.has(id)) cache.set(id, { table, row, ...reader.decode(dataset, table, row) });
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
          const rows = await prefetchRows(tx, 'heads', dataset.row.slot, ordinals, 20);
          for (const row of rows) cache.set(rowId(heads,row.sourceRow), {table:heads,row,...reader.decode(dataset,heads,row)});
          if(!Array.isArray(childrenIds)||childrenIds.some(id=>!ids.includes(id)))C.fail('IMPORT_COMPOSITION_INVALID');
          const childOrdinals=childrenIds.map(id=>parseId(id,heads));if(!childOrdinals.length)return;
          const details = TABLES.find(t => t.name === 'Umsatz_Kasse_Details');
          const children = await prefetchRows(tx, 'children', dataset.row.slot, childOrdinals, 2001);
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
              const id=rowId(details,row.sourceRow),entry={table:details,row,...reader.decode(dataset,details,row)};
              cache.set(id,entry);return entry;
            }));
          }
      }
      return Object.freeze({
        ...(prefetchRows ? { prefetch, async prefetchDocuments(ids) {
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
            ...(parent && usedGoodsLine(entry.row) ? { usedGoods: true } : {}),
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
