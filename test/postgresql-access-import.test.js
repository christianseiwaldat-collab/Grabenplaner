'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { Client } = require('pg');
const { withReportFixture } = require('../test-support/postgresql-migration/report-fixture');
const { withLoads } = require('../test-support/postgresql-migration/access-fixture');
const { raw } = require('../test-support/postgresql-migration/cash-fixture');
const M = require('../lib/tradefoto-master-profiles'), H = require('../lib/tradefoto-history-profiles'), R = require('../lib/tradefoto-sales-rules');
const { definitions, readTradeFotoFullSource } = require('../lib/tradefoto-full-import-source');
const { createDataImportRuntime } = require('../lib/persistence/repositories/data-import-runtime');
const { createSalesMasterReader } = require('../lib/persistence/repositories/sales-master-data');
const { loadSalesArticleNotes } = require('../lib/sales-article-notes');
const { createCashSources } = require('../lib/persistence/repositories/cash-sources');
const { IMPORT_MASTER_STATEMENTS: S } = require('../lib/persistence/statements/import-master-data');
const { tableFor } = require('../lib/persistence/postgresql/sales/access-tables');
const { DATA_IMPORT_PERMISSIONS } = require('../lib/data-import-access');
const { SALES_ARTICLE_CATALOG_PERMISSIONS } = require('../lib/sales-article-catalog-access');
const { KINDS: MAPPINGS } = require('../lib/data-import-mapping-access');
const retention = require('../lib/persistence/postgresql/operations/import-retention'), owned = require('../lib/persistence/postgresql/operations/owned-recovery');
const { CASH_SOURCE_POLICIES } = require('../lib/cash-source-policies');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { createDataImportJobs } = require('../lib/data-import-jobs');
const { createImportSourceArchive } = require('../lib/data-import-source-archive');
const { createDataImportLifecycle } = require('../lib/data-import-lifecycle');
const { createCashPublicationRuntime } = require('../lib/persistence/repositories/cash-publication-runtime');
const live = { skip: !process.env.GP_CORE_MIGRATOR_URL };
const scopeId = 'synthetic-migration', KINDS = ['trade', 'cash'], code = wanted => error => error?.code === wanted;
const row = (table, values) => ({ ...Object.fromEntries((table === 'ARTIKEL_FILIALEN' ? H.tableFor('trade', table) : M.tableFor(table)).columns.map(column => [column.name, null])), ...values });
// Numbers with a valid check digit, as the catalogue requires them.
const ean = n => { const base = '400000000' + String(n).padStart(3, '0'), sum = [...base].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1), 0); return base + (10 - sum % 10) % 10; };
const article = (n, values = {}) => row('ARTIKEL_STAMM', { EAN: ean(n), Artikelbezeichnung: 'Artikel ' + n, Sortiment: 10, MWST: 1, 'Änderungsdatum': '2026-09-03T13:00:00.000', Verkaufspreis: String(12 * n), eNvk: String(10 * n), Bestellnummer: 'BN-' + n, ...values });
const customer = (KUND_NR, NACHNAME) => row('KUNDEN', { KUND_NR, NACHNAME });
const note = (n, Text, Datum = '2026-08-01T00:00:00.000') => row('Artikel_Bemerkungen', { EAN: ean(n), Text, Datum });
const stock = (n, FilialID, FBestand) => row('ARTIKEL_FILIALEN', { EAN: ean(n), FilialID, FBestand });
const FIRST = { ARTIKEL_STAMM: [1, 2, 3, 4].map(n => article(n)), FILIALEN: ['18', '19'].map(FilialID => row('FILIALEN', { FilialID, FName: 'Filiale ' + FilialID })), KUNDEN: [customer('31', 'Alt'), customer('42', 'Bleibt')],
  Artikel_Bemerkungen: [note(1, 'Erste Notiz'), note(1, 'Zweite Notiz', '2026-08-02T00:00:00.000'), note(2, 'Andere')], Marken: [row('Marken', { Marke: 'Eins' }), row('Marken', { Marke: 'Zwei' })], ARTIKEL_FILIALEN: [stock(1, '18', '3'), stock(2, '19', '1')] };
