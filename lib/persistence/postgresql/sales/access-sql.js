'use strict';
// Building blocks of the reads on the plain Access tables.
const crypto = require('node:crypto');
const { quote } = require('./access-tables');
const TYPES = { safe_integer: 'bigint', text: 'text', date: 'date', boolean: 'boolean', json: 'jsonb', utc_timestamp: 'timestamptz' };

// SQL names its parameters like the statement does: :load, :dateFrom, ...
function entry(statement, sql) {
  const parameterOrder = Object.keys(statement.parameters);
  const compiled = sql.replace(/(?<!:):([a-z][A-Za-z]*)/gu, (_match, name) => {
    const index = parameterOrder.indexOf(name); if (index < 0) throw new Error('Unknown parameter ' + name + ' in ' + statement.id);
    const definition = statement.parameters[name];
    return `$${index + 1}::${TYPES[definition.kind || definition]}`;
  });
  // The name changes with the text, so that a connection never reuses an old plan.
  const name = statement.id.slice(0, 50) + '.' + crypto.createHash('sha256').update(compiled).digest('hex').slice(0, 12);
  return Object.freeze({ statement, sql: compiled, parameterOrder: Object.freeze(parameterOrder), returning: false, name });
}
const live = alias => `${alias}._first<=:load AND (${alias}._last IS NULL OR ${alias}._last>=:load)`;
const value = (alias, column) => {
  const name = alias + '.' + quote(column.name);
  if (column.type === 'civil_datetime') return `to_char(${name},'YYYY-MM-DD"T"HH24:MI:SS.MS')`;
  return ['source_decimal', 'decimal', 'guid'].includes(column.type) ? name + '::text' : name;
};
const day = expression => `to_char(${expression},'YYYY-MM-DD')`;
const list = name => `ARRAY(SELECT jsonb_array_elements_text(:${name}))`;
const numbers = name => `ARRAY(SELECT value::bigint FROM jsonb_array_elements_text(:${name}))`;
// Numbers are looked up one by one through their index. As one condition the
// planner expects far more rows, because number 0 stands for no customer.
const eachOf = (name, t, column, alias) => `(SELECT DISTINCT value FROM jsonb_array_elements_text(:${name})) n CROSS JOIN LATERAL
    (SELECT * FROM ${t.relation} i WHERE i.${quote(column)}=${cast(t, column, 'n.value')} AND ${live('i')} OFFSET 0) ${alias}`;
// Only whole numbers may be asked for in an integer column; the reader checks it.
const cast = (t, column, expression) => t.columns.find(item => item.name === column).type === 'integer' ? `(${expression})::bigint` : expression;
module.exports = { entry, live, value, day, list, numbers, eachOf, cast };
