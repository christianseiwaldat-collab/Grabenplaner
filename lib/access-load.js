'use strict';
// Loads one Access file into the typed tables. Nothing a reader sees changes
// before activate(): new rows carry the number of the new load, and replaced
// rows stay valid for the active load. A load that stops half way is removed
// by the next one.
const crypto = require('node:crypto');
const C = require('./data-import-contract');
const H = require('./tradefoto-history-profiles');
const { historyDateOf } = require('./sales-history-query');
const { TABLES, quote } = require('./persistence/postgresql/sales/access-tables');
const { copyRows } = require('./persistence/postgresql/copy-in');
const { projectIssue } = require('./data-import-issue-preview');
const FORMER = -1000000, COPY_ROWS = 20000, ID_ROWS = 50000, DETAILED_FINDINGS = 2000;
const digest = value => crypto.hash('sha256', value, 'buffer').subarray(0, 16);
const token = value => digest(value).toString('latin1');
const visible = '_first<=$1 AND (_last IS NULL OR _last>=$1)';
// PostgreSQL stores neither a NUL nor half a character. A damaged row is exactly
// the one that has to be reported, so only its display is adjusted.
const reportable = value => JSON.stringify(value, (_key, item) => typeof item === 'string' ? item.toWellFormed().replaceAll('\u0000', '\uFFFD') : item);
const chunks = function* (values, size) { for (let i = 0; i < values.length; i += size) yield values.slice(i, i + size); };

// Children are refused without their head. A cash file is only complete with
// all heads; single invoice lines are held back as findings.
const parentKey = request => token(C.canonical([request.name, request.key.map(value => request.name === 'Rechnung_A' && typeof value === 'string' ? value.toLocaleLowerCase('de-AT') : value)]));

