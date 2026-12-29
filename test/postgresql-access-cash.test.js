'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { Client } = require('pg');
const { withSalesFixture } = require('../test-support/postgresql-migration/sales-fixture');
const { cashFixture, raw, actor, TIME, TABLES } = require('../test-support/postgresql-migration/cash-fixture');
const { loadRows, withLoads } = require('../test-support/postgresql-migration/access-fixture');
const { answers } = require('../test-support/postgresql-migration/cash-comparison');
const { createCashSources } = require('../lib/persistence/repositories/cash-sources');
const { prepareTradeFotoHistoryRow } = require('../lib/tradefoto-history-profiles');
const { CASH_SOURCE_POLICIES } = require('../lib/cash-source-policies');
const { packLines } = require('../lib/tradefoto-used-goods');
const { IMPORT_MASTER_STATEMENTS: M } = require('../lib/persistence/statements/import-master-data');
const R = require('../lib/tradefoto-sales-rules');
const live = { skip: process.env.GP_PG_MIGRATION_LIVE !== '1' };
const BRANCHES = [{ id: '18', label: 'Branch 18' }, { id: '05', label: 'Branch 05' }, { id: '0', label: 'Warehouse' }], STAFF = ['2', '3'];
const flags = Object.fromEntries(R.STATUS_FIELDS.map(key => [key, false]));

// Branch 0, missing and unknown branches, leading zeros, staff 0, unassigned
// and returning customers, a receipt without lines, several cash desks.
function contents() {
  const heads = [], lines = [], places = ['18', '05', '0', '00', '70', '99', '90', '5'], sellers = ['2', '3', '0', null, '44'], customers = [null, '0', '31', '000031', '77'];
  for (let n = 1; n <= 48; n++) {
    const key = { Bonnr: String(n), Filialid: places[n % places.length], Kassenid: String(n % 2), Bondatum: `2026-0${1 + n % 6}-1${n % 4}T00:00:00.000` };
    const positions = n % 11 ? 1 + n % 3 : 0;
    heads.push(raw('Umsatz_KASSE', { ...key, RechnungsBetrag: String(120 * positions), VerkäuferID: sellers[n % 5], KUND_NR: customers[(n * 3) % 5], RechnungsNr: n % 7 ? null : String(9000 + n) }));
    for (let i = 0; i < positions; i++) lines.push(raw('Umsatz_Kasse_Details', { ...key, ...flags, RepID: '00000000-0000-0000-0000-' + String(n * 100 + i).padStart(12, '0'),
      EAN: ['42', '000042', '4549292254600', '0', null][(n + i) % 5], VKMenge: '1', VK_Preis: '120', MWST: '20', Sortiment: 130, UMarke: 'Marke "Ä" \\ 1', RohertragDM: '20.000000000001',
      Verkäuferid: sellers[(n + i) % 5], Artikelbezeichnung: 'Artikel ' + n + '.' + i, Bestandsfilialid: '18' }));
  }
  const Tagesbericht = [raw('Tagesbericht', { Bondatum: null }), ...places.map((Filialid, i) => raw('Tagesbericht', { ZBon: String(i), Bondatum: '2026-03-0' + (i + 1) + 'T00:00:00.000', Filialid, Kassenid: '1', Einnahmen: '10.5', Rang: i }))];
  const KassenJournal = places.map((Filiale, i) => raw('KassenJournal', { Vorgang: 'V' + i, Filiale, Datum: '2026-04-0' + (i + 1) + 'T00:00:00.000' }));
  return { KassenJournal, Umsatz_KASSE: heads, KassenJournal_Details: KassenJournal.map(row => raw('KassenJournal_Details', { ...row, Beleg: '1', Einzahlung: '5' })), Tagesbericht, Umsatz_Kasse_Details: lines };
}
const targets = tx => ({ execute: (...args) => tx.execute(...args),
  queryOne: (s, p) => s === M.location ? Promise.resolve(BRANCHES.some(b => b.id === p.id) ? { id: p.id, active: true } : null)
    : s === M.employee ? Promise.resolve(STAFF.includes(p.id) ? { id: p.id, active: true } : null)
      : s === M.crmGet ? Promise.resolve(p.id === 'K31' ? { id: 'K31', active: true, revision: 1 } : null) : tx.queryOne(s, p),
  queryAll: (s, p) => s === M.locationTargets ? Promise.resolve(BRANCHES.filter(b => (!p.query || b.id === p.query) && b.id > p.after)) : tx.queryAll(s, p) });
const inTransaction = (access, work, readOnly = false) => access.transaction(work, { isolation: 'serializable', readOnly });

