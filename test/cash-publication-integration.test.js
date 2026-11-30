'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const C = require('../lib/data-import-contract'), H = require('../lib/tradefoto-history-profiles');
const { SQLITE_APPLICATION_CATALOG: HISTORICAL_APPLICATION_CATALOG, SALES_REPORT_RECEIPT_ISSUE_CATALOG } = require('../lib/persistence/sqlite/application-catalog');
// The historical dialect catalog stays frozen; this fixture also exercises the
// separately qualified current receipt-issue read used by report jobs.
const SQLITE_APPLICATION_CATALOG = Object.freeze([...HISTORICAL_APPLICATION_CATALOG, ...SALES_REPORT_RECEIPT_ISSUE_CATALOG]);
const { ensureSqliteDataImportRuntimeSchema } = require('../lib/persistence/sqlite/operations/data-import-runtime-schema');
const { createIntegrationSecretVault } = require('../lib/integration-secret-vault');
const { loadManagedDataImportProtection } = require('../lib/data-import-managed-protection');
const { createCashSnapshotStore } = require('../lib/persistence/repositories/cash-snapshots');
const { createCashPublicationRuntime } = require('../lib/persistence/repositories/cash-publication-runtime');
const { createManagedSalesHistoryRuntime } = require('../lib/persistence/repositories/sales-history-runtime');
const { CASH_SNAPSHOT_TABLES: TABLES } = require('../lib/persistence/statements/cash-snapshots');
const { CASH_SOURCE_POLICIES } = require('../lib/cash-source-policies');
const TIME = '2026-09-07T12:00:00.000Z';
const code = c => e => e.code === c;
const raw = (name, values) => ({ ...Object.fromEntries(H.tableFor('cash', name).columns.map(c => [c.name, null])), ...values });
function rows({ count = 1, price = '12', seller = '07', location = '018', unknown = false, description = 'Synthetic article' } = {}) {
  const flags = CASH_SOURCE_POLICIES[0].policy.statusRules[3].flags;
  const head = raw('Umsatz_KASSE', { Bonnr: '000001', Filialid: location, Kassenid: '01', Bondatum: '2010-01-02T00:00:00.000',
    VerkäuferID: '08', KUND_NR: '00031', RechnungsBetrag: String(count * Number(price)) });
  return { Umsatz_KASSE: [head], Umsatz_Kasse_Details: Array.from({ length: count }, (_, i) => raw('Umsatz_Kasse_Details', {
    Bonnr: head.Bonnr, Filialid: location, Kassenid: head.Kassenid, Bondatum: head.Bondatum,
    RepID: '00000000-0000-0000-0000-' + String(i + 1).padStart(12, '0'), EAN: '00042', VKMenge: '1', VK_Preis: price,
    MWST: '20', Verkäuferid: seller, Artikelbezeichnung: description, ...flags, ...(unknown ? { Beratung: true } : {}) })) };
}
// Exercise the PostgreSQL repository branch through a real transactional
// synthetic database. The adapter delegates each batch to equivalent scalar
// statements; native PostgreSQL SQL is checked separately.
function publicationBatchFixture(base){
  const {createPersistenceProviderFacade}=require('../lib/persistence/contract');
  const {POSTGRESQL_CAPABILITIES}=require('../lib/persistence/postgresql/provider');
  const {CASH_PUBLICATION_BATCHES:B}=require('../lib/persistence/statements/cash-publication-batches');
  const M=require('../lib/persistence/statements/import-master-data').IMPORT_MASTER_STATEMENTS;
  const S=require('../lib/persistence/statements/cash-publications').CASH_PUBLICATION_STATEMENTS;
  const state={options:[],queries:[],batches:0,failBatch:0};
  async function query(tx,s,p){
    state.queries.push(s.id);
    if(s===B.articles){const result=[];for(const sourceArticleKey of p.keys){const target=await tx.queryOne(M.articleBySource,{sourceSystem:p.sourceSystem,sourceArticleKey});if(target)result.push({sourceArticleKey,...target});}return result;}
    const index=B.rows.indexOf(s);
    if(index>=0){const result=[];for(const sourceRow of p.rows){const row=await tx.queryOne(TABLES[index].statements.row,{datasetSlot:p.datasetSlot,sourceRow});if(row)result.push(row);}return result;}
    if(s.operation==='queryOne'){const row=await tx.queryOne(s,p);return row?[row]:[];}return tx.queryAll(s,p);
  }
  async function execute(tx,s,p){
    if(s!==B.bindings)return tx.execute(s,p);
    assert.ok(p.rows.length>0&&p.rows.length<=200);state.batches++;
    for(const row of p.rows)await tx.execute(S.insertBinding,{...row,sourceKey:Buffer.from(row.sourceKey,'hex')});
    return {rowsAffected:p.rows.length-(state.failBatch===state.batches?1:0),returnedRows:[]};
  }
  const access=createPersistenceProviderFacade({providerId:'postgresql',capabilities:POSTGRESQL_CAPABILITIES,
    query:(s,p)=>query(base,s,p),execute:(s,p)=>execute(base,s,p),close:async()=>{},
    async beginTransaction(options){
      state.options.push(options);let ready,finish,cancel;
      const opened=new Promise(resolve=>{ready=resolve;}),ending=new Promise((resolve,reject)=>{finish=resolve;cancel=reject;});ending.catch(()=>{});
      const done=base.transaction(async tx=>{ready(tx);await ending;},options);done.catch(()=>{});const tx=await opened;
      return {query:(s,p)=>query(tx,s,p),execute:(s,p)=>execute(tx,s,p),async commit(){finish();await done;},async rollback(){cancel(new Error('Synthetic rollback'));try{await done;}catch{}}};
    }});
  return {access,state};
}

