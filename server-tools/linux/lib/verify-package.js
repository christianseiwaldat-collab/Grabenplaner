"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const runtimeOnly = process.argv[2] === "--runtime-contract";
const root = path.resolve(process.argv[runtimeOnly ? 3 : 2] || "");
const manifestPath = path.join(root, "grabenplaner-server-manifest.json");
const runtimeSchemaPath = path.join(root, "server-tools", "linux", "runtime-schema.json");
const offsiteSchemaPath = path.join(root, "server-tools", "linux", "offsite", "module-schema.json");
const hardeningSchemaPath = path.join(root, "server-tools", "linux", "hardening", "module-schema.json");
const backupRuntimeScripts = new Set([
  "scripts/run-background-backup.js",
  "scripts/manage-local-backup-archive.js",
]);
const expectedOffsiteArtifacts = [
  "server-tools/linux/offsite/grabenplaner-offsite-application-smoke.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-assurance.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-check.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-pre-update.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-prepare.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-read-secret.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-rclone-wrapper.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-recovery-set.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-rebind-rclone.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-restore-test.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-switch-target.sh",
  "server-tools/linux/offsite/grabenplaner-offsite-upload.sh",
  "server-tools/linux/offsite/install-grabenplaner-offsite.sh",
  "server-tools/linux/offsite/lib/offsite-common.sh",
  "server-tools/linux/offsite/lib/offsite-contract.js",
  "server-tools/linux/offsite/lib/application-smoke.js",
  "server-tools/linux/offsite/lib/assurance-history.js",
  "server-tools/linux/offsite/lib/assurance-control-broker.js",
  "server-tools/linux/offsite/lib/maintenance-schedule-broker.js",
  "server-tools/linux/offsite/lib/deploy-deferral.js",
  "server-tools/linux/offsite/lib/offsite-target-broker.js",
  "server-tools/linux/offsite/lib/offsite-rclone-policy.js",
  "server-tools/linux/offsite/lib/offsite-restore-verify.js",
  "server-tools/linux/offsite/lib/offsite-retention-verify.js",
  "server-tools/linux/offsite/lib/offsite-stage.js",
  "server-tools/linux/offsite/lib/offsite-status.js",
  "server-tools/linux/offsite/lib/offsite-setup-rclone-wrapper.sh",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-application-smoke.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-assurance.timer.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-assurance@.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-assurance-control.socket.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-assurance-control@.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-target-control.socket.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-target-control@.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-check.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-check.timer.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-prepare.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-restore-test.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-restore-test.timer.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-upload.service.in",
  "server-tools/linux/offsite/systemd/grabenplaner-offsite-upload.timer.in",
  "server-tools/linux/offsite/uninstall-grabenplaner-offsite.sh",
  "server-tools/linux/offsite/test-grabenplaner-offsite.sh",
];

const expectedRecoveryArtifacts = [
  "server-tools/linux/recovery/grabenplaner-recovery.sh",
  "server-tools/linux/recovery/lib/recovery-apply.js",
  "server-tools/linux/recovery/lib/recovery-metadata.js",
  "server-tools/linux/recovery/lib/recovery-verify.js",
  "server-tools/linux/recovery/lib/recovery-shared.js",
  "server-tools/linux/postgresql/preflight-install.js",
];

const expectedHostControlArtifacts = [
  "server-tools/linux/host-control/lib/host-reboot-broker.js",
  "server-tools/linux/host-control/systemd/grabenplaner-host-control.socket.in",
  "server-tools/linux/host-control/systemd/grabenplaner-host-control@.service.in",
  "server-tools/linux/host-control/systemd/grabenplaner-host-reboot.service.in",
];
const hostControlPrefix = "server-tools/linux/host-control/";
const expectedHostControlDirectories = new Set(["lib", "systemd"]);

