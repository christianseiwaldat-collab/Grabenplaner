'use strict';
const crypto = require('node:crypto');
const C = require('../../data-import-contract');
const H = require('../../tradefoto-history-profiles');
const { CASH_PUBLICATION_STATEMENTS: S } = require('../statements/cash-publications');
const { CASH_SNAPSHOT_STATEMENTS: SNAPSHOTS, CASH_SNAPSHOT_TABLES: TABLES } = require('../statements/cash-snapshots');
const { createCashSnapshotStore } = require('./cash-snapshots');
const { createCashPublicationPlan, CASH_REFERENCE_FIELDS: FIELDS } = require('./cash-publication-plan');
const { defineTradeFotoSalesPolicy } = require('../../tradefoto-sales-rules');
const { resolveCashSalesPolicy } = require('../../cash-source-policies');
const { CASH_PUBLICATION_BATCHES: BATCHES } = require('../statements/cash-publication-batches');
const { CASH_LOCATION_READS } = require('../statements/cash-location-reads');
const stateContext = r => ['cash-publication-state-v1', r.scopeId, r.revision];
const publicationContext = r => ['cash-publication-v1', r.id, r.scopeId, r.datasetId, r.ownerId, r.createdAt];
const bindingContext = r => ['cash-publication-binding-v1', r.publicationId, r.kind, Buffer.from(r.sourceKey).toString('hex'), r.targetId, r.historical];
const same = (a, b) => { if (!C.equal(a, b)) C.fail('IMPORT_HISTORY_INTEGRITY'); };
function createCashPublications({ access, protection, scopeId, policies = [], clock = () => new Date().toISOString() }) {
  C.id(scopeId);
  const batched=access.getCapabilities?.().providerId==='postgresql';
  const referenceKey = (kind, value) => rules.referenceKey(kind, value);
  async function state(tx) {
    const row = await tx.queryOne(S.state, { scopeId });
    if (!row) return { row: { scopeId, revision: 0 }, data: { active: null, previous: null, events: [] } };
    const data = protection.open(row.payload, stateContext(row));
    C.exact(data, ['active', 'previous', 'events']);
    if (data.active) C.sha(data.active); if (data.previous) C.sha(data.previous);
    if (!Array.isArray(data.events)) C.fail('IMPORT_HISTORY_INTEGRITY');
    return { row, data };
  }
  async function candidate(tx, id, ownerId) {
    const reader = createCashSnapshotStore({ access, protection, actor: { scopeId, ownerId } }).reader;
    const dataset = await reader.load(tx, id);
    if (!dataset.data.complete || dataset.data.status !== 'ready' || dataset.data.tables.some(t => !t.verified || !t.complete || t.verifiedRows !== t.expectedRows || t.sourceHash !== t.verifiedHash)) C.fail('IMPORT_SOURCE_INCOMPLETE', 409);
    // Sealed verification evidence binds the transactionally maintained counts
    // and generations. Legacy verified datasets use the migration's generation
    // zero; a later source mutation cannot become a new trusted baseline.
    const inventory = await tx.queryAll(SNAPSHOTS.inventory, { datasetSlot: dataset.row.slot });
    same(inventory.length, TABLES.length);
    dataset.data.tables.forEach((table, index) => same(inventory[index], {
      tableIndex: index, rowCount: table.expectedRows, generation: table.verifiedGeneration ?? 0,
    }));
    return { reader, dataset };
  }
  async function load(tx, id) {
    C.sha(id); const row = await tx.queryOne(S.publication, { id, scopeId });
    if (!row) C.fail('IMPORT_HISTORY_NOT_FOUND', 404);
    const data = protection.open(row.payload, publicationContext(row));
    const result = await candidate(tx, row.datasetId, row.ownerId);
    same(data.fileSha256, result.dataset.data.fileSha256);
    same(data.sourceEvidence, C.fingerprint(result.dataset.data.tables.map(t => [t.name, t.expectedRows, t.sourceHash])));
    same(await tx.queryOne(S.bindingInventory, { publicationId: id }), { rowCount: data.bindingCount, generation: data.bindingGeneration ?? 0 });
    const policy = defineTradeFotoSalesPolicy(data.policy);
    same(policy.fingerprint, data.policyFingerprint);
    return { row, data, policy: resolveCashSalesPolicy(policy), ...result };
  }
  async function references(tx, dataset, reader, kind, after = '', limit = 100) {
    if (!Object.hasOwn(FIELDS, kind)) C.fail('IMPORT_MASTER_KIND_INVALID');
    C.integer(limit, 1, 1000); if (after) C.sha(after);
    const records = await tx.queryAll(S.references[kind], { datasetSlot: dataset.row.slot, after: after ? Buffer.from(after, 'hex') : Buffer.alloc(0), limit: limit + 1 });
    const selected=records.slice(0,limit),prefetched=new Map();
    if(batched)for(const index of new Set(selected.map(r=>r.tableIndex))){
      const wanted=[...new Set(selected.filter(r=>r.tableIndex===index).map(r=>r.sourceRow))];
      if(!TABLES[index])C.fail('IMPORT_HISTORY_INTEGRITY');
      const found=await tx.queryAll(BATCHES.rows[index],{datasetSlot:dataset.row.slot,rows:wanted});
      if(found.length!==wanted.length)C.fail('IMPORT_HISTORY_INTEGRITY');
      for(const row of found){
        const key=index+':'+row.sourceRow;
        if(row.datasetSlot!==dataset.row.slot||!wanted.includes(row.sourceRow)||prefetched.has(key))C.fail('IMPORT_HISTORY_INTEGRITY');
        prefetched.set(key,row);
      }
    }
    const items = [], seen = new Set();
    for (const record of selected) {
      const key = Buffer.from(record.sourceKey).toString('hex'); if (seen.has(key)) continue; seen.add(key);
      const table = TABLES[record.tableIndex], row = batched?prefetched.get(record.tableIndex+':'+record.sourceRow):await tx.queryOne(table.statements.row, { datasetSlot: dataset.row.slot, sourceRow: record.sourceRow });
      if (!row) C.fail('IMPORT_HISTORY_INTEGRITY');
      const decoded = reader.decode(dataset, table, row);
      const ref = H.historyReferenceRequests('cash', table.name, decoded.normalized.data).find(r => r.table === kind && r.key && referenceKey(kind, r.key[0]).equals(Buffer.from(record.sourceKey)));
      if (!ref || !Buffer.from(row[FIELDS[kind]]).equals(Buffer.from(record.sourceKey))) C.fail('IMPORT_HISTORY_INTEGRITY');
      items.push({ sourceId: ref.key[0], key });
    }
    return { items, next: records.length > limit ? Buffer.from(records[limit - 1].sourceKey).toString('hex') : null };
  }
  async function allReferences(tx, dataset, reader, kind) {
    const result = new Map(); let after = '';
    do { const page = await references(tx, dataset, reader, kind, after, 1000); for (const r of page.items) result.set(r.sourceId, r.key); after = page.next; } while (after);
    if (kind === 'FILIALEN') {
      // NULL is only a search candidate. Authenticate the original primary
      // location so a genuinely missing number never becomes branch 0.
      outer: for (const [index, table] of TABLES.entries()) {
        const field = ['Filialid', 'Filiale', 'FilialId'].find(name => table.columns.some(c => c.name === name));
        if (!field) continue;
        let cursor = 0;
        for (;;) {
          const rows = await tx.queryAll(CASH_LOCATION_READS.nullRows[index], { datasetSlot: dataset.row.slot, after: cursor, limit: 200 });
          for (const row of rows) if (reader.decode(dataset, table, row).normalized.source[field] === '0') {
            result.set('0', referenceKey('FILIALEN', '0').toString('hex')); break outer;
          }
          if (rows.length < 200) break;
          cursor = rows.at(-1).sourceRow;
        }
      }
    }
    return result;
  }
  async function verifiedBindings(tx, publication, kind) {
    const records = await tx.queryAll(S.bindings, { publicationId: publication.row.id, kind, limit: 10001 });
    same(records.length, publication.data.bindingCounts[kind]);
    return records.map(row => {
      const data = protection.open(row.payload, bindingContext(row));
      same([data.kind, data.sourceKey, data.targetId, data.historical], [kind, Buffer.from(row.sourceKey).toString('hex'), row.targetId, row.historical]);
      same(Buffer.from(referenceKey(kind, data.sourceId)).toString('hex'), data.sourceKey);
      return data;
    });
  }
  const rules = createCashPublicationPlan({ access, protection, scopeId, policies });
  const source = (tx, dataset, reader) => kind => allReferences(tx, dataset, reader, kind);
  async function previousOf(tx, current) {
    const publication = current.data.active ? await load(tx, current.data.active) : null;
    return publication && { data: publication.data, bindings: kind => verifiedBindings(tx, publication, kind) };
  }
  async function mappingSetup(tx, dataset, reader, current, projection, automatic = false) {
    return rules.mappingSetup(tx, { keys: source(tx, dataset, reader), previous: await previousOf(tx, current), projection, automatic });
  }
  async function plan(tx, actor, input, projection, sessionSignature) {
    C.exact(input, ['sourceId', 'expectedRevision', 'mappings', 'resolveArticles', 'label', 'policyId']);
    C.sha(input.sourceId); C.integer(input.expectedRevision, 0, Number.MAX_SAFE_INTEGER); C.text(input.label, 160); C.id(input.policyId);
    if (typeof input.resolveArticles !== 'boolean' || !Array.isArray(input.mappings) || input.mappings.length > 10000) C.fail('IMPORT_COMPOSITION_INVALID');
    const current = await state(tx); if (current.row.revision !== input.expectedRevision) C.fail('IMPORT_REVISION_CONFLICT', 409);
    const { reader, dataset } = await candidate(tx, input.sourceId, actor.ownerId);
    const { data, bindings } = await rules.plan(tx, { actor, dataset, keys: source(tx, dataset, reader), input, projection });
    const planHash = protection.digest(['cash-activation-plan-v1', actor, sessionSignature, current, input.sourceId, data, bindings]);
    return { current, dataset, data, bindings, planHash };
  }
  async function writeState(tx, previous, data) {
    const revision = previous.row.revision + 1, row = { scopeId, revision, payload: protection.seal(data, stateContext({ scopeId, revision })) };
    const result = revision === 1 ? await tx.execute(S.insertState, row) : await tx.execute(S.updateState, { ...row, revision: previous.row.revision });
    if (result.rowsAffected !== 1) C.fail('IMPORT_REVISION_CONFLICT', 409);
    return revision;
  }
  async function activatePlan(tx, actor, sourceId, p, startedAt) {
    const row = { id: crypto.randomBytes(32).toString('hex'), scopeId, datasetId: sourceId, ownerId: actor.ownerId, createdAt: C.utc(clock()) };
    await tx.execute(S.insertPublication, { ...row, payload: protection.seal(p.data, publicationContext(row)) });
    let batch=[];
    for (const binding of p.bindings) {
      const b = { publicationId: row.id, kind: binding.kind, sourceKey: Buffer.from(binding.sourceKey, 'hex'), targetId: binding.targetId, historical: binding.historical };
      const value={...b,payload:protection.seal(binding,bindingContext(b))};
      if(!batched)await tx.execute(S.insertBinding,value);
      else{
        batch.push({...value,sourceKey:value.sourceKey.toString('hex')});
        if(batch.length===200||binding===p.bindings.at(-1)){
          if((await tx.execute(BATCHES.bindings,{rows:batch})).rowsAffected!==batch.length)C.fail('IMPORT_HISTORY_INTEGRITY');
          batch=[];
        }
      }
    }
    const data = { active: row.id, previous: p.current.data.active, events: [...p.current.data.events,
      { action: 'activate', from: p.current.data.active, to: row.id, actor: actor.ownerId, sourceId, startedAt, at: C.utc(clock()) }] };
    const revision = await writeState(tx, p.current, data);
    return { revision, active: row.id, previous: data.previous, label: p.data.label };
  }
  async function importCompletion(tx, current, actor, sourceId) {
    C.sha(sourceId);
    const readPublication = async id => {
      C.sha(id);
      const row = await tx.queryOne(S.publication, { id, scopeId });
      if (row?.ownerId !== actor.ownerId) return null;
      protection.open(row.payload, publicationContext(row));
      return row;
    };
    const events = current.data.events.filter(event => event.action === 'activate' && event.actor === actor.ownerId);
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index];
      const datasetId = event.sourceId || (await readPublication(event.to))?.datasetId;
      if (datasetId !== sourceId) continue;
      const previous = event.from ? await readPublication(event.from) : null;
      // The publication referenced by "from" may have been reactivated by a rollback.
      const previousEvent = previous ? events.slice(0, index).findLast(entry => entry.to === previous.id) : null;
      return { startedAt: event.startedAt || null, finishedAt: event.at, active: current.data.active === event.to,
        previous: previousEvent && previous.datasetId !== sourceId
          ? { sourceId: previous.datasetId, startedAt: previousEvent.startedAt || null, finishedAt: previousEvent.at } : null };
    }
    return null;
  }
  return Object.freeze({ state, load, candidate, references, referenceKey, mappingSetup, importCompletion,
    async automaticRequest(tx, actor, sourceId, projection, expectedRevision) {
      C.integer(expectedRevision, 0, Number.MAX_SAFE_INTEGER);
      const current = await state(tx);
      if (current.row.revision !== expectedRevision) C.fail('IMPORT_REVISION_CONFLICT', 409);
      const { dataset, reader } = await candidate(tx, sourceId, actor.ownerId);
      return { sourceId, expectedRevision, ...await rules.automaticRequest(tx, { dataset, keys: source(tx, dataset, reader),
        previous: await previousOf(tx, current), projection }) };
    },
    async verifyFilterBindings(tx, publication, kind) {
      return verifiedBindings(tx, publication, kind);
    },
    async active(tx) { const current = await state(tx); return current.data.active ? load(tx, current.data.active) : null; },
    plan,
    async activate(tx, actor, input, projection, signature, expectedPlan) {
      const startedAt = C.utc(clock());
      C.sha(expectedPlan); const p = await plan(tx, actor, input, projection, signature);
      if (p.planHash !== expectedPlan) C.fail('IMPORT_PREVIEW_CHANGED', 409);
      return activatePlan(tx, actor, input.sourceId, p, startedAt);
    },
    async apply(tx, actor, input, projection, signature) {
      // The automatic plan is created and consumed in this same serializable
      // transaction. No browser-supplied plan or stale cached target is reused.
      const startedAt = C.utc(clock());
      const p=await plan(tx,actor,input,projection,signature);
      return activatePlan(tx,actor,input.sourceId,p,startedAt);
    },
    async rollback(tx, actor, expectedRevision, expectedPlan, signature, execute = false) {
      C.integer(expectedRevision, 1, Number.MAX_SAFE_INTEGER); const current = await state(tx);
      if (current.row.revision !== expectedRevision) C.fail('IMPORT_REVISION_CONFLICT', 409);
      if (!current.data.active || !current.data.previous) C.fail('IMPORT_UNDO_UNAVAILABLE', 409);
      const active = await load(tx, current.data.active), previous = await load(tx, current.data.previous);
      if (active.data.createdBy !== actor.ownerId) C.fail('IMPORT_FORBIDDEN', 403);
      const planHash = protection.digest(['cash-rollback-plan-v1', actor, signature, current]);
      if (!execute) return { planHash, revision: current.row.revision, label: previous.data.label };
      if (expectedPlan !== planHash) C.fail('IMPORT_PREVIEW_CHANGED', 409);
      const data = { active: current.data.previous, previous: current.data.active,
        events: [...current.data.events, { action: 'rollback', from: current.data.active, to: current.data.previous, actor: actor.ownerId, at: C.utc(clock()) }] };
      return { revision: await writeState(tx, current, data), active: data.active, previous: data.previous, label: previous.data.label };
    },
    async reference(tx, publicationId, kind, key) {
      if (key === null || key === undefined || key === '' || (key === '0' && kind !== 'FILIALEN')) return { status: 'unassigned', targetId: null };
      const row = await tx.queryOne(S.binding, { publicationId, kind, sourceKey: referenceKey(kind, key) });
      if (!row) return { status: 'unassigned', targetId: null };
      const data = protection.open(row.payload, bindingContext(row));
      same([data.kind, data.sourceId, data.sourceKey, data.targetId, data.historical], [kind, String(key), Buffer.from(row.sourceKey).toString('hex'), row.targetId, row.historical]);
      return { status: row.historical ? 'historical_mapping' : 'linked', targetId: row.targetId };
    },
  });
}
module.exports = { createCashPublications, CASH_REFERENCE_FIELDS: FIELDS };
