'use strict';
const { Client } = require('pg');
const { configuration, verifyEnvironment } = require('../core/environment');
const { SEARCH_PATH } = require('./layout');
const { mapPostgresqlError } = require('../provider');
// Errors of the database get the code of any other GP query, so that a lost
// connection is tried again. Errors of the file keep their own.
function loadError(error) {
  const code = String(error?.code ?? '');
  if (/^(?:IMPORT|PERSISTENCE)_/u.test(code) || error instanceof TypeError) return error;
  if (!code && /^Connection terminated/u.test(error?.message || '')) return mapPostgresqlError(Object.assign(new Error('connection'), { code: '08006' }), { operation: 'access-load' });
  return /^[0-9A-Z]{5}$/u.test(code) || /^E[A-Z]+$/u.test(code) || error?.message === 'Query read timeout' ? mapPostgresqlError(error, { operation: 'access-load' }) : error;
}
// Same role, address and checks as the application. Only the time limits are
// those of a file import; each statement still ends on its own.
async function openSalesLoadConnection(options) {
  const { max, min, idleTimeoutMillis, allowExitOnIdle, maxLifetimeSeconds, ...settings } = configuration({ ...options, domain: 'sales', purpose: 'app' });
  const client = new Client({ ...settings, application_name: 'gp-access-load', statement_timeout: 600000, query_timeout: 610000,
    idle_in_transaction_session_timeout: 120000, options: '-c lock_timeout=30000 -c transaction_timeout=0' });
  client.on('error', () => {});
  try {
    await client.connect();
    await verifyEnvironment(client, { domain: 'sales', purpose: 'app', binding: options.binding });
    await client.query('SET search_path=' + SEARCH_PATH);
    return client;
  } catch (error) { await client.end().catch(() => {}); throw mapPostgresqlError(error, { operation: 'access-load' }); }
}
module.exports = { openSalesLoadConnection, loadError };
