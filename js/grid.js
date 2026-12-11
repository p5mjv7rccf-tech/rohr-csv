// Tabellen-Erkennung über die Tabellenlinien.
//
// 1. Bild in Schwarz/Weiß umwandeln (mit Ausgleich von Schatten/ungleichem Licht).
// 2. Lange waagerechte und senkrechte Linien verfolgen – auch wenn sie schräg sind oder
//    durch Perspektive unterschiedlich geneigt (Handyfoto). Jede Linie wird als Gerade
//    y = a + b·x (bzw. x = c + d·y) beschrieben.
// 3. Aus den Schnittpunkten ergeben sich die Zellen der Tabelle (Anzahl Zeilen/Spalten).
// 4. Die Linien werden aus dem Bild entfernt, jede Zelle kann einzeln gelesen werden.
//
// Arbeitet auf reinen Pixel-Arrays, damit es im Browser und im Test (Node) gleich läuft.

// ---------- Schwarz/Weiß ----------

function otsu(gray) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/** Hintergrundhelligkeit je Kachel schätzen und herausrechnen (Schatten, Lichtverlauf). */
function flatten(gray, w, h) {
  const bs = Math.max(16, Math.round(Math.min(w, h) / 20));
  const gw = Math.ceil(w / bs), gh = Math.ceil(h / bs);
  const bg = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const vals = [];
      for (let y = gy * bs; y < Math.min(h, (gy + 1) * bs); y += 2) {
        for (let x = gx * bs; x < Math.min(w, (gx + 1) * bs); x += 2) vals.push(gray[y * w + x]);
      }
      vals.sort((a, b) => a - b);
      bg[gy * gw + gx] = vals[Math.floor(vals.length * 0.9)] || 255;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, y / bs - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, x / bs - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
      const b = (bg[y0 * gw + x0] * (1 - tx) + bg[y0 * gw + x1] * tx) * (1 - ty)
        + (bg[y1 * gw + x0] * (1 - tx) + bg[y1 * gw + x1] * tx) * ty;
      const v = b > 0 ? (gray[y * w + x] / b) * 255 : 255;
      out[y * w + x] = v > 255 ? 255 : v;
    }
  }
  return out;
}

/** RGBA → { bin (1 = dunkel), w, h }. Leichtes Weichzeichnen glättet Moiré bei Bildschirmfotos. */
export function binarize(img) {
  const { width: w, height: h, data } = img;
  const g0 = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < g0.length; i += 4, j++) {
    g0[j] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  }
  // 3x3-Mittelwert
  const g1 = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += g0[yy * w + xx]; n++;
        }
      }
      g1[y * w + x] = s / n;
    }
  }
  const gray = flatten(g1, w, h);
  const thr = Math.min(otsu(gray), 215);
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = gray[i] < thr ? 1 : 0;
  return { bin, w, h };
}

// ---------- Linien finden ----------

/**
 * Verfolgt Linien in einer Richtung. Für "h": von links nach rechts, die y-Position darf
 * pro Schritt um 1 Pixel wandern (schräge Linien). Kleine Lücken werden überbrückt.
 * Gibt Segmente mit Geradengleichung zurück: pos = a + b·t (t = x bei "h", t = y bei "v").
 */
function traceSegments(bin, w, h, dir, minSeg) {
  const H = dir === 'h';
  const len = H ? w : h;      // Laufrichtung
  const cross = H ? h : w;    // Querrichtung
  const at = H ? (t, p) => bin[p * w + t] : (t, p) => bin[t * w + p];
  const visited = new Uint8Array(w * h);
  const vIdx = H ? (t, p) => p * w + t : (t, p) => t * w + p;
  const segs = [];
  for (let p0 = 0; p0 < cross; p0++) {
    for (let t0 = 0; t0 < len; t0++) {
      if (!at(t0, p0) || visited[vIdx(t0, p0)]) continue;
      // nur am Linienanfang starten (links/oben davon hell)
      if (t0 > 0 && at(t0 - 1, p0)) continue;
      const pts = [[t0, p0]];
      let t = t0, p = p0, gap = 0;
      while (t + 1 < len) {
        t++;
        let np = -1;
        if (at(t, p)) np = p;
        else if (p > 0 && at(t, p - 1)) np = p - 1;
        else if (p < cross - 1 && at(t, p + 1)) np = p + 1;
        if (np >= 0) { p = np; gap = 0; pts.push([t, p]); } else if (++gap > 4) break;
      }
      for (const [tt, pp] of pts) visited[vIdx(tt, pp)] = 1;
      const span = pts[pts.length - 1][0] - pts[0][0];
      if (span < minSeg) continue;
      const seg = fitSegment(pts);
      seg.pts = pts;
      seg.dir = dir;
      segs.push(seg);
    }
  }
  return segs;
}

