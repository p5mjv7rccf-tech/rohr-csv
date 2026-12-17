// Baut aus erkannten Wörtern (mit Position) die Punkttabelle – ohne Tabellenlinien.
// Gedacht für PaddleOCR, das einzelne Wörter zuverlässig mit Rahmen liefert.
//
// Idee:
//  1. Die Punktnamen P0, P1, … liegen auf einer Linie (Spalte bzw. bei gedrehten
//     Tabellen Zeile). Diese Linie wird gesucht – sie gibt auch die Schräglage des Fotos.
//  2. Alle Wörter werden in ein gedrehtes Koordinatensystem gebracht:
//     v = entlang der Punktnamen, u = quer dazu (Richtung der Werte).
//  3. Wörter mit ähnlichem v gehören zu einem Punkt, Wörter mit überlappendem u zu
//     einer Achse. Die Überschriften X/Y/Z stehen vor dem ersten Punkt.
//
// Eingabe: words = [{ text, conf, x0, y0, x1, y1 }]
// Ausgabe: wie parseTable: { points, transposed, warnings, bbox, rowH } oder null

import { classifyWord } from './parse.js';

const med = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export function assembleTable(words) {
  const items = words.map((w) => {
    const k = classifyWord(w.text);
    return k ? { ...w, ...k, cx: (w.x0 + w.x1) / 2, cy: (w.y0 + w.y1) / 2, h: Math.min(w.y1 - w.y0, w.x1 - w.x0) } : null;
  }).filter(Boolean);
  const labels = items.filter((w) => w.kind === 'P');
  if (labels.length < 2) return null;
  const charH = med(items.map((w) => w.h)) || 10;

  const nums0 = items.filter((w) => w.kind === 'num');
  // 1. Linie der Punktnamen: das Paar, auf dessen Verbindung die meisten Namen in
  //    richtiger Reihenfolge liegen.
  let best = null;
  for (let i = 0; i < labels.length; i++) {
    for (let j = 0; j < labels.length; j++) {
      const a = labels[i], b = labels[j];
      if (b.idx <= a.idx) continue;
      let dx = b.cx - a.cx, dy = b.cy - a.cy;
      const L = Math.hypot(dx, dy);
      if (L < charH) continue;
      dx /= L; dy /= L;
      const on = labels.filter((c) => Math.abs((c.cx - a.cx) * dy - (c.cy - a.cy) * dx) < charH * 0.9);
      // Reihenfolge entlang der Linie muss zu den Nummern passen
      const sorted = [...on].sort((p, q) => ((p.cx - a.cx) * dx + (p.cy - a.cy) * dy) - ((q.cx - a.cx) * dx + (q.cy - a.cy) * dy));
      let mono = 0;
      for (let k = 1; k < sorted.length; k++) if (sorted[k].idx > sorted[k - 1].idx) mono++;
      const uniq = new Set(on.map((c) => c.idx)).size;
      // Tabellenzeilen haben Zahlen neben dem Namen, Namen in der Skizze meist nicht
      let withNums = 0;
      for (const c of on) {
        const hit = nums0.some((n) => Math.abs((n.cx - c.cx) * dx + (n.cy - c.cy) * dy) < charH * 0.7
          && Math.hypot(n.cx - c.cx, n.cy - c.cy) < charH * 40 && Math.hypot(n.cx - c.cx, n.cy - c.cy) > charH * 0.8);
        if (hit) withNums++;
      }
      const score = uniq + mono * 0.5 + withNums * 0.8;
      if (!best || score > best.score) best = { score, a, dx, dy, on };
    }
  }
  if (!best || best.on.length < 2) return null;
  const { dx, dy } = best;
  const transposed = Math.abs(dx) > Math.abs(dy);
  // Koordinaten: v entlang der Namen, u quer dazu (normal: nach rechts, gedreht: nach unten)
  const ux = transposed ? -dy : dy, uy = transposed ? dx : -dx; // senkrecht zu den Namen
  const V = (x, y) => x * dx + y * dy;
  const U = (x, y) => x * ux + y * uy;
  for (const w of items) {
    const us = [U(w.x0, w.y0), U(w.x1, w.y0), U(w.x0, w.y1), U(w.x1, w.y1)];
    const vs = [V(w.x0, w.y0), V(w.x1, w.y0), V(w.x0, w.y1), V(w.x1, w.y1)];
    w.u0 = Math.min(...us); w.u1 = Math.max(...us); w.v0 = Math.min(...vs); w.v1 = Math.max(...vs);
    // Erkennungsrahmen sind großzügig gepolstert → auf die Schrift verkleinern
    const shrink = Math.min((w.v1 - w.v0) * 0.3, (w.u1 - w.u0) * 0.3);
    w.u0 += shrink; w.u1 -= shrink;
    w.u = (w.u0 + w.u1) / 2; w.v = (w.v0 + w.v1) / 2;
  }
  // Doppelte Namen (z. B. ein "P3" aus der Zeichnung): je Nummer den passendsten behalten
  let lab = best.on;
  {
    const n = lab.length;
    const mi = lab.reduce((t, l) => t + l.idx, 0) / n, mv = lab.reduce((t, l) => t + l.v, 0) / n;
    let sxy = 0, sxx = 0;
    for (const l of lab) { sxy += (l.idx - mi) * (l.v - mv); sxx += (l.idx - mi) ** 2; }
    const slope = sxx ? sxy / sxx : charH * 2;
    const pred = (i) => mv + slope * (i - mi);
    const byIdx = new Map();
    for (const l of lab) {
      const o = byIdx.get(l.idx);
      if (!o || Math.abs(l.v - pred(l.idx)) < Math.abs(o.v - pred(o.idx))) byIdx.set(l.idx, l);
    }
    lab = [...byIdx.values()].sort((p, q) => p.v - q.v);
  }
  if (lab.length < 2) return null;
  // Abstand zwischen zwei Punkten
  const steps = [];
  for (let k = 1; k < lab.length; k++) {
    const di = lab[k].idx - lab[k - 1].idx;
    if (di > 0) steps.push((lab[k].v - lab[k - 1].v) / di);
  }
  const pitch = med(steps) || charH * 2;
  // Falsch gelesene Nummern ("P6" statt "P4") an der Lage erkennen und korrigieren
  {
    const pos = (l) => Math.round((l.v - lab[0].v) / pitch);
    const offs = new Map();
    for (const l of lab) { const o = l.idx - pos(l); offs.set(o, (offs.get(o) || 0) + 1); }
    const off = [...offs.entries()].sort((p, q) => q[1] - p[1])[0][0];
    const fixed = new Map();
    for (const l of lab) {
      const idx = Math.max(0, off + pos(l));
      if (idx !== l.idx) { l.idx = idx; l.fixed = true; }
      if (!fixed.has(idx) || !l.fixed) fixed.set(idx, l);
    }
    lab = [...fixed.values()].sort((p, q) => p.v - q.v);
    if (lab.length < 2) return null;
  }
  const labU1 = med(lab.map((l) => l.u1));

  // Index zu einer v-Position: über die nächsten bekannten Namen interpolieren
  const idxAt = (v) => {
    let lo = null, hi = null;
    for (const l of lab) { if (l.v <= v) lo = l; else if (!hi) hi = l; }
    if (lo && hi) return lo.idx + ((v - lo.v) / (hi.v - lo.v)) * (hi.idx - lo.idx);
    if (lo) return lo.idx + (v - lo.v) / pitch;
    return hi.idx - (hi.v - v) / pitch;
  };
  let minIdx = lab[0].idx, maxIdx = lab[lab.length - 1].idx;
  const vFirst = lab[0].v - minIdx * pitch, vLast = lab[lab.length - 1].v + 2 * pitch;

  // 2. Zahlen den Punkten zuordnen (hinter den Namen, innerhalb ±½ Abstand)
  const nums = items.filter((w) => w.kind === 'num' && w.u0 > labU1 - charH * 0.3
    && w.v > vFirst - pitch * 3 && w.v < vLast + pitch * 3);
  // Zeilen können gegenüber der Namensspalte schräg laufen (Perspektive, Scherung):
  // Neigung suchen, bei der die Zahlen am besten auf den Zeilen der Namen liegen.
  const labUc = med(lab.map((l) => l.u));
  let bestS = 0, bestCost = Infinity;
  for (let sl = -0.3; sl <= 0.3001; sl += 0.005) {
    let cost = 0;
    for (const n of nums) { const f = idxAt(n.v - sl * (n.u - labUc)); cost += Math.min(0.25, (f - Math.round(f)) ** 2); }
    cost += Math.abs(sl) * 0.01 * nums.length; // bei Gleichstand: gerade bevorzugen
    if (cost < bestCost) { bestCost = cost; bestS = sl; }
  }
  for (const n of nums) { n.v = n.v - bestS * (n.u - labUc); n.row = Math.round(idxAt(n.v)); }
  // Punkte ohne lesbaren Namen am Anfang/Ende (z. B. P0 nicht erkannt): Zeilen mit Zahlen übernehmen
  {
    const perRow = new Map();
    for (const n of nums) perRow.set(n.row, (perRow.get(n.row) || 0) + 1);
    while (minIdx > 0 && (perRow.get(minIdx - 1) || 0) >= 2) minIdx--;
    while ((perRow.get(maxIdx + 1) || 0) >= 2 && maxIdx - lab[lab.length - 1].idx < 1) maxIdx++;
  }
  const rowsMap = new Map();
  for (const n of nums) {
    if (n.row < minIdx || n.row > maxIdx) continue;
    if (!rowsMap.has(n.row)) rowsMap.set(n.row, []);
    rowsMap.get(n.row).push(n);
  }
  for (const r of rowsMap.values()) r.sort((p, q) => p.u - q.u);

  // 3. Spalten: Anzahl Werte je Punkt (häufigste), Lage der Spalten aus vollständigen Punkten
  const cnt = new Map();
  for (const r of rowsMap.values()) cnt.set(r.length, (cnt.get(r.length) || 0) + 1);
  let K = [...cnt.entries()].sort((p, q) => q[1] - p[1] || Math.abs(p[0] - 3) - Math.abs(q[0] - 3))[0]?.[0] || 0;
  // Eine Punkttabelle hat (mindestens) X, Y, Z: fehlt eine Spalte in den meisten Zeilen
  // (Zahlen übersehen), aber einzelne Zeilen sind vollständig, gilt deren Spaltenzahl.
  if (K < 3 && cnt.has(3)) K = 3;
  if (!K) return null;
  const full = [...rowsMap.values()].filter((r) => r.length === K);
  const colModel = Array.from({ length: K }, (_, j) => {
    const pts = full.map((r) => [r[j].v, r[j].u]);
    const n = pts.length, mv = pts.reduce((t, p) => t + p[0], 0) / n, mu = pts.reduce((t, p) => t + p[1], 0) / n;
    let sxy = 0, sxx = 0;
    for (const [v, u] of pts) { sxy += (v - mv) * (u - mu); sxx += (v - mv) ** 2; }
    const b2 = n >= 3 && sxx > 0 ? sxy / sxx : 0;
    return (v) => mu + b2 * (v - mv);
  });
  const spacingAt = (v) => {
    if (K < 2) return charH * 6;
    let m = Infinity;
    for (let j = 1; j < K; j++) m = Math.min(m, colModel[j](v) - colModel[j - 1](v));
    return Math.max(m, charH);
  };
  const nearestCol = (u, v) => {
    let bj = -1, bd = Infinity;
    for (let j = 0; j < K; j++) { const d = Math.abs(u - colModel[j](v)); if (d < bd) { bd = d; bj = j; } }
    return bd < spacingAt(v) * 0.6 ? bj : -1;
  };
  const good = Array.from({ length: K }, () => ({ items: [] }));
  for (const r of rowsMap.values()) {
    if (r.length === K) r.forEach((w, j) => good[j].items.push(w));
    else for (const w of r) { const j = nearestCol(w.u, w.v); if (j >= 0) good[j].items.push(w); }
  }

  // Überschriften X/Y/Z: vor dem ersten Punkt, über einer Spalte
  const warnings = [];
  // "2" in der Kopfzeile ist fast immer ein falsch gelesenes Z
  const axes = items.map((w) => (w.kind === 'num' && /^2$/.test(String(w.text).trim()) ? { ...w, kind: 'axis', axis: 'Z' } : w))
    .filter((w) => w.kind === 'axis').map((w) => ({ ...w, v: w.v - bestS * (w.u - labUc) }))
    .filter((w) => w.v < vFirst - pitch * 0.4 && w.v > vFirst - pitch * 3);
  const colOf = {};
  for (const ax of axes) {
    const bi = nearestCol(ax.u, ax.v);
    if (bi >= 0 && colOf[ax.axis] === undefined && !Object.values(colOf).includes(bi)) colOf[ax.axis] = bi;
  }
  const missing = ['X', 'Y', 'Z'].filter((a) => colOf[a] === undefined);
  if (missing.length) {
    const free = good.map((_, i) => i).filter((i) => !Object.values(colOf).includes(i));
    for (const a of missing) {
      const i = ['X', 'Y', 'Z'].indexOf(a);
      const leftKnown = ['X', 'Y', 'Z'].slice(0, i).map((k) => colOf[k]).filter((v) => v !== undefined);
      const minC = leftKnown.length ? Math.max(...leftKnown) : -1;
      let p = free.findIndex((c) => c > minC);
      if (p < 0) p = 0;
      if (free.length) colOf[a] = free.splice(p, 1)[0];
    }
    if (missing.length > 1) {
      warnings.push(transposed
        ? 'Die Beschriftungen X/Y/Z wurden nicht alle erkannt – Reihenfolge X, Y, Z von oben nach unten angenommen. Bitte prüfen.'
        : 'Die Beschriftungen X/Y/Z wurden nicht alle erkannt – Reihenfolge X, Y, Z von links nach rechts angenommen. Bitte prüfen.');
    }
  }
  if (transposed) warnings.push('Die Tabelle war gedreht (Punkte nebeneinander) und wurde automatisch umgedreht.');

  // 4. Punkte
  const points = [];
  for (let i = minIdx; i <= maxIdx; i++) {
    const pt = { name: `P${i - minIdx}`, x: null, y: null, z: null, unsure: { x: false, y: false, z: false } };
    for (const a of ['X', 'Y', 'Z']) {
      const k = a.toLowerCase();
      const c = good[colOf[a]];
      const hits = c ? c.items.filter((w) => w.row === i) : [];
      if (!hits.length) { pt.unsure[k] = true; continue; }
      hits.sort((p, q) => (q.conf ?? 0) - (p.conf ?? 0));
      pt[k] = hits[0].value;
      pt.unsure[k] = (hits[0].conf ?? 100) < 90 || hits.length > 1;
    }
    if (!lab.some((l) => l.idx === i && !l.fixed)) pt.unsureName = true;
    points.push(pt);
  }
  if (minIdx !== 0) warnings.push('Die Zeile P0 wurde nicht gefunden – bitte prüfen, ob oben ein Punkt fehlt.');
  for (const p of points) {
    const miss = ['x', 'y', 'z'].filter((k) => p[k] === null).map((k) => k.toUpperCase());
    if (miss.length) warnings.push(`${p.name}: ${miss.join(', ')} nicht lesbar – bitte nachtragen.`);
  }
  if (points.some((p) => ['x', 'y', 'z'].some((k) => p[k] !== null && p.unsure[k]))) {
    warnings.push('Gelb markierte Werte waren nicht eindeutig lesbar – bitte mit der Zeichnung vergleichen.');
  }
  // Lücken: wo eine Zahl stehen müsste (Bildkoordinaten), damit sie gezielt nachgelesen werden kann
  const holes = [];
  {
    const colItems = good.map((c) => c.items);
    const left = colItems.map((c) => (c.length ? Math.min(...c.map((w) => w.u0)) : null));
    const right = colItems.map((c) => (c.length ? Math.max(...c.map((w) => w.u1)) : null));
    const vOfIdx = (i) => {
      const l = lab.find((x) => x.idx === i);
      if (l) return l.v;
      let lo = null, hi = null;
      for (const x of lab) { if (x.idx < i) lo = x; else if (x.idx > i && !hi) hi = x; }
      if (lo && hi) return lo.v + ((i - lo.idx) / (hi.idx - lo.idx)) * (hi.v - lo.v);
      return lo ? lo.v + (i - lo.idx) * pitch : hi.v - (hi.idx - i) * pitch;
    };
    points.forEach((pt, pi) => {
      for (const a of ['X', 'Y', 'Z']) {
        const k = a.toLowerCase(), j = colOf[a];
        if (j === undefined || left[j] === null) continue;
        const v = vOfIdx(minIdx + pi);
        const nextL = left.filter((x, jj) => x !== null && x > left[j] + charH && jj !== j);
        const uL = left[j] - charH * 0.4;
        const uR = nextL.length ? Math.min(...nextL) - charH * 0.25 : Math.max(right[j], left[j] + charH * 4) + charH * 1.2;
        const hv = pitch * 0.45;
        const corners = [[uL, v - hv], [uR, v - hv], [uL, v + hv], [uR, v + hv]].map(([u, vv]) => {
          const vr = vv + bestS * (u - labUc);
          return [vr * dx + u * ux, vr * dy + u * uy];
        });
        const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
        holes.push({ pi, k, box: { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) } });
      }
    });
  }
  // Umriss (in Bildkoordinaten) für den Zuschnitt
  const all = [...lab, ...good.flatMap((c) => c.items)];
  const bbox = { x0: Math.min(...all.map((w) => w.x0)), y0: Math.min(...all.map((w) => w.y0)), x1: Math.max(...all.map((w) => w.x1)), y1: Math.max(...all.map((w) => w.y1)) };
  return { points, transposed, warnings, bbox, rowH: pitch, holes };
}
