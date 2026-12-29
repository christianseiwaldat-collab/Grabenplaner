'use strict';
// The same orders, movements, stock, stocktakes, invoices and repairs for both
// stores, and every question GP asks about them. Answers name no storage.
const C = require('../../lib/data-import-contract');
const H = require('../../lib/tradefoto-history-profiles');
const TIME = '2026-09-17T09:00:00.000Z', LATER = '2026-09-18T09:00:00.000Z';
const BRANCHES = ['18', '19', '5', '0'], ARTICLES = ['005479', '005480', ...Array.from({ length: 12 }, (_, i) => String(100001 + i))];
const day = (month, date) => `2026-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}T00:00:00.000`;
function full(table, row) {
  const columns = H.tableFor('trade', table).columns.map(column => column.name), unknown = Object.keys(row).filter(name => !columns.includes(name));
  if (unknown.length) throw new Error(table + ' has no column ' + unknown);
  // Whole numbers arrive as numbers, everything else as text.
  const types = new Map(H.profileFor('trade', table).fields.map(field => [field.source, field.type]));
  const typed = ([name, value]) => [name, value === null || typeof value === 'boolean' ? value : types.get(name) === 'integer' ? Number(value) : String(value)];
  return { ...Object.fromEntries(columns.map(name => [name, null])), ...Object.fromEntries(Object.entries(row).map(typed)) };
}
// Unknown and unassigned branches, missing masters and heads, leading zeros,
// empty dates, negative and missing quantities, contradictory references.
function tradeContents() {
  const pick = (list, n) => list[n % list.length], stock = [], heads = [], details = [], shares = [], movements = [], repairs = [];
  ARTICLES.forEach((EAN, a) => BRANCHES.forEach((FilialID, b) => {
    if ((a + b) % 7 !== 6) stock.push({ EAN, FilialID, FBestand: pick(['3', '0', '-1', null, '2.5', '12'], a * 3 + b), Bestellt: pick(['4', null, '0'], a + b), im_Zulauf: pick([null, '1'], a), 'Bestandsänderungsdatum': day(9, 1 + a) });
  }));
  stock.push({ EAN: '777', FilialID: '18', FBestand: '1' }, { EAN: '005479', FilialID: '00', FBestand: '9' });
  for (let n = 1; n <= 24; n++) {
    heads.push({ BestellNr: String(n), Suchname: pick(['Canon', 'Sony', 'Hama', null], n), LFilialID: pick([18, 19, 5, null], n), Bestelldatum: n % 9 ? day(8, n) : null, erledigt: pick([false, false, true], n), BFirma: 'Lieferant ' + n % 4 });
    for (let i = 0; i < 1 + n % 3; i++) {
      const id = n * 100 + i, EAN = pick([...ARTICLES, '777'], n + i);
      details.push({ BestellId: String(id), BestellNr: n, EAN: i === 2 ? '005479' : EAN, BArtikelbezeichnung: 'Position ' + id, BMenge: pick(['5', '2', null], n + i), gMenge: pick(['2', '0', '5'], n), Verteiler: n % 2 === 0 });
      if (n % 2 === 0) for (const FilialID of ['18', '19']) shares.push({ BestellNr: String(n), BestellId: id, FilialID, EAN: i === 1 && n % 4 === 0 ? '999' : i === 2 ? '005479' : EAN, Menge: '2', GelMenge: pick(['0', '1', '2'], n) });
    }
  }
  const baskets = Array.from({ length: 9 }, (_, i) => ({ KorbID: String(i + 1), KEAN: pick(ARTICLES, i), Filiale: pick([18, 19, 5], i), UmlagerungvonFil: pick([19, 18, 18], i), KDatum: day(8, 3 + i), KArtikelbezeichnung: 'Umlagerung ' + i, KMenge: '2', Status: 'Umlagerung', erledigt: i % 2 === 0 }));
  for (let n = 1; n <= 90; n++) movements.push({ We_ID: String(n), We: n % 3 !== 0, Umlagerung: n % 3 === 0 || n % 10 === 1, EAN: n % 5 ? pick(ARTICLES, n) : pick(['OLD-1', '777', '005479'], n),
    FilialID: pick(['18', '19', '5'], n), Filialid2: n % 3 ? null : pick(['19', '18', '0'], n), Menge: pick(['1', '-2', '0', null, '7'], n), WEDatum: n % 13 ? day(8 + n % 2, 1 + n % 17) : null, AkWeDatum: null,
    Bestellnr: n % 4 ? n % 30 : null, KorbId: n % 6 ? null : 1 + n % 11, Suchname: pick(['Canon', 'Sony', 'Hama'], n), Lieferscheinnr: 'LS-' + n, Rechnungsnr: n % 2 ? null : 'RE-' + n });
  // Transfers without a date come last in the list of one article.
  for (const n of [95, 96]) movements.push({ We_ID: String(n), We: false, Umlagerung: true, EAN: '005479', FilialID: '18', Filialid2: '19', Menge: '1', WEDatum: null, AkWeDatum: null, Suchname: 'Hama' });
  const archive = ['OLD-1', 'OLD-2', '100003', '0815'].map((EAN, i) => ({ EAN, Artikelbezeichnung: 'Archiv ' + i, Anlagedatum: day(1, 1 + i), 'Löschdatum': i === 3 ? null : day(9, 1 + i) }));
  const counted = (n, location, positions) => ({ InventurNummer: String(n), InventurFilialid: location, InventurDatum: day(9, n - 95), gebucht: n % 2 === 0, Positionszahl: positions, PositiveDifferenzen: 2, NegativeDifferenzen: 1, OhneDifferenz: positions - 4, UnvollstaendigeMengen: 1 });
  const stocktakes = [counted(101, '18', 120), counted(101, '19', 60), counted(102, '18', 7), counted(103, '5', 9)];
  const lines = stocktakes.flatMap((head, h) => [['5', '6', '1'], ['1', '4', '3'], ['4', '2', '-2'], [null, null, null], ['1', '1', '3']].slice(0, 5 - h).map(([AlteMenge, NeueMenge, Differenz], i) => ({ ID: String(h * 10 + i), Inventurnummer: head.InventurNummer, InventurFilialid: head.InventurFilialid, EAN: pick([...ARTICLES, 'OLD-1', '777'], h * 5 + i), AlteMenge, NeueMenge, Differenz, NNPreis: '10' })));
  const invoices = [['RE-001', 'Demo'], ['RE-001', 'Zwei'], ['RE-003', 'Demo'], ['RE-004', 'Demo']].map(([Rechnungsnr, Suchname], i) => ({ ID: i + 1, Rechnungsnr, Suchname, BFirma: 'Firma ' + Suchname, Anlegedatum: day(7, 1 + i), Buchdatum: i === 1 ? null : day(7, 5 + i) }));
  // GP names an unknown article after any of its lines, so all of them agree.
  const positions = Array.from({ length: 14 }, (_, i) => ({ ID: String(i), we_id: String(100 + i), Rechnungsnr: pick(['RE-001', 'RE-001', 'RE-003', 'RE-004'], i), Suchname: pick(['demo', 'Zwei', 'Demo', 'Demo'], i), EAN: pick(['005479', '100002', 'OLD-1', '005479', '777'], i),
    Artikelbezeichnung: 'Rechnungsartikel ' + i % 5, menge: pick(['0.1', '-1', null, '3'], i), Rechnungspreis: pick(['247.06', null, '12.5'], i), NNPreis: '10', Filialid: 0, WELieferscheinnr: 'LS-' + i }));
  for (let n = 1; n <= 30; n++) repairs.push({ ReparaturNr: 1 + n % 20, FilialId: n <= 19 ? '18' : pick(['19', '5'], n), KUND_NR: pick([31, 42, 0, null, 77], n), AName: 'Gerät ' + n % 6, ANr: pick(['SN-1', 'SN-2', null, '0007'], n), erledigt: n % 2 === 0, Anlegedatum: n % 8 ? day(7, 1 + n % 20) : null, WerkstattName: 'Werkstatt ' + n % 3 });
  const customerInvoices = Array.from({ length: 12 }, (_, i) => ({ Rechnungsnr: String(500 + i), Filialid: pick(['18', '19', '5'], i), KUND_NR: pick([31, 42, 31, null], i), Anlegedatum: day(6, 1 + i), Rechnungsbetrag: '100', Gutschrift: i % 5 === 0, FilRe: i % 7 === 0 }));
  const invoiceLines = Array.from({ length: 24 }, (_, i) => ({ Rechnungsnr: 500 + i % 12, aid: 1 + i % 3, Filialid: pick(['18', '19'], i), Ean: pick(ARTICLES, i), Artikelbezeichnung: 'Kamera ' + i, menge: '1', KameraNr: pick(['SN-1', 'SN-9', null, '0007'], i), Lieferscheindatum: i % 4 ? day(6, 2 + i % 12) : null }));
  invoiceLines.push({ ...invoiceLines[3] });
  return {
    trade: { ARTIKEL_FILIALEN: stock },
    bestell: { BESTELLUNGEN: heads, BESTELLDETAILS: details, BestellVerteilung: shares, BESTELLKORB: baskets, Reparatur: repairs, Rechnung_Z: customerInvoices, Rechnungsdetails_Z: invoiceLines,
      ANGEBOTE: Array.from({ length: 6 }, (_, i) => ({ AngebotNr: String(i + 1), Filialid: pick(['18', '19'], i), Kund_Nr: pick([31, 42, 77], i), AngebotDatum: day(5, 1 + i) })),
      Auftrag: Array.from({ length: 6 }, (_, i) => ({ Id: String(i + 1), FilialId: pick(['18', '5'], i), KassenId: '1', KUND_NR: pick([31, 42], i), Anlegedatum: day(5, 10 + i) })),
      Teilzahlungen: Array.from({ length: 8 }, (_, i) => ({ Kund_Nr: pick([31, 42, 31], i), Rechnungsnr: 500 + i, Zahlbetrag: '10', Zahlungsdatum: i % 3 ? day(6, 20 + i) : null })) },
    weum: { WE: movements, 'ARTIKEL_STAMMGelöscht': archive },
    inventur: { Inventur: stocktakes, Inventurdetails: lines },
    lieferantenrechnungen: { Rechnung_A: invoices, Rechnungsdetails_A: positions },
  };
}
// The next file of every kind: some rows gone, some changed, some new.
function nextContents(contents) {
  const next = structuredClone(contents), { trade, bestell, weum, inventur, lieferantenrechnungen } = next;
  const change = (rows, every, values) => rows.forEach((row, i) => { if (i % every === 1) Object.assign(row, typeof values === 'function' ? values(row, i) : values); });
  const drop = (tables, name, test) => { tables[name] = tables[name].filter((row, i) => !test(row, i)); };
  drop(trade, 'ARTIKEL_FILIALEN', (_row, i) => i % 9 === 4); change(trade.ARTIKEL_FILIALEN, 5, { FBestand: '8' });
  change(bestell.BESTELLUNGEN, 6, { Suchname: 'Nikon', erledigt: true }); drop(bestell, 'BESTELLUNGEN', row => row.BestellNr === '7');
  drop(bestell, 'BESTELLDETAILS', (_row, i) => i % 11 === 3); change(bestell.BESTELLDETAILS, 4, { gMenge: '1' });
  drop(bestell, 'BestellVerteilung', (_row, i) => i % 8 === 2); change(bestell.BestellVerteilung, 5, { GelMenge: '1' });
  drop(bestell, 'Reparatur', (_row, i) => i % 10 === 6); change(bestell.Reparatur, 4, row => ({ erledigt: !row.erledigt }));
  drop(bestell, 'Rechnungsdetails_Z', (_row, i) => i === 3 || i === 8); change(bestell.Rechnungsdetails_Z, 6, { menge: '2' });
  change(bestell.Teilzahlungen, 3, { Zahlbetrag: '20' }); drop(bestell, 'ANGEBOTE', (_row, i) => i === 0);
  drop(weum, 'WE', (_row, i) => i % 17 === 5); change(weum.WE, 7, { Menge: '9' }); drop(weum, 'ARTIKEL_STAMMGelöscht', (_row, i) => i === 1);
  weum.WE.push(...[1, 2, 3].map(n => ({ ...weum.WE[n], We_ID: String(900 + n), WEDatum: day(9, 17) })));
  drop(inventur, 'Inventur', row => row.InventurFilialid === '5'); drop(inventur, 'Inventurdetails', row => row.InventurFilialid === '5'); change(inventur.Inventur, 2, { gebucht: true });
  drop(lieferantenrechnungen, 'Rechnung_A', row => row.Rechnungsnr === 'RE-004'); drop(lieferantenrechnungen, 'Rechnungsdetails_A', row => row.Rechnungsnr === 'RE-004'); change(lieferantenrechnungen.Rechnungsdetails_A, 3, { menge: '5' });
  return next;
}
const complete = contents => Object.fromEntries(Object.entries(contents).map(([kind, tables]) => [kind, Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.map(row => full(name, row))]))]));
const shaOf = tables => C.fingerprint(tables);

