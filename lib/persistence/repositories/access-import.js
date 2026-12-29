'use strict';
// An Access file in its typed tables, from the upload to the undo. The file is
// compared while it is read; taking it over is one step, afterwards only the
// changed master records and the article catalogue follow in small packets.
const crypto = require('node:crypto');
const C = require('../../data-import-contract');
const dates = require('../../data-import-content-date');
const articleNumbers = require('../../tradefoto-article-numbers');
const usedGoods = require('../../tradefoto-used-goods');
const { normalizeSourceAdditions } = require('../../data-import-source-additions');
const { articleContext } = require('../../data-import-issue-preview');
const { definitions } = require('../../tradefoto-full-import-source');
const { createAccessLoader, discardLoad, prune } = require('../../access-load');
const { ACCESS_LOAD_STATEMENTS: L } = require('../statements/access-loads');
const { ACCESS_IMPORT_STATEMENTS: S, ACCESS_MASTER_TABLES: MASTERS } = require('../statements/access-import');
const { S: DELETE } = require('../catalogs/data-import-delete-catalog');
const { SALES_ARTICLE_CATALOG_STATEMENTS: AUDIT } = require('../statements/sales-article-catalog');
const { activeLoad, readLoad, activateLoad, rollbackLoad } = require('./access-loads');
const { withLoadConnection } = require('./access-load-support');
const { createImportMasterWriters } = require('./import-master-data');
const { IMPORT_MASTER_STATEMENTS: MS } = require('../statements/import-master-data');
const { TRADEFOTO_MASTER_METADATA: METADATA } = require('../../tradefoto-master-profiles');
const { createCashSources } = require('./cash-sources');
const { adoptFormerRecords } = require('./access-former');
const Q = require('./import-reader-cache');
const { ACCESS_STORAGE: STORAGE } = require('../../data-import-source-identity');
const TRADE = 'tradefoto-trade';
const PACKET = 50, STEP_MS = 1500, HEARTBEAT_MS = 1000, FIELDS = new Map();
const HELD = 'INCOMPLETE_STOCK_SNAPSHOT', COUNTS = 'SOURCE_ROW_COUNT_MISMATCH';
// The undo removes a record only when no other one refers to it. Tables that
// refer to others therefore come first.
const UNDO = (() => {
  const refers = (from, to) => METADATA.relations.some(relation => relation.from === from && relation.to === to), left = [...MASTERS].reverse(), order = [];
  while (left.length) order.push(...left.splice(Math.max(0, left.findIndex(table => !left.some(other => other !== table && refers(other.name, table.name)))), 1));
  return Object.freeze(order);
})();
const readyStatus = d => d.tables.some(table => table.run.status === 'needs_review') ? 'needs_review' : 'ready';
const profileOf = (kind, name) => definitions(kind).find(definition => definition.name === name).profile;
const sourceOf = (fields, payload) => {
  const values = JSON.parse(payload); if (values.length !== fields.length) C.fail('IMPORT_SOURCE_INTEGRITY');
  return Object.fromEntries(fields.map((name, index) => [name, values[index]]));
};
const fieldsOf = name => FIELDS.get(name) || FIELDS.set(name, profileOf('trade', name).fields.map(field => field.source)).get(name);

