// Ablauf der Tabellenerkennung – unabhängig von Browser/Node, damit er sich testen lässt.
//
// 1. Gitter-Methode: Tabellenlinien finden, jede Zelle einzeln lesen (am genauesten).
// 2. Klappt das nicht (z. B. ganzes Foto statt nur der Tabelle markiert): Text im ganzen
//    Bild lesen, daran die Tabelle finden, auf sie zuschneiden und Gitter-Methode erneut.
// 3. Letzte Rückfallebene (Tabelle ohne Linien): Text-Methode mit drei Durchgängen.
//
// io.getImage(rect, longSide, maxScale = 4) → { data, width, height }   (RGBA, rect in Quellpixeln)
// io.recognize(img, { psm, whitelist, symbols }) → { text, conf, words:[{text,conf,x0,y0,x1,y1}], symbols:[{text,w}] }

import { binarize, detectGrid, eraseLines, cellImage } from './grid.js';
import { parseTable, interpretGrid, fixWideOnes, combineResults } from './parse.js';
import { prepareForOcr } from './preprocess.js';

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

async function wordRead(io, rect, longSide, psm) {
  const img = await io.getImage(rect, longSide);
  const prepared = prepareForOcr(img);
  const res = await io.recognize(prepared, { psm });
  return { result: parseTable(res.words), scale: img.width / rect.w, words: res.words };
}

export async function readTablePipeline(io, rect, onProgress = () => {}) {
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
