'use strict';
const { ACCESS_HISTORY_STATEMENTS: S, ACCESS_HISTORY_TABLES: TABLES } = require('../../statements/access-history');
const { tableFor, quote, folds, folded } = require('./access-tables');
const { entry, live, value, day, list, eachOf, cast } = require('./access-sql');
const of = name => tableFor(TABLES[name].kind, name);
const row = (table, alias) => `${alias}._row AS row,${alias}._first AS first,CASE WHEN ${alias}._absent<=:load THEN ${alias}._absent END AS absent,
  ${day(alias + '._date')} AS "businessDate",json_build_array(${table.columns.map(column => value(alias, column)).join(',')})::text AS payload`;
const next = 'r._row>:after ORDER BY r._row LIMIT :limit';
const reads = Object.values(TABLES).flatMap(({ name, statements }) => {
  const t = of(name);
  return [
    // An identifier shown before an import still leads to the same document.
    entry(statements.row, t.keys ? `SELECT ${row(t, 'r')} FROM ${t.relation} o JOIN ${t.relation} r ON ${t.keys.map(key => `r.${quote(key)}=o.${quote(key)}`).join(' AND ')} WHERE o._row=:row AND ${live('r')}`
      : `SELECT ${row(t, 'r')} FROM ${t.relation} r WHERE r._row=:row AND ${live('r')}`),
    entry(statements.page, `SELECT ${row(t, 'r')} FROM ${t.relation} r WHERE ${live('r')} AND ${next}`),
    ...Object.entries(statements.by).map(([column, statement]) => entry(statement, `SELECT ${row(t, 'r')} FROM ${eachOf('values', t, column, 'r')} WHERE ${next}`)),
    ...(statements.find ? [entry(statements.find, `SELECT k.ordinality AS ordinal,${row(t, 'r')} FROM jsonb_array_elements(:keys) WITH ORDINALITY k(key,ordinality)
      CROSS JOIN LATERAL (SELECT * FROM ${t.relation} i WHERE ${t.keys.map((key, i) => folds(t) ? `${folded('i.' + quote(key))}=${folded(`(k.key->>${i})`)}` : `i.${quote(key)}=${cast(t, key, `(k.key->>${i})`)}`).join(' AND ')} AND ${live('i')} OFFSET 0) r ORDER BY 1`)] : []),
  ];
});
const WE = of('WE'), COUNTED = of('Inventurdetails'), STOCK = of('ARTIKEL_FILIALEN');
const period = '(:dateFrom IS NULL OR r._date>=:dateFrom) AND (:dateTo IS NULL OR r._date<=:dateTo)';
// Undated movements come last, exactly once.
const dated = "COALESCE(r._date,DATE '0001-01-01')";
module.exports = { HISTORY: Object.freeze([...reads,
  entry(S.movements, `SELECT ${row(WE, 'r')} FROM ${WE.relation} r WHERE ${live('r')} AND ${period} AND (NOT :missingDate OR r._date IS NULL) AND ${next}`),
  entry(S.articleMovements, `SELECT ${row(WE, 'r')} FROM ${eachOf('values', WE, 'EAN', 'r')} WHERE ${period}
    AND (${dated}<:afterDate OR (${dated}=:afterDate AND r._row<:afterRow)) ORDER BY ${dated} DESC,r._row DESC LIMIT :limit`),
  entry(S.stocktakeLines, `SELECT ${row(COUNTED, 'r')} FROM ${COUNTED.relation} r WHERE r."Inventurnummer"=:number AND r."InventurFilialid"=:location AND ${live('r')} AND ${next}`),
  entry(S.branchStock, `SELECT ${row(STOCK, 'r')} FROM ${STOCK.relation} r WHERE r."FilialID"=ANY(${list('branches')}) AND ${live('r')} AND ${next}`),
  entry(S.articleBranchStock, `SELECT ${row(STOCK, 'r')} FROM ${eachOf('values', STOCK, 'EAN', 'r')} WHERE r."FilialID"=ANY(${list('branches')}) AND ${next}`),
]) };
