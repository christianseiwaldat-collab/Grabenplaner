"use strict";
const C = require('./data-import-contract');
const originalMetadata = require('./tradefoto-history-metadata.json');
const B = require('./tradefoto-bestell/profiles');
const E = require('./tradefoto-supplement-profiles');
// The existing history store separates the trade/cash family from the exact
// source system and source instance. Bestell uses tradefoto.bestell and
// tradefoto-bestell, preserving the already qualified PostgreSQL schema.
// Original profiles/fingerprints remain unchanged. No Bestell rows enter cash.
const bestellTables = B.metadata.tables.filter(t => t.included).map(t => ({ ...t,
  source: 'trade', sourceFile: 'bestell', sourceSystem: B.metadata.sourceSystem,
  schemaSha256: B.metadata.schemaSha256 }));
if (bestellTables.some(b => originalMetadata.tables.some(t => t.source === b.source && t.name === b.name))) {
  C.fail('IMPORT_BESTELL_TABLE_COLLISION');
}
const metadata = C.freeze({ ...originalMetadata,
  coverage: { tables: originalMetadata.coverage.tables + bestellTables.length + E.tables.length,
    fields: originalMetadata.coverage.fields + [...bestellTables,...E.tables].reduce((n, t) => n + t.columns.length, 0) },
  tables: [...originalMetadata.tables, ...bestellTables, ...E.tables] });
