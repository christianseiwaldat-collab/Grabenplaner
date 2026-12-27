'use strict';
// The pages load well over a hundred scripts and stylesheets. Without a version
// in their address the browser asks for each one again on every visit. Here the
// served page names every file by its content, and exactly that version may stay
// in the browser. The files on disk are not changed.
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const REFERENCE = /(<(?:script|link)\b[^>]*?\s(?:src|href)=")(\/[A-Za-z0-9_./-]+\.(?:js|css))(")/g;
const ONE_YEAR = 'public, max-age=31536000, immutable', REVALIDATE = 'public, max-age=0';

function createStaticAssetVersions(root) {
  const base = path.resolve(root), assets = new Map(), pages = new Map();
  const unchanged = (saved, stat) => saved && saved.size === stat.size && saved.mtimeMs === stat.mtimeMs;
  function version(file) {
    const stat = fs.statSync(file), saved = assets.get(file);
    if (unchanged(saved, stat)) return saved.version;
    const value = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
    assets.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, version: value });
    return value;
  }
  function assetFile(address) {
    const file = path.resolve(base, '.' + address);
    return file.startsWith(base + path.sep) ? file : null;
  }
  // References that are not files of this folder stay exactly as they are.
  function versioned(html) {
    return html.replace(REFERENCE, (match, before, address, after) => {
      try { const file = assetFile(address); return file ? before + address + '?v=' + version(file) + after : match; } catch { return match; }
    });
  }
  function page(file) {
    const html = versioned(fs.readFileSync(file, 'utf8'));
    const etag = 'W/"' + crypto.createHash('sha256').update(html).digest('hex').slice(0, 32) + '"', saved = pages.get(file);
    if (saved?.etag === etag) return saved;
    const value = { etag, body: Buffer.from(html) };
    pages.set(file, value); return value;
  }
  function htmlFile(address) {
    const name = address === '/' ? '/index.html' : address;
    if (!/^\/[A-Za-z0-9_-]+\.html$/.test(name)) return null;
    const file = path.join(base, name.slice(1));
    return fs.existsSync(file) ? file : null;
  }
  return Object.freeze({
    versioned, version,
    pages(request, response, next) {
      if (!['GET', 'HEAD'].includes(request.method)) return next();
      let value;
      try { const file = htmlFile(request.path); if (!file) return next(); value = page(file); } catch { return next(); }
      response.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': REVALIDATE, ETag: value.etag });
      return response.send(value.body);
    },
    // Only the version that is really being served may stay. During an update an
    // older page can name an older version; that answer is asked for again.
    setHeaders(response, file) {
      const wanted = response.req?.query?.v;
      if (typeof wanted !== 'string') return;
      try { if (wanted === version(file)) response.setHeader('Cache-Control', ONE_YEAR); } catch { /* revalidated as before */ }
    },
  });
}
module.exports = { createStaticAssetVersions, ONE_YEAR, REVALIDATE };