const hardeningPrefix = "server-tools/linux/hardening/";
const expectedHardeningArtifacts = [
  "server-tools/linux/hardening/grabenplaner-host-security.sh",
  "server-tools/linux/hardening/install-grabenplaner-host-hardening.sh",
  "server-tools/linux/hardening/lib/hardening-common.sh",
  "server-tools/linux/hardening/lib/hardening-contract.js",
  "server-tools/linux/hardening/lib/hardening-policy.js",
  "server-tools/linux/hardening/module-schema.json",
  "server-tools/linux/hardening/systemd/grabenplaner-host-security-audit.service.in",
  "server-tools/linux/hardening/systemd/grabenplaner-host-security-audit.timer.in",
  "server-tools/linux/hardening/systemd/grabenplaner-host-security-rollback.service.in",
  "server-tools/linux/hardening/systemd/grabenplaner-host-security-rollback.timer.in",
  "server-tools/linux/hardening/templates/00-grabenplaner-hardening.conf",
  "server-tools/linux/hardening/templates/60grabenplaner-auto-upgrades",
  "server-tools/linux/hardening/templates/60grabenplaner-unattended-upgrades",
  "server-tools/linux/hardening/templates/60-grabenplaner-journald.conf",
  "server-tools/linux/hardening/templates/60-grabenplaner-sysctl.conf",
  "server-tools/linux/hardening/test-grabenplaner-host-hardening.sh",
  "server-tools/linux/hardening/uninstall-grabenplaner-host-hardening.sh",
];
const expectedHardeningDirectories = new Set(["lib", "systemd", "templates"]);

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function ordinalCompare(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function safeRelativePath(value) {
  const relative = String(value || "");
  if (!relative || relative.includes("\\") || relative.startsWith("/") || relative.includes("\0")) return false;
  const parts = relative.split("/");
  return parts.every((part) => part && part !== "." && part !== "..");
}

function isAllowedRuntimePath(relative) {
  const topLevelFiles = new Set([
    "server.js", "backup.js", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
    "README.md", "LICENSE.md", "SECURITY.md", "SERVERBETRIEB.md", "POSTGRESQL-ONLY.md",
  ]);
  return topLevelFiles.has(relative)
    || backupRuntimeScripts.has(relative)
    || relative === "services/planning-optimizer/service.py"
    || relative === "services/planning-optimizer/requirements.txt"
    || relative.startsWith("lib/")
    || relative.startsWith("public/")
    || relative.startsWith("server-tools/");
}

function isForbiddenRuntimePath(relative) {
  if (backupRuntimeScripts.has(relative)) return false;
  const normalized = relative.toLowerCase();
  if (/^(lib\/persistence\/sqlite\/|lib\/persistence\/postgresql\/transfer\/|test-support\/|server-tools\/windows\/|server-tools\/package\/)/.test(normalized)) return true;
  if (["lib/f18-loan-migration.js", "lib/usb-profile-database.js",
    "lib/persistence/postgresql/operations/paired-development.js", "lib/persistence/postgresql/operations/paired-pitr.js",
    "server-tools/linux/postgresql/migration-host.js", "server-tools/linux/postgresql/capture-final-source.py",
    "server-tools/linux/postgresql/migrate-grabenplaner-postgresql.sh"].includes(normalized)) return true;
  const top = normalized.split("/", 1)[0];
  if ([".git", ".github", ".devcontainer", "backups", "data", "demo", "docs", "import-jobs", "node_modules", "output", "release", "runtime", "scripts", "test", "tmp", "usb-backups"].includes(top)) return true;
  if (/(^|\/)(\.env($|\.)|\.npmrc$|\.pnpm-store($|\/)|__pycache__($|\/))/.test(normalized)) return true;
  if (/\.(db|sqlite|sqlite3|amu|pfx|p12|pem|key|crt)$/.test(normalized)) return true;
  if (/(^|\/)(branding-kits?|customer-branding|kundenbranding)(\/|$)/.test(normalized)) return true;
  // Names of the operating company must not enter a neutral package. Only their
  // digests are kept here; separators inside a name do not matter.
  const reservedNames = ["bebecc90cfe124c8a7d8c7fe57b5e594413f59eb6890d6252747ce1eb70efd53", "78cac6444162750fafdb433da107b55cf9897979cc946ce911cc6a5ed7470db4", "013c12c626a30b84bf5edba55cf7b53d541ceb62947b216b45b0cbaab35e1279", "e33282f9c321de106f521b0da421904fa9b9941528c9a00143d5f4ca2f26213f"];
  const letters = normalized.replace(/[^a-z]/g, "");
  for (const size of [10, 11, 12]) {
    for (let start = 0; start + size <= letters.length; start += 1) {
      if (reservedNames.includes(crypto.createHash("sha256").update(letters.slice(start, start + size)).digest("hex"))) return true;
    }
  }
  return false;
}

function assertPostgresqlOnlySource(relative, source) {
  if (!/\.(?:c?js|mjs)$/.test(relative)) return;
  const imports = source.matchAll(/\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)|\bfrom\s*["']([^"']+)["']/g);
  for (const entry of imports) {
    const request = entry[1] || entry[2];
    const moduleName = request.startsWith("node:") ? request.slice(5) : request;
    const segments = request.split("/");
    let providerPath = false;
    for (let index = 0; index + 1 < segments.length; index += 1) {
      if (segments[index] === "persistence" && segments[index + 1] === "sqlite") providerPath = true;
    }
    let relativePrefix = 0;
    while (segments[relativePrefix] === "." || segments[relativePrefix] === "..") relativePrefix += 1;
    const relativeSqlite = relativePrefix > 0 && segments[relativePrefix] === "sqlite";
    if (moduleName === "sqlite" || moduleName === "sqlite3" || request === "better-sqlite3" || providerPath || relativeSqlite) {
      throw new Error(`SQLite-Ausfuehrung ist im PostgreSQL-Serverpaket nicht freigegeben: ${relative}`);
    }
  }
}

