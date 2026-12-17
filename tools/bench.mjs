// Misst die Tabellenerkennung an Testbildern mit bekannten Werten.
//   node bench.mjs <tess|paddle> [ordner…] [--limit=N] [--only=005]
// Jedes Bild braucht eine gleichnamige .json mit { points:[{x,y,z}] }.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import fs from 'node:fs';
import path from 'node:path';
import { readTablePipeline } from '../js/pipeline.js';
import { parseTable } from '../js/parse.js';
import { assembleTable } from '../js/assemble.js';

const args = process.argv.slice(2);
const engine = args[0];
const opt = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => { const [k, v = '1'] = a.slice(2).split('='); return [k, v]; }));
const dirs = args.slice(1).filter((a) => !a.startsWith('--'));
if (!dirs.length) dirs.push(path.resolve(import.meta.dirname, '../testdata/synth'));
const ROOT = path.resolve(import.meta.dirname, '..');

let files = dirs.flatMap((d) => fs.readdirSync(d).filter((f) => /\.(jpe?g|png)$/i.test(f)).map((f) => path.join(d, f)))
  .filter((f) => fs.existsSync(f.replace(/\.\w+$/, '.json')));
if (opt.only) files = files.filter((f) => opt.only.split(',').some((o) => path.basename(f).startsWith(o)));
if (opt.limit) files = files.slice(0, +opt.limit);
if (opt.from) files = files.slice(+opt.from);

function makeGetImage(src) {
  return async (rect, longSide, maxScale = 4) => {
    const ls = Math.max(rect.w, rect.h);
    let scale = Math.min(maxScale, longSide / ls);
    if (ls * scale > 4000) scale = 4000 / ls;
    const c = createCanvas(Math.max(1, Math.round(rect.w * scale)), Math.max(1, Math.round(rect.h * scale)));
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height);
    return { data: d.data, width: d.width, height: d.height };
  };
}
const toCanvas = (img) => {
  const c = createCanvas(img.width, img.height);
  const g = c.getContext('2d');
  const id = g.createImageData(img.width, img.height);
  id.data.set(img.data);
  g.putImageData(id, 0, 0);
  return c;
};

// ---------- Engines ----------
async function tessEngine() {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, { langPath: path.join(ROOT, 'vendor/lang'), gzip: true, cachePath: '/tmp/tess-cache' });
  return {
    async recognize(img, { psm, whitelist = '' }) {
      await worker.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist });
      const { data } = await worker.recognize(toCanvas(img).toBuffer('image/png'), {}, { blocks: true });
      const words = [], symbols = [];
      for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) for (const w of l.words) {
        words.push({ text: w.text, conf: w.confidence, ...w.bbox });
        for (const s of w.symbols || []) symbols.push({ text: s.text, w: s.bbox.x1 - s.bbox.x0 });
      }
      return { text: data.text || '', conf: data.confidence, words, symbols };
    },
    close: () => worker.terminate(),
  };
}

async function paddleEngine() {
  const P = await import('ppu-paddle-ocr');
  const { createPaddleIo } = await import('../js/paddle-io.js');
  let model = P[opt.model || 'V6_TINY_MODEL'];
  if (opt.det) model = { ...model, detection: P[opt.det].detection };
  if (opt.rec) model = { ...model, recognition: P[opt.rec].recognition, charactersDictionary: P[opt.rec].charactersDictionary };
  const service = new P.PaddleOcrService({ model, processing: { engine: 'canvas-native' } });
  await service.initialize();
  let cellIo = {};
  if (opt.cellrec) {
    const m2 = { ...P.V6_TINY_MODEL, recognition: P[opt.cellrec].recognition, charactersDictionary: P[opt.cellrec].charactersDictionary };
    const s2 = new P.PaddleOcrService({ model: m2, processing: { engine: 'canvas-native' } });
    await s2.initialize();
    cellIo = { readCells: createPaddleIo(s2, toCanvas).readCells };
  }
  return { ...createPaddleIo(service, toCanvas), ...cellIo, targetH: +(opt.target || 48), pass1: opt.pass1 ? +opt.pass1 : undefined, vote: !!opt.vote, close: () => service.destroy() };
}

