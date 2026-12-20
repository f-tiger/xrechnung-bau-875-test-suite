# xrechnung-bau – GAEB X86 → XRechnung 875/877 (Bau-Abschlags- und Schlussrechnung)

Deterministischer Konverter und Test-Suite für **Bau-Rechnungen als XRechnung 3.0 (UBL)**:

- Liest das beauftragte Leistungsverzeichnis als **GAEB DA XML 3.x** (X84 Angebot / X86 Auftrag).
- Rechnet **kumulierte Leistungsstände** je Ordnungszahl (OZ) ab.
- Erzeugt **875 Abschlagsrechnung**, **876 Teilschlussrechnung** und **877 Schlussrechnung** mit:
  - Abzug vereinnahmter Teilentgelte über **BT-113** und Vorrechnungs-Referenzen **BG-3**,
  - Sicherheitseinbehalt,
  - **§ 13b UStG** (Kategorie AE),
  - CSV-Anlagen (BG-24).
- Alle Beispielrechnungen werden in CI mit dem **offiziellen KoSIT-Validator** geprüft.

> **Alle Beispieldaten sind frei erfunden** (Firmen, Adressen, USt-IdNr., IBAN-Testwert, Beträge). Die Leitweg-ID `04011000-1234512345-06` ist ein Testwert.
>
> **Keine Steuer- oder Rechtsberatung.** Ob eine Rechnung umsatzsteuerlich korrekt ist, hängt vom Einzelfall und vom Vertrag ab (VOB/B, BGB). Prüfen Sie die Ausgabe mit Ihrer Steuerberatung.

## Validierungsstand

Geprüft am 2026-12-20 mit KoSIT Validator 1.6.3 und der Konfiguration XRechnung 3.0.2 (Release 2026-08-31). Das Ergebnis ist reproduzierbar mit `npm run validate`.

Gemeinsame Spalten für alle fünf Beispiele: Positionen = Anzahl Rechnungszeilen, alle Beträge in EUR, Ergebnis jeweils **ACCEPTABLE, 0 Fehler, 0 Warnungen**.

| Beispiel | Art | Modus | USt | Pos. | Netto Positionen | Nachlass (Einbehalt) | USt | Brutto | BT-113 vorausbezahlt | BT-115 Zahlbetrag |
|---|---|---|---|---|---|---|---|---|---|---|
| `01-875-abschlag-1` | 875 | kumuliert | S 19 % | 5 | 18.436,20 | 921,81 | 3.327,73 | 20.842,12 | 0,00 | 20.842,12 |
| `02-875-abschlag-2` | 875 | kumuliert | S 19 % | 8 | 42.197,45 | 2.109,87 | 7.616,64 | 47.704,22 | 20.842,12 | 26.862,10 |
| `03-877-schlussrechnung` | 877 | kumuliert | S 19 % | 9 | 66.565,55 | – | 12.647,45 | 79.213,00 | 47.704,22 | 31.508,78 |
| `04-875-paragraph-13b` | 875 | kumuliert | AE 0 % | 2 | 7.042,00 | 352,10 | 0,00 | 6.689,90 | 0,00 | 6.689,90 |
| `05-877-restrechnung-increment` | 877 | nur Zuwachs | S 19 % | 3 | 23.588,10 | – | 4.481,74 | 28.069,84 | 0,00 | 28.069,84 |

- Eingabe: [`samples/gaeb/beispiel-rohbau.x86`](samples/gaeb/beispiel-rohbau.x86)
- Abrechnungsaufträge: [`samples/jobs/`](samples/jobs/)
- Ausgaben: [`samples/xrechnung/`](samples/xrechnung/)

## Schnellstart

```bash
npm ci
node cli/gaeb2xrechnung.mjs samples/gaeb/beispiel-rohbau.x86 samples/jobs/02-875-abschlag-2.json -o rechnung.xml
npm test           # Unit-Tests (node:test)
npm run validate   # lädt KoSIT-Validator + XRechnung-Konfiguration (Java 11+) und prüft samples/xrechnung/*.xml
```

Als Bibliothek (Node ≥ 20, Browser, Cloudflare Workers – keine Node-spezifischen APIs im Kern):

```js
import { gaebToXRechnung } from 'xrechnung-bau';
const { xml, model, boq } = gaebToXRechnung(gaebXmlText, job);
```

## Abrechnungslogik

### Kumuliert (`"mode": "cumulative"`, Standard)

Die Rechnung zeigt den **gesamten Leistungsstand**, also die kumulierte Menge × EP je OZ.

- Der Sicherheitseinbehalt wird bei 875/876 als Nachlass auf Belegebene (BG-20) abgezogen, wenn `retention.mode = "allowance"`.
- Die USt wird auf den kumulierten Stand berechnet (BT-110).
- Bereits **vereinnahmte** Abschlagszahlungen werden **brutto** in BT-113 abgezogen:

  BT-115 = BT-112 − BT-113 (Regel BR-CO-16).

