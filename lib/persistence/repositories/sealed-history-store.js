'use strict';
// Orders, goods movements, stock, stocktakes, invoices and repairs read from the
// individually sealed records. Counterpart of access-history-store.js.
const C = require('../../data-import-contract');
const H = require('../../tradefoto-history-profiles');
const M = require('../../tradefoto-master-profiles');
const { IMPORT_HISTORY_STATEMENTS: S } = require('../statements/import-history');
const { IMPORT_MASTER_STATEMENTS: MS } = require('../statements/import-master-data');
const { DATA_IMPORT_STATEMENTS: DS } = require('../statements/data-import');
const T = require('../statements/trade-insights');
const { articleStock } = require('../statements/sales-article-workspace');
const { branchStock, articleBranchStock } = require('../statements/branch-article-stock');
const { ARTICLE_BRANCH_ORDER_STATEMENTS: O } = require('../statements/sales-article-branch-orders');
const { ACCESS_HISTORY_TABLES: TABLES } = require('../statements/access-history');
const { latestHistorySource, assertSnapshotVersion, historySelection, inLatestSource } = require('./history-snapshot-source');
const { historyPage } = require('./history-page');
const packets = require('./trade-history-prefetch');
const { createImportHistoryService } = require('./import-history');
const { prefetch } = require('../../sales-article-reader-batch');
const TRADE = 'tradefoto-trade', STOCK = 'ARTIKEL_FILIALEN';
const text = value => value === null || value === undefined ? '' : String(value);
const instanceOf = table => 'tradefoto-' + (TABLES[table]?.kind ?? C.fail('IMPORT_HISTORY_INTEGRITY'));
const grouped = rows => {
  const map = new Map();
  for (const row of rows) { const key = row.recordId + ':' + row.revision; if (!map.has(key)) map.set(key, []); map.get(key).push(row); }
  return map;
};
// Up to fourteen spellings of one article are bound as separate parameters.
const masterParameters = masters => Object.fromEntries(Array.from({ length: 14 }, (_, i) => ['master' + (i + 1), masters[i] || '']));
const ORDER_TABLES = ['BestellVerteilung', 'BESTELLDETAILS', 'BESTELLUNGEN'];
const narrowProfiles = new Map(ORDER_TABLES.map(table => {
  const profile = H.profileFor('trade', table), metadata = H.tableFor('trade', table), { fingerprint: _fingerprint, ...definition } = profile;
  return [table, C.defineDataImportProfile({ ...definition,
    fields: profile.fields.filter(field => metadata.columns.find(column => column.name === field.source)?.dataClass === 'internal_business'),
    dataClasses: ['internal_business'] })];
}));
const versionContext = (r, v) => ['history-version', r.scopeId, r.sourceInstance, r.source, r.sourceTable,
  r.id, r.identityHash, r.profileHash, v.revision, v.fileSha256, v.snapshotAt, v.importedBy,
  v.importedAt, v.runId, v.masterSourceInstance, v.businessDate, v.parentId, v.parentRevision];