// One price, one name and one note changed, one article gone, one customer new, one number twice.
const SECOND = { ...FIRST, ARTIKEL_STAMM: [article(1, { Verkaufspreis: '96', eNvk: '80' }), article(2), article(3), article(5), article(6), article(6, { Verkaufspreis: '12' })], ARTIKEL_ZWEITEAN: [row('ARTIKEL_ZWEITEAN', { ZweitEAN: ean(55), EAN: ean(5) })], KUNDEN: [customer('31', 'Neu'), customer('42', 'Bleibt'), customer('77', 'Dazu')],
  Artikel_Bemerkungen: [note(1, 'Erste Notiz'), note(2, 'Andere')], Marken: [row('Marken', { Marke: 'Zwei' })], ARTIKEL_FILIALEN: [stock(1, '18', '7'), stock(2, '19', '1')] };
const flags = Object.fromEntries(R.STATUS_FIELDS.map(key => [key, false]));
const receipt = (Bonnr, Filialid, VK_Preis) => { const key = { Bonnr, Filialid, Kassenid: '1', Bondatum: '2026-08-0' + Bonnr + 'T00:00:00.000' };
  return [raw('Umsatz_KASSE', { ...key, RechnungsBetrag: VK_Preis }), raw('Umsatz_Kasse_Details', { ...key, ...flags, RepID: '00000000-0000-0000-0000-' + Bonnr.padStart(12, '0'), EAN: ean(1), VKMenge: '1', VK_Preis, MWST: '20', Artikelbezeichnung: 'Artikel 1' })]; };
const cashFile = list => ({ Umsatz_KASSE: list.map(([head]) => head), Umsatz_Kasse_Details: list.map(([, line]) => line) });

const FILES = { trade: 'Trade_Daten.accdb', cash: 'Kassen_Umsätze.accdb' };
function files() {
  const known = new Map(); let count = 0;
  const api = {
    onPacket: null,
    add(kind, values, { declared = {} } = {}) {
      const buffer = Buffer.alloc(4096); buffer.write('Standard ACE DB', 4); buffer[0x14] = 3; buffer.writeUInt32LE(++count, 2000);
      const tables = definitions(kind);
      known.set(count, () => ({ getTableNames: () => tables.map(table => table.name), getTable: name => {
        const table = tables.find(item => item.name === name), rows = values[name] || [];
        return { rowCount: declared[name] ?? rows.length, getColumnNames: () => table.columns.map(column => column.name), getColumns: () => table.columns.map(({ name, type }) => ({ name, type })),
          getData: ({ columns, rowOffset = 0, rowLimit = Infinity }) => rows.slice(rowOffset, rowOffset + rowLimit).map(item => Object.fromEntries(columns.map(key => [key, item[key] ?? null]))) };
      } }));
      return { kind, fileName: FILES[kind], get buffer() { return Buffer.from(buffer); } };
    },
    read: options => readTradeFotoFullSource({ ...options, readerFactory: known.get(options.buffer.readUInt32LE(2000)), send: async message => { api.onPacket?.(message); return options.onMessage(message); } }),
  };
  return api;
}

