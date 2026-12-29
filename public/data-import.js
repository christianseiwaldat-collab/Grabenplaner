(function attach(root,factory){'use strict';const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.GrabenplanerDataImport=api;
}(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const progressUI=typeof module==='object'&&module.exports?require('./data-import-progress'):globalThis.GrabenplanerImportProgress;
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const archiveErrorMessages={
    IMPORT_SOURCE_ARTICLE_KEYS_RENUMBERED:'Diese Datei führt Artikel unter Nummern, die GP noch nicht zuordnen kann. Zum Schutz von Artikelkatalog und Historie wurde nichts eingelesen. Bitte zuerst Trade_Daten.accdb vom selben Tag hochladen und danach diese Datei erneut einlesen.',
    IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED:'Die für diesen Auftrag hinterlegte Wiederherstellungsdatei fehlt. Bitte dieselbe Access-Datei erneut hochladen und danach „Übernehmen“ wählen. Die bereits eingelesenen GP-Daten bleiben erhalten.',
    IMPORT_SOURCE_ARCHIVE_FULL:'Die Ablage für noch nicht übernommene Access-Dateien ist voll. Bitte einen nicht benötigten Import endgültig löschen oder einen geprüften Import übernehmen.',
    IMPORT_SOURCE_ARCHIVE_INVALID:'Die gespeicherte Wiederherstellungsdatei konnte nicht geprüft werden. Bitte die Verwaltung verständigen. Die bereits bestätigten GP-Daten bleiben erhalten.',
    IMPORT_SOURCE_SUPERSEDED:'Inzwischen wurde eine andere Datei dieser Datenbank eingelesen oder der letzte Import zurückgenommen. Wenn Sie diesen Stand noch brauchen, bitte dieselbe Datei erneut hochladen.',
    IMPORT_TAKEOVER_UNFINISHED:'Eine Übernahme oder Rücknahme dieser Datenbank ist noch nicht abgeschlossen. Bitte zuerst dort fortsetzen und die Datei danach erneut hochladen.',
    IMPORT_UNDO_UNAVAILABLE:'Für diesen Import ist keine Rücknahme möglich. Es gibt keinen früheren Stand, der wieder gezeigt werden könnte.',
    IMPORT_SOURCE_ARCHIVE_NOT_APPLIED:'Die Wiederherstellungsdatei kann erst nach vollständig bestätigter Übernahme freigegeben werden. Bitte den Status aktualisieren.',
  };
  const labels={dating:'Datenstand wird ermittelt',queued:'Wartet auf Verarbeitung',retrying:'Automatischer Wiederholungsversuch geplant',paused:'Auftrag pausiert',failed:'Auftrag benötigt Aufmerksamkeit',reading:'Datei wird bereitgestellt',interrupted:'Bereitstellung unterbrochen',staging:'Zwischenspeicherung',reviewing:'Prüfung läuft',rechecking:'Prüfung wird vorbereitet',
    needs_review:'Vorschau abgeschlossen · Prüffälle offen',ready:'Vorschau geprüft',applying:'Übernahme läuft',applied:'Übernommen',reverting:'Rücknahme läuft',reverted:'Zurückgenommen',deleting:'Endgültige Löschung begonnen',purged:'Ersetzte Importkopien bereinigt',retiring:'Importbereinigung noch nicht abgeschlossen'};
  const label=state=>labels[state]||'Prüfung erforderlich';
  // Files in the plain tables: compared while reading, replaced as a whole.
  const isPlain=source=>source.storage==='access-tables-v1';
  const replaced=source=>isPlain(source)&&source.status==='applied'&&source.publication?.current===false;
  const sourceState=source=>source.retirement?source.retirement.complete?'purged':'retiring':source.cashPublication?.active?'applied':source.background?.status||source.status;
  const sourceStateLabel=source=>source.background?.independentCountVerification?'Quellenzähler werden unabhängig geprüft':replaced(source)&&sourceState(source)==='applied'?'Übernommen · inzwischen ersetzt':sourceState(source)==='applied'&&source.storage!=='cash-compact-v1'&&((source.tables||[]).some(t=>t.deferred==='INCOMPLETE_STOCK_SNAPSHOT'||t.run?.counts?.invalid||t.run?.counts?.conflict))?'Übernommen · Prüffälle zurückgestellt':label(sourceState(source));
  const number=value=>Number(value||0).toLocaleString('de-AT');
  const sourceLabel=kind=>({cash:'Kassen-Umsätze',trade:'Stammdaten und Historie',bestell:'Bestellungen, Rechnungen und Reparaturen'})[kind]||'Unbekannte Quelle';
  const sourceFileName=source=>source.fileName||({cash:'Kassen_Umsätze.accdb',trade:'Trade_Daten.accdb',bestell:'Trade_DatenBestell.accdb',weum:'WEUM.accdb',inventur:'InventurProtokoll.accdb'})[source.kind]||'Unbekannte Datenbank';
  const dateTime=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('de-AT',{dateStyle:'short',timeStyle:'short'}):'Nicht erfasst';
  const kindForFile=name=>/^TRADE_AusgangsRech(?:[ ._-]|$)/i.test(name)?'lieferantenrechnungen':/^Trade_DatenBestell(?:[ ._-]|$)/i.test(name)?'bestell':/^Trade_Daten(?:[ ._-]|$)/i.test(name)?'trade':/^Kassen[_ -]Ums[aä]tze(?:[ ._-]|$)/i.test(name)?'cash':/^WEUM(?:[ ._-]|$)/i.test(name)?'weum':/^InventurProtokoll(?:[ ._-]|$)/i.test(name)?'inventur':null;
  const invoiceHeads=source=>(source.tables||[]).find(t=>t.name==='Rechnung_A');
  function sourceAdmission(source) {
    const tables=source.tables||[],blocked=tables.filter(t=>t.run?.gates?.length),cash=source.kind==='cash'||source.storage==='cash-compact-v1';
    const invalid=cash&&tables.some(t=>t.run?.counts?.invalid>0);
    const pending=blocked.flatMap(t=>(t.run.availableSourceTolerances||[]).map(proof=>({table:t.name,proof})));
    const approvable=!invalid&&blocked.length>0&&blocked.every(t=>t.run.gates.includes('SOURCE_ROW_COUNT_MISMATCH')&&t.run.gates.every(g=>['SOURCE_ROW_COUNT_MISMATCH','SOURCE_TOLERANCE_UNAVAILABLE'].includes(g))&&t.run.availableSourceTolerances?.length);
    return {blocked,invalid,pending,approvable};
  }
  function renderPendingCountVerification(source,projection) {
    if(!source.independentCountVerification?.required)return '<p>Ohne passenden unabhängigen Prüfnachweis ist keine Zählerfreigabe möglich.</p>';
    if(source.background?.independentCountVerification)return '<p role="status">Die unabhängige Quellenprüfung läuft. Das Ergebnis erscheint hier.</p>';
    if(source.uploadFileAvailable)return '<p>Die Quelldatei ist noch gespeichert. Mit „Prüfung fortsetzen“ kann die unabhängige Quellenprüfung erneut gestartet werden.</p>';
    return `<p>Für die unabhängige Quellenprüfung wird derselbe Dateistand noch einmal benötigt. Bereits eingelesene Daten bleiben erhalten. Eine inzwischen geänderte Datei wird als neuer Import behandelt.</p><button type="button" data-i-upload="${escape(source.kind)}" ${!projection.prepare||source.active||projection.pendingAction?'disabled':''}>Dateistand zur Quellprüfung auswählen</button>`;
  }
  function renderSourceAdmission(source,projection) {
    const admission=sourceAdmission(source);
    if(!source.complete||source.retirement||source.cashPublication?.active||!['ready','needs_review'].includes(source.status))return '';
    if(!admission.blocked.length&&!admission.invalid)return '';
    // Every readable row is there. The file itself names another number, so a person decides.
    if(isPlain(source))return `<aside class="data-import-review-summary"><strong>Ihre Entscheidung ist nötig</strong>
      <p>In diesen Tabellen nennt die Access-Datei eine andere Zeilenzahl, als sich lesen lässt. Meist reicht es, die Datei in Access zu komprimieren und neu zu exportieren.</p>
      <ul>${admission.blocked.map(t=>`<li>${escape(t.name)}: ${number(t.run.expectedRows)} Zeilen gelesen, laut Datei ${number(t.declaredRows)}</li>`).join('')}</ul>
      <button type="button" data-i-action="approve-counts" ${!projection.apply||!projection.prepare||source.active||projection.pendingAction?'disabled':''}>Gelesene Zeilen trotzdem verwenden</button><p>Die Entscheidung wird mit Ihrem Namen und der Uhrzeit protokolliert.</p></aside>`;
    return `<aside class="data-import-review-summary"><strong>Übernahme gesperrt</strong>
      ${admission.invalid?'<p>Ungültige Daten müssen vor der Freigabe des Kassenstands korrigiert werden.</p>':''}
      ${admission.blocked.length?`<p>Quellprüfung: ${admission.blocked.map(t=>`${escape(t.name)} · ${t.run.gates.map(g=>g==='SOURCE_ROW_COUNT_MISMATCH'?'abweichender Quellzähler':escape(g)).join(', ')}`).join('; ')}.</p>`:''}
      ${admission.pending.length?`<p>Ein unabhängiger Prüfnachweis liegt für diesen Dateistand vor:</p><ul>${admission.pending.map(({table,proof})=>`<li>${escape(table)}: ${number(proof.expectedRows)} gelesene / ${number(proof.declaredRows)} deklarierte Zeilen.<small>${proof.requiresExplicitApproval?`Prüfdatum: ${escape(dateTime(proof.recordedAt))} · Persönliche Freigabe ausstehend.<br>`:''}Nachweis: ${escape(proof.evidenceReference)}</small></li>`).join('')}</ul>
      <button type="button" data-i-action="approve-counts" ${!projection.apply||!projection.prepare||source.active||!admission.approvable||projection.pendingAction?'disabled':''}>Geprüfte Zählerabweichung freigeben</button><p>Die Freigabe wird protokolliert. Ungültige Zeilen und offene Prüffälle bleiben zurückgestellt.</p>`:renderPendingCountVerification(source,projection)}</aside>`;
  }
  function renderReviewSummary(source,pendingAction,uncertainApply) {
    if(pendingAction==='apply'&&source.storage==='cash-compact-v1')return '<aside class="data-import-review-summary" role="status"><strong>Kassenstand wird übernommen …</strong><p>Die Rückmeldung des Servers steht noch aus. Der angezeigte Stand wird danach aktualisiert.</p></aside>';
    if(uncertainApply&&!source.cashPublication?.active)return '<aside class="data-import-review-summary" role="status"><strong>Ergebnis der Übernahme noch unklar</strong><p>Für diesen Import ist noch keine erfolgreiche Übernahme bestätigt. Der zuletzt bestätigte Kassenstand bleibt aktiv. Bitte „Status aktualisieren“; ein erneuter Upload ist nicht nötig.</p></aside>';
    if(!source.complete||source.active||source.background||source.cashPublication?.active||!['ready','needs_review'].includes(source.status))return '';
    const invoice=source.kind==='lieferantenrechnungen',heads=invoiceHeads(source),headsApplied=heads?.run?.status==='applied';
    return `<aside class="data-import-review-summary"><strong>Vorschau abgeschlossen · Übernahme ausstehend</strong><p>Die Vorschauprüfung ist beendet. Es läuft derzeit kein Hintergrundauftrag für diese Quelle.</p>
      ${invoice?`<ol><li><strong>Rechnungsköpfe ${headsApplied?'übernommen':'zuerst übernehmen'}</strong><span>Rechnung_A · Rechnungsnummern und allgemeine Rechnungsdaten aus dieser Datei.</span></li><li><strong>Positionen danach erneut prüfen und übernehmen</strong><span>Rechnungsdetails_A · Artikel, Mengen und Einkaufspreise werden ihren Rechnungsköpfen zugeordnet.</span></li></ol>
        <p>Beide Teile stammen aus <strong>TRADE_AusgangsRech.accdb</strong>. Die Kassen_Umsätze.accdb ist dafür nicht erforderlich.</p>
        <p>Gültige Rechnungsdaten werden übernommen. Positionen ohne passenden Rechnungskopf und andere Prüffälle bleiben zurückgestellt.</p>`
        :`<p>${source.status==='needs_review'?'Offene Prüffälle finden Sie unter „Zeilenstatus“. Dort steht, welche Zuordnung fehlt oder welche Angabe geprüft werden muss.':'Mit „Übernehmen“ wird der geprüfte Datenstand aktiviert.'} ${source.storage==='cash-compact-v1'?'Bis zur bestätigten Übernahme bleibt der bisherige Kassenstand aktiv.':''}</p>`}
      </aside>`;
  }
  function rowStatusText(source,runId,row) {
    const states={staged:'Noch ungeprüft',create:'Bereit zum Anlegen',update:'Bereit zum Aktualisieren',refresh:'Bereit zum Aktualisieren',unchanged:'Unverändert',duplicate:'Doppelte Quellzeile',conflict:'Offener Prüffall',invalid:'Ungültige Angaben',applied:'Übernommen',reverted:'Zurückgenommen'};
    const table=(source.tables||[]).find(t=>t.run?.id===runId),invoice=source.kind==='lieferantenrechnungen'&&table?.name==='Rechnungsdetails_A';
    let issue=row.issue||'';
    if(invoice&&issue==='HISTORY_PARENT_REQUIRED')issue=invoiceHeads(source)?.run?.status==='applied'
      ?'Zugehöriger Rechnungskopf fehlt auch nach der Übernahme. Rechnungsnummer und Lieferant in der Quelldatei prüfen.'
      :'Zugehöriger Rechnungskopf noch nicht übernommen. Er wird in Rechnung_A derselben Datei erwartet; nach dessen Übernahme wird diese Position erneut geprüft.';
    else if(invoice&&issue==='HISTORY_SOURCE_PAIR_CHANGED')issue='Der Rechnungskopf gehört zu einem anderen Dateistand. Rechnung_A und diese Position müssen aus derselben Datei übernommen werden.';
    else if(invoice&&issue==='HISTORY_PARENT_KEY_MISSING')issue='Die Zuordnung zum Rechnungskopf ist unvollständig. Rechnungsnummer und Lieferant in der Quelldatei prüfen.';
    return `Zeile ${row.rowNumber} · ${states[row.state]||row.state||'Unbekannter Status'}${issue?' · '+issue:''}`;
  }
  const errorMessage=error=>archiveErrorMessages[error?.code]||(error?.name==='AbortError'?'Die Anfrage wurde unterbrochen. Bitte den Status aktualisieren; eine bereits gesendete Übernahme kann am Server weiterlaufen.':error?.message||'Der Status konnte nicht geladen werden. Bitte erneut aktualisieren.');
  const issueTables=source=>(source.tables||[]).filter(t=>t.run?.counts?.invalid>0||t.run?.counts?.conflict>0);
  const issueKey=(source,runId)=>JSON.stringify([source.id,...(source.tables||[]).filter(t=>t.run?.id===runId||t.name==='ARTIKEL_STAMM').map(t=>[t.run?.id,t.run?.status,t.run?.counts?.invalid,t.run?.counts?.conflict])]);
  function renderIssues(source,projection) {
    const tables=issueTables(source);
    if(!tables.length||source.storage==='cash-compact-v1'||!projection.issuePreviewAvailable||!projection.prepare)return '';
    const view=projection.issueView?.sourceId===source.id?projection.issueView:null;
    const known=value=>value===null||value===undefined||value===''?'Unbekannt':escape(value);
    const decimal=value=>value===null||value===undefined||value===''?'Unbekannt':Number.isFinite(Number(value))?Number(value).toLocaleString('de-AT',{maximumFractionDigits:4}):escape(value);
    const reasons={IMPORT_FIELD_MISSING:'Feld fehlt',IMPORT_TEXT_INVALID:'Fehlender oder ungültiger Text',IMPORT_FIELD_INVALID:'Ungültige Feldangabe',IMPORT_KEY_MISSING:'Zuordnung fehlt',IMPORT_INTEGER_INVALID:'Ungültige ganze Zahl',IMPORT_SOURCE_DECIMAL_INVALID:'Ungültige Zahl',IMPORT_VALUE_INVALID:'Ungültiger Wert',IMPORT_DECIMAL_INVALID:'Ungültige Dezimalzahl',IMPORT_DATE_INVALID:'Ungültiges Datum',IMPORT_CIVIL_DATETIME_INVALID:'Ungültiges Datum oder Uhrzeit'};
    return `<section class="data-import-review-summary data-import-issues" aria-label="Problematische Importzeilen"><h3>Problematische Zeilen · vor der Übernahme prüfen</h3>
      <p>Diese Zeilen bleiben zurückgestellt. Artikelangaben stammen aus derselben Importdatei; fehlende Angaben bedeuten nicht Bestand null. Während der Prüfung können weitere Prüffälle hinzukommen.</p>
      <div class="data-import-actions">${tables.map(t=>`<button type="button" data-i-issues="${escape(t.run.id)}"${view?.runId===t.run.id?' aria-pressed="true"':' aria-pressed="false"'}>${escape(t.name)} · ${number((t.run.counts.invalid||0)+(t.run.counts.conflict||0))}</button>`).join('')}</div>
      ${!view||view.loading?'<p role="status">Problematische Zeilen werden geladen …</p>':view.error?`<p role="status">Prüffälle konnten nicht geladen werden: ${escape(view.error)}</p><button type="button" data-i-issues="${escape(view.runId)}">Erneut laden</button>`:
        `<p>${number(view.result.rows.length)} Prüffälle auf dieser Seite · ${escape(view.result.table)}.</p>${view.result.rows.map(row=>{
          const article=row.article,found=article&&article.status==='same_file';
          return `<article class="data-import-issue"><h4>${escape(rowStatusText(source,view.runId,row))}</h4>
            <p>${Object.entries(row.fields||{}).map(([key,value])=>`${escape(key)}: ${known(value)}`).join(' · ')}</p>
            ${row.invalidFields?.length?`<ul>${row.invalidFields.map(field=>`<li>${escape(field.field)}: ${escape(reasons[field.code]||field.code)}${field.value!==null?` · Wert: ${known(field.value)}`:''}</li>`).join('')}</ul>`:''}
            ${found?`<p><strong>Artikel ${known(article.articleNumber)} · ${known(article.Artikelbezeichnung)}</strong><br>Verkaufspreis laut Quelldatei: ${decimal(article.Verkaufspreis)} · Filialbestand laut Artikelstamm: ${decimal(article.Filialbestand)}<br>Auslaufartikel: ${article.Auslaufartikel==='true'?'Ja':article.Auslaufartikel==='false'?'Nein':'Unbekannt'} · Letzte Änderung laut Quelle: ${known(article['Änderungsdatum'])}</p>`:`<p>Artikelbezeichnung, Preis und Bestand: ${article?.status==='ambiguous'?'Zuordnung mehrdeutig; keine Artikelangaben geraten.':'in dieser Vorschau nicht ermittelbar.'}</p>`}
            <p>${row.impact==='optional_identifier'?'Nur die zusätzliche EAN-Zuordnung wird zurückgestellt. Ein ansonsten gültiger Artikel kann ohne diesen zweiten EAN übernommen werden.':row.impact==='stock_snapshot'?'Die unvollständige Bestandsaufnahme wird nicht veröffentlicht. Der bisherige vollständige Bestandsstand bleibt erhalten.':row.impact==='article'?'Diese Artikelzeile wird nicht übernommen; bestehende Artikeldaten bleiben erhalten.':'Diese Quellzeile wird nicht übernommen; weitere Auswirkungen hängen von ihren Zuordnungen ab.'}</p></article>`;
        }).join('')}${!view.result.rows.length?'<p>Auf dieser Seite sind keine Prüffälle mehr vorhanden. Bitte den Status aktualisieren.</p>':''}
        <div class="data-import-actions">${view.after?`<button type="button" data-i-issues="${escape(view.runId)}">Erste Prüffälle</button>`:''}${view.result.next?'<button type="button" data-i-issues-next>Weitere Prüffälle</button>':''}</div>`}
      </section>`;
  }
  function contentDate(source) {
    const date=source.contentDate;
    if(date?.status!=='complete')return source.complete?(source.background?.phase==='content-date'&&source.active?'Wird ermittelt …':'Noch nicht ermittelt'):'Nach dem Einlesen';
    if(!/^\d{4}-\d{2}-\d{2}T/.test(date.value||''))return 'Kein fachliches Datum';
    const [year,month,day]=date.value.slice(0,10).split('-');
    return `<time datetime="${escape(date.value)}">${day}.${month}.${year}</time>`;
  }
  function renderSources(items,selectedId) {
    if(!items.length)return '<p>Noch keine eigenen Datenbankimporte.</p>';
    return `<div class="data-import-scroll data-import-source-table" tabindex="0" role="region" aria-label="Datenquellen und Datenstand"><table><caption>Datenquellen · Details mit Klick auf den Namen</caption><thead><tr><th scope="col">Datenquelle</th><th scope="col">Datenstand</th></tr></thead><tbody>${items.map(s=>`<tr${s.id===selectedId?' class="is-selected"':''}><th scope="row"><button type="button" data-i-source="${escape(s.id)}"${s.id===selectedId?' aria-current="true"':''}>${escape(sourceFileName(s))}</button><small>${escape(sourceStateLabel(s))}${s.uploadFileAvailable?' · Access-Datei noch vorhanden':''}</small>${!s.fileName?'<small>Bei älteren Importen ohne Originalnamen wird der Dateityp angezeigt.</small>':''}</th><td>${contentDate(s)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  // A source can join a batch while it is still being read or reviewed.
  const batchable=(source,context={})=>!!source&&!!context.batchEnabled&&!!context.projection?.apply&&!source.retirement&&!source.cashPublication?.active
    &&!['applied','reverting','reverted','deleting'].includes(source.status)&&!(source.background?.phase==='applying'&&['queued','reading','reviewing','retrying'].includes(source.background.status));
  const batchCodeText={IMPORT_DECISION_GATE:'braucht zuerst Ihre Entscheidung zur Quellenprüfung',IMPORT_ALREADY_APPLIED:'ist bereits übernommen',IMPORT_NOT_ACTIVATED:'ist für die Übernahme nicht freigegeben',
    IMPORT_SOURCE_INCOMPLETE:'ist noch nicht vollständig eingelesen',IMPORT_STATE_CONFLICT:'lässt in diesem Status keine Übernahme zu',IMPORT_SOURCE_BUSY:'wird gerade anders bearbeitet'};
  function batchMessage(result,catalog) {
    const name=item=>catalog.find(def=>def.kind===item.kind)?.fileName||sourceLabel(item.kind);
    const queued=result.items.filter(item=>item.queued),skipped=result.items.filter(item=>!item.queued);
    return [queued.length?`Automatische Übernahme gestartet: ${queued.map(name).join(', ')}. Der Server arbeitet selbstständig weiter; Sie können den GP schließen.`:'Keine Datenbank konnte für die Übernahme eingeplant werden.',
      ...skipped.map(item=>`${name(item)} ${batchCodeText[item.code]||'konnte nicht eingeplant werden ('+item.code+')'}.`)].join(' ');
  }
  // New tables and columns of the source system are reported, never read.
  function renderSourceAdditions(source) {
    const additions=source.sourceAdditions;if(!additions)return '';
    const parts=[...(additions.tables?.length?[`neue Tabellen: ${additions.tables.map(escape).join(', ')}`]:[]),...(additions.columns||[]).map(entry=>`${escape(entry.table)}: ${entry.columns.map(escape).join(', ')}`)];
    return parts.length?`<p class="data-import-note"><strong>Neu im Quellsystem, nicht übernommen:</strong> ${parts.join(' · ')}. Bekannte Tabellen und Spalten wurden unverändert geprüft.</p>`:'';
  }
  // Renumbered articles stay the same GP articles; anything open is named here.
  function renderArticleKeys(source) {
    const keys=source.articleKeys;if(!keys)return '';
    const parts=[...(keys.translated?[`${number(keys.translated)} umgestellte Artikelnummern wurden den bisherigen GP-Artikeln zugeordnet`]:[]),
      ...(keys.unresolved?[`${number(keys.unresolved)} Artikelnummern sind im GP nicht bekannt`]:[]),
      ...(keys.conflicts?[`${number(keys.conflicts)} Artikel haben eine widersprüchliche alte Nummer und blieben unverändert`]:[]),
      ...(keys.withoutNumber||[]).map(entry=>`${escape(entry.table)}: ${number(entry.rows)} ${entry.rows===1?'Zeile':'Zeilen'} ohne Artikelnummer`)];
    return parts.length?`<p class="data-import-note"><strong>Artikelnummern:</strong> ${parts.join(' · ')}.</p>`:'';
  }
  function renderUsedGoods(source) {
    const used=source.usedGoods;if(!used)return '';
    const parts=Object.hasOwn(used,'groups')?[`${number(used.groups)} Gebraucht-Sortimente`,...(Object.hasOwn(used,'articles')?[`${number(used.articles)} gekennzeichnete Artikel`]:[])]
      :[`${number(used.lines)} Kassenzeilen als Gelegenheit verkauft`,...(used.unchecked?[`${number(used.unchecked)} Zeilen im Quellprogramm noch nicht geprüft`]:[])];
    return `<p class="data-import-note"><strong>Gebrauchtware:</strong> ${parts.join(' · ')}.</p>`;
  }
  // What this file changes, compared with the state before it.
  function renderChanges(source) {
    if(!isPlain(source)||!source.complete)return '';
    const total=key=>(source.tables||[]).reduce((sum,table)=>sum+(table.run?.counts?.[key]||0),0);
    return `<p class="data-import-note"><strong>Vergleich mit dem Stand davor:</strong> ${number(total('create'))} neue · ${number(total('update'))} geänderte · ${number(total('unchanged'))} unveränderte Zeilen.</p>
      ${(source.tables||[]).filter(table=>table.acceptedCount).map(table=>`<p class="data-import-note">${escape(table.name)}: ${number(table.acceptedCount.readable)} gelesene statt ${number(table.acceptedCount.declared)} angegebener Zeilen bestätigt · ${escape(dateTime(table.acceptedCount.at))} · Personalnummer ${escape(table.acceptedCount.by)}</p>`).join('')}
      ${(source.tables||[]).some(table=>table.former)?`<p class="data-import-note">${number(source.tables.reduce((sum,table)=>sum+(table.former||0),0))} ältere Datensätze stehen nicht mehr in dieser Datei. Sie wurden aus dem bisherigen Speicher mitgenommen und bleiben sichtbar.</p>`:''}
      ${source.undoKept?`<p class="data-import-note">${number(source.undoKept)} neu angelegte Stammdaten blieben bei der Rücknahme erhalten, weil GP sie schon verwendet.</p>`:''}`;
  }
  const defaultCatalog=[['trade','Trade_Daten.accdb'],['cash','Kassen_Umsätze.accdb'],['bestell','Trade_DatenBestell.accdb']].map(([kind,fileName])=>({kind,fileName,purpose:sourceLabel(kind),group:'recommended',available:true}));
  const fileSelectionIssue=(name,kind,catalog=defaultCatalog)=>{
    const known=catalog.find(source=>typeof source.fileName==='string'&&source.fileName.toLowerCase()===name.toLowerCase());
    if(known?.available===false)return 'IMPORT_SOURCE_UNSUPPORTED';
    const recognized=known?.kind||kindForFile(name);
    return recognized&&recognized!==kind?'IMPORT_SOURCE_FILE_KIND_MISMATCH':null;
  };
  function renderOverview(items=[],selectedId,context={},complete=true) {
    const catalog=context.sourceCatalog||defaultCatalog;
    const latest=new Map(items.map(source=>[source.kind,source]));
    function table(sources,caption) {
      return `<div class="data-import-scroll data-import-catalog-table" tabindex="0" role="region" aria-label="${escape(caption)}"><table><caption>${escape(caption)}</caption><thead><tr><th scope="col">Datenbank</th><th scope="col">Datenstand</th><th scope="col">Hochgeladen am</th><th scope="col">Status</th><th scope="col">Aktion</th></tr></thead><tbody>${sources.map(def=>{
        const source=latest.get(def.kind),enabled=def.available&&context.available&&context.projection?.prepare;
        const status=source?sourceStateLabel(source):def.group==='local'?'Lokal behalten':!def.available?'Noch nicht angebunden':complete?'Noch nicht hochgeladen':'Ältere Importe noch ungeprüft';
        return `<tr${source?.id===selectedId&&source?' class="is-selected"':''}><th scope="row">${source?`<button type="button" class="data-import-source-link" data-i-source="${escape(source.id)}"${source.id===selectedId?' aria-current="true"':''}>${escape(def.fileName)}</button>`:`<strong>${escape(def.fileName)}</strong>`}<small>${escape(def.purpose||'')}</small>${source?.fileName&&source.fileName!==def.fileName?`<small>Datei: ${escape(source.fileName)}</small>`:''}</th><td>${source?contentDate(source):'–'}</td><td>${source?`<time datetime="${escape(source.createdAt)}">${escape(dateTime(source.createdAt))}</time>`:'–'}</td><td><span class="data-import-state">${escape(status)}</span></td><td>${def.available?`<button type="button" data-i-upload="${escape(def.kind)}" aria-label="${escape(def.fileName)} hochladen" ${enabled?'':'disabled'}>Hochladen</button>${!context.projection?.prepare?'<small>Uploadrecht erforderlich</small>':!context.available?'<small>Import derzeit nicht verfügbar</small>':''}`:`<small>${def.group==='local'?'Kein Upload vorgesehen':def.group==='optional'?'Bei Bedarf ergänzen':'Anbindung vorgesehen'}</small>`}${batchable(source,context)?`<label><input type="checkbox" data-i-batch="${escape(def.kind)}"${context.batchSelection?.has(def.kind)?' checked':''}> Für gemeinsame Übernahme auswählen</label>`:''}</td></tr>`;
      }).join('')}</tbody></table></div>`;
    }
    const chosen=catalog.filter(def=>context.batchSelection?.has(def.kind)&&batchable(latest.get(def.kind),context)).length;
    return table(catalog.filter(s=>s.group==='recommended'),'Datenbanken für den regelmäßigen Import')+
      (context.batchEnabled&&context.projection?.apply?`<div class="data-import-actions" role="group" aria-label="Gemeinsame Übernahme"><button type="button" data-i-batch-start ${chosen?'':'disabled'}>Ausgewählte automatisch übernehmen${chosen?` (${number(chosen)})`:''}</button></div><p class="data-import-note">Die ausgewählten Datenbanken werden nacheinander übernommen, Stammdaten zuerst. Noch laufende Prüfungen werden abgewartet. Braucht eine Datenbank Ihre Entscheidung, laufen die übrigen weiter.</p>`:'')+
      (catalog.some(s=>s.group==='optional')?`<details class="data-import-other"><summary>Weitere Datenquellen bei Bedarf</summary>${table(catalog.filter(s=>s.group==='optional'),'Optionale Datenquellen')}</details>`:'')+
      (catalog.some(s=>s.group==='local')?`<details class="data-import-other"><summary>Lokal behalten · kein Import vorgesehen</summary><ul>${catalog.filter(s=>s.group==='local').map(s=>`<li><strong>${escape(s.fileName)}</strong><small>${escape(s.purpose)}</small></li>`).join('')}</ul></details>`:'')+
      (!complete?'<p class="data-import-note">Die Übersicht enthält die neuesten gefundenen Importe. Nicht gefundene Quellen können in älteren Importen liegen; bitte den Importverlauf prüfen.</p>':'');
  }
  function renderCountEvidence(table,proof) {
    if(!proof.requiresExplicitApproval)return `<aside class="data-import-tolerance"><strong>Bestätigte Quellzähler-Abweichung · ${escape(table.name)}</strong><p>${number(proof.expectedRows)} lesbare / ${number(proof.declaredRows)} deklarierte Zeilen. Nur für diesen Dateistand akzeptiert.</p><small>Freigabe: ${escape(proof.approvalReference)} · ${escape(proof.recordedAt)}<br>Prüfnachweis: ${escape(proof.evidenceReference)} · ${escape(proof.id)}</small></aside>`;
    const approved=!!table.run?.sourceToleranceReceipts?.some(receipt=>receipt.fingerprint===proof.fingerprint);
    return `<aside class="data-import-tolerance"><strong>${approved?'Bestätigte':'Geprüfte'} Quellzähler-Abweichung · ${escape(table.name)}</strong><p>${number(proof.expectedRows)} lesbare / ${number(proof.declaredRows)} deklarierte Zeilen. ${approved?'Persönliche Freigabe für diesen Dateistand protokolliert.':'Persönliche Freigabe ausstehend.'}</p><small>Prüfdatum: ${escape(dateTime(proof.recordedAt))}<br>Prüfnachweis: ${escape(proof.evidenceReference)} · ${escape(proof.id)}</small></aside>`;
  }
  function renderSource(source,projection={}) {
    if(source.retirement) return `<header><h3>${escape(sourceFileName(source))}</h3><p>${escape(label(sourceState(source)))} · Datenstand: ${contentDate(source)}</p></header><p class="data-import-note">${source.retirement.complete?'Die ersetzten Roh-, Prüf- und Rücknahmekopien wurden entfernt.':'Die Bereinigung ist noch nicht abgeschlossen. Der gespeicherte Stand kann unter Einstellungen → System &amp; Backups → VPS-Speicher erneut geprüft werden.'} Geschäftsdaten und benötigte Zuordnungen bleiben erhalten. Für diesen Vorgänger ist keine Rücknahme mehr verfügbar.</p>`;
    const tables=source.tables||[], received=tables.reduce((n,t)=>n+(t.run?.receivedRows||0),0), expected=tables.reduce((n,t)=>n+t.declaredRows,0),job=source.background;
    const totals=progressUI.summarize(source),applied=totals.confirmed,takingOver=job?.phase==='applying'||['applying','applied'].includes(source.status),jobName=job?.phase==='content-date'?'Ermittlung des Datenstands':job?.phase==='applying'?'Übernahme':'Prüfung';
    const fileDeleted=job?.error==='IMPORT_JOB_FILE_DELETED'||job?.error==='IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED',archiveIssue=archiveErrorMessages[job?.error];
    const cashTakeover=takingOver&&source.storage==='cash-compact-v1';
    const reportAvailable=source.complete&&!source.retirement&&!source.catalogUpdatePending&&(source.status==='applied'||
      source.cashPublication?.active||source.cashPublication?.reportAvailable);
    return `<header><h3>${escape(sourceFileName(source))}</h3><p>${escape(sourceStateLabel(source))} · Datenstand: ${contentDate(source)}</p></header>
      ${reportAvailable?`<div class="data-import-actions" role="group" aria-label="Import-Abschlussbericht">
        <strong>Abschlussbericht</strong>
        <button type="button" data-i-report="html">HTML</button>
        <button type="button" data-i-report="md">Markdown</button>
        <button type="button" data-i-report="pdf">PDF</button>
      </div>`:''}
      ${progressUI.render(source,projection.progressTracker)}
      ${cashTakeover?'<p>Die Zuordnungen werden geprüft und der gesamte Kassenstand gemeinsam freigegeben. Bis zum erfolgreichen Abschluss bleibt der bisherige Kassenstand aktiv.</p>':takingOver?`<p>${number(applied)} / ${number(totals.eligible)} Zeilen übernommen oder unverändert bestätigt · ${number(tables.filter(t=>t.run?.status==='applied'&&t.deferred!=='INCOMPLETE_STOCK_SNAPSHOT').length)} / ${number(tables.filter(t=>t.deferred!=='INCOMPLETE_STOCK_SNAPSHOT').length)} Tabellen abgeschlossen.</p>`:''}
      ${source.currentStep&&!tables.some(t=>t.name===source.currentStep.table)&&source.currentStep.table!=='Artikelkatalog'&&source.status!=='applied'?`<p>${escape(source.currentStep.table)} · ${escape(label(source.currentStep.phase))}</p>`:''}
      <p class="data-import-note">${source.sourceRecoveryError?escape(archiveErrorMessages[source.sourceRecoveryError]||archiveErrorMessages.IMPORT_SOURCE_ARCHIVE_INVALID):source.uploadFileAvailable?'Die Access-Datei ist für diesen Auftrag vorübergehend gespeichert.':source.sourceRecoveryAvailable===true?'Die ursprüngliche Access-Datei ist verschlüsselt für die Wiederherstellung hinterlegt.':source.sourceRecoveryAvailable===false?'Für diesen Dateistand ist noch keine ursprüngliche Access-Datei zur Wiederherstellung hinterlegt. Sie können dieselbe Datei erneut hochladen; die Übernahme bleibt auch ohne erneuten Upload möglich.':'Keine Access-Datei auf dem Server gespeichert.'} Die Daten und Importprotokolle im GP bleiben erhalten.</p>
      ${source.selection?`<p class="data-import-note">${source.kind==='lieferantenrechnungen'?'Lieferantenrechnungen: nur benötigte Kopf- und Artikeldaten. Teilzahlungen, Zahlungsstatus und Adressdaten werden nicht übernommen.':source.kind==='inventur'?'Kompakter Inventurimport: belegte Inventuren als Zusammenfassung; auf Positionsebene nur Differenzen und Mengenprüffälle. Unveränderte Zählstände bleiben in Ihrer lokalen Quelldatei.':'Begrenzter Import: Warenbewegungen und historische Artikelreferenzen. Gelöschte Artikel werden als Historie gespeichert und nicht wieder aktiviert.'}</p><p class="data-import-note">${(source.selection.tables||[]).map(t=>`${escape(t.name)}: ${number(t.selectedRows)} ausgewählt aus ${number(t.sourceRows)} Quellzeilen`).join(' · ')}</p>`:''}
      ${source.uploadFileAvailable?`<button type="button" data-i-delete-upload ${!projection.prepare||source.active?'disabled':''}>Access-Datei löschen</button>`:''}
      ${projection.prepare&&!source.cashPublication?.active&&!['applying','applied','reverting','reverted'].includes(source.status)&&!tables.some(t=>['applying','applied','reverting','reverted'].includes(t.run?.status))?`<button type="button" data-i-delete-source ${source.active?'disabled':''}>${source.status==='deleting'?'Endgültige Löschung fortsetzen':'Nicht übernommenen Import endgültig löschen'}</button><p class="data-import-note">Entfernt auch die eingelesenen Importdaten dieser Quelle vom Server. Bereits übernommene oder freigegebene Datenquellen sind geschützt.</p>`:''}
      ${source.storage==='cash-compact-v1'?'<p class="data-import-note">Gesamte Kassenhistorie · alle Zeiträume · alle Filialen in einem Import.</p>':''}
      ${job?`<p role="status">${archiveIssue?escape(archiveIssue):fileDeleted?'Die Access-Datei ist gelöscht. Zum Fortsetzen dieselbe Datei erneut hochladen; bereits eingelesene GP-Daten bleiben erhalten.':['queued','reading','reviewing','applying','dating'].includes(job.status)?'Der Server arbeitet selbstständig weiter. Sie können den GP schließen.':job.status==='retrying'?`Ein vorübergehender Fehler ist aufgetreten. Wiederholungsversuch ${number(job.retries)} von ${number(job.maxRetries)} ist für ${escape(new Date(job.nextAt).toLocaleString('de-AT'))} geplant; kein erneuter Upload nötig.`:job.status==='paused'?`Die ${jobName} ist pausiert. Sie können sie ohne erneuten Upload fortsetzen.`:'Die automatischen Versuche wurden angehalten. Sie können den Auftrag am gespeicherten Stand erneut versuchen.'}</p>
        ${job.error==='IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED'?`<button type="button" data-i-upload="${escape(source.kind)}" ${!projection.prepare||source.active?'disabled':''}>Dieselbe Access-Datei auswählen</button>`:''}
        ${job.error?`<details><summary>Technischer Hinweis</summary><p>${escape(job.error)}</p></details>`:''}
        <div class="data-import-actions">${fileDeleted?'':['paused','failed'].includes(job.status)?`<button type="button" data-i-job="retry" ${!projection.prepare||job?.phase==='applying'&&!projection.apply?'disabled':''}>${jobName} fortsetzen</button>`:`<button type="button" data-i-job="pause" ${!projection.prepare||job?.phase==='applying'&&!projection.apply?'disabled':''}>${jobName} pausieren</button>`}</div>`
        :source.error?`<p role="status">${archiveErrorMessages[source.error]?escape(archiveErrorMessages[source.error]):isPlain(source)?`Das Einlesen wurde unterbrochen (${escape(source.error)}). Der bisherige Datenstand gilt weiter. Bitte die Datei erneut hochladen.`:`Unterbrechung: ${escape(source.error)}. Bitte denselben Dateistand erneut auswählen; bereits geprüfte Pakete bleiben erhalten.`}</p>`:''}
      ${source.errorAt?`<p class="data-import-note"><strong>Betroffene Zeile:</strong> ${escape(source.errorAt.table)}, Zeile ${number(source.errorAt.row)}. Eine Kassendatei wird nur vollständig übernommen, weil sonst Umsätze fehlen würden.</p>`:''}
      ${source.background?.batch?`<p class="data-import-note" role="status">Teil einer gemeinsamen Übernahme${source.background.batch.autoApply?' · wird nach der Prüfung automatisch übernommen':''}${source.background.batch.notify?' · Verständigung per E-Mail':''}.</p>`:''}
      ${renderArticleKeys(source)}
      ${renderUsedGoods(source)}
      ${renderChanges(source)}
      ${renderSourceAdditions(source)}
      ${renderReviewSummary(source,projection.pendingAction,projection.uncertainApply)}
      ${renderIssues(source,projection)}
      ${renderSourceAdmission(source,projection)}
      <div class="data-import-actions">
        ${source.storage==='cash-compact-v1'?`<button type="button" data-i-action="apply" ${!projection.apply||!projection.prepare||!source.complete||source.active||source.status!=='ready'||sourceAdmission(source).blocked.length||sourceAdmission(source).invalid||!source.cashPublication?.available||source.cashPublication.active||!Number.isInteger(source.cashPublication.revision)?'disabled':''}>Übernehmen</button>`:''}
        ${job||source.status!=='reviewing'?'':`<button type="button" data-i-action="review" ${!projection.prepare||!source.complete||source.active?'disabled':''}>Prüfung fortsetzen</button>`}
        ${source.storage==='cash-compact-v1'?'':`<button type="button" data-i-action="apply" ${!projection.apply||!source.activationEnabled||!source.complete||source.active||sourceAdmission(source).blocked.length||sourceAdmission(source).invalid||!source.catalogUpdatePending&&!['ready','needs_review','applying'].includes(source.status)?'disabled':''}>Übernehmen</button>
        `}
        ${source.complete?`<button type="button" data-i-check-status ${projection.pendingAction?'disabled':''}>Status aktualisieren</button>`:''}
      </div>
      ${source.storage==='cash-compact-v1'?'<p class="data-import-note">Übernehmen aktualisiert den gesamten Kassenstand für Kassenhistorie und Auswertungen. Bestehende Zuordnungen bleiben erhalten. Zentrallager, Onlinefilialen und im GP inaktive Filialen sind eingeschlossen.</p>':!source.activationEnabled?'<p class="data-import-note">Produktive Übernahme noch nicht freigegeben. Keine neuen Kunden, Artikel oder Verkaufskennzahlen werden durch die Vorschau angelegt.</p>':''}
      ${source.kind==='trade'?`<p class="data-import-note">Die Übernahme aktualisiert auch Artikelnummern, Barcodes und Preise im Artikelkatalog.${source.catalog?` ${number(source.catalog.changed)} aktualisiert · ${number(source.catalog.unchanged)} unverändert${source.catalog.blocked?` · ${number(source.catalog.blocked)} Artikel zur Prüfung zurückgestellt`:''}.${source.catalog.quarantinedAliases?` ${number(source.catalog.quarantinedAliases)} Barcode-Zuordnungen zur Prüfung zurückgestellt.`:''}`:''}${source.catalogUpdatePending?' Bei diesem älteren Import steht der Katalogabgleich noch aus.':''}</p>`:''}
      <details class="data-import-technical"><summary>Prüfprotokolle und technische Details · ${number(tables.length)} Tabellen</summary>
      ${source.storage==='cash-compact-v1'&&source.status==='ready'?'<button type="button" data-i-publish>Zuordnungen und vorherigen Kassenstand verwalten</button>':''}
      ${source.storage==='cash-compact-v1'?`<p class="data-import-note">${number(source.verifiedRows)} gespeicherte Zeilen vollständig zurückgelesen und verglichen. Die Filialzuordnung dient nur der Auswertung; sie schränkt den Import nicht ein.</p>`:''}
      <p class="data-import-note">${number(received)} gelesene / ${number(expected)} ${source.selection?'ausgewählte':'deklarierte'} Zeilen · Hochgeladen: ${escape(dateTime(source.createdAt))} · GP-Bearbeitung: ${escape(dateTime(source.updatedAt||source.createdAt))}</p><p class="data-import-note">Dateifingerabdruck <code>${escape(source.fileSha256)}</code></p>
      ${source.contentDate?.evidence?`<p class="data-import-note">Datenstand ermittelt aus ${escape(source.contentDate.evidence.table)} · ${escape(source.contentDate.evidence.field)}.</p>`:''}
      ${tables.flatMap(t=>(t.run?.acceptedDeviations||[]).map(p=>renderCountEvidence(t,p))).join('')}
      ${tables.flatMap(t=>(t.run?.sourceToleranceReceipts||[]).map(r=>`<p class="data-import-note">Freigabe protokolliert · ${escape(t.name)} · ${escape(dateTime(r.recordedAt))} · Akteur ${escape(r.actorId)} · Revision ${number(r.revision)}<br>Nachweis-Fingerabdruck: <code>${escape(r.fingerprint)}</code></p>`)).join('')}
      ${source.storage==='cash-compact-v1'?'':`<button type="button" data-i-action="undo" ${!projection.undo||source.active||!['applied','applying','reverting'].includes(source.status)||isPlain(source)&&source.status!=='reverting'&&!source.publication?.undoAvailable?'disabled':''}>Rücknahme starten / fortsetzen</button>${isPlain(source)&&source.status==='applied'&&!source.publication?.undoAvailable?`<p class="data-import-note">${replaced(source)?'Zurücknehmen lässt sich immer nur der zuletzt übernommene Stand.':'Dieser Stand ist der erste im neuen Speicher. Zurücknehmen lässt sich erst der nächste Import.'}</p>`:''}`}
      <div class="data-import-scroll" tabindex="0" role="region" aria-label="Tabellen und Prüfstatus"><table><thead><tr><th scope="col">Quelltabelle</th><th scope="col">Gelesen / ${source.selection?'ausgewählt':'deklariert'}</th><th scope="col">Status / Hinweise</th><th scope="col">Prüfung</th></tr></thead><tbody>
      ${tables.map(t=>`<tr><td>${escape(t.name)}</td><td>${number(t.run?.receivedRows)} / ${number(t.declaredRows)}</td><td>${escape(t.deferred==='INCOMPLETE_STOCK_SNAPSHOT'?'Bestandsaufnahme zurückgestellt':label(t.run?.status||'staging'))}${t.run?.counts?.invalid?` · ${number(t.run.counts.invalid)} ungültig`:''}${t.run?.counts?.conflict?` · ${number(t.run.counts.conflict)} offene Prüffälle`:''}${source.kind==='lieferantenrechnungen'&&t.name==='Rechnungsdetails_A'&&t.run?.status==='needs_review'&&invoiceHeads(source)&&invoiceHeads(source).run?.status!=='applied'?'<small class="data-import-table-hint">Erneute Prüfung nach Übernahme der Rechnungsköpfe aus derselben Datei. Einzelne Gründe: „Zeilenstatus“.</small>':''}${t.run?.gates?.length?` · ${t.run.gates.map(escape).join(', ')}`:''}</td><td>${t.run?`${source.storage==='cash-compact-v1'?'':`<button type="button" data-i-log="${escape(t.run.id)}">Protokoll</button> `}<button type="button" data-i-rows="${escape(t.run.id)}">Zeilenstatus</button>${projection.undo&&!isPlain(source)&&['applied','applying','reverting'].includes(t.run.status)?` <button type="button" data-i-undo-preview="${escape(t.run.id)}">Rücknahme prüfen</button>`:''}`:'–'}</td></tr>`).join('')}
      </tbody></table></div><p class="data-import-note">Nicht übernommene technische Tabellen: ${(source.excludedTableNames||[]).map(escape).join(', ')||'Noch nicht ermittelt'}.</p></details>`;
  }
  function mount(root,{api,rawApi,confirmAction=message=>globalThis.confirm(message)}) {
    const body=root.querySelector('[data-import-body]');
    let disposed=false,generation=0,controller=null,timer=null,context=null,selected=null,cursor=null,sourcePage={},working=false,pendingAction=null,unconfirmedCashSource=null,logState=null,publicationView=null,uploadPolicySave=null;
    const progressTracker=progressUI.createTracker();let issueView=null,overviewItems=[];
    const el=name=>body.querySelector(`[data-i="${name}"]`);
    const containers=[];
    for(let node=root.parentElement;node;node=node.parentElement) if(node.matches?.('.view,.settings-section,details')) containers.push(node);
    const visible=()=>root.open && containers.every(node=>!node.classList.contains('hidden')
      && (node.matches('details')?node.open:node.classList.contains('active')));
    const cancel=()=>{generation++;controller?.abort();controller=null;clearTimeout(timer);working=false;pendingAction=null;uploadPolicySave=null;if(issueView?.loading)issueView=null;};
    async function request(url,options={}) {return api(url,{...options,signal:controller?.signal});}
    const post=(url,data={})=>request(url,{method:'POST',body:JSON.stringify(data)});
    // A successful status read must not clear unrelated upload or action feedback.
    const refreshErrors=new WeakSet();
    let refreshMessage=false;
    const message=(text,fromRefresh=false)=>{refreshMessage=fromRefresh;if(el('message'))el('message').textContent=text;};
    const showError=error=>message(errorMessage(error),refreshErrors.has(error));
    const uploadPolicy=()=>context?.uploadPolicy||{minutes:30,minMinutes:1,maxMinutes:120};
    const updateUploadTimeout=()=>{const field=el('upload-timeout');if(field)field.disabled=working||!!uploadPolicySave||!context?.projection?.prepare;};
    async function saveUploadPolicy() {
      const ticket=generation;
      if(uploadPolicySave)await uploadPolicySave;
      if(disposed||ticket!==generation)return;
      const field=el('upload-timeout');if(!field)return;
      const policy=uploadPolicy(),minutes=Number(field.value);
      if(!Number.isInteger(minutes)||minutes<policy.minMinutes||minutes>policy.maxMinutes)
        throw new Error(`Bitte ein Upload-Zeitlimit von ${policy.minMinutes} bis ${policy.maxMinutes} ganzen Minuten eingeben.`);
      if(minutes===policy.minutes)return;
      const pending=request('/api/data-import/preferences',{method:'PUT',body:JSON.stringify({uploadTimeoutMinutes:minutes})});
      uploadPolicySave=pending;updateUploadTimeout();
      try {
        const result=await pending;
        if(disposed||ticket!==generation)return;
        context.uploadPolicy=result.uploadPolicy;
        field.value=String(result.uploadPolicy.minutes);
        if(el('upload-timeout-status'))el('upload-timeout-status').textContent='Persönliches Upload-Zeitlimit gespeichert.';
      }finally{if(uploadPolicySave===pending){uploadPolicySave=null;updateUploadTimeout();}}
    }
    let renderedSourceId=null;
    async function loadIssues(runId,after=0,force=false){
      if(!selected||!context?.issuePreviewAvailable||!context.projection?.prepare||selected.storage==='cash-compact-v1')return;
      const tables=issueTables(selected);runId=runId||tables[0]?.run.id;
      if(!tables.some(t=>t.run.id===runId)){issueView=null;return;}
      const key=issueKey(selected,runId);
      if(!force&&issueView?.key===key)return;
      const ticket=generation,sourceId=selected.id;
      const pending={sourceId,runId,key,after,loading:true};issueView=pending;renderSelected();
      try {
        const result=await post(`/api/data-import/sources/${sourceId}/issues`,{runId,after,limit:25});
        if(disposed||ticket!==generation||selected?.id!==sourceId||issueView!==pending)return;
        issueView={...pending,loading:false,result};
      }catch(error){
        if(disposed||ticket!==generation||selected?.id!==sourceId||issueView!==pending)return;
        issueView={...pending,loading:false,error:errorMessage(error)};
      }
      renderSelected();
    }
    function renderSelected(){
      updateUploadTimeout();
      const detail=el('detail');if(!detail)return;
      const sameSource=selected?.id===renderedSourceId,technicalOpen=sameSource&&detail.querySelector('.data-import-technical')?.open;
      const focused=globalThis.document?.activeElement,restoreFocus=sameSource&&focused&&detail.contains(focused);
      const attributes=['data-i-upload','data-i-action','data-i-job','data-i-delete-upload','data-i-delete-source','data-i-publish','data-i-log','data-i-rows','data-i-issues','data-i-issues-next','data-i-undo-preview','data-i-check-status'];
      const focusedAttribute=restoreFocus&&attributes.find(name=>focused.hasAttribute(name)),focusedValue=focusedAttribute&&focused.getAttribute(focusedAttribute);
      const focusedSummary=restoreFocus&&focused.matches('.data-import-technical > summary');
      detail.innerHTML=selected?renderSource(selected,{...context.projection,issuePreviewAvailable:context.issuePreviewAvailable,issueView,progressTracker,apply:context.projection.apply&&!working,pendingAction,uncertainApply:selected.id===unconfirmedCashSource}):'';renderedSourceId=selected?.id;
      const technical=detail.querySelector('.data-import-technical');if(technical)technical.open=!!technicalOpen;
      if(focusedSummary)technical?.querySelector('summary')?.focus({preventScroll:true});
      else if(focusedAttribute)Array.from(detail.querySelectorAll('button')).find(button=>!button.disabled&&button.getAttribute(focusedAttribute)===focusedValue)?.focus({preventScroll:true});
    }
    async function refresh(next=false) {
      const ticket=generation;
      let poll=false;
      clearTimeout(timer);
      try {
        if(next&&cursor)sourcePage=cursor;
        const [result,overview]=await Promise.all([post('/api/data-import/sources/search',sourcePage),context.sourceCatalog?request('/api/data-import/overview'):Promise.resolve(null)]);
        if(disposed||ticket!==generation)return;
        cursor=result.next;el('next').hidden=!cursor;
        el('sources').innerHTML=renderSources(result.items,selected?.id);
        const overviewElement=el('overview');
        if(overviewElement) {
          const opened=Array.from(overviewElement.querySelectorAll('details')).map(d=>d.open);
          const focused=globalThis.document?.activeElement,attribute=overviewElement.contains(focused)&&['data-i-upload','data-i-source'].find(a=>focused.hasAttribute(a)),value=attribute&&focused.getAttribute(attribute);
          overviewItems=overview?.items||result.items;
          const kinds=new Set(overviewItems.filter(source=>batchable(source,context)).map(source=>source.kind));
          for(const kind of [...context.batchSelection])if(!kinds.has(kind))context.batchSelection.delete(kind);
          overviewElement.innerHTML=renderOverview(overviewItems,selected?.id,context,overview?.complete!==false);
          Array.from(overviewElement.querySelectorAll('details')).forEach((d,i)=>{d.open=!!opened[i];});
          if(attribute)Array.from(overviewElement.querySelectorAll('button')).find(b=>!b.disabled&&b.getAttribute(attribute)===value)?.focus({preventScroll:true});
        }
        if(selected) {const selectedId=selected.id;const latest=await request(`/api/data-import/sources/${selectedId}`);if(disposed||ticket!==generation||selected?.id!==selectedId)return;selected=latest;renderSelected();await loadIssues(issueView?.sourceId===selected.id?issueView.runId:null);if(disposed||ticket!==generation)return;}
        if(refreshMessage)message('');
        poll=selected?.active||result.items.some(s=>s.active)||overview?.items?.some(s=>s.active);
      }catch(error){
        const status=Number(error?.status)||0;
        poll=error?.name!=='AbortError'&&error?.code!=='PORTAL_SESSION_CHANGED'&&(!status||status>=500||status===408||status===429);
        if(error&&typeof error==='object')refreshErrors.add(error);
        throw error;
      }finally{
        if(!disposed&&ticket===generation){
          clearTimeout(timer);
          if(poll&&!working&&visible()&&!globalThis.document?.hidden&&context?.available)timer=setTimeout(refreshQuietly,2500);
        }
      }
    }
    async function refreshQuietly(next=false) {
      const ticket=generation;
      try{await refresh(next);return !disposed&&ticket===generation;}
      catch(error){if(!disposed&&ticket===generation&&error?.name!=='AbortError')showError(error);return false;}
    }
    async function load() {
      if(disposed||!visible())return;cancel();const ticket=generation;controller=new AbortController();body.textContent='Importanbindung wird geprüft …';
      try {
        context=await request('/api/data-import/context');if(disposed||ticket!==generation)return;issueView=null;context.batchSelection=new Set();overviewItems=[];
        body.innerHTML=`<div class="data-import-workspace"><div class="data-import-overview"><div class="data-import-overview-heading"><h3>Datenbanken und Aktualisierung</h3><button type="button" data-i-refresh>Aktualisieren</button></div><div class="data-import-actions" role="group" aria-label="Mehrere Dateien hochladen"><button type="button" data-i-multi ${!context.available||!context.projection.prepare?'disabled':''}>Mehrere Dateien auf einmal hochladen</button><input data-i="multi-file" type="file" accept=".accdb" multiple hidden>${context.batchEnabled&&context.projection.apply?'<label><input type="checkbox" data-i="multi-apply"> Nach der Prüfung automatisch übernehmen</label><label><input type="checkbox" data-i="batch-notify" checked> Per E-Mail verständigen</label>':''}</div><p class="data-import-note">Mehrfachauswahl: Die Dateien werden am Namen erkannt und nacheinander übertragen. Dateien mit Kennwort bitte einzeln über „Hochladen“ wählen.</p><p class="data-import-note">Eigene Importstände · Datenstand: letztes fachliches Änderungs- oder Belegdatum in der Datei. Hochgeladen am: Eingang dieser Datei im GP. Der Status zeigt, ob die Daten bereits übernommen wurden.</p><div data-i="overview">${renderOverview([],null,context,false)}</div></div>
          <section class="data-import-upload" data-i="upload" hidden aria-labelledby="dataImportUploadTitle"><h3 data-i="upload-title" id="dataImportUploadTitle">Datenbank hochladen</h3>
          <form data-i="form" class="data-import-form" autocomplete="off"><input type="hidden" data-i="kind" value="trade"><p class="data-import-note" data-i="kind-hint" id="dataImportSourceHint">${sourceLabel('trade')}</p>
          <label>ACCDB-Datei<input data-i="file" type="file" accept=".accdb" required aria-describedby="dataImportFileHint"><small id="dataImportFileHint">Maximal 512 MiB · alle Filialen und Zeiträume.</small></label><label>Dateikennwort (falls erforderlich)<input data-i="password" type="password" autocomplete="new-password" maxlength="256"></label>
          <label>Upload-Zeitlimit (Minuten)<input data-i="upload-timeout" type="number" min="${escape(uploadPolicy().minMinutes)}" max="${escape(uploadPolicy().maxMinutes)}" step="1" value="${escape(uploadPolicy().minutes)}" required aria-describedby="dataImportUploadTimeoutHint" ${!context.projection.prepare?'disabled':''}><small id="dataImportUploadTimeoutHint">Persönlich gespeichert. Gilt nur für die Dateiübertragung; der Hintergrundimport läuft anschließend unabhängig weiter.</small><small data-i="upload-timeout-status" aria-live="polite"></small></label>
          <div class="data-import-actions"><button type="submit" ${!context.available||!context.projection.prepare?'disabled':''}>Prüfen und hochladen</button><button type="button" data-i-upload-cancel>Abbrechen</button></div></form><p data-i="file-name" class="data-import-note" aria-live="polite"></p>
          <p class="data-import-note">${context.available?'Nach dem Hochladen automatisch prüfen, danach übernehmen.':escape(context.message)}</p><p class="data-import-note">${context.backgroundEnabled?'Die Access-Datei wird nach dem Einlesen automatisch gelöscht. Bei Unterbrechungen spätestens nach 72 Stunden.':'Die Access-Datei wird nicht gespeichert.'} GP-Daten und Importprotokolle bleiben erhalten.</p></section></div>
          ${!context.available?`<p class="data-import-note" role="status">${escape(context.message)}</p>`:''}
          <details class="data-import-history"><summary>Importverlauf und frühere Dateistände</summary><div data-i="sources"></div><button type="button" data-i="next" hidden>Ältere Importe</button></details>
          <p data-i="message" role="status" aria-live="polite"></p><button type="button" data-i="stop" data-i-stop hidden>Anhalten</button><section data-i="detail"></section><section data-i="publication"></section><section data-i="log"></section>`;
        if(el('upload-timeout'))el('upload-timeout').value=String(uploadPolicy().minutes);
        if(context.available)await refreshQuietly();
      }catch(error){if(!disposed&&ticket===generation)body.textContent=error.message||'Importanbindung nicht verfügbar.';}
    }
    async function runAction(action) {
      if(!selected||working)return;
      if(action==='approve-counts') {
        const admission=sourceAdmission(selected);
        if(!context.projection.apply||!context.projection.prepare||selected.active||!admission.approvable)return;
        if(!confirmAction(`Die unabhängig geprüften Zählerabweichungen für ${sourceFileName(selected)} protokolliert freigeben?\n${admission.pending.map(({table,proof})=>`${table}: ${proof.expectedRows} gelesene / ${proof.declaredRows} deklarierte Zeilen`).join('\n')}\nNur dieser Dateistand wird freigegeben. Ungültige Zeilen und offene Prüffälle bleiben zurückgestellt. Die Datenübernahme startet hier noch nicht.`))return;
        const ticket=generation;working=true;pendingAction=action;renderSelected();
        try {
          const result=await post(`/api/data-import/sources/${selected.id}/approve-counts`,{expectedRevision:selected.revision});
          if(disposed||ticket!==generation)return;selected=result;
          message('Zählerfreigabe protokolliert. Die Datenübernahme kann jetzt separat gestartet werden.');
        }catch(error){if(!disposed&&ticket===generation)showError(error);}
        finally{if(!disposed&&ticket===generation){working=false;pendingAction=null;renderSelected();}}
        return;
      }
      const cash=action==='apply'&&selected.storage==='cash-compact-v1';
      if(action!=='review'&&!confirmAction(cash?'Den gesamten geprüften Kassenstand übernehmen? Bestehende Zuordnungen werden beibehalten; Zentrallager, Onlinefilialen und im GP inaktive Filialen sind eingeschlossen.':action==='apply'?selected.kind==='lieferantenrechnungen'?'Gültige Rechnungsdaten aus dieser Datei übernehmen? Positionen ohne passenden Rechnungskopf und andere Prüffälle bleiben zurückgestellt.':'Gültige Daten übernehmen? Ungültige Zeilen, offene Prüffälle und unvollständige Bestandsaufnahmen bleiben zurückgestellt.':'Eigene Importänderungen schrittweise zurücknehmen? Spätere Änderungen und Abhängigkeiten werden vor jedem Paket erneut geprüft. Es kann nur ein Teil rücknehmbar sein.'))return;
      const ticket=generation;working=true;pendingAction=action;el('stop')?.removeAttribute('hidden');
      try {
        if(cash){
          renderSelected();el('stop')?.setAttribute('hidden','');message('Gesamter Kassenstand wird übernommen …');
          const result=await post('/api/data-import/cash/apply',{sourceId:selected.id,expectedRevision:selected.cashPublication.revision});
          if(disposed||ticket!==generation)return;
          if(result.background){working=false;pendingAction=null;message('Der Kassenstand wird im Hintergrund übernommen. Sie können den GP schließen.');await refresh();return;}
          await refresh();message('Kassenstand übernommen. Alle Filialen stehen für Kassenhistorie und Auswertungen bereit. Eine bereits offene Auswertung bitte neu starten.');return;
        }
        if(action==='apply'&&context.backgroundEnabled){
          const result=await post(`/api/data-import/sources/${selected.id}/apply-background`,{expectedRevision:selected.revision});
          if(disposed||ticket!==generation)return;selected=result;renderSelected();working=false;
          message('Die Übernahme läuft am Server weiter. Sie können den GP schließen.');await refresh();return;
        }
        do {
          const result=await post(`/api/data-import/sources/${selected.id}/${action}`,{expectedRevision:selected.revision});
          if(disposed||ticket!==generation)return;selected=result;renderSelected();
          message(action==='review'?'Quelltabellen werden geprüft …':action==='undo'?'Rücknahme wird geprüft und ausgeführt …':'Quelltabellen werden übernommen …');
          await new Promise(resolve=>setTimeout(resolve,30));
        }while(working&&visible()&&!globalThis.document?.hidden&&selected.status===({review:'reviewing',apply:'applying',undo:'reverting'}[action]));
        message(sourceStateLabel(selected));
      }catch(error){
        if(disposed||ticket!==generation)return;
        if(archiveErrorMessages[error?.code]){showError(error);return;}
        if(cash){
          unconfirmedCashSource=selected.id;
          message('Die Übernahme wurde nicht bestätigt. Der gespeicherte Kassenstand wird jetzt geprüft …');
          controller=new AbortController();
          try{
            const latest=await request(`/api/data-import/sources/${selected.id}`);
            if(disposed||ticket!==generation)return;
            selected=latest;
            if(selected.cashPublication?.active)unconfirmedCashSource=null;
            message(selected.cashPublication?.active?'Kassenstand übernommen. Der gespeicherte Status wurde erneut bestätigt.':'Die Rückmeldung zur Übernahme wurde unterbrochen. Der neue Kassenstand ist bisher nicht als übernommen bestätigt. Eine bereits gesendete Übernahme kann noch am Server laufen. Bitte „Status aktualisieren“, bevor Sie die Übernahme erneut versuchen.');
          }catch(statusError){if(!disposed&&ticket===generation)message('Die Rückmeldung zur Übernahme und die Statusabfrage wurden unterbrochen. Das Ergebnis ist noch unklar. Bitte „Status aktualisieren“, sobald die Verbindung wieder besteht.');}
        }else showError(error);
      }
      finally{if(!disposed&&ticket===generation){working=false;pendingAction=null;el('stop')?.setAttribute('hidden','');renderSelected();}}
    }
    async function log(action,runId,next=false) {
      const ticket=generation,previous=next?logState:null;
      const data={runId,...(previous?.cursor||{})};
      const result=await post(`/api/data-import/sources/${selected.id}/${action}`,data);
      if(disposed||ticket!==generation)return;
      const rows=Array.isArray(result)?result:result.rows;
      const last=rows.at(-1),nextCursor=!last?null:action==='events'?{after:last.revision}:action==='rows'?{after:last.rowNumber}:{beforeRow:last.rowNumber};
      logState={action,runId,cursor:nextCursor};
      el('log').innerHTML=`<h3>${action==='events'?'Importprotokoll':action==='rows'?'Zeilenstatus':'Rücknahmeprüfung'}</h3><p>Diese Seite zeigt ${rows.length} Einträge.${action==='undo-preview'?' Die Rücknahme prüft jede Änderung erneut.':action==='rows'?isPlain(selected)?' Aufgeführt sind nur Zeilen, die nicht oder nur einmal übernommen wurden.':' Offene Prüffälle werden hier einzeln erklärt.':''}</p><ul>${rows.map(r=>`<li>${escape(action==='events'?`${r.at} · ${/^import\.source-tolerance\.accepted(?::[a-f0-9]{64})?$/.test(r.action)?'Bestätigte Quellzähler-Abweichung protokolliert':r.action} · Revision ${r.revision}`:action==='rows'?rowStatusText(selected,runId,r):`Zeile ${r.rowNumber} · ${r.canUndo?'rücknehmbar':'nicht rücknehmbar'} ${r.issue||''}`)}</li>`).join('')}</ul>${nextCursor?'<button type="button" data-i-log-next>Weitere Einträge prüfen</button>':''}`;
    }
    async function downloadReport(button) {
      if (!selected || !rawApi) return;
      const { id } = selected, extension = button.dataset.iReport, ticket = generation;
      button.disabled = true;
      try {
        const reply = await rawApi('/api/data-import/sources/' + encodeURIComponent(id) + '/completion-report/' + extension,
          { signal: controller?.signal });
        const blob = await reply.blob();
        if (disposed || ticket !== generation || selected?.id !== id) return;
        const filename = /filename="(GP-Importabschluss-[a-z0-9.-]+)"/.exec(reply.headers.get('Content-Disposition') || '')?.[1];
        const url = URL.createObjectURL(blob);
        const link = root.ownerDocument.createElement('a');
        try {
          link.href = url;
          link.download = filename || 'GP-Importabschluss.' + extension;
          root.append(link);
          link.click();
        } finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      } catch (error) {
        if (!disposed && ticket === generation && error.name !== 'AbortError') showError(error);
      } finally { button.disabled = false; }
    }
    async function click(event) {
      const target=event.target.closest?.('button');if(!target||working&& !target.hasAttribute('data-i-stop'))return;
      if(target.disabled)return;
      if(target.dataset.iReport)return downloadReport(target);
      if(!target.hasAttribute('data-i-stop')){cancel();controller=new AbortController();}
      const ticket=generation;
      try {
        if(target.dataset.iUpload) {
          const def=(context.sourceCatalog||defaultCatalog).find(s=>s.kind===target.dataset.iUpload&&s.available);
          if(!def||!context.available||!context.projection?.prepare)return;
          el('kind').value=def.kind;el('kind-hint').textContent=def.purpose||sourceLabel(def.kind);el('upload-title').textContent=def.fileName+' hochladen';
          el('password').value='';el('file').value='';el('file-name').textContent='';el('upload').hidden=false;message('');
          el('upload').scrollIntoView?.({block:'nearest'});el('file').click();return;
        }
        if(target.hasAttribute('data-i-multi')){if(working||!context.available||!context.projection?.prepare)return;el('multi-file').value='';el('multi-file').click();return;}
        if(target.hasAttribute('data-i-batch-start')) {
          const items=overviewItems.filter(source=>context.batchSelection.has(source.kind)&&batchable(source,context));
          if(!items.length||working)return;
          const names=items.map(source=>(context.sourceCatalog||defaultCatalog).find(def=>def.kind===source.kind)?.fileName||sourceFileName(source));
          if(!confirmAction(`${names.join(', ')} jetzt gemeinsam übernehmen? Die Übernahme läuft auf dem Server selbstständig, Stammdaten zuerst. Offene Prüffälle einzelner Zeilen werden wie bei der Einzelübernahme zurückgestellt.`))return;
          const result=await post('/api/data-import/batch',{sourceIds:items.map(source=>source.id),notify:el('batch-notify')?.checked!==false});
          if(disposed||ticket!==generation)return;
          context.batchSelection.clear();await refresh();message(batchMessage(result,context.sourceCatalog||defaultCatalog));return;
        }
        if(target.hasAttribute('data-i-upload-cancel')) {
          const kind=el('kind').value;el('upload').hidden=true;el('file').value='';el('password').value='';el('file-name').textContent='';message('');
          body.querySelector(`[data-i-upload="${kind}"]`)?.focus();await refresh();return;
        }
        if(target.hasAttribute('data-i-publish')&&selected){publicationView?.destroy();publicationView=globalThis.GrabenplanerCashPublication?.mount(el('publication'),{api,source:selected,confirmAction});return;}
        if(target.hasAttribute('data-i-stop')){working=false;message('Nach dem laufenden Paket angehalten.');return;}
        if(target.hasAttribute('data-i-delete-source')&&selected){
          const preview=await post(`/api/data-import/sources/${selected.id}/delete-preview`,{expectedRevision:selected.revision});
          if(!confirmAction(`${sourceFileName(selected)} endgültig vom VPS löschen? Betroffen sind ${number(preview.rows)} vorbereitete Quellzeilen, Importprotokolle und eine eventuell noch vorhandene Upload-Datei. Die Löschung lässt sich nicht rückgängig machen. Bereits übernommene Daten bleiben geschützt. Bestehende Sicherungen unterliegen weiterhin ihrer Aufbewahrung.`))return;
          working=true;clearTimeout(timer);el('detail').innerHTML='<p role="status">Importdaten werden endgültig gelöscht …</p><button type="button" data-i-stop>Nach diesem Paket anhalten</button>';
          try{
            do{
              const result=await post(`/api/data-import/sources/${selected.id}/delete`,{expectedRevision:selected.revision});
              if(disposed||ticket!==generation)return;
              message(`${number(result.removedRows)} Quellzeilen endgültig gelöscht.`);
              if(result.deleted){selected=null;working=false;sourcePage={};el('log').replaceChildren();renderSelected();await refresh();message('Nicht übernommene Datenquelle und Importdaten endgültig vom VPS gelöscht.');return;}
              selected={...selected,revision:result.revision,status:'deleting'};
            }while(working);
          }catch(error){if(!disposed&&ticket===generation)await refresh().catch(()=>{});throw error;}finally{working=false;}
          await refresh();message('Löschung angehalten. Bereits entfernte Daten bleiben gelöscht; die restliche Löschung kann fortgesetzt werden.');return;
        }
        if(target.hasAttribute('data-i-delete-upload')&&selected) {
          if(!confirmAction('Nur die hochgeladene Access-Datei auf dem Server löschen? Alle GP-Daten, Importstände und Protokolle bleiben erhalten. Ein unterbrochener Import benötigt zum Fortsetzen dieselbe Datei erneut.'))return;
          selected=await post(`/api/data-import/sources/${selected.id}/delete-upload`,{expectedRevision:selected.revision});
          renderSelected();message('Access-Datei gelöscht. GP-Daten und Importprotokolle sind erhalten.');await refresh();return;
        }
        if(target.dataset.iJob&&selected){selected=await post(`/api/data-import/sources/${selected.id}/${target.dataset.iJob}`);renderSelected();await refresh();return;}
        if(target.dataset.iAction)return await runAction(target.dataset.iAction);
        if(target.dataset.iIssues){await loadIssues(target.dataset.iIssues,0,true);await refresh();return;}
        if(target.hasAttribute('data-i-issues-next')&&issueView?.result?.next){await loadIssues(issueView.runId,issueView.result.next.after,true);await refresh();return;}
        if(target.hasAttribute('data-i-check-status')){if(!await refreshQuietly()||disposed||ticket!==generation)return;message(selected.id===unconfirmedCashSource&&!selected.cashPublication?.active?'Status aktualisiert: Der neue Kassenstand ist noch nicht als übernommen bestätigt.':`Status aktualisiert: ${sourceStateLabel(selected)}.`);return;}
        if(target.hasAttribute('data-i-refresh')){sourcePage={};return await refreshQuietly();}
        if(target===el('next'))return await refreshQuietly(true);
        if(target.dataset.iSource){publicationView?.destroy();publicationView=null;const result=await request(`/api/data-import/sources/${target.dataset.iSource}`);if(disposed||ticket!==generation)return;selected=result;logState=null;el('log').replaceChildren();renderSelected();await refresh();return;}
        if(target.dataset.iLog)return await log('events',target.dataset.iLog);
        if(target.dataset.iRows)return await log('rows',target.dataset.iRows);
        if(target.dataset.iUndoPreview)return await log('undo-preview',target.dataset.iUndoPreview);
        if(target.hasAttribute('data-i-log-next')&&logState)return await log(logState.action,logState.runId,true);
      }catch(error){if(!disposed&&ticket===generation)showError(error);}
    }
    async function submit(event) {
      if(event.target!==el('form'))return;event.preventDefault();if(working)return;
      const kind=el('kind').value,definition=(context.sourceCatalog||defaultCatalog).find(s=>s.kind===kind&&s.available);
      if(!definition||!context.available||!context.projection?.prepare){message('Für diese Datenbank ist derzeit kein Upload möglich.');return;}
      const file=el('file').files[0];if(!file||file.size<4096||file.size>context.maxBytes||!file.name.toLowerCase().endsWith('.accdb')){message('Bitte eine vollständige ACCDB-Datei bis 512 MiB auswählen.');return;}
      const fileIssue=fileSelectionIssue(file.name,kind,context.sourceCatalog||defaultCatalog);if(fileIssue){message(fileIssue==='IMPORT_SOURCE_UNSUPPORTED'?'Für diese Datenbank ist derzeit kein Import angebunden. Bitte eine unterstützte Datenquelle auswählen.':`Die ausgewählte Datei gehört zu einer anderen Datenbank. Bitte ${definition.fileName} auswählen.`);return;}
      const ticket=generation;working=true;updateUploadTimeout();message('Datei wird geschützt übertragen …');
      let password=el('password').value,uploadStarted=false,uploadAccepted=false;el('password').value='';
      try {
        await saveUploadPolicy();if(disposed||ticket!==generation)return;
        const passwordHeader=btoa(Array.from(new TextEncoder().encode(password),b=>String.fromCharCode(b)).join(''));password='';
        uploadStarted=true;
        const result=await request(`/api/data-import/upload/${kind}`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Import-Password':passwordHeader,'X-Import-File-Name':encodeURIComponent(file.name)},body:file});
        uploadAccepted=true;
        if(disposed||ticket!==generation)return;el('file').value='';el('file-name').textContent='';el('upload').hidden=true;
        const source=await request(`/api/data-import/sources/${result.id}`);if(disposed||ticket!==generation)return;selected=source;sourcePage={};working=false;
        message(context.backgroundEnabled?'Datei sicher angenommen. Der Server liest und prüft sie automatisch; Sie können den GP jetzt schließen.':'Datei angenommen. Der Fortschritt wird laufend aktualisiert.');await refresh();
      }catch(error){if(!disposed&&ticket===generation){if(refreshErrors.has(error))showError(error);else message(error.status===408&&uploadStarted&&!uploadAccepted?'Die Dateiübertragung wurde wegen Zeitüberschreitung beendet (HTTP 408). Die Dateiauswahl bleibt erhalten. Bitte das Upload-Zeitlimit erhöhen und erneut hochladen.':error.message);}}
      finally{password='';if(!disposed&&ticket===generation){working=false;updateUploadTimeout();}}
    }
    // Several files of one selection: recognized by name, sent one after
    // another. The server starts reading only after the last one arrived.
    async function uploadMany(files) {
      if(working||!files.length)return;
      const catalog=context.sourceCatalog||defaultCatalog,plan=[],problems=[];
      for(const file of files) {
        const known=catalog.find(def=>typeof def.fileName==='string'&&def.fileName.toLowerCase()===file.name.toLowerCase()),kind=known?.kind||kindForFile(file.name),def=catalog.find(entry=>entry.kind===kind&&entry.available);
        if(!def)problems.push(`${file.name}: kein angebundener Import`);
        else if(file.size<4096||file.size>context.maxBytes||!file.name.toLowerCase().endsWith('.accdb'))problems.push(`${file.name}: keine vollständige ACCDB-Datei bis 512 MiB`);
        else if(plan.some(entry=>entry.def.kind===def.kind))problems.push(`${file.name}: ${def.fileName} ist doppelt ausgewählt`);
        else plan.push({file,def});
      }
      if(problems.length||plan.length>catalog.filter(def=>def.available).length){message(`Nichts übertragen. ${problems.join(' · ')}`);return;}
      plan.sort((a,b)=>catalog.indexOf(a.def)-catalog.indexOf(b.def));
      const ticket=generation,autoApply=!!el('multi-apply')?.checked,notify=el('batch-notify')?.checked!==false,accepted=[];working=true;
      try {
        await saveUploadPolicy();if(disposed||ticket!==generation)return;
        for(const [index,{file,def}] of plan.entries()) {
          message(`Datei ${index+1} von ${plan.length}: ${def.fileName} wird geschützt übertragen …`);
          const result=await request(`/api/data-import/upload/${def.kind}`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Import-Password':'','X-Import-File-Name':encodeURIComponent(file.name),...(index<plan.length-1?{'X-Import-More-Files':'1'}:{})},body:file});
          if(disposed||ticket!==generation)return;accepted.push({id:result.id,kind:def.kind});
        }
        let text=`${plan.length} Dateien sicher angenommen. Der Server liest und prüft sie automatisch; Sie können den GP jetzt schließen.`;
        if(autoApply){const result=await post('/api/data-import/batch',{sourceIds:accepted.map(entry=>entry.id),notify});if(disposed||ticket!==generation)return;text=`${plan.length} Dateien sicher angenommen. ${batchMessage(result,catalog)}`;}
        working=false;sourcePage={};await refresh();message(text);
      }catch(error){
        if(!disposed&&ticket===generation){working=false;await refresh().catch(()=>{});
          message(`${accepted.length} von ${plan.length} Dateien angenommen; diese werden weiter geprüft${autoApply&&accepted.length?', aber nicht automatisch übernommen':''}. Unterbrochen bei ${plan[accepted.length]?.def.fileName||'der gemeinsamen Übernahme'}: ${error.status===408?'Zeitüberschreitung bei der Übertragung (HTTP 408). Bitte das Upload-Zeitlimit erhöhen.':errorMessage(error)}`);}
      }finally{if(!disposed&&ticket===generation){working=false;el('multi-file').value='';updateUploadTimeout();}}
    }
    let wasVisible=false;
    const visibility=()=>{
      const next=visible();if(next===wasVisible)return;wasVisible=next;
      publicationView?.destroy();publicationView=null;
      if(!next){cancel();body.replaceChildren();selected=null;logState=null;}else void load();
    };
    const change=async event=>{
      if(event.target===el('upload-timeout')) {
        if(working||!context?.projection?.prepare)return;
        if(el('upload-timeout-status'))el('upload-timeout-status').textContent='';
        const ticket=generation;
        try{await saveUploadPolicy();}catch(error){if(!disposed&&ticket===generation)message(error.message);}
        return;
      }
      if(event.target===el('multi-file')){cancel();controller=new AbortController();await uploadMany(Array.from(el('multi-file').files||[]));return;}
      if(event.target.dataset?.iBatch) {
        if(event.target.checked)context.batchSelection.add(event.target.dataset.iBatch);else context.batchSelection.delete(event.target.dataset.iBatch);
        const start=body.querySelector('[data-i-batch-start]'),count=context.batchSelection.size;
        if(start){start.disabled=!count;start.textContent=`Ausgewählte automatisch übernehmen${count?` (${number(count)})`:''}`;}
        return;
      }
      if(event.target===el('kind')) el('kind-hint').textContent=sourceLabel(el('kind').value);
      if(event.target===el('file')) {
        const name=el('file').files[0]?.name||'',fileIssue=fileSelectionIssue(name,el('kind').value,context.sourceCatalog||defaultCatalog);el('file-name').textContent=name;
        message(fileIssue==='IMPORT_SOURCE_UNSUPPORTED'?'Für diese Datenbank ist derzeit kein Import angebunden. Bitte eine unterstützte Datenquelle auswählen.':fileIssue?'Diese Datei gehört zu einer anderen Datenbank. Bitte die Datei für die ausgewählte Zeile verwenden.':'');
      }
    };
    root.addEventListener('toggle',visibility);body.addEventListener('click',click);body.addEventListener('submit',submit);body.addEventListener('change',change);
    // Android opens its document picker outside Chrome. Keep the actual file
    // input and an in-flight upload alive when the document temporarily hides.
    // Navigation/account teardown still calls cancel() and destroys this form.
    const documentVisibility=()=>{
      clearTimeout(timer);
      if(!globalThis.document?.hidden&&visible()&&context?.available&&el('form')&&!working)
        void refreshQuietly();
    };
    globalThis.document?.addEventListener('visibilitychange',documentVisibility);
    const observer=containers.length&&globalThis.MutationObserver?new MutationObserver(visibility):null;
    for(const container of containers) observer?.observe(container,{attributes:true,attributeFilter:['class','open']});
    visibility();
    return {destroy(){disposed=true;cancel();publicationView?.destroy();observer?.disconnect();root.removeEventListener('toggle',visibility);body.removeEventListener('click',click);body.removeEventListener('submit',submit);body.removeEventListener('change',change);globalThis.document?.removeEventListener('visibilitychange',documentVisibility);body.replaceChildren();selected=null;logState=null;}};
  }
  return {mount,renderSource,renderSources,renderOverview,contentDate,kindForFile,fileSelectionIssue,rowStatusText,batchable,batchMessage};
}));