function createAccessImport({ access, protection, scopeId, actor, check, now, save, policies = [], packetRows = PACKET, stepMs = STEP_MS }) {
  const read = work => access.transaction(work, { isolation: 'serializable', readOnly: true });
  const write = work => access.transaction(work, { isolation: 'serializable' });
  const writers = createImportMasterWriters({ protection });
  const runId = (source, name) => protection.digest(['access-run', source.row.id, name]);
  const tableOf = (source, id) => source.data.tables.find(table => table.run?.id === id) || C.fail('IMPORT_RUN_NOT_FOUND', 404);

  // The load that holds this very reading of the file, or null when a later
  // file has replaced it before it was taken over.
  async function ownLoad(tx, d) {
    const row = d.load ? await tx.queryOne(L.get, { kind: d.kind, load: d.load }) : null;
    return row && row.fileSha256 === d.fileSha256 && row.createdAt === d.loadedAt ? { ...row, info: JSON.parse(row.info) } : null;
  }
  async function requireLoad(tx, d) { return await ownLoad(tx, d) || C.fail('IMPORT_SOURCE_SUPERSEDED', 409); }
  async function refresh(source) {
    const d = source.data; if (d.storage !== STORAGE || !d.complete || d.retirement || d.status === 'deleting') return source;
    const [own, active] = await read(async tx => [await ownLoad(tx, d), await activeLoad(tx, d.kind)]);
    const current = !!own && active?.load === own.load;
    // Outside Trade the takeover is one single step. Either all readers see the
    // file or nothing has happened yet.
    if (d.status === 'applying' && d.kind !== 'trade' && d.takeover?.phase === 'activate' && own && !current) { d.status = readyStatus(d); delete d.takeover; }
    const started = d.status === 'applying' && d.takeover?.phase !== 'done';
    // Compared with a file that is no longer the shown one, or removed by a later
    // file: both have to be read again.
    const waiting = ['ready', 'needs_review'].includes(d.status) && own && !current && own.info.base !== (active?.load ?? 0);
    if (waiting || !own && (started || ['ready', 'needs_review', 'reverted'].includes(d.status))) {
      Object.assign(d, { complete: false, status: 'interrupted', error: 'IMPORT_SOURCE_SUPERSEDED' }); delete d.takeover;
    }
    // A later file was taken over before the article catalogue of this one was
    // finished. The catalogue follows the later file.
    if (d.status === 'applying' && d.takeover?.phase === 'done' && !current) d.status = 'applied';
    d.publication = { current, undoAvailable: !!own && (own.status === 'withdrawn' ? d.takeover?.phase === 'withdraw' : current ? active.previous !== null : d.status === 'applying' && ['loaded', 'applying'].includes(own.status) && own.info.base > 0) };
    return source;
  }
  // A file that a later one replaced, or that was withdrawn, is read anew when
  // it is uploaded again. That is also the way back to an earlier state.
  async function outdated(source) {
    await refresh(source); const { complete, status, publication } = source.data;
    return complete && (status === 'reverted' || status === 'applied' && !publication.current);
  }
  const newestLoads = () => access.queryAll(S.newestLoads, { ownerId: actor.ownerId });
  // Which GP article does a number of this file belong to? The newest Trade
  // file answers, even while it still waits for its takeover.
  async function answerKeys(keys, fallback) {
    return read(async tx => {
      const newest = await tx.queryOne(S.newestTrade, {});
      if (!newest) return null;
      const owners = new Map();
      for (let i = 0; i < keys.length; i += 5000) for (const { alias, article } of await tx.queryAll(S.aliasOwners, { load: newest.load, keys: keys.slice(i, i + 5000) })) owners.set(alias, article);
      return { values: articleNumbers.answersFrom(keys, owners), articles: true };
    }).then(answer => answer || fallback(keys));
  }

  async function receive({ source, buffer, password, signal, readSource, fallbackKeys }) {
    const d = source.data, { kind } = d, known = definitions(kind);
    const interrupted = () => { if (signal?.aborted) C.fail('IMPORT_SOURCE_INTERRUPTED', 409); };
    await withLoadConnection(access, async client => {
      const loader = createAccessLoader({ client, kind, ownerId: actor.ownerId, clock: () => new Date(now()) });
      let current = null, index = 0, seen = false, answered = false, beat = performance.now();
      const onMessage = async message => {
        interrupted();
        // Rights and progress are renewed about once a second, not per packet.
        const due = message.type !== 'rows' || performance.now() - beat > HEARTBEAT_MS; if (due) { beat = performance.now(); await check(); }
        let answer;
        if (message.type === 'manifest') {
          if (seen || message.fileSha256 !== d.fileSha256 || message.kind !== kind) C.fail('IMPORT_SOURCE_INTEGRITY');
          await loader.receive(message); seen = true;
          const row = await read(tx => readLoad(tx, kind, loader.load()));
          Object.assign(d, { tables: message.tables.map(table => ({ name: table.name, profileHash: table.profileHash, declaredRows: table.declaredRows, run: null })),
            excludedTableNames: message.excludedTableNames, contentDate: dates.empty() });
          for (const key of ['articleKeys', 'articleNumbers', 'usedGoods', 'selection', 'sourceAdditions', 'load', 'loadedAt', 'takeover', 'catalog', 'currentStep', 'progress', 'publication']) delete d[key];
          // Known from the first row on, so that an interrupted file can be deleted completely.
          d.load = row.load; d.loadedAt = row.createdAt;
          const additions = normalizeSourceAdditions(message.sourceAdditions); if (additions) d.sourceAdditions = additions;
          if (['weum', 'inventur', 'lieferantenrechnungen'].includes(kind)) {
            const tables = message.selection?.version === 1 && message.selection.tables;
            if (!Array.isArray(tables) || tables.length !== known.length || tables.some((table, i) => table.name !== known[i].name || table.selectedRows !== message.tables[i].declaredRows)) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
            for (const table of tables) { C.integer(table.selectedRows); C.integer(table.sourceRows, table.selectedRows); }
            d.selection = message.selection;
          }
        } else if (message.type === 'article-keys') {
          if (!seen || current || index || answered) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
          answered = true; answer = await answerKeys(articleNumbers.normalizeArticleKeys(message.keys), fallbackKeys);
        } else if (message.type === 'article-numbers') {
          if (!seen || current || index) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
          await loader.receive(message);
          d.articleKeys = articleNumbers.normalizeArticleKeyReport(message.report);
          const leading = articleNumbers.normalizeLeadingNumbers(message.leading); if (leading.length) d.articleNumbers = leading;
        } else if (message.type === 'used-goods') {
          if (!seen || current || index) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
          await loader.receive(message);
          const found = usedGoods.normalizeUsedGoods(kind, message);
          d.usedGoods = found.groups ? { groups: found.groups } : { lines: found.lines.length, unchecked: found.unchecked };
        } else if (message.type === 'table') {
          current = d.tables[index];
          if (!seen || current?.name !== message.name) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
          answer = await loader.receive(message);
          current.run = { id: runId(source, message.name), revision: 1, status: 'staging', expectedRows: message.expectedRows, receivedRows: 0, counts: {}, gates: [] };
        } else if (message.type === 'rows') {
          if (!current) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
          await loader.receive(message); current.run.receivedRows += message.rows.length;
          dates.accumulate(d.contentDate, known[index].profile, message.rows, source.row.createdAt);
        } else if (message.type === 'table-complete') {
          await loader.receive(message); current = null; index++;
        } else if (message.type === 'complete') {
          if (!seen || current || index !== d.tables.length || message.rows !== d.tables.reduce((sum, table) => sum + table.run.receivedRows, 0)) C.fail('IMPORT_SOURCE_INCOMPLETE');
          if (loader.isFirst()) await adoptFormerRecords({ access, protection, scopeId, ownerId: actor.ownerId, kind, loader, heartbeat: async () => { interrupted(); await check(); } });
          await loader.receive(message); await finish(source, loader.result());
        } else C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
        if (due) await save(source);
        interrupted(); return answer;
      };
      await readSource({ buffer, kind, password, profileSelection: null, signal, consumeBuffer: true, onMessage });
    });
    if (!d.complete) C.fail('IMPORT_SOURCE_INCOMPLETE');
  }
  async function finish(source, result) {
    const d = source.data; if (result.load !== d.load) C.fail('IMPORT_SOURCE_INTEGRITY');
    for (const table of d.tables) {
      const found = result.info.tables[table.name], gates = result.info.gates.filter(gate => gate.table === table.name).map(gate => gate.code);
      const counts = { create: found.inserted - found.replaced, update: found.replaced, unchanged: found.unchanged, duplicate: found.duplicate, invalid: found.invalid, conflict: found.conflict, applied: 0 };
      table.run = { ...table.run, revision: 2, status: gates.length || counts.invalid || counts.conflict ? 'needs_review' : 'ready', counts, gates };
      if (found.held) table.deferred = HELD;
      if (found.former) table.former = found.former;
    }
    d.contentDate.status = 'complete';
    Object.assign(d, { complete: true, readCompletedAt: now(), error: '', status: readyStatus(d) });
  }

  // --- takeover ---------------------------------------------------------
  const contextOf = profile => ({ profileHash: profile.fingerprint, sourceTable: profile.sourceTable, sourceSystem: profile.sourceSystem, scopeId, ownerId: actor.ownerId, sourceInstance: TRADE, at: now() });
  const recordOf = (master, payload) => C.normalizeDataImportRow(master.profile, sourceOf(master.fields, payload));
  const updateAll = async (tx, writer, inputs, context) => { for (let i = 0; i < inputs.length; i += 50) await writer.updateBatch(tx, inputs.slice(i, i + 50), context); };
  // Repeating a packet changes nothing, so a lost reply is simply repeated.
  async function writeMasters(tx, master, rows) {
    const context = contextOf(master.profile), writer = writers[master.profile.entity], create = [], update = [];
    const records = rows.map(row => recordOf(master, row.payload));
    await writer.prepareRead(tx, records, context);
    for (const record of records) {
      const [before] = await writer.findExisting(tx, record, context);
      if (!before) create.push({ id: crypto.randomUUID(), data: record.data });
      else if (!C.equal(before.data, record.data)) update.push({ id: before.id, expectedRevision: before.revision, data: record.data });
    }
    if (create.length) await writer.createBatch(tx, create, context);
    await updateAll(tx, writer, update, context);
    return { created: create.length, updated: update.length };
  }
  async function restoreMasters(tx, master, rows, d) {
    const context = contextOf(master.profile), writer = writers[master.profile.entity], update = []; let removed = 0, kept = 0;
    const records = rows.map(row => ({ now: recordOf(master, row.payload), former: row.former === null ? null : recordOf(master, row.former) }));
    await writer.prepareRead(tx, records.map(record => record.now), context);
    for (const record of records) {
      const [current] = await writer.findExisting(tx, record.now, context);
      if (record.former) { if (!current) C.fail('IMPORT_TARGET_CHANGED', 409); if (!C.equal(current.data, record.former.data)) update.push({ id: current.id, expectedRevision: current.revision, data: record.former.data }); }
      else if (current) {
        // Not in the file before, but older than this one: from the time before
        // the plain tables. Its former content is not known any more.
        const header = await Q.read(tx, MS.get, { id: current.id, scopeId });
        if (header.updatedAt < d.loadedAt) continue;
        if (header.revision > 1) { kept++; continue; }
        // A new customer or branch that GP already uses keeps its record.
        if (await writer.canRemove(tx, current.id, context)) { await writer.remove(tx, { id: current.id, expectedRevision: current.revision }, context); removed++; } else kept++;
      }
    }
    await updateAll(tx, writer, update, context);
    return { updated: update.length, removed, kept };
  }
  // Works through the changed rows of every master table for a short moment.
  async function walkMasters(source, order, work, count) {
    const d = source.data, step = d.takeover, started = performance.now();
    while (step.table < order.length) {
      const master = order[step.table], table = d.tables.find(item => item.name === master.name);
      const [rows, result] = await write(async tx => {
        Q.start(tx); await requireLoad(tx, d);
        const rows = await tx.queryAll(master.changed, { load: d.load, after: step.after, limit: packetRows });
        return [rows, rows.length ? await work(tx, master, rows, d) : {}];
      });
      for (const [name, value] of Object.entries(result)) step[name] = (step[name] || 0) + value;
      d.currentStep = { table: master.name, phase: d.status }; count(table, rows.length);
      if (rows.length === packetRows) step.after = rows.at(-1).row; else { step.table++; step.after = 0; }
      if (performance.now() - started > stepMs) { await check(); return false; }
    }
    return true;
  }
  const setStatus = (d, status) => write(tx => tx.execute(L.status, { kind: d.kind, load: d.load, status, activatedAt: null }));
  // One bounded part of the takeover. True as soon as readers see the file;
  // for a Trade file the article catalogue follows.
  async function advance(source, projection) {
    const d = source.data;
    if (!d.takeover) {
      const { own, active } = await read(async tx => ({ own: await requireLoad(tx, d), active: await activeLoad(tx, d.kind) }));
      if (own.status === 'held' || d.tables.some(table => table.run.gates.length)) C.fail('IMPORT_DECISION_GATE', 409);
      if (own.info.base !== (active?.load ?? 0)) C.fail('IMPORT_SOURCE_SUPERSEDED', 409);
      d.takeover = { phase: d.kind === 'trade' ? 'masters' : 'activate', table: 0, after: 0 }; d.status = 'applying';
      // Saved before anything changes. Otherwise an error in this very step
      // would leave a file that looks untouched and can be deleted.
      await save(source); if (d.kind === 'trade') await setStatus(d, 'applying');
    }
    if (['undo', 'withdraw'].includes(d.takeover.phase)) C.fail('IMPORT_STATE_CONFLICT', 409);
    if (d.status !== 'applied') d.status = 'applying';
    if (d.takeover.phase === 'masters') {
      if ((await read(tx => requireLoad(tx, d))).status === 'loaded') await setStatus(d, 'applying');
      if (await walkMasters(source, MASTERS, writeMasters, (table, rows) => { table.run.counts.applied += rows; })) d.takeover.phase = 'activate';
      return false;
    }
    if (d.takeover.phase === 'activate') {
      await write(async tx => {
        await requireLoad(tx, d);
        if ((await activeLoad(tx, d.kind))?.load === d.load) return;
        if (d.kind === 'cash') await createCashSources({ access, protection, scopeId, policies, clock: now }).apply(tx, actor, d.load, projection);
        else await activateLoad(tx, { kind: d.kind, load: d.load, at: now() });
        await record(tx, source, 'import.source.apply');
      });
      for (const table of d.tables) if (!table.deferred) Object.assign(table.run, { status: 'applied', counts: { ...table.run.counts, applied: table.run.counts.create + table.run.counts.update } });
      d.takeover.phase = 'done'; d.currentStep = { table: d.kind === 'cash' ? 'Kassenstand' : 'Datenstand', phase: 'applying' };
    }
    return true;
  }
  // Who took a file over or withdrew it stays known after a later upload. The
  // entry is written with the change itself and then delivered to the audit log.
  const record = (tx, source, action) => tx.execute(AUDIT.insertAudit, { actor: actor.ownerId, action, entityType: 'data_import_source', entityId: source.row.id,
    detail: { kind: source.data.kind, load: source.data.load, fileSha256: source.data.fileSha256 }, timestamp: now() });
  // Rows that neither this file nor the one before needs any more. Readers never
  // see them, so the next takeover may as well remove what is left.
  const cleanUp = source => withLoadConnection(access, client => prune(client, { kind: source.data.kind })).catch(() => {});

  async function beginUndo(source) {
    const d = source.data;
    if (d.takeover?.phase === 'withdraw') return;
    if (d.takeover?.phase === 'undo') { if ((await read(tx => requireLoad(tx, d))).status !== 'reverting') await setStatus(d, 'reverting'); return; }
    const { own, active, other } = await read(async tx => ({ own: await requireLoad(tx, d), active: await activeLoad(tx, d.kind), other: await tx.queryOne(L.unfinished, { kind: d.kind, load: d.load }) }));
    if (other) C.fail('IMPORT_TAKEOVER_UNFINISHED', 409);
    const current = active?.load === d.load;
    if (current ? active.previous === null : own.info.base === 0 || active?.load !== own.info.base) C.fail('IMPORT_UNDO_UNAVAILABLE', 409);
    d.takeover = { phase: d.kind === 'trade' ? 'undo' : 'withdraw', current, table: 0, after: 0 };
    // Blocks other files of this kind before anything is withdrawn.
    await save(source); if (d.kind === 'trade') await setStatus(d, 'reverting');
  }
  async function undo(source) {
    const d = source.data; await beginUndo(source); d.status = 'reverting';
    if (d.takeover.phase === 'undo') {
      if (await walkMasters(source, UNDO, restoreMasters, () => {})) d.takeover.phase = 'withdraw';
      return false;
    }
    await write(async tx => {
      const own = await requireLoad(tx, d); if (own.status === 'withdrawn') return;
      if (d.takeover.current) await rollbackLoad(tx, { kind: d.kind }); else await tx.execute(L.status, { kind: d.kind, load: d.load, status: 'withdrawn', activatedAt: null });
      await record(tx, source, 'import.source.undo');
    });
    for (const table of d.tables) Object.assign(table.run, { status: 'reverted', counts: { ...table.run.counts, applied: 0, reverted: table.run.receivedRows } });
    const { kept = 0 } = d.takeover; delete d.takeover; if (kept) d.undoKept = kept;
    d.status = 'reverted'; d.currentStep = { table: 'Datenstand', phase: 'reverting' };
    return true;
  }

  // --- what the import page shows ----------------------------------------
  const page = (d, name, options) => read(async tx => { await requireLoad(tx, d); return tx.queryAll(S.findings, { kind: d.kind, load: d.load, table: name, ...options }); });
  const stateOf = code => code === 'IMPORT_DUPLICATE_ROW' ? 'duplicate' : ['IMPORT_DUPLICATE_KEY', 'IMPORT_HISTORY_PARENT_MISSING'].includes(code) ? 'conflict' : 'invalid';
  async function rows(source, id, { after = 0, limit = 50 }) {
    C.integer(after, 0, C.LIMITS.rows); C.integer(limit, 1, 200);
    return (await page(source.data, tableOf(source, id).name, { after, limit, duplicates: true })).map(({ rowNumber, code }) => ({ rowNumber, state: stateOf(code), issue: code }));
  }
  async function issues(source, id, { after = 0, limit = 25 }) {
    C.integer(after, 0, C.LIMITS.rows); C.integer(limit, 1, 50);
    const d = source.data, { name } = tableOf(source, id), found = await page(d, name, { after, limit: limit + 1, duplicates: false });
    const shown = found.slice(0, limit).map(({ rowNumber, code, detail }) => ({ rowNumber, code, ...{ fields: {}, invalidFields: [], ...JSON.parse(detail) } }));
    const numbers = [...new Set(shown.map(row => row.fields.EAN).filter(Boolean))], articles = new Map();
    if (d.kind === 'trade' && numbers.length) for (const row of await read(tx => tx.queryAll(S.articlesByNumber, { load: d.load, keys: numbers }))) {
      const source = sourceOf(fieldsOf('ARTIKEL_STAMM'), row.payload); articles.set(source.EAN, articleContext(source, {}));
    }
    return { runId: id, table: name, next: found.length > limit ? { after: shown.at(-1).rowNumber } : null, rows: shown.map(({ code, ...row }) => ({ ...row, state: stateOf(code), issue: code, table: name,
      impact: name === 'ARTIKEL_ZWEITEAN' ? 'optional_identifier' : name === 'ARTIKEL_FILIALEN' ? 'stock_snapshot' : name === 'ARTIKEL_STAMM' ? 'article' : 'row', article: articles.get(row.fields.EAN) || null })) };
  }
  async function events(source, id, { after = 0 }) {
    tableOf(source, id); const row = await read(tx => requireLoad(tx, source.data)), { approval } = row.info;
    return [[row.createdAt, 'import.start'], [row.finishedAt, 'import.read'], [approval?.at, 'import.source-tolerance.accepted'], [row.activatedAt, 'import.apply']]
      .filter(([at]) => at).map(([at, action], i) => ({ revision: i + 1, at, action })).filter(event => event.revision > after);
  }
  // Every readable row is present; the file itself names another number. Only
  // a person may accept that, and the acceptance is recorded.
  async function approveCounts(source) {
    const d = source.data, tables = d.tables.filter(table => table.run.gates.includes(COUNTS));
    if (!['ready', 'needs_review'].includes(d.status)) C.fail('IMPORT_STATE_CONFLICT', 409);
    if (!tables.length) return;
    const counts = tables.map(table => ({ table: table.name, readable: table.run.expectedRows, declared: table.declaredRows })), at = now();
    await write(async tx => {
      const own = await requireLoad(tx, d);
      if (own.status === 'held' && (await tx.execute(S.approve, { kind: d.kind, load: d.load, approval: { by: actor.ownerId, at, counts } })).rowsAffected !== 1) C.fail('IMPORT_CONCURRENT_CHANGE', 409);
    });
    await access.execute(DELETE.audit, { actor: actor.ownerId, action: 'import.source-counts.accept', entityType: 'data_import_source', entityId: source.row.id, detail: { counts }, timestamp: at });
    for (const table of tables) { table.run.gates = []; table.acceptedCount = { readable: table.run.expectedRows, declared: table.declaredRows, by: actor.ownerId, at }; if (!table.run.counts.invalid && !table.run.counts.conflict) table.run.status = 'ready'; }
  }
  const inFile = (statement, d, after, limit) => read(async tx => { await requireLoad(tx, d); if ((await activeLoad(tx, d.kind))?.load !== d.load) C.fail('IMPORT_SOURCE_SUPERSEDED', 409); return tx.queryAll(statement, { load: d.load, after, limit }); });
  // Rows for the article catalogue, only from the file itself.
  async function catalogRows(source, name, after, fields) {
    const limit = 2000, found = await inFile(name === 'ARTIKEL_STAMM' ? S.articles : S.aliases, source.data, after, limit);
    return { after: found.at(-1)?.row ?? after, complete: found.length < limit,
      rows: found.map(row => { const all = sourceOf(fieldsOf(name), row.payload); return Object.fromEntries(fields.map(field => [field, all[field]])); }) };
  }
  // Removes a file that was read but never taken over.
  async function discard(source) {
    const d = source.data; if (d.takeover || !['ready', 'needs_review', 'interrupted', 'reading', 'reverted', 'deleting'].includes(d.status)) C.fail('IMPORT_DELETE_ALREADY_APPLIED', 409);
    const own = await read(async tx => { const row = await ownLoad(tx, d); if (row && (await activeLoad(tx, d.kind))?.load >= row.load) C.fail('IMPORT_DELETE_ALREADY_APPLIED', 409); return row; });
    if (own) await withLoadConnection(access, client => discardLoad(client, { kind: d.kind, load: own.load }));
  }
  return Object.freeze({ receive, refresh, outdated, newestLoads, advance, cleanUp, beginUndo, undo, rows, issues, events, approveCounts, catalogRows, discard });
}
module.exports = { createAccessImport, ACCESS_STORAGE: STORAGE };
