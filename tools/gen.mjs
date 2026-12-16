// Erzeugt künstliche Testfotos von Punkttabellen mit bekannten Werten.
//   node gen.mjs [anzahl=150] [seed=1]
// Ausgabe: ../testdata/synth/NNN.jpg + NNN.json  ({ points:[{x,y,z}], level, info })
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(import.meta.dirname, '../testdata/synth');
fs.mkdirSync(OUT, { recursive: true });
const N = +(process.argv[2] || 150);
let seed = +(process.argv[3] || 1);
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const range = (a, b) => a + rnd() * (b - a);

const SUP = '/System/Library/Fonts/Supplemental/';
const FONTS = [];
for (const [file, fam] of [
  ['Arial.ttf', 'Arial'], ['Arial Narrow.ttf', 'Arial Narrow'], ['Arial Bold.ttf', 'Arial Bold'],
  ['Courier New.ttf', 'Courier New'], ['DIN Alternate Bold.ttf', 'DIN Alternate'],
  ['DIN Condensed Bold.ttf', 'DIN Condensed'], ['Verdana.ttf', 'Verdana'], ['Tahoma.ttf', 'Tahoma'],
  ['Georgia.ttf', 'Georgia'], ['Trebuchet MS.ttf', 'Trebuchet MS'],
]) {
  if (fs.existsSync(SUP + file)) { GlobalFonts.registerFromPath(SUP + file, fam); FONTS.push(fam); }
}

function randValue() {
  const r = rnd();
  let v;
  if (r < 0.25) v = 0;
  else if (r < 0.7) v = Math.round(range(-300, 400));
  else v = Math.round(range(-300, 400) * 10) / 10;
  if (rnd() < 0.05) v = Math.round(range(-999, 999) * 100) / 100;
  return v || 0;
}

function makeTable() {
  const n = 3 + Math.floor(rnd() * 8); // 3..10 Punkte
  const points = Array.from({ length: n }, (_, i) => (i === 0 && rnd() < 0.6 ? { x: 0, y: 0, z: 0 } : { x: randValue(), y: randValue(), z: randValue() }));
  return { points, transposed: rnd() < 0.3, order: rnd() < 0.8 ? ['x', 'y', 'z'] : pick([['x', 'z', 'y'], ['y', 'z', 'x'], ['z', 'y', 'x']]), comma: rnd() < 0.35 };
}

function renderTable(t) {
  const font = pick(FONTS);
  const fs_ = Math.round(range(16, 34));
  const cw = Math.round(fs_ * range(3, 5.5)), lw = Math.round(fs_ * range(1.6, 2.6)), ch = Math.round(fs_ * range(1.4, 2));
  const line = pick([1, 1, 2, 2, 3]);
  const header = ['', ...t.order.map((k) => k.toUpperCase())];
  const rows = t.points.map((p, i) => [`P${i}`, ...t.order.map((k) => fmt(p[k], t.comma))]);
  let grid = [header, ...rows];
  if (t.transposed) grid = grid[0].map((_, c) => grid.map((r) => r[c]));
  const nr = grid.length, nc = grid[0].length;
  const colW = (c) => (c === 0 ? lw : cw * 0.6);
  const meas = createCanvas(10, 10).getContext('2d'); meas.font = `${fs_}px "${font}"`;
  const W = Array.from({ length: nc }, (_, c) => Math.max(colW(c), Math.max(...grid.map((r) => meas.measureText(r[c]).width)) + fs_ * range(0.8, 1.6)));
  const totalW = W.reduce((a, b) => a + b, 0), totalH = ch * nr;
  const cv = createCanvas(totalW + line * 2, totalH + line * 2);
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  g.strokeStyle = '#000'; g.lineWidth = line; g.fillStyle = '#000';
  const align = pick(['center', 'right', 'center']);
  let y = line / 2;
  for (let r = 0; r <= nr; r++) { g.beginPath(); g.moveTo(0, y + r * ch); g.lineTo(cv.width, y + r * ch); g.stroke(); }
  let x = line / 2;
  for (let c = 0; c <= nc; c++) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, cv.height); g.stroke(); x += W[c] || 0; }
  g.font = `${fs_}px "${font}"`; g.textBaseline = 'middle';
  x = line / 2;
  for (let c = 0; c < nc; c++) {
    for (let r = 0; r < nr; r++) {
      const s = grid[r][c];
      if (!s) continue;
      const isLabel = /^[PXYZ]/.test(s);
      g.textAlign = isLabel ? 'center' : align;
      const tx = g.textAlign === 'center' ? x + W[c] / 2 : x + W[c] - fs_ * 0.4;
      g.fillText(s, tx, line / 2 + r * ch + ch / 2 + 1);
    }
    x += W[c];
  }
  return { cv, font, fs_ };
}
const fmt = (v, comma) => { const s = String(v); return comma ? s.replace('.', ',') : s; };

