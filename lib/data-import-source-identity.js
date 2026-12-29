'use strict';
// One file of one owner is one source. In the plain Access tables it is a
// source of its own, because the same file may still exist in the former
// storage. Backup, retention and import must all agree on this.
const ACCESS_STORAGE = 'access-tables-v1';
const sourceIdentity = (protection, { scopeId, ownerId }, { kind, fileSha256, storage }) =>
  protection.digest(['source', { scopeId, ownerId }, kind, fileSha256, ...(storage === ACCESS_STORAGE ? [storage] : [])]);
module.exports = { ACCESS_STORAGE, sourceIdentity };
