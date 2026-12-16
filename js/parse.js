// Liest aus den erkannten Wörtern (Texterkennung) die Punkttabelle P0..Pn mit X/Y/Z.
// Funktioniert für normale Tabellen (Punkte untereinander, X/Y/Z oben) und für
// gedrehte Tabellen (Punkte nebeneinander, X/Y/Z links). Die Zuordnung der Spalten
// erfolgt über die Überschriften X/Y/Z, nicht über die Position.
//
// Eingabe: words = [{ text, conf, x0, y0, x1, y1 }]
// Ausgabe: { points: [{ name, x, y, z, unsure: {x,y,z} }], transposed, warnings }

const MINUS_CHARS = /[−–—‐‑]/g;
const LOW_CONF = 70;
// Buchstaben, die die Erkennung in "P0", "P4" usw. oft statt der Ziffer liest.
const P_DIGIT = { O: '0', o: '0', I: '1', l: '1', '|': '1', Z: '2', z: '2', A: '4', L: '4',
  S: '5', s: '5', G: '6', b: '6', T: '7', B: '8', g: '9', q: '9' };

/** Zahl aus einer Benutzereingabe ("35,2", "-10", " 21 ") – sonst null. */
export function parseUserNumber(s) {
  if (s == null) return null;
  const t = String(s).trim().replace(MINUS_CHARS, '-').replace(/\s+/g, '').replace(',', '.');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  return parseFloat(t);
}