async function reportPdfText(buffer) {
  assert.ok(Buffer.isBuffer(buffer)); assert.equal(buffer.subarray(0, 5).toString(), '%PDF-');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({ data: new Uint8Array(buffer), isEvalSupported: false });
  const document = await loading.promise;
  try {
    const pages = [];
    for (let i = 1; i <= document.numPages; i++) pages.push((await (await document.getPage(i)).getTextContent()).items.map(t => t.str).join(' '));
    return pages.join('\n');
  } finally { await loading.destroy(); }
}

test('cash branch controls only offer known GP targets and reject a tampered selection',()=>{
  const UI=require('../public/cash-publication'),locations=[{sourceId:'<img>',targetId:'gp-18',historical:false,match:'previous'}],targets=[{id:'gp-18',label:'<script>',active:true}];
  const html=UI.renderLocations(locations,targets);assert.doesNotMatch(html,/<img>|<script>|type="text"/);
  assert.match(html,/<select data-c-location="0"/);assert.match(html,/Bisherige Zuordnung/);
  assert.equal(UI.locationMappings(locations,targets).length,1);
  assert.throws(()=>UI.locationMappings([{...locations[0],targetId:'invented'}],targets),/vorhandenen GP-Standort/);
});

test('cash publication UI escapes identifiers and late replies cannot restore a closed view', async () => {
  const UI = require('../public/cash-publication'), handlers = {}; let resolve;
  assert.doesNotMatch(UI.renderMappings([{ kind: 'FILIALEN', sourceId: '<img src=x>', targetId: '<script>x</script>' }]), /<img|<script>/);
  const root = { textContent: '', querySelector: () => null, addEventListener: (n, h) => { handlers[n] = h; }, removeEventListener() {}, replaceChildren() { this.textContent = ''; } };
  let signal; const view = UI.mount(root, { source: { id: 'a'.repeat(64) }, api: (_url, options) => { signal = options.signal; return new Promise(r => { resolve = r; }); } });
  view.destroy(); assert.equal(signal.aborted, true); resolve({ private: true }); await new Promise(r => setImmediate(r)); assert.equal(root.textContent, '');
});
test('editing the form during preview never enables activation of a stale proposal', async () => {
  const UI = require('../public/cash-publication'), handlers = {};
  const fields = { label: { value: 'First label' }, policy: { value: 'test' }, articles: { checked: false }, activate: { disabled: true }, message: { textContent: '' } };
  const root = { textContent: '', innerHTML: '', querySelector: s => fields[/data-c="([^"]+)"/.exec(s)?.[1]],
    addEventListener: (n, h) => { handlers[n] = h; }, removeEventListener() {}, replaceChildren() {} };
  let resolve;
  const view = UI.mount(root, { source: { id: 'a'.repeat(64) }, api: async url => url.endsWith('/context')
    ? { available: true, projection: { apply: true }, mappingProjection: { tables: [] }, state: { revision: 0 }, policies: [{ id: 'test', label: 'Test' }] }
    : new Promise(r => { resolve = r; }) });
  await new Promise(r => setImmediate(r));
  const button = { hasAttribute: n => n === 'data-c-preview' };
  const pending = handlers.click({ target: { closest: () => button }, stopPropagation() {} });
  await new Promise(r => setImmediate(r)); fields.label.value = 'Changed label';
  handlers.input({ target: fields.label, stopPropagation() {} }); resolve({ planHash: 'b'.repeat(64), bindings: 1, message: 'Old preview' });
  await pending; assert.equal(fields.activate.disabled, true); assert.match(fields.message.textContent, /während der Prüfung geändert/); view.destroy();
});
async function customerMaster(f, sourceId = '00031', options = {}) {
  require('../lib/persistence/sqlite/operations/crm-schema').ensureSqliteCrmSchema(f.app.database);
  f.app.database.exec('CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,entity_type TEXT,entity_id TEXT,detail TEXT,created_at TEXT)');
  for (const permission of ['crm:access', 'crm:customers:read', 'crm:customers:write', 'crm:purchases:read'])
    if (!f.session.permissions.includes(permission)) f.session.permissions.push(permission);
  const source = await require('../test-support/trade-insights-fixture').insightFixture({
    access: f.app.provider, protection: f.protection, ...f.actor, seedBase: false });
  await source.ingest('KUNDEN', [{ KUND_NR: sourceId, VORNAME: 'Synthetic', NACHNAME: 'Customer' }], { master: true, ...options });
  const record = (await source.masters.mappings({ table: 'KUNDEN', sourceInstance: options.sourceInstance || 'tradefoto-trade', key: sourceId })).items[0];
  const input = { recordId: record.id, expectedSourceRevision: record.revision };
  const synced = await source.masters.syncCustomer(input, (await source.masters.previewCustomer(input)).planHash);
  return { source, record, synced, customerId: synced.targetId };
}

