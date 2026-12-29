'use strict';
// COPY ... FROM STDIN for the pinned pg driver, without another package. The
// caller names the relation and columns; values are always sent as data.
const { once } = require('node:events');
const { setImmediate: nextTurn } = require('node:timers/promises');
const FLUSH_BYTES = 1024 * 1024;
// Access columns are also called "%A" or "R2+". Quotes and control characters
// can never appear, so a quoted name always stays one identifier.
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_ %+.-]*$|^%[\p{L}\p{N}]+$/u;

function quoted(name) {
  if (typeof name !== 'string' || Buffer.byteLength(name) > 63 || !NAME.test(name)) throw new TypeError('COPY_NAME_INVALID');
  return '"' + name + '"';
}
// The text format of COPY. NULL and an empty text stay different values.
function field(value) {
  if (value === null || value === undefined) return '\\N';
  if (typeof value === 'boolean') return value ? 't' : 'f';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('COPY_VALUE_INVALID');
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (Buffer.isBuffer(value)) return '\\\\x' + value.toString('hex');
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) throw new TypeError('COPY_VALUE_INVALID');
    return value.toISOString().slice(0, 23).replace('T', ' ');
  }
  if (typeof value !== 'string' || value.includes('\u0000')) throw new TypeError('COPY_VALUE_INVALID');
  return /[\\\t\n\r]/u.test(value)
    ? value.replace(/[\\\t\n\r]/gu, c => c === '\\' ? '\\\\' : c === '\t' ? '\\t' : c === '\n' ? '\\n' : '\\r') : value;
}

class CopyIn {
  constructor(text, rows, width) {
    this.text = text; this.rows = rows; this.width = width; this.sent = 0; this.rowCount = null;
    this.failure = null; this.closed = false; this.stop = new AbortController();
  }
  submit(connection) { connection.query(this.text); }
  handleCopyInResponse(connection) {
    this.#pump(connection).then(() => { if (!this.closed) connection.endCopyFrom(); }, error => {
      // After a server error the connection already belongs to the next query.
      if (this.closed) return;
      this.failure = error; connection.sendCopyFail('GP_SOURCE_FAILED');
    });
  }
  async #pump(connection) {
    let parts = [], size = 0;
    const flush = async () => {
      if (this.closed) return;
      connection.sendCopyFromChunk(Buffer.from(parts.join(''), 'utf8')); parts = []; size = 0;
      // Wait for the socket instead of collecting a whole table in memory.
      if (connection.stream.writableNeedDrain) await once(connection.stream, 'drain', { signal: this.stop.signal });
      // A fast socket never needs to drain. Give an error of the server the
      // chance to arrive before the next megabyte is produced.
      await nextTurn();
    };
    for await (const row of this.rows) {
      if (this.closed) return;
      if (!Array.isArray(row) || row.length !== this.width) throw new TypeError('COPY_ROW_INVALID');
      const line = row.map(field).join('\t') + '\n';
      parts.push(line); size += line.length; this.sent++;
      if (size >= FLUSH_BYTES) await flush();
    }
    if (parts.length) await flush();
  }
  #finish(error) {
    if (this.closed) return;
    this.closed = true; this.stop.abort();
    if (error) this.callback(error); else this.callback(null, { rowCount: this.rowCount });
  }
  handleCommandComplete(message) { const match = /^COPY (\d+)$/u.exec(message.text); if (match) this.rowCount = Number(match[1]); }
  handleReadyForQuery() { this.#finish(this.rowCount === this.sent ? null : new Error('COPY_COUNT_MISMATCH')); }
  // pg reports an error instead of handleReadyForQuery. A failing source is the
  // cause of the server's message and therefore the error the caller sees.
  handleError(error) { this.#finish(this.failure ?? error); }
  handleRowDescription() {} handleDataRow() {} handlePortalSuspended() {} handleEmptyQuery() {} handleCopyData() {}
}

function copyRows(client, { schema, table, columns, rows }) {
  if (!Array.isArray(columns) || !columns.length || new Set(columns).size !== columns.length) throw new TypeError('COPY_COLUMNS_INVALID');
  const text = `COPY ${quoted(schema)}.${quoted(table)} (${columns.map(quoted).join(',')}) FROM STDIN`;
  return new Promise((resolve, reject) => {
    const query = new CopyIn(text, rows, columns.length);
    query.callback = (error, result) => error ? reject(error) : resolve(result);
    client.query(query);
  });
}
module.exports = { copyRows, copyField: field };