async function withImport(work) {
  await withReportFixture(async f => {
    const source = files(), session = { employeeNumber: '00001', accountId: 'personal-1', isEmployee: true, role: 'developer', scopes: [],
      permissions: [...Object.values(DATA_IMPORT_PERMISSIONS), 'sales:analytics:access', 'sales:analytics:company:read', ...Object.values(SALES_ARTICLE_CATALOG_PERMISSIONS), ...Object.values(MAPPINGS).flatMap(kind => [...kind.read, ...kind.write])] };
    let minute = 0; const clock = () => new Date(Date.UTC(2026, 8, 17, 9, 0, minute++)).toISOString();
    const runtimes = [], create = accessTables => { const made = createDataImportRuntime({ access: f.access, vault: f.vault, scopeId, allowApply: true, sharedPayloads: true, compactCash: true, syncArticleCatalog: true, accessTables, cashPolicies: [CASH_SOURCE_POLICIES[0]], readSource: options => source.read(options), clock }); runtimes.push(made); return made; };
    const runtime = create(true);
    const get = async () => session, act = (id, action, input, by = runtime) => by.sourceOperation(get, id, action, input);
    const run = async (id, action, done, by) => { for (let i = 0; i < 400; i++) { const now = await act(id, 'read', undefined, by); if (now.status === done) return now; await act(id, action, { expectedRevision: now.revision }, by); } throw new Error(action + ' did not finish'); };
    const read = work => f.access.transaction(work, { isolation: 'serializable', readOnly: true }), masters = createSalesMasterReader({ access: f.access, protection: f.protection, scopeId });
    const record = (table, key) => read(tx => tx.queryOne(S.find, { scopeId, identityHash: M.masterIdentity(f.protection, { scopeId, sourceInstance: 'tradefoto-trade' }, table, [key]) }));
    const field = async (table, key, name) => (await read(tx => masters.byKey(tx, table, [key], [name])))?.[name];
    const catalog = n => read(async tx => {
      const found = await tx.queryOne(require('../lib/persistence/statements/sales-article-catalog').SALES_ARTICLE_CATALOG_STATEMENTS.getArticleBySource, { sourceSystem: 'tradefoto.artikel_stamm', sourceArticleKey: ean(n) });
      return found && require('../lib/persistence/repositories/sales-article-catalog').createSalesArticleCatalogRepository(tx).getByArticleNumber(found.articleNumber);
    });
    const pricesOf = async n => (await catalog(n)).prices.map(price => JSON.stringify([price.kind ?? price.priceKind ?? price.priceType, price.amount ?? price.amountCents ?? price.value])).sort();
    const notes = n => read(tx => loadSalesArticleNotes({ access: f.access, tx, reader: masters, protection: f.protection, article: { sourceArticleKey: ean(n) }, scopeId })).then(value => value.items.map(item => item.text));
    const client = new Client({ connectionString: process.env.GP_SALES_APP_URL }); await client.connect();
    const rows = async (sql, ...values) => (await client.query({ text: sql, values, rowMode: 'array' })).rows;
    try { await withLoads(client, KINDS, () => work({ ...f, source, session, clock, runtime, create, get, act, run, read, masters, record, field, catalog, pricesOf, notes, client, rows })); }
    finally { for (const made of runtimes) await made.stop(); await client.end(); }
  }, { warmWorkers: false });
}

