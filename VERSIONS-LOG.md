# Versionsstatus

## v0.92.113 Beta · Quellstand

Diese Version bereitet den neuen Datenimport vor. Sie legt die Tabellen an, in denen Quelldateien künftig direkt gespeichert werden: eine Tabelle je Access-Tabelle, geschrieben werden nur neue, geänderte und weggefallene Zeilen. Der neue Import ist noch ausgeschaltet. Dateien laufen weiter über den bisherigen Weg, auch die Dauer bleibt vorerst gleich.

Artikel, Bestellungen, Bestände, Belege und Auswertungen können bereits beide Speicher lesen. Solange der neue Import aus ist, zeigen sie dieselben Daten wie bisher.

Für den Betrieb: Der Deploy ändert den Datenbankaufbau und braucht die vollständige Sicherungsprüfung (`--verification full`). Eine automatische Rückkehr auf v0.92.112 ist danach nicht mehr möglich. Vor dem Einschalten muss die Datenbank auf einem verschlüsselten Bereich liegen.

Enthält den bisherigen Quellstand v0.92.112 Beta.

Die EAN ist jetzt die Hauptnummer der Artikel, die frühere Artikelnummer steht klein daneben. Der Import erkennt umnummerierte Artikel wieder, damit Notizen, eigene Bilder, Leihvorgänge und Bestände beim selben Artikel bleiben. Die Suche findet EAN, frühere Nummer und Endziffern. Die Leihe nimmt EANs an und fragt nach, wenn sechs Ziffern zu mehreren Artikeln passen.

Gebrauchtware und Gelegenheiten sind gekennzeichnet: neben der Artikelnummer, auf Belegzeilen und in den Sortimentsnamen der Auswertungen. Belegsuche und Artikelauswertung können danach filtern. Sichtbar wird das nach dem nächsten Import von Trade-Daten und Kassen-Umsätzen.

Der Datenimport übernimmt mehrere Dateien auf einmal in der richtigen Reihenfolge und verständigt auf Wunsch per E-Mail bei Abschluss, Fehler oder nötiger Entscheidung. Dafür muss das Ereignis `data_import` am Server freigegeben sein. Folgeimporte schreiben nur noch geänderte Zeilen. Zusätzliche Tabellen und Spalten der Quelldatei werden gemeldet, statt die Datei abzulehnen.

Erneutes Öffnen geht schneller: Der Browser behält Skripte und Formatvorlagen, bis sich eine Datei wirklich ändert.

Die 3D-Ansicht nimmt Firmen- und Filialnamen aus den Einstellungen, der Kontakt in der Seitenleiste kommt aus dem Branding. Neue Filialen starten ohne Bestell-Empfänger, außer sie sind am Server hinterlegt. Bestehende Empfänger bleiben.

Abhängigkeiten mit bekannten Sicherheitslücken sind aktualisiert (tedious 20.4.4, domutils 4.1.2, semver 7.8.6).

Enthält den bisherigen Quellstand v0.92.111 Beta.

Die nächtliche Serversicherung hat mehr Zeit und läuft schneller: Die Zeitlimits für Sicherung, Wartungsfenster und Wiederanlauf sind erhöht, und die Datenbanksicherung wird mit zstd statt gzip komprimiert. Bisher konnte die Sicherung bei großem Datenbestand am 22-Minuten-Limit abbrechen.

Ein seltener Fehler beim Speichern ist behoben: Der Server las die Rechte und Bereiche einer Sitzung in wechselnder Reihenfolge und hielt eine unveränderte Berechtigung dann gelegentlich für geändert.

Enthält den bisherigen Quellstand v0.92.110 Beta.

Das Rechtemanagement in den Einstellungen zeigt seine Bereiche als normale Karten statt als verstreute Fenster. Alle Einstellungen haben einheitliche Schriftgrößen und Abstände; die Kopfzeile mit „Einstellungen speichern“ läuft beim Scrollen mit.

Die WebGL-Ansicht der Filiale 18 zeigt die Außenfassade nach aktuellen Fotos, mit dem Eingang weiter links. Der Innenraum ist um DJI-Bereich, Vitrinen, Stativwand, Fotowelt, WC-Block und Kellerabgang ergänzt. Tab öffnet einen Grundriss. Mit E lassen sich Türen bedienen sowie Kundenstopper und Plotter verschieben.

