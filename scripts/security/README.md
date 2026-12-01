# Security-Gates

Der Workflow `.github/workflows/security.yml` führt SCA, SAST, Secrets-Prüfung
und SBOM-Erzeugung für Pull Requests, `main`, manuell und täglich aus. Der stabile
Abschlussjob `security-gates` akzeptiert ausschließlich `success` aller vier
Jobs. Fehlende Werkzeuge, ungültige Ergebnisse, Parser-/Zeitlimitfehler,
ausgelassene Ziele und abgebrochene Jobs gelten nicht als bestandene Prüfung.
Die verpflichtende GitHub-Branchregel und die externe Aktivierung müssen separat
eingerichtet und an einem tatsächlichen Actions-Lauf nachgewiesen werden.

## Werkzeuge und Umfang

- SCA: OSV-Scanner 2.7.0 und `pnpm audit` 11.7.0. OSV muss sämtliche
  Paket-/Versionspaare des Lockfiles melden, einschließlich optionaler Pakete
  anderer Plattformen. Übertragen werden Paketmetadaten, keine Kennwörter.
- SAST: Semgrep 1.181.0 mit vollständig hashgebundenen Python-Abhängigkeiten.
  `install_semgrep_runtime.py` bindet die offiziellen Linux-/Windows-Wheels und
  einen reproduzierbaren Patch ausschließlich ihrer sieben Abhängigkeitsfelder
  und des zugehörigen `RECORD`. `mcp` wird auf 1.30.0, OpenTelemetry auf
  1.45.2/0.66b2 und `wcmatch` auf 11.2 angehoben. Semgrep nutzt aus `wcmatch`
  nur `glob.globmatch` mit `GLOBSTAR | DOTGLOB`. Die bisherigen Hersteller-Pins
  verhindern diese Sicherheitsupdates auch in Semgrep 1.184.0. Python-Quellen, Binärdateien,
  Einstiegspunkte und Version bleiben bytegleich. Original und Ergebnis sind
  durch feste SHA256-Werte gebunden; Metadatendrift blockiert. Die Installation
  erfolgt im eigenen Venv mit normaler Pip-Abhängigkeitsauflösung,
  `--require-hashes` und anschließendem `pip check`. `requirements.in` enthält
  exakt die reparierten Herstelleranforderungen, `requirements.txt` deren
  eingefrorenen vollständigen Graphen. Der Installer ist zusätzlich Teil der
  Compiler-Eingabeidentität. Nach dem Auflösen des Transitiven-Graphen müssen
  die beiden qualifizierten Wheel-Hashes als `semgrep==1.181.0` im Lockfile
  erhalten bleiben; der Inventarvertrag prüft dies ausdrücklich. Dadurch bleibt
  auch der Scanner selbst für Dependabot sichtbar. Kein Advisory wird ausgeblendet. Der Patch entfällt,
  sobald ein vollständig qualifizierter Herstellerstand die sicheren Pins
  selbst enthält. Die aktuelle Prüfung bestätigt ausschließlich den verwendeten
  Scanbetrieb, keinen produktiven Semgrep-MCP-Server.
  Der unveränderliche Upstream-Regelcommit steht in `tools.json`. Ausgewählt
  werden alle Security-YAMLs unter `javascript/` und `typescript/lang/security/`.
  Der gebundene Upstream-Satz enthält 169 Regeln; Lizenz: Semgrep Rules License
  des gebundenen Commits. Profilversion 3 verwendet 107 unveränderte Sprach-,
  Browser- und Bibliotheksregeln auf allen Zielen sowie 51 unveränderte
  Express-Regeln auf sämtlichen Nicht-public-Zielen einschließlich server.js.
  Die 11 AWS-Lambda-Regeln setzen Lambda-Handler/Eventquellen voraus, die GP
  nicht besitzt. Sie werden ausdrücklich als nicht anwendbar inventarisiert.
  Neue Lambda-Abhängigkeiten, erkennbare Handler/Deployments oder Express-Imports
  unter public blockieren und verlangen eine neue Profilprüfung. Diese
  konservativen Kontrollen ersetzen kein Review neuer Ausführungsumgebungen.
  Ziel sind alle eigenen JS/CJS/MJS/TS/JSX/TSX-Dateien aus dem
  Git-Dateiinventar einschließlich nicht ignorierter neuer Dateien. Tests und
  `public/vendor/` sind vom deklarierten SAST-Zielumfang ausgenommen; fremde
  Abhängigkeiten werden zusätzlich über SCA/Inventar erfasst. Das vollständige
  `server.js` ist obligatorisch, ohne Größenlimit; jede erwartete Zieldatei muss
  im Ergebnis stehen. 106 allgemeine und 49 Express-Regeln erhalten 120 Sekunden
  pro Regel/Datei. Diese Frist berücksichtigt die unter Linux beobachteten
  Zeitüberschreitungen bei `detect-non-literal-fs-filename` und `express-ssrf`
  mit der früheren 60-Sekunden-Frist. Historische Profilversionen behalten ihre
  ursprünglichen Regeln, Ziele und Fristen für die Nachweisprüfung. Die drei
  unter Linux nachweislich langsameren Regeln
  `unknown-value-with-script-tag`, `remote-property-injection` und
  `direct-response-write` laufen jeweils als unveränderte Einzeldatei in einem
  eigenen Profil mit 300 Sekunden. Dabei bleiben alle jeweiligen allgemeinen
  bzw. Backend-Ziele erhalten; kein Monolith wird ausgespart. Die Vereinigung
  aller fünf Profile entspricht exakt dem bisherigen Regelsatz. Für den Scanner
  gelten gemeinsam weiterhin 40 Minuten (ein Worker, 4096 MB-Limit); der
  Actions-Job besitzt wegen des gesonderten kalten Quellbaus ein Gesamtlimit
  von 300 Minuten; das gemeinsame Scanlimit bleibt bei 40 Minuten. Jeder Timeout/Parserfehler und
  jeder Datei-/Regelskip blockiert; alle Profilberichte bleiben getrennt
  nachvollziehbar. Upstream-Regeldateien werden bytegleich kopiert, Auswahl,
  ausgeschlossene Dateien und Targethashes in sast-profile-manifest.json
  festgehalten. Metriken und SaaS sind aus.