Weil BT-113 nur einen Bruttobetrag kennt, weist das Werkzeug die abgezogenen Teilentgelte zusätzlich aus:

- **Entgelt und USt je Vorrechnung** im Freitext BT-22,
- eine maschinenlesbare Anlage `Abzug-Teilentgelte.csv` (BG-24),
- die Vorrechnungen als BG-3 (BT-25/BT-26).

### Nur Zuwachs / Restrechnung (`"mode": "increment"`)

Die Rechnung enthält nur das **Mengen-Delta** seit der Vorrechnung (`previousCumulative`). BT-113 wird nicht verwendet; die Vorrechnungen werden nur referenziert.

- Voraussetzung: Die Vorrechnungen haben den Leistungsstand **ohne** Einbehalt-Nachlass berechnet.
- Der Einbehalt ist in diesem Modus nur als Zahlungshinweis möglich.

### Sicherheitseinbehalt

| Rechnung | Behandlung im Werkzeug | Begründung (Kurzfassung) |
|---|---|---|
| 875/876 Abschlag | wahlweise Nachlass BG-20 (mindert Entgelt und USt) oder Hinweis | Bei Anzahlungen entsteht die USt mit Vereinnahmung (§ 13 Abs. 1 Nr. 1 Buchst. a S. 4 UStG). |
| 877 Schluss | **immer** nur Zahlungshinweis (BT-22) | Das Entgelt der Gesamtleistung wird durch den Einbehalt nicht gemindert; er betrifft nur die Zahlung. |

### § 13b UStG

Für Bauleistungen an Bauleistende (`"vat": {"mode": "reverse-charge"}`):

- Kategorie **AE**, 0 %,
- BT-120 Befreiungsgrund und BT-121 `vatex-eu-ae`,
- USt-IdNr. von Verkäufer **und** Käufer sind Pflicht.

### Pflichtfelder XRechnung, die das Werkzeug erzwingt

| Feld | Bedeutung |
|---|---|
| BT-10 | Käuferreferenz bzw. Leitweg-ID (BR-DE-15) |
| BT-34 / BT-49 | Elektronische Adressen von Verkäufer und Käufer |
| BG-6 | Verkäufer-Kontakt (BR-DE-2) |
| BT-84 | IBAN |
| BG-14 | Leistungszeitraum |

## Empirische Befunde (KoSIT 1.6.3 / XRechnung 3.0.2, 2026-12-20)

| Anhang (BG-24) `mimeCode` | Standard-XRechnung | Hinweis |
|---|---|---|
| `text/csv` | ✅ akzeptiert | Wird für die Anlagen verwendet. |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (xlsx) | ✅ akzeptiert | |
| `application/vnd.oasis.opendocument.spreadsheet` (ods) | ✅ akzeptiert | |
| `application/xml`, `text/xml` (z. B. GAEB X89B) | ❌ BR-CL-24 | Eine GAEB-Rechnungsdatei lässt sich nicht als XML-Anhang einbetten. |
| `application/zip` | ❌ BR-CL-24 | |
| `application/xml` im XRechnung-**Extension**-Profil | ⚠️ Gesamturteil „accept“, aber BR-CL-24 meldet weiter einen Fehler | Für reine EN-16931-Empfänger ungeeignet; nicht empfohlen. |

## Nicht unterstützt (bewusst)

- GAEB 90 / GAEB 2000 (ASCII D8x/P8x). Bitte als GAEB DA XML exportieren.
- Mehrere USt-Sätze in einer Rechnung, LV-Nachlässe/Zuschläge, Stundenlohnzettel, Aufmaß-Import (X31).
- Rechnungskorrekturen bzw. Gutschriften (384/381). Ein negativer Zahlbetrag wird abgelehnt.
- CII-Syntax (es wird nur UBL erzeugt).

## Quellen

Stand 2026-12-20. Bitte jeweils die aktuelle Fassung prüfen.

- KoSIT: XRechnung 3.0.2 Spezifikation und Validator-Konfiguration (Release 2026-08-31): https://github.com/itplr-kosit/validator-configuration-xrechnung
- KoSIT Validator 1.6.3 (Apache-2.0): https://github.com/itplr-kosit/validator
- § 14 Abs. 5 UStG: Abzug vereinnahmter Teilentgelte und Steuerbeträge in der Endrechnung. § 13b Abs. 2 Nr. 4, Abs. 5 UStG.
- BMF-Schreiben vom 15.10.2024 zur Einführung der obligatorischen E-Rechnung, Rn. 48 (Angaben zu Teilentgelten in End- bzw. Restrechnungen, Verweis aus dem strukturierten Teil auf Anlagen).
- UNTDID 1001 Codes 875/876/877; Codeliste und Zulässigkeit gemäß XRechnung-Regel BR-DE-17.

## Lizenz

Apache-2.0. Abhängigkeit: `fast-xml-parser` (MIT). Der KoSIT-Validator wird nur zum Testen heruntergeladen und nicht mitverteilt.