test('a file is loaded, taken over, corrected by the next one and withdrawn', live, async () => {
  await withImport(async f => {
    const { source, runtime, get, act, run, read, masters, record, field, catalog, pricesOf, notes, rows } = f;
    // The first file fills everything. Nothing is visible before the takeover.
    const first = source.add('trade', FIRST), uploaded = await runtime.upload(get, first);
    assert.deepEqual([uploaded.status, uploaded.storage, uploaded.contentDate.value, uploaded.tables.find(t => t.name === 'ARTIKEL_STAMM').run.counts.create], ['ready', 'access-tables-v1', '2026-09-03T13:00:00.000', 4]);
    assert.equal(await record('KUNDEN', '31'), null); assert.deepEqual(await rows('SELECT * FROM integration.access_active'), []);
    const applied = await run(uploaded.id, 'apply', 'applied');
    assert.deepEqual([applied.publication, applied.catalog.changed, applied.catalogUpdatePending], [{ current: true, undoAvailable: false }, 4, false]);
    assert.deepEqual([await field('KUNDEN', '31', 'NACHNAME'), await notes(1), (await read(tx => masters.dictionary(tx, 'Marken', ['Marke']))).map(b => b.Marke)], ['Alt', ['Zweite Notiz', 'Erste Notiz'], ['Eins', 'Zwei']]);
    await assert.rejects(act(uploaded.id, 'undo', { expectedRevision: applied.revision }), code('IMPORT_UNDO_UNAVAILABLE'));
    const before = await pricesOf(1), untouched = await record('KUNDEN', '42');

    // The next file writes only what changed. A doubled number waits for a person.
    const second = await runtime.upload(get, source.add('trade', SECOND)), articles = second.tables.find(t => t.name === 'ARTIKEL_STAMM').run;
    assert.equal(second.status, 'needs_review');
    assert.deepEqual(articles.counts, { create: 1, update: 1, unchanged: 2, duplicate: 0, invalid: 0, conflict: 2, applied: 0 });
    const found = await act(second.id, 'issues', { runId: articles.id });
    assert.deepEqual(found.rows.map(item => [item.rowNumber, item.state, item.issue, item.fields.EAN, item.impact]), [[6, 'conflict', 'IMPORT_DUPLICATE_KEY', ean(6), 'article']]);
    assert.equal(await field('KUNDEN', '31', 'NACHNAME'), 'Alt');
    const done = await run(second.id, 'apply', 'applied');
    assert.deepEqual(done.publication, { current: true, undoAvailable: true });
    assert.deepEqual([await field('KUNDEN', '31', 'NACHNAME'), await field('KUNDEN', '77', 'NACHNAME'), await field('ARTIKEL_STAMM', ean(4), 'Artikelbezeichnung'), await notes(1)], ['Neu', 'Dazu', 'Artikel 4', ['Erste Notiz']]);
    assert.deepEqual(await record('KUNDEN', '42'), untouched, 'An unchanged customer is not written again');
    assert.notDeepEqual(await pricesOf(1), before); assert.ok(await catalog(5)); assert.equal(await catalog(6), null);
    assert.equal((await act(uploaded.id, 'read')).publication.current, false);

    // Undo restores the former contents; nothing of the second file remains
    // visible, not even a new article with a second number. A file that was
    // compared with the withdrawn one has to be read again.
    const third = source.add('trade', { ...FIRST, KUNDEN: [customer('31', 'Dritte')] }), early = await runtime.upload(get, third);
    assert.equal(early.status, 'ready'); assert.ok(await record('ARTIKEL_ZWEITEAN', ean(55)));
    const undone = await run(second.id, 'undo', 'reverted');
    assert.deepEqual([undone.undoKept ?? 0, await record('ARTIKEL_STAMM', ean(5)), await record('ARTIKEL_ZWEITEAN', ean(55))], [0, null, null]);
    const stale = await act(early.id, 'read'); assert.deepEqual([stale.status, stale.error, stale.complete], ['interrupted', 'IMPORT_SOURCE_SUPERSEDED', false]);
    assert.deepEqual((await rows("SELECT action,entity_id FROM integration.core_audit_outbox WHERE action LIKE 'import.source.%' ORDER BY id")), [['import.source.apply', uploaded.id], ['import.source.apply', second.id], ['import.source.undo', second.id]]);
    assert.deepEqual([await field('KUNDEN', '31', 'NACHNAME'), await record('KUNDEN', '77'), await notes(1), (await read(tx => masters.dictionary(tx, 'Marken', ['Marke']))).length], ['Alt', null, ['Zweite Notiz', 'Erste Notiz'], 2]);
    assert.deepEqual(await pricesOf(1), before);
    assert.deepEqual((await rows('SELECT load,previous FROM integration.access_active')), [[1, null]]);

    // Two files in a row: the newer one replaces the one still waiting.
    const waiting = await runtime.upload(get, third); assert.deepEqual([waiting.id, waiting.status], [early.id, 'ready']);
    const partial = source.add('trade', SECOND, { declared: { KUNDEN: 5 } }), held = await runtime.upload(get, partial);
    assert.deepEqual([(await act(waiting.id, 'read')).status, (await act(waiting.id, 'read')).error], ['interrupted', 'IMPORT_SOURCE_SUPERSEDED']);
    await assert.rejects(act(held.id, 'apply', { expectedRevision: held.revision }), code('IMPORT_DECISION_GATE'));
    const approved = await act(held.id, 'approve-counts', { expectedRevision: held.revision });
    assert.deepEqual(approved.tables.find(t => t.name === 'KUNDEN').acceptedCount, { readable: 3, declared: 5, by: '00001', at: approved.tables.find(t => t.name === 'KUNDEN').acceptedCount.at });
    assert.equal((await f.core.migrator.query("SELECT count(*)::int n FROM gp.audit_log WHERE action='import.source-counts.accept'")).rows[0].n, 1);
    // An unfinished takeover blocks the next file, because its rows still
    // tell which master records have to follow.
    // It is already known as begun when the first record fails, so that it can
    // be continued or withdrawn, but never simply deleted.
    const customers = tableFor('trade', 'KUNDEN').relation; await rows(`UPDATE ${customers} SET "NACHNAME"=chr(1) WHERE _first=2 AND "KUND_NR"='77'`);
    await assert.rejects(run(held.id, 'apply', 'applied'), error => /^IMPORT_/u.test(error.code));
    const begun = await act(held.id, 'read'); assert.deepEqual([begun.status, begun.publication], ['applying', { current: false, undoAvailable: true }]);
    await assert.rejects(act(held.id, 'delete', { expectedRevision: begun.revision }), code('IMPORT_DELETE_ALREADY_APPLIED'));
    await rows(`UPDATE ${customers} SET "NACHNAME"='Dazu' WHERE _first=2 AND "KUND_NR"='77'`);
    assert.deepEqual(await rows('SELECT status FROM integration.access_loads WHERE load=2'), [['applying']]);
    await assert.rejects(runtime.upload(get, source.add('trade', FIRST)), code('IMPORT_TAKEOVER_UNFINISHED'));
    await run(held.id, 'apply', 'applied');

    // A file that was only read can be deleted without a trace.
    const spare = await runtime.upload(get, source.add('trade', FIRST));
    const size = async () => Number((await rows('SELECT count(*) FROM ' + tableFor('trade', 'KUNDEN').relation))[0][0]), full = await size();
    assert.equal((await act(spare.id, 'delete', { expectedRevision: spare.revision })).deleted, true);
    assert.ok(await size() < full); await assert.rejects(act(spare.id, 'read'), code('IMPORT_SOURCE_NOT_FOUND'));
    assert.deepEqual(await rows("SELECT load FROM integration.access_loads WHERE kind='trade' AND load>2"), []);

    // Cash is taken over as a whole, with its assignments.
    const cash = createCashSources({ access: f.access, protection: f.protection, scopeId, policies: [CASH_SOURCE_POLICIES[0]] });
    const one = await runtime.upload(get, source.add('cash', cashFile([receipt('1', '18', '120')]))), two = source.add('cash', cashFile([receipt('1', '18', '120'), receipt('2', '18', '60')]));
    // Without the right to assign branches nothing happens at all.
    const all = f.session.permissions; f.session.permissions = all.filter(right => !Object.values(MAPPINGS).some(kind => kind.write.includes(right)));
    await assert.rejects(act(one.id, 'apply', { expectedRevision: one.revision })); f.session.permissions = all;
    const refused = await act(one.id, 'read'); assert.deepEqual([refused.status, refused.publication], ['ready', { current: false, undoAvailable: false }]);
    assert.equal((await act(one.id, 'delete-preview', { expectedRevision: refused.revision })).canDelete, true);
    await run(one.id, 'apply', 'applied'); const next = await runtime.upload(get, two);
    assert.deepEqual(next.tables.find(t => t.name === 'Umsatz_KASSE').run.counts, { create: 1, update: 0, unchanged: 1, duplicate: 0, invalid: 0, conflict: 0, applied: 0 });
    await run(next.id, 'apply', 'applied');
    const loadOf = () => read(tx => cash.state(tx)).then(state => state.load);
    assert.equal(await loadOf(), 2); await run(next.id, 'undo', 'reverted'); assert.equal(await loadOf(), 1);
    await assert.rejects(runtime.upload(get, source.add('cash', cashFile([receipt('3', '18', 'x')]))), error => error.code && error.table === 'Umsatz_KASSE' && error.sourceRow === 1);
    assert.equal(await loadOf(), 1);
  });
});

