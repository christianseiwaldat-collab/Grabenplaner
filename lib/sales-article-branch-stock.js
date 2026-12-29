'use strict';
const C = require('./data-import-contract');
const M = require('./tradefoto-master-profiles');
const { IMPORT_MASTER_STATEMENTS: S } = require('./persistence/statements/import-master-data');
const { createTradeHistory } = require('./persistence/repositories/trade-history');
const { decimal } = require('./branch-article-basis');
const Q = require('./persistence/repositories/import-reader-cache');
const {prefetch} = require('./sales-article-reader-batch');
const {loadSalesArticleBranchOrders} = require('./sales-article-branch-orders');
async function loadSalesArticleBranchStock({ access, tx, protection, reader, article, scopeId, session, deferOrderDetails = false }) {
  const sourceInstance = 'tradefoto-trade';
  const history = createTradeHistory({ access, tx, protection, scopeId, ownerId: 'article-catalog',
    reads: (table, dataClass) => dataClass === null ? table === 'ARTIKEL_FILIALEN' : dataClass === 'internal_business' });
  const run = await history.source('ARTIKEL_FILIALEN');
  if (!run) return { rows: [], sourceAt: null };
  const master = await Q.read(tx,S.find, { scopeId,
    identityHash: M.masterIdentity(protection, { scopeId, sourceInstance }, 'ARTIKEL_STAMM', [article.sourceArticleKey]) });
  const records = await history.articleStock({ number: article.sourceArticleKey, productId: article.productId }, 101);
  if (records.length > 100) C.fail('BRANCH_ARTICLE_STOCK_LIMIT', 413);
  const grouped = new Map(), values = [];
  for (const record of records) {
    const f = (await history.document(record)).fields;
    if (f.EAN !== article.sourceArticleKey) C.fail('IMPORT_HISTORY_INTEGRITY');
    values.push(f);
  }
  const locationKeys = [...new Set(values.flatMap(f => String(f.FilialID ?? '') === '00' ? ['00','0'] : [String(f.FilialID ?? '')]).filter(Boolean))];
  const locations = await prefetch(tx,S.find,locationKeys.map(id => ({scopeId,
    identityHash:M.masterIdentity(protection,{scopeId,sourceInstance},'FILIALEN',[id])})));
  await prefetch(tx,S.segments,locations.filter(Boolean).map(location => ({recordId:location.id})));
  for (const f of values) {
    const id = String(f.FilialID ?? '');
    if (!id) continue;
    let location = await reader.byKey(tx, 'FILIALEN', [id], ['FName']);
    if (!location && id === '00') location = await reader.byKey(tx, 'FILIALEN', ['0'], ['FName']);
    grouped.set(id, { id, name: location?.FName || null, quantity: grouped.has(id) ? null : decimal(f.FBestand),
      ordered: grouped.has(id) ? null : decimal(f.Bestellt),
      ambiguous: grouped.has(id), updatedAt: f.Bestandsänderungsdatum || null });
  }
  const stock = [...grouped.values()].sort((a,b) => a.id.localeCompare(b.id, 'de', { numeric: true }) || (a.id < b.id ? -1 : 1));
  return { rows: await loadSalesArticleBranchOrders({ access, tx, protection, article, scopeId,
    masterRecordId: master?.id || '', rows: stock, session, deferDetails: deferOrderDetails }), sourceAt: run.manifest.snapshotAt };
}
module.exports = { loadSalesArticleBranchStock };