function fitSegment(pts) {
  let st = 0, sp = 0, stt = 0, stp = 0;
  const n = pts.length;
  for (const [t, p] of pts) { st += t; sp += p; stt += t * t; stp += t * p; }
  const den = n * stt - st * st;
  const b = den ? (n * stp - st * sp) / den : 0;
  const a = (sp - b * st) / n;
  return { a, b, t0: pts[0][0], t1: pts[pts.length - 1][0], n };
}
const posAt = (L, t) => L.a + L.b * t;

/** Teilstücke derselben Linie (durch Lücken/dicke Linien mehrfach gefunden) zusammenfassen. */
function mergeSegments(segs, tol) {
  const sorted = [...segs].sort((p, q) => posAt(p, (p.t0 + p.t1) / 2) - posAt(q, (q.t0 + q.t1) / 2));
  const lines = [];
  for (const s of sorted) {
    let merged = false;
    for (const L of lines) {
      const tm = (Math.max(L.t0, s.t0) + Math.min(L.t1, s.t1)) / 2;
      const tA = Math.min(L.t0, s.t0), tB = Math.max(L.t1, s.t1);
      const close = Math.abs(posAt(L, tA) - posAt(s, tA)) < tol
        && Math.abs(posAt(L, tB) - posAt(s, tB)) < tol
        && Math.abs(posAt(L, tm) - posAt(s, tm)) < tol;
      if (!close) continue;
      // gewichtet mitteln
      const wl = L.t1 - L.t0 + 1, ws = s.t1 - s.t0 + 1;
      const tc = (tA + tB) / 2;
      const pc = (posAt(L, tc) * wl + posAt(s, tc) * ws) / (wl + ws);
      L.b = (L.b * wl + s.b * ws) / (wl + ws);
      L.a = pc - L.b * tc;
      L.t0 = tA; L.t1 = tB;
      L.cover = (L.cover || wl) + ws;
      L.segs.push(s);
      merged = true;
      break;
    }
    if (!merged) lines.push({ ...s, cover: s.t1 - s.t0 + 1, segs: [s] });
  }
  return lines;
}

