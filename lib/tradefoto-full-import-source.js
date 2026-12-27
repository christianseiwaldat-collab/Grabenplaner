"use strict";
const crypto = require('node:crypto');
const C = require('./data-import-contract');
const M = require('./tradefoto-master-profiles');
const H = require('./tradefoto-history-profiles');
const B = require('./tradefoto-bestell/profiles');
const {SOURCE_KINDS}=require('./data-import-source-catalog');
const E=require('./tradefoto-supplement-profiles');
const {unreadColumns,sourceAdditions}=require('./data-import-source-additions');
const U=require('./tradefoto-used-goods');
const N=require('./tradefoto-article-numbers');
const MAX_BYTES = 512 * 1024 * 1024;
const READ_PAGE_ROWS = 10000;
// Reviewed technical/access tables, deliberately NOT opened or imported.
const EXCLUDED_TABLES = Object.freeze({
  trade:Object.freeze(['ARTIKEL_Etiketten','Artikel_Preisschild','Benutzer','Berichtstexte','Defaultaktualisieren','DefaultMail','dummy','Einfügefehler',
    'Feiertage','Feiertage-Standard','Grundeinstellungen','Mitarbeiter_Menue','Plugins','Shopware_Protokoll_TradeDaten','Stamm','Stamm_Artikel',
    'Standardwerte','TblErrorLog','Textbausteine','TMP_UNR','USysApplicationLog','Zugang','Zugang_Mitarbeiter','Default_Lieferanten','Protokoll','Switchboard Items']),
  cash:Object.freeze(['ARTIKEL_STAMM']), // linked table: never follow its path
  bestell:Object.freeze(B.metadata.tables.filter(t=>!t.included).map(t=>t.name)),
  weum:E.physical.weum.excludedTables,
  inventur:E.physical.inventur.excludedTables,
  lieferantenrechnungen:E.physical.lieferantenrechnungen.excludedTables,
});
function definitions(kind, profileSelection = null) {
  if (!SOURCE_KINDS.includes(kind)) C.fail('IMPORT_SOURCE_KIND_INVALID');
  const masters = kind === 'trade' ? M.TRADEFOTO_MASTER_METADATA.tables.map(t => ({ ...t, master: true, profile: M.profileFor(t.name) })) : [];
  const priority = name => ['Umsatz_KASSE', 'KassenJournal'].includes(name) ? 0 : 1;
  const history = H.TRADEFOTO_HISTORY_METADATA.tables.filter(t => (t.sourceFile || t.source) === kind)
    .map(t => ({ ...t, master: false, profile: H.profileFor(t.source, t.name) }))
    .sort((a,b) => priority(a.name) - priority(b.name) || a.name.localeCompare(b.name, 'en'));
  const result = [...masters, ...history];
  if (profileSelection === null) return result;
  // This selection is supplied by the authenticated saved source, never by an
  // HTTP upload. Require the complete ordered table set and known exact hashes.
  if (!Array.isArray(profileSelection) || profileSelection.length !== result.length) C.fail('IMPORT_PROFILE_UNAVAILABLE');
  return result.map((definition, index) => {
    const selected = profileSelection[index];
    C.exact(selected, ['name', 'profileHash']);
    if (selected.name !== definition.name) C.fail('IMPORT_PROFILE_UNAVAILABLE');
    const profile = definition.master ? definition.profile : H.profileFor(definition.source, definition.name, selected.profileHash);
    if (profile.fingerprint !== selected.profileHash) C.fail('IMPORT_PROFILE_UNAVAILABLE');
    return { ...definition, profile };
  });
}
function assertSourceBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4096 || buffer.length > MAX_BYTES) C.fail('IMPORT_SOURCE_SIZE_INVALID', 413);
  if (buffer[0] !== 0 || buffer.subarray(4,19).toString('ascii') !== 'Standard ACE DB' || ![2,3,4,5,6].includes(buffer[0x14])) C.fail('IMPORT_SOURCE_FORMAT_INVALID');
}
// Source files never reach disk or an application table. Only the allowlisted,
// credential-free field projection is sent to encrypted staging, with backpressure.
async function readTradeFotoFullSource({ buffer, kind, password = '', send, readerFactory, profileSelection = null }) {
  assertSourceBytes(buffer);
  if (typeof password !== 'string' || Buffer.byteLength(password) > 256) C.fail('IMPORT_SOURCE_PASSWORD_INVALID');
  const fileSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const defs = definitions(kind, profileSelection);
  const factory = readerFactory || (async (bytes, secret) => new (await import('mdb-reader')).default(bytes, { password: secret }));
  const reader = await factory(buffer, password);
  if(['weum','inventur','lieferantenrechnungen'].includes(kind))return require('./tradefoto-supplement-reader').readSupplement({reader,kind,fileSha256,bytes:buffer.length,send});
  const names = reader.getTableNames();
  // New source tables are neither opened nor imported. They are reported with
  // the source so that a later review can decide whether GP should use them.
  const unknownTables = names.filter(name=>!defs.some(def=>def.name===name)&&!EXCLUDED_TABLES[kind].includes(name)), unread = [];
  const plan = defs.map(def => {
    if (!names.includes(def.name)) C.fail('IMPORT_SOURCE_TABLE_MISSING');
    const table = reader.getTable(def.name);
    // The old article number and the used-goods flags are read below and are
    // therefore not additions.
    unread.push({ table: def.name, columns: unreadColumns(table, def.columns)
      .filter(column => !(kind === 'trade' && def.name === 'ARTIKEL_STAMM' && column === N.OLD_NUMBER_FIELD)
        && !U.columnsRead(kind, def.name).includes(column)) });
    C.integer(table.rowCount);
    return { name: def.name, profileHash: def.profile.fingerprint, declaredRows: table.rowCount };
  });
  if (plan.reduce((n,t)=>n+t.declaredRows,0) > C.LIMITS.rows) C.fail('IMPORT_SOURCE_ROWS_LIMIT', 413);
  await send({ type: 'manifest', kind, fileSha256, bytes: buffer.length, tables: plan,
    excludedTableNames: names.filter(n=>!defs.some(d=>d.name===n)).sort(), sourceAdditions: sourceAdditions(unknownTables, unread) });
  // GP recognizes an article by the number it has always used. Rows that carry
  // the EAN instead are translated before they are stored, in every file.
  const keyFields = new Map(defs.map(def => [def.name, N.articleKeyFields(def.columns)]));
  const translate = N.createArticleKeyTranslator(kind === 'trade'
    ? await N.tradeTranslations({ reader, send, maximumRows: C.LIMITS.rows })
    : await N.requestTranslations({ reader, send, tables: defs.map(def => ({ name: def.name, fields: keyFields.get(def.name) })),
      pageRows: READ_PAGE_ROWS, maximumRows: C.LIMITS.rows, reportMissing: kind !== 'cash' }));
  await U.readUsedGoods({ reader, kind, send, pageRows: READ_PAGE_ROWS, maximumRows: C.LIMITS.rows });
  let total = 0;
  for (const def of defs) {
    const table = reader.getTable(def.name);
    // Count physical active records without decoding/storing field contents.
    // This is a separate pass in the SAME parser, not independent Access-engine
    // confirmation. Keep both values so mismatch gates remain authoritative.
    const expectedRows = table.getData({ columns: [], rowOffset: 0, rowLimit: C.LIMITS.rows + 1 }).length;
    total += expectedRows;
    if (total > C.LIMITS.rows) C.fail('IMPORT_SOURCE_ROWS_LIMIT', 413);
    const checkpoint=await send({ type: 'table', name: def.name, expectedRows, declaredRows: table.rowCount });
    // The trusted consumer binds this offset to the complete file SHA-256,
    // parser/profile manifest and persisted run. No browser offset is accepted.
    const resumeAfter=checkpoint?.resumeAfter??0;
    C.integer(resumeAfter,0,expectedRows);
    // Rows already stored before an interruption still count for the position
    // of later rows with the same invoice number and line number.
    const occurrences = def.master ? null : H.sourceOccurrences(def.profile);
    if (occurrences) for (let pageOffset=0; pageOffset<resumeAfter; pageOffset+=READ_PAGE_ROWS) {
      const size = Math.min(READ_PAGE_ROWS, resumeAfter-pageOffset);
      const stored = table.getData({ columns: [...occurrences.fields], rowOffset: pageOffset, rowLimit: size });
      if (stored.length !== size) C.fail('IMPORT_SOURCE_READ_COUNT_CHANGED');
      stored.forEach(occurrences.next);
    }
    // The pinned reader supports offsets/limits but not a streaming cursor.
    // Bounded 10k pages trade some repeated page-index traversal for predictable
    // memory, rather than retaining hundreds of thousands of wide source rows.
    for (let pageOffset=resumeAfter; pageOffset<expectedRows; pageOffset+=READ_PAGE_ROWS) {
      const size = Math.min(READ_PAGE_ROWS, expectedRows-pageOffset);
      const rows = table.getData({ columns: def.columns.filter(c=>!c.excluded).map(c=>c.name), rowOffset: pageOffset, rowLimit: size });
      if (rows.length !== size) C.fail('IMPORT_SOURCE_READ_COUNT_CHANGED');
      for (const row of rows) translate(row, keyFields.get(def.name));
      for (let offset=0; offset<rows.length; offset+=C.LIMITS.batch) {
        const batch = rows.slice(offset,offset+C.LIMITS.batch).map((row,i) => def.master
          ? M.prepareTradeFotoMasterRow(def.name, row, { fileSha256, rowNumber: pageOffset+offset+i+1 })
          : H.prepareTradeFotoHistoryRow(def.source, def.name, row, { fileSha256, rowNumber: pageOffset+offset+i+1, profileHash: def.profile.fingerprint,
            ...(occurrences ? { occurrence: occurrences.next(row) } : {}) }));
        await send({ type: 'rows', name: def.name, startRow: pageOffset+offset+1, rows: batch });
      }
    }
    await send({ type: 'table-complete', name: def.name });
  }
  await send({ type: 'complete', tables: defs.length, rows: total });
}
module.exports = { MAX_BYTES, READ_PAGE_ROWS, EXCLUDED_TABLES, definitions, assertSourceBytes, readTradeFotoFullSource };
