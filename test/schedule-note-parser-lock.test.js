"use strict";
// Pins the htmlparser2 parser graph that the reviewed schedule-note renderer relies on
// (lib/schedule-note-rich-text.js). The SAST disposition for its html-in-template-string
// finding binds this file instead of the whole pnpm-lock.yaml, so unrelated dependency
// updates no longer invalidate that review. If this test fails, the parser graph changed:
// review the renderer against the new parser, update the pinned entries below, and rebind
// the SAST disposition (the changed bytes of this file require that rebinding).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PARSER_PACKAGES = ["dom-serializer@3.1.1", "domelementtype@3.0.0", "domhandler@6.0.1", "domutils@4.0.2", "entities@8.1.0", "htmlparser2@12.0.0"];

const PINNED = {
  importer: "      htmlparser2:\n        specifier: 12.0.0\n        version: 12.0.0",
  packages: {
    "dom-serializer@3.1.1": "  dom-serializer@3.1.1:\n    resolution: {integrity: sha512-4MEa38/QexBob6gFNwu+EGdWvhJ1OKuNwdYY3Y3NyeWDQfnGeDYQUDfIRzWu5B5gsv03so2Uxd28YC6zrsx3Lw==}\n    engines: {node: '>=20.19.0'}",
    "domelementtype@3.0.0": "  domelementtype@3.0.0:\n    resolution: {integrity: sha512-umCQid3jKbDmVjx8jGaW7uUykm4DEUeyV21hPxNMo2nV955DhUThwqyOIDtreepP31hl84X7G5U9ZfsWvIB3Pg==}\n    engines: {node: '>=20.19.0'}",
    "domhandler@6.0.1": "  domhandler@6.0.1:\n    resolution: {integrity: sha512-gYzvtM72ZtxQO0T048kd6HWSbbGCNOUwcnfQ01cqIJ4X2IYKFFHZ5mKvrQETcFXxsRObZulDaKmy//R7TPtsBg==}\n    engines: {node: '>=20.19.0'}",
    "domutils@4.0.2": "  domutils@4.0.2:\n    resolution: {integrity: sha512-qI4JLRKnSzqFqr7hAlS5xQDusBCjKSEG4t4+7aNrIQMHBcsC2TGEhuyABJdYkgSewL57PNLYEiibY2iPKhKpaA==}\n    engines: {node: '>=20.19.0'}",
    "entities@8.1.0": "  entities@8.1.0:\n    resolution: {integrity: sha512-kxL7msIffSuh9aaFAMD7rxAIuTRMAHMeBtgHW2yUdWw732ZNh4MehkF2gdjvtdmikkaIP9bFDDJOPlsvm7avrA==}\n    engines: {node: '>=20.19.0'}",
    "htmlparser2@12.0.0": "  htmlparser2@12.0.0:\n    resolution: {integrity: sha512-Tz7u1i95/g2x2jz81+x0FBVhBhY5aRTvD3tXXdFaljuNdzDLJ8UGNRrTcj2cgQvAg3iW/h77Fz15nLW0L0CrZw==}\n    engines: {node: '>=20.19.0'}",
  },
  snapshots: {
    "dom-serializer@3.1.1": "  dom-serializer@3.1.1:\n    dependencies:\n      domelementtype: 3.0.0\n      domhandler: 6.0.1\n      entities: 8.1.0",
    "domelementtype@3.0.0": "  domelementtype@3.0.0: {}",
    "domhandler@6.0.1": "  domhandler@6.0.1:\n    dependencies:\n      domelementtype: 3.0.0",
    "domutils@4.0.2": "  domutils@4.0.2:\n    dependencies:\n      dom-serializer: 3.1.1\n      domelementtype: 3.0.0\n      domhandler: 6.0.1",
    "entities@8.1.0": "  entities@8.1.0: {}",
    "htmlparser2@12.0.0": "  htmlparser2@12.0.0:\n    dependencies:\n      domelementtype: 3.0.0\n      domhandler: 6.0.1\n      domutils: 4.0.2\n      entities: 8.1.0",
  },
};

function lockLines() {
  return fs.readFileSync(path.join(__dirname, "../pnpm-lock.yaml"), "utf8").replace(/\r\n/g, "\n").split("\n");
}

function section(lines, name) {
  const start = lines.indexOf(name + ":");
  assert.ok(start >= 0, "pnpm-lock.yaml has a " + name + " section");
  let end = start + 1;
  while (end < lines.length && (lines[end] === "" || lines[end].startsWith(" "))) end += 1;
  return lines.slice(start + 1, end);
}

function entries(lines, name) {
  const result = new Map();
  let key = null, body = [];
  const flush = () => { if (key !== null) result.set(key, body.join("\n").replace(/\n+$/, "")); };
  for (const line of section(lines, name)) {
    const match = /^  ((?:@[^/\s]+\/)?[^\s@]+@[^\s:]+):/.exec(line);
    if (match) { flush(); key = match[1]; body = [line]; } else if (key !== null) body.push(line);
  }
  flush();
  return result;
}

test("schedule-note parser graph in pnpm-lock.yaml matches the reviewed packages", () => {
  const lines = lockLines();
  const importers = section(lines, "importers");
  const at = importers.indexOf("      htmlparser2:");
  assert.ok(at >= 0, "htmlparser2 is a direct dependency of the root importer");
  assert.equal(importers.slice(at, at + 3).join("\n"), PINNED.importer);
  for (const kind of ["packages", "snapshots"]) {
    const found = entries(lines, kind);
    for (const name of PARSER_PACKAGES) assert.equal(found.get(name), PINNED[kind][name], kind + " entry " + name + " changed");
    const versions = [...found.keys()].filter(key => PARSER_PACKAGES.some(name => key.startsWith(name.slice(0, name.lastIndexOf("@") + 1))));
    assert.deepEqual(versions.sort(), [...PARSER_PACKAGES].sort(), kind + ": no second version of a parser package");
  }
});

test("package.json pins htmlparser2 exactly", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  assert.equal(manifest.dependencies.htmlparser2, "12.0.0");
});