/** Schnittpunkt einer waagerechten (y = a + b·x) mit einer senkrechten Linie (x = c + d·y). */
function intersect(hL, vL) {
  // x = c + d (a + b x)  →  x (1 - d b) = c + d a
  const x = (vL.a + vL.b * hL.a) / (1 - vL.b * hL.b);
  const y = hL.a + hL.b * x;
  return { x, y };
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Fasst nahe parallele Linien zu einer zusammen; die Einzellinien bleiben zum Entfernen erhalten. */
function clusterParallel(lines, ctol, tMid) {
  const sorted = [...lines].sort((p, q) => posAt(p, tMid) - posAt(q, tMid));
  const groups = [];
  for (const L of sorted) {
    const g = groups[groups.length - 1];
    const overlap = g && Math.min(g.t1, L.t1) - Math.max(g.t0, L.t0) > -ctol * 4;
    if (g && overlap && Math.abs(posAt(L, tMid) - posAt(g, tMid)) < ctol) {
      const wl = g.cover, ws = L.cover;
      const tc = tMid;
      const pc = (posAt(g, tc) * wl + posAt(L, tc) * ws) / (wl + ws);
      g.b = (g.b * wl + L.b * ws) / (wl + ws);
      g.a = pc - g.b * tc;
      const span0 = g.t1 - g.t0;
      g.t0 = Math.min(g.t0, L.t0); g.t1 = Math.max(g.t1, L.t1);
      g.cover = Math.min(g.t1 - g.t0 + 1, Math.max(g.cover, L.cover) + Math.max(0, (g.t1 - g.t0) - span0));
      g.members.push(L);
    } else {
      groups.push({ ...L, members: [L] });
    }
  }
  return groups;
}

/**
 * Sucht das Tabellengitter. Rückgabe: { rows, cols, cells: [[{x0,y0,x1,y1}]], hLines, vLines }
 * oder null, wenn kein Gitter mit mindestens 2×2 Zellen gefunden wurde.
 */
export function detectGrid({ bin, w, h }) {
  const minSeg = Math.max(25, Math.round(Math.min(w, h) * 0.03));
  const tol = Math.max(4, Math.round(Math.min(w, h) * 0.006));
  // Dicke Linien werden mehrfach gefunden (beide Kanten, Moiré) → nahe Parallelen bündeln
  const clusterTol = Math.max(8, Math.round(Math.min(w, h) * 0.02));

  let hl = clusterParallel(mergeSegments(traceSegments(bin, w, h, 'h', minSeg), tol), clusterTol, w / 2)
    .filter((L) => L.t1 - L.t0 > Math.max(80, w * 0.15) && L.cover > 0.6 * (L.t1 - L.t0));

  // Zeilenhöhe aus den waagerechten Linien
  const hPos = hl.map((L) => posAt(L, w / 2)).sort((a, b) => a - b);
  const gaps = hPos.slice(1).map((v, i) => v - hPos[i]).filter((g) => g > clusterTol);
  const rowH = median(gaps) || h * 0.1;

  // Senkrechte Linien: nur durchgehende Stücke, die länger als Ziffern sind
  // (sonst ergeben untereinander stehende Ziffern eine "Linie").
  const vMinSeg = Math.max(minSeg, Math.round(rowH * 0.75));
  let vl = clusterParallel(mergeSegments(traceSegments(bin, w, h, 'v', vMinSeg), tol), clusterTol, h / 2)
    .filter((L) => L.t1 - L.t0 > Math.max(1.6 * rowH, 40) && L.cover > 0.6 * (L.t1 - L.t0));

  // Nur Linien behalten, die sich mit mindestens 2 Linien der anderen Richtung kreuzen.
  const slack = Math.max(tol * 3, rowH * 0.25);
  const crosses = (H, V) => {
    const p = intersect(H, V);
    return p.x >= H.t0 - slack && p.x <= H.t1 + slack && p.y >= V.t0 - slack && p.y <= V.t1 + slack;
  };
  for (let iter = 0; iter < 3; iter++) {
    hl = hl.filter((H) => vl.filter((V) => crosses(H, V)).length >= 2);
    vl = vl.filter((V) => hl.filter((H) => crosses(H, V)).length >= 2);
  }
  if (hl.length < 2 || vl.length < 2) return null;

  // Zusammenhängende Gitter bilden und das größte nehmen.
  const comps = [];
  const seenH = new Set(), seenV = new Set();
  for (const start of hl) {
    if (seenH.has(start)) continue;
    const ch = new Set([start]), cv = new Set();
    const queue = [['h', start]];
    seenH.add(start);
    while (queue.length) {
      const [kind, L] = queue.pop();
      if (kind === 'h') {
        for (const V of vl) if (!seenV.has(V) && crosses(L, V)) { seenV.add(V); cv.add(V); queue.push(['v', V]); }
      } else {
        for (const H of hl) if (!seenH.has(H) && crosses(H, L)) { seenH.add(H); ch.add(H); queue.push(['h', H]); }
      }
    }
    comps.push({ h: [...ch], v: [...cv] });
  }
  comps.sort((p, q) => (q.h.length - 1) * (q.v.length - 1) - (p.h.length - 1) * (p.v.length - 1));
  const best = comps[0];
  if (!best || best.h.length < 2 || best.v.length < 2) return null;

  const H = best.h.sort((p, q) => posAt(p, w / 2) - posAt(q, w / 2));
  const V = best.v.sort((p, q) => posAt(p, h / 2) - posAt(q, h / 2));

  const thick = Math.max(3, Math.round(rowH * 0.08));
  const cells = [];
  for (let r = 0; r < H.length - 1; r++) {
    const row = [];
    for (let c = 0; c < V.length - 1; c++) {
      const p00 = intersect(H[r], V[c]), p01 = intersect(H[r], V[c + 1]);
      const p10 = intersect(H[r + 1], V[c]), p11 = intersect(H[r + 1], V[c + 1]);
      // Innenrechteck der (leicht schiefen) Zelle, mit Abstand zu den Linien
      const x0 = Math.max(p00.x, p10.x) + thick + 2;
      const x1 = Math.min(p01.x, p11.x) - thick - 2;
      const y0 = Math.max(p00.y, p01.y) + thick + 2;
      const y1 = Math.min(p10.y, p11.y) - thick - 2;
      row.push({ x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1) });
    }
    cells.push(row);
  }
  return { rows: H.length - 1, cols: V.length - 1, cells, hLines: H, vLines: V, rowH };
}

