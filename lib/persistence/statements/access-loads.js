'use strict';
const { definePersistenceStatement } = require('../contract');
const nullable = kind => ({ kind, nullable: true });
const def = (id, operation, parameters, columns = {}) => definePersistenceStatement({ id: 'access-loads.' + id, operation, parameters, columns });
const LOAD = Object.freeze({ kind: 'text', load: 'safe_integer', fileSha256: 'text', bytes: 'safe_integer', ownerId: 'text', status: 'text',
  createdAt: 'utc_timestamp', finishedAt: nullable('utc_timestamp'), activatedAt: nullable('utc_timestamp'), info: 'text' });
const S = Object.freeze({
  active: def('active', 'queryOne', { kind: 'text' }, { load: 'safe_integer', previous: nullable('safe_integer'), revision: 'safe_integer' }),
  states: def('states', 'queryAll', {}, { kind: 'text', load: 'safe_integer', previous: nullable('safe_integer'), revision: 'safe_integer' }),
  get: def('get', 'queryOne', { kind: 'text', load: 'safe_integer' }, LOAD),
  // Another file of this kind whose takeover or undo has not finished.
  unfinished: def('unfinished', 'queryOne', { kind: 'text', load: 'safe_integer' }, { load: 'safe_integer' }),
  status: def('status', 'execute', { kind: 'text', load: 'safe_integer', status: 'text', activatedAt: nullable('utc_timestamp') }),
  publication: def('publication', 'execute', { kind: 'text', load: 'safe_integer', publication: 'json' }),
  insertActive: def('active.insert', 'execute', { kind: 'text', load: 'safe_integer' }),
  updateActive: def('active.update', 'execute', { kind: 'text', load: 'safe_integer', previous: nullable('safe_integer'), revision: 'safe_integer' }),
});
module.exports = { ACCESS_LOAD_STATEMENTS: S, ACCESS_LOAD_COLUMNS: LOAD };
