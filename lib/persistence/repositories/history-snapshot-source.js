'use strict';
const C = require('../../data-import-contract');
const H = require('../../tradefoto-history-profiles');
const { SOURCES } = require('../statements/trade-insights');
const { DATA_IMPORT_STATEMENTS: DS } = require('../statements/data-import');
async function latestHistorySource(tx, { scopeId, sourceInstance, source = 'trade', table, protection, limit = 100 }) {
  const groups = await Promise.all(H.profilesFor(source, table).map(profile => tx.queryAll(SOURCES,
    { scopeId, profileHash: profile.fingerprint, limit })));
  const found = groups.flat().filter(run => ['applied', 'purged'].includes(run.status) && run.manifest.sourceInstance === sourceInstance)
    .sort((a, b) => b.manifest.snapshotAt.localeCompare(a.manifest.snapshotAt) || b.createdAt.localeCompare(a.createdAt))[0];
  if (!found) return null;
  const profile = H.profileFor(source, table, found.profileHash);
  const expected = protection.digest(['run', C.VERSION, { scopeId: found.scopeId, ownerId: found.ownerId }, profile.fingerprint, found.manifest, found.attemptId]);
  if (found.id !== expected || !C.equal(found.profile, profile) || found.receivedCount !== found.manifest.expectedRows) C.fail('IMPORT_HISTORY_INTEGRITY');
  if (H.usesSnapshotMembership(profile)) await require('./import-history-snapshots').createHistorySnapshots({ protection }).publication(tx, found);
  return found;
}
function assertSnapshotVersion(value, run) {
  const profile = H.profileFor('trade', run.profile.sourceTable, run.profileHash);
  if (H.usesSnapshotMembership(profile)) {
    if (value.snapshot?.runId !== run.id || value.snapshot.fileSha256 !== run.manifest.fileSha256
      || value.snapshot.snapshotAt !== run.manifest.snapshotAt) C.fail('IMPORT_HISTORY_INTEGRITY');
  } else if (value.provenance.fileSha256 !== run.manifest.fileSha256) C.fail('IMPORT_HISTORY_INTEGRITY');
}
// What a list reads for this source: every stored record of a keyed table, the
// records of the stable profile, or only the rows of this one file.
function historySelection(run, source, table) {
  if (H.tableFor(source, table).keys) return null;
  const profile = H.profileFor(source, table, run.profileHash);
  return H.usesOccurrenceIdentity(profile) ? profile.fingerprint : run.manifest.fileSha256;
}
// An unchanged line keeps its first version, so its provenance cannot tell
// whether the latest file still contains it. The staged rows of the latest
// applied run can: retention never removes them before a newer complete import.
async function inLatestSource(tx, protection, run, value) {
  const profile = H.profileFor('trade', run.profile.sourceTable, run.profileHash);
  if (!H.usesOccurrenceIdentity(profile) || run.status === 'purged') return true;
  const key = [value.fields.Rechnungsnr, value.fields.aid, C.integer(value.sourceOccurrence, 1)];
  // The same identity the import engine stores with every staged row.
  const identityHash = protection.digest(['identity', run.scopeId, profile.sourceSystem, run.manifest.sourceInstance,
    profile.sourceTable, profile.entity, profile.keyFields, key]);
  return !!await tx.queryOne(DS.findIdentity, { runId: run.id, identityHash });
}
module.exports = { latestHistorySource, assertSnapshotVersion, historySelection, inLatestSource };
