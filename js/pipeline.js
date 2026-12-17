// Ablauf der Tabellenerkennung – unabhängig von Browser/Node, damit er sich testen lässt.
//
// 1. Gitter-Methode: Tabellenlinien finden, jede Zelle einzeln lesen (am genauesten).
// 2. Klappt das nicht (z. B. ganzes Foto statt nur der Tabelle markiert): Text im ganzen
//    Bild lesen, daran die Tabelle finden, auf sie zuschneiden und Gitter-Methode erneut.
// 3. Letzte Rückfallebene (Tabelle ohne Linien): Text-Methode mit drei Durchgängen.
//
// io.getImage(rect, longSide, maxScale = 4) → { data, width, height }   (RGBA, rect in Quellpixeln)
// io.recognize(img, { psm, whitelist, symbols }) → { text, conf, words:[{text,conf,x0,y0,x1,y1}], symbols:[{text,w}] }

import { binarize, detectGrid, eraseLines, cellImage, inkInfo } from './grid.js';
import { parseTable, interpretGrid, fixWideOnes, combineResults, classifyWord } from './parse.js';
import { prepareForOcr } from './preprocess.js';
import { assembleTable } from './assemble.js';

const WL_CELL = 'P0123456789XYZxyz.,-';

function filled(r) {
  if (!r?.points?.length) return 0;
  return r.points.reduce((s, p) => s + ['x', 'y', 'z'].filter((k) => p[k] !== null).length, 0);
}
function good(r) {
  return r && r.points.length >= 2 && filled(r) >= r.points.length * 3 * 0.85;
}

async function gridRead(io, rect, progress) {
  // nicht vergrößern: bringt keine Details, verfälscht aber die Linien
  const img = await io.getImage(rect, 2000, 1);
  const B = binarize(img);
  const grid = detectGrid(B);
  if (!grid || grid.rows * grid.cols > 400) return null;
  const clean = eraseLines(B, grid);
  if (io.readCells) return interpretGrid(await readCellsBatch(io, img, B, clean, grid, progress));
  const cells = [];
  const total = grid.rows * grid.cols;
  let done = 0;
  for (const row of grid.cells) {
    const out = [];
    for (const r of row) {
      done++;
      progress(done / total);
      if (r.x1 - r.x0 < 4 || r.y1 - r.y0 < 4) { out.push(null); continue; }
      const ci = cellImage(clean, B.w, B.h, r, 36);
      if (!ci || ci.ink < 15) { out.push(null); continue; }
      const res = await io.recognize(ci, { psm: 7, whitelist: WL_CELL, symbols: true });
      out.push({ text: res.text.trim(), conf: res.conf, symbols: res.symbols });
    }
    cells.push(out);
  }
  fixWideOnes(cells);
  return interpretGrid(cells);
}

// Für Erkenner, die ganze Ausschnitte auf einmal lesen (PaddleOCR): alle Zellen in einem
// Durchgang, auf dem Originalbild (nicht schwarz-weiß), nur auf die Schrift zugeschnitten.
async function readCellsBatch(io, img, B, clean, grid, progress) {
  const inset = Math.max(2, Math.round(grid.rowH * 0.08));
  const jobs = [];
  const cells = grid.cells.map((row, ri) => row.map((r, ci) => {
    if (r.x1 - r.x0 < 4 || r.y1 - r.y0 < 4) return null;
    const inner = { x0: r.x0 + inset, y0: r.y0 + inset, x1: r.x1 - inset, y1: r.y1 - inset };
    if (inner.x1 <= inner.x0 || inner.y1 <= inner.y0) return null;
    const info = inkInfo(clean, B.w, inner);
    if (!info.box || info.n < 15) return null;
    const b = info.box;
    const pad = Math.round((b.y1 - b.y0 + 1) * 0.35);
    const box = {
      x: Math.max(inner.x0, b.x0 - pad), y: Math.max(inner.y0, b.y0 - pad),
    };
    box.width = Math.min(inner.x1, b.x1 + pad) - box.x + 1;
    box.height = Math.min(inner.y1, b.y1 + pad) - box.y + 1;
    jobs.push({ ri, ci, box });
    return undefined;
  }));
  progress(0.3);
  const res = await io.readCells(img, jobs.map((j) => j.box));
  jobs.forEach((j, k) => { cells[j.ri][j.ci] = { text: res[k].text, conf: res[k].conf, symbols: [] }; });
  progress(1);
  return cells.map((row) => row.map((c) => c || null));
}

