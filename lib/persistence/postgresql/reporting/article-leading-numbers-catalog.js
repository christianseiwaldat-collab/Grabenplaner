'use strict';
const { ARTICLE_LEADING_NUMBER_STATEMENTS: S } = require('../../statements/article-leading-numbers');
const { ARTICLE_LEADING_NUMBERS_CATALOG: source } = require('../../catalogs/article-leading-numbers-catalog');
const { compileSalesEntry } = require('../sales/catalog');
const { relation } = require('../sales/layout');
const ARTICLE_LEADING_NUMBERS_CATALOG = Object.freeze([
  { statement: S.byNumber, returning: false, parameterOrder: ['articleNumbers'],
    sql: `SELECT article.article_number AS "articleNumber",article.primary_identifier AS "primaryIdentifier"
      FROM ${relation('sales_article_search_projection')} article
      WHERE article.article_number IN (SELECT jsonb_array_elements_text($1::jsonb))` },
  ...[S.bySearch, S.byBarcode].map(statement => compileSalesEntry(source.find(entry => entry.statement === statement), 8).providerEntry),
]);
module.exports = { ARTICLE_LEADING_NUMBERS_CATALOG };
