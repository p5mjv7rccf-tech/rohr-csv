// Erzeugt Test-Zeichnungen (PDF, A3 quer) mit Punkttabelle zum Abfotografieren.
//   node make-testpdfs.mjs <ausgabeordner> <wahrheitsordner>
// Reine Vektor-PDF mit Helvetica, ohne Abhängigkeiten.
import fs from 'node:fs';
import path from 'node:path';

const [outDir = '../testzeichnungen', truthDir = '../testdata/real-src'] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(truthDir, { recursive: true });

const W = 1191, H = 842; // A3 quer in pt

const SHEETS = [
  {
    id: 'T1', name: 'Muster-Rohr T1', tube: 'Ø15x2', rm: 21, layout: 'normal', comma: false, font: 10,
    pts: [[0, 0, 0], [45, 0, 0], [95.5, 0, 12], [180, 0, 12], [240, -42.6, 12], [240, -42.6, 110]],
  },
  {
    id: 'T2', name: 'Muster-Rohr T2', tube: 'Ø12x1,5', rm: 18, layout: 'normal', comma: true, font: 10,
    pts: [[0, 0, 0], [62.5, 0, 0], [118, -15.5, 0], [118, -88.25, -20], [55, -120, -20], [55, -120, -96.4], [-12.8, -150, -96.4], [-60, -150, -140]],
  },
  {
    id: 'T3', name: 'Muster-Rohr T3', tube: 'Ø10x1', rm: 15, layout: 'transposed', comma: false, font: 10,
    pts: [[0, 0, 0], [38, 0, 0], [76.4, 22, 0], [150, 22, 0], [150, 22, -64.5], [205.3, -31, -64.5], [260, -31, -64.5]],
  },
  {
    id: 'T4', name: 'Muster-Rohr T4', tube: 'Ø18x2', rm: 27, layout: 'xzy', comma: true, font: 11,
    pts: [[0, 0, 0], [80, 0, 0], [80, 0, 45.5], [140.2, -30, 45.5], [300, -30, 45.5]],
  },
  {
    id: 'T5', name: 'Muster-Rohr T5', tube: 'Ø8x1', rm: 12, layout: 'normal', comma: false, font: 8,
    pts: [[0, 0, 0], [25.5, 0, 0], [60, 0, -8.25], [112.75, 14, -8.25], [112.75, 96.5, -8.25], [160, 96.5, 30], [215.4, 120, 30], [215.4, 120, -45.6], [280, 155.25, -45.6], [341.8, 155.25, -45.6]],
  },
];

const fmt = (v, comma) => { const s = String(v); return comma ? s.replace('.', ',') : s; };
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
// Helvetica-Breiten grob: Ziffern 0.556, sonst ~0.55
const tw = (s, size) => [...s].reduce((a, c) => a + (/[0-9]/.test(c) ? 0.556 : c === '.' || c === ',' ? 0.278 : c === '-' ? 0.333 : c === ' ' ? 0.278 : /[A-ZØ]/.test(c) ? 0.667 : 0.5), 0) * size;

