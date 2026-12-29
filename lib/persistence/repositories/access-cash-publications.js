'use strict';
// Which cash file GP shows, and how its numbers belong to GP branches, staff,
// articles and customers. The counterpart of cash-publications for the plain
// Access tables; both use the same assignment rules (cash-publication-plan).
const C = require('../../data-import-contract');
const { ACCESS_CASH_STATEMENTS: S, ACCESS_CASH_TABLES: TABLES } = require('../statements/access-cash');
const { ACCESS_LOAD_STATEMENTS: L } = require('../statements/access-loads');
const { activeLoad, readLoad, activateLoad, rollbackLoad } = require('./access-loads');
const { createAccessCashStore, accessCashReference } = require('./access-cash-store');
const { createCashPublicationPlan } = require('./cash-publication-plan');
const { defineTradeFotoSalesPolicy } = require('../../tradefoto-sales-rules');
const { resolveCashSalesPolicy } = require('../../cash-source-policies');
const KIND = 'cash', BATCH = 5000;

function createAccessCashPublications({ access, protection, scopeId, policies = [], clock = () => new Date().toISOString() }) {
  C.id(scopeId);
  // One takeover of one load. The same number can be loaded again after an undo.
  const publicationId = row => C.fingerprint(['access-cash', scopeId, row.load, row.fileSha256, row.createdAt]);
  const dataset = row => ({ row: { id: publicationId(row), slot: row.load, scopeId, ownerId: row.ownerId, revision: 1, createdAt: row.createdAt },
    data: { fileSha256: row.fileSha256, complete: true, status: row.status === 'held' ? 'needs_review' : 'ready',
      tables: TABLES.map(t => ({ name: t.name, expectedRows: row.info.tables[t.name].expected, sourceHash: row.fileSha256,
        verifiedRows: row.info.tables[t.name].expected - row.info.tables[t.name].findings })) } });
  function open(row) {
    const data = row.info.publication;
    if (!data) C.fail('IMPORT_HISTORY_INTEGRITY');
    const policy = defineTradeFotoSalesPolicy(data.policy);
    if (policy.fingerprint !== data.policyFingerprint) C.fail('IMPORT_HISTORY_INTEGRITY');
    const publication = { row: { id: publicationId(row), scopeId, datasetId: publicationId(row), ownerId: data.createdBy, createdAt: row.activatedAt || row.createdAt,
      payload: C.canonical(data) }, data: { ...data, fileSha256: row.fileSha256 }, policy: resolveCashSalesPolicy(policy), dataset: dataset(row) };
    publication.createStore = () => createAccessCashStore({ publication });
    return publication;
  }
  const byId = new Map();
  async function read(tx, load) {
    const publication = open(await readLoad(tx, KIND, load)); byId.set(publication.row.id, load); return publication;
  }
  async function state(tx) {
    const active = await activeLoad(tx, KIND);
    if (!active) return null;
    const id = async load => load ? publicationId(await readLoad(tx, KIND, load)) : null;
    return { row: { scopeId, revision: active.revision }, load: active.load, data: { active: await id(active.load), previous: await id(active.previous), events: [] } };
  }
  async function active(tx) { const current = await activeLoad(tx, KIND); return current ? read(tx, current.load) : null; }
  const loadOf = id => byId.get(id) ?? C.fail('IMPORT_HISTORY_NOT_FOUND', 404);
  const sources = async (tx, data, kind) => new Map((await tx.queryAll(S.sources[kind], { load: data.row.slot })).map(({ sourceId }) => [sourceId, sourceId]));
  const bindings = async (tx, publication, kind) => (await tx.queryAll(S.bindings, { load: publication.dataset.row.slot, kind }))
    .map(({ sourceOnly, ...binding }) => ({ ...binding, kind, sourceKey: binding.sourceId, ...(sourceOnly ? { sourceOnly: true } : {}) }));
  const plan = createCashPublicationPlan({ access, protection, scopeId, policies });

  return Object.freeze({ state, active, owns: id => byId.has(id),
    load: (tx, id) => read(tx, loadOf(id)),
    reference: (tx, id, kind, value) => accessCashReference(tx, loadOf(id), kind, value),
    verifyFilterBindings: bindings,
    async references(tx, data, _reader, kind) { return { items: [...(await sources(tx, data, kind)).keys()].map(sourceId => ({ sourceId, key: sourceId })), next: null }; },
    // Assigns every number of a loaded file by the rules of the former import
    // and makes the file visible, all in the transaction of the caller.
    async apply(tx, actor, load, projection, { approved = false, before = null } = {}) {
      const row = await readLoad(tx, KIND, load), current = await activeLoad(tx, KIND), candidate = dataset(row);
      const publication = current ? await read(tx, current.load) : null, keys = kind => sources(tx, candidate, kind);
      const previous = publication ? { data: publication.data, bindings: kind => bindings(tx, publication, kind) } : before;
      const input = await plan.automaticRequest(tx, { dataset: candidate, keys, previous, projection });
      const { data, bindings: assigned } = await plan.plan(tx, { actor, dataset: candidate, keys, input, projection });
      await tx.execute(S.clearBindings, { load });
      for (let i = 0; i < assigned.length; i += BATCH) {
        const rows = assigned.slice(i, i + BATCH).map(b => ({ kind: b.kind, sourceId: b.sourceId, targetId: b.targetId, historical: b.historical, sourceOnly: b.sourceOnly === true }));
        if ((await tx.execute(S.insertBindings, { load, rows })).rowsAffected !== rows.length) C.fail('IMPORT_HISTORY_INTEGRITY');
      }
      const { fileSha256, bindingGeneration, ...stored } = data;
      await tx.execute(L.publication, { kind: KIND, load, publication: stored });
      const result = await activateLoad(tx, { kind: KIND, load, approved, at: clock() });
      return { ...result, label: data.label, bindings: data.bindingCounts };
    },
    rollback: tx => rollbackLoad(tx, { kind: KIND }),
  });
}
module.exports = { createAccessCashPublications };
