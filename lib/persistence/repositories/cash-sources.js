'use strict';
// Every reader of cash data starts here. As soon as a cash file was taken over
// into the plain Access tables it is used; until then the sealed one stays.
const { createCashPublications } = require('./cash-publications');
const { createAccessCashPublications } = require('./access-cash-publications');
const { CASH_PUBLICATION_STATEMENTS: S } = require('../statements/cash-publications');
const { activeLoad } = require('./access-loads');
function createCashSources(options) {
  const sealed = createCashPublications(options);
  if (options.access.getCapabilities?.().providerId !== 'postgresql') return sealed;
  const plain = createAccessCashPublications(options), of = id => plain.owns(id) ? plain : sealed;
  return Object.freeze({
    async state(tx) { return await plain.state(tx) || sealed.state(tx); },
    async active(tx) { return await plain.active(tx) || sealed.active(tx); },
    load: (tx, id) => of(id).load(tx, id),
    reference: (tx, id, kind, value) => of(id).reference(tx, id, kind, value),
    references: (tx, dataset, reader, kind, after, limit) => of(dataset.row.id).references(tx, dataset, reader, kind, after, limit),
    verifyFilterBindings: (tx, publication, kind) => of(publication.row.id).verifyFilterBindings(tx, publication, kind),
    referenceKey: sealed.referenceKey,
    // The first plain file continues with the assignments of the sealed one.
    async apply(tx, actor, load, projection, options = {}) {
      const former = await plain.active(tx) ? null : await sealed.active(tx);
      return plain.apply(tx, actor, load, projection, { ...options,
        before: former && { data: former.data, bindings: kind => sealed.verifyFilterBindings(tx, former, kind) } });
    },
    rollback: tx => plain.rollback(tx),
  });
}
// Changes with every takeover and every undo, without opening the source.
async function cashRevision(access, tx, scopeId) {
  const plain = access.getCapabilities?.().providerId === 'postgresql' ? await activeLoad(tx, 'cash') : null;
  return plain ? [plain.load, plain.revision] : (await tx.queryOne(S.state, { scopeId }))?.revision || 0;
}
module.exports = { createCashSources, cashRevision };