// Native PostgreSQL forms of the release cash checks. The historical in-memory
// fixture is gone on main; these run on the synthetic Core/Sales pair through
// the real snapshot store, publication and both receipt history backends.
const live = { skip: process.env.GP_PG_MIGRATION_LIVE !== '1' };
function nativeCash(work) {
  const { withReportFixture } = require('../test-support/postgresql-migration/report-fixture');
  return withReportFixture(async f => {
    const session = await f.resolvePrincipal('00001');
    if (!session.permissions.includes('sales:history:finance:read')) session.permissions.push('sales:history:finance:read');
    const plain = require('../lib/persistence/repositories/sales-history-runtime').createManagedSalesHistoryRuntime({ ...f.runtimeOptions,
      cashBackendFactory: require('../lib/persistence/repositories/cash-history-backend').createCashHistoryBackend });
    const publish = createCashPublicationRuntime({ access: f.access, vault: f.vault, scopeId: f.cash.actor.scopeId, enabled: true, policies: CASH_SOURCE_POLICIES });
    const query = (extra = {}) => ({ sourceId: 'compact-cash', dateFrom: '2026-08-01', dateTo: '2026-08-31', ...extra });
    // Whole-source import rights are personal and never part of a role wildcard.
    const importer = { ...session, isEmployee: true, permissions: [...new Set([...session.permissions, ...Object.values(require('../lib/data-import-access').DATA_IMPORT_PERMISSIONS)])] };
    await work({ ...f, session, get: async () => session, importer, getImporter: async () => importer, plain, publish, query });
  });
}