function createSealedHistoryStore({ access, tx, protection, scopeId, ownerId, reads }) {
  const sources = new Map(), runs = new Map(), documents = new Map(), headers = new Map(), origin = new WeakMap();
  // A large report reads more packets than the transaction may remember. Its own
  // reader keeps every packet complete, so that no record is fetched on its own.
  const reader = () => ({ queryOne: (statement, parameters) => tx.queryOne(statement, parameters), queryAll: (statement, parameters) => tx.queryAll(statement, parameters) });
  const identity = (table, key) => H.historyIdentity(protection, { scopeId, sourceInstance: instanceOf(table) }, 'trade', table, key);
  const master = (table, key) => tx.queryOne(MS.find, { scopeId, identityHash: M.masterIdentity(protection, { scopeId, sourceInstance: TRADE }, table, [key]) });
  const authorize = request => ['history.read', 'history.scope', 'history.reference'].includes(request.action)
    && (!request.sourceInstance || request.sourceInstance === instanceOf(request.sourceTable)) && (!request.sourceTable || reads(request.sourceTable, null))
    && request.dataClasses.every(dataClass => reads(request.sourceTable, dataClass));
  // A packet holds everything already read for its records; opening them checks it.
  function remember(packet) { for (const record of packet.records.values()) origin.set(record, packet); return [...packet.records.values()]; }

  async function source(table) {
    if (!sources.has(table)) {
      const found = await latestHistorySource(tx, { scopeId, sourceInstance: instanceOf(table), table, protection });
      if (found) runs.set(found.id, found);
      sources.set(table, found || null);
    }
    return sources.get(table);
  }
  async function document(record) {
    if (!record) C.fail('IMPORT_HISTORY_NOT_FOUND', 404);
    const packet = origin.get(record) || null, snapshot = packet?.snapshot || null, revision = packet?.selectedRevisions?.get(record.id) ?? record.revision;
    const cacheKey = C.canonical([record.id, revision, snapshot]);
    if (documents.has(cacheKey)) return documents.get(cacheKey);
    const service = createImportHistoryService({ access, executor: tx, protection, prefetched: packet, getActor: () => ({ scopeId, ownerId }), authorize });
    const value = await service.detail(record.id, { revision, ...(snapshot ? { snapshot } : {}) }), v = value.provenance;
    let run = runs.get(v.runId);
    if (!run) {
      const version = packet?.versions?.get(record.id + ':' + revision) || await tx.queryOne(S.version, { recordId: record.id, revision });
      if (!version) C.fail('IMPORT_HISTORY_INTEGRITY');
      run = await tx.queryOne(DS.getRun, { scopeId, id: v.runId, ownerId: version.importedBy }); runs.set(v.runId, run);
    }
    // A verified publication can adopt a committed version while its producer
    // is still applying or reverting. The original run remains authenticated.
    const publishedMembership = !!snapshot && value.snapshot?.runId === snapshot;
    if (!run || !publishedMembership && !['applied', 'purged'].includes(run.status) && !(run.status === 'reverted' && v.restoredFromRevision)) C.fail('IMPORT_BESTELL_SOURCE_INCOMPLETE', 409);
    const expected = protection.digest(['run', C.VERSION, { scopeId: run.scopeId, ownerId: run.ownerId }, run.profileHash, run.manifest, run.attemptId]);
    if (expected !== run.id || run.manifest.sourceInstance !== v.sourceInstance || run.profileHash !== record.profileHash) C.fail('IMPORT_HISTORY_INTEGRITY');
    // Stock is shown exactly as in its published file.
    if (snapshot) assertSnapshotVersion(value, await source(record.sourceTable));
    documents.set(cacheKey, value); return value;
  }
  async function find(table, keys) {
    const identities = keys.map(key => identity(table, key)), missing = [...new Set(identities)].filter(id => !headers.has(id));
    for (let offset = 0; offset < missing.length; offset += 100) {
      const part = missing.slice(offset, offset + 100), packetReader = reader();
      const records = part.length === 1 ? [await tx.queryOne(S.find, { scopeId, identityHash: part[0] })] : await prefetch(packetReader, S.find, part.map(identityHash => ({ scopeId, identityHash })));
      records.forEach((record, i) => {
        if (record && (record.sourceInstance !== instanceOf(table) || record.sourceTable !== table || record.identityHash !== part[i])) C.fail('IMPORT_HISTORY_INTEGRITY');
        headers.set(part[i], record || null);
      });
      if (part.length > 1) { const packet = await packets.prefetchHistory({ tx: packetReader, records: records.filter(Boolean) }); if (packet) remember(packet); }
    }
    return identities.map(id => headers.get(id));
  }
  // Records chosen by a separate query, read in the revision it named.
  async function chosen(rows, snapshot = null) {
    const requests = rows.map(row => ({ recordId: row.id, revision: row.revision })), packetReader = reader();
    const records = await prefetch(packetReader, S.get, rows.map(row => ({ scopeId, id: row.id })));
    if (records.some((record, i) => !record || !snapshot && record.revision !== rows[i].revision)) C.fail('IMPORT_HISTORY_INTEGRITY');
    const versions = await prefetch(packetReader, S.version, requests), segments = await prefetch(packetReader, S.segments, requests), references = await prefetch(packetReader, S.references, requests);
    const named = values => new Map(requests.map((request, i) => [request.recordId + ':' + request.revision, values[i]]));
    return remember({ records: new Map(records.map(record => [record.id, record])), selectedRevisions: new Map(rows.map(row => [row.id, row.revision])), snapshot,
      versions: named(versions), segments: named(segments), references: named(references) });
  }
  // The same page rule selects the records and each part of their content.
  async function packetOf(statements, parameters, records = null) {
    const rows = {};
    for (const [name, statement] of Object.entries(statements)) rows[name] = await tx.queryAll(statement, parameters);
    return remember({ records: new Map((records || rows.records).map(record => [record.id, record])), versions: new Map(rows.versions.map(v => [v.recordId + ':' + v.revision, v])),
      segments: grouped(rows.segments), references: grouped(rows.references) });
  }
  const orderRecords = async (rows, { numbers, masters }) => {
    const records = await chosen(rows);
    for (const record of records) {
      const value = await document(record);
      if (!['BESTELLDETAILS', 'BestellVerteilung'].includes(value.table) || !numbers.includes(value.fields.EAN)
        || !value.references.some(ref => ref.role === 'article' && masters.includes(ref.recordId))) C.fail('IMPORT_HISTORY_INTEGRITY');
    }
    return records;
  };
  let orderRuns = null;
  async function verifiedOrderRuns() {
    if (orderRuns) return orderRuns;
    orderRuns = new Map();
    for (const table of ORDER_TABLES) {
      const profile = H.profileFor('trade', table);
      const found = await tx.queryAll(T.SOURCES, { scopeId, profileHash: profile.fingerprint, limit: 100 });
      for (const run of found.filter(run => ['applied', 'purged'].includes(run.status) && run.manifest.sourceInstance === instanceOf(table))) {
        const expected = protection.digest(['run', C.VERSION, { scopeId: run.scopeId, ownerId: run.ownerId }, profile.fingerprint, run.manifest, run.attemptId]);
        if (run.scopeId !== scopeId || run.id !== expected || !C.equal(run.profile, profile) || run.receivedCount !== run.manifest.expectedRows) C.fail('IMPORT_HISTORY_INTEGRITY');
        orderRuns.set(run.id, run);
      }
    }
    return orderRuns;
  }
  return Object.freeze({
    source, document, find,
    async state(table) {
      const hash = H.profileFor('trade', table).fingerprint, state = await tx.queryOne(T.ARTICLE_SOURCE_STATE, { scopeId, currentHash: hash, archiveHash: hash });
      return { pending: state.pending, imports: state.currentImports, revision: state.revision };
    },
    async pending(tables) {
      // The three hashes of this query are any profiles, not only goods movements.
      const hashes = tables.map(table => H.profileFor('trade', table).fingerprint);
      for (let i = 0; i < hashes.length; i += 3) {
        const [weHash, orderHash = weHash, basketHash = weHash] = hashes.slice(i, i + 3);
        if ((await tx.queryOne(T.MOVEMENT_STATE, { scopeId, weHash, orderHash, basketHash })).pending) return true;
      }
      return false;
    },
    async record(table, id) {
      const record = await tx.queryOne(S.get, { scopeId, id });
      return record && record.sourceInstance === instanceOf(table) && record.sourceTable === table ? record : null;
    },
    async page(table, { after = '', limit }) {
      const run = await source(table), snapshot = !run ? null : table === STOCK ? run.id : table === 'Inventur' ? run.manifest.fileSha256 : historySelection(run, 'trade', table);
      return remember(await historyPage(tx, { scopeId, sourceInstance: instanceOf(table), source: 'trade', sourceTable: table, after, limit, snapshot }));
    },
    movements: parameters => packetOf(T.MOVEMENTS, { scopeId, ...parameters }),
    articleMovements: ({ masters, afterDate, after, limit, dateFrom, dateTo }) => packetOf(T.MOVEMENT_ARTICLE,
      { scopeId, afterDate, afterId: after || '~', limit, dateFrom, dateTo, ...masterParameters(masters) }),
    movementDate: record => origin.get(record).versions.get(record.id + ':' + record.revision).businessDate,
    async stocktakeLines(head, { after = '', limit }) {
      return packetOf(T.STOCKTAKE_DETAILS, { scopeId, parentId: head.id, snapshot: (await source('Inventurdetails')).manifest.fileSha256, after, limit });
    },
    async invoiceLines(number, limit) {
      const parameters = { scopeId, lookupHash: protection.digest(['supplier-invoice-article', scopeId, number]), snapshot: (await source('Rechnungsdetails_A')).manifest.fileSha256, limit };
      return packetOf(T.INVOICE_DATA, parameters, await tx.queryAll(T.INVOICE_LINES, parameters));
    },
    async articleStock({ number, productId = null }, limit) {
      const run = await source(STOCK), record = await master('ARTIKEL_STAMM', number);
      return chosen(await tx.queryAll(articleStock, { scopeId, sourceInstance: TRADE, snapshot: run.id,
        articleHash: protection.digest(productId ? ['history-reference', scopeId, 'sales_article', productId] : ['unbound-stock']), masterRecordId: record?.id || '', limit }), run.id);
    },
    async branchStock({ locationId, branches, after = '', limit }) {
      const run = await source(STOCK), ids = [], found = new Map();
      for (const branch of branches) { const record = await master('FILIALEN', branch.sourceId); if (record) ids.push(record.id); }
      // Read bounded index batches, merge by the same stable history id used by
      // continuation cursors. This also supports more than 32 source branches.
      for (let offset = 0; offset < Math.max(1, ids.length); offset += 32) {
        const part = ids.slice(offset, offset + 32);
        for (const row of await tx.queryAll(branchStock, { scopeId, snapshot: run.id, locationHash: protection.digest(['history-reference', scopeId, 'location', locationId]), after, limit,
          ...Object.fromEntries(Array.from({ length: 32 }, (_, i) => ['master' + i, part[i] || ''])) })) found.set(row.id, row);
      }
      return chosen([...found.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).slice(0, limit), run.id);
    },
    // Whether this record is the only stock of its article in its branch.
    async onlyStock(record, fields) {
      const article = await master('ARTIKEL_STAMM', text(fields.EAN)), location = await master('FILIALEN', text(fields.FilialID));
      const rows = article && location ? await tx.queryAll(articleBranchStock, { scopeId, snapshot: (await source(STOCK)).id, articleMaster: article.id, locationMaster: location.id }) : [];
      return rows.length === 1 && rows[0].id === record.id;
    },
    async reportStock({ articles, branches, after = '', limit }) {
      const run = await source(STOCK), masters = [];
      for (const record of await prefetch(reader(), MS.find, branches.map(branch => ({ scopeId, identityHash: M.masterIdentity(protection, { scopeId, sourceInstance: TRADE }, 'FILIALEN', [branch.sourceId]) })))) if (record) masters.push(record.id);
      const locations = [...new Set(masters)];
      if (!locations.length) return [];
      // A published stock snapshot has an immutable source key (EAN, FilialID).
      // For a single branch, resolve at most one record per selected article and
      // read the exact published revision. Legacy ordinal keys still use references.
      if (access.getCapabilities().providerId === 'postgresql' && branches.length === 1 && H.usesSnapshotMembership(run.profile)) {
        const keys = [...new Set(articles.map(article => identity(STOCK, [article.number, branches[0].sourceId])))];
        const rows = await tx.queryAll(require('../postgresql/reporting/article-stock-selection').publishedReportStock.statement,
          { keys, articles: articles.map(article => article.masterId), location: locations[0], scopeId, snapshot: run.id });
        if (rows.length > keys.length) C.fail('IMPORT_HISTORY_INTEGRITY');
        return chosen(rows, run.id);
      }
      return chosen(await tx.queryAll(require('../../sales-article-report-statements').stockCandidates,
        { scopeId, snapshot: run.id, articles: articles.map(article => article.masterId), locations, after, limit }), run.id);
    },
    async articleOrders({ numbers, masters }, { after = '', limit }) {
      if (!masters.length) return [];
      return orderRecords(await tx.queryAll(O.page, { scopeId, after, limit, ...masterParameters(masters) }), { numbers, masters });
    },
    async orderCandidates({ masterId }, limit) {
      const rows = await tx.queryAll(O.candidates, { scopeId, articleMaster: masterId, limit });
      const records = await prefetch(reader(), S.get, rows.map(row => ({ scopeId, id: row.id })));
      if (records.some((record, i) => !record || record.revision !== rows[i].revision)) C.fail('IMPORT_HISTORY_INTEGRITY');
      return records;
    },
    // This reader authenticates one data class and its identity, not the complete
    // source row. Never use document() here: it decrypts customer segments too.
    async orderFields(records) {
      const known = await verifiedOrderRuns(), requests = records.map(record => ({ recordId: record.id, revision: record.revision })), segments = new Map();
      const versions = await prefetch(reader(), S.version, requests);
      for (let offset = 0; offset < requests.length; offset += C.LIMITS.batch) {
        const part = requests.slice(offset, offset + C.LIMITS.batch);
        for (const segment of await tx.queryAll(O.internalSegments, { requests: part })) {
          C.integer(segment.batchOrdinal, 1, part.length);
          const expected = part[segment.batchOrdinal - 1];
          if (segment.recordId !== expected.recordId || segment.revision !== expected.revision || segment.dataClass !== 'internal_business' || segments.has(segment.recordId)) C.fail('IMPORT_HISTORY_INTEGRITY');
          segments.set(segment.recordId, segment);
        }
      }
      return records.map((record, i) => {
        const version = versions[i], segment = segments.get(record.id), profile = narrowProfiles.get(record.sourceTable), original = profile && H.profileFor('trade', record.sourceTable);
        if (!profile || record.scopeId !== scopeId || record.source !== 'trade' || record.sourceInstance !== instanceOf(record.sourceTable) || record.profileHash !== original.fingerprint
          || !version || !segment || version.revision !== record.revision || version.masterSourceInstance !== TRADE) C.fail('IMPORT_HISTORY_INTEGRITY');
        const context = versionContext(record, version), meta = protection.open(version.payload, context);
        C.exact(meta, ['references', 'dependencyToken', 'dataHash', 'restoredFromRevision']);
        C.sha(meta.dependencyToken); C.sha(meta.dataHash);
        const values = protection.open(segment.payload, [...context, 'segment', 'internal_business']);
        C.exact(values, profile.fields.map(field => field.target));
        const normalized = C.normalizeDataImportRow(profile, Object.fromEntries(profile.fields.map(field => [field.source, values[field.target]])));
        if (!C.equal(normalized.data, values) || identity(record.sourceTable, normalized.key) !== record.identityHash) C.fail('IMPORT_HISTORY_INTEGRITY');
        const run = known.get(version.runId);
        // Very old, reverted or unfinished runs are not inferred from history.
        if (!run || run.profileHash !== record.profileHash || run.ownerId !== version.importedBy || run.manifest.fileSha256 !== version.fileSha256
          || run.manifest.snapshotAt !== version.snapshotAt) return null;
        return { record, fields: normalized.source, sourceAt: version.snapshotAt };
      });
    },
    async inLatestFile(record, value) {
      const run = await source(record.sourceTable);
      return inLatestSource(tx, protection, run, value);
    },
    // A line belongs to the exact revision of the document it was imported with.
    belongsTo: (line, head) => line.provenance.parentId === head.id && line.provenance.parentRevision === head.revision,
  });
}
module.exports = { createSealedHistoryStore };