async function wordRead(io, rect, longSide, psm) {
  const img = await io.getImage(rect, longSide);
  const prepared = io.natural ? img : prepareForOcr(img);
  const res = await io.recognize(prepared, { psm });
  return { result: parseTable(res.words), scale: img.width / rect.w, words: res.words };
}

const med = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

/** Zwei Lesungen derselben Tabelle zusammenführen: Abweichungen werden gelb markiert. */
function mergeReads(a, b) {
  if (!a?.points?.length) return b;
  if (!b?.points?.length) return a;
  const [base, other] = filled(b) > filled(a) ? [b, a] : [a, b];
  if (base.points.length !== other.points.length) return base;
  for (let i = 0; i < base.points.length; i++) {
    const p = base.points[i], q = other.points[i];
    for (const k of ['x', 'y', 'z']) {
      if (p[k] === null && q[k] !== null) { p[k] = q[k]; p.unsure[k] = true; }
      else if (p[k] !== null && q[k] !== null && p[k] !== q[k]) p.unsure[k] = true;
    }
  }
  return base;
}

// Jede Zelle noch einmal einzeln lesen (Ausschnitt ab dem Spaltenanfang, so dass ein
// vorangestelltes Minus sicher drin ist). Fehlende Werte werden so nachgetragen,
// abweichende Werte markiert.
async function recheckCells(io, img, r) {
  if (!r?.holes?.length || !io.readCells) return r;
  const W = img.width, H = img.height;
  const jobs = r.holes.map((h) => {
    const x = Math.max(0, Math.round(h.box.x)), y = Math.max(0, Math.round(h.box.y));
    const x1 = Math.min(W, Math.round(h.box.x + h.box.width)), y1 = Math.min(H, Math.round(h.box.y + h.box.height));
    return { h, box: { x, y, width: x1 - x, height: y1 - y } };
  }).filter((j) => j.box.width > 4 && j.box.height > 4);
  if (!jobs.length) return r;
  const res = await io.readCells(img, jobs.map((j) => j.box));
  const strip = (v) => String(Math.abs(v)).replace('.', '');
  jobs.forEach((j, n) => {
    const c = classifyWord((res[n]?.text || '').replace(/^[.,]+|[.,]+$/g, ''));
    const p = r.points[j.h.pi], k = j.h.k;
    if (!c || c.kind !== 'num') return;
    const w = c.value, v = p[k];
    if (v === null) { p[k] = w; p.unsure[k] = true; return; }
    if (w === v) return;
    p.unsure[k] = true;
    // gleiche Ziffern: die Lesung mit Minus bzw. Dezimalpunkt ist meist die richtige
    // Tabellenlinie als "1" mitgelesen ("10" statt "0"); in der Nachlesung ist die Linie entfernt
    const sv = strip(v), sw = strip(w);
    if (sv === `1${sw}` || sv === `${sw}1`) { p[k] = v < 0 ? -Math.abs(w) : w; return; }
    if (strip(w) === strip(v)) {
      const neg = v < 0 || w < 0;
      const dec = Number.isInteger(v) ? w : v;
      p[k] = neg ? -Math.abs(dec) : Math.abs(dec);
    }
  });
  r.warnings = r.warnings.filter((w) => !/nicht lesbar – bitte nachtragen/.test(w));
  for (const p of r.points) {
    const miss = ['x', 'y', 'z'].filter((k) => p[k] === null).map((k) => k.toUpperCase());
    if (miss.length) r.warnings.push(`${p.name}: ${miss.join(', ')} nicht lesbar – bitte nachtragen.`);
  }
  return r;
}