test('receipt timestamps, device lookup and checked tax survive publication, warm summary cache and restricted sellers on native PostgreSQL', live, () => nativeCash(async f => {
  const { receipt, sourceRows } = require('../test-support/postgresql-migration/cash-fixture');
  const sale = receipt(1, '120', [{ KameraNr: 'DEVICE-000042' }]); sale.head.Bonzeit = '1899-12-30T16:40:27.000';
  const built = await f.cash.build(sourceRows([sale])); await f.cash.activate(f.cash.request(built.id));
  for (const runtime of [f.plain, f.runtime]) {
    const find = extra => runtime.run(f.get, w => w.receipts.search(f.query(extra)));
    const cold = await find({ deviceNumber: 'DEVICE-000042' }), warm = await find({ query: 'DEVICE-000042' });
    assert.equal(cold.items.length, 1); assert.equal(warm.items.length, 1);
    for (const page of [cold, warm]) {
      assert.equal(page.items[0].time, '16:40:27.000'); assert.equal(page.items[0].dateTime, '2026-08-01T16:40:27.000');
      assert.equal(page.items[0].net, '100.00'); assert.equal(page.items[0].tax, '20.00');
      assert.equal(page.items[0].reconciliation.difference, '0.00');
    }
    assert.equal((await find({ deviceNumber: 'OTHER' })).items.length, 0);
  }
  const id = (await f.plain.run(f.get, w => w.receipts.search(f.query({ deviceNumber: 'DEVICE-000042' })))).items[0].id;
  const document = runtime => runtime.run(f.get, w => w.receipts.documents({ ids: [id] }));
  const full = (await document(f.plain)).items[0];
  assert.deepEqual((await document(f.runtime)).items[0], full);
  assert.equal(full.lines[0].deviceNumber, 'DEVICE-000042'); assert.equal(full.lines[0].vatRate, '20');
  assert.equal(full.lines[0].net, '100.00'); assert.equal(full.lines[0].tax, '20.00');
  assert.equal(full.personnel, '00002'); assert.equal(full.lines[0].personnel, '00003');
  // The receipt workers re-read Core rights; the in-process backend honours the
  // narrowed caller principal exactly as the historical fixture did.
  f.session.permissions = f.session.permissions.filter(p => p !== 'sales:history:sellers:read');
  const restricted = (await document(f.plain)).items[0];
  assert.ok(!Object.hasOwn(restricted, 'personnel')); assert.ok(!Object.hasOwn(restricted.lines[0], 'personnel'));
  assert.equal(restricted.time, '16:40:27.000');
}));

test('receipt device history requires the exact article and device on the same position on native PostgreSQL', live, () => nativeCash(async f => {
  const { receipt, sourceRows } = require('../test-support/postgresql-migration/cash-fixture');
  const built = await f.cash.build(sourceRows([receipt(1, '240', [{ EAN: '00042', KameraNr: 'DEVICE*042' }, { EAN: '00424', KameraNr: 'DEVICE-OTHER' }])]));
  await f.cash.activate(f.cash.request(built.id));
  for (const runtime of [f.plain, f.runtime]) {
    const find = extra => runtime.run(f.get, w => w.receipts.search(f.query(extra)));
    assert.equal((await find({ deviceNumber: 'DEVICE*042', deviceArticle: '00042' })).items.length, 1);
    assert.equal((await find({ deviceNumber: 'DEVICE*042', deviceArticle: '00424' })).items.length, 0);
    assert.equal((await find({ deviceNumber: 'DEVICE*', deviceArticle: '00042' })).items.length, 0);
  }
}));

