# Rohr → CSV (Prototyp)

Handy-App (Web-App), die aus der Punkttabelle einer Rohrzeichnung die CSV-Datei für die Biegemaschine erzeugt.

## Ablauf
1. Name des Bauteils eintippen
2. Biegeradius eintippen (mm)
3. Rohrdurchmesser eintippen (mm)
4. Punkte: Foto machen / Bild auswählen / selbst eintippen
   - Beim Foto: Rechteck um die Tabelle ziehen → „Tabelle erkennen“
5. Tabelle prüfen und korrigieren (gelb = unsicher, rot = fehlt)
6. CSV speichern

## CSV-Format
Wie `Vorlage_CSV_Import.csv`: Semikolon, Dezimalpunkt, 3 Nachkommastellen, Zeilenende CRLF.
Letzte Spalte = Biegeradius: am ersten und letzten Punkt 0, dazwischen der eingegebene Radius.

## Texterkennung
- Läuft komplett auf dem Handy – das Foto verlässt das Gerät nicht.
- Standard: **PaddleOCR** (PP-OCRv6 tiny, `vendor/paddle/`, über ONNX Runtime Web).
  Ersatz, falls PaddleOCR auf einem Gerät nicht startet: Tesseract (`vendor/core`, `vendor/lang`).
- Ablauf (`js/pipeline.js`): 1. Durchgang findet Tabelle und Schriftgröße, 2. Durchgang liest nur
  die Tabelle in passender Größe, 3. Durchgang in anderer Größe zur Kontrolle – Abweichungen werden gelb.
- `js/assemble.js` baut aus den erkannten Wörtern die Tabelle: findet die Spalte P0, P1, …,
  gleicht Schräglage/Perspektive aus, ordnet Werte über X/Y/Z zu (Reihenfolge egal, auch gedrehte Tabellen).
  Reicht das nicht, wird über die Tabellenlinien gelesen (`js/grid.js`).

## Testen der Erkennung (`tools/`)
```
cd tools && npm install
node gen.mjs 150          # 150 künstliche Testfotos mit bekannten Werten → testdata/synth
node bench.mjs paddle --vote   # misst: fehlerfreie Tabellen, falsche Werte (markiert/unmarkiert)
node bench.mjs paddle ../testdata/real --vote   # echte Fotos: Bild + gleichnamige .json mit den Sollwerten
node build-paddle.mjs     # PaddleOCR neu nach vendor/paddle bauen
```
`testdata/` wird nicht hochgeladen (Zeichnungen sind vertraulich).

## Offline
Der Service Worker (`sw.js`) speichert beim ersten Öffnen alles auf dem Handy (ca. 35 MB).
Danach funktioniert die App ohne Internet. **Beim allerersten Öffnen braucht das Handy einmal Internet.**
Nach Änderungen an Dateien in `sw.js` die `VERSION` hochzählen; bei Änderungen in `vendor/` die `VENDOR`-Nummer.

## Lokal testen
```
python3 -m http.server 8765 --directory rohr-csv-app
```
Dann http://localhost:8765 öffnen. Für Handys muss die App über HTTPS erreichbar sein
(z. B. GitHub Pages oder Netlify) – sonst gehen Kamera-Auswahl zwar, Offline-Modus aber nicht.
