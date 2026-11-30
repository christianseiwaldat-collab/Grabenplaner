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
| `test-support/postgresql-deploy-owned-application.cjs` | Native Owned-HTTP-Hilfe (brauchte das gelöschte `sqlite-source.js`; entfernt) |

## 2. SAST-Freigaben, die neu geprüft werden müssen

`scripts/security/sast-dispositions.json` wurde nach Hashes zusammengeführt. Übernommen
wurden nur Freigaben, deren Quell- und Kontextdateien zum gemergten Stand passen
(3074 Einträge). Für die folgenden Dateien stimmen die Hashes nicht mehr. Ihre
Fundstellen meldet der nächste SAST-Lauf als offen:

- `scripts/audit-persistence-coupling.js`: 22 Freigaben (Datei auf beiden Seiten geändert)
- `public/trade-movements.js`: 7 (Kontext `test/trade-movements.test.js`)
- `public/trade-article-history.js`: 2 (Kontext `test/tradefoto-history.test.js`)
- `public/trade-supplier-invoices.js`: 2 (Kontext `test/trade-supplier-invoices.test.js`)
- `lib/persistence/postgresql/transfer/history.js`: 2 (Release-Freigaben; die Datei hat den `main`-Stand)

## 3. Sonstige Anpassungen im Merge

- Offsite: Installer und Modul-Fingerprint (`e81f2c77…`) haben den Release-Stand, also das, was live läuft. Die Offsite-Tests wurden entsprechend aus dem Release übernommen.
- Codespaces: Die Doku hat den `main`-Stand (ohne Demo-Runner); der Devcontainer heißt `Grabenplaner v0.92.107 Codespaces`.
- `test/v087-database-coupling-inventory.test.js`: `productionIndirectFiles` ist Baseline + 27, weil `test/deploy-startup.test.js` mit den SQLite-Suites entfernt wurde.
