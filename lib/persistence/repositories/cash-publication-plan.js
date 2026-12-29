'use strict';
// Rules that assign the numbers of a cash file to GP branches, staff, articles
// and customers. The caller supplies the numbers of its file (`keys`) and the
// assignments in use so far (`previous`), whatever form it stores them in.
const C = require('../../data-import-contract');
const { IMPORT_MASTER_STATEMENTS: M } = require('../statements/import-master-data');
const { TRADEFOTO_ARTICLE_SOURCE_SYSTEM } = require('../../tradefoto-article-source-profile');
const { defineTradeFotoSalesPolicy } = require('../../tradefoto-sales-rules');
const { CASH_PUBLICATION_BATCHES: BATCHES } = require('../statements/cash-publication-batches');
const FIELDS = Object.freeze({ FILIALEN: 'locationKey', MITARBEITER: 'sellerKey', ARTIKEL_STAMM: 'articleKey', KUNDEN: 'customerKey' });
function createCashPublicationPlan({ access, protection, scopeId, policies = [] }) {
  const batched=access.getCapabilities?.().providerId==='postgresql';
  const referenceKey = (kind, value) => Buffer.from(protection.digest(['cash-compact-v1', 'source-reference', scopeId, FIELDS[kind], String(value)]), 'hex');
  const sourceLocation = sourceId => ({ id: 'cash-location-' + referenceKey('FILIALEN', sourceId).toString('hex'),
    label: `${sourceId} · ${{ '0': 'Zentrallager', '00': 'Zentrallager', '70': 'Onlineshop', '90': 'Onlineshop 2' }[sourceId] || 'Kassenfiliale'}`, active: true });
  async function mappingSetup(tx, { keys, previous, projection, automatic = false }) {
    const targets = [], mappings = [], locations = [];
    let omitted = 0;
    const canLocate = projection.tables.some(t => t.table === 'FILIALEN' && t.write);
    if (canLocate) {
      let after = '';
      do {
        const page = await tx.queryAll(M.locationTargets, { query: '', after, limit: 1000 });
        targets.push(...page); after = page.length === 1000 ? page.at(-1).id : '';
        if (targets.length > 10000) C.fail('IMPORT_COMPOSITION_INVALID');
      } while (after);
    }
    // Only reuse sealed, still valid bindings for categories the current user
    // may manage. Article bindings are resolved against the current catalog by
    // the existing resolveArticles option during preview.
    for (const kind of ['FILIALEN', 'MITARBEITER', 'KUNDEN']) {
      const old = previous ? await previous.bindings(kind) : [];
      if (!projection.tables.some(t => t.table === kind && t.write)) {
        if (automatic && (kind === 'FILIALEN' || old.length)) C.fail('IMPORT_FORBIDDEN', 403);
        continue;
      }
      if (kind !== 'FILIALEN' && !old.length) continue;
      const references = await keys(kind), prior = new Map(old.map(m => [m.sourceId, m]));
      const numeric = value => /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : null, sourceNumbers = new Map();
      if (kind === 'FILIALEN') for (const sourceId of references.keys()) {
        const key = numeric(sourceId); sourceNumbers.set(key, (sourceNumbers.get(key) || 0) + 1);
      }
      for (const sourceId of references.keys()) {
        const binding = prior.get(sourceId);
        const target = binding ? kind === 'FILIALEN' ? binding.sourceOnly ? sourceLocation(sourceId) : targets.find(t => t.id === binding.targetId)
          : await tx.queryOne(kind === 'MITARBEITER' ? M.employee : M.crmGet, { id: binding.targetId }) : null;
        const reusable = target && (target.active !== false || binding.historical || automatic);
        if (binding && !reusable) omitted++;
        if (automatic && binding && !reusable) C.fail('IMPORT_MAPPING_TARGET_MISSING', 409);
        if (kind === 'FILIALEN') {
          // Exact IDs first, then unambiguous padding-only matches. Whole cash
          // imports also retain inactive locations as historical assignments.
          const exact = targets.find(t => (automatic || t.active) && t.id === sourceId);
          const matches = exact ? [exact] : targets.filter(t => (automatic || t.active) && numeric(sourceId) !== null && sourceNumbers.get(numeric(sourceId)) === 1 && numeric(t.id) === numeric(sourceId));
          let suggested = reusable ? target : !binding && matches.length === 1 ? matches[0] : null;
          const sourceOnly = !!(reusable && binding.sourceOnly || automatic && !suggested);
          if (sourceOnly) {
            suggested = sourceLocation(sourceId);
            if (!targets.some(t => t.id === suggested.id)) targets.push(suggested);
          }
          locations.push({ sourceId, targetId: suggested?.id || '', historical: !!(reusable && binding.historical || automatic && suggested?.active === false),
            ...(sourceOnly ? { sourceOnly: true } : {}),
            match: reusable ? 'previous' : suggested ? 'same_id' : null });
        } else if (reusable) mappings.push({ kind, sourceId, targetId: target.id, historical: binding.historical || automatic && target.active === false });
      }
    }
    locations.sort((a, b) => a.sourceId.localeCompare(b.sourceId, 'de', { numeric: true }) || a.sourceId.localeCompare(b.sourceId));
    return { locations, targets, mappings, omitted };
  }
  async function plan(tx, { actor, dataset, keys, input, projection }) {
    const selectedPolicy = policies.find(p => p.id === input.policyId && (p.appliesTo === 'matching_cash_schema' || p.fileSha256 === dataset.data.fileSha256));
    if (!selectedPolicy) C.fail('IMPORT_SALES_POLICY_UNTRUSTED');
    const definition = { ...selectedPolicy.policy, scopeId, sourceInstance: 'tradefoto-cash' };
    const policy = defineTradeFotoSalesPolicy(definition);
    const requested = input.mappings.map(m => {
      C.exact(m, ['kind', 'sourceId', 'targetId', 'historical', 'sourceOnly']);
      if (!Object.hasOwn(FIELDS, m.kind) || !projection.tables.some(t => t.table === m.kind && t.write)) C.fail('IMPORT_FORBIDDEN', 403);
      C.text(m.sourceId, 255); C.id(m.targetId); if ((m.sourceId === '0' && m.kind !== 'FILIALEN') || typeof m.historical !== 'boolean') C.fail('IMPORT_MAPPING_SOURCE_UNAVAILABLE', 409);
      if (m.sourceOnly !== undefined && (m.sourceOnly !== true || m.kind !== 'FILIALEN' || m.targetId !== sourceLocation(m.sourceId).id)) C.fail('IMPORT_MAPPING_TARGET_MISSING', 409);
      return { ...m };
    });
    const sources = new Map(), bindings = [], locations = [], unique = new Set();
    const explicitArticles = new Set(requested.filter(m => m.kind === 'ARTIKEL_STAMM').map(m => m.sourceId));
    if (input.resolveArticles && !projection.tables.some(t => t.table === 'ARTIKEL_STAMM' && t.write)) C.fail('IMPORT_FORBIDDEN', 403);
    for (const kind of new Set([...requested.map(m => m.kind), ...(input.resolveArticles ? ['ARTIKEL_STAMM'] : [])])) sources.set(kind, await keys(kind));
    const articleTargets=new Map();
    if(batched){
      const keys=[...new Set(input.resolveArticles?[...sources.get('ARTIKEL_STAMM').keys()]:requested.filter(m=>m.kind==='ARTIKEL_STAMM').map(m=>m.sourceId))];
      for(let offset=0;offset<keys.length;offset+=1000){
        const chunk=keys.slice(offset,offset+1000);
        for(const row of await tx.queryAll(BATCHES.articles,{sourceSystem:TRADEFOTO_ARTICLE_SOURCE_SYSTEM,keys:chunk})){
          const {sourceArticleKey,...target}=row;
          if(!chunk.includes(sourceArticleKey)||articleTargets.has(sourceArticleKey))C.fail('IMPORT_HISTORY_INTEGRITY');
          articleTargets.set(sourceArticleKey,target);
        }
      }
    }
    const articleTarget=sourceId=>batched?articleTargets.get(sourceId)||null:tx.queryOne(M.articleBySource,{sourceSystem:TRADEFOTO_ARTICLE_SOURCE_SYSTEM,sourceArticleKey:sourceId});
    if (input.resolveArticles) for (const [sourceId] of sources.get('ARTIKEL_STAMM')) {
      if (explicitArticles.has(sourceId)) continue;
      const target = await articleTarget(sourceId);
      if (target) requested.push({ kind: 'ARTIKEL_STAMM', sourceId, targetId: target.id, historical: !target.active });
    }
    for (const m of requested) {
      const key = sources.get(m.kind)?.get(m.sourceId); if (!key) C.fail('IMPORT_MAPPING_SOURCE_UNAVAILABLE', 409);
      const identity = m.kind + ':' + key; if (unique.has(identity)) C.fail('IMPORT_MAPPING_DUPLICATE', 409); unique.add(identity);
      const target = m.sourceOnly ? sourceLocation(m.sourceId) : m.kind==='ARTIKEL_STAMM'?await articleTarget(m.sourceId):await tx.queryOne(m.kind === 'FILIALEN' ? M.location : m.kind === 'MITARBEITER' ? M.employee : M.crmGet,{id:m.targetId});
      if (!target || target.id !== m.targetId) C.fail('IMPORT_MAPPING_TARGET_MISSING', 409);
      if (target.active === false && !m.historical) C.fail('IMPORT_MAPPING_INACTIVE_TARGET', 409);
      if (m.kind === 'FILIALEN' && !locations.some(l => l.id === target.id)) {
        const labels = m.sourceOnly ? [target] : await tx.queryAll(M.locationTargets, { query: target.id, after: '', limit: 100 });
        locations.push({ id: target.id, label: labels.find(l => l.id === target.id)?.label || target.id });
      }
      // CRM/personnel source fields never enter the publication; only an explicit
      // reference and its target revision/state are sealed for this dataset.
      bindings.push({ kind: m.kind, sourceId: m.sourceId, sourceKey: key, targetId: target.id, historical: m.historical,
        ...(m.sourceOnly ? { sourceOnly: true } : {}),
        targetRevision: target.revision || null, targetActive: target.active ?? null });
    }
    if (!locations.length) C.fail('IMPORT_MAPPING_LOCATION_REQUIRED', 409);
    bindings.sort((a, b) => a.kind.localeCompare(b.kind) || a.sourceKey.localeCompare(b.sourceKey));
    const data = { label: input.label, createdBy: actor.ownerId, datasetRevision: dataset.row.revision, fileSha256: dataset.data.fileSha256,
      bindingCount: bindings.length, bindingGeneration: bindings.length,
      bindingCounts: Object.fromEntries(Object.keys(FIELDS).map(kind => [kind, bindings.filter(b => b.kind === kind).length])),
      locations, policy: definition, policyFingerprint: policy.fingerprint,
      sourceEvidence: C.fingerprint(dataset.data.tables.map(t => [t.name, t.expectedRows, t.sourceHash])) };
    return { data, bindings };
  }
  // The assignments an import makes without any question to the user.
  async function automaticRequest(tx, { dataset, keys, previous, projection }) {
    const setup = await mappingSetup(tx, { keys, previous, projection, automatic: true });
    const choices = policies.filter(p => p.appliesTo === 'matching_cash_schema' || p.fileSha256 === dataset.data.fileSha256)
      .filter((p, index, all) => all.findIndex(other => other.id === p.id) === index);
    const writesArticles = projection.tables.some(t => t.table === 'ARTIKEL_STAMM' && t.write);
    if (previous?.data.bindingCounts.ARTIKEL_STAMM && !writesArticles) C.fail('IMPORT_FORBIDDEN', 403);
    const policy = choices.find(p => p.id === previous?.data.policy.id) || (choices.length === 1 ? choices[0] : null);
    if (!policy) C.fail('IMPORT_SALES_POLICY_UNTRUSTED');
    return { label: 'Kasse · ' + dataset.row.createdAt.slice(0, 10), policyId: policy.id, resolveArticles: writesArticles,
      mappings: [...setup.locations.map(({ sourceId, targetId, historical, sourceOnly }) => ({ kind: 'FILIALEN', sourceId, targetId, historical,
        ...(sourceOnly ? { sourceOnly: true } : {}) })), ...setup.mappings] };
  }
  return Object.freeze({ referenceKey, mappingSetup, plan, automaticRequest });
}
module.exports = { createCashPublicationPlan, CASH_REFERENCE_FIELDS: FIELDS };
