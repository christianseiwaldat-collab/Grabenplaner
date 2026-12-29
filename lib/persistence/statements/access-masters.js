'use strict';
// Article notes, supplier order numbers and brands have no key of their own in
// the source system. They are read from the plain tables of the newest file.
const { definePersistenceStatement } = require('../contract');
const nullable = { kind: 'text', nullable: true };
const def = (id, parameters, columns) => definePersistenceStatement({ id: 'access-masters.' + id, operation: 'queryAll', parameters, columns });
const PAGE = { load: 'safe_integer', after: 'safe_integer', limit: 'safe_integer' };
const NUMBERS = { row: 'safe_integer', article: 'text', number: 'text' };
module.exports = { ACCESS_MASTERS: Object.freeze({
  notes: def('notes', { load: 'safe_integer', article: 'text', limit: 'safe_integer' }, { row: 'safe_integer', date: nullable, text: 'text', person: nullable }),
  brands: def('brands', PAGE, { row: 'safe_integer', brand: nullable }),
  orderNumbers: def('order-numbers', PAGE, NUMBERS),
  supplierNumbers: def('supplier-numbers', PAGE, NUMBERS),
}) };