test('the first plain file continues what the sealed import left, driven by the queue', live, async () => {
  await withImport(async f => {
    const { source, runtime, create, get, act, run, read, record, field, notes, pricesOf, rows } = f, sealed = create(false), cashPolicies = [CASH_SOURCE_POLICIES[0]];
    const cashRuntime = createCashPublicationRuntime({ access: f.access, vault: f.vault, scopeId, enabled: true, policies: cashPolicies, clock: f.clock });
    const cash = createCashSources({ access: f.access, protection: f.protection, scopeId, policies: cashPolicies });
    // The state of today: a Trade and a cash file in the sealed storage.
    const trade = source.add('trade', FIRST), former = await sealed.upload(get, trade);
    assert.equal(former.storage, undefined); await run(former.id, 'review', 'ready', sealed); const taken = await run(former.id, 'apply', 'applied', sealed);
    const cashFormer = await sealed.upload(get, source.add('cash', cashFile([receipt('1', '18', '120')]))); await run(cashFormer.id, 'review', 'ready', sealed);
    await cashRuntime.operation(get, 'apply', { sourceId: cashFormer.id, expectedRevision: 0 });
    const waitingFile = source.add('trade', { ...FIRST, KUNDEN: [customer('31', 'Nie')] }), waiting = await sealed.upload(get, waitingFile); await run(waiting.id, 'review', 'ready', sealed);
    const customerBefore = await record('KUNDEN', '31'), articleBefore = await record('ARTIKEL_STAMM', ean(1)), cashBefore = await read(tx => cash.active(tx));

    // A file queued before the change is still read into the former storage.
    assert.equal((await runtime.upload(get, { ...waitingFile, buffer: waitingFile.buffer, expectedId: waiting.id })).id, waiting.id);

    // Both files go through the queue, are taken over in order and reported once.
    const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'gp-access-import-')), events = [], errors = [];
    const sourceArchive = createImportSourceArchive({ directory: path.join(directory, 'sources'), vault: f.vault });
    const jobs = createDataImportJobs({ sourceArchive, directory: path.join(directory, 'spool'), vault: f.vault, runtime, cashPublications: cashRuntime, resolvePrincipal: get, lifecycle: createDataImportLifecycle(), notify: async event => { events.push(event); }, onError: value => errors.push(value) });
    try {
      const same = await jobs.enqueue(get, { ...trade, buffer: trade.buffer }), second = source.add('cash', cashFile([receipt('1', '18', '120'), receipt('2', '18', '60')])), queued = await jobs.enqueue(get, { ...second, buffer: second.buffer });
      assert.notEqual(same.id, former.id, 'The same file is a source of its own in the plain storage');
      await jobs.enqueueBatch(get, { sourceIds: [queued.id, same.id] });
      for (let i = 0; i < 100 && !events.some(event => event.type === 'finished'); i++) await jobs.tick();
      assert.deepEqual(errors, []); assert.deepEqual(events.map(event => [event.type, event.results?.map(result => [result.kind, result.outcome])]), [['finished', [['trade', 'completed'], ['cash', 'completed']]]]);
      const [now, cashNow] = [await act(same.id, 'read'), await act(queued.id, 'read')];
      assert.deepEqual([now.status, now.storage, now.catalog.changed, now.catalog.unchanged, cashNow.status], ['applied', 'access-tables-v1', 0, 4, 'applied']);
    assert.deepEqual([await record('KUNDEN', '31'), await record('ARTIKEL_STAMM', ean(1))], [customerBefore, articleBefore], 'Equal master records are not written again');
    assert.deepEqual([await notes(1), await rows('SELECT kind,load,previous FROM integration.access_active ORDER BY kind')], [['Zweite Notiz', 'Erste Notiz'], [['cash', 1, null], ['trade', 1, null]]]);
    assert.deepEqual((await read(tx => cash.active(tx))).data.locations, cashBefore.data.locations, 'The assignments continue');
    assert.equal((await read(tx => cash.state(tx))).load, 1);

    for (const [id, action] of [[waiting.id, 'apply'], [taken.id, 'undo']]) { const state = await act(id, 'read'); await assert.rejects(act(id, action, { expectedRevision: state.revision }), code('IMPORT_SOURCE_SUPERSEDED')); }
    // Storage maintenance recognizes the plain file as the successor of all
    // sealed ones and removes only their technical copies.
    const sales = new Client({ connectionString: process.env.GP_SALES_MIGRATOR_URL }); await sales.connect();
    try {
      await sales.query('SET ROLE gp_sales_owner'); await f.core.migrator.query('SET ROLE gp_core_owner');
      const plan = await retention.inspectImports(f.core.migrator, sales, f.protection);
      assert.deepEqual(plan.pairs.map(pair => pair.sourceId).sort(), [former.id, waiting.id].sort()); assert.ok(plan.rows > 0);
      assert.equal((await retention.retireImports({ core: f.core.migrator, sales, protection: f.protection, expectedPlan: plan.planSha256 })).retiredSources, 2);
      const later = await retention.inspectImports(f.core.migrator, sales, f.protection); assert.deepEqual([later.pairs.length, later.rows], [0, 0]);
      await assert.rejects(owned.prepareOwnedRecovery({ core: f.core.migrator, sales }), /PG_DEPLOY_ACCESS_TABLES_FULL_POINT_REQUIRED/);
    } finally { await f.core.migrator.query('RESET ROLE'); await sales.end(); }
    assert.deepEqual([await record('KUNDEN', '31'), await notes(1)], [customerBefore, ['Zweite Notiz', 'Erste Notiz']]);

    // From now on the sealed sources are history: visible, but without effect.
    for (const id of [waiting.id, taken.id]) assert.equal((await act(id, 'read')).status, 'purged');
    const status = await cashRuntime.operation(get, 'status'); assert.deepEqual([status.available, status.sourceId], [false, null]);
    await assert.rejects(cashRuntime.operation(get, 'apply', { sourceId: cashFormer.id, expectedRevision: status.revision }), code('IMPORT_SOURCE_SUPERSEDED'));
    assert.equal(await field('KUNDEN', '31', 'NACHNAME'), 'Alt');
    // An interrupted upload leaves the current state and is simply repeated.
    const next = source.add('trade', SECOND), stop = new AbortController(); let packets = 0;
    source.onPacket = () => { if (++packets === 40) stop.abort(); };
    await assert.rejects(runtime.upload(get, { ...next, buffer: next.buffer, signal: stop.signal }), code('IMPORT_SOURCE_INTERRUPTED')); source.onPacket = null;
    assert.equal(await field('KUNDEN', '31', 'NACHNAME'), 'Alt'); assert.deepEqual(await rows("SELECT load FROM integration.access_active WHERE kind='trade'"), [[1]]);
    // Deleting it also removes the rows it had already written.
    const half = (await runtime.list(get)).items.find(item => item.kind === 'trade' && item.status === 'interrupted'), halfRows = async () => Number((await rows("SELECT count(*) FROM integration.access_loads WHERE kind='trade' AND load>1"))[0][0]);
    assert.equal(await halfRows(), 1); assert.equal((await act(half.id, 'delete', { expectedRevision: half.revision })).deleted, true); assert.equal(await halfRows(), 0);
    const again = await runtime.upload(get, next); assert.equal(again.complete, true); await run(again.id, 'apply', 'applied'); assert.equal(await field('KUNDEN', '31', 'NACHNAME'), 'Neu');
    const shown = async () => { const all = await runtime.overview(get); assert.equal(all.complete, true); return all.items.find(item => item.kind === 'trade').id; };
    assert.equal(await shown(), again.id);
    // The first file can be uploaded once more to return to its state.
    const back = await runtime.upload(get, trade); assert.deepEqual([back.complete, back.status, await shown()], [true, 'ready', back.id]);
    const size = (await runtime.list(get)).items.length; await runtime.upload(get, trade); assert.equal((await runtime.list(get)).items.length, size);
    await run(back.id, 'apply', 'applied'); assert.deepEqual([await field('KUNDEN', '31', 'NACHNAME'), await notes(1)], ['Alt', ['Zweite Notiz', 'Erste Notiz']]);
    // The same way back through the queue, with the original file at hand.
    const taking = async file => { events.length = 0; const item = await jobs.enqueue(get, { ...file, buffer: file.buffer }); await jobs.enqueueBatch(get, { sourceIds: [item.id] });
      for (let i = 0; i < 100 && !events.some(event => event.type === 'finished'); i++) await jobs.tick(); assert.deepEqual([errors, events.at(-1)?.results?.map(result => result.outcome)], [[], ['completed']]); return item.id; };
    assert.equal(await taking(next), again.id); assert.equal(await field('KUNDEN', '31', 'NACHNAME'), 'Neu');
    assert.equal(await taking(trade), back.id); assert.equal(await field('KUNDEN', '31', 'NACHNAME'), 'Alt');
    // Customer 77 is older than this file, although the one before did not name it.
    const known = await record('KUNDEN', '77'), other = await runtime.upload(get, source.add('trade', { ...FIRST, ARTIKEL_STAMM: [article(1, { Verkaufspreis: '99', eNvk: '82.5' }), article(2), article(3), article(4)], KUNDEN: [...FIRST.KUNDEN, customer('77', 'Anders')] })); assert.ok(known);
    const price = await pricesOf(1);
    // The next file is taken over before the catalogue of this one is finished.
    let part; do { part = await act(other.id, 'read'); if (!part.publication.current) await act(other.id, 'apply', { expectedRevision: part.revision }); } while (!part.publication.current);
    assert.equal(part.status, 'applying');
    const last = await runtime.upload(get, source.add('trade', { ...FIRST, KUNDEN: [customer('31', 'Zuletzt')] })); await run(last.id, 'apply', 'applied');
    const passed = await act(other.id, 'read'); assert.deepEqual([passed.status, passed.publication], ['applied', { current: false, undoAvailable: false }]);
    for (const [action, reason] of [['apply', 'IMPORT_SOURCE_SUPERSEDED'], ['undo', 'IMPORT_UNDO_UNAVAILABLE']]) await assert.rejects(act(other.id, action, { expectedRevision: passed.revision }), code(reason));
    assert.deepEqual(await pricesOf(1), price, 'The catalogue follows the file that is shown');
    await run(last.id, 'undo', 'reverted'); assert.equal(await field('KUNDEN', '31', 'NACHNAME'), 'Alt');
    const known77 = await runtime.upload(get, source.add('trade', { ...FIRST, KUNDEN: [customer('31', 'Alt'), customer('77', 'Noch anders')] })); await run(known77.id, 'apply', 'applied'); await run(known77.id, 'undo', 'reverted');
    assert.ok(await record('KUNDEN', '77'), 'An older record is never removed by an undo');
    assert.equal(await taking(next), again.id); assert.equal(await taking(trade), back.id);
    const stored = (await sourceArchive.verify()).kinds.find(slot => slot.kind === 'trade'); assert.deepEqual([stored.current.sourceId, stored.previous.sourceId], [back.id, again.id]);
    } finally { await jobs.stop(); await fs.rm(directory, { recursive: true, force: true }); }
  });
});
