// Anbindung von PaddleOCR an pipeline.js (gleiche Schnittstelle wie bei Tesseract).
// Wird im Browser und im Testprogramm (Node) benutzt.
//   service:  PaddleOcrService (ppu-paddle-ocr)
//   toCanvas: { data, width, height } → Canvas

const CELL_CHARS = /[^P0-9XYZxyz.,\-−–]/g;

export function createPaddleIo(service, toCanvas) {
  const cleanCell = (t) => (t || '').replace(/[−–—_~]/g, '-').replace(/[oO]/g, '0').replace(/\s+/g, '').replace(CELL_CHARS, '');
  return {
    natural: true,
    /** Liest mehrere Bereiche eines Bildes in einem Durchgang. boxes: [{x,y,width,height}] */
    async readCells(img, boxes) {
      if (!boxes.length) return [];
      const res = await service.recognizeBoxes(toCanvas(img), boxes);
      return res.map((r) => ({ text: cleanCell(r?.text), conf: Math.round((r?.confidence ?? 0) * 100) }));
    },
    async recognize(img, { psm }) {
      const canvas = toCanvas(img);
      if (psm === 7) {
        // Eine Tabellenzelle: nur Erkennung, keine Textsuche
        const [r] = await service.recognizeBoxes(canvas, [{ x: 0, y: 0, width: img.width, height: img.height }]);
        const text = (r?.text || '').replace(/[−–]/g, '-').replace(/\s+/g, '').replace(CELL_CHARS, '');
        return { text, conf: Math.round((r?.confidence ?? 0) * 100), words: [], symbols: [] };
      }
      // Ganzer Ausschnitt: Text finden und lesen, in Wörter mit Position zerlegen
      const res = await service.recognize(canvas, { flatten: true });
      const items = Array.isArray(res.results) ? res.results : res.lines?.flat() || [];
      const words = [];
      for (const it of items) {
        const t = (it.text || '').replace(/[−–]/g, '-');
        const b = it.box;
        if (!t.trim() || !b) continue;
        // Box anteilig auf die Wörter verteilen
        const parts = t.split(/(\s+)/);
        const nChars = t.length || 1;
        let pos = 0;
        for (const p of parts) {
          if (p.trim()) {
            words.push({
              text: p,
              conf: Math.round((it.confidence ?? 0) * 100),
              x0: b.x + (b.width * pos) / nChars,
              x1: b.x + (b.width * (pos + p.length)) / nChars,
              y0: b.y,
              y1: b.y + b.height,
            });
          }
          pos += p.length;
        }
      }
      return { text: words.map((w) => w.text).join(' '), conf: 0, words, symbols: [] };
    },
  };
}
