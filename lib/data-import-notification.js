'use strict';
const {SOURCE_CATALOG,SOURCE_KINDS}=require('./data-import-source-catalog');

// The mail names only catalogued file names and fixed outcome texts. Rows,
// counts, uploaded file names and free text never leave the application.
const FILE=new Map(SOURCE_CATALOG.filter(source=>source.available).map(source=>[source.kind,source.fileName]));
const CODE=/^(?:IMPORT_|PERSISTENCE_)[A-Z0-9_]{1,80}$/,BATCH=/^[a-f0-9]{32}$/;
const REASONS=Object.freeze({
  IMPORT_DECISION_GATE:'eine Quellenprüfung braucht Ihre Entscheidung',
  IMPORT_NOT_ACTIVATED:'die Übernahme ist für diese Quelle nicht freigegeben',
  IMPORT_FORBIDDEN:'das Recht zur Übernahme fehlt',
  IMPORT_JOB_EXPIRED:'der Auftrag ist abgelaufen',
  IMPORT_SOURCE_SCHEMA_CHANGED:'der Aufbau der Access-Datei hat sich geändert',
  IMPORT_SOURCE_ROW_COUNT_MISMATCH:'die Zeilenzahl der Access-Datei ist nicht eindeutig',
  IMPORT_SOURCE_ARCHIVE_REUPLOAD_REQUIRED:'die Access-Datei muss erneut hochgeladen werden',
});
const WHERE='Details und Fortsetzen: Grabenplaner → Einstellungen → System & Backups → Datenbankimporte.';
const invalid=()=>Object.assign(new Error('Data import notification invalid'),{code:'IMPORT_NOTIFICATION_INVALID'});
const reason=code=>REASONS[code]||'technischer Fehler';
function line(result){
  if(!result||!SOURCE_KINDS.includes(result.kind)||!['completed','failed'].includes(result.outcome)
    ||result.outcome==='failed'&&!CODE.test(result.code||'')||result.outcome==='completed'&&result.code!==null)throw invalid();
  return FILE.get(result.kind)+': '+(result.outcome==='completed'?'übernommen':'nicht übernommen – '+reason(result.code)+' ('+result.code+')');
}
function dataImportNotice(event){
  if(!event||typeof event!=='object'||!BATCH.test(event.batchId||''))throw invalid();
  if(event.type==='failed'){
    if(!Array.isArray(event.remaining)||event.remaining.length>SOURCE_KINDS.length||event.remaining.some(kind=>!SOURCE_KINDS.includes(kind)))throw invalid();
    const waiting=event.code==='IMPORT_DECISION_GATE';
    return {kind:waiting?'decision':'failed',subject:waiting?'Datenbankimport braucht Ihre Entscheidung':'Datenbankimport unterbrochen',
      text:[line({kind:event.kind,outcome:'failed',code:event.code}),'',
        event.remaining.length?'Die übrigen Datenbanken werden weiter übernommen: '+event.remaining.map(kind=>FILE.get(kind)).join(', ')+'.':'',
        WHERE].filter((text,index)=>text||index===1).join('\n')};
  }
  if(event.type!=='finished'||!Array.isArray(event.results)||!event.results.length||event.results.length>SOURCE_KINDS.length
    ||new Set(event.results.map(result=>result?.kind)).size!==event.results.length)throw invalid();
  const lines=event.results.map(line),failed=event.results.filter(result=>result.outcome==='failed').length;
  return {kind:failed?'finished_with_errors':'finished',
    subject:failed?'Datenbankimport beendet – '+failed+' von '+lines.length+' nicht übernommen':'Datenbankimport abgeschlossen',
    text:[failed?'Der Datenbankimport ist beendet. Nicht alle Datenbanken konnten übernommen werden.':'Der Datenbankimport ist abgeschlossen. Alle ausgewählten Datenbanken wurden übernommen.',
      '',...lines,'',WHERE].join('\n')};
}
module.exports={dataImportNotice};
