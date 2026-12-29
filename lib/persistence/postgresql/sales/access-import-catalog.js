'use strict';
const { ACCESS_IMPORT_STATEMENTS: S, ACCESS_MASTER_TABLES: MASTERS } = require('../../statements/access-import');
const { tableFor, quote } = require('./access-tables');
const { entry, live, value, list } = require('./access-sql');
// A function takes at most 100 values, the article table has more columns.
function payload(t, alias) {
  const values = t.columns.map(column => value(alias, column)), parts = [];
  for (let i = 0; i < values.length; i += 100) parts.push(`jsonb_build_array(${values.slice(i, i + 100).join(',')})`);
  return `(${parts.join(' || ')})::text`;
}
const inFile = alias => `${live(alias)} AND (${alias}._absent IS NULL OR ${alias}._absent>:load)`;
const page = (statement, t) => entry(statement, `SELECT r._row AS row,${payload(t, 'r')} AS payload FROM ${t.relation} r WHERE ${inFile('r')} AND r._row>:after ORDER BY r._row LIMIT :limit`);
const articles = tableFor('trade', 'ARTIKEL_STAMM'), aliases = tableFor('trade', 'ARTIKEL_ZWEITEAN');
module.exports = { ACCESS_IMPORT: Object.freeze([
  // The former row of the same key ended with the load before this one.
  ...MASTERS.map(({ name, changed }) => {
    const t = tableFor('trade', name), same = t.keys.map(key => `f.${quote(key)}=r.${quote(key)}`).join(' AND ');
    return entry(changed, `SELECT r._row AS row,${payload(t, 'r')} AS payload,
      (SELECT ${payload(t, 'f')} FROM ${t.relation} f WHERE ${same} AND f._last=:load-1) AS former
      FROM ${t.relation} r WHERE r._first=:load AND r._row>:after ORDER BY r._row LIMIT :limit`);
  }),
  page(S.articles, articles), page(S.aliases, aliases),
  entry(S.aliasOwners, `SELECT r."ZweitEAN" AS alias,r."EAN" AS article FROM ${aliases.relation} r WHERE r."ZweitEAN"=ANY(${list('keys')}) AND ${live('r')}`),
  entry(S.articlesByNumber, `SELECT r._row AS row,${payload(articles, 'r')} AS payload FROM ${articles.relation} r WHERE r."EAN"=ANY(${list('keys')}) AND ${inFile('r')}`),
  entry(S.findings, `SELECT source_row AS "rowNumber",code,detail::text AS detail FROM integration.access_findings
    WHERE kind=:kind AND load=:load AND table_name=:table AND source_row>:after AND (:duplicates OR code<>'IMPORT_DUPLICATE_ROW') ORDER BY source_row LIMIT :limit`),
  entry(S.newestTrade, `SELECT load FROM integration.access_loads WHERE kind='trade' AND status IN ('loaded','held','applying','active') ORDER BY load DESC LIMIT 1`),
  entry(S.newestLoads, `SELECT DISTINCT ON(kind) kind,file_sha256 AS "fileSha256",created_at AS "createdAt" FROM integration.access_loads WHERE owner_id=:ownerId ORDER BY kind,load DESC`),
  entry(S.approve, `UPDATE integration.access_loads SET status='loaded',info=info||jsonb_build_object('approval',:approval) WHERE kind=:kind AND load=:load AND status='held'`),
]) };