// Masters and assignments stay in the sealed store in both cases.
async function seedMasters(source, access) {
  await source.ingest('FILIALEN', BRANCHES.map(FilialID => ({ FilialID, FName: 'Filiale ' + FilialID })), { master: true });
  for (const key of ['18', '19']) {
    const record = (await source.masters.mappings({ table: 'FILIALEN', sourceInstance: 'tradefoto-trade', key })).items[0];
    const input = { recordId: record.id, expectedSourceRevision: record.revision, targetId: key, historical: false, reason: 'Synthetic comparison' };
    await source.masters.bind(input, (await source.masters.previewBinding(input)).planHash);
  }
  const { article } = await require('../sales-article-workspace-fixture').seedWorkspace({ access, source });
  await source.ingest('ARTIKEL_Warengruppen', [{ Warengruppe: 1, Bezeichnung: 'Waren' }], { master: true });
  await source.ingest('ARTIKEL_Sortimente', [{ Sortiment: 10, Warengruppe: 1, Bezeichnung: 'Kameras' }, { Sortiment: 11, Warengruppe: 1, Bezeichnung: 'Zubehör' }], { master: true });
  await source.ingest('ARTIKEL_STAMM', ARTICLES.slice(2).map((EAN, i) => ({ EAN, Artikelbezeichnung: 'Artikel ' + EAN, Sortiment: 10 + i % 2, DurchschnittEK: i % 4 ? String(10 * i) : null, Verkaufspreis: '99', Sachkonto: i === 5, OhneBestand: i === 6, Sortimentsart: 'Stamm' })), { master: true });
  return article;
}
async function seedSealed(source, contents, snapshotAt = TIME) {
  for (const [kind, tables] of Object.entries(contents)) for (const [name, rows] of Object.entries(tables))
    await source.ingest(name, rows, { sourceInstance: 'tradefoto-' + kind, snapshotAt, fileSha256: shaOf(tables) });
}

