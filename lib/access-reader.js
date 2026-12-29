'use strict';
const crypto = require('node:crypto');
const nodeModule = require('node:module');

// mdb-reader converts every currency value digit by digit. That single step
// took about 85 percent of the reading time of the cash database. The
// replacement decodes the same eight bytes as one integer and returns the
// identical text. It is used only for the exact library file it was compared
// with; any other version keeps the library's own conversion.
const CURRENCY_FILE = '/mdb-reader/lib/node/data/currency.js';
const REVIEWED_SHA256 = '38e623665ddb647ad834151fdeb8b9c9d02780fee12a1af3d2dc87bb27187340';
const REPLACEMENT = `export function readCurrency(buffer) {
  const value = buffer.readBigInt64LE(0), negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(5, '0');
  return (negative ? '-' : '') + digits.slice(0, -4) + '.' + digits.slice(-4);
}
`;
const reviewed = source => crypto.createHash('sha256')
  .update(Buffer.from(source).toString('utf8').replace(/\r\n/g, '\n')).digest('hex') === REVIEWED_SHA256;
let loading = null;

function load(url, context, nextLoad) {
  const result = nextLoad(url, context);
  return url.split('?')[0].endsWith(CURRENCY_FILE) && result.source && reviewed(result.source)
    ? { ...result, source: REPLACEMENT } : result;
}
function loadReader() {
  loading ??= (async () => {
    const hooks = typeof nodeModule.registerHooks === 'function' ? nodeModule.registerHooks({ load }) : null;
    try { return (await import('mdb-reader')).default; } finally { hooks?.deregister(); }
  })();
  return loading;
}
async function openAccessFile(buffer, password = '') { return new (await loadReader())(buffer, { password }); }

module.exports = { CURRENCY_FILE, REVIEWED_SHA256, REPLACEMENT, openAccessFile };
