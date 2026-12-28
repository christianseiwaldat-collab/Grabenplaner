'use strict';
const { ARTICLE_LEADING_NUMBER_STATEMENTS: S } = require('../statements/article-leading-numbers');
const COLUMNS = 'article.article_number AS articleNumber,article.primary_identifier AS primaryIdentifier';
const ARTICLE_LEADING_NUMBERS_CATALOG = Object.freeze([
  { statement: S.byNumber, returning: false, sql: `SELECT ${COLUMNS} FROM sales_article_search_projection article
    WHERE article.article_number IN (SELECT value FROM json_each($articleNumbers))` },
  { statement: S.bySearch, returning: false, sql: `SELECT ${COLUMNS} FROM sales_article_search_projection article
    WHERE LOWER(article.primary_identifier) LIKE LOWER($pattern) ESCAPE '!' ORDER BY article.article_number LIMIT $limit` },
  { statement: S.byBarcode, returning: false, sql: `SELECT ${COLUMNS} FROM sales_article_search_projection article
    WHERE article.product_id IN (SELECT identifier.product_id FROM sales_article_identifiers identifier
      WHERE identifier.canonical_gtin14=$canonicalGtin14 AND identifier.source_snapshot_id=article.source_snapshot_id)
    ORDER BY article.article_number LIMIT 2` },
]);
module.exports = { ARTICLE_LEADING_NUMBERS_CATALOG };
