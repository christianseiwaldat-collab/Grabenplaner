'use strict';
const { definePersistenceStatement } = require('../contract');
const COLUMNS = { articleNumber: 'text', primaryIdentifier: { kind: 'text', nullable: true } };
const ARTICLE_LEADING_NUMBER_STATEMENTS = Object.freeze({
  byNumber: definePersistenceStatement({ id: 'article-leading-numbers.by-number', operation: 'queryAll',
    parameters: { articleNumbers: 'json' }, columns: COLUMNS }),
  bySearch: definePersistenceStatement({ id: 'article-leading-numbers.by-search', operation: 'queryAll',
    parameters: { pattern: 'text', limit: 'safe_integer' }, columns: COLUMNS }),
  // Current barcodes only: an identifier of an older article revision may have
  // moved to another article since.
  byBarcode: definePersistenceStatement({ id: 'article-leading-numbers.by-barcode', operation: 'queryAll',
    parameters: { canonicalGtin14: 'text' }, columns: COLUMNS }),
});
module.exports = { ARTICLE_LEADING_NUMBER_STATEMENTS };