/** Entfernt die gefundenen Gitterlinien (und alle anderen langen Linien) aus dem Bild. */
export function eraseLines({ bin, w, h }, grid) {
  const out = new Uint8Array(bin);
  if (!grid) return out;
  const maxHalf = Math.max(3, Math.round(grid.rowH * 0.07));
  const clearAt = (H, t, p) => {
    // Quer zur Linie: dunkle Pixel um den Linienpunkt löschen (Linienstärke)
    const get = H ? (q) => out[q * w + t] : (q) => out[t * w + q];
    const set = H ? (q) => { out[q * w + t] = 0; } : (q) => { out[t * w + q] = 0; };
    const lim = H ? h : w;
    let lo = p, hi = p;
    while (lo - 1 >= 0 && p - (lo - 1) <= maxHalf && get(lo - 1)) lo--;
    while (hi + 1 < lim && (hi + 1) - p <= maxHalf && get(hi + 1)) hi++;
    for (let q = Math.max(0, lo - 1); q <= Math.min(lim - 1, hi + 1); q++) set(q);
  };
  for (const [lines, H] of [[grid.hLines, true], [grid.vLines, false]]) {
    for (const G of lines) {
      for (const L of G.members || [G]) {
        for (const S of L.segs || []) {
          // nur Punkte nahe der Geraden löschen – so bleibt Schrift neben der Linie stehen
          for (const [t, p] of S.pts) if (Math.abs(p - posAt(G, t)) <= maxHalf + 2) clearAt(H, t, p);
        }
      }
    }
  }
  return out;
}

/** Anteil dunkler Pixel in einer Zelle (zum Überspringen leerer Zellen). */
export function inkInfo(bin, w, rect) {
  let n = 0, minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let y = rect.y0; y <= rect.y1; y++) {
    for (let x = rect.x0; x <= rect.x1; x++) {
      if (bin[y * w + x]) {
        n++;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  return { n, box: n ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null };
}

/**
 * Schneidet eine Zelle aus, skaliert sie so, dass die Schrift ~targetH Pixel hoch ist,
 * und gibt ein RGBA-Bild mit weißem Rand zurück (für die Texterkennung).
 */
export function cellImage(bin, w, h, rect, targetH = 36) {
  const info = inkInfo(bin, w, rect);
  if (!info.box) return null;
  // auf den Inhalt zuschneiden (plus etwas Rand)
  const b = info.box;
  const inkH = b.y1 - b.y0 + 1;
  const scale = Math.min(4, Math.max(0.3, targetH / Math.max(8, inkH)));
  const pad = Math.round(targetH * 0.6);
  const sw = b.x1 - b.x0 + 1, sh = b.y1 - b.y0 + 1;
  const ow = Math.round(sw * scale) + 2 * pad, oh = Math.round(sh * scale) + 2 * pad;
  const data = new Uint8ClampedArray(ow * oh * 4).fill(255);
  for (let y = 0; y < oh - 2 * pad; y++) {
    const sy = b.y0 + Math.min(sh - 1, Math.floor(y / scale));
    for (let x = 0; x < ow - 2 * pad; x++) {
      const sx = b.x0 + Math.min(sw - 1, Math.floor(x / scale));
      if (bin[sy * w + sx]) {
        const i = ((y + pad) * ow + (x + pad)) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }
  }
  return { data, width: ow, height: oh, ink: info.n };
}