// ---------- Bewertung ----------
function score(res, truth) {
  const T = truth.points;
  const R = res?.points || [];
  let ok = 0, wrongSilent = 0, wrongFlagged = 0, missing = 0;
  for (let i = 0; i < T.length; i++) {
    for (const k of ['x', 'y', 'z']) {
      const p = R[i];
      const v = p ? p[k] : null;
      if (v === null || v === undefined) missing++;
      else if (Math.abs(v - T[i][k]) < 1e-6) ok++;
      else if (p.unsure?.[k]) wrongFlagged++;
      else wrongSilent++;
    }
  }
  const total = T.length * 3;
  return { ok, total, wrongSilent, wrongFlagged, missing, rowsOk: R.length === T.length, perfect: ok === total && R.length === T.length };
}

const eng = engine === 'tess' ? await tessEngine() : await paddleEngine();
const sum = {};
const t0all = Date.now();
for (const f of files) {
  const truth = JSON.parse(fs.readFileSync(f.replace(/\.\w+$/, '.json'), 'utf8'));
  const src = await loadImage(fs.readFileSync(f));
  const io = { getImage: makeGetImage(src), ...eng };
  const t0 = Date.now();
  let res;
  const rect = { x: 0, y: 0, w: src.width, h: src.height };
  try {
    if (opt.mode === 'words') {
      const img = await io.getImage(rect, +(opt.side || 2000), 1);
      const words = (await io.recognize(img, { psm: 6 })).words;
      if (opt.dump) console.log(words.map((w) => w.text).join(' '));
      res = parseTable(words);
    } else if (opt.mode === 'asm') {
      const img = await io.getImage(rect, +(opt.side || 2000), +(opt.up || 1));
      const words = (await io.recognize(img, { psm: 6 })).words;
      if (opt.dump) console.log(words.map((w) => w.text).join(' '));
      res = assembleTable(words);
    } else res = await readTablePipeline(io, rect);
  } catch (e) { res = null; console.error(f, e.message); }
  const ms = Date.now() - t0;
  const s = score(res, truth);
  const lvl = truth.level || 'real';
  for (const key of [lvl, 'ALL']) {
    const a = (sum[key] ||= { n: 0, perfect: 0, ok: 0, total: 0, wrongSilent: 0, wrongFlagged: 0, missing: 0, ms: 0 });
    a.n++; a.perfect += s.perfect; a.ok += s.ok; a.total += s.total; a.wrongSilent += s.wrongSilent; a.wrongFlagged += s.wrongFlagged; a.missing += s.missing; a.ms += ms;
  }
  if (opt.v || !s.perfect) {
    console.log(`${path.basename(f)} ${lvl} ${s.ok}/${s.total} rows ${res?.points?.length ?? 0}/${truth.points.length} silent=${s.wrongSilent} flagged=${s.wrongFlagged} miss=${s.missing} ${ms}ms`);
    if (opt.v) {
      truth.points.forEach((t, i) => {
        const r = res?.points?.[i];
        const show = (k) => (r && r[k] !== null ? r[k] : '·') + (r?.unsure?.[k] ? '?' : '') + (r && Math.abs(r[k] - t[k]) < 1e-6 ? '' : `≠${t[k]}`);
        console.log(`   P${i}: ${show('x')}  ${show('y')}  ${show('z')}`);
      });
    }
  }
}
console.log(`\n== ${engine}${opt.model ? ' ' + opt.model : ''}  (${((Date.now() - t0all) / 1000).toFixed(0)} s)`);
console.log('Stufe    Bilder  fehlerfrei  Werte richtig  falsch-unmarkiert  falsch-markiert  fehlend  ø Zeit');
for (const [k, a] of Object.entries(sum)) {
  console.log(`${k.padEnd(8)} ${String(a.n).padStart(6)}  ${String(a.perfect).padStart(4)} (${String(Math.round(100 * a.perfect / a.n)).padStart(3)}%)  ${(100 * a.ok / a.total).toFixed(1).padStart(6)}%  ${String(a.wrongSilent).padStart(10)}  ${String(a.wrongFlagged).padStart(14)}  ${String(a.missing).padStart(8)}  ${(a.ms / a.n / 1000).toFixed(2)} s`);
}
await eng.close();
