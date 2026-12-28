"use strict";

// This repository is written for the public: no company names, no personal
// addresses. The names are compared as digests, so this test does not show them.
const test = require("node:test"), assert = require("node:assert/strict");
const crypto = require("node:crypto"), fs = require("node:fs"), path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const reserved = fs.readFileSync(path.join(root, "server-tools/linux/lib/verify-package.js"), "utf8")
  .match(/reservedNames = \[([^\]]+)\]/)[1].match(/[a-f0-9]{64}/g);
// License texts and lock files of other projects name their own authors.
const foreign = /^(patches\/|public\/(fonts|vendor)\/|scripts\/security\/|test-support\/.*lock|pnpm-lock\.yaml)/;
const binary = /\.(bin|gz|ico|png|webp|woff2?|ttf|otf|zip|xz|jar)$/i;
const neutral = /@([a-z0-9-]+\.)*(example(\.[a-z]+)?|test|invalid|local|localhost|internal|grabenplaner\.eu|good-corp\.com)$/i;

const listed = spawnSync("git", ["-c", "safe.directory=" + root, "ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
test("tracked files contain neither reserved company names nor personal addresses", {
  skip: listed.status !== 0 && "requires the Git checkout",
}, () => {
  const seen = new Set(), checked = new Set(), names = [], addresses = [];
  for (const file of listed.stdout.split("\0").filter(name => name && !binary.test(name))) {
    if (!fs.existsSync(path.join(root, file))) continue;
    const text = fs.readFileSync(path.join(root, file), "utf8");
    if (foreign.test(file)) continue;
    for (const [word] of (file + "\n" + text).toLowerCase().matchAll(/[a-z]{10,40}(?:[ _-]?[a-z]+)?|[a-z]{4,8}[ _-][a-z]{6}/g)) {
      const letters = word.replace(/[^a-z]/g, "");
      if (seen.has(letters)) continue;
      seen.add(letters);
      for (const size of [10, 11, 12]) for (let start = 0; start + size <= letters.length; start += 1) {
        const part = letters.slice(start, start + size);
        if (checked.has(part)) continue;
        if (reserved.includes(digest(part))) names.push(file);
        else checked.add(part);
      }
    }
    for (const [address] of text.matchAll(/[a-z0-9][a-z0-9._%+-]*@(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi)) {
      if (!neutral.test(address) && !/\.(js|c?js|json|patch|service|socket|timer|in|sh|tgz|yaml)$/i.test(address)) addresses.push(`${file}: ${address}`);
    }
  }
  assert.deepEqual([...new Set(names)], []);
  assert.deepEqual([...new Set(addresses)], []);
});