async function withCash(work) {
  await withSalesFixture(8, async f => {
    const client = new Client({ connectionString: process.env.GP_SALES_APP_URL }); await client.connect();
    try { await withLoads(client, ['cash'], () => work({ ...f, access: f.postgres, client, cash: cashFixture(f.postgres, f.protection),
      sources: createCashSources({ access: f.postgres, protection: f.protection, scopeId: actor.scopeId, policies: [CASH_SOURCE_POLICIES[0]], clock: () => TIME }) })); }
    finally { await client.end(); }
  });
}
async function publishSealed(f, data, usedLines) {
  const manifest = f.cash.manifest(data), id = f.protection.digest(['sealed', manifest.fileSha256]);
  await f.cash.store.begin(id, manifest); await f.cash.store.saveUsedGoods(id, packLines(usedLines));
  for (const table of TABLES) {
    const rows = data[table.name] || []; await f.cash.store.startTable(id, table.name, rows.length);
    if (rows.length) await f.cash.store.append(id, table.name, 1, rows.map((row, i) => prepareTradeFotoHistoryRow('cash', table.name, row, { fileSha256: manifest.fileSha256, rowNumber: i + 1 })));
    await f.cash.store.finishTable(id, table.name);
  }
  let summary = await f.cash.store.seal(id, { tables: TABLES.length, rows: Object.values(data).reduce((n, rows) => n + rows.length, 0) });
  while (summary.status === 'reviewing') summary = await f.cash.store.review(id);
  // One explicit assignment of staff and customers, as a person sets it in GP.
  const input = { sourceId: id, expectedRevision: 0, label: 'Kasse · 2026-09-12', policyId: CASH_SOURCE_POLICIES[0].id, resolveArticles: true, mappings: [
    ...['18', '05', '0'].map(sourceId => ({ kind: 'FILIALEN', sourceId, targetId: sourceId, historical: false })), { kind: 'FILIALEN', sourceId: '00', targetId: '0', historical: false },
    ...STAFF.map(sourceId => ({ kind: 'MITARBEITER', sourceId, targetId: sourceId, historical: false })), { kind: 'KUNDEN', sourceId: '31', targetId: 'K31', historical: true }] };
  const { planHash } = await inTransaction(f.access, tx => f.cash.publications.plan(targets(tx), actor, input, f.cash.projection, 's'));
  await inTransaction(f.access, tx => f.cash.publications.activate(targets(tx), actor, input, f.cash.projection, 's', planHash));
  return { id, fileSha256: manifest.fileSha256 };
}
const question = { sellers: ['2', '3'], customers: ['K31', 'K77', '000031'], articles: ['42', '000042', '4549292254600', 'missing'], locations: ['18', '05', '0', '99'] };
const customerReferenceReader = async (_tx, customerId) => customerId === 'K77' ? { status: 'linked', targetId: 'K77', sourceId: '77', revisionFingerprint: 'r' } : null;
const ask = (f, extra = {}) => inTransaction(f.access, async tx => {
  const publication = await f.sources.active(targets(tx));
  return { publication, ...await answers(targets(tx), { publications: f.sources, publication, customerReferenceReader }, { ...question, ...extra }) };
}, true);

test('the plain Access tables answer every cash question exactly like the sealed rows', live, () => withCash(async f => {
  const data = contents(), usedLines = [2, 3, 17];
  const sealed = await publishSealed(f, data, usedLines), before = await ask(f);
  assert.equal(before.publication.row.datasetId, sealed.id); assert.ok(before.names > 100 && before.heads === 48);
  const load = await loadRows(f.client, 'cash', data, { usedLines, clock: () => new Date(TIME) });
  assert.equal(load.status, 'loaded');
  assert.equal((await inTransaction(f.access, tx => f.sources.active(tx), true)).row.datasetId, sealed.id, 'a loaded file stays invisible');
  // The first plain file continues with the assignments in use. The former
  // import would have offered new numbers as branches of the source.
  await inTransaction(f.access, tx => f.sources.apply(targets(tx), actor, load.load, f.cash.projection));
  const next = { ...await inTransaction(f.access, tx => f.cash.publications.automaticRequest(targets(tx), actor, sealed.id, f.cash.projection, 1), true) };
  await inTransaction(f.access, tx => f.cash.publications.apply(targets(tx), actor, next, f.cash.projection, 's'));
  const after = await ask(f); assert.equal(after.publication.dataset.row.slot, 1);
  const expected = await inTransaction(f.access, async tx => { const publication = await f.cash.publications.active(targets(tx));
    return answers(targets(tx), { publications: f.cash.publications, publication, customerReferenceReader }, question); }, true);
  assert.deepEqual(Object.keys(after.result), Object.keys(expected.result));
  for (const key of Object.keys(expected.result)) assert.deepEqual(after.result[key], expected.result[key], key);
  assert.ok(Object.values(expected.result.receipts).some(value => value.includes('"usedGoods":true')));
  assert.ok(expected.result.issues.length && expected.result.online.length);
}));

test('a later cash file replaces the state, undo restores it and one faulty line stops the file', live, () => withCash(async f => {
  const data = contents(), publish = async (rows, options) => {
    const load = await loadRows(f.client, 'cash', rows, options); await inTransaction(f.access, tx => f.sources.apply(targets(tx), actor, load.load, f.cash.projection)); return load; };
  await publish(data); const first = await ask(f);
  const later = structuredClone(data); later.Umsatz_KASSE[0].RechnungsBetrag = '999'; later.Umsatz_Kasse_Details.splice(5, 1);
  const load = await publish(later), { inserted, ended } = load.info.tables.Umsatz_Kasse_Details; assert.deepEqual([inserted, ended], [0, 1]);
  const second = await ask(f); assert.notDeepEqual(second.result, first.result);
  assert.notEqual(second.publication.row.id, first.publication.row.id);
  await assert.rejects(loadRows(f.client, 'cash', { ...later, Umsatz_Kasse_Details: [...later.Umsatz_Kasse_Details, { ...later.Umsatz_Kasse_Details[0], RepID: '00000000-0000-0000-0000-00000000ffff', Bonnr: 'missing' }] }),
    error => error.code === 'IMPORT_HISTORY_PARENT_MISSING' && error.table === 'Umsatz_Kasse_Details' && error.sourceRow === later.Umsatz_Kasse_Details.length + 1);
  assert.deepEqual((await ask(f)).result, second.result, 'a refused file changes nothing');
  await inTransaction(f.access, tx => f.sources.rollback(tx));
  const restored = await ask(f); assert.deepEqual(restored.result, first.result); assert.equal(restored.publication.row.id, first.publication.row.id);
}));
