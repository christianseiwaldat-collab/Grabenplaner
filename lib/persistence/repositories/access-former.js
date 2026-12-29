'use strict';
// The first plain file of a kind replaces the sealed records of all earlier
// files. Tables that keep rows a later file no longer contains would lose
// exactly those rows, because they exist only there. They are copied once,
// together with the file they came from.
const H = require('../../tradefoto-history-profiles');
const { TABLES } = require('../postgresql/sales/access-tables');
const { IMPORT_HISTORY_STATEMENTS: S } = require('../statements/import-history');
const { createSealedHistoryStore } = require('./sealed-history-store');
const PAGE = 5000, DOCUMENTS = 100;

async function adoptFormerRecords({ access, protection, scopeId, ownerId, kind, loader, heartbeat }) {
  const read = work => access.transaction(work, { isolation: 'serializable', readOnly: true }), sourceInstance = 'tradefoto-' + kind;
  for (const table of TABLES[kind]) {
    if (!table.keep || !table.source) continue;
    const missing = new Map();
    for (let after = ''; ;) {
      await heartbeat();
      const page = await read(tx => tx.queryAll(S.list, { scopeId, sourceInstance, source: 'trade', sourceTable: table.name, after, limit: PAGE, snapshot: null }));
      for (const record of page) missing.set(record.identityHash, record.id);
      if (page.length < PAGE) break; after = page.at(-1).id;
    }
    if (!missing.size) continue;
    for await (const keys of loader.keys(table.name)) { await heartbeat(); for (const key of keys) missing.delete(H.historyIdentity(protection, { scopeId, sourceInstance }, 'trade', table.name, key)); }
    const ids = [...missing.values()].sort();
    for (let i = 0; i < ids.length; i += DOCUMENTS) {
      await heartbeat();
      await loader.adopt(table.name, await read(async tx => {
        const sealed = createSealedHistoryStore({ access, tx, protection, scopeId, ownerId, reads: () => true }), rows = [];
        for (const id of ids.slice(i, i + DOCUMENTS)) {
          const { fields, provenance } = await sealed.document(await sealed.record(table.name, id));
          rows.push({ fields, file: { fileSha256: provenance.fileSha256, snapshotAt: provenance.snapshotAt, importedAt: provenance.importedAt } });
        }
        return rows;
      }));
    }
  }
}
module.exports = { adoptFormerRecords };