function walk(directory, prefix = "") {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const target = path.join(directory, entry.name);
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) throw new Error(`Symbolische Links sind im Serverpaket nicht erlaubt: ${relative}`);
    // The frozen production graph is installed and qualified separately. Only
    // its real top-level directory is outside the source-package manifest.
    if (!prefix && entry.name === "node_modules") {
      if (!stat.isDirectory()) throw new Error("Der separate Abhaengigkeitsbaum ist kein Verzeichnis: node_modules");
      continue;
    }
    if (stat.isDirectory()) files.push(...walk(target, relative));
    else if (stat.isFile()) files.push(relative);
    else throw new Error(`Unzulaessiger Dateityp im Serverpaket: ${relative}`);
  }
  return files;
}

function assertExactHardeningTree() {
  const moduleRoot = path.join(root, "server-tools", "linux", "hardening");
  const moduleStat = fs.lstatSync(moduleRoot);
  if (!moduleStat.isDirectory() || moduleStat.isSymbolicLink()) {
    throw new Error("Der optionale Hardening-Modulordner ist unzulaessig.");
  }
  const expectedFiles = new Set(expectedHardeningArtifacts.map((relative) => relative.slice(hardeningPrefix.length)));
  const actualFiles = new Set();
  const actualDirectories = new Set();
  function inspect(directory, prefix = "") {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const target = path.join(directory, entry.name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) throw new Error(`Symbolischer Link im Hardening-Modul: ${relative}`);
      if (stat.isDirectory()) {
        if (!expectedHardeningDirectories.has(relative)) {
          throw new Error(`Nicht manifestiertes Hardening-Verzeichnis: ${relative}`);
        }
        actualDirectories.add(relative);
        inspect(target, relative);
      } else if (stat.isFile()) {
        if (!expectedFiles.has(relative)) throw new Error(`Nicht manifestierte Hardening-Moduldatei: ${relative}`);
        actualFiles.add(relative);
      } else {
        throw new Error(`Unzulaessiger Dateityp im Hardening-Modul: ${relative}`);
      }
    }
  }
  inspect(moduleRoot);
  if (actualFiles.size !== expectedFiles.size || [...expectedFiles].some((relative) => !actualFiles.has(relative))) {
    throw new Error("Der Hardening-Modulbaum enthaelt nicht exakt die freigegebenen Dateien.");
  }
  if (actualDirectories.size !== expectedHardeningDirectories.size
    || [...expectedHardeningDirectories].some((relative) => !actualDirectories.has(relative))) {
    throw new Error("Der Hardening-Modulbaum enthaelt nicht exakt die freigegebenen Verzeichnisse.");
  }
}

function assertExactHostControlTree() {
  const moduleRoot = path.join(root, "server-tools", "linux", "host-control");
  const moduleStat = fs.lstatSync(moduleRoot);
  if (!moduleStat.isDirectory() || moduleStat.isSymbolicLink()) {
    throw new Error("Der Host-Control-Runtimeordner ist unzulaessig.");
  }
  const expectedFiles = new Set(expectedHostControlArtifacts.map((relative) => relative.slice(hostControlPrefix.length)));
  const actualFiles = new Set();
  const actualDirectories = new Set();
  function inspect(directory, prefix = "") {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const target = path.join(directory, entry.name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) throw new Error(`Symbolischer Link im Host-Control-Runtimebaum: ${relative}`);
      if (stat.isDirectory()) {
        if (!expectedHostControlDirectories.has(relative)) {
          throw new Error(`Nicht manifestiertes Host-Control-Verzeichnis: ${relative}`);
        }
        actualDirectories.add(relative);
        inspect(target, relative);
      } else if (stat.isFile()) {
        if (!expectedFiles.has(relative)) throw new Error(`Nicht manifestierte Host-Control-Datei: ${relative}`);
        actualFiles.add(relative);
      } else {
        throw new Error(`Unzulaessiger Dateityp im Host-Control-Runtimebaum: ${relative}`);
      }
    }
  }
  inspect(moduleRoot);
  if (actualFiles.size !== expectedFiles.size || [...expectedFiles].some((relative) => !actualFiles.has(relative))
    || actualDirectories.size !== expectedHostControlDirectories.size
    || [...expectedHostControlDirectories].some((relative) => !actualDirectories.has(relative))) {
    throw new Error("Der Host-Control-Runtimebaum enthaelt nicht exakt die freigegebenen Dateien und Verzeichnisse.");
  }
}

