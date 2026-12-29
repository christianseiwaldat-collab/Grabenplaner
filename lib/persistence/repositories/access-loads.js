'use strict';
// The takeover of a loaded Access file. Readers notice only the one row that
// names the active load; everything else was written before.
const C = require('../../data-import-contract');
const { ACCESS_LOAD_STATEMENTS: L } = require('../statements/access-loads');
const one = async (tx, statement, parameters) => { if ((await tx.execute(statement, parameters)).rowsAffected !== 1) C.fail('IMPORT_CONCURRENT_CHANGE', 409); };
async function readLoad(tx, kind, load) {
  const row = await tx.queryOne(L.get, { kind, load });
  if (!row) C.fail('IMPORT_SOURCE_NOT_FOUND', 404);
  return { ...row, info: JSON.parse(row.info) };
}
const activeLoad = (tx, kind) => tx.queryOne(L.active, { kind });

async function activateLoad(tx, { kind, load, approved = false, at }) {
  const active = await activeLoad(tx, kind), next = await readLoad(tx, kind, load);
  if (next.status === 'held' && !approved) C.fail('IMPORT_DECISION_GATE', 409);
  if (!['loaded', 'held', 'applying', 'withdrawn'].includes(next.status) || next.info.base !== (active?.load ?? 0)) C.fail('IMPORT_STATE_CONFLICT', 409);
  if (active) await one(tx, L.status, { kind, load: active.load, status: 'superseded', activatedAt: null });
  await one(tx, L.status, { kind, load, status: 'active', activatedAt: C.utc(at) });
  if (active) await one(tx, L.updateActive, { kind, load, previous: active.load, revision: active.revision });
  else await one(tx, L.insertActive, { kind, load });
  return { kind, load, previous: active?.load ?? null, revision: (active?.revision ?? 0) + 1 };
}
// Undo returns to the load before. The withdrawn load stays complete until the
// next import, so that the same takeover can be repeated without its file.
async function rollbackLoad(tx, { kind }) {
  const active = await activeLoad(tx, kind);
  if (!active?.previous) C.fail('IMPORT_UNDO_UNAVAILABLE', 409);
  await one(tx, L.status, { kind, load: active.load, status: 'withdrawn', activatedAt: null });
  await one(tx, L.status, { kind, load: active.previous, status: 'active', activatedAt: null });
  await one(tx, L.updateActive, { kind, load: active.previous, previous: null, revision: active.revision });
  return { kind, load: active.previous, withdrawn: active.load, revision: active.revision + 1 };
}
module.exports = { activeLoad, readLoad, activateLoad, rollbackLoad };
