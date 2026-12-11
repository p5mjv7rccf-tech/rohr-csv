// Baut die CSV im Format der Vorlage (Vorlage_CSV_Import.csv):
//
//   Name:;Probebauteil xy;;;;
//   Parameter:;mm;X;Y;Z;
//   Radius:;21;;;;
//   Diameter:;15;;;;
//   P0;;0.000;0.000;0.000;0.000
//   P1;;30.000;0.000;0.000;21.000
//   ...
//
// Trennzeichen Semikolon, Dezimalpunkt, drei Nachkommastellen, Zeilenende CRLF.
// Letzte Spalte: Biegeradius – am ersten und letzten Punkt 0, dazwischen der Radius.

/** Drei Nachkommastellen, ohne "-0.000". */
export function fmt3(v) {
  const n = Number(v);
  const r = Math.round(n * 1000) / 1000;
  return (Object.is(r, -0) ? 0 : r).toFixed(3);
}

/** Kopfwerte (Radius, Durchmesser) so knapp wie möglich: 21 → "21", 21.5 → "21.5". */
export function fmtPlain(v) {
  const r = Math.round(Number(v) * 1000) / 1000;
  return String(Object.is(r, -0) ? 0 : r);
}

function cleanText(s) {
  return String(s ?? '').replace(/[;\r\n]+/g, ' ').trim();
}

export function bendRadiusFor(i, count, radius) {
  return i === 0 || i === count - 1 ? 0 : radius;
}

export function buildCsv({ name, radius, diameter, points }) {
  const n = points.length;
  const lines = [
    `Name:;${cleanText(name)};;;;`,
    'Parameter:;mm;X;Y;Z;',
    `Radius:;${fmtPlain(radius)};;;;`,
    `Diameter:;${fmtPlain(diameter)};;;;`,
    ...points.map((p, i) => `P${i};;${fmt3(p.x)};${fmt3(p.y)};${fmt3(p.z)};${fmt3(bendRadiusFor(i, n, radius))}`),
  ];
  return lines.join('\r\n') + '\r\n';
}

export function fileNameFor(name) {
  const base = cleanText(name)
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80) || 'Rohr';
  return `${base}.csv`;
}