Abhängigkeiten sind aktualisiert: bekannte Sicherheitslücken in den Archivpaketen von ExcelJS sind behoben (minimatch 11.0.10, glob 14.0.7, unzipper 0.12.5), dazu pdfkit 0.21.0, nodemailer 10.6.3 und mdb-reader 3.2.2.

Enthält den bisherigen Quellstand v0.92.109 Beta.

Die Liste der Google-Drive-Sicherungen in der Administration liest das Sicherungsarchiv, ohne es zu sperren. Bricht die Liste bei langsamer Verbindung ab, bleibt keine Sperre mehr zurück, die die nächtliche Archivprüfung blockiert.

Der nächtliche Wiederherstellungstest legt sein Testkonto immer mit einem Passwort an, das die Passwortregeln erfüllt. Bisher scheiterte etwa jeder vierte Lauf daran.

Enthält den bisherigen Quellstand v0.92.108 Beta.

Die WebGL-Ansicht der Filiale 18 zeigt in der Draufsicht die ganze Filiale mit ausgeblendetem Dach. Gebäude, abgesenkter Shop, Zufahrten, Servicestraße, Grünstreifen und der Parkplatz mit Fahrzeugen folgen dem Luftbild. Fassade und nach außen öffnender Personaleingang entsprechen den Referenzbildern. Die Bildschirmtasten zum Gehen entfallen; gegangen wird mit WASD oder den Pfeiltasten.

Abhängigkeiten mit bekannten Sicherheitslücken sind aktualisiert (minimatch 11.0.8, @azure/msal-node 7.2.3).

Enthält den bisherigen Quellstand v0.92.107 Beta.

Im grafischen Dienstplan lassen sich Dienste an den Kanten verlängern und kürzen sowie in der Mitte verschieben. Das Verschieben in eine andere Tages­spalte behält die Person und die Dauer bei.

Filialkonten zeigen die Dauer einer Sperre nach fünf falschen Passworteingaben an. Nach 30 Minuten ist die Anmeldung wieder möglich. Ein Rücksetzlink kann an die hinterlegte Adresse gesendet werden.

Die Recovery-Statusanzeige übernimmt den ursprünglichen Nachttermin beim Deploy. Enthält den bisherigen Quellstand v0.92.106 Beta.

Dienstplan, Urlaubsplanung, Filialbestellungen und Standortpflege können je Filiale freigegeben werden. Branding und mobile Standortübersicht nutzen die verfügbare Breite.

Neue Passwörter benötigen mindestens acht Zeichen, eine Ziffer und ein Sonderzeichen. Die Prüfung gegen häufige und kompromittierte Passwörter berücksichtigt auch kürzere Kennwörter.

Enthält den bisherigen Quellstand v0.92.105 Beta.

Kassenbelege verlinken die Gerätehistorie. Abgeschlossene Datenbankimporte bieten Berichte als HTML, Markdown und PDF.
Der filialbezogene Artikelbericht prüft die Artikelzuordnung zum Berichtszeitraum.
Core Plus kann seinen Wiederherstellungsnachweis eigenständig aus Google Drive führen.

Enthält den bisherigen Quellstand v0.92.104 Beta:

Die Filiale 18 lässt sich mit Filialplan, Ich-Perspektive und zwei Canon PRO-2000 in WebGL erkunden.

Die Wochenmatrix rückt die Teamsitzung bei Platzmangel neben die Bemerkungen, damit sechs oder sieben Mitarbeiter auf eine Seite passen können.

Kassenbelege und Verkaufsansichten übernehmen vorhandene Quell-Uhrzeiten. Der Beleg zeigt geprüfte Steuerbeträge, Kameranummer, Journal-Zusatztext und Verkäufer je Position unter den bestehenden Zugriffsrechten.

Der Trade-Import fängt vorübergehende Fehler bei der Statusabfrage ab. Die Freigabe historischer Bestände verwendet den geprüften Fremdschlüssel für die Referenzprüfung.

Enthält den bisherigen Quellstand v0.92.103 Beta:

Updates können GP Core und eigene Inhalte mit einem kleineren Sicherungspunkt prüfen. Die vollständige Sales-Sicherung und nächtliche Recovery Assurance bleiben unabhängig davon erhalten.

Die Einstellungen bieten manuelle vollständige Google-Drive-Sicherungen, eine bestätigte Sicherungsliste und das geschützte Löschen älterer manueller Sicherungspunkte.

Eigene Artikelbilder, manuelle Änderungen und erforderliche GP-Identitäten bleiben im kleineren Sicherungspunkt enthalten. Rekonstruierbare Access-Importdaten werden bei Bedarf aus aktuellen Exporten aufgebaut.

