"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createRequire } = require("node:module"), { spawnSync } = require("node:child_process");
function consumer(...chain) {
  let parent = require;
  for (const name of chain) parent = createRequire(parent.resolve(name));
  return parent;
}
const excel = consumer("exceljs"), archiver = consumer("exceljs", "archiver");
const utils = consumer("exceljs", "archiver", "archiver-utils");
const glob = utils("glob"), minimatch = consumer("exceljs", "archiver", "archiver-utils", "glob")("minimatch");
const {EXCELJS_OVERRIDES} = require("../scripts/security/verify-patch.cjs");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gp-glob-compat-"));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  for (const relative of ["a.txt", "b.csv", ".hidden.txt", "sub/c.txt", "sub/skip.txt", "sub/nested/d.txt", "other/e.txt"]) {
    const file = path.join(root, relative); fs.mkdirSync(path.dirname(file), { recursive:true }); fs.writeFileSync(file, relative);
  }
  return root;
}
const normalize = entries => entries.map(entry => entry.replaceAll("\\", "/")).sort();
test("every ExcelJS archive path resolves its reviewed override", () => {
  for (const {chain, package: name, version} of EXCELJS_OVERRIDES)
    assert.equal(consumer(...chain)(name + "/package.json").version, version, [...chain, name].join(">"));
});
test("the lockfile keeps exactly one fixed version and no retired archive dependency", () => {
  const lock = fs.readFileSync(path.resolve(__dirname, "../pnpm-lock.yaml"), "utf8").replaceAll("\r\n", "\n");
  const packages = lock.split("\npackages:\n")[1].split("\nsnapshots:\n")[0];
  const versions = name => [...packages.matchAll(/^  '?((?:@[^/\s]+\/)?[^\s@']+)@([^\s:']+)'?:$/gm)].filter(match => match[1] === name).map(match => match[2]);
  assert.deepEqual(versions("glob"), ["14.0.7"]); assert.deepEqual(versions("minimatch"), ["11.0.10"]); assert.deepEqual(versions("unzipper"), ["0.12.5"]);
  for (const name of ["fstream", "rimraf", "inflight"]) assert.deepEqual(versions(name), [], name);
});
test("sync and promise glob preserve matching, exclusions, dotfiles and nonmatches", async t => {
  const cwd = fixture(t);
  for (const [pattern, options, expected] of [
    ["*.txt", {}, ["a.txt"]],
    ["*.txt", {dot:true}, [".hidden.txt", "a.txt"]],
    [".hidden.*", {}, [".hidden.txt"]],
    ["**/*.txt", {ignore:["sub/skip.txt","other/**"]}, ["a.txt","sub/c.txt","sub/nested/d.txt"]],
    ["{a,b}.{txt,csv}", {}, ["a.txt","b.csv"]],
    ["@(a|b).*", {}, ["a.txt","b.csv"]],
    ["[ab].*", {}, ["a.txt","b.csv"]],
    ["missing/**/*.txt", {}, []],
    ["**/*.txt", {nodir:true,matchBase:true}, ["a.txt","other/e.txt","sub/c.txt","sub/nested/d.txt","sub/skip.txt"]],
  ]) {
    const opts = {cwd, ...options};
    assert.deepEqual(normalize(glob.sync(pattern, opts)), expected.sort(), pattern);
    const found = await glob.glob(pattern,opts);
    assert.deepEqual(normalize(found), expected.sort(), pattern);
  }
  assert.equal(glob.hasMagic("*.txt"), true); assert.equal(glob.hasMagic("a.txt"), false);
  assert.deepEqual(normalize(archiver("archiver-utils").file.expand({cwd}, ["**/*.txt", "!sub/**", "!other/**"])), ["a.txt"]);
});
test("archive glob selects only requested files and preserves their contents", async t => {
  const cwd = fixture(t), zip = excel("archiver")("zip"), chunks = [];
  zip.on("data", chunk => chunks.push(chunk));
  const ended = new Promise((resolve,reject) => { zip.on("end",resolve); zip.on("error",reject); });
  zip.glob("**/*.txt", {cwd,ignore:["sub/skip.txt","other/**"]});
  await zip.finalize(); await ended;
  const archive = await excel("unzipper").Open.buffer(Buffer.concat(chunks));
  assert.deepEqual(archive.files.map(file => file.path).sort(), ["a.txt","sub/c.txt","sub/nested/d.txt"]);
  for (const file of archive.files) assert.equal((await file.buffer()).toString(), file.path);
});
test("GHSA-3924-r96c-gp9w: smuggled matcher options cannot change a later unrelated match", () => {
  const pattern = "gp-proto-" + process.pid + ".txt", file = pattern.toUpperCase();
  minimatch.minimatch(file, pattern, JSON.parse('{"__proto__":{"nocase":true}}'));
  assert.equal(minimatch.minimatch(file, pattern), false);
});
test("GHSA-c6wh-w8c3-cv3g: an absolute ignore stays effective below a root containing braces", t => {
  const cwd = path.join(fixture(t), "{7,8}"); fs.mkdirSync(cwd);
  for (const name of ["keep.log", "skip.log"]) fs.writeFileSync(path.join(cwd, name), name);
  assert.deepEqual(normalize(glob.sync("/*.log", {root:cwd, cwd, ignore:["/skip.log"]})).map(file => path.posix.basename(file)), ["keep.log"]);
});
test("GHSA-2756-j7rr-9464: extraction never writes into a sibling directory sharing the prefix", async t => {
  const cwd = fixture(t), destination = path.join(cwd, "dest"), zip = excel("archiver")("zip"), chunks = [];
  zip.on("data", chunk => chunks.push(chunk));
  const ended = new Promise((resolve,reject) => { zip.on("end",resolve); zip.on("error",reject); });
  const placeholder = "xx/dest-evil/escaped.txt";
  zip.append("escaped", {name:placeholder}); zip.append("kept", {name:"kept.txt"});
  await zip.finalize(); await ended;
  // archiver sanitizes names, so the traversal is written into the finished archive bytes.
  const bytes = Buffer.concat(chunks); let replaced = 0;
  for (let at = bytes.indexOf(placeholder); at >= 0; at = bytes.indexOf(placeholder, at + 1)) { bytes.write("..", at); replaced++; }
  assert.equal(replaced, 2);
  const unzipper = excel("unzipper");
  await (await unzipper.Open.buffer(bytes)).extract({path:destination}).catch(() => {});
  await new Promise(resolve => {
    const extract = unzipper.Extract({path:destination});
    extract.on("close", resolve); extract.on("error", resolve); extract.end(bytes);
  });
  assert.equal(fs.existsSync(path.join(cwd, "dest-evil")), false);
  assert.equal(fs.readFileSync(path.join(destination, "kept.txt"), "utf8"), "kept");
});
test("application XLSX export and import retain values, types and formula protection", async () => {
  const {createXlsxBuffer,inspectTabularBuffer} = require("../lib/tabular-data");
  const bytes = await createXlsxBuffer([{id:"name",label:"Name"},{id:"hours",label:"Stunden",type:"number"}], [{name:"Prüfung Ä",hours:7.5},{name:"=1+1",hours:0}]);
  const read = await inspectTabularBuffer(bytes, {fileName:"test.xlsx"});
  assert.equal(read.format,"xlsx");
  assert.equal(read.sheets[0].rows[1][0].text,"Prüfung Ä");
  assert.equal(read.sheets[0].rows[1][1].text,"7.5");
  assert.equal(read.sheets[0].rows[2][0].formula,false);
  assert.match(read.sheets[0].rows[2][0].text,/^'=1\+1$/);
});
test("streaming Excel writer retains ZIP compatibility", async t => {
  const cwd = fixture(t), filename = path.join(cwd,"stream.xlsx"), ExcelJS = require("exceljs");
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({filename});
  const sheet = writer.addWorksheet("Test"); sheet.addRow(["Prüfung",42]).commit(); await writer.commit();
  const read = new ExcelJS.Workbook(); await read.xlsx.readFile(filename);
  assert.equal(read.getWorksheet("Test").getCell("B1").value,42);
});
test("streaming Excel reader works with the replaced unzipper", async t => {
  const cwd = fixture(t), filename = path.join(cwd,"read.xlsx"), ExcelJS = require("exceljs"), book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Test"); for (let row = 1; row <= 500; row++) sheet.addRow(["Prüfung " + row, row]);
  await book.xlsx.writeFile(filename);
  const rows = [];
  for await (const worksheet of new ExcelJS.stream.xlsx.WorkbookReader(filename)) for await (const row of worksheet) rows.push([row.getCell(1).value, row.getCell(2).value]);
  assert.equal(rows.length, 500); assert.deepEqual(rows[499], ["Prüfung 500", 500]);
});
test("XLSX rejects malformed, traversing, encrypted and oversized archives before decoding", async () => {
  const {inspectTabularBuffer,createXlsxBuffer} = require("../lib/tabular-data");
  await assert.rejects(inspectTabularBuffer(Buffer.from("PKbroken"),{fileName:"test.xlsx"}), {code:"XLSX_ARCHIVE_INVALID"});
  const original = await createXlsxBuffer([{id:"x",label:"X"}],[{x:"test"}]);
  const directory = original.indexOf(Buffer.from([0x50,0x4b,0x01,0x02])); assert.ok(directory > 0);
  for (const [change, code] of [
    [buffer => buffer.write("../",directory+46,"utf8"), "XLSX_ARCHIVE_PATH_INVALID"],
    [buffer => buffer.writeUInt16LE(1,directory+8), "XLSX_ARCHIVE_UNSUPPORTED"],
    [buffer => buffer.writeUInt32LE(33*1024*1024,directory+24), "XLSX_UNCOMPRESSED_LIMIT"],
  ]) {
    const buffer = Buffer.from(original); change(buffer);
    await assert.rejects(inspectTabularBuffer(buffer,{fileName:"test.xlsx"}), {code});
  }
});
test("upstream pattern amplification regression finishes within bounded resources", () => {
  const result = spawnSync(process.execPath, ["--no-global-search-paths","--max-old-space-size=192",path.resolve(__dirname,"../test-support/security-audit/ops-dependency-remediation.probe.cjs"),"minimatch-optimization"], {
    encoding:"utf8", timeout:15000, maxBuffer:4096, windowsHide:true,
  });
  assert.ifError(result.error); assert.equal(result.status,0,result.stderr); assert.equal(result.stdout,"completed");
});
