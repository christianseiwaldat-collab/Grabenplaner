"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { createAmuStorage } = require("../lib/amu-storage");
const root = path.resolve(__dirname, "..");
const runtimeEntries = ["backup.js", "lib/backup-maintenance.js", "scripts/run-background-backup.js", "scripts/manage-local-backup-archive.js",
  "services/planning-optimizer/service.py", "services/planning-optimizer/requirements.txt"];
const excluded = ["scripts/postgresql/qualify-load.js", "scripts/unapproved.js", "scripts/run-background-backup.js/extra",
  "scripts/run-background-backup.js.env", ".env", "data/private.db", "tmp/report.json", "import-jobs/private.source",
  "services/other-service.py", "services/planning-optimizer/.env", "services/planning-optimizer/__pycache__/service.pyc", ".venv-planning/Scripts/python.exe"];
function verifierPolicy(sourceRoot = root) {
  const source = fs.readFileSync(path.join(sourceRoot, "server-tools/linux/lib/verify-package.js"), "utf8");
  const definitions = [source.match(/^const backupRuntimeScripts = new Set\([\s\S]*?^\]\);/m)?.[0] || ""];
  for (const name of ["isAllowedRuntimePath", "isForbiddenRuntimePath"]) {
    const definition = source.match(new RegExp(`^function ${name}\\([^]*?^\\}`, "m"))?.[0];
    assert.ok(definition, name); definitions.push(definition);
  }
  return vm.runInNewContext(`${definitions.join("\n")}\n({ accepts: p => isAllowedRuntimePath(p) && !isForbiddenRuntimePath(p) });`, { crypto: require("node:crypto") });
}
test("server verifier permits the exact backup entrypoints and still rejects other scripts and data", () => {
  const policy = verifierPolicy();
  for (const name of runtimeEntries) assert.equal(policy.accepts(name), true, name);
  for (const name of excluded) assert.equal(policy.accepts(name), false, name);
});

test("both Windows package builders carry the exact backup entrypoints without admitting arbitrary scripts", {
  skip: process.platform !== "win32",
}, () => {
  for (const builder of ["server-tools/package/New-GrabenplanerLinuxServerPackage.ps1", "server-tools/windows/New-GrabenplanerServerPackage.ps1"]) {
    const source = fs.readFileSync(path.join(root, builder), "utf8");
    const functions = ["Test-ExcludedRelativePath", "Test-AllowedTrackedRuntimePath"].map(name => {
      const definition = source.match(new RegExp(`^function ${name}\\([^]*?^\\}`, "m"))?.[0];
      assert.ok(definition, name); return definition;
    }).join("\n");
    const names = [...runtimeEntries, ...excluded];
    const script = `${functions}\n$values = @(${names.map(name => `'${name}'`).join(",")})\n@($values | ForEach-Object { -not (Test-ExcludedRelativePath $_) -and (Test-AllowedTrackedRuntimePath $_) }) | ConvertTo-Json -Compress`;
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { encoding: "utf8", windowsHide: true, timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), names.map(name => runtimeEntries.includes(name)), builder);
  }
});


test("current server package excludes application SQLite and offline migration implementations", () => {
  const policy = verifierPolicy();
  for (const relative of ["lib/persistence/sqlite/provider.js", "lib/persistence/sqlite/operations/maintenance.js",
    "lib/persistence/postgresql/transfer/history.js", "lib/f18-loan-migration.js", "lib/usb-profile-database.js",
    "test-support/legacy-baseline.js", "server-tools/linux/postgresql/migration-host.js"])
    assert.equal(policy.accepts(relative), false, relative);
  for (const relative of ["lib/persistence/postgresql/application.js", "lib/persistence/catalogs/application-catalog.js",
    "lib/database-lock-linux.py", "lib/retired-database-operation.js"])
    assert.equal(policy.accepts(relative), true, relative);
});

test("package verifier rejects SQLite loaders even under a newly introduced allowed filename", () => {
  const source=fs.readFileSync(path.join(root,"server-tools/linux/lib/verify-package.js"),"utf8");
  const definition=source.match(/^function assertPostgresqlOnlySource\([^]*?^\}/m)?.[0];
  assert.ok(definition);
  const check=vm.runInNewContext(definition+"\nassertPostgresqlOnlySource");
  for(const statement of ["require('node:sqlite')", "require('node:sqlite3')", "require('sqlite')", "require('sqlite3')",
    "require('./persistence/sqlite/provider')", "require('/absolute/persistence/sqlite/provider')",
    "require('../sqlite/provider')", "require('./sqlite/provider')", "require('../.././sqlite')", "import('better-sqlite3')"])
    assert.throws(()=>check("lib/new-module.js",statement),/SQLite-Ausfuehrung/);
  assert.doesNotThrow(()=>check("lib/database-lock.js","const file = 'compatibility.server-lock.sqlite';"));
  assert.doesNotThrow(()=>check("lib/new-module.js","require('pg'); require('./persistence/catalogs/application-catalog');"));
  for(const request of ["sqlite-policy", "persistence/sqlite-schema", "./sqlite3-helper", "./x/sqlite-policy", "node:better-sqlite3"])
    assert.doesNotThrow(()=>check("lib/new-module.js",`require('${request}')`),request);
  const deepPrefix="../".repeat(20000);
  assert.throws(()=>check("lib/new-module.js",`require('${deepPrefix}sqlite/provider')`),/SQLite-Ausfuehrung/);
  assert.doesNotThrow(()=>check("lib/new-module.js",`require('${deepPrefix}sqlite-compatible/helper')`));
});

test("every admitted server module keeps its literal relative dependencies inside the PostgreSQL package", () => {
  const policy=verifierPolicy(), source=fs.readFileSync(path.join(root,"server-tools/linux/lib/verify-package.js"),"utf8");
  const definition=source.match(/^function assertPostgresqlOnlySource\([^]*?^\}/m)?.[0];
  const check=vm.runInNewContext(definition+"\nassertPostgresqlOnlySource");
  const errors=[];let checked=0;
  function inspect(relative) {
    for(const entry of fs.readdirSync(path.join(root,relative),{withFileTypes:true})) {
      const file=path.posix.join(relative,entry.name);
      if(!policy.accepts(file))continue;
      if(entry.isDirectory()){inspect(file);continue;}
      if(!entry.isFile()||!file.endsWith(".js"))continue;
      const text=fs.readFileSync(path.join(root,file),"utf8");checked++;
      assert.doesNotThrow(()=>check(file,text),file);
      for(const match of text.matchAll(/require\(\s*["'](\.[^"']+)["']\s*\)/g)) {
        let target=path.posix.normalize(path.posix.join(path.posix.dirname(file),match[1]));
        for(const suffix of [".js",".json","/index.js"])
          if(fs.existsSync(path.join(root,target+suffix))){target+=suffix;break;}
        if(!policy.accepts(target))errors.push(`${file} -> ${target}`);
      }
    }
  }
  inspect("lib");inspect("server-tools");
  assert.ok(checked>600,"the admitted module tree must actually be inspected");
  assert.deepEqual(errors,[]);
});