// Names of rows, versions and positions differ between the stores by design.
const STORAGE = new Set(['id', 'revision', 'orderId', 'orderRevision', 'recordId', 'sourceRevision', 'sourceHash', 'next', 'scanned', 'inspected', 'coverage', 'diagnostics', 'analysisId']);
function plain(value, hidden) {
  if (Array.isArray(value)) return value.map(item => plain(item, hidden));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !STORAGE.has(key) && !hidden.has(key)).map(([key, item]) => [key, key === 'positions' && Array.isArray(item) ? sorted(plain(item, hidden)) : plain(item, hidden)]));
}
const sorted = rows => rows.map(row => JSON.stringify(row)).sort().map(row => JSON.parse(row));

async function tradeAnswers({ run: read, detail = null, hidden = [], only = null }) {
  const skip = new Set(hidden), result = {}, seen = new Set();
  // `only` limits a repeated comparison to some kinds of questions.
  const run = (kind, query) => only && !only.includes(kind) ? Promise.resolve({ rows: [], skipped: true }) : read(kind, query);
  async function pages(kind, query = {}) {
    const rows = []; let last, cursor = null, count = 0;
    do {
      last = await run(kind, cursor ? { ...query, cursor } : query); rows.push(...(last.rows || [])); cursor = last.next;
      if (++count > 300) throw new Error('Endless pages of ' + kind);
    } while (cursor);
    for (const row of rows) if (row.id) seen.add(row.id);
    return { rows, last };
  }
  async function ask(kind, query = {}, { name = null, cumulative = false } = {}) {
    if (only && !only.includes(kind)) return [];
    const key = JSON.stringify([kind, name || query]);
    try {
      const { rows, last } = await pages(kind, query);
      result[key] = { rows: sorted(plain(cumulative ? last.rows : rows, skip)), ...plain({ available: last.available, totals: last.totals, article: last.article, articles: last.articles, sourceDate: last.sourceDate }, skip) };
      return rows;
    } catch (error) { if (!error.code) throw error; result[key] = error.code; return []; }
  }
  if (!only) result.context = plain(await run('context', {}).catch(error => ({ code: error.code })), skip);
  for (const query of [{}, { locationId: '18' }, { supplier: 'Canon' }, { query: 'Position 2' }, { dateFrom: '2026-08-05', dateTo: '2026-08-15' }]) await ask('purchasing', query);
  for (const query of [{}, { locationId: '19' }]) await ask('transfers', query);
  for (const query of [{}, { articleNumber: '005479' }, { movementType: 'transfer' }, { review: 'issues' }, { review: 'negative' }, { review: 'missing_date' }, { locationId: '18' }, { fromLocationId: '18' }, { dateFrom: '2026-09-01', supplier: 'Sony' }, { query: 'Archiv' }]) await ask('movements', query);
  for (const query of [{ articleNumber: '005479' }, { articleNumber: '005480' }, { articleNumber: '005479', dateFrom: '2026-09-02' }]) await ask('article-movements', query);
  for (const articleNumber of ['005479', '005480']) await ask('article-orders', { articleNumber });
  for (const query of [{}, { status: 'all' }, { status: 'current' }, { status: 'ambiguous' }, { query: 'Archiv 1' }, { query: 'OLD-1', searchMode: 'exact' }, { query: '100003', searchMode: 'exact', status: 'all' }]) await ask('article-history', query);
  const stocktakes = await ask('stocktakes');
  await ask('stocktakes', { locationId: '18', dateFrom: '2026-09-07' });
  for (const head of stocktakes) for (const difference of ['', 'inconsistent'])
    await ask('stocktakes', { stocktakeId: head.id, stocktakeVersion: String(head.revision), stocktakeSource: head.sourceHash, ...(difference ? { difference } : {}) }, { name: [head.number, head.sourceLocation, difference] });
  for (const query of [{ query: '777' }, { query: 'OLD-1' }, { query: 'HAMA' }, { articleNumber: '005479' }, { articleNumber: '100002' }, { articleNumber: 'OLD-1', dateFrom: '2026-07-01', dateTo: '2026-07-31' }, { articleNumber: '777', dateField: 'created' }]) await ask('supplier-invoices', query);
  const orders = await ask('orders');
  for (const query of [{ query: '7' }, { query: 'BE-12' }, { query: 'Sony', mode: 'contains' }, { mode: 'contains', locationId: '19' }]) await ask('orders', query);
  if (orders.length) {
    const { sourceRevision } = await run('orders', {});
    for (const order of orders) for (const part of Number(order.orderNumber) % 3 ? ['positions', 'distribution'] : ['header', 'positions', 'distribution', 'receipts'])
      await ask('order-detail', { orderId: order.id, orderRevision: order.revision, sourceRevision, part }, { name: [order.orderNumber, part] });
  }
  for (const query of [{}, { locationId: '19' }, { query: 'Artikel 10000' }, { group: '11' }]) { await ask('inventory', query); await ask('stock-summary', query, { cumulative: true }); }
  await ask('stock-summary', { locationId: 'trade-source:5' }, { cumulative: true });
  for (const query of [{}, { articleNumber: '100002' }, { locationId: '18' }, { suggestionType: 'blocked' }]) await ask('suggestions', query);
  const repairs = await ask('repairs');
  for (const query of [{ customer: '31' }, { customer: '0042' }, { serial: 'SN-1' }, { serial: '0007', customer: '77' }, { query: 'Werkstatt 2' }, { locationId: '18', dateFrom: '2026-07-05' }]) await ask('repairs', query);
  for (const row of repairs) result[JSON.stringify(['repair', row.documentNumber, row.sourceLocation])] = plain(await run('repair-detail', { id: row.id }), skip);
  for (const query of [{ customer: '31' }, { customer: '042' }, { customer: '31', locationId: '18' }, { customer: '31', dateFrom: '2026-06-03', dateTo: '2026-07-10' }]) await ask('customer-history', query);
  for (const query of [{ serial: 'SN-1' }, { serial: '0007' }, { serial: 'SN-9', articleNumber: '100004' }]) await ask('device-history', query);
  if (!only) for (const query of [{ stock: 'all', limit: 200 }, { locations: ['19'], stock: 'all', limit: 200 }, { query: 'HAMA' }]) {
    const value = await run('article-report-query', query).catch(error => ({ code: error.code }));
    result[JSON.stringify(['article-report', query])] = plain({ ...value, rows: value.rows && sorted(plain(value.rows, skip)) }, skip);
  }
  if (detail) for (const [name, read] of Object.entries(detail)) result[name] = plain(await read(), skip);
  return { result, seen: [...seen] };
}
module.exports = { TIME, LATER, tradeContents, nextContents, complete, shaOf, seedMasters, seedSealed, tradeAnswers };
