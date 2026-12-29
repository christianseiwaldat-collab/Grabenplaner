'use strict';
const C = require('../../data-import-contract');
const { ACCESS_MASTERS: S } = require('../statements/access-masters');
const { ACCESS_LOAD_STATEMENTS: L } = require('../statements/access-loads');
// A transaction sees one state of the takeovers, so it is read once.
const known = new WeakMap();
function plainLoads(access, tx) {
  if (access?.getCapabilities?.().providerId !== 'postgresql') return Promise.resolve(new Map());
  if (!known.has(tx)) known.set(tx, tx.queryAll(L.states, {}).then(states => new Map(states.filter(state => state.kind !== 'cash').map(state => [state.kind, state]))));
  return known.get(tx);
}
const plainTrade = async (access, tx) => (await plainLoads(access, tx)).get('trade') || null;
async function everyRow(tx, statement, load, maximum) {
  const result = [];
  for (let after = 0; ;) {
    const rows = await tx.queryAll(statement, { load, after, limit: 5000 });
    for (const { row, ...value } of rows) result.push(value);
    if (result.length > maximum) C.fail('IMPORT_REPORT_METADATA_LIMIT', 413);
    if (rows.length < 5000) return result;
    after = rows.at(-1).row;
  }
}
async function articleNotes(tx, load, article) {
  const rows = await tx.queryAll(S.notes, { load, article, limit: 10001 });
  if (rows.length > 10000) C.fail('IMPORT_REPORT_METADATA_LIMIT', 413);
  const file = await tx.queryOne(L.get, { kind: 'trade', load });
  return { available: true, sourceAt: file.createdAt, items: rows.filter(row => row.text.trim()).map(({ row, date, text, person }) => ({ date: date || null, text, person: person ?? null, ordinal: row })) };
}
const brands = async (tx, load, maximum) => (await everyRow(tx, S.brands, load, maximum)).map(({ brand }) => ({ Marke: brand }));
const orderNumbers = async (tx, load, maximum) => [...await everyRow(tx, S.orderNumbers, load, maximum), ...await everyRow(tx, S.supplierNumbers, load, maximum)];
module.exports = { plainLoads, plainTrade, articleNotes, brands, orderNumbers };
