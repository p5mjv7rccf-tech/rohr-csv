// Bildvorbereitung für die Texterkennung: Graustufen, Schwarz/Weiß und Entfernen der
// Tabellenlinien. Tabellenlinien stören die Erkennung stark (einzelne Ziffern wie "0"
// in Kästchen werden sonst oft übersehen).
//
// Arbeitet auf { data: Uint8ClampedArray (RGBA), width, height } – im Browser ist das
// ein ImageData-Objekt, im Test ein PNG aus pngjs.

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
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/**
 * Lokale Helligkeitsausgleichung: zieht von jedem Pixel die (grob geschätzte) Hintergrund-
 * helligkeit ab. Hilft bei Handyfotos mit Schatten und ungleichmäßigem Licht.
 */
function flattenBackground(gray, w, h) {
  const bs = Math.max(16, Math.round(Math.min(w, h) / 24));
  const gw = Math.ceil(w / bs), gh = Math.ceil(h / bs);
  const bg = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      // Hintergrund = hellster Bereich der Kachel (90. Perzentil).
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

/**
 * Entfernt lange gerade Linien (waagerecht und senkrecht). Leicht schräge Linien aus
 * Handyfotos werden über eine kleine Toleranz (benachbarte Zeile/Spalte) mit erfasst.
 */
function removeLines(bin, w, h, minRun) {
  const kill = new Uint8Array(w * h);
  // waagerecht
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (!bin[y * w + x]) { x++; continue; }
      let x2 = x, gap = 0, end = x;
      while (x2 < w && gap <= 2) {
        const d = bin[y * w + x2] || (y > 0 && bin[(y - 1) * w + x2]) || (y < h - 1 && bin[(y + 1) * w + x2]);
        if (d) { gap = 0; end = x2; } else gap++;
        x2++;
      }
      if (end - x + 1 >= minRun) for (let k = x; k <= end; k++) kill[y * w + k] = 1;
      x = end + 1;
    }
  }
  // senkrecht
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!bin[y * w + x]) { y++; continue; }
      let y2 = y, gap = 0, end = y;
      while (y2 < h && gap <= 2) {
        const d = bin[y2 * w + x] || (x > 0 && bin[y2 * w + x - 1]) || (x < w - 1 && bin[y2 * w + x + 1]);
        if (d) { gap = 0; end = y2; } else gap++;
        y2++;
      }
      if (end - y + 1 >= minRun) for (let k = y; k <= end; k++) kill[k * w + x] = 1;
      y = end + 1;
    }
  }
  for (let i = 0; i < kill.length; i++) if (kill[i]) bin[i] = 0;
  // Reste der Linien (einzelne Pixel am Rand) entfernen: Pixel ohne dunkle Nachbarn.
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!bin[i]) continue;
      if (!bin[i - 1] && !bin[i + 1] && !bin[i - w] && !bin[i + w]) bin[i] = 0;
    }
  }
}

/** Gibt ein neues RGBA-Bild (schwarze Schrift auf weiß, ohne Linien) zurück. */
export function prepareForOcr(img, { removeTableLines = true } = {}) {
  const { width: w, height: h, data } = img;
  let gray = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < gray.length; i += 4, j++) {
    gray[j] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  }
  gray = flattenBackground(gray, w, h);
  const thr = Math.min(otsu(gray), 200);
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = gray[i] < thr ? 1 : 0;

  if (removeTableLines) {
    const minRun = Math.max(40, Math.round(Math.min(w, h) * 0.12));
    removeLines(bin, w, h, minRun);
  }

  const out = new Uint8ClampedArray(w * h * 4);
  for (let j = 0, i = 0; j < bin.length; j++, i += 4) {
    const v = bin[j] ? 0 : 255;
    out[i] = out[i + 1] = out[i + 2] = v;
    out[i + 3] = 255;
  }
  return { data: out, width: w, height: h };
}