function createAccessLoader({ client, kind, ownerId, clock = () => new Date() }) {
  const tables = TABLES[kind]; if (!tables) C.fail('IMPORT_SOURCE_KIND_INVALID'); C.id(ownerId);
  const byName = new Map(tables.map(table => [table.name, table]));
  let load = null, base = 0, info = null, current = null, used = null;
  const parents = new Set(), parentTables = new Set(['Umsatz_KASSE', 'KassenJournal', 'Rechnung_A', 'Inventur']);
  const query = (sql, values) => client.query(sql, values);
  async function atomic(work) {
    await query('BEGIN');
    try { const result = await work(); await query('COMMIT'); return result; }
    catch (error) { await query('ROLLBACK').catch(() => {}); throw error; }
  }

  // Removes every trace of loads after the active one. Rows they replaced ended
  // with the active load, or with one that was withdrawn in the meantime; all of
  // them are valid again.
  async function discard(active) {
    const later = (await query('SELECT load FROM integration.access_loads WHERE kind=$1 AND load>$2 ORDER BY load DESC', [kind, active])).rows.map(row => row.load);
    if (!later.length) return 0;
    // Without an active file even the rows copied from the former storage belong
    // to the file that is removed.
    if (!active) active = FORMER;
    for (const table of tables) await atomic(async () => {
      await query(`DELETE FROM ${table.relation} WHERE _first>$1`, [active]);
      if (active === FORMER) return;
      await query(`UPDATE ${table.relation} SET _last=NULL WHERE _last>=$1`, [active]);
      if (table.keep) await query(`UPDATE ${table.relation} SET _absent=NULL WHERE _absent>$1`, [active]);
    });
    if (kind === 'cash') await query('DELETE FROM kassa.access_cash_bindings WHERE load>$1', [active]);
    await query('DELETE FROM integration.access_loads WHERE kind=$1 AND load>$2', [kind, active]);
    return later.length;
  }

  // What a person needs to find the faulty row again; never the whole row.
  function finding(state, sourceRow, code, raw) {
    const kept = state.findings.length < DETAILED_FINDINGS, stateOf = code === 'IMPORT_DUPLICATE_ROW' ? 'duplicate' : ['IMPORT_DUPLICATE_KEY', 'IMPORT_HISTORY_PARENT_MISSING'].includes(code) ? 'conflict' : 'invalid';
    const { fields, invalidFields } = kept ? projectIssue(state.table.profile, { rowNumber: sourceRow, state: stateOf, issue: code }, raw) : {};
    state.findings.push([sourceRow, code, kept ? reportable({ fields, invalidFields }) : '{}']); state[stateOf]++;
  }

  async function begin(message) {
    if (load !== null || message.kind !== kind) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
    C.sha(message.fileSha256);
    if (!C.equal(message.tables.map(t => [t.name, t.profileHash]), tables.map(t => [t.name, t.profile.fingerprint]))) C.fail('IMPORT_PROFILE_UNAVAILABLE');
    const active = (await query('SELECT load FROM integration.access_active WHERE kind=$1', [kind])).rows[0];
    base = active?.load ?? 0;
    // Master records already follow a takeover or an undo in progress. Its rows
    // are the only record of what still has to change. The very first file has
    // no such state: the next one compares every master record again.
    if (base && (await query("SELECT 1 FROM integration.access_loads WHERE kind=$1 AND status IN ('applying','reverting') LIMIT 1", [kind])).rowCount) C.fail('IMPORT_TAKEOVER_UNFINISHED', 409);
    await discard(base);
    load = base + 1;
    info = { base, tables: {}, gates: [], articleNumbers: null, usedGoods: null, sourceAdditions: message.sourceAdditions ?? null };
    await query("INSERT INTO integration.access_loads VALUES($1,$2,$3,$4,$5,'loading',$6,NULL,NULL,$7)",
      [kind, load, message.fileSha256, message.bytes, ownerId, clock(), JSON.stringify(info)]);
  }

  async function startTable(message) {
    const table = byName.get(message.name);
    if (!table || current || info.tables[table.name]) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
    const known = new Map();
    if (base) for (const row of (await query({ text: `SELECT _row,_hash,_occ,_absent IS NOT NULL FROM ${table.relation} WHERE ${visible}`, values: [base], rowMode: 'array' })).rows) {
      known.set(row[1].toString('latin1') + row[2], row[3] ? -Number(row[0]) : Number(row[0]));
    }
    current = { table, known, expected: message.expectedRows, declared: message.declaredRows, received: 0, unchanged: 0, inserted: 0, invalid: 0, duplicate: 0, conflict: 0,
      seen: new Map(), keys: table.keys ? new Map() : null, written: new Set(), retained: new Set(), conflicts: new Set(), findings: [], pending: [] };
    if (message.declaredRows !== message.expectedRows) info.gates.push({ code: 'SOURCE_ROW_COUNT_MISMATCH', table: table.name, readable: message.expectedRows, declared: message.declaredRows });
  }

  async function flush() {
    const { table, pending } = current; if (!pending.length) return;
    const rows = pending.splice(0);
    current.inserted += (await copyRows(client, { schema: table.schema, table: table.table, rows,
      columns: ['_hash', '_occ', '_first', '_date', ...(table.marksUsedGoods ? ['_used'] : []), ...table.columns.map(column => column.name)] })).rowCount;
  }

  // A receipt is only complete with all its lines. One faulty row therefore
  // stops a cash file, and the message names the row.
  function refuse(code, table, sourceRow) { throw Object.assign(new C.DataImportError(code, 409), { table, sourceRow }); }
  function accept(raw, sourceRow) {
    const state = current, { table } = state; let row;
    try { row = C.normalizeDataImportValues(table.profile, raw); }
    catch (error) {
      if (!/^IMPORT_/u.test(error?.code || '')) throw error;
      if (kind === 'cash') refuse(error.code, table.name, sourceRow);
      finding(state, sourceRow, error.code, raw);
      // The file still contains this key, so its stored row is not missing.
      if (table.keys) state.retained.add(token(JSON.stringify(table.keys.map(key => raw[key]))));
      return;
    }
    const request = table.source ? H.historyParentOf(table.source, table.name, row.source) : null;
    if (request && !parents.has(parentKey(request))) {
      if (kind === 'cash') refuse('IMPORT_HISTORY_PARENT_MISSING', table.name, sourceRow);
      finding(state, sourceRow, 'IMPORT_HISTORY_PARENT_MISSING', raw); return;
    }
    const values = table.columns.map(column => row.source[column.name]), marked = table.marksUsedGoods ? used.has(sourceRow) : null;
    const encoded = JSON.stringify(marked === null ? values : [marked, values]);
    if (encoded.length > C.LIMITS.rowBytes) C.fail('IMPORT_ROW_TOO_LARGE', 413);
    const hash = digest(encoded), content = hash.toString('latin1');
    let key = null;
    if (state.keys) {
      key = token(JSON.stringify(row.key)); const before = state.keys.get(key);
      if (before !== undefined) {
        if (kind === 'cash') refuse('IMPORT_DUPLICATE_KEY', table.name, sourceRow);
        const same = before === content;
        finding(state, sourceRow, same ? 'IMPORT_DUPLICATE_ROW' : 'IMPORT_DUPLICATE_KEY', raw);
        if (!same) { state.conflicts.add(key); state.retained.add(key); }
        return;
      }
      state.keys.set(key, content);
    }
    if (parentTables.has(table.name)) parents.add(parentKey({ name: table.name, key: row.key }));
    const occurrence = (state.seen.get(content) || 0) + 1; if (!state.keys) state.seen.set(content, occurrence);
    const id = content + occurrence, stored = state.known.get(id);
    if (stored !== undefined && stored > 0) { state.known.delete(id); state.unchanged++; return; }
    if (key) state.written.add(key);
    const date = table.dated ? historyDateOf(row.source) : null;
    state.pending.push([hash, occurrence, load, date, ...(marked === null ? [] : [marked]), ...values]);
  }

  async function rows(message) {
    if (!current || message.name !== current.table.name || message.startRow !== current.received + 1) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
    message.rows.forEach((row, index) => accept(row, message.startRow + index));
    current.received += message.rows.length;
    if (current.pending.length >= COPY_ROWS) await flush();
  }

  const keyOf = (table, row) => table.keys.map((key, index) => {
    const type = table.columns.find(column => column.name === key).type;
    return type === 'integer' && row[index + 1] !== null ? Number(row[index + 1]) : row[index + 1];
  });
  const rowKey = (table, row) => token(JSON.stringify(keyOf(table, row)));
  async function finishTable() {
    const state = current, { table } = state;
    if (state.received !== state.expected) C.fail('IMPORT_SOURCE_INCOMPLETE');
    await flush();
    const summary = { expected: state.expected, declared: state.declared, unchanged: state.unchanged, inserted: state.inserted, replaced: 0, ended: 0, absent: 0, findings: state.findings.length,
      invalid: state.invalid, duplicate: state.duplicate, conflict: 0 };
    await atomic(async () => {
      if (state.conflicts.size) for (const key of state.conflicts) state.written.delete(key);
      const inserted = state.conflicts.size ? (await query({ text: `SELECT _row,${table.keys.map(key => selectColumn(table, key)).join(',')} FROM ${table.relation} WHERE _first=$1`, values: [load], rowMode: 'array' })).rows
        .filter(row => state.conflicts.has(rowKey(table, row))).map(row => row[0]) : [];
      for (const ids of chunks(inserted, ID_ROWS)) summary.inserted -= (await query(`DELETE FROM ${table.relation} WHERE _row=ANY($1::bigint[])`, [ids])).rowCount;
      // Branch stock is one picture of one moment. A single faulty row keeps
      // the complete previous picture instead of mixing two of them.
      if (table.name === 'ARTIKEL_FILIALEN' && state.findings.length) {
        await query(`DELETE FROM ${table.relation} WHERE _first=$1`, [load]); Object.assign(summary, { held: true });
      } else {
        const leftover = [...state.known.values()], ended = [], absent = [];
        if (!table.keys) for (const id of leftover) ended.push(id);
        else for (const ids of chunks(leftover, ID_ROWS)) {
          const missing = new Set(ids.filter(id => id < 0).map(id => -id));
          const found = (await query({ text: `SELECT _row,${table.keys.map(key => selectColumn(table, key)).join(',')} FROM ${table.relation} WHERE _row=ANY($1::bigint[])`, values: [ids.map(Math.abs)], rowMode: 'array' })).rows;
          for (const row of found) {
            const key = rowKey(table, row), id = Number(row[0]);
            if (state.written.has(key)) { ended.push(id); summary.replaced++; }
            // Tables that show the newest file only leave a faulty row out.
            else if (!table.keep) ended.push(id);
            else if (state.retained.has(key)) continue;
            else if (!missing.has(id)) absent.push(id);
          }
        }
        for (const ids of chunks(ended, ID_ROWS)) summary.ended += (await query(`UPDATE ${table.relation} SET _last=$2 WHERE _row=ANY($1::bigint[]) AND _last IS NULL`, [ids, base])).rowCount;
        for (const ids of chunks(absent, ID_ROWS)) summary.absent += (await query(`UPDATE ${table.relation} SET _absent=$2 WHERE _row=ANY($1::bigint[]) AND _absent IS NULL`, [ids, load])).rowCount;
        if (summary.ended !== ended.length || summary.absent !== absent.length) C.fail('IMPORT_CONCURRENT_CHANGE', 409);
      }
      for (const part of chunks(state.findings, 5000)) await query('INSERT INTO integration.access_findings SELECT $1,$2,$3,r,c,d::jsonb FROM unnest($4::int[],$5::text[],$6::text[]) f(r,c,d)',
        [kind, load, table.name, part.map(f => f[0]), part.map(f => f[1]), part.map(f => f[2])]);
    });
    // Every row that was neither known nor written nor explained above shares its key with a different one.
    summary.conflict = summary.expected - summary.unchanged - summary.inserted - summary.duplicate - summary.invalid;
    await query(`ANALYZE ${table.relation}`).catch(() => {});
    info.tables[table.name] = summary; current = null;
  }

  // The keys of all rows this file brought, in the form the import compares.
  async function* keys(name) {
    const table = byName.get(name), columns = table.keys.map(key => selectColumn(table, key)).join(',');
    for (let after = 0; ;) {
      const rows = (await query({ text: `SELECT _row,${columns} FROM ${table.relation} WHERE _first=$1 AND _row>$2 ORDER BY _row LIMIT ${COPY_ROWS}`, values: [load, after], rowMode: 'array' })).rows;
      if (rows.length) yield rows.map(row => keyOf(table, row));
      if (rows.length < COPY_ROWS) return; after = rows.at(-1)[0];
    }
  }
  // Rows of earlier files that this first file no longer contains. The files
  // themselves get the numbers 0, -1, -2 and so on.
  const formerFiles = new Map();
  async function adopt(name, items) {
    const table = byName.get(name), summary = info?.tables[name];
    if (base || current || !table?.keep || !summary) C.fail('IMPORT_STATE_CONFLICT', 409);
    const rows = [];
    for (const { fields, file } of items) {
      const key = C.canonical([file.fileSha256, file.snapshotAt]);
      if (!formerFiles.has(key)) {
        C.sha(file.fileSha256); const number = -formerFiles.size; formerFiles.set(key, number);
        await query("INSERT INTO integration.access_loads VALUES($1,$2,$3,0,$4,'superseded',$5,$5,$6,$7)", [kind, number, file.fileSha256, ownerId, file.snapshotAt, file.importedAt, JSON.stringify({ base: 0, former: true, tables: {}, gates: [] })]);
      }
      const row = C.normalizeDataImportValues(table.profile, fields), values = table.columns.map(column => row.source[column.name]);
      rows.push([digest(JSON.stringify(values)), 1, formerFiles.get(key), load, table.dated ? historyDateOf(row.source) : null, ...values]);
    }
    await copyRows(client, { schema: table.schema, table: table.table, rows, columns: ['_hash', '_occ', '_first', '_absent', '_date', ...table.columns.map(column => column.name)] });
    summary.former = (summary.former || 0) + rows.length;
  }

  async function complete(message) {
    if (current || Object.keys(info.tables).length !== tables.length || message.tables !== tables.length) C.fail('IMPORT_SOURCE_INCOMPLETE');
    const status = info.gates.length ? 'held' : 'loaded';
    await query('UPDATE integration.access_loads SET status=$3,finished_at=$4,info=$5 WHERE kind=$1 AND load=$2', [kind, load, status, clock(), JSON.stringify(info)]);
    return { kind, load, base, status, info };
  }

  let result = null;
  async function receive(message, { articleKeys = null } = {}) {
    switch (message.type) {
      case 'manifest': await begin(message); return {};
      case 'article-keys': return articleKeys ? { values: await articleKeys(message.keys) } : {};
      case 'article-numbers': info.articleNumbers = { leading: message.leading, report: message.report ?? null }; return {};
      case 'used-goods': used = message.lines ? new Set(message.lines) : null; info.usedGoods = message.lines ? { lines: message.lines.length } : { ...message, type: undefined }; return {};
      case 'table': if (kind === 'cash' && !used) used = new Set(); await startTable(message); return { resumeAfter: 0 };
      case 'rows': await rows(message); return {};
      case 'table-complete': if (message.name !== current?.table.name) C.fail('IMPORT_SOURCE_PROTOCOL_INVALID'); await finishTable(); return {};
      case 'complete': result = await complete(message); return {};
      default: return C.fail('IMPORT_SOURCE_PROTOCOL_INVALID');
    }
  }
  return Object.freeze({ receive, discard, load: () => load, isFirst: () => base === 0, keys, adopt, progress: () => current && { table: current.table.name, received: current.received, expected: current.expected }, result: () => result });
}

