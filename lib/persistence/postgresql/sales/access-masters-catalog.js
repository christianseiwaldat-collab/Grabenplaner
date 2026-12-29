'use strict';
const { ACCESS_MASTERS: S } = require('../../statements/access-masters');
const { tableFor } = require('./access-tables');
const { entry, live, value } = require('./access-sql');
const relation = name => tableFor('trade', name), column = (name, key) => value('r', relation(name).columns.find(item => item.name === key));
const page = (statement, name, columns, where = '') => entry(statement, `SELECT r._row AS row,${columns} FROM ${relation(name).relation} r WHERE ${live('r')}${where} AND r._row>:after ORDER BY r._row LIMIT :limit`);
const numbers = (statement, name, key) => page(statement, name, `r."EAN" AS article,${column(name, key)}::text AS number`, ` AND r."EAN" IS NOT NULL AND r."${key}" IS NOT NULL`);
module.exports = { ACCESS_MASTERS: Object.freeze([
  entry(S.notes, `SELECT r._row AS row,${column('Artikel_Bemerkungen', 'Datum')} AS date,r."Text"::text AS text,r."LBAe"::text AS person
    FROM ${relation('Artikel_Bemerkungen').relation} r WHERE r."EAN"=:article AND ${live('r')} AND r."Text" IS NOT NULL ORDER BY r._row LIMIT :limit`),
  page(S.brands, 'Marken', 'r."Marke"::text AS brand'),
  numbers(S.orderNumbers, 'ARTIKEL_STAMM', 'Bestellnummer'), numbers(S.supplierNumbers, 'ARTIKEL_ZWEITLIEFERANT', 'ZBestellnummer'),
]) };
