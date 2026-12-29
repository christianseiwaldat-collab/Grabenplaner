'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { Client } = require('pg');
const { withReportFixture } = require('../test-support/postgresql-migration/report-fixture');
const { loadRows, withLoads } = require('../test-support/postgresql-migration/access-fixture');
const T = require('../test-support/postgresql-migration/trade-comparison');
const { insightFixture, rights } = require('../test-support/trade-insights-fixture');
const { createTradeInsightRuntime } = require('../lib/persistence/repositories/trade-insights');
const { adoptFormerRecords } = require('../lib/persistence/repositories/access-former');
const { createAccessLoader } = require('../lib/access-load');
const { activateLoad, rollbackLoad } = require('../lib/persistence/repositories/access-loads');
const KINDS = ['trade', 'bestell', 'weum', 'inventur', 'lieferantenrechnungen'];

// Every question with a different answer, and the first of them in detail.
function same(actual, expected, title) {
  const different = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].filter(key => JSON.stringify(actual[key]) !== JSON.stringify(expected[key]));
  if (different.length) assert.deepEqual(actual[different[0]], expected[different[0]], title + ' ' + different.length + ' different: ' + different.slice(0, 30).join(' '));
  assert.deepEqual(different, []);
}
test('orders, movements, stock, stocktakes, invoices and repairs answer alike from sealed records and plain tables', { skip: !process.env.GP_CORE_MIGRATOR_URL }, async () => {
  await withReportFixture(async f => {
    await f.core.migrator.query('SET ROLE gp_core_owner');
    await f.core.migrator.query("INSERT INTO gp.cost_centers(id,code,name,type,cost_center_type_id) VALUES('cc19','19','Synthetic 19','branch','branch'); INSERT INTO gp.locations(id,name,active,cost_center_id) VALUES('19','Synthetic 19',1,'cc19')");
    await f.core.migrator.query('RESET ROLE');
    const scopeId = 'synthetic-migration', source = await insightFixture({ access: f.access, protection: f.protection, scopeId, ownerId: '00001', seedBase: false, clock: () => T.TIME });
    const article = await T.seedMasters(source, f.access), contents = T.complete(T.tradeContents()), next = T.nextContents(contents);
    await T.seedSealed(source, contents);
    const runtime = createTradeInsightRuntime({ ...f.runtimeOptions, today: () => '2026-09-18' }), session = { employeeNumber: '00001', permissions: rights, scopes: [] };
    // Staff of one branch without prices, customers or unassigned locations.
    const narrow = { ...session, permissions: rights.filter(right => !/company|cost|customer|finance|unassigned/u.test(right)), scopes: [{ locationId: '18' }] };
    const as = who => (kind, query) => runtime.run(async () => who, kind, query);
    const detail = Object.fromEntries([['company', session], ['branch', narrow]].map(([name, who]) => ['article ' + name, () => require('../lib/sales-article-detail-source')
      .loadSalesArticleDetailData({ access: f.access, vault: f.vault, scopeId, article, projection: { read: true }, session: who }).then(value => value.branchStock)]));
    const branchDetail = require('../lib/branch-article-detail').createBranchArticleDetail({ access: f.access, vault: f.vault, scopeId });
    detail['branch window'] = () => branchDetail('005479', { accountId: '00001', locationId: '18' }).then(value => ({ stocks: value.stocks, stockAt: value.stockAt }));
    // A state saved before the change must be found again afterwards.
    const repair = (await as(session)('repairs', { query: 'Werkstatt 1' })).rows[0];
    await as(session)('repair-save', { id: repair.id, state: 'collected', expectedRevision: 0 });
    const older = (await as(session)('repairs', { query: 'Werkstatt 2' })).rows.find(row => row.documentNumber !== repair.documentNumber);
    await f.access.transaction(tx => require('../lib/persistence/repositories/trade-annotations').annotations({ protection: f.protection, scopeId }).write(tx, 'repair', [older.id], { state: 'ready', changedAt: T.TIME, actor: '00001' }, 0, '00001'));

    const sealed = await T.tradeAnswers({ run: as(session), detail }), sealedNarrow = await T.tradeAnswers({ run: as(narrow) });
    const answered = Object.values(sealed.result).filter(value => value.rows?.length).length;
    assert.ok(answered > 100, 'The questions must find rows, got ' + answered);
    assert.ok(sealed.seen.every(id => !id.startsWith('access.')));
    // The sealed records name the file of the last change, the plain tables the
    // newest file that contains the row. Only that date may differ afterwards.
    const dates = ['snapshotAt', 'sourceDate', 'sourceDates', 'importedAt', 'olderSource', 'headerSourceDate', 'sourceAt'];
    await T.seedSealed(source, next, T.LATER);
    const sealedNext = await T.tradeAnswers({ run: as(session), detail, hidden: dates });
    const client = new Client({ connectionString: process.env.GP_SALES_APP_URL }); await client.connect();
    const take = (kind, load, approved) => f.access.transaction(tx => activateLoad(tx, { kind, load, approved, at: T.TIME }), { isolation: 'serializable' });
    try {
      await withLoads(client, KINDS, async () => {
        const first = async (kind, values, at) => {
          const adopt = loader => adoptFormerRecords({ access: f.access, protection: f.protection, scopeId, ownerId: '00001', kind, loader, heartbeat: async () => {} });
          return loadRows(client, kind, values, { sha: T.shaOf(values), clock: () => new Date(at), page: 50, beforeComplete: adopt });
        };
        const wipe = async () => { await client.query('DELETE FROM integration.access_active'); for (const kind of KINDS) await createAccessLoader({ client, kind, ownerId: '00001' }).discard(0); assert.equal((await client.query('SELECT count(*)::int n FROM integration.access_loads')).rows[0].n, 0); };
        const store = async (values, at, sha = tables => T.shaOf(tables)) => {
          for (const kind of KINDS) await take(kind, (await loadRows(client, kind, values[kind], { sha: sha(values[kind]), clock: () => new Date(at), page: 50 })).load, true);
        };
        // A faulty stock row in the very first plain file: the former picture stays.
        const faulty = tables => ({ ...tables, ARTIKEL_FILIALEN: [...tables.ARTIKEL_FILIALEN, { ...tables.ARTIKEL_FILIALEN[0], EAN: '4711', FBestand: 'viel' }] });
        const stockOf = () => T.tradeAnswers({ run: as(session), only: ['inventory'] }), sealedStock = await stockOf(); assert.ok(Object.values(sealedStock.result).some(value => value.rows?.length));
        await take('trade', (await loadRows(client, 'trade', faulty(contents.trade), { clock: () => new Date(T.TIME), page: 50 })).load, true);
        same((await stockOf()).result, sealedStock.result, 'held stock:');
        // The first plain file is a later one. Rows that only earlier files
        // contained come from the former storage, with the date of their file.
        for (const kind of KINDS) if (kind !== 'trade') await take(kind, (await first(kind, next[kind], T.LATER)).load, true);
        await take('trade', (await loadRows(client, 'trade', next.trade, { clock: () => new Date(T.LATER), page: 50 })).load, true);
        const latest = await T.tradeAnswers({ run: as(session), detail, hidden: dates });
        assert.ok(latest.seen.filter(id => id.startsWith('access.')).length > 200); same(latest.result, sealedNext.result, 'only the later file:');
        const oldOrder = (await as(session)('orders', { query: '7' })).rows[0]; assert.equal(oldOrder.sourceDate, T.TIME);
        assert.ok((await client.query('SELECT count(*)::int n FROM integration.access_loads WHERE load<=0')).rows[0].n >= 2);
        await wipe();
        await store(contents, T.TIME);
        const open = await T.tradeAnswers({ run: as(session), detail }), openNarrow = await T.tradeAnswers({ run: as(narrow) });
        assert.ok(open.seen.length > 200 && open.seen.filter(id => id.startsWith('access.')).length > 200, 'The plain tables must have answered');
        same(open.result, sealed.result, 'company:'); same(openNarrow.result, sealedNarrow.result, 'branch:');
        // The database itself hands out only the stock of the requested branches.
        await f.access.transaction(async tx => {
          const history = require('../lib/persistence/repositories/trade-history').createTradeHistory({ access: f.access, tx, protection: f.protection, scopeId, ownerId: '00001', reads: () => true });
          for (const wanted of [['18'], ['19', '5']]) {
            const rows = await history.branchStock({ locationId: '', branches: wanted.map(sourceId => ({ sourceId })), limit: 200 });
            const found = await Promise.all(rows.map(async row => (await history.document(row)).fields.FilialID));
            assert.deepEqual([...new Set(found)].sort(), [...wanted].sort());
          }
        });
        const flips = contents.bestell.Reparatur.filter((row, i) => i % 10 !== 6).map((row, i) => i % 4 === 1 ? row.ReparaturNr + '/' + row.FilialId : null);
        const changed = (await as(session)('repairs', { query: 'Werkstatt' })).rows.find(row => flips.includes(row.documentNumber + '/' + row.sourceLocation));
        await store(next, T.LATER);
        const openNext = await T.tradeAnswers({ run: as(session), detail, hidden: dates });
        same(openNext.result, sealedNext.result, 'next file:');
        // An identifier shown before the import leads to the document as it is now.
        const [before, now] = [open, openNext].map(answers => answers.result[JSON.stringify(['repair', changed.documentNumber, changed.sourceLocation])]);
        assert.notEqual(before.sourceStatus, now.sourceStatus);
        assert.equal((await as(session)('repair-detail', { id: changed.id })).sourceStatus, now.sourceStatus);
        const kept = (await as(session)('orders', { query: '7' })).rows[0], current = (await as(session)('orders', { query: '8' })).rows[0];
        assert.deepEqual([kept.sourceDate, current.sourceDate], [T.TIME, T.LATER], 'A kept order names the last file that contained it');
        const stateOf = (answers, row) => answers.result[JSON.stringify(['repair', row.documentNumber, row.sourceLocation])].gpStatus;
        for (const answers of [sealed, open, openNext]) assert.deepEqual([stateOf(answers, repair), stateOf(answers, older)], ['collected', 'ready']);
        // Undo shows the file before, without reading it again.
        for (const kind of KINDS) await f.access.transaction(tx => rollbackLoad(tx, { kind }), { isolation: 'serializable' });
        const undone = await T.tradeAnswers({ run: as(session), only: ['orders', 'movements', 'article-history', 'stocktakes', 'supplier-invoices', 'inventory', 'repairs', 'repair-detail'] }), again = Object.keys(undone.result);
        assert.ok(again.length > 40); same(undone.result, Object.fromEntries(again.map(key => [key, open.result[key]])), 'undone:');
        // Later on the picture before stays, with its own date.
        const plainStock = await stockOf(); await take('trade', (await loadRows(client, 'trade', faulty(next.trade), { clock: () => new Date(T.LATER), page: 50 })).load, true);
        same((await stockOf()).result, plainStock.result, 'held later:');
        console.log(JSON.stringify({ qualification: 'plain-trade-tables', questions: Object.keys(sealed.result).length + Object.keys(sealedNarrow.result).length, withRows: answered }));
      });
    } finally { await client.end(); }
  }, { warmWorkers: false });
});