// Tabelle auf "Zeichnung" setzen (anderes Zeug drumherum)
function onDrawing(tcv) {
  const W = Math.round(tcv.width * range(1.6, 3)), H = Math.round(tcv.height * range(1.6, 3));
  const cv = createCanvas(W, H); const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#000';
  for (let i = 0; i < 25; i++) { g.lineWidth = pick([1, 1, 2]); g.beginPath(); g.moveTo(range(0, W), range(0, H)); g.lineTo(range(0, W), range(0, H)); g.stroke(); }
  g.fillStyle = '#000';
  for (let i = 0; i < 12; i++) { g.font = `${Math.round(range(12, 26))}px "${pick(FONTS)}"`; g.fillText(pick(['DIN 3865', 'Rm=21mm', 'Ø15x2', 'A-A', '1:1', 'P3', '35,2', 'ISO 2768-mK', '87', 'Schweißnaht']), range(0, W * 0.9), range(20, H)); }
  const ox = Math.round(range(0, W - tcv.width)), oy = Math.round(range(0, H - tcv.height));
  g.fillStyle = '#fff'; g.fillRect(ox - 6, oy - 6, tcv.width + 12, tcv.height + 12);
  g.drawImage(tcv, ox, oy);
  return cv;
}

// ---- Fotoeffekte ----
function solve8(src, dst) { // Homographie aus 4 Punktpaaren
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let i = 0; i < 8; i++) {
    let m = i; for (let k = i + 1; k < 8; k++) if (Math.abs(A[k][i]) > Math.abs(A[m][i])) m = k;
    [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]];
    for (let k = 0; k < 8; k++) if (k !== i) { const f = A[k][i] / A[i][i]; for (let j = i; j < 8; j++) A[k][j] -= f * A[i][j]; b[k] -= f * b[i]; }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}