if(new Set(metadata.tables.map(t=>t.source+':'+t.name)).size!==metadata.tables.length)C.fail('IMPORT_HISTORY_TABLE_COLLISION');
const tables = new Map(metadata.tables.map(table => [table.source + ':' + table.name, table]));
const profiles = new Map();
const snapshotFields = [
  { source: '_source_snapshot_sha256', target: 'snapshot', type: 'identifier', nullable: false },
  { source: '_source_row', target: 'ordinal', type: 'integer', nullable: false },
];
const identifier = /^(?:EAN|PEAN|SETEAN|Bonnr|Filialid|Filiale|Filialid2|Anfilialid|Bestandsfilialid|Kassenid|Kasse_ID|KUND_NR|Verkäufer_?ID|weverkaeuferid|Vorgang|KontoNr|Konto|Beleg|ZBon|Werkstatt_Id|MWST|MWST_Satz)$/iu;
function tableFor(source, name) { const table = tables.get(source + ':' + name); if (!table) C.fail('IMPORT_HISTORY_TABLE_UNKNOWN'); return table; }
for (const table of metadata.tables) {
  if (['weum','inventur','lieferantenrechnungen'].includes(table.sourceFile)) {
    profiles.set(table.source + ':' + table.name, E.profileFor(table.name));
    continue;
  }
  if (table.sourceFile === 'bestell') {
    profiles.set(table.source + ':' + table.name, B.profileFor(table.name));
    continue;
  }
  const entity = 'trade-history.' + C.fingerprint([table.source, table.name]).slice(0, 20);
  const fields = table.columns.map((column, index) => {
    let type;
    if (column.type === 'datetime') type = 'civil_datetime';
    else if (['repid', 'guid'].includes(column.type)) type = 'guid';
    else if ((table.keys || []).includes(column.name) || identifier.test(column.name)) type = 'identifier';
    else if (column.type === 'memo') type = 'source_text';
    else if (column.type === 'text') type = 'text';
    else if (['long', 'integer', 'byte'].includes(column.type)) type = 'integer';
    else if (column.type === 'currency') type = 'decimal';
    else if (['float', 'double'].includes(column.type)) type = 'source_decimal';
    else if (column.type === 'boolean') type = 'boolean';
    else C.fail('IMPORT_HISTORY_TYPE_UNREVIEWED');
    return { source: column.name, target: 'f' + index, type, nullable: true, ...(type === 'decimal' ? { scale: 12 } : {}) };
  });
  profiles.set(table.source + ':' + table.name, C.defineDataImportProfile({ id: entity, entity, version: 1,
    sourceSystem: table.sourceSystem, schemaSha256: table.schemaSha256, sourceTable: table.name,
    fields: [...fields, ...(table.keys ? [] : snapshotFields)], keyFields: table.keys || snapshotFields.map(f => f.source),
    dataClasses: [...new Set(table.columns.map(c => c.dataClass))] }));
}
// Keep the original file/ordinal profile readable and resumable. Only newly
// admitted sources select the stable Access primary key and snapshot membership.
const branchStockV1 = profiles.get('trade:ARTIKEL_FILIALEN');
const branchStockV2 = C.defineDataImportProfile({
  id: branchStockV1.id + '.v2', entity: branchStockV1.entity + '.v2', version: 2,
  sourceSystem: branchStockV1.sourceSystem, schemaSha256: branchStockV1.schemaSha256,
  sourceTable: branchStockV1.sourceTable,
  fields: branchStockV1.fields.filter(field => !field.source.startsWith('_source_')),
  keyFields: ['EAN', 'FilialID'], dataClasses: branchStockV1.dataClasses,
});
profiles.set('trade:ARTIKEL_FILIALEN', branchStockV2);
// Invoice lines have no declared Access key. The invoice number and the line's
// AutoNumber never change; only the few lines sharing both need their position
// among each other. With the file/ordinal profile every import stored all lines
// again. Deleted lines stay in history; readers check the latest source file.
const OCCURRENCE = '_source_occurrence';
const invoiceLinesV1 = profiles.get('trade:Rechnungsdetails_Z');
const invoiceLinesV2 = C.defineDataImportProfile({
  id: invoiceLinesV1.id + '.v2', entity: invoiceLinesV1.entity + '.v2', version: 2,
  sourceSystem: invoiceLinesV1.sourceSystem, schemaSha256: invoiceLinesV1.schemaSha256,
  sourceTable: invoiceLinesV1.sourceTable,
  fields: [...invoiceLinesV1.fields.filter(field => !field.source.startsWith('_source_')),
    { source: OCCURRENCE, target: 'occurrence', type: 'integer', nullable: false }],
  keyFields: ['Rechnungsnr', 'aid', OCCURRENCE], dataClasses: invoiceLinesV1.dataClasses,
});
profiles.set('trade:Rechnungsdetails_Z', invoiceLinesV2);
const legacyProfiles = new Map([['trade:ARTIKEL_FILIALEN', branchStockV1], ['trade:Rechnungsdetails_Z', invoiceLinesV1]]);
const readableProfiles = Object.freeze([...profiles.values(), ...legacyProfiles.values()]);
function profilesFor(source, name) {
  tableFor(source, name);
  const key = source + ':' + name;
  return legacyProfiles.has(key) ? [profiles.get(key), legacyProfiles.get(key)] : [profiles.get(key)];
}
function profileFor(source, name, profileHash) {
  const available = profilesFor(source, name);
  if (profileHash === undefined) return available[0];
  const profile = available.find(value => value.fingerprint === profileHash);
  if (!profile) C.fail('IMPORT_HISTORY_PROFILE_UNAVAILABLE');
  return profile;
}
function usesSnapshotMembership(profile) { return profile?.fingerprint === branchStockV2.fingerprint; }
function usesOccurrenceIdentity(profile) { return profile?.fingerprint === invoiceLinesV2.fingerprint; }
// One counter per table and source file, fed with every row in file order.
function sourceOccurrences(profile) {
  if (!usesOccurrenceIdentity(profile)) return null;
  const fields = profile.keyFields.filter(field => field !== OCCURRENCE), seen = new Map();
  return Object.freeze({ fields: Object.freeze(fields), next(raw) {
    const key = JSON.stringify(fields.map(field => raw[field] ?? null)), count = (seen.get(key) || 0) + 1;
    seen.set(key, count); return count;
  } });
}
function expandDecimal(value) {
  const string = String(value), match = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/u.exec(string);
  if (!match) return string;
  const [, sign, whole, fraction = '', exponent] = match, digits = whole + fraction, position = whole.length + Number(exponent);
  if (Math.abs(position) > 400) C.fail('IMPORT_DECIMAL_INVALID');
  return sign + (position <= 0 ? '0.' + '0'.repeat(-position) + digits : position >= digits.length ? digits + '0'.repeat(position - digits.length) : digits.slice(0, position) + '.' + digits.slice(position));
}
function prepareTradeFotoHistoryRow(source, name, raw, { fileSha256, rowNumber, profileHash, occurrence } = {}) {
  const table = tableFor(source, name), profile = profileFor(source, name, profileHash); C.exact(raw, table.columns.map(c => c.name));
  const row = {};
  for (const field of profile.fields.filter(f => !f.source.startsWith('_source_'))) {
    if (!Object.hasOwn(raw, field.source)) C.fail('IMPORT_FIELD_MISSING');
    let value = raw[field.source];
    if (field.type === 'identifier' && typeof value === 'number') { if (!Number.isSafeInteger(value)) C.fail('IMPORT_IDENTIFIER_PRECISION'); value = String(value); }
    if (['decimal', 'source_decimal'].includes(field.type) && typeof value === 'number') { if (!Number.isFinite(value)) C.fail('IMPORT_DECIMAL_INVALID'); value = expandDecimal(value); }
    // mdb-reader Date UTC components represent Access local civil values, including time-only 1899 dates.
    if (field.type === 'civil_datetime' && value instanceof Date) { if (!Number.isFinite(value.getTime())) C.fail('IMPORT_CIVIL_DATETIME_INVALID'); value = value.toISOString().slice(0, -1); }
    row[field.source] = value;
  }
  if (profile.keyFields.includes('_source_snapshot_sha256')) { row._source_snapshot_sha256 = C.sha(fileSha256); row._source_row = C.integer(rowNumber, 1); }
  if (usesOccurrenceIdentity(profile)) row[OCCURRENCE] = C.integer(occurrence, 1);
  return row;
}
function historySource(source, name, data, profileHash) { return Object.fromEntries(profileFor(source, name, profileHash).fields.map(f => [f.source, data[f.target]])); }
function historyKey(source, name, data, profileHash) { const row = historySource(source, name, data, profileHash); return profileFor(source, name, profileHash).keyFields.map(f => row[f]); }
function historyIdentity(protection, context, source, name, key) {
  // Access supplier invoice keys are case-insensitive; other historical identities stay unchanged.
  if(source==='trade'&&name==='Rechnung_A')key=key.map(v=>typeof v==='string'?v.toLocaleLowerCase('de-AT'):v);
  return protection.digest(['history-source', context.scopeId, context.sourceInstance, source, name, key]); }