- Secrets: Gitleaks 8.30.1, Standardregeln, vollständige lokal vorhandene
  Git-Historie aller Refs und aktueller Git-Dateibestand. Keine pauschalen
  Ausnahmen für Tests, Dokumentation oder Historie; Inline-Allow-Kommentare und
  vorhandene globale Ignoredateien werden nicht übernommen.
- SBOM: Syft 1.54.1 erzeugt CycloneDX aus genau `package.json`,
  `pnpm-lock.yaml` und `pnpm-workspace.yaml`. Das getrennte Releaseinventar
  prüft die tatsächlich aktive Runner-Installation einschließlich nativer
  Abhängigkeiten. Quell-SBOM, Runner-Inventar, gebautes Release und Zielhost
  sind unterschiedliche Nachweise.

GitHub-Actions sind auf überprüfte vollständige Commit-SHAs festgelegt.
`upload-artifact` ist auf v7.0.2 / `cf430e030ddbb5b0abf93d22962f4752f3646cd9`
gebunden. Der offizielle Stand läuft mit Node 24 und benötigt einen Runner ab
2.327.1; der Workflow verwendet GitHub-gehostetes Ubuntu 24.04. Das ZIP-Format
bleibt mit `archive: true` ausdrücklich erhalten. Direkte Einzeldatei-Uploads,
Überschreiben bestehender Artefakte und versteckte Dateien sind deaktiviert.
Binärwerkzeuge stammen aus offiziellen GitHub-Releases; SHA256 und Dateigröße
sind gegen veröffentlichte Release-Metadaten gebunden. Eine zusätzliche
Signaturprüfung wird nicht behauptet. `requirements.txt` bindet PyPI-Wheels
einschließlich transitiver Abhängigkeiten mit Hashes; die Regeldateien werden
zusätzlich einzeln verifiziert. Änderungen erfordern erneute Prüfung gemäß
`server-tools/linux/security-release-policy.md`.

## Qualifizierter Semgrep-Kern

Der private SAST-Job baut den ursprünglichen Semgrep-1.181.0-Kern aus dem
fest gebundenen Upstream-Commit `72d3525fe7e02f486428386078f192f8c4756804`.
Die einzige Quelländerung erhöht in `Limits_semgrep.ml` das interne
Fixpoint-Zeitbudget von 0,2 auf 30 Sekunden. Der unveränderte Python-Wrapper,
Regelsatz, die fünf Zielprofile und ihre Datei-/Regel-/Speicher-/Gesamtgrenzen
bleiben erhalten. Dies ist ein gesondert qualifizierter Quellbau und keine
Behauptung, das veröffentlichte unveränderte Binärpaket zu verwenden.