/** Zahl aus einem erkannten Wort, mit typischen Erkennungsfehlern (O statt 0 usw.). */
function parseOcrNumber(s) {
  let t = String(s).trim()
    .replace(MINUS_CHARS, '-')
    .replace(/^[_~]/, '-')
    .replace(/[|]/g, '')
    .replace(/[;:]+$/, '');
  // Typische Verwechslungen nur ersetzen, wenn sonst Ziffern dastehen.
  if (/\d/.test(t) && /^-?[\dOoSlIB.,]+$/.test(t)) {
    t = t.replace(/[oO]/g, '0').replace(/[lI]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
  }
  if (/^-?\d+,\d+$/.test(t)) t = t.replace(',', '.');
  t = t.replace(/\.$/, '');
  if (!/^-?(\d+(\.\d+)?|\.\d+)$/.test(t)) return null;
  return parseFloat(t);
}

function classify(w) {
  const raw = cleanCellText(w.text);
  if (!raw) return null;
  const p = raw.match(/^[Pp]([0-9OoIl|ZzALSsGbTBgq]{1,3})[.,:;]?$/);
  if (p) {
    const idx = parseInt([...p[1]].map((c) => P_DIGIT[c] ?? c).join(''), 10);
    if (!Number.isNaN(idx)) return { kind: 'P', idx };
  }
  if (/^[XYZxyz][.:]?$/.test(raw)) return { kind: 'axis', axis: raw[0].toUpperCase() };
  const v = parseOcrNumber(raw);
  if (v !== null) return { kind: 'num', value: v };
  return null;
}

const cy = (b) => (b.y0 + b.y1) / 2;
const hgt = (b) => b.y1 - b.y0;

/** Wörter zusammenfügen, die die Erkennung zerrissen hat: "P" + "3" und "-" + "10". */
function mergeSplitTokens(words) {
  const out = [];
  const used = new Set();
  const sorted = [...words].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  for (let i = 0; i < sorted.length; i++) {
    if (used.has(i)) continue;
    const w = sorted[i];
    const t = w.text.trim();
    if (/^[Pp]$/.test(t) || /^[-−–—]$/.test(t)) {
      const h = hgt(w) || 1;
      let best = -1;
      let bestGap = Infinity;
      for (let j = 0; j < sorted.length; j++) {
        if (j === i || used.has(j)) continue;
        const o = sorted[j];
        if (Math.abs(cy(o) - cy(w)) > 0.6 * Math.max(h, hgt(o))) continue;
        const gap = o.x0 - w.x1;
        if (gap < -0.3 * h || gap > 1.2 * h) continue;
        if (!/^\d/.test(o.text.trim())) continue;
        if (gap < bestGap) { bestGap = gap; best = j; }
      }
      if (best >= 0) {
        const o = sorted[best];
        used.add(best);
        out.push({
          text: t + o.text.trim(),
          conf: Math.min(w.conf ?? 100, o.conf ?? 100),
          x0: Math.min(w.x0, o.x0), y0: Math.min(w.y0, o.y0),
          x1: Math.max(w.x1, o.x1), y1: Math.max(w.y1, o.y1),
        });
        continue;
      }
    }
    out.push(w);
  }
  return out;
}

/** Überlappung zweier Intervalle im Verhältnis zum kürzeren. */
function overlapRatio(a0, a1, b0, b1) {
  const ov = Math.min(a1, b1) - Math.max(a0, b0);
  if (ov <= 0) return 0;
  return ov / Math.max(1e-6, Math.min(a1 - a0, b1 - b0));
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * Versucht die Tabelle in einer Ausrichtung zu lesen. Bei transposed=true werden
 * x und y aller Wörter vertauscht – dann ist eine gedrehte Tabelle wie eine normale.
 */
function readOrientation(items, transposed) {
  const it = items.map((i) => {
    const b = transposed
      ? { x0: i.y0, y0: i.x0, x1: i.y1, y1: i.x1 }
      : { x0: i.x0, y0: i.y0, x1: i.x1, y1: i.y1 };
    return { ...i, ...b };
  });
  const labels = it.filter((k) => k.kind === 'P');
  const nums = it.filter((k) => k.kind === 'num');
  const axes = it.filter((k) => k.kind === 'axis');

  // Für jede P-Beschriftung: Zahlen in derselben Zeile rechts davon.
  const cands = labels.map((L) => {
    const row = nums
      .filter((n) => n.x0 > L.x1 - 0.2 * hgt(L) && overlapRatio(L.y0, L.y1, n.y0, n.y1) > 0.35)
      .sort((a, b) => a.x0 - b.x0);
    return { L, row };
  });

  // Pro Punktnummer die beste Beschriftung wählen (in der Zeichnung stehen P0, P1 … oft
  // mehrfach, z. B. als Hinweis an der Skizze – die Tabelle hat die meisten Zahlen daneben).
  const byIdx = new Map();
  for (const c of cands) {
    if (!c.row.length) continue;
    const prev = byIdx.get(c.L.idx);
    if (!prev || c.row.length > prev.row.length
      || (c.row.length === prev.row.length && (c.L.conf ?? 0) > (prev.L.conf ?? 0))) {
      byIdx.set(c.L.idx, c);
    }
  }
  let rows = [...byIdx.values()].sort((a, b) => a.L.idx - b.L.idx);
  // Ausreißer bei den Nummern (z. B. "P55" durch Lesefehler) verwerfen: längste Folge
  // mit Abständen ≤ 2 behalten.
  if (rows.length > 1) {
    let bestS = 0, bestE = 0, s0 = 0;
    for (let i = 1; i <= rows.length; i++) {
      if (i === rows.length || rows[i].L.idx - rows[i - 1].L.idx > 2) {
        if (i - 1 - s0 > bestE - bestS) { bestS = s0; bestE = i - 1; }
        s0 = i;
      }
    }
    rows = rows.slice(bestS, bestE + 1);
  }

  // Die Tabellenzeilen sollten ungefähr untereinander stehen: Ausreißer verwerfen.
  if (rows.length >= 3) {
    const mx = median(rows.map((r) => r.L.x0));
    const tol = 4 * median(rows.map((r) => r.L.x1 - r.L.x0)) + 1;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (Math.abs(rows[i].L.x0 - mx) > tol) rows.splice(i, 1);
    }
  }

  const score = rows.reduce((s, r) => s + Math.min(r.row.length, 3), 0);
  return { it, rows, axes, score, transposed };
}

/** Zahlen zu Spalten gruppieren (Zahlen einer Spalte überlappen sich waagerecht). */
function clusterColumns(entries, tol) {
  const sorted = [...entries].sort((a, b) => a.n.x0 - b.n.x0);
  const clusters = [];
  for (const e of sorted) {
    const c = clusters[clusters.length - 1];
    if (c && e.n.x0 <= c.x1 + tol) {
      c.items.push(e);
      c.x1 = Math.max(c.x1, e.n.x1);
    } else {
      clusters.push({ x0: e.n.x0, x1: e.n.x1, items: [e] });
    }
  }
  for (const c of clusters) c.rows = new Set(c.items.map((e) => e.rowIdx)).size;
  return clusters;
}

export function parseTable(words) {
  const warnings = [];
  const items = mergeSplitTokens(words)
    .map((w) => ({ ...w, ...classify(w) }))
    .filter((w) => w.kind);

  const a = readOrientation(items, false);
  const b = readOrientation(items, true);
  const best = b.score > a.score ? b : a;

  if (best.rows.length < 2) {
    return {
      points: [],
      transposed: false,
      warnings: ['Keine Punkttabelle (P0, P1, …) gefunden. Bitte nur die Tabelle markieren und erneut versuchen – oder die Werte selbst eintippen.'],
    };
  }
  if (best.transposed) warnings.push('Die Tabelle war gedreht (Punkte nebeneinander) und wurde automatisch umgedreht.');

  const { rows } = best;
  const rowH = median(rows.map((r) => hgt(r.L))) || 10;

  const entries = [];
  rows.forEach((r, rowIdx) => r.row.forEach((n) => entries.push({ rowIdx, n })));
  let clusters = clusterColumns(entries, 0.25 * rowH);

  // Spaltenüberschriften X/Y/Z suchen: oberhalb der ersten Zeile, rechts der Punktnamen.
  const firstY = Math.min(...rows.map((r) => r.L.y0));
  const labelRight = median(rows.map((r) => r.L.x1));
  const headers = {};
  for (const ax of best.axes) {
    if (ax.y1 > firstY + 0.3 * rowH) continue;
    if (ax.y1 < firstY - 4 * rowH) continue;
    if (ax.x0 < labelRight - 0.2 * rowH) continue;
    const prev = headers[ax.axis];
    if (!prev || ax.y1 > prev.y1) headers[ax.axis] = ax;
  }

  const mapping = {};
  const usedClusters = new Set();
  for (const axis of ['X', 'Y', 'Z']) {
    const h = headers[axis];
    if (!h) continue;
    const hc = (h.x0 + h.x1) / 2;
    let bestC = -1;
    let bestD = Infinity;
    clusters.forEach((c, ci) => {
      if (usedClusters.has(ci)) return;
      const inside = hc >= c.x0 - rowH && hc <= c.x1 + rowH;
      const d = Math.abs(hc - (c.x0 + c.x1) / 2);
      if ((inside || d < 3 * rowH) && d < bestD) { bestD = d; bestC = ci; }
    });
    if (bestC >= 0) { mapping[axis] = bestC; usedClusters.add(bestC); }
  }

  const missingAxes = ['X', 'Y', 'Z'].filter((ax) => mapping[ax] === undefined);
  if (missingAxes.length) {
    // Restliche Spalten: die mit den meisten Zeilen, von links nach rechts.
    const rest = clusters
      .map((c, ci) => ({ c, ci }))
      .filter(({ ci }) => !usedClusters.has(ci))
      .filter(({ c }) => c.rows >= Math.max(1, Math.ceil(rows.length * 0.4)))
      .sort((p, q) => q.c.rows - p.c.rows)
      .slice(0, missingAxes.length)
      .sort((p, q) => p.c.x0 - q.c.x0);
    // Fehlende Achsen in ihrer natürlichen Reihenfolge an die verbleibenden Spalten geben,
    // dabei die Lage relativ zu bereits erkannten Spalten respektieren.
    const ordered = ['X', 'Y', 'Z'];
    const slots = rest.map((r) => r.ci);
    for (const ax of missingAxes) {
      if (!slots.length) break;
      const i = ordered.indexOf(ax);
      const leftKnown = ordered.slice(0, i).map((k) => mapping[k]).filter((v) => v !== undefined);
      const minX = leftKnown.length ? Math.max(...leftKnown.map((ci) => clusters[ci].x0)) : -Infinity;
      let pick = slots.findIndex((ci) => clusters[ci].x0 > minX);
      if (pick < 0) pick = 0;
      mapping[ax] = slots.splice(pick, 1)[0];
    }
    if (Object.keys(headers).length < 2) {
      warnings.push(best.transposed
        ? 'Die Beschriftungen X/Y/Z wurden nicht alle erkannt – Reihenfolge X, Y, Z von oben nach unten angenommen. Bitte prüfen.'
        : 'Die Beschriftungen X/Y/Z wurden nicht alle erkannt – Reihenfolge X, Y, Z von links nach rechts angenommen. Bitte prüfen.');
    }
  }

  // Werte je Zeile und Achse.
  const byIdx = new Map();
  rows.forEach((r, rowIdx) => {
    const pt = { name: `P${r.L.idx}`, x: null, y: null, z: null, unsure: { x: false, y: false, z: false } };
    for (const axis of ['X', 'Y', 'Z']) {
      const ci = mapping[axis];
      if (ci === undefined) continue;
      const hits = clusters[ci].items.filter((e) => e.rowIdx === rowIdx).map((e) => e.n);
      if (!hits.length) continue;
      hits.sort((p, q) => (q.conf ?? 0) - (p.conf ?? 0));
      const key = axis.toLowerCase();
      pt[key] = hits[0].value;
      pt.unsure[key] = (hits[0].conf ?? 100) < LOW_CONF || hits.length > 1;
    }
    byIdx.set(r.L.idx, pt);
  });

  const idxs = [...byIdx.keys()];
  const minI = Math.min(...idxs);
  const maxI = Math.max(...idxs);
  const points = [];
  for (let i = minI; i <= maxI; i++) {
    if (byIdx.has(i)) points.push(byIdx.get(i));
    else {
      points.push({ name: `P${i}`, x: null, y: null, z: null, unsure: { x: true, y: true, z: true } });
      warnings.push(`Punkt P${i} wurde nicht erkannt – bitte von Hand eintragen.`);
    }
  }
  for (const p of points) {
    const miss = ['x', 'y', 'z'].filter((k) => p[k] === null).map((k) => k.toUpperCase());
    if (miss.length && miss.length < 3) warnings.push(`${p.name}: ${miss.join(', ')} nicht erkannt – bitte nachtragen.`);
  }
  // Bereich der Tabelle (für einen zweiten, genaueren Durchgang)
  const used = [];
  for (const r of rows) { used.push(r.L, ...r.row); }
  for (const ax of Object.values(headers)) used.push(ax);
  const un = (k) => (best.transposed ? { x0: k.y0, y0: k.x0, x1: k.y1, y1: k.x1 } : k);
  const bb = used.map(un).reduce((acc, k) => ({
    x0: Math.min(acc.x0, k.x0), y0: Math.min(acc.y0, k.y0), x1: Math.max(acc.x1, k.x1), y1: Math.max(acc.y1, k.y1),
  }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  return { points, transposed: best.transposed, warnings, bbox: bb, rowH };
}

/**
 * Mehrere Erkennungsdurchgänge zusammenführen: pro Feld gewinnt der häufigste Wert.
 * Sind sich die Durchgänge nicht einig (oder hat nur einer einen Wert), wird das Feld
 * als "bitte prüfen" markiert.
 */
export function combineResults(results) {
  const valid = results.filter((r) => r.points.length);
  if (!valid.length) return results[0] || { points: [], transposed: false, warnings: [] };
  if (valid.length === 1) return valid[0];

  const tCount = valid.filter((r) => r.transposed).length;
  const transposed = tCount * 2 > valid.length;
  const same = valid.filter((r) => r.transposed === transposed);

  const idxs = new Set();
  for (const r of same) for (const p of r.points) idxs.add(parseInt(p.name.slice(1), 10));
  const sorted = [...idxs].sort((a, b) => a - b);

  const points = [];
  for (let i = sorted[0]; i <= sorted[sorted.length - 1]; i++) {
    const name = `P${i}`;
    const pt = { name, x: null, y: null, z: null, unsure: { x: false, y: false, z: false } };
    for (const k of ['x', 'y', 'z']) {
      const votes = new Map();
      let firstPassVal = null;
      same.forEach((r, ri) => {
        const p = r.points.find((q) => q.name === name);
        if (!p || p[k] === null) return;
        votes.set(p[k], (votes.get(p[k]) || 0) + 1);
        if (ri === 0) firstPassVal = p[k];
      });
      if (!votes.size) { pt.unsure[k] = true; continue; }
      const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]
        || (a[0] === firstPassVal ? -1 : b[0] === firstPassVal ? 1 : 0));
      pt[k] = ranked[0][0];
      pt.unsure[k] = votes.size > 1 || ranked[0][1] < 2;
    }
    points.push(pt);
  }

  const warnings = [];
  if (transposed) warnings.push('Die Tabelle war gedreht (Punkte nebeneinander) und wurde automatisch umgedreht.');
  const headerWarn = same.every((r) => r.warnings.some((w) => w.startsWith('Die Beschriftungen')));
  if (headerWarn) warnings.push(same[0].warnings.find((w) => w.startsWith('Die Beschriftungen')));
  for (const p of points) {
    const miss = ['x', 'y', 'z'].filter((k) => p[k] === null).map((k) => k.toUpperCase());
    if (miss.length === 3) warnings.push(`Punkt ${p.name} wurde nicht erkannt – bitte von Hand eintragen.`);
    else if (miss.length) warnings.push(`${p.name}: ${miss.join(', ')} nicht erkannt – bitte nachtragen.`);
  }
  if (points.some((p) => ['x', 'y', 'z'].some((k) => p[k] !== null && p.unsure[k]))) {
    warnings.push('Gelb markierte Werte waren nicht eindeutig lesbar – bitte mit der Zeichnung vergleichen.');
  }
  return { points, transposed, warnings };
}

/** Störzeichen am Rand entfernen, die von Tabellenlinien übrig bleiben ("|P0", "30|", "\P4"). */
export function cleanCellText(s) {
  return String(s ?? '')
    .replace(/\s+/g, '')
    .replace(/^[|\\/!\[\](){}'"‘’`´.,:;—=]+/, '')
    .replace(/[|\\/!\[\](){}'"‘’`´:;—=_]+$/, '')
    .replace(/\.$/, '');
}

/**
 * Wertet eine erkannte Tabelle aus (Zellen aus der Gitter-Erkennung).
 * cells: [[{ text, conf } | null]] – Zeilen × Spalten.
 * Erkennt selbst, ob die Punkte untereinander (normal) oder nebeneinander (gedreht) stehen
 * und welche Spalte X, Y bzw. Z ist.
 */
export function interpretGrid(cells) {
  const R = cells.length, C = cells[0]?.length || 0;
  const cls = cells.map((row) => row.map((c) => {
    if (!c) return null;
    const t = cleanCellText(c.text);
    const k = t ? classify({ text: t }) : null;
    return k ? { ...k, conf: c.conf, text: t } : { kind: 'junk', conf: c.conf, text: t };
  }));

  const tryOrient = (transposed) => {
    const get = (r, c) => (transposed ? cls[c]?.[r] : cls[r]?.[c]);
    const nR = transposed ? C : R, nC = transposed ? R : C;
    // Spalte mit den meisten P-Bezeichnungen = Punktnamen
    let labelCol = -1, labelCount = 0;
    for (let c = 0; c < nC; c++) {
      let n = 0;
      for (let r = 0; r < nR; r++) if (get(r, c)?.kind === 'P') n++;
      if (n > labelCount) { labelCount = n; labelCol = c; }
    }
    // Kopfzeile mit den meisten X/Y/Z
    let headRow = -1, headCount = 0;
    for (let r = 0; r < nR; r++) {
      let n = 0;
      for (let c = 0; c < nC; c++) if (get(r, c)?.kind === 'axis') n++;
      if (n > headCount) { headCount = n; headRow = r; }
    }
    return { transposed, get, nR, nC, labelCol, labelCount, headRow, headCount, score: labelCount * 2 + headCount };
  };
  const a = tryOrient(false), b = tryOrient(true);
  const o = b.score > a.score ? b : a;
  const warnings = [];
  if (o.labelCount < 2 && o.headCount < 2) return null; // sieht nicht nach Punkttabelle aus

  const { get, nR, nC } = o;
  const labelCol = o.labelCol >= 0 ? o.labelCol : 0;
  // Achsen-Spalten bestimmen
  const axisCol = {};
  if (o.headRow >= 0) {
    for (let c = 0; c < nC; c++) {
      const k = get(o.headRow, c);
      if (k?.kind === 'axis' && axisCol[k.axis] === undefined) axisCol[k.axis] = c;
    }
  }
  const free = [];
  for (let c = 0; c < nC; c++) if (c !== labelCol && !Object.values(axisCol).includes(c)) free.push(c);
  const missing = ['X', 'Y', 'Z'].filter((ax) => axisCol[ax] === undefined);
  if (missing.length) {
    // Spalten rechts der Punktnamen, die Zahlen enthalten, in Reihenfolge X, Y, Z auffüllen
    const numericCols = free.filter((c) => c > labelCol && [...Array(nR).keys()].some((r) => get(r, c)?.kind === 'num'));
    for (const ax of missing) {
      const i = ['X', 'Y', 'Z'].indexOf(ax);
      const leftKnown = ['X', 'Y', 'Z'].slice(0, i).map((k) => axisCol[k]).filter((v) => v !== undefined);
      const minC = leftKnown.length ? Math.max(...leftKnown) : -1;
      let pick = numericCols.findIndex((c) => c > minC);
      if (pick < 0) pick = 0;
      if (numericCols.length) axisCol[ax] = numericCols.splice(pick, 1)[0];
    }
    if (missing.length > 1) {
      warnings.push(o.transposed
        ? 'Die Beschriftungen X/Y/Z wurden nicht alle erkannt – Reihenfolge X, Y, Z von oben nach unten angenommen. Bitte prüfen.'
        : 'Die Beschriftungen X/Y/Z wurden nicht alle erkannt – Reihenfolge X, Y, Z von links nach rechts angenommen. Bitte prüfen.');
    }
  }
  if (o.transposed) warnings.push('Die Tabelle war gedreht (Punkte nebeneinander) und wurde automatisch umgedreht.');

  // Datenzeilen: unterhalb der Kopfzeile, mit P-Namen oder mit Zahlen in den Achsenspalten
  const points = [];
  for (let r = 0; r < nR; r++) {
    if (r === o.headRow) continue;
    if (o.headRow >= 0 && r < o.headRow) continue;
    const lab = get(r, labelCol);
    const vals = ['X', 'Y', 'Z'].map((ax) => (axisCol[ax] !== undefined ? get(r, axisCol[ax]) : null));
    const nNum = vals.filter((v) => v?.kind === 'num').length;
    // Zeile zählt, wenn sie einen Punktnamen hat oder mindestens 2 Zahlen
    if (lab?.kind !== 'P' && nNum < 2) continue;
    const pt = { name: `P${points.length}`, x: null, y: null, z: null, unsure: { x: false, y: false, z: false } };
    ['x', 'y', 'z'].forEach((k, i) => {
      const v = vals[i];
      if (v?.kind === 'num') {
        pt[k] = v.value;
        pt.unsure[k] = (v.conf ?? 100) < 80;
      } else {
        pt.unsure[k] = true;
      }
    });
    if (lab?.kind !== 'P') pt.unsureName = true;
    points.push(pt);
  }
  for (const p of points) {
    const miss = ['x', 'y', 'z'].filter((k) => p[k] === null).map((k) => k.toUpperCase());
    if (miss.length) warnings.push(`${p.name}: ${miss.join(', ')} nicht lesbar – bitte nachtragen.`);
  }
  if (points.some((p) => ['x', 'y', 'z'].some((k) => p[k] !== null && p.unsure[k]))) {
    warnings.push('Gelb markierte Werte waren nicht eindeutig lesbar – bitte mit der Zeichnung vergleichen.');
  }
  return { points, transposed: o.transposed, warnings, rows: R, cols: C };
}

/**
 * Korrektur für Schriften, in denen die 7 einen Querstrich hat (DIN-Zeichnungsschrift):
 * Die Erkennung liest so eine 7 oft als 1. Eine echte 1 ist aber deutlich schmaler als
 * die anderen Ziffern. Ist eine "1" so breit wie eine normale Ziffer, ist es eine 7 –
 * das Feld wird dann zusätzlich als "bitte prüfen" markiert.
 * cells: [[{ text, conf, symbols: [{ text, w }] } | null]] (alle Zellen gleich skaliert)
 */
export function fixWideOnes(cells) {
  const widths = [];
  for (const row of cells) for (const c of row) for (const s of c?.symbols || []) {
    if (/^[02-9]$/.test(s.text)) widths.push(s.w);
  }
  if (widths.length < 3) return cells;
  widths.sort((a, b) => a - b);
  const digitW = widths[Math.floor(widths.length / 2)];
  for (const row of cells) for (const c of row) {
    if (!c?.symbols?.length) continue;
    let changed = false;
    const text = c.symbols.map((s) => {
      if (s.text === '1' && s.w >= 0.8 * digitW) { changed = true; return '7'; }
      return s.text;
    }).join('');
    if (changed) { c.text = text; c.conf = Math.min(c.conf ?? 100, 60); }
  }
  return cells;
}

/** Einordnung eines einzelnen Wortes: Punktname, Achse oder Zahl. */
export const classifyWord = (text) => classify({ text });
