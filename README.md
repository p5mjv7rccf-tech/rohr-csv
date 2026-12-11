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
- Läuft komplett auf dem Handy (Tesseract, Ordner `vendor/`) – das Foto verlässt das Gerät nicht.
- Erkennt normale und gedrehte Tabellen (Punkte untereinander oder nebeneinander) und
  ordnet die Spalten über die Beschriftungen X/Y/Z zu (Reihenfolge egal).
- Drei Lesedurchgänge; wo sie sich nicht einig sind, wird das Feld gelb markiert.

## Offline
Der Service Worker (`sw.js`) speichert beim ersten Öffnen alles auf dem Handy (ca. 15 MB).
Danach funktioniert die App ohne Internet. **Beim allerersten Öffnen braucht das Handy einmal Internet.**
Nach Änderungen an Dateien in `sw.js` die `VERSION` hochzählen, sonst sehen Handys die alte Version.

## Lokal testen
```
python3 -m http.server 8765 --directory rohr-csv-app
```
Dann http://localhost:8765 öffnen. Für Handys muss die App über HTTPS erreichbar sein
(z. B. GitHub Pages oder Netlify) – sonst gehen Kamera-Auswahl zwar, Offline-Modus aber nicht.
