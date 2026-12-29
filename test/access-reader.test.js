'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { CURRENCY_FILE, REVIEWED_SHA256, REPLACEMENT } = require('../lib/access-reader');
const file = path.join(__dirname, '..', 'node_modules', ...CURRENCY_FILE.split('/').filter(Boolean));

test('the fast currency conversion belongs to the installed library file', () => {
  const source = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(crypto.createHash('sha256').update(source).digest('hex'), REVIEWED_SHA256);
});

test('the fast currency conversion returns the text of the library', async () => {
  const { readCurrency } = await import(pathToFileURL(file).href);
  const fast = (await import('data:text/javascript,' + encodeURIComponent(REPLACEMENT))).readCurrency;
  const bytes = value => { const b = Buffer.alloc(8); b.writeBigInt64LE(value); return b; };
  const edges = [0n, 1n, -1n, 9999n, -9999n, 10000n, -10000n, 10001n, 255n, 256n, -256n, 123400n, 2n ** 63n - 1n, -(2n ** 63n), -(2n ** 63n) + 1n];
  const samples = [...edges.map(bytes), ...Array.from({ length: 2000 }, () => crypto.randomBytes(8)),
    ...Array.from({ length: 2000 }, () => bytes(BigInt(crypto.randomInt(-50000000, 50000000))))];
  for (const sample of samples) {
    const before = Buffer.from(sample);
    assert.equal(fast(sample), readCurrency(sample), sample.toString('hex'));
    assert.deepEqual(sample, before);
  }
});

// A fresh process, because this file already loaded the library's own version.
const inFreshProcess = code => execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim();
const probe = "import(require('node:url').pathToFileURL(" + JSON.stringify(file) + ").href).then(m=>console.log(m.readCurrency.toString().includes('readBigInt64LE')))";

test('the reader uses the fast conversion', () => {
  assert.equal(inFreshProcess("require('./lib/access-reader').openAccessFile(Buffer.alloc(8192)).catch(()=>{}).then(()=>" + probe + ')'), 'true');
});

test('an unreviewed library file keeps its own conversion', () => {
  assert.equal(inFreshProcess("const c=require('node:crypto'),h=c.createHash;c.createHash=(...a)=>{const x=h(...a),d=x.digest.bind(x);x.digest=e=>e==='hex'?'0'.repeat(64):d(e);return x;};"
    + "require('./lib/access-reader').openAccessFile(Buffer.alloc(8192)).catch(()=>{}).then(()=>" + probe + ')'), 'false');
});