function page(sheet) {
  const ops = [];
  const line = (x1, y1, x2, y2, w = 0.5) => ops.push(`${w} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  const rect = (x, y, w, h, lw = 0.5) => ops.push(`${lw} w ${x} ${y} ${w} ${h} re S`);
  const text = (x, y, s, size = 10, rot = false) => ops.push(rot
    ? `BT /F1 ${size} Tf 0 1 -1 0 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${esc(s)}) Tj ET`
    : `BT /F1 ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${esc(s)}) Tj ET`);

  // Rahmen mit Zonen
  rect(20, 20, W - 40, H - 40, 1.2);
  rect(35, 35, W - 70, H - 70, 0.8);
  for (let i = 0; i < 8; i++) {
    const x = 35 + (W - 70) * (i + 0.5) / 8;
    text(x - 3, 24, String(i + 1), 9); text(x - 3, H - 32, String(i + 1), 9);
    if (i) { line(35 + (W - 70) * i / 8, 20, 35 + (W - 70) * i / 8, 35); line(35 + (W - 70) * i / 8, H - 35, 35 + (W - 70) * i / 8, H - 20); }
  }
  'ABCDEF'.split('').forEach((c, i) => { const y = H - 35 - (H - 70) * (i + 0.5) / 6; text(25, y, c, 9); text(W - 31, y, c, 9); });

  // Skizze: schräge Projektion der Punkte
  const proj = ([x, y, z]) => [x + 0.55 * y, z + 0.32 * y];
  const pp = sheet.pts.map(proj);
  const minU = Math.min(...pp.map((p) => p[0])), maxU = Math.max(...pp.map((p) => p[0]));
  const minV = Math.min(...pp.map((p) => p[1])), maxV = Math.max(...pp.map((p) => p[1]));
  const box = { x: 110, y: 390, w: 640, h: 270 };
  const s = Math.min(box.w / Math.max(1, maxU - minU), box.h / Math.max(1, maxV - minV));
  const P = pp.map(([u, v]) => [box.x + (u - minU) * s, box.y + (v - minV) * s]);
  for (let i = 1; i < P.length; i++) {
    const [x1, y1] = P[i - 1], [x2, y2] = P[i];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = -(y2 - y1) / len * 4, ny = (x2 - x1) / len * 4;
    line(x1 + nx, y1 + ny, x2 + nx, y2 + ny, 0.9); line(x1 - nx, y1 - ny, x2 - nx, y2 - ny, 0.9);
    ops.push('[3 2] 0 d'); line(x1, y1, x2, y2, 0.3); ops.push('[] 0 d');
  }
  P.forEach(([x, y], i) => {
    const dx = i % 2 ? 28 : -34, dy = i % 2 ? 36 : 30;
    line(x, y, x + dx, y + dy, 0.4); line(x + dx, y + dy, x + dx + 18, y + dy, 0.4);
    text(x + dx + 2, y + dy + 3, `P${i}`, 10);
  });
  // Maßkette oben (gedrehte Zahlen wie in echten Zeichnungen)
  line(box.x - 10, H - 70, box.x + box.w + 20, H - 70, 0.4);
  const xs = [...new Set(sheet.pts.map((p) => p[0]))].sort((a, b) => a - b);
  xs.forEach((xv) => {
    const x = box.x + (xv - Math.min(...xs)) / Math.max(1, Math.max(...xs) - Math.min(...xs)) * box.w;
    line(x, H - 76, x, H - 64, 0.4);
    text(x + 4, H - 105, fmt(xv, sheet.comma), 9, true);
  });
  text(box.x, box.y - 40, `${sheet.tube === 'Ø8x1' ? 'DIN 3861' : 'DIN 3865'}/DIN EN ISO 8434-1  ${sheet.rm < 15 ? '8L' : '15L'}`, 9);
  text(box.x, box.y - 52, 'SCHNEIDRING + UEBERWURFMUTTER', 9);
  text(W - 380, H - 120, `Rm=${sheet.rm}mm`, 11);

  // Tabelle
  const n = sheet.pts.length, f = sheet.font, rh = f * 1.9;
  const tx = 330, ty = 90 + (sheet.layout === 'transposed' ? 40 : 0);
  let rows;
  const val = (v) => fmt(v, sheet.comma);
  if (sheet.layout === 'transposed') {
    rows = [['', ...sheet.pts.map((_, i) => `P${i}`)], ...['X', 'Y', 'Z'].map((a, k) => [a, ...sheet.pts.map((p) => val(p[k]))])];
  } else {
    const order = sheet.layout === 'xzy' ? [0, 2, 1] : [0, 1, 2];
    rows = [['', ...order.map((k) => 'XYZ'[k])], ...sheet.pts.map((p, i) => [`P${i}`, ...order.map((k) => val(p[k]))])];
  }
  const cols = rows[0].length;
  const cw = sheet.layout === 'transposed' ? f * 4.6 : f * 9;
  const firstW = f * 3.2;
  const tWidth = firstW + cw * (cols - 1), tHeight = rh * rows.length;
  const top = ty + tHeight;
  rect(tx, ty, tWidth, tHeight, 0.8);
  for (let r = 1; r < rows.length; r++) line(tx, top - r * rh, tx + tWidth, top - r * rh, 0.5);
  for (let c = 0; c < cols; c++) line(tx + (c ? firstW + cw * (c - 1) : 0), ty, tx + (c ? firstW + cw * (c - 1) : 0), top, 0.5);
  rows.forEach((row, r) => row.forEach((cell, c) => {
    const x = tx + (c ? firstW + cw * (c - 1) : 0) + 3;
    text(x, top - (r + 1) * rh + rh * 0.3, cell, f);
  }));
  // Hinweistext unter der Tabelle (Störtext)
  text(tx, ty - 14, 'Weitergabe sowie Vervielfaeltigung dieses Dokuments, Verwertung und Mitteilung seines Inhalts sind nicht gestattet.', 6);
  text(tx, ty - 22, 'TESTZEICHNUNG - nur zum Testen der Tabellenerkennung, keine echte Fertigungszeichnung.', 6);

  // Schriftfeld
  const bx = W - 330, by = 35, bw = 295, bh = 230;
  rect(bx, by, bw, bh, 1);
  [40, 80, 120, 160, 195].forEach((y) => line(bx, by + y, bx + bw, by + y, 0.5));
  line(bx + 150, by, bx + 150, by + 80, 0.5);
  text(bx + 6, by + 205, 'Allgemeintoleranzen / General tolerances', 7);
  text(bx + 6, by + 172, 'ISO 2768:1989 - m        EN 13920 - BF', 10);
  text(bx + 6, by + 135, 'Gezeichnet / Drawn: Test        Geprueft: -', 8);
  text(bx + 6, by + 92, `ROHRLEITUNG ${sheet.tube}`, 13);
  text(bx + 6, by + 52, sheet.name, 14);
  text(bx + 6, by + 12, `Nr. TEST-000${sheet.id.slice(1)}`, 10);
  text(bx + 156, by + 52, 'Massstab 1:1', 9);
  text(bx + 156, by + 12, 'Blatt 1/1', 9);
  text(bx - 230, by + 6, 'max=15bar', 9);

  return ops.join('\n');
}

function pdf(content) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

for (const sh of SHEETS) {
  fs.writeFileSync(path.join(outDir, `Testzeichnung_${sh.id}.pdf`), pdf(page(sh)));
  fs.writeFileSync(path.join(truthDir, `${sh.id}.json`), JSON.stringify({
    radius: sh.rm, tube: sh.tube, layout: sh.layout,
    points: sh.pts.map(([x, y, z]) => ({ x, y, z })),
  }, null, 1));
  console.log('ok', sh.id);
}
