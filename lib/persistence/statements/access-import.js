'use strict';
// What the takeover of a loaded Access file needs besides the readers: changed
// master rows with their former content, the article rows of the file, findings.
const { definePersistenceStatement } = require('../contract');
const { definitions } = require('../../tradefoto-full-import-source');
const nullable = kind => ({ kind, nullable: true });
const def = (id, operation, parameters, columns = {}) => definePersistenceStatement({ id: 'access-import.' + id, operation, parameters, columns });
const PAGE = Object.freeze({ load: 'safe_integer', after: 'safe_integer', limit: 'safe_integer' });
const ROW = Object.freeze({ row: 'safe_integer', payload: 'text' });
// Rows without a key of their own are never master records. They are read
// from the plain table of the newest file.
const MASTERS = Object.freeze(definitions('trade').flatMap((definition, index) => definition.master && !definition.profile.keyFields.includes('_source_snapshot_sha256')
  ? [Object.freeze({ name: definition.name, profile: definition.profile, fields: Object.freeze(definition.profile.fields.map(field => field.source)),
    changed: def('changed.' + index, 'queryAll', PAGE, { ...ROW, former: nullable('text') }) })] : []));
const S = Object.freeze({
  // Only rows that the file itself contains, not those kept from earlier files.
  articles: def('articles', 'queryAll', PAGE, ROW),
  aliases: def('aliases', 'queryAll', PAGE, ROW),
  aliasOwners: def('alias-owners', 'queryAll', { load: 'safe_integer', keys: 'json' }, { alias: 'text', article: 'text' }),
  articlesByNumber: def('articles-by-number', 'queryAll', { load: 'safe_integer', keys: 'json' }, ROW),
  findings: def('findings', 'queryAll', { kind: 'text', load: 'safe_integer', table: 'text', after: 'safe_integer', limit: 'safe_integer', duplicates: 'boolean' },
    { rowNumber: 'safe_integer', code: 'text', detail: 'text' }),
  newestTrade: def('newest-trade', 'queryOne', {}, { load: 'safe_integer' }),
  newestLoads: def('newest-loads', 'queryAll', { ownerId: 'text' }, { kind: 'text', fileSha256: 'text', createdAt: 'utc_timestamp' }),
  approve: def('approve', 'execute', { kind: 'text', load: 'safe_integer', approval: 'json' }),
});
module.exports = { ACCESS_IMPORT_STATEMENTS: S, ACCESS_MASTER_TABLES: MASTERS };
