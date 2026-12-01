# Merge 0.92.106/107 in `main`: offene Punkte

Stand 30.11.2026. `release/gp-v092107-20261128` (enthält 0.92.105 und 0.92.106)
wurde in `main` zusammengeführt. `main` war nach dem Release-Branch auf reine
PostgreSQL-Tests umgestellt worden (PR #119/#120/#121). Bei Testkonflikten gilt
daher der PostgreSQL-only-Stand von `main`.

## 1. Release-Tests, die noch auf PostgreSQL portiert werden müssen

Diese Tests hat das Release in den SQLite-Fixtures ergänzt, die `main` gelöscht hat.
Sie sind im Merge nicht enthalten. Den Originalstand liefert
`git show caee53fa:<datei>`.

| Datei (Release-Stand `caee53fa`) | Fehlende Tests |
|---|---|
| `test/cash-publication-integration.test.js` | Belegzeit, Gerätesuche und geprüfte Steuer über Publikation, warmen Cache und eingeschränkte Verkäufer; Gerätehistorie nur bei genauer Artikel- und Geräteposition; Kassenabschluss folgt dauerhaften Publikationen und ist nur für den importierenden Eigentümer sichtbar |
| `test/data-import-runtime.test.js` | Import-Abschluss behält die vorherige erfolgreich angewendete Quelle und dauerhafte Phasenzeiten; Recovery-Nachweis-Metadaten bleiben in Quellansicht, Übersicht und Historie privat |
| `test/data-import-foundation.test.js` | TradeFoto-Registry mit fünf freigegebenen Fingerprints und einem ausstehenden v2-Nachweis; ausstehender Nachweis braucht eine eigene Quittung |
| `test/sales-article-import-batch-read.test.js` | Batch-Insert der Artikelpreise (`INSERT_ARTICLE_PRICES`, höchstens 200 Zeilen) |
| `test/trade-movements.test.js` | Uhrzeit (`WEDatum`) und `date_only`-Status bei Warenbewegungen |
| `test/trade-customer-history.test.js` | Reparaturen und Gerätehistorie (Datei entfernt, Fixture `trade-insights-sqlite` existiert nicht mehr) |
| `test/postgresql-access-owned-state.test.js` | Export und Import des Access-Owned-State (lief mit `node:sqlite` im Speicher; entfernt, ebenso aus CI und Audit) |
| `test/postgresql-access-source-replay.test.js` | Echte Engine spielt generische Kassenhistorien ohne Änderung der Core-Registry ein; gewöhnlicher Trade-Replay mit GP-Ankern und gehaltener AF-Publikation; abweichender AF-Kopf ohne letzte Bestandspublikation (alle drei öffneten `openSqliteApplicationPersistence(':memory:')` und schlugen unter `--no-experimental-sqlite` in CI fehl; entfernt, die übrigen 8 Tests der Datei bleiben) |
| `test/postgresql-cash-rehydration.test.js` | Gesamte Datei (5 Tests zur Cash-Recovery, offen über `openSqliteApplicationPersistence`; entfernt nach CI-Lauf auf `27a0283a`) |
| `test/staffing-reservations.test.js` | Gesamte Datei (3 Tests: Emma-Grant/Topologie, stündliche Reservierung, überlappende Reservierungen) |
| `test/data-import-af-server-composition.test.js` | Gesamte Datei (Server-Runtime behält die Verifier-Policy der Node-Asset-Factory) |
| `test/data-import-ready-plan-validation.test.js` | Gesamte Datei (schneidet die gelöschte SQLite-Fixture aus `data-import-foundation.test.js` heraus) |
| `test/data-import-known-af-proof.test.js` | 5 Tests ab „SQLite dynamic new-hash proof…“ (die ersten 3 Tests bleiben) |
| `test/trade-supplier-invoices.test.js` | Quell-Zeitstempel der Lieferantenrechnungen ohne UTC-Verschiebung (nutzte die gelöschte `fixture`) |
| `test-support/postgresql-deploy-owned-application.cjs` | Native Owned-HTTP-Hilfe (brauchte das gelöschte `sqlite-source.js`; entfernt) |

## 2. SAST-Freigaben (erledigt am 01.12.2026)

`scripts/security/sast-dispositions.json` wurde nach Hashes zusammengeführt (3074 gültige
Einträge). Der SAST-Lauf auf `cb04070b` meldete 22 offene Fundstellen in
`scripts/audit-persistence-coupling.js` (11), `public/trade-movements.js` (7),
`public/trade-article-history.js` (2) und `public/trade-supplier-invoices.js` (2).
Alle sind byte-gleich mit früher geprüften Stellen und wurden mit Freigabe des
Repository-Eigentümers neu gebunden. Gültig sind sie bis 31.12.2026.
Die Begründungen der `trade-*`-Stellen nennen Zeitstempel-Regressionstests aus Abschnitt 1.
Diese kommen mit dem Portierungs-Branch zurück.
Mit dem Portierungs-Branch (PR #123) wurden 20 dieser Freigaben erneut gebunden: 11 im
Audit-Skript (5 neue Listeneinträge verschieben die Zeilen), 9 in `public/trade-*.js` (die
gebundenen Testdateien enthalten wieder die Zeitstempel-Tests). Der Code der Fundstellen ist
unverändert; Freigabe des Repository-Eigentümers am 01.12.2026, gültig bis 31.12.2026.

Der Empfängerschlüssel für die verschlüsselten Sicherheitsbelege wurde am 30.11.2026
erneuert, weil der alte private Schlüssel nicht mehr vorhanden war.

## 3. Sonstige Anpassungen im Merge

- Offsite: Installer und Modul-Fingerprint (`e81f2c77…`) haben den Release-Stand, also das, was live läuft. Die Offsite-Tests wurden entsprechend aus dem Release übernommen.
- Codespaces: Die Doku hat den `main`-Stand (ohne Demo-Runner); der Devcontainer heißt `Grabenplaner v0.92.107 Codespaces`.
- `test/v087-database-coupling-inventory.test.js`: `productionIndirectFiles` ist Baseline + 27, weil `test/deploy-startup.test.js` mit den SQLite-Suites entfernt wurde.