// Every column leaves the database in the canonical form of the import.
function selectColumn(table, name) {
  const column = table.columns.find(item => item.name === name);
  if (column.type === 'civil_datetime') return `to_char(${quote(name)},'YYYY-MM-DD"T"HH24:MI:SS.MS')`;
  return ['source_decimal', 'decimal', 'guid'].includes(column.type) ? quote(name) + '::text' : quote(name);
}

// Removes a file that was read but not taken over.
async function discardLoad(client, { kind, load }) {
  const active = (await client.query('SELECT load FROM integration.access_active WHERE kind=$1', [kind])).rows[0]?.load ?? 0;
  if (load <= active) C.fail('IMPORT_DELETE_ALREADY_APPLIED', 409);
  return createAccessLoader({ client, kind, ownerId: 'gp' }).discard(active);
}

// Keeps the active load and the one before it. Findings never prevent this.
async function prune(client, { kind }) {
  const active = (await client.query('SELECT load,previous FROM integration.access_active WHERE kind=$1', [kind])).rows[0];
  if (!active) return { removed: 0 };
  let removed = 0;
  if (kind === 'cash') await client.query('DELETE FROM kassa.access_cash_bindings WHERE load<$1', [active.previous ?? active.load]);
  await client.query('DELETE FROM integration.access_findings WHERE kind=$1 AND load<$2', [kind, active.previous ?? active.load]);
  for (const table of TABLES[kind]) removed += (await client.query(`DELETE FROM ${table.relation} WHERE _last<$1`, [active.previous ?? active.load])).rowCount;
  return { removed };
}
module.exports = { createAccessLoader, discardLoad, prune, selectColumn, ACCESS_VISIBLE: visible, accessRowHash: digest };