// Typische Lesefehler mit Hilfe der anderen Werte derselben Spalte erkennen.
// Rohrpunkte wiederholen oft Werte der Nachbarpunkte (gerade Abschnitte).
export function plausibility(r) {
  if (!r?.points?.length) return r;
  const digits = (v) => String(Math.abs(v)).replace('.', '');
  let changed = false;
  for (const k of ['x', 'y', 'z']) {
    const col = r.points.map((p) => p[k]);
    r.points.forEach((p, i) => {
      const v = p[k];
      if (v === null) return;
      // Dezimalpunkt verloren: 426 neben 42.6 / -42.6
      if (Number.isInteger(v) && Math.abs(v) >= 10) {
        const w = col.find((x) => x !== null && !Number.isInteger(x) && digits(x) === digits(v));
        if (w !== undefined) { p[k] = w; p.unsure[k] = true; changed = true; return; }
      }
      // viel größer als alle anderen Werte der Spalte: wohl Dezimalpunkt verloren
      const others = col.filter((x, j) => j !== i && x !== null).map(Math.abs);
      if (Number.isInteger(v) && Math.abs(v) >= 100 && others.length && Math.abs(v) > 3 * Math.max(...others)) { p.unsure[k] = true; changed = true; }
      // Doppelt gelesen: 2222 statt 22
      const sv = digits(v);
      if (Number.isInteger(v) && sv.length >= 2 && sv.length % 2 === 0 && sv.slice(0, sv.length / 2) === sv.slice(sv.length / 2)) {
        const half = Number(sv.slice(0, sv.length / 2)) * Math.sign(v || 1);
        if (col.some((x, j) => j !== i && x !== null && Math.abs(x) === Math.abs(half))) { p[k] = half; p.unsure[k] = true; changed = true; return; }
      }
      // Minus verloren: 31 zwischen -31 und -31
      if (v > 0) {
        const nb = [col[i - 1], col[i + 1]].filter((x) => x !== null && x !== undefined);
        if (nb.length && nb.some((x) => x === -v) && !nb.some((x) => x === v)) { p.unsure[k] = true; changed = true; }
      }
      // Tabellenlinie als "1" gelesen: 10 neben lauter 0
      if (v === 10 || v === -10) {
        const nb = [col[i - 1], col[i + 1]].filter((x) => x !== null && x !== undefined);
        if (nb.length && nb.every((x) => x === 0)) { p.unsure[k] = true; changed = true; }
      }
    });
  }
  if (changed && !r.warnings.some((w) => /Gelb markierte/.test(w))) {
    r.warnings.push('Gelb markierte Werte waren nicht eindeutig lesbar – bitte mit der Zeichnung vergleichen.');
  }
  return r;
}