function assertMinimumNode(range) {
  const match = String(range || "").match(/^>=(\d+)\.(\d+)\.(\d+)$/);
  if (!match) throw new Error("minimumNode im Paketmanifest ist ungueltig.");
  const required = match.slice(1).map(Number);
  const current = process.versions.node.split(".").slice(0, 3).map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (current[index] > required[index]) return;
    if (current[index] < required[index]) throw new Error(`Node.js ${range} wird benoetigt; installiert ist ${process.versions.node}.`);
  }
}

function readRuntimeContract() {
  const stat = fs.lstatSync(runtimeSchemaPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Der versionierte Linux-Runtimevertrag fehlt oder ist unzulaessig.");
  const contract = JSON.parse(fs.readFileSync(runtimeSchemaPath, "utf8").replace(/^\uFEFF/, ""));
  if (contract?.format !== "grabenplaner-linux-runtime-contract" || contract?.schemaVersion !== 1
    || !Number.isSafeInteger(contract?.deploymentSchemaVersion) || contract.deploymentSchemaVersion < 1
    || contract?.migrationPolicy !== "explicit-maintenance" || !Array.isArray(contract?.managedArtifacts)
    || contract.managedArtifacts.length < 5 || contract.managedArtifacts.length > 32) {
    throw new Error("Der Linux-Runtimevertrag wird nicht unterstuetzt.");
  }
  const requiredV1 = new Set([
    "server-tools/linux/Caddyfile.in",
    "server-tools/linux/grabenplaner-bootstrap-admin.sh.in",
    "server-tools/linux/grabenplaner-bootstrap.service.in",
    "server-tools/linux/grabenplaner.env.example",
    "server-tools/linux/grabenplaner.service.in",
  ]);
  const requiredV2 = new Set([
    ...requiredV1,
    "server-tools/linux/grabenplaner-monitor.service.in",
    "server-tools/linux/grabenplaner-monitor.timer.in",
  ]);
  const requiredV3 = new Set([
    ...requiredV2,
    ...expectedHostControlArtifacts,
  ]);
  const requiredV4 = requiredV3;
  const artifacts = new Map();
  for (const raw of contract.managedArtifacts) {
    const relative = String(raw || "");
    if (!safeRelativePath(relative) || !relative.startsWith("server-tools/linux/")
      || artifacts.has(relative)) throw new Error(`Ungueltiges Runtime-Artefakt: ${relative || "(leer)"}`);
    const target = path.resolve(root, ...relative.split("/"));
    if (!target.startsWith(`${root}${path.sep}`)) throw new Error("Ein Runtime-Artefakt verlaesst die App-Wurzel.");
    const artifactStat = fs.lstatSync(target);
    if (!artifactStat.isFile() || artifactStat.isSymbolicLink()) throw new Error(`Runtime-Artefakt fehlt oder ist unzulaessig: ${relative}`);
    artifacts.set(relative, sha256File(target));
  }
  const requiredArtifacts = contract.deploymentSchemaVersion === 1 ? requiredV1
    : contract.deploymentSchemaVersion === 2 ? requiredV2
      : contract.deploymentSchemaVersion === 3 ? requiredV3
        : [4, 5, 6].includes(contract.deploymentSchemaVersion) ? requiredV4 : null;
  if ([3, 4, 5, 6].includes(contract.deploymentSchemaVersion)) assertExactHostControlTree();
  if (!requiredArtifacts || artifacts.size !== requiredArtifacts.size
    || [...requiredArtifacts].some((relative) => !artifacts.has(relative))) {
    throw new Error("Der Runtimevertrag enthaelt nicht exakt die freigegebenen Deployment-Artefakte.");
  }
  const fingerprint = crypto.createHash("sha256")
    .update([...artifacts].sort(([left], [right]) => left.localeCompare(right)).map(([relative, hash]) => `${relative}\0${hash}\n`).join(""))
    .digest("hex");
  return {
    schemaVersion: contract.schemaVersion,
    deploymentSchemaVersion: contract.deploymentSchemaVersion,
    migrationPolicy: contract.migrationPolicy,
    fingerprint,
    managedArtifacts: [...artifacts.keys()].sort(),
  };
}

function readOffsiteModuleContract() {
  const stat = fs.lstatSync(offsiteSchemaPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Der optionale Offsite-Modulvertrag fehlt oder ist unzulaessig.");
  const contract = JSON.parse(fs.readFileSync(offsiteSchemaPath, "utf8").replace(/^\uFEFF/, ""));
  const expected = expectedOffsiteArtifacts.filter(relative => contract?.moduleVersion >= 12 || !relative.endsWith("/deploy-deferral.js"));
  if (contract?.format !== "grabenplaner-linux-offsite-module-contract" || contract?.schemaVersion !== 1
    || !(runtimeOnly ? [6, 7, 8, 9, 10, 11, 12, 13] : [13]).includes(contract?.moduleVersion) || contract?.activationPolicy !== "explicit-root-setup"
    || !Array.isArray(contract?.managedArtifacts) || contract.managedArtifacts.length !== expected.length
    || expected.some((relative) => !contract.managedArtifacts.includes(relative))) {
    throw new Error("Der optionale Offsite-Modulvertrag wird nicht unterstuetzt.");
  }
  const artifacts = new Map();
  for (const raw of contract.managedArtifacts) {
    const relative = String(raw || "");
    if (!safeRelativePath(relative) || !relative.startsWith("server-tools/linux/offsite/") || artifacts.has(relative)) {
      throw new Error(`Ungueltiges Offsite-Modulartefakt: ${relative || "(leer)"}`);
    }
    const target = path.resolve(root, ...relative.split("/"));
    if (!target.startsWith(`${root}${path.sep}`)) throw new Error("Ein Offsite-Modulartefakt verlaesst die App-Wurzel.");
    const artifactStat = fs.lstatSync(target);
    if (!artifactStat.isFile() || artifactStat.isSymbolicLink()) throw new Error(`Offsite-Modulartefakt fehlt oder ist unzulaessig: ${relative}`);
    artifacts.set(relative, sha256File(target));
  }
  return {
    schemaVersion: contract.schemaVersion,
    moduleVersion: contract.moduleVersion,
    activationPolicy: contract.activationPolicy,
    installerSha256: artifacts.get("server-tools/linux/offsite/install-grabenplaner-offsite.sh"),
    fingerprint: crypto.createHash("sha256")
      .update([...artifacts].sort(([left], [right]) => left.localeCompare(right)).map(([relative, hash]) => `${relative}\0${hash}\n`).join(""))
      .digest("hex"),
    managedArtifacts: [...artifacts.keys()].sort(),
  };
}

function readHardeningModuleContract() {
  assertExactHardeningTree();
  const stat = fs.lstatSync(hardeningSchemaPath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Der optionale Hardening-Modulvertrag fehlt oder ist unzulaessig.");
  const contract = JSON.parse(fs.readFileSync(hardeningSchemaPath, "utf8").replace(/^\uFEFF/, ""));
  const contractKeys = Object.keys(contract || {}).sort();
  const expectedContractKeys = ["activationPolicy", "format", "managedArtifacts", "moduleVersion", "schemaVersion"];
  if (JSON.stringify(contractKeys) !== JSON.stringify(expectedContractKeys)
    || contract?.format !== "grabenplaner-linux-hardening-module-contract" || contract?.schemaVersion !== 1
    || contract?.moduleVersion !== 1 || contract?.activationPolicy !== "explicit-root-two-session"
    || !Array.isArray(contract?.managedArtifacts) || contract.managedArtifacts.length !== expectedHardeningArtifacts.length
    || expectedHardeningArtifacts.some((relative, index) => contract.managedArtifacts[index] !== relative)) {
    throw new Error("Der optionale Hardening-Modulvertrag wird nicht unterstuetzt.");
  }
  const artifacts = new Map();
  for (const relative of contract.managedArtifacts) {
    if (!safeRelativePath(relative) || !relative.startsWith(hardeningPrefix) || artifacts.has(relative)) {
      throw new Error(`Ungueltiges Hardening-Modulartefakt: ${relative || "(leer)"}`);
    }
    const target = path.resolve(root, ...relative.split("/"));
    if (!target.startsWith(`${root}${path.sep}`)) throw new Error("Ein Hardening-Modulartefakt verlaesst die App-Wurzel.");
    const artifactStat = fs.lstatSync(target);
    if (!artifactStat.isFile() || artifactStat.isSymbolicLink()) throw new Error(`Hardening-Modulartefakt fehlt oder ist unzulaessig: ${relative}`);
    artifacts.set(relative, sha256File(target));
  }
  const sortedArtifacts = [...artifacts].sort(([left], [right]) => ordinalCompare(left, right));
  return {
    format: "grabenplaner-linux-hardening-installed-contract",
    schemaVersion: contract.schemaVersion,
    moduleVersion: contract.moduleVersion,
    schemaSha256: sha256File(hardeningSchemaPath),
    fingerprint: crypto.createHash("sha256")
      .update(sortedArtifacts.map(([relative, hash]) => `${relative}\0${hash}\n`).join(""))
      .digest("hex"),
    files: sortedArtifacts.map(([relative, sha256]) => ({ path: relative.slice(hardeningPrefix.length), sha256 })),
  };
}

function hardeningContractMatches(candidate, expected) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
  const keys = Object.keys(candidate).sort();
  if (JSON.stringify(keys) !== JSON.stringify(["files", "fingerprint", "format", "moduleVersion", "schemaSha256", "schemaVersion"])) return false;
  if (candidate.format !== expected.format || candidate.schemaVersion !== expected.schemaVersion
    || candidate.moduleVersion !== expected.moduleVersion || candidate.schemaSha256 !== expected.schemaSha256
    || candidate.fingerprint !== expected.fingerprint || !Array.isArray(candidate.files)
    || candidate.files.length !== expected.files.length) return false;
  return candidate.files.every((item, index) => {
    const expectedItem = expected.files[index];
    return item && typeof item === "object" && !Array.isArray(item)
      && JSON.stringify(Object.keys(item).sort()) === JSON.stringify(["path", "sha256"])
      && item.path === expectedItem.path && item.sha256 === expectedItem.sha256;
  });
}

function main() {
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Der Paket-Stagingordner ist ungueltig.");
  const runtimeContract = readRuntimeContract();
  if (!runtimeOnly && runtimeContract.deploymentSchemaVersion !== 6) {
    throw new Error("Ein aktuelles PostgreSQL-Serverpaket verlangt den expliziten Core-6-Runtimevertrag.");
  }
  const offsiteModuleContract = readOffsiteModuleContract();
  const hardeningModuleContract = readHardeningModuleContract();
  if (runtimeOnly) {
    process.stdout.write(`${JSON.stringify({ ...runtimeContract, offsiteModule: offsiteModuleContract, hardeningModule: hardeningModuleContract })}\n`);
    return;
  }
  const manifestStat = fs.lstatSync(manifestPath);
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) throw new Error("Das Paketmanifest fehlt oder ist unzulaessig.");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, ""));
  if (manifest.format !== "grabenplaner-server-package" || manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) {
    throw new Error("Das Serverpaket-Manifest wird nicht unterstuetzt.");
  }
  if (manifest.platform !== "linux" || manifest.architecture !== "x64" || manifest.dependenciesMode !== "source-install") {
    throw new Error("Das Paket ist nicht fuer den unterstuetzten Linux-x64-Quellinstallationsmodus bestimmt.");
  }
  if (manifest.nodeRuntimeIncluded !== false || manifest.nodeRuntimeSha256 !== null) {
    throw new Error("Linux-Serverpakete duerfen keine fremde Node-Runtime enthalten.");
  }
  if (!/^pnpm@\d+\.\d+\.\d+$/.test(String(manifest.packageManager || ""))) {
    throw new Error("Die pnpm-Version im Paketmanifest fehlt oder ist ungueltig.");
  }
  if (manifest.minimumNode !== ">=22.13.0" || manifest.packageManager !== "pnpm@11.7.0") {
    throw new Error("Die freigegebenen Node-/pnpm-Laufzeitvorgaben stimmen nicht.");
  }
  if (!/^[0-9a-f]{7,64}$/i.test(String(manifest.sourceCommit || "")) || !Number.isFinite(Date.parse(String(manifest.createdAt || "")))) {
    throw new Error("Quellcommit oder Erstellzeitpunkt im Paketmanifest ist ungueltig.");
  }
  assertMinimumNode(manifest.minimumNode);
  const metadata = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8").replace(/^\uFEFF/, ""));
  if (String(manifest.appVersion || "") !== String(metadata.version || "")) {
    throw new Error("Manifest-Version und package.json-Version stimmen nicht ueberein.");
  }
  if (metadata.packageManager !== manifest.packageManager) throw new Error("package.json und Manifest fordern unterschiedliche pnpm-Versionen.");
  if (JSON.stringify(metadata.grabenplaner?.databaseProviders) !== '["postgresql"]') {
    throw new Error("Das Serverpaket muss ausschliesslich PostgreSQL als Betriebsdatenbank freigeben.");
  }
  if (!["compatible", "required"].includes(metadata.grabenplaner?.passkeysSchemaPolicy)) {
    throw new Error("Die quellgebundene Passkey-Schemarichtlinie fehlt oder ist ungueltig.");
  }
  if (!hardeningContractMatches(manifest.hardeningModule, hardeningModuleContract)) {
    throw new Error("Der Hardening-Fingerprint im Paketmanifest stimmt nicht mit dem separaten Modulvertrag ueberein.");
  }

  const required = [
    'POSTGRESQL-ONLY.md',
    'lib/persistence/postgresql/productive-configuration.js',
    'lib/persistence/postgresql/application.js',
    'lib/persistence/postgresql/operations/runtime.js',
    'lib/persistence/postgresql/operations/status.js',
    'lib/persistence/postgresql/operations/lifecycle.js',
    'lib/persistence/postgresql/operations/cutover.js',
    'lib/persistence/postgresql/contracts/manifest.json',
    'lib/passkey-protocol.js', 'lib/passkey-management.js', 'lib/passkey-authentication.js',
    'lib/passkey-schema-policy.js',
    'lib/persistence/statements/passkeys.js', 'lib/persistence/repositories/passkeys.js',
    'lib/persistence/postgresql/core/passkeys.js', 'lib/persistence/postgresql/core/passkeys-catalog.js',
    'lib/persistence/postgresql/contracts/passkeys-catalog-v1.json',
    'lib/persistence/postgresql/operations/restore-authentication.js',
    'server-tools/linux/lib/session-security-migrate.js',
    'server-tools/linux/lib/passkeys-release-policy.js',
    'server-tools/linux/lib/passkeys-schema-activate.js',
    'server-tools/linux/activate-grabenplaner-passkeys.sh',
    'public/passkeys.html', 'public/passkeys.js', 'public/passkeys.css', 'public/passkey-auth.js', 'public/passkey-auth.css',
    'server-tools/linux/recovery/lib/postgresql-application-smoke.js',
    'server-tools/linux/recovery/lib/postgresql-recovery-worker.js',
    'server-tools/linux/recovery/lib/postgresql-recovery-activity.js',
    'server-tools/linux/recovery/lib/postgresql-recovery-control.js',
    'server-tools/linux/recovery/lib/postgresql-recovery-diagnostics.js',
    'lib/vps-storage-contract.js', 'lib/vps-storage-control.js', 'lib/vps-storage-routes.js',
    'lib/persistence/postgresql/operations/storage-residuals.js', 'lib/persistence/postgresql/operations/import-retention.js',
    ...['control-worker.js', 'storage-worker.js', 'storage-import-run.js', 'storage-import-maintenance.sh', 'host-reboot.js', 'lifecycle-run.js', 'lifecycle-status.js', 'lifecycle-maintenance.sh',
      'managed-contract.js',
      'grabenplaner-postgresql.service.in', 'grabenplaner-application.conf.in',
      'grabenplaner-postgresql-maintenance-recover.service.in', 'recover-maintenance.sh',
      'grabenplaner-postgresql-control.socket.in', 'grabenplaner-postgresql-control@.service.in']
      .map(file => 'server-tools/linux/postgresql/' + file),
    "server.js",
    "backup.js",
    ...backupRuntimeScripts,
    "lib/backup-workspace.js",
    "lib/backup-maintenance.js",
    "lib/background-backup-process.js",
    "lib/local-backup-archive.js",
    "package.json",
    "pnpm-lock.yaml",
    "lib/backup-commit.js",
    "lib/database-lock.js",
    "lib/database-lock-linux.py",
    "lib/amu-storage.js",
    "server-tools/linux/backup-grabenplaner.sh",
    "server-tools/linux/stop-grabenplaner-server.sh",
    "server-tools/linux/test-grabenplaner-server.sh",
    "server-tools/linux/migrate-grabenplaner-runtime-v2.sh",
    "server-tools/linux/migrate-grabenplaner-runtime-v3.sh",
    "server-tools/linux/migrate-grabenplaner-runtime-v4.sh",
    "server-tools/linux/migrate-grabenplaner-runtime-v5.sh",
    "server-tools/linux/lib/runtime-v5-transition.js",
  "server-tools/linux/migrate-grabenplaner-runtime-v6.sh",
  "server-tools/linux/lib/runtime-v6-transition.js",
  "server-tools/linux/lib/offsite-postgresql-only-compat.js",
  "server-tools/linux/lib/root-postgresql-dependencies.sh",
    "server-tools/linux/finalize-grabenplaner-runtime-v3.sh",
    "server-tools/linux/preflight-grabenplaner-deploy.sh",
    "server-tools/linux/lib/postgresql-backup-repair-compat.js",
    "server-tools/linux/update-grabenplaner-server.sh",
    "server-tools/linux/uninstall-grabenplaner-server.sh",
    "server-tools/linux/runtime-schema.json",
    "server-tools/linux/lib/common.sh",
    "server-tools/linux/lib/extract-updater-contract.js",
    "server-tools/linux/lib/backup-snapshot.js",
    "server-tools/linux/lib/hold-database-lock.js",
    "server-tools/linux/lib/offsite-update-compat.js",
    "server-tools/linux/lib/prune-backups.js",
    "server-tools/linux/lib/restore-backup.js",
    "server-tools/linux/lib/verify-backup.js",
    "server-tools/linux/lib/verify-install-tree.js",
    "server-tools/linux/lib/verify-package.js",
    "server-tools/linux/monitor/lib/monitor-status.js",
    "server-tools/linux/monitor/run-grabenplaner-monitor.sh",
    "server-tools/linux/grabenplaner-monitor.service.in",
    "server-tools/linux/grabenplaner-monitor.timer.in",
    "lib/controlled-host-reboot.js",
    "lib/host-reboot-control-client.js",
    "lib/offsite-provider-policy.js",
    ...expectedHostControlArtifacts,
    ...expectedRecoveryArtifacts,
    ...expectedOffsiteArtifacts,
    ...expectedHardeningArtifacts,
  ];
  const expected = new Map();
  for (const raw of manifest.files) {
    const relative = String(raw?.path || "");
    if (!safeRelativePath(relative) || expected.has(relative)) throw new Error(`Doppelter oder ungueltiger Manifestpfad: ${relative || "(leer)"}`);
    if (!isAllowedRuntimePath(relative) || isForbiddenRuntimePath(relative)) throw new Error(`Nicht freigegebener Inhalt im Serverpaket: ${relative}`);
    const target = path.resolve(root, ...relative.split("/"));
    if (!target.startsWith(`${root}${path.sep}`)) throw new Error(`Manifestpfad verlaesst die Paketwurzel: ${relative}`);
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Manifestdatei fehlt oder ist unzulaessig: ${relative}`);
    if (!Number.isSafeInteger(raw.bytes) || raw.bytes < 0 || stat.size !== raw.bytes
      || !/^[0-9a-f]{64}$/i.test(String(raw.sha256 || ""))
      || sha256File(target) !== String(raw.sha256).toLowerCase()) {
      throw new Error(`Manifestpruefung fehlgeschlagen: ${relative}`);
    }
    assertPostgresqlOnlySource(relative, /\.(?:c?js|mjs)$/.test(relative) ? fs.readFileSync(target, "utf8") : "");
    expected.set(relative, true);
  }
  for (const relative of required) {
    if (!expected.has(relative)) throw new Error(`Pflichtdatei fehlt im Serverpaket: ${relative}`);
  }
  const actual = walk(root).filter((relative) => relative !== "grabenplaner-server-manifest.json");
  if (actual.length !== expected.size || actual.some((relative) => !expected.has(relative))) {
    throw new Error("Das Serverpaket enthaelt nicht im Manifest erfasste oder fehlende Dateien.");
  }
  process.stdout.write(`${JSON.stringify({
    ok: true,
    appVersion: manifest.appVersion,
    packageManager: manifest.packageManager,
    manifestSha256: sha256File(manifestPath),
    fileCount: expected.size,
    runtimeContract,
    offsiteModule: offsiteModuleContract,
    hardeningModule: hardeningModuleContract,
  })}\n`);
}

try {
  main();
} catch (error) {
  console.error(error?.message || "Paketpruefung fehlgeschlagen.");
  process.exitCode = 1;
}
