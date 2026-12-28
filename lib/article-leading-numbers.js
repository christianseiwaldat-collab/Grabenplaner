'use strict';
// Adds the leading EAN beside every article number of a response, and the mark
// of used goods. The former number remains the key of all links, notes, images
// and saved selections.
const { normalizeSalesArticleIdentifier } = require('./sales-article-catalog');
const { ARTICLE_LEADING_NUMBER_STATEMENTS: S } = require('./persistence/statements/article-leading-numbers');
const { gpNumber } = require('../public/article-number');
// Damaged source numbers can contain control characters, which no article has
// and which PostgreSQL rejects for the whole query.
const usable = number => Boolean(number) && !/[\u0000-\u001f\u007f]/.test(number);
const FIELD = 'articleNumber', LEADING = 'leadingNumber', USED = 'usedGoods', BATCH = 500, MAX_NODES = 400000;

function collect(body) {
  const numbers = new Set(), stack = [body]; let nodes = 0;
  while (stack.length) {
    const value = stack.pop();
    if (!value || typeof value !== 'object') continue;
    if (++nodes > MAX_NODES) return null;
    if (Array.isArray(value)) { for (const item of value) if (item && typeof item === 'object') stack.push(item); continue; }
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) continue;
    if (typeof value[FIELD] === 'string' && value[FIELD] && value[FIELD].length <= 160) numbers.add(gpNumber(value[FIELD]));
    for (const item of Object.values(value)) if (item && typeof item === 'object') stack.push(item);
  }
  return numbers;
}
function withLeadingNumbers(value, leading, used = new Map()) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => withLeadingNumbers(item, leading, used));
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = withLeadingNumbers(item, leading, used);
    if (key === FIELD && typeof item === 'string') {
      const number = leading.get(gpNumber(item)), mark = used.get(gpNumber(item));
      if (number && !Object.hasOwn(value, LEADING)) result[LEADING] = number;
      if (mark && !Object.hasOwn(value, USED)) result[USED] = mark;
    }
  }
  return result;
}
async function leadingNumbers(access, numbers) {
  const result = new Map(), wanted = [...new Set([...numbers].map(gpNumber))].filter(usable);
  for (let offset = 0; offset < wanted.length; offset += BATCH) {
    for (const row of await access.queryAll(S.byNumber, { articleNumbers: wanted.slice(offset, offset + BATCH) })) {
      if (row.primaryIdentifier) result.set(row.articleNumber, row.primaryIdentifier);
    }
  }
  return result;
}
async function decorate(access, body, usedGoods = null) {
  const numbers = collect(body);
  if (!numbers?.size) return body;
  const leading = await leadingNumbers(access, numbers), known = usedGoods ? (await usedGoods()).articles : new Map();
  const used = new Map([...numbers].filter(number => known.has(number)).map(number => [number, known.get(number)]));
  return leading.size || used.size ? withLeadingNumbers(body, leading, used) : body;
}
// What a person enters or scans: the former number, today's number or any
// barcode of the article. The last digits of an EAN never identify an article.
async function resolveArticleNumber(access, value) {
  const number = gpNumber(value);
  if (!usable(number) || number.length > 80) return null;
  const [exact] = await access.queryAll(S.byNumber, { articleNumbers: [number] });
  if (exact) return exact.articleNumber;
  let identifier;
  try { identifier = normalizeSalesArticleIdentifier({ identifierValue: number, isPrimary: false, sourceField: 'input', sourceRank: 0 }); } catch { return null; }
  const rows = await access.queryAll(S.byBarcode, { canonicalGtin14: identifier.canonicalGtin14 });
  return rows.length === 1 ? rows[0].articleNumber : null;
}
// PDFs name an article exactly like the screens do.
function withPdfNumbers(access, pdf, usedGoods) {
  return { ...pdf, render: async input => pdf.render(await decorate(access(), input, usedGoods)) };
}
// Saved working states return to the server exactly as they were stored.
const SAVED_STATE = /\/(?:price-labels\/(?:projects|draft|library|templates)|[a-z-]*preferences|variants)(?:\/|$)/;
// A failed lookup must never withhold the actual answer.
function articleNumberResponses(access, usedGoods) {
  return (request, response, next) => {
    if (SAVED_STATE.test(String(request.originalUrl || '').split('?')[0])) return next();
    const send = response.json.bind(response);
    response.json = body => {
      if (response.statusCode >= 400 || !body || typeof body !== 'object') return send(body);
      response.json = send;
      decorate(access(), body, usedGoods).catch(() => body).then(result => { if (!response.destroyed && !response.headersSent) send(result); }).catch(next);
      return response;
    };
    next();
  };
}
module.exports = { collect, withLeadingNumbers, leadingNumbers, decorate, resolveArticleNumber, withPdfNumbers, articleNumberResponses };