// PaddleOCR: Wörter mit Position lesen und daraus die Tabelle bauen (assemble.js).
// 1. Durchgang klein: Tabelle und Schriftgröße finden.
// 2. Durchgang: nur die Tabelle, so skaliert, dass die Schrift gut lesbar ist.
async function paddleRead(io, rect, onProgress) {
  const TARGET = io.targetH || 48; // gewünschte Höhe der Textrahmen in Pixeln
  onProgress(0.1, 'Text wird gesucht …');
  const img1 = await io.getImage(rect, io.pass1 || 1600, 2);
  const s1 = img1.width / rect.w;
  const w1 = (await io.recognize(img1, { psm: 6 })).words;
  const r1 = assembleTable(w1);
  const hs = w1.filter((w) => /\d/.test(w.text)).map((w) => w.y1 - w.y0);
  if (!hs.length) return r1;
  const textH = med(hs) / s1; // in Bildpixeln
  let sub = rect;
  if (r1?.bbox) {
    const m = (r1.rowH || med(hs)) / s1;
    const b = r1.bbox;
    const x0 = Math.max(rect.x, rect.x + b.x0 / s1 - m * 1.5), y0 = Math.max(rect.y, rect.y + b.y0 / s1 - m * 2.5);
    const x1 = Math.min(rect.x + rect.w, rect.x + b.x1 / s1 + m * 1.5), y1 = Math.min(rect.y + rect.h, rect.y + b.y1 / s1 + m * 1.5);
    sub = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  let s2 = TARGET / textH;
  s2 = Math.min(s2, 3000 / Math.max(sub.w, sub.h));
  onProgress(0.5, 'Werte werden gelesen …');
  const img2 = await io.getImage(sub, Math.max(sub.w, sub.h) * s2, s2);
  const r2 = await recheckCells(io, img2, assembleTable((await io.recognize(img2, { psm: 6 })).words));
  if (!io.vote) return filled(r2) >= filled(r1) ? r2 : r1;
  // 3. Durchgang mit anderer Größe zur Kontrolle
  const s3 = s2 * 0.7;
  const img3 = await io.getImage(sub, Math.max(sub.w, sub.h) * s3, s3);
  const r3 = await recheckCells(io, img3, assembleTable((await io.recognize(img3, { psm: 6 })).words));
  return mergeReads(r2, r3);
}

export async function readTablePipeline(io, rect, onProgress = () => {}) {
  if (io.natural) {
    let best = plausibility(await paddleRead(io, rect, onProgress));
    if (!good(best)) {
      onProgress(0.7, 'Tabellenlinien werden gesucht …');
      const g = await gridRead(io, rect, () => {});
      if (filled(g) > filled(best)) best = g;
    }
    onProgress(1, 'Fertig');
    return best || { points: [], transposed: false, warnings: ['Keine Punkttabelle (P0, P1, …) gefunden. Bitte die Tabelle größer fotografieren oder die Werte selbst eintippen.'] };
  }
  // 1. Gitter-Methode auf dem gewählten Ausschnitt
  onProgress(0.05, 'Tabelle wird gesucht …');
  let best = await gridRead(io, rect, (p) => onProgress(0.05 + p * 0.35, 'Zellen werden gelesen …'));
  if (good(best)) { onProgress(1, 'Fertig'); return best; }

  // 2. Tabelle über den Text finden und darauf zuschneiden
  onProgress(0.45, 'Tabelle wird im Bild gesucht …');
  const w1 = await wordRead(io, rect, 2200, 6);
  const w2 = await wordRead(io, rect, 2200, 11);
  const locator = [w1, w2].filter((w) => w.result.bbox && w.result.points.length >= 2)
    .sort((a, b) => filled(b.result) - filled(a.result))[0];
  if (locator) {
    const { bbox, rowH = 30 } = locator.result;
    const s = locator.scale;
    const mx = rowH * 1.2, my = rowH * 1.2;
    const extraRight = (bbox.x1 - bbox.x0) * 0.15;
    const sub = {
      x: Math.max(0, rect.x + (bbox.x0 - mx) / s),
      y: Math.max(0, rect.y + (bbox.y0 - my) / s),
    };
    sub.w = Math.min(rect.x + rect.w, rect.x + (bbox.x1 + mx + extraRight) / s) - sub.x;
    sub.h = Math.min(rect.y + rect.h, rect.y + (bbox.y1 + my) / s) - sub.y;
    if (sub.w > 20 && sub.h > 20 && sub.w * sub.h < rect.w * rect.h * 0.9) {
      const r2 = await gridRead(io, sub, (p) => onProgress(0.65 + p * 0.3, 'Zellen werden gelesen …'));
      if (filled(r2) > filled(best)) best = r2;
      if (good(best)) { onProgress(1, 'Fertig'); return best; }
    }
  }

  // 3. Text-Methode (Tabellen ohne Linien)
  const words = combineResults([w1.result, w2.result]);
  onProgress(1, 'Fertig');
  return filled(words) > filled(best) ? words : (best || words);
}
