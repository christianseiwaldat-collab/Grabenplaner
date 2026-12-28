(function(host,factory){'use strict';const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(host)host.GrabenplanerTradeResults=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const ArticleNumber=typeof module==='object'&&module.exports?require('./article-number'):globalThis.GrabenplanerArticleNumber;
 const SourceTime=typeof module==='object'&&module.exports?require('./source-date-time'):globalThis.GrabenplanerSourceDateTime;
 const titles={suggestions:'Handlungsvorschläge',stocktakes:'Inventuren & Differenzen',movements:'Warenbewegungen',purchasing:'Einkauf / Lieferstände',transfers:'Filialversorgung','stock-summary':'Filialbestand & Warenwert',inventory:'Bestand / Langsamdreher',repairs:'Reparaturen','customer-history':'Kundenhistorie','device-history':'Gerätehistorie'};
 const collator=new Intl.Collator('de-AT',{numeric:true,sensitivity:'base'});
 const numberFormatter=new Intl.NumberFormat('de-AT',{maximumFractionDigits:4});
 const moneyFormatter=new Intl.NumberFormat('de-AT',{style:'currency',currency:'EUR'});
 const kinds={goods:'Lagerware',service:'Dienstleistung',account:'Verrechnung',excluded:'Ohne Lagerbestand',unknown:'Ungeklärt'};
 const states={quantity_missing:'Menge fehlt',correction_or_return:'Korrektur / Rücknahme',overdelivered_quantity:'Mehr geliefert',zero_order:'Bestellmenge 0',quantity_fulfilled:'Menge geliefert',partial_quantity:'Teilmenge geliefert',undelivered_quantity:'Keine Lieferung vermerkt',transfer_processed:'Umlagerung vermerkt',transfer_requested:'Umlagerung angefordert',ordering_processed:'Bestellt',request_declined:'Abgelehnt',request_pending:'Anforderung',status_unknown:'Status ungeklärt'};
 const column=(key,label,type='text',value=r=>r[key])=>({key,label,type,value});
 function columns(kind,projection={},result={}){
  const c=column;
  if(kind==='article-history')return [c('articleNumber','Artikelnummer','text',r=>ArticleNumber.text(r)),c('label','Bezeichnung','text',r=>ArticleNumber.marked(r.label,r)||r.label),c('group','Sortiment'),c('status','Status','text',r=>({current:'Artikelstamm',archived:'Archiviert',ambiguous:'Zuordnung prüfen',missing:'Keine Referenz'})[r.status]||r.status),c('sourceLabel','Herkunft','text',r=>(r.candidates||[]).map(v=>v.source).join(' · '))];
  if(kind==='supplier-invoices')return [c('created','Anlegedatum','date',r=>r.timestamps?.created?.dateTime||r.created),c('booked','Buchdatum','date',r=>r.timestamps?.booked?.dateTime||r.booked),c('number','Rechnungsnummer'),c('supplier','Lieferant'),c('quantity','Menge','decimal'),...(projection.costs?[c('priceMin','EK netto von','money'),c('priceMax','EK netto bis','money')]:[])];
  if(kind==='suggestions')return [c('action','Prüfhinweis'),c('article','Artikel','text',r=>ArticleNumber.text(r)+' · '+ArticleNumber.marked(r.label,r)),c('sourceLocation','Filiale'),c('stock','Quellbestand','decimal'),c('soldNet','Nettoabsatz','decimal'),c('coverageDays','Reichweite (Tage)','decimal'),c('donorLabel','Mögliche Gegenfilialen'),c('reason','Begründung')];
  if(kind==='stocktakes')return result.stocktake?[c('articleNumber','Artikelnr.','text',r=>ArticleNumber.text(r)),c('label','Artikel','text',r=>ArticleNumber.marked(r.label,r)+(r.articleReference?.status==='archived'?' (Archiviert)':'')),c('oldQuantity','Vorher','decimal'),c('newQuantity','Gezählt','decimal'),c('difference','Quelldifferenz','decimal'),c('calculated','Rechnerisch','decimal'),c('stateLabel','Einordnung')]:[c('date','Inventurdatum','date'),c('number','Inventur'),c('sourceLocation','Filiale'),c('positions','Positionen','number'),c('positive','Mehrbestand','number'),c('negative','Minderbestand','number'),c('unchanged','Unverändert','number'),c('incomplete','Mengen fehlen','number'),c('quality','Datenprüfung')];
  if(kind==='movements')return [c('date','Datum','date'),c('typeLabel','Bewegungsart'),c('article','Artikel','text',r=>ArticleNumber.text(r)+' · '+ArticleNumber.marked(r.label,r)+(r.articleReference?.status==='archived'?' (Archiviert)':'')),c('quantity','Menge','decimal'),c('from','Herkunft','text',r=>r.kind==='unclear'?'Ungeklärt':r.from),c('to','Ziel','text',r=>r.kind==='unclear'?'Ungeklärt':r.to),c('supplier','Lieferant'),c('documentRefs','Belegverweise'),c('issueLabel','Prüfhinweise')];
  if(['repairs','customer-history','device-history'].includes(kind))return [c('kind','Art','text',r=>({repair:'Reparatur',invoice:'Rechnung',credit:'Gutschrift',offer:'Angebot',order:'Auftrag',payment:'Teilzahlung',device:'Gerät',cash:'Kassenbeleg'})[r.kind]||r.kind),c('date','Datum','date'),c('documentNumber','Beleg / Vorgang'),c('sourceLocation','Filiale'),c('customerNumber','Kundennr.'),c('label','Artikel / Gerät'),c('serialNumber','Seriennummer'),c('sourceStatus','TradeRepair','text',r=>({ready:'Abholbereit',in_progress:'In Bearbeitung'})[r.sourceStatus]),c('gpStatus','GP-Status','text',r=>({unassigned:'Nicht gesetzt',ready:'Abholbereit',collected:'Abgeholt'})[r.gpStatus]),c('amount','Betrag','money')];
  if(kind==='stock-summary')return [c('label','Sortimentsgruppe','text',r=>r.id?r.id+' · '+r.label:r.label),c('positions','Quellpositionen','number'),c('confirmedQuantity','Bestätigte Lagermenge','number'),c('unclassifiedQuantity','Menge ungeklärt','number'),...(projection.costs?[c('provisionalNet','Warenwert netto (vorläufig)','money'),c('confirmedNet','Davon bestätigte Lagerware','money')]:[]),c('unclassified','Artikel ungeklärt','number'),c('issues','Prüffälle','number',r=>r.ambiguous+r.missingArticle+r.missingQuantity+r.negative+(r.missingCost||0)+(r.zeroCost||0))];
  if(kind==='inventory')return [c('articleNumber','Artikelnr.','text',r=>ArticleNumber.text(r)),c('label','Bezeichnung','text',r=>ArticleNumber.marked(r.label,r)||r.label),c('sourceLocation','Filiale'),c('stock','Bestand','number'),c('classification','Einstufung','text',r=>kinds[r.classification?.kind]),c('soldNet','Nettoabsatz','number'),c('noRecordedSale','Ohne Verkauf','text',r=>r.noRecordedSale==null?null:r.noRecordedSale?'Ja':'Nein'),c('coverageDays','Reichweite (Tage)','number'),...(projection.costs?[c('purchaseNet','Ø EK netto','money'),c('stockValue','Bestandswert netto','money')]:[]),c('reason','Einordnung')];
  const purchasing=kind==='purchasing';
  return [c('date','Datum','date'),...(purchasing?[c('orderNumber','Bestellung')]:[]),c('articleNumber','Artikelnr.','text',r=>ArticleNumber.text(r)),c('label','Bezeichnung','text',r=>ArticleNumber.marked(r.label,r)||r.label),c('sourceLocation',purchasing?'Filiale':'Nach Filiale'),...(purchasing?[c('supplier','Lieferant'),c('ordered','Bestellt','number'),c('deliveredCumulative','Geliefert kum.','number'),c('rawDifference','Differenz','number')]:[c('from','Von Filiale'),c('quantity','Menge','number')]),c('state','Quellstatus','text',r=>states[r.state]||r.state)];
 }
 function format(value,type){
  if(value==null||value==='')return '–';
  if(type==='decimal')return String(value).replace('.',',');
  if(type==='date')return SourceTime.sourceLabel(String(value));
  if(type==='number'||type==='money')return (type==='money'?moneyFormatter:numberFormatter).format(Number(value));
  return String(value);
 }
 // Decimal strings stay exact while sorting (including amounts beyond 2^53).
 function decimalCompare(a,b){
  const parse=value=>{const s=String(value),negative=s.startsWith('-'),[whole,fraction='']=s.replace(/^[+-]/,'').split('.');return {negative,whole:whole.replace(/^0+(?=\d)/,''),fraction};};
  const x=parse(a),y=parse(b),zero=v=>!/[1-9]/.test(v.whole+v.fraction);if(zero(x))x.negative=false;if(zero(y))y.negative=false;
  if(x.negative!==y.negative)return x.negative?-1:1;
  const length=Math.max(x.fraction.length,y.fraction.length),l=x.fraction.padEnd(length,'0'),r=y.fraction.padEnd(length,'0');
  const n=x.whole.length-y.whole.length||(x.whole>y.whole?1:x.whole<y.whole?-1:0)||(l>r?1:l<r?-1:0);return x.negative?-n:n;
 }
 function sortRows(rows,columns,key,direction='asc'){
  const c=columns.find(c=>c.key===key);if(!c)return rows.slice();
  return rows.map((row,index)=>({row,index})).sort((a,b)=>{
   const x=c.value(a.row),y=c.value(b.row),xn=x==null||x==='',yn=y==null||y==='';if(xn||yn)return xn===yn?a.index-b.index:xn?1:-1;
   const order=['number','money','decimal'].includes(c.type)?decimalCompare(x,y):c.type==='date'?(String(x)>String(y)?1:String(x)<String(y)?-1:0):collator.compare(String(x),String(y));
   return (direction==='desc'?-order:order)||a.index-b.index;
  }).map(v=>v.row);
 }
 function relatedArticles(rows,limit=12){
  const seen=new Set(),result=[];
  for(const row of rows){
   if(seen.has(row.articleNumber))continue;
   seen.add(row.articleNumber);result.push(row);
   if(result.length>=limit)break;
  }
  return result;
 }
 titles['article-history']='Artikelhistorie';titles['supplier-invoices']='Lieferantenrechnungen';
 function duration(ms){if(!Number.isFinite(ms)||ms<0)return 'nicht erfasst';if(ms<60000)return new Intl.NumberFormat('de-AT',{maximumFractionDigits:2}).format(ms/1000)+' s';const seconds=Math.round(ms/1000);return Math.floor(seconds/60)+' min '+seconds%60+' s';}
 function emptyReason(kind,query={},result={}){if(result.rows?.length||kind!=='purchasing')return '';return result.emptyReason||'Diese Suche betrifft Lieferantenbestellungen. Filiale und Zeitraum beziehen sich auf die Lieferfiliale der Bestellung und das Bestelldatum. Zentrale Bestellungen können dem Zentrallager zugeordnet sein. Für den Warenbestand einer Filiale bitte „Filialbestand & Warenwert“ öffnen.';}
 return {titles,columns,format,sortRows,collator,relatedArticles,duration,emptyReason};
});
