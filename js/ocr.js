// Texterkennung im Browser – komplett offline. Tesseract und die Sprachdaten liegen im
// Ordner vendor/ und werden vom Service Worker zwischengespeichert.
import { prepareForOcr } from './preprocess.js';
import { parseTable, combineResults } from './parse.js';

let workerPromise = null;
let progressCb = null;

function abs(path) {
  return new URL(path, location.href).href;
}

/** Startet die Texterkennung im Hintergrund (dauert beim ersten Mal ein paar Sekunden). */
export function warmUp() {
  if (!workerPromise) {
    workerPromise = window.Tesseract.createWorker('eng', 1, {
      workerPath: abs('vendor/worker.min.js'),
      corePath: abs('vendor/core/'),
      langPath: abs('vendor/lang').replace(/\/$/, ''),
      workerBlobURL: false,
      gzip: true,
      logger: (m) => { if (progressCb && m.status === 'recognizing text') progressCb(m.progress); },
    }).catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

/** Bringt den Ausschnitt auf eine gute Größe für die Erkennung. */
function scaledCanvas(source, rect, target) {
  const longSide = Math.max(rect.w, rect.h);
  let scale = target / longSide;
  scale = Math.min(scale, 4);
  if (longSide * scale > 4000) scale = 4000 / longSide;
  const c = document.createElement('canvas');
  c.width = Math.round(rect.w * scale);
  c.height = Math.round(rect.h * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
  return c;
}

async function recognizeWords(worker, canvas, psm) {
  await worker.setParameters({ tessedit_pageseg_mode: String(psm) });
  const { data } = await worker.recognize(canvas, {}, { blocks: true });
  const words = [];
  for (const b of data.blocks || []) {
    for (const p of b.paragraphs) {
      for (const l of p.lines) {
        for (const w of l.words) words.push({ text: w.text, conf: w.confidence, ...w.bbox });
      }
    }
  }
  return words;
}

/** Typische Schrifthöhe der Zahlen und Punktnamen in Pixeln. */
function textHeight(words) {
  const hs = words
    .filter((w) => /^[-−_]?[\dPp][\d.,]*$/.test(w.text.trim()))
    .map((w) => w.y1 - w.y0)
    .sort((a, b) => a - b);
  return hs.length ? hs[Math.floor(hs.length / 2)] : 0;
}

function preparedCanvas(source, rect, longSide) {
  const c = scaledCanvas(source, rect, longSide);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const prepared = prepareForOcr(ctx.getImageData(0, 0, c.width, c.height));
  ctx.putImageData(new ImageData(prepared.data, prepared.width, prepared.height), 0, 0);
  return c;
}

/**
 * Liest die Punkttabelle aus einem Bildausschnitt. Es laufen drei Durchgänge mit
 * unterschiedlicher Bildgröße/Lesart; pro Feld gewinnt der häufigste Wert, und
 * Felder, bei denen sich die Durchgänge nicht einig sind, werden markiert.
 * source: Canvas/Bild, rect: {x,y,w,h} in Bildpixeln, onProgress(0..1, text)
 */
export async function readTableFromImage(source, rect, onProgress = () => {}) {
  onProgress(0.02, 'Texterkennung wird geladen …');
  const worker = await warmUp();

  onProgress(0.06, 'Bild wird vorbereitet …');
  const long1 = 2200;
  const c1 = preparedCanvas(source, rect, long1);

  progressCb = (p) => onProgress(0.08 + p * 0.3, 'Tabelle wird gelesen (1/3) …');
  const words1 = await recognizeWords(worker, c1, 6);
  const r1 = parseTable(words1);

  // Zweite Bildgröße: so, dass die Schrift ca. 30 Pixel hoch ist (ideal für die Erkennung).
  const h = textHeight(words1);
  let long2 = h ? long1 * (30 / h) : long1 * 0.6;
  if (Math.abs(long2 / long1 - 1) < 0.25) long2 = long1 * 0.65;
  long2 = Math.max(600, Math.min(4000, long2));
  const c2 = preparedCanvas(source, rect, long2);

  progressCb = (p) => onProgress(0.38 + p * 0.3, 'Tabelle wird gelesen (2/3) …');
  const r2 = parseTable(await recognizeWords(worker, c2, 6));
  progressCb = (p) => onProgress(0.68 + p * 0.3, 'Tabelle wird gelesen (3/3) …');
  const r3 = parseTable(await recognizeWords(worker, c2, 11));

  progressCb = null;
  onProgress(1, 'Fertig');
  return combineResults([r2, r1, r3]);
}
