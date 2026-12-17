// Texterkennung im Browser – komplett offline. Alles liegt im Ordner vendor/ und wird vom
// Service Worker zwischengespeichert.
//   - PaddleOCR (vendor/paddle): Standard, deutlich genauer bei Fotos
//   - Tesseract (vendor/core, vendor/lang): Ersatz, falls PaddleOCR auf dem Gerät nicht startet
// Der eigentliche Ablauf steht in pipeline.js; hier nur die Anbindung an Canvas.
import { readTablePipeline } from './pipeline.js';
import { createPaddleIo } from './paddle-io.js';

let paddlePromise = null;
function loadPaddle() {
  if (!paddlePromise) {
    paddlePromise = (async () => {
      const base = abs('vendor/paddle/');
      const { PaddleOcrService, ort } = await import(base + 'paddle.js');
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1;
      const service = new PaddleOcrService({
        model: {
          detection: base + 'PP-OCRv6_tiny_det.ort',
          recognition: base + 'PP-OCRv6_tiny_rec.ort',
          charactersDictionary: base + 'ppocrv6_tiny_dict.txt',
        },
        session: { executionProviders: ['wasm'] },
      });
      await service.initialize();
      // Zweites, genaueres Lesemodell nur für das Nachlesen einzelner Zellen
      let cellService = null;
      try {
        cellService = new PaddleOcrService({
          model: {
            detection: base + 'PP-OCRv6_tiny_det.ort',
            recognition: base + 'PP-OCRv6_small_rec.ort',
            charactersDictionary: base + 'ppocrv6_dict.txt',
          },
          session: { executionProviders: ['wasm'] },
        });
        await cellService.initialize();
      } catch (e) { console.warn('Genaueres Lesemodell nicht verfügbar', e); cellService = null; }
      return { service, cellService };
    })().catch((e) => { paddlePromise = null; throw e; });
  }
  return paddlePromise;
}

function toCanvas(img) {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  return c;
}

let workerPromise = null;

function abs(path) {
  return new URL(path, location.href).href;
}

/** Startet die Texterkennung im Hintergrund (dauert beim ersten Mal ein paar Sekunden). */
export function warmUp() {
  return loadPaddle().catch((e) => { console.warn('PaddleOCR nicht verfügbar, nehme Tesseract', e); return warmUpTesseract(); });
}

function warmUpTesseract() {
  if (!workerPromise) {
    workerPromise = window.Tesseract.createWorker('eng', 1, {
      workerPath: abs('vendor/worker.min.js'),
      corePath: abs('vendor/core/'),
      langPath: abs('vendor/lang').replace(/\/$/, ''),
      workerBlobURL: false,
      gzip: true,
    }).catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

function makeGetImage(source) {
  return async function getImage(rect, longSide, maxScale = 4) {
    const ls = Math.max(rect.w, rect.h);
    let scale = Math.min(maxScale, longSide / ls);
    if (ls * scale > 4000) scale = 4000 / ls;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(rect.w * scale));
    c.height = Math.max(1, Math.round(rect.h * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(source, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    return { data: d.data, width: d.width, height: d.height };
  };
}

function makeIo(source, worker) {
  return {
    getImage: makeGetImage(source),
    async recognize(img, { psm, whitelist = '' }) {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
      await worker.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist });
      const { data } = await worker.recognize(c, {}, { blocks: true });
      const words = [];
      const symbols = [];
      for (const b of data.blocks || []) {
        for (const p of b.paragraphs) {
          for (const l of p.lines) {
            for (const w of l.words) {
              words.push({ text: w.text, conf: w.confidence, ...w.bbox });
              for (const s of w.symbols || []) symbols.push({ text: s.text, w: s.bbox.x1 - s.bbox.x0 });
            }
          }
        }
      }
      return { text: data.text || '', conf: data.confidence, words, symbols };
    },
  };
}

/**
 * Liest die Punkttabelle aus einem Bildausschnitt.
 * source: Canvas/Bild, rect: {x,y,w,h} in Bildpixeln, onProgress(0..1, text)
 */
export async function readTableFromImage(source, rect, onProgress = () => {}) {
  onProgress(0.02, 'Texterkennung wird geladen …');
  let service = null, cellService = null;
  let loadError = '';
  try { ({ service, cellService } = await loadPaddle()); } catch (e) { console.warn('PaddleOCR nicht verfügbar, nehme Tesseract', e); loadError = String((e && e.message) || e); }
  if (service) {
    const io = { getImage: makeGetImage(source), ...createPaddleIo(service, toCanvas), vote: true };
    if (cellService) io.readCells = createPaddleIo(cellService, toCanvas).readCells;
    const res = await readTablePipeline(io, rect, onProgress);
    return { ...res, engine: 'neu' };
  }
  const worker = await warmUpTesseract();
  const res = await readTablePipeline(makeIo(source, worker), rect, onProgress);
  return {
    ...res,
    engine: 'alt',
    warnings: [`Achtung: Die neue Texterkennung konnte auf diesem Handy nicht starten, es lief die alte (ungenauere). Grund: ${loadError.slice(0, 160)}`, ...(res.warnings || [])],
  };
}