function photo(srcCv, level, fontPx) {
  const s = { easy: 0.4, medium: 1, hard: 1.7 }[level];
  const sw = srcCv.width, sh = srcCv.height;
  const [fa, fb] = { easy: [16, 34], medium: [13, 28], hard: [11, 22] }[level];
  const scale = range(fa, fb) / fontPx;
  let W = Math.round(sw * scale * 1.25), H = Math.round(sh * scale * 1.25);
  const j = () => range(-0.05, 0.05) * s;
  const cx = W * 0.1, cy = H * 0.1, w = W * 0.8, h = H * 0.8;
  const dst = [[cx + j() * W, cy + j() * H], [cx + w + j() * W, cy + j() * H], [cx + w + j() * W, cy + h + j() * H], [cx + j() * W, cy + h + j() * H]];
  // Drehung
  const ang = range(-4, 4) * s * Math.PI / 180, c = Math.cos(ang), sn = Math.sin(ang);
  for (const p of dst) { const dx = p[0] - W / 2, dy = p[1] - H / 2; p[0] = W / 2 + dx * c - dy * sn; p[1] = H / 2 + dx * sn + dy * c; }
  const xs = dst.map((p) => p[0]), ys = dst.map((p) => p[1]);
  const mx = Math.min(...xs), my = Math.min(...ys);
  const padX = (Math.max(...xs) - mx) * range(0.03, 0.12), padY = (Math.max(...ys) - my) * range(0.03, 0.15);
  for (const p of dst) { p[0] += padX - mx; p[1] += padY - my; }
  W = Math.round(Math.max(...xs) - mx + 2 * padX); H = Math.round(Math.max(...ys) - my + 2 * padY);
  const Hm = solve8(dst, [[0, 0], [sw, 0], [sw, sh], [0, sh]]); // Ziel → Quelle
  const sd = srcCv.getContext('2d').getImageData(0, 0, sw, sh).data;
  const out = new Uint8ClampedArray(W * H * 4);
  // Hintergrund (Tisch / Monitorrand) und Beleuchtung
  const bg = [range(60, 200), range(60, 200), range(60, 200)];
  const tint = level === 'easy' ? [1, 1, 1] : [range(0.85, 1), range(0.85, 1), range(0.8, 1.05)];
  const gx = range(-1, 1), gy = range(-1, 1), gAmp = range(0, 0.35) * s;
  const lo = range(0, 50) * s, hi = 255 - range(0, 45) * s; // Kontrast
  const moire = level !== 'easy' && rnd() < 0.5 ? { f: range(0.6, 1.4), a: range(6, 22) * s, ang: range(0, Math.PI) } : null;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = Hm[6] * x + Hm[7] * y + 1;
      const u = (Hm[0] * x + Hm[1] * y + Hm[2]) / d, v = (Hm[3] * x + Hm[4] * y + Hm[5]) / d;
      let val;
      if (u < 0 || v < 0 || u >= sw - 1 || v >= sh - 1) val = null;
      else {
        const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
        const i = (y0 * sw + x0) * 4;
        val = (sd[i] * (1 - fx) + sd[i + 4] * fx) * (1 - fy) + (sd[i + sw * 4] * (1 - fx) + sd[i + sw * 4 + 4] * fx) * fy;
      }
      const light = 1 - gAmp * (0.5 + 0.5 * ((gx * (x / W - 0.5) + gy * (y / H - 0.5)) * 2));
      const o = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) {
        let p = val === null ? bg[k] : lo + (val / 255) * (hi - lo);
        p = p * light * tint[k];
        if (moire) p += moire.a * Math.sin((x * Math.cos(moire.ang) + y * Math.sin(moire.ang)) * moire.f + k);
        p += (rnd() - 0.5) * 2 * range(0, 14) * s;
        out[o + k] = p;
      }
      out[o + 3] = 255;
    }
  }
  const cv = createCanvas(W, H);
  const g = cv.getContext('2d');
  g.putImageData(new (g.getImageData(0, 0, 1, 1).constructor)(out, W, H), 0, 0);
  // Unschärfe
  const blur = range(0, 0.9) * s;
  if (blur > 0.3) { const c2 = createCanvas(W, H); const g2 = c2.getContext('2d'); g2.filter = `blur(${blur.toFixed(2)}px)`; g2.drawImage(cv, 0, 0); return c2; }
  return cv;
}

const levels = ['easy', 'medium', 'hard'];
for (let i = 0; i < N; i++) {
  const level = levels[i % 3];
  const t = makeTable();
  const { cv: tcv, font, fs_ } = renderTable(t);
  const drawing = rnd() < 0.35;
  const base = drawing ? onDrawing(tcv) : tcv;
  const img = photo(base, level, fs_);
  const q = Math.round(range(55, 92));
  const id = String(i).padStart(3, '0');
  fs.writeFileSync(path.join(OUT, id + '.jpg'), img.encodeSync('jpeg', q));
  fs.writeFileSync(path.join(OUT, id + '.json'), JSON.stringify({ points: t.points, level, info: { font, transposed: t.transposed, order: t.order.join(''), comma: t.comma, drawing, jpeg: q } }));
}
console.log(`${N} Bilder in ${OUT}`);