`build_semgrep_source.py` prüft die Originalquellen, den begrenzten Patch,
Werkzeug-/Buildbezug und tatsächliche Diagnose-/Negativkontrollen. Erst
`prepare_source_core.py` bindet deren Rohbelege und den tatsächlich verwendeten
privaten Kern an den anschließenden vollständigen Scan. Ein erfolgreicher
Werkzeugbau allein ist keine Gate-Freigabe. Jedes Profil muss zusätzlich die
vollständigen Ziele sowie eine ausdrücklich leere Fixpoint-Abbruchliste
nachweisen; allein ein leeres übergeordnetes `errors`-Feld reicht nicht aus.
Ausgelassene Dateien, Regeln, Analysefehler und Zeitabbrüche bleiben blockierend.

## Ausnahmen

`exceptions.json` enthält ausschließlich einzeln geprüfte Treffer mit exaktem
Fingerprint, tatsächlichem Datei-/Gitblob-SHA256, Begründung, Verantwortlichkeit,
Prüfdatum und Ablaufdatum. Keine Advisory-Ausnahmen sind genehmigt. P0/P1 sind
auf höchstens 14, P2/P3 auf höchstens 30 Kalendertage begrenzt.

Die 13 am 26.11.2026 geprüften historischen Gitleaks-Fehlalarme sind in
`historicalSecretReviews` mit Prüfer, Prüfdatum und Begründung dokumentiert.
Die Einstufung gilt dauerhaft für die belegte Kombination aus Git-Commit,
Regel, Pfad, Zeilen, Spalten und vollständigem Gitblob-SHA256 sowie den
hashgebundenen Gitleaks-Eingaben. Beide Gitleaks-Scans laufen vollständig.
Der private Prüfbeleg enthält sämtliche Rohbefunde und die Zuordnung der
bestätigten historischen Fehlalarme. Änderungen am Scanner oder seiner
Regelkonfiguration erfordern eine erneute Zuordnung. Neue, abweichende
oder aktuelle Fundstellen unterliegen dem regulären Blockierverhalten.

SAST verwendet getrennt `sast-dispositions.json`. Eine Entscheidung gilt nur
für einen konkret geprüften Fehlalarm: kanonische Upstream-Regel-ID, relativer
Pfad, Anfangs- und Endposition einschließlich Spalten, daraus berechneter
Fingerprint und vollständiger Quelldatei-SHA256 müssen übereinstimmen. Die
genannten Kontextdateien (beispielsweise Encoder und Aufrufpfad) sind ebenfalls
mit ihren tatsächlichen Bytes gebunden. Begründung, Reviewer, Prüfdatum und
Ablaufdatum sind obligatorisch; dieselben 14-/30-Tage-Grenzen gelten.
Für plattformabhängige Git-Zeilenenden enthält jede Entscheidung zusätzlich
`sourceSha256Variants` und jeder Kontext `sha256Variants`: höchstens drei
eindeutige, ausdrücklich geprüfte SHA256-Werte der ursprünglichen Bytes sowie
deren reiner LF-/CRLF-Varianten. `newline_hash_variants(bytes)` erzeugt diese
Liste beim Review, ohne BOM, einzelne CR, Leerzeichen oder sonstige Inhalte zu
ändern. Der ursprüngliche Reviewhash bleibt erhalten und muss enthalten sein.
Das Gate normalisiert keine Laufzeitdatei: Der tatsächliche Rohhash muss in der
expliziten Liste stehen und beim Treffer exakt dem Scanner-Quellhash entsprechen.
Variantenlisten sind Teil der unabhängig zu prüfenden Entscheidung; beliebige
zusätzliche Inhaltsvarianten sind nicht zulässig.
Veraltete, doppelte, nicht zuordenbare oder unvollständige Entscheidungen
scheitern geschlossen. Nicht geprüfte und echte Befunde bleiben blockierend.
Eine Entscheidung kann niemals Parserfehler, Zeitlimits oder fehlende
Dateiabdeckung aufheben. Die technische Prüfung vom 26.11.2026 bestätigt
byteidentische Quellen und Kontextdateien anhand des erfolgreichen Linux-Laufs
43715794752. Die 13 verschobenen Treffer und der geänderte Lockdatei-Kontext
wurden anhand ihrer jeweiligen Quelldifferenzen erneut geprüft. Die
Entscheidungen sind bis 26.12.2026 befristet. Der aktuelle Linux-Vollscan muss
die Treffermenge bestätigen. Neue Treffer erfordern eine eigene Prüfung.