const projectHistorySegments = require('./tradefoto-history-segment-plan').createSegmentProjector({ tableFor, profileFor }, C);
function historySegments(source, name, data, profileHash) {
  return projectHistorySegments(source, name, data, profileHash);
}
// Source roles remain separate; the GP employee number is never inferred from a seller ID.
function historyReferenceRequests(source, name, data, profileHash) {
  const row = historySource(source, name, data, profileHash), requests = [];
  for (const [field, value] of Object.entries(row)) {
    let table, role, dataClass = 'internal_business';
    if (/^KUND_NR$/iu.test(field)) { table = 'KUNDEN'; role = 'customer'; dataClass = 'customer_restricted'; }
    else if (/^(?:Verkäufer_?ID|weverkaeuferid)$/iu.test(field)) { table = 'MITARBEITER'; role = name === 'Umsatz_KASSE' ? 'header_seller' : name === 'Umsatz_Kasse_Details' ? 'line_seller' : 'seller'; dataClass = 'personnel_restricted'; }
    else if (/^(?:EAN|PEAN|SETEAN)$/u.test(field)) { table = 'ARTIKEL_STAMM'; role = field === 'SETEAN' ? 'set_article' : 'article'; }
    else if (/^(?:Filialid|Filiale|Filialid2|Anfilialid|Bestandsfilialid|InventurFilialid)$/iu.test(field)) { table = 'FILIALEN'; role = 'location.' + field.toLowerCase(); }
    if (table) requests.push({ table, role, key: value === null || value === '' ? null : [String(value)], dataClass });
  }
  return requests;
}
function historyParentRequest(source, name, data, profileHash) { return historyParentOf(source, name, historySource(source, name, data, profileHash)); }
// The same rule for a row that is already keyed by its source columns.
function historyParentOf(source, name, row) {
  if (source === 'trade' && name === 'Rechnungsdetails_A') return { name: 'Rechnung_A', key: [row.Rechnungsnr, row.Suchname] };
  if (source === 'trade' && name === 'Inventurdetails') return { name: 'Inventur', key: [row.Inventurnummer, row.InventurFilialid] };
  if (source === 'cash' && name === 'Umsatz_Kasse_Details') return { name: 'Umsatz_KASSE', key: ['Bonnr', 'Filialid', 'Kassenid', 'Bondatum'].map(f => row[f]) };
  if (source === 'cash' && name === 'KassenJournal_Details') return { name: 'KassenJournal', key: [row.Vorgang] };
  return null;
}
module.exports = { TRADEFOTO_HISTORY_METADATA: metadata, TRADEFOTO_HISTORY_PROFILES: Object.freeze([...profiles.values()]),
  TRADEFOTO_HISTORY_READABLE_PROFILES: readableProfiles,
  tableFor, profileFor, profilesFor, usesSnapshotMembership, usesOccurrenceIdentity, sourceOccurrences, prepareTradeFotoHistoryRow, historySource, historyKey, historyIdentity, historySegments, historyReferenceRequests, historyParentRequest, historyParentOf };