test('cash completion follows durable publications and is visible only to the importing owner on native PostgreSQL', live, () => nativeCash(async f => {
  const { receipt, sourceRows, TIME: FIXTURE_TIME } = require('../test-support/postgresql-migration/cash-fixture');
  const first = await f.cash.build(sourceRows([receipt(1, '120', [{}])]));
  assert.equal((await f.publish.operation(f.getImporter, 'status', { sourceId: first.id })).completion, null);
  await f.cash.activate(f.cash.request(first.id));
  const second = await f.cash.build(sourceRows([receipt(1, '150', [{ VK_Preis: '150' }])]));
  assert.notEqual(second.id, first.id);
  await f.cash.activate(f.cash.request(second.id, 1));
  const active = (await f.publish.operation(f.getImporter, 'status', { sourceId: second.id })).completion;
  assert.equal(active.active, true);
  assert.equal(active.finishedAt, FIXTURE_TIME);
  assert.equal(active.previous.sourceId, first.id);
  assert.equal((await f.publish.operation(f.getImporter, 'status', { sourceId: first.id })).completion.active, false);
  assert.equal((await f.publish.operation(async () => ({ ...f.importer, employeeNumber: 'other-owner' }), 'status', { sourceId: second.id })).completion, null);
}));

test('daily reports and cash journal keep date-only times and supplements separate from revenue totals on native PostgreSQL', live, () => nativeCash(async f => {
  const { receipt, sourceRows, raw: cashRaw } = require('../test-support/postgresql-migration/cash-fixture');
  const data = sourceRows([receipt(1, '120', [{}])]);
  data.KassenJournal = [cashRaw('KassenJournal', { Vorgang: '7', Filiale: '18', Datum: '2026-08-01T00:00:00.000' })];
  data.KassenJournal_Details = [cashRaw('KassenJournal_Details', { Vorgang: '7', Filiale: '18', Datum: '2026-08-01T00:00:00.000', Beleg: '003', Bezeichnung: 'Synthetic journal', Beschreibung: 'Zusatztext Wechselgeld', Einzahlung: '5', Auszahlung: '3' })];
  data.Tagesbericht = [cashRaw('Tagesbericht', { ZBon: '001', KoBeschreibung: 'Synthetic daily', Bondatum: '2026-08-01T00:00:00.000', Filialid: '18', Einnahmen: '12', Ausgaben: '0' })];
  const built = await f.cash.build(data); await f.cash.activate(f.cash.request(built.id));
  for (const [kind, description] of [['daily', 'Synthetic daily'], ['journal', 'Synthetic journal']]) {
    const result = await f.plain.run(f.get, w => w.search(f.query({ kind, snapshot: built.manifest.fileSha256 })));
    assert.equal(result.items.length, 1); assert.equal(result.items[0].description, description);
    assert.equal(result.items[0].time, null); assert.equal(result.items[0].timeStatus, 'date_only');
    if (kind === 'journal') assert.equal(result.items[0].descriptionSupplement, 'Zusatztext Wechselgeld');
    assert.equal(result.totals, null); assert.ok(result.coverage.issues.includes('SEPARATE_CASH_DATA_NOT_SALES'));
    const documents = await f.plain.run(f.get, async w => {
      const search = await w.receipts.search(f.query({ kind, query: 'Synthe*' }));
      assert.equal(search.items.length, 1); assert.equal(search.items[0].description, description); assert.equal(search.items[0].gross, null);
      assert.equal(search.items[0].time, null); assert.equal(search.items[0].dateTime, null);
      if (kind === 'journal') {
        assert.equal(search.items[0].descriptionSupplement, 'Zusatztext Wechselgeld');
        assert.equal((await w.receipts.search(f.query({ kind, query: 'Wechselgeld' }))).items.length, 1);
      }
      assert.equal(search.items[0].personnel, undefined);
      return w.receipts.documents({ ids: [search.items[0].id] });
    });
    assert.equal(documents.items[0].inflow, kind === 'daily' ? '12.000000000000' : '5');
    assert.equal(documents.items[0].outflow, kind === 'daily' ? '0.000000000000' : '3');
    if (kind === 'journal') assert.equal(documents.items[0].descriptionSupplement, 'Zusatztext Wechselgeld');
    const granted = f.session.permissions;
    f.session.permissions = granted.filter(p => p !== 'sales:history:finance:read');
    await assert.rejects(f.plain.run(f.get, w => w.receipts.documents({ ids: [documents.items[0].id] })), e => e.code.startsWith('IMPORT_'));
    f.session.permissions = granted;
  }
}));