Die Regel-ID wird gegen die vollständige ID-Liste des hashgeprüften
Upstream-Profils aufgelöst, unabhängig von temporären Scannerpfaden. Der
zusätzliche `legacyFingerprint` dient ausschließlich dem Vergleich mit älteren
Berichten ohne Spaltenbindung und wird nicht zur Freigabe verwendet.

Die gesonderte `patch-policy.json` bindet die vorhandene CJS-Kompatibilitätsanpassung
von `brace-expansion@5.0.12`. Sie ignoriert keine Schwachstelle. Patch, vollständige
Workspace-/Lock-Patchliste und installierte Bytes werden geprüft. Der frühere
Hersteller-Sicherheitsbackport für `@azure/msal-node@5.4.0` (GHSA-xcx6-jx8p-x3h5) ist
entfernt: `tedious` löst über `@azure/identity@4.14.1` jetzt `@azure/msal-node@7.2.3`
mit der Herstellerkorrektur auf. `securityBackports` ist deshalb leer; die 14
CJS-/ESM-Regressionsfälle laufen weiter gegen das installierte Upstream-Paket. Der
Registrierungsvertrag bleibt für genau diese historische Identität fail-closed und wird
über `fixtures/msal-backport-registration.json` getestet. Der OSV-Rohbefund
bleibt erhalten; nur exakt nachweislich reparierter Code würde als
`remediated_by_verified_patch` ausgewiesen. Neue Advisories, unvollständige Belege
und Registry-Meldungen bleiben blockierend. `advisoryExceptions` bleibt leer.
Alle Registrierungen laufen nach höchstens 30 Tagen ab.

Für GHSA-g3hv-75wg-m249 sowie GHSA-cf2h-pxjq-68xw, GHSA-hqmv-qgp3-jx75 und
GHSA-c859-jr93-m5j4 verwendet der gesamte aktuelle ExcelJS-Abhängigkeitsgraph
`minimatch@11.0.8`. Diese Version weist `**/..`-Vervielfachung oberhalb von
`braceExpandMax` mit einem `RangeError` ab, statt die Mustermenge stillschweigend
zu kürzen; die begrenzte Optimierungsregression prüft genau dieses Verhalten. Der alte `glob@7.2.3`-Aufrufer benötigt dazu einen auf sechs
Zeilen begrenzten Adapter: `Matcher.pattern` und `Matcher.test()` ersetzen die
frühere RegExp-interne Darstellung in beiden Dateisuchern. Die Prüfung bindet
Originaltarball-SRI, Patch, beide Dateien, vollständigen Paketbaum, Lizenz und
Regressionstest an exakte Prüfsummen; eine abweichende Matcher-Version wird
abgewiesen. Die Sicherheitskorrektur und ihre Grenzen stammen unverändert aus
minimatch; der Adapter unterdrückt keinen Befund. Positive und negative Tests
decken alle vier ExcelJS-Pfade, Dateiauswahl, ZIP, beide Excel-Schreibweisen,
Importgrenzen sowie die begrenzte Optimierungsregression ab. Sie laufen auch im
Linux-Job mit der minimal unterstützten Node-Version 22.13.0.

`minimatch@11.0.8` und dessen Abhängigkeit
`@isaacs/nonrecursive-glob-match@1.1.0` liefern jeweils `LICENSE.md` mit
`BlueOak-1.0.0`; diese Lizenzdateien bleiben im installierten Paket erhalten.
`glob@7.2.3` behält seine unveränderte ISC-Lizenzdatei. Der vollständige SBOM-Lauf
erfasst die tatsächlich eingefrorenen Versionen; der Lizenznachweis erfolgt
separat über die Metadaten und Lizenzdateien der integritätsgeprüften
Herstellerarchive, da der Lockfile-Katalog keine Lizenzfelder liefert.

## Lokale Ausführung und Ergebnisse

