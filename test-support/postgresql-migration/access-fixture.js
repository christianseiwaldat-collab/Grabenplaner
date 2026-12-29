'use strict';
// Feeds rows to the Access loader the way the file reader does.
const C = require('../../lib/data-import-contract');
const { TABLES } = require('../../lib/persistence/postgresql/sales/access-tables');
const { createAccessLoader } = require('../../lib/access-load');
const { sourceOccurrences } = require('../../lib/tradefoto-history-profiles');
async function loadRows(client, kind, contents, { sha = C.fingerprint(contents), declared = {}, stopAfter = null, usedLines = null, ownerId = '00001', clock, page = 2, beforeComplete = null } = {}) {
  const loader = createAccessLoader({ client, kind, ownerId, ...(clock ? { clock } : {}) });
  await loader.receive({ type: 'manifest', kind, fileSha256: sha, bytes: 4096, tables: TABLES[kind].map(t => ({ name: t.name, profileHash: t.profile.fingerprint, declaredRows: 0 })) });
  if (usedLines) await loader.receive({ type: 'used-goods', lines: usedLines, unchecked: 0 });
  let total = 0;
  for (const table of TABLES[kind]) {
    // A complete source sends every column of a table and counts equal invoice lines.
    const occurrences = table.source ? sourceOccurrences(table.profile) : null;
    const rows = (contents[table.name] || []).map((row, i) => ({ ...row, ...(occurrences ? { _source_occurrence: occurrences.next(row) } : {}), ...(table.profile.keyFields.includes('_source_snapshot_sha256') ? { _source_snapshot_sha256: sha, _source_row: i + 1 } : {}) }));
    total += rows.length;
    await loader.receive({ type: 'table', name: table.name, expectedRows: rows.length, declaredRows: declared[table.name] ?? rows.length });
    for (let i = 0; i < rows.length; i += page) await loader.receive({ type: 'rows', name: table.name, startRow: i + 1, rows: rows.slice(i, i + page) });
    if (stopAfter === table.name) return null;
    await loader.receive({ type: 'table-complete', name: table.name });
  }
  if (beforeComplete) await beforeComplete(loader);
  await loader.receive({ type: 'complete', tables: TABLES[kind].length, rows: total });
  return loader.result();
}
// Only the application role is used: the import needs no further rights.
async function withLoads(client, kinds, work) {
  const relations = kinds.flatMap(kind => TABLES[kind].map(table => table.relation));
  const used = (await client.query('SELECT count(*)::int n FROM integration.access_loads WHERE kind=ANY($1)', [kinds])).rows[0].n;
  if (used) throw new Error('The test refuses a database that already holds imported files');
  try { return await work(); }
  finally {
    await client.query('ROLLBACK').catch(() => {});
    for (const relation of relations) await client.query(`DELETE FROM ${relation}`);
    if (kinds.includes('cash')) await client.query('DELETE FROM kassa.access_cash_bindings');
    for (const table of ['access_findings', 'access_active', 'access_loads']) await client.query(`DELETE FROM integration.${table} WHERE kind=ANY($1)`, [kinds]);
  }
}
module.exports = { loadRows, withLoads };
