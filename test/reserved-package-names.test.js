"use strict";

const test = require("node:test"), assert = require("node:assert/strict");
const crypto = require("node:crypto"), fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const read = name => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const FILES = ["server-tools/linux/lib/verify-package.js", "server-tools/linux/install-grabenplaner-server.sh",
  "server-tools/package/New-GrabenplanerLinuxServerPackage.ps1", "server-tools/windows/New-GrabenplanerServerPackage.ps1"];
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const listed = source => source.match(/reservedNames = (?:\[|@\()([^\])]+)/)[1].match(/[a-f0-9]{64}/g);
const sizes = source => source.match(/(?:const size of \[|\$size in @\()([\d, ]+)/)[1].split(",").map(Number);

test("every package check refuses the same reserved names without spelling them out", () => {
  const expected = listed(read(FILES[0]));
  assert.equal(expected.length, 4);
  for (const name of FILES) {
    assert.deepEqual(listed(read(name)), expected, name);
    assert.deepEqual(sizes(read(name)), [10, 11, 12], name);
  }
});

test("a reserved name is found inside a path, with or without separators", () => {
  const source = read(FILES[0]), rule = source.match(/^function isForbiddenRuntimePath\([^]*?^\}/m)[0];
  const forbidden = names => vm.runInNewContext(`const backupRuntimeScripts = new Set();
    ${rule.replace(/reservedNames = \[[^\]]+\]/, () => `reservedNames = ${JSON.stringify(names.map(digest))}`)}
    isForbiddenRuntimePath`, { crypto });
  const check = forbidden(["musterkamera"]);
  for (const name of ["public/musterkamera-logo.svg", "public/muster-kamera/logo.svg", "public/Muster_Kamera.png", "lib/xmusterkamerax.js"]) assert.equal(check(name), true, name);
  for (const name of ["public/app.js", "lib/kamera.js", "public/muster.svg"]) assert.equal(check(name), false, name);
});