Nach dem eingefrorenen Produktionsinstallationsschritt des Workflows:

```text
python scripts/security/install_tools.py --tool osv-scanner --directory <tools>
python scripts/security/gates.py sca --root . --tools <tools> --output <new-output>
python -m unittest discover -s scripts/security -p "test_*.py" -v
node --test test/security-ci-patch-policy.test.js
```

Für `sast`, `secrets` und `sbom` entsprechend die im Workflow dokumentierten
Werkzeuge installieren. Ausgabeverzeichnisse müssen für Scanner-Staging und
Publikation neu sein. Exitcodes: 0 bestanden, 1 blockierende Befunde,
2 Werkzeug-/Vollständigkeitsfehler. Ein Scannerfund ist vor der individuellen
Bewertung weder automatisch ein Exploit noch automatisch ein Fehlalarm.

Roh-JSON und stdout/stderr werden niemals im Klartext veröffentlicht.
`publish_artifacts.py` erzeugt separat ausschließlich ausgewählte Zähler,
Status und Hashes sowie ein minimiertes CycloneDX mit Bibliotheksidentitäten.
Keine Quellauszüge, beliebigen Fehlermeldungen, Befehlszeilen, Secret-Werte,
Dateipfade oder SBOM-Properties gelangen in diese öffentlichen Artefakte.
Zusätzlich versiegelt `seal-evidence.cjs` die direkten JSON-Prüfbelege samt
Scanner-Version für die private Nachprüfung. AES-256-GCM authentifiziert den
Inhalt; ein zufälliger Einmalschlüssel wird mit RSA-OAEP/SHA-256 für den
öffentlichen Empfängerschlüssel in `.github/security-evidence-public-key.pem`
verschlüsselt. Der private Schlüssel verbleibt außerhalb des Repositorys bei
der Sicherheitsverantwortung. Das Archiv enthält weder Quellbäume noch
Umgebungsvariablen oder installierte Pakete. Änderungen am Empfängerschlüssel
benötigen eine unabhängige Prüfung.

`prepare_upload.py` prüft vor jedem Upload den vollständigen erlaubten Dateisatz,
den Hash des privaten Scannerbelegs, die SBOM-Bindung und den Empfänger sowie
die Struktur des verschlüsselten Umschlags. Fehlende/zusätzliche Dateien,
symbolische Links, ungültige Laufidentitäten und inkonsistente Zusammenfassungen
blockieren den Upload. Diese Strukturprüfung behauptet keine Entschlüsselung;
RSA-/GCM-Authentifizierung und Wiederherstellung der exakten Dateibytes sind
gesondert positiv und negativ getestet.

Der neue `upload-manifest.json` enthält ausschließlich Gate, Commit, Laufnummer,
Versuch, 14 Tage Aufbewahrung, Empfängerhash und Größe/SHA256 der ausgewählten
Dateien. Der ZIP-Digest der Action ist ein anderer Hash als diese Dateihashes.
Der Uploadschritt muss eine gültige Artefakt-ID und einen SHA256-ZIP-Digest
zurückgeben; fehlende/ungültige Werte lassen den Job scheitern. Ein Nachweis der
GitHub-Upload-/Downloadstrecke muss aus einem tatsächlichen Actions-Lauf samt
heruntergeladenem ZIP kommen; lokale Vertragstests ersetzen ihn nicht.

Nur die ausdrücklich benannten bereinigten Dateien, der verschlüsselte
Detailbeleg und das Uploadmanifest werden 14 Tage als Actions-Artefakte
aufbewahrt. Dauerhaft benötigte
Belege sind rechtzeitig privat abzurufen, zu entschlüsseln und anhand der
Dateihashes, ZIP-Digests und des Lauf-Commits zu verifizieren. Verlust des privaten
Schlüssels bedeutet Verlust der Entschlüsselungsmöglichkeit. Fehlgeschlagene
Scans oder eine fehlgeschlagene Versiegelung bleiben blockierend.

Eine technische Kontinuitätsprüfung der bestehenden Ausnahmen verlängert keine
Frist und ist keine unabhängige menschliche Freigabe. Der tatsächliche Vollscan
muss die Treffer weiterhin einzeln den unveränderten, quellgebundenen
Entscheidungen zuordnen. Fristablauf und Inhaltsdrift bleiben blockierend.
