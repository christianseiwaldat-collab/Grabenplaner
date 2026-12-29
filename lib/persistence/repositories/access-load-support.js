'use strict';
// An Access file is copied into its tables over a connection of its own: long
// writes that no reader sees must not hold a pooled connection of GP.
const C = require('../../data-import-contract');
const openers = new WeakMap();
function enableAccessLoads(access, open, translate = error => error) { openers.set(access, { open, translate }); }
const supportsAccessLoads = access => openers.has(access);
async function withLoadConnection(access, work) {
  const opener = openers.get(access); if (!opener) C.fail('IMPORT_COMPOSITION_INVALID');
  const client = await opener.open();
  try { return await work(client); } catch (error) { throw opener.translate(error); } finally { await client.end().catch(() => {}); }
}
module.exports = { enableAccessLoads, supportsAccessLoads, withLoadConnection };