Enthält den bisherigen Quellstand v0.92.102 Beta:

Importkorrekturen fuer die unabhaengige Pruefung bekannter ARTIKEL_FILIALEN-Zaehlerabweichungen und den Umgang mit optionalen Zweit-EANs.
Die gepruefte Compilerwiederverwendung vermeidet einen unnoetigen Neubau; aktuelle Qualifikation und vollstaendige Sicherheitsscans bleiben erforderlich.

Enthaelt den bisherigen Quellstand v0.92.101 Beta:

Geprüfte Kassenstatistiken bleiben bei offenen Quellbelegen mit deutlich gekennzeichneten Teilvergleichen nutzbar.
Bestätigte Kassenregeln bleiben bei Wiederimporten stabil; Berichts-PDFs weisen die betroffenen Fälle aus.
Die Rückbestätigung derselben Cloud-Sicherung erhält begrenzte Wiederholungen und private Fehlernachweise.

Berichte und Vorlagen erhalten eine kompakte Ordnerverwaltung sowie konfigurierbare Diagramm- und Artikel-PDFs.
Der standortbezogene Samstagszuschlag gilt ausschließlich für eingeteilte Samstagszeiten ab 13 Uhr und verändert keine tatsächliche Zeiterfassung.

Enthält den produktiven Stand v0.92.99 Beta:

Artikel-Lesemodule werden beim Anwendungsstart geladen. Bei ausdrücklich firmenweiter Berechtigung einschließlich nicht zugeordneter Filialen entfallen redundante Filialzuordnungen in der ersten Bestandsansicht.
Aktuelle Rechte, authentifizierte Quelldaten und Vollständigkeitsnachweise bleiben verpflichtend; eingeschränkte Konten verwenden weiterhin die geprüfte Filialzuordnung.

Enthält die Katalog- und Bestellansicht-Korrekturen aus v0.92.98 Beta:

Artikel zeigen Bestand und berechtigte Bestellmengen, bevor historische Bestellzuordnungen auf Wunsch geladen werden.
Die Katalogübertragung von Access-Dezimalpreisen verwendet ausdrücklich zwölf Nachkommastellen; Quelldaten und Qualitätsprüfungen bleiben erhalten.
Frühere wegen dieser Preisübertragung zurückgestellte Katalogeinträge können über die normale Übernahme erneut geprüft werden.
Gemessene Laufzeiten, Linux-/PostgreSQL-Prüfungen und Auslieferung werden getrennt im Betriebsnachweis bestätigt.

Enthält die Reparaturen aus v0.92.97 Beta:

Begrenzte Bestandsfreigabe beim Trade-Import und beschleunigte Aktualisierung historischer Revisionen.
Vollständigkeits-, Rechte- und Rücknahmeprüfungen bleiben erhalten.
Große Linux-/PostgreSQL-Regression mit der tatsächlichen Zeitgrenze der Anwendung als CI-Voraussetzung.
Auslieferung und gemessene Importlaufzeit werden getrennt im Betriebsnachweis bestätigt.

Ebenfalls im aktuellen Quellstand enthalten:

Beschleunigte Artikelaufrufe und SQL-Statusaktualisierungen bei Datenübernahmen.
Problematische Importzeilen mit Artikelangaben bereits vor der Übernahme sichtbar.
Mobiler WhatsApp-Kontakt für Emma und vereinfachte Navigation im Mitarbeiterportal.
Aktualisierte Sicherheitsbewertungen und vollständige Linux-/PostgreSQL-Prüfungen als Auslieferungsvoraussetzung.

Der installierte Serverstand wird im GP angezeigt.

Der gestufte Übergang verwendet v0.92.94 als Kompatibilitätsstand.
v0.92.95 setzt das anschließend aktivierte Passkey-Schema voraus.

## v0.92.72 Beta · GitHub-Serverrelease

Artikelwerkzeuge, Logistik und gestaltbare Preisschilder.
[Serverrelease](https://github.com/christianseiwaldat-collab/Grabenplaner/releases/tag/v0.92.72-beta)

## v0.87.0-beta.legacy.1 · Legacy

Eingefrorener Windows-Portable-/LAN-Endstand.
[Legacy-Release](https://github.com/christianseiwaldat-collab/Grabenplaner/releases/tag/v0.87.0-beta.legacy.1)

Interne Entwicklungsberichte und Auslieferungsnachweise werden getrennt lokal geführt.
