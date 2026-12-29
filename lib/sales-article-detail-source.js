'use strict';
const { loadManagedDataImportProtection } = require('./data-import-managed-protection');
const { createSalesMasterReader } = require('./persistence/repositories/sales-master-data');
const { buildSalesArticlePriceMatrix, AUX_FIELDS } = require('./sales-article-price-matrix');
const { articleCalculation } = require('./branch-article-basis');
const { productLinks } = require('./branch-article-detail');
const { loadSalesArticleBranchStock } = require('./sales-article-branch-stock');
const DESCRIPTION_FIELDS = new Set(['AKurzbeschreibung','ALieferumfang','ShopText','Meldungstext']);
const GROUPS = [
  { id: 'master', title: 'Importierte Stammdaten', fields: [['Marke','Marke'],['Sortiment','WGR / Sortiment'],['Sortimentsart','Sortimentsart'],['Einheit','Einheit'],['MWST','MwSt-Kennzeichen'],['Artikelbezeichnung3','Weitere Bezeichnung'],['ArtikelBezInternet','Internetbezeichnung'],['Erklärung','Erklärung']] },
  { id: 'supplier', title: 'Lieferant & Bestellung', fields: [['Suchname','Lieferant'],['Kondition','Kondition'],['Bestellnummer','Bestellnummer'],['Bestelleinheit','Bestelleinheit'],['GWertmenge','Wertmenge'],['AZweitLief','Zweitlieferanten'],['Bestelldaten','Bestelldaten'],['LBemerkung','Lieferantenbemerkung']] },
  { id: 'stock', title: 'Bestand laut Import', fields: [['Filialbestand','Filialbestand'],['AgBestand','AgBestand (Quellwert)'],['Bestellt','Bestellt'],['Reserviert','Reserviert'],['Gerichtet','Gerichtet'],['Mindestbestand','Mindestbestand'],['Lager Sollmenge','Lager-Sollmenge'],['BDatenVom','Bestandsdaten vom']] },
  { id: 'flags', title: 'Kennzeichen', fields: [['Abverkauf','Abverkauf'],['Auslaufartikel','Auslaufartikel'],['Sonderbestellung','Sonderbestellung'],['Set','Set'],['Kommission','Kommission'],['OhneBestand','Ohne Bestand'],['Gerät','Gerät'],['Sachkonto','Sachkonto'],['Internet','Internet'],['IAngebot','Internetangebot'],['Gelegenheit','Gelegenheit'],['VKKosten','VK-Kosten']] },
  { id: 'description', title: 'Beschreibung & Lieferumfang', fields: [['AKurzbeschreibung','Kurzbeschreibung'],['ALieferumfang','Lieferumfang'],['ShopText','Shoptext'],['Meldungstext','Hinweis']] },
  { id: 'links', title: 'Produktlinks', fields: [['HerstellerLink','Produktlink']] },
];
function projectSalesArticleSourceField(key, label, raw) {
  const value = raw === true ? 'Ja' : raw === false ? 'Nein' : String(raw);
  if (key === 'HerstellerLink') {
    try {
      const url = new URL(value.trim());
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
        return { label: /(^|\.)geizhals\.(at|de|eu)$/i.test(url.hostname) ? 'Geizhals' : label, value: url.href, href: url.href };
      }
    } catch {}
  }
  return { id: key, label, value, ...(DESCRIPTION_FIELDS.has(key) ? { richText: { format:'gp-article-description-v1',
    ...require('./sales-article-description').sanitizeArticleDescription(value) } } : {}) };
}
async function loadSalesArticleDetailData({ access, vault, article, projection, session, scopeId = 'grabenplaner-main', section = 'all' }) {
  if (!['all','main','notes','orders'].includes(section)) throw new TypeError('Invalid article detail section');
  const empty = () => ({ sourceSections: [], notes: {items: [], available: false, sourceAt: null}, branchStock: { rows: [], sourceAt: null },
    priceMatrix: buildSalesArticlePriceMatrix(article, null, projection) });
  if (!projection.read || !String(article.sourceSystem).startsWith('tradefoto')) return empty();
  const protection = await loadManagedDataImportProtection({ access, vault, create: false });
  if (!protection) return empty();
  try {
    const reader = createSalesMasterReader({ protection, scopeId });
    return await access.transaction(async tx => {
      require('./persistence/repositories/import-reader-cache').start(tx);
      const loadNotes = () => require('./sales-article-notes').loadSalesArticleNotes({access, tx, reader, protection, article, scopeId});
      if (section === 'notes') return {notes: await loadNotes()};
      const loadStock = () => loadSalesArticleBranchStock({
        access, tx, protection, reader, article, scopeId, session, deferOrderDetails: section === 'main' });
      if (section === 'orders') return {branchStock: await loadStock()};
      const names = [...new Set([...GROUPS.flatMap(g => g.fields.map(f => f[0])), ...AUX_FIELDS, 'DurchschnittEK'])];
      const metadata = require('./tradefoto-master-profiles').tableFor('ARTIKEL_STAMM');
      const allowed = names.filter(name => {
        const column = metadata.columns.find(c => c.name === name);
        return column && (column.dataClass === 'internal_business'
          || column.dataClass === 'catalog_prices' && projection.pricesRead
          || column.dataClass === 'catalog_costs' && projection.costsRead);
      });
      const source = await reader.byKey(tx, 'ARTIKEL_STAMM', [article.sourceArticleKey], allowed);
      const notes = section === 'main' ? {items:[],available:false,sourceAt:null,deferred:true} : await loadNotes();
      if (!source) return {...empty(), notes};
      const group = source.Sortiment == null ? null : await reader.byKey(tx, 'ARTIKEL_Sortimente', [String(source.Sortiment)], ['Bezeichnung']);
      if (group) {
        const used = (await require('./persistence/repositories/used-goods-index').readUsedGoodsIndex(tx, { protection, scopeId })).groups.has(String(source.Sortiment));
        if (group.Bezeichnung || used) source.Sortiment = `${source.Sortiment} · ${require('./tradefoto-used-goods').groupLabel(group.Bezeichnung, used)}`;
      }
      let supplierTitle = '';
      if (source.Suchname) {
        const supplier = await reader.byKey(tx, 'LIEFERANTEN', [String(source.Suchname)], ['Firma']);
        supplierTitle = String(supplier?.Firma || '').trim();
        if (!supplierTitle) {
          const code = String(source.Suchname).trim();
          const variants = [...new Set([code, code.toUpperCase(), code.toLowerCase(), code.slice(0,1).toUpperCase() + code.slice(1).toLowerCase()])].filter(v => v !== String(source.Suchname));
          const labels = [];
          for (const variant of variants) {
            const value = await reader.byKey(tx, 'LIEFERANTEN', [variant], ['Firma']);
            if (String(value?.Firma || '').trim()) labels.push(String(value.Firma).trim());
          }
          if (labels.length === 1) supplierTitle = labels[0];
        }
        if (!supplierTitle) {
          // Access source keys are case-sensitive; UI codes may differ in case or spacing.
          // Use only a unique company label from the trusted, narrowly projected dictionary.
          const normalized = value => String(value || '').trim().toLocaleUpperCase('de-AT');
          let rows = [];
          try { rows = await reader.dictionary(tx, 'LIEFERANTEN', ['Suchname', 'Firma']); }
          catch (error) { if (error.code !== 'IMPORT_REPORT_METADATA_LIMIT') throw error; }
          const matches = rows.filter(row => normalized(row.Suchname) === normalized(source.Suchname));
          supplierTitle = matches.length === 1 && String(matches[0].Firma || '').trim()
            ? String(matches[0].Firma).trim() : matches.length > 1 ? 'Lieferantenname nicht eindeutig zugeordnet'
              : 'Lieferantenname in den übernommenen Daten noch nicht hinterlegt';
        }
      }
      const vat = articleCalculation(article, source).vatPercent;
      const sections = GROUPS.map(g => ({ id: g.id, title: g.title, fields: g.fields.filter(([key]) => source[key] !== null && source[key] !== undefined && source[key] !== '')
        .flatMap(([key, label]) => {
          if (key === 'HerstellerLink') return productLinks(source[key]).map(link => ({ label: link.kind === 'product' ? 'Produktlink' : link.kind === 'idealo' ? 'Idealo' : 'Geizhals', value: link.label, href: link.href }));
          if (key === 'MWST') return [{ id:key, label: 'MwSt.', value: vat === null ? 'Nicht eindeutig hinterlegt' : String(vat) + ' %' }];
          const field = projectSalesArticleSourceField(key, label, source[key]);
          if (key === 'Suchname' && supplierTitle) field.title = supplierTitle;
          return [field];
        }) })).filter(g => g.fields.length);
      return { sourceSections: sections, notes,
        branchStock: await loadStock(),
        priceMatrix: buildSalesArticlePriceMatrix(article, source, projection) };
    }, { isolation: 'serializable', readOnly: true });
  } finally { protection.destroy(); }
}
async function loadSalesArticleSourceSections(options) { return (await loadSalesArticleDetailData(options)).sourceSections; }
module.exports = { loadSalesArticleSourceSections, loadSalesArticleDetailData, projectSalesArticleSourceField };
