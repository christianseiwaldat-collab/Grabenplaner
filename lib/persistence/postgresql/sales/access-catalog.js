'use strict';
const { ACCESS_CASH_STATEMENTS: S, ACCESS_CASH_TABLES: TABLES } = require('../../statements/access-cash');
const { ACCESS_LOAD_STATEMENTS: L, ACCESS_LOAD_COLUMNS } = require('../../statements/access-loads');
const { tableFor, quote } = require('./access-tables');
const { entry, live, value, day, list, numbers, eachOf } = require('./access-sql');

const HEAD = tableFor('cash', 'Umsatz_KASSE'), LINE = tableFor('cash', 'Umsatz_Kasse_Details');
const sameReceipt = (a, b) => HEAD.keys.map(key => `${a}.${quote(key)}=${b}.${quote(key)}`).join(' AND ');
const headOf = alias => `(SELECT p._row FROM ${HEAD.relation} p WHERE ${sameReceipt('p', alias)} AND ${live('p')})`;
const row = (table, alias, parent = table === LINE ? headOf(alias) : 'NULL::bigint') => `${alias}._row AS "sourceRow",${day(alias + '._date')} AS "businessDate",${parent} AS "parentRow",
  ${table.marksUsedGoods ? alias + '._used' : 'false'} AS used,json_build_array(${table.columns.map(column => value(alias, column)).join(',')})::text AS payload`;

const LOCATION = { Umsatz_Kasse_Details: 'Filialid', Tagesbericht: 'Filialid', KassenJournal_Details: 'Filiale', Umsatz_KASSE: 'Filialid' };
const SELLER = { Umsatz_Kasse_Details: 'Verkäuferid', Umsatz_KASSE: 'VerkäuferID' };
// :locations holds the numbers of one GP branch, or for the unassigned rows all assigned numbers.
const place = name => `CASE WHEN :unassigned THEN ${name} IS NULL OR ${name}<>ALL(${list('locations')}) ELSE ${name}=ANY(${list('locations')}) END`;
const page = alias => `${live(alias)} AND ${alias}._date BETWEEN :dateFrom AND :dateTo AND (${alias}._date<:afterDate OR (${alias}._date=:afterDate AND ${alias}._row<:afterRow))`;
const order = alias => `ORDER BY ${alias}._date DESC,${alias}._row DESC LIMIT :limit`;
const found = alias => `${alias}._row AS "sourceRow",${day(alias + '._date')} AS "businessDate"`;
function seller(name, alias, head) {
  const own = SELLER[name] ? `${alias}.${quote(SELLER[name])}` : 'NULL::text';
  return head ? `CASE WHEN :sellerRole='header_seller' THEN ${head}.${quote(SELLER.Umsatz_KASSE)} ELSE ${own} END` : own;
}
const search = Object.entries(S.search).map(([name, statement]) => {
  const t = tableFor('cash', name);
  return entry(statement, `SELECT ${found('r')} FROM ${t.relation} r WHERE ${page('r')} AND ${place('r.' + quote(LOCATION[name]))} ${order('r')}`);
});
const searchSeller = Object.entries(S.searchSeller).map(([name, statement]) => {
  const t = tableFor('cash', name), joined = t === LINE, who = seller(name, 'r', joined ? 'h' : null);
  return entry(statement, `SELECT ${found('r')} FROM ${t.relation} r ${joined ? `JOIN ${HEAD.relation} h ON ${sameReceipt('h', 'r')} AND ${live('h')}` : ''}
    WHERE ${page('r')} AND ${place('r.' + quote(LOCATION[name]))} AND :sellerRole<>''
    AND CASE WHEN :sellerMissing THEN ${who} IS NULL OR ${who}<>ALL(${list('sellers')}) ELSE ${who}=ANY(${list('sellers')}) END ${order('r')}`);
});
const searchCustomer = Object.entries(S.searchCustomer).map(([name, statement]) => {
  const t = tableFor('cash', name), who = seller(name, 'r', 'h');
  return entry(statement, `SELECT ${found('r')} FROM ${eachOf('customers', HEAD, 'KUND_NR', 'h')} JOIN ${t.relation} r ON ${t === HEAD ? 'r._row=h._row' : sameReceipt('h', 'r')}
    WHERE ${page('r')} AND ${place('r.' + quote(LOCATION[name]))}
    AND CASE :sellerMode WHEN 'none' THEN true WHEN 'unassigned' THEN ${who} IS NULL OR ${who}<>ALL(${list('sellers')}) ELSE ${who}=ANY(${list('sellers')}) END ${order('r')}`);
});
const REFERENCES = { FILIALEN: ['Filialid', 'Filiale', 'FilialId'], MITARBEITER: ['VerkäuferID', 'Verkäuferid'], ARTIKEL_STAMM: ['EAN'], KUNDEN: ['KUND_NR'] };
const sources = Object.entries(S.sources).map(([kind, statement]) => entry(statement, `SELECT "sourceId" FROM (${TABLES.flatMap(definition => {
  const t = tableFor('cash', definition.name), column = REFERENCES[kind].find(name => t.columns.some(item => item.name === name));
  return column ? [`SELECT DISTINCT r.${quote(column)} AS "sourceId" FROM ${t.relation} r WHERE ${live('r')} AND r.${quote(column)}<>''${kind === 'FILIALEN' ? '' : ` AND r.${quote(column)}<>'0'`}`] : [];
}).join(' UNION ')}) s ORDER BY 1`));

const CASH = [
  ...TABLES.map(definition => { const t = tableFor('cash', definition.name);
    return entry(definition.statements.row, `SELECT ${row(t, 'r')} FROM ${t.relation} r WHERE r._row=:sourceRow AND ${live('r')}`); }),
  entry(S.children, `SELECT ${row(LINE, 'r', 'h._row')} FROM ${HEAD.relation} h JOIN ${LINE.relation} r ON ${sameReceipt('r', 'h')} AND ${live('r')}
    WHERE h._row=:parentRow AND ${live('h')} ORDER BY r._row LIMIT :limit`),
  entry(S.heads, `SELECT ${row(HEAD, 'r')} FROM ${HEAD.relation} r WHERE r._row=ANY(${numbers('ordinals')}) AND ${live('r')} ORDER BY r._row LIMIT :limit`),
  entry(S.lines, `SELECT ${row(LINE, 'r', 'h._row')} FROM ${HEAD.relation} h JOIN ${LINE.relation} r ON ${sameReceipt('r', 'h')} AND ${live('r')}
    WHERE h._row=ANY(${numbers('ordinals')}) AND ${live('h')} ORDER BY r._row LIMIT :limit`),
  ...search, ...searchSeller, ...searchCustomer,
  entry(S.searchArticle, `SELECT ${found('r')},${headOf('r')} AS "parentRow" FROM ${LINE.relation} r WHERE r."EAN"=:article AND ${page('r')} AND ${place('r."Filialid"')} ${order('r')}`),
  entry(S.issues, `SELECT ${found('h')} FROM ${HEAD.relation} h WHERE ${live('h')} AND ((h._date BETWEEN :dateFrom AND :dateTo) OR h._date IS NULL)
    AND (h._date IS NULL OR NOT EXISTS(SELECT 1 FROM ${LINE.relation} r WHERE ${sameReceipt('r', 'h')} AND ${live('r')}))
    AND ((:afterDate IS NOT NULL AND (h._date<:afterDate OR h._date IS NULL)) OR (h._date IS NOT DISTINCT FROM :afterDate AND h._row<:afterRow))
    ORDER BY h._date DESC NULLS LAST,h._row DESC LIMIT :limit`),
  entry(S.receipts, `SELECT ${row(HEAD, 'r')} FROM ${HEAD.relation} r WHERE r."Filialid"=:location AND ${page('r')} ${order('r')}`),
  ...[[S.articleRows, LINE, 'EAN'], [S.customerRows, HEAD, 'KUND_NR']].map(([statement, t, column]) => entry(statement, `SELECT ${row(t, 'r')} FROM ${eachOf('keys', t, column, 'r')}
    WHERE r._date BETWEEN :dateFrom AND :dateTo AND r._row>:after ORDER BY r._row LIMIT :limit`)),
  entry(S.bounds, `SELECT ${['ASC', 'DESC'].map((direction, i) => `(SELECT ${day('r._date')} FROM ${LINE.relation} r WHERE ${live('r')} AND r._date IS NOT NULL ORDER BY r._date ${direction} LIMIT 1) AS "${i ? 'dateTo' : 'dateFrom'}"`).join(',')}`),
  ...sources,
  entry(S.bindings, 'SELECT source_id AS "sourceId",target_id AS "targetId",historical,source_only AS "sourceOnly" FROM kassa.access_cash_bindings WHERE load=:load AND kind=:kind ORDER BY source_id'),
  entry(S.binding, 'SELECT target_id AS "targetId",historical FROM kassa.access_cash_bindings WHERE load=:load AND kind=:kind AND source_id=:sourceId'),
  entry(S.clearBindings, 'DELETE FROM kassa.access_cash_bindings WHERE load>=:load'),
  entry(S.insertBindings, `INSERT INTO kassa.access_cash_bindings SELECT :load,v.kind,v."sourceId",v."targetId",v.historical,v."sourceOnly"
    FROM jsonb_to_recordset(:rows) v(kind text,"sourceId" text,"targetId" text,historical boolean,"sourceOnly" boolean)`),
];
const snake = name => name.replace(/[A-Z]/gu, letter => '_' + letter.toLowerCase()).replace('sha256', 'sha256');
const LOADS = [
  entry(L.active, 'SELECT load,previous,revision FROM integration.access_active WHERE kind=:kind'),
  entry(L.states, 'SELECT kind,load,previous,revision FROM integration.access_active ORDER BY kind'),
  entry(L.get, `SELECT ${Object.keys(ACCESS_LOAD_COLUMNS).map(name => (name === 'info' ? 'info::text' : name === 'fileSha256' ? 'file_sha256' : snake(name)) + ` AS "${name}"`).join(',')} FROM integration.access_loads WHERE kind=:kind AND load=:load`),
  entry(L.unfinished, "SELECT load FROM integration.access_loads WHERE kind=:kind AND load<>:load AND status IN ('applying','reverting') ORDER BY load LIMIT 1"),
  entry(L.status, 'UPDATE integration.access_loads SET status=:status,activated_at=COALESCE(:activatedAt,activated_at) WHERE kind=:kind AND load=:load'),
  entry(L.publication, "UPDATE integration.access_loads SET info=jsonb_set(info,'{publication}',:publication) WHERE kind=:kind AND load=:load"),
  entry(L.insertActive, 'INSERT INTO integration.access_active VALUES(:kind,:load,NULL,1) ON CONFLICT DO NOTHING'),
  entry(L.updateActive, 'UPDATE integration.access_active SET load=:load,previous=:previous,revision=revision+1 WHERE kind=:kind AND revision=:revision'),
];
module.exports = { CATALOG: Object.freeze([...CASH, ...require('./access-history-catalog').HISTORY, ...require('./access-import-catalog').ACCESS_IMPORT, ...require('./access-masters-catalog').ACCESS_MASTERS, ...LOADS]) };
