import { parseUserNumber } from './parse.js';
import { buildCsv, fileNameFor, fmtPlain, bendRadiusFor } from './csv.js';
import { readTableFromImage, warmUp } from './ocr.js';
import { parseStep, toDrawingFrame } from './step.js';
import { readStepText } from './stepfile.js';

const $ = (sel) => document.querySelector(sel);
const STORAGE_KEY = 'rohr-csv-state-v1';

// Schritte, die in der Fortschrittsanzeige zählen.
const MAIN_STEPS = ['name', 'radius', 'diameter', 'source', 'table', 'done'];
const STEP_OF = { crop: 'source', ocr: 'source' };

const state = loadState() || newState();
let stack = [];

function newState() {
  return { name: '', radius: '', diameter: '', points: [], warnings: [] };
}
function loadState() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { return null; }
}
function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* voll/privat */ }
}

// ---------- Navigation ----------
function show(step, { push = true } = {}) {
  document.querySelectorAll('.step').forEach((s) => s.classList.toggle('active', s.dataset.step === step));
  if (push) {
    stack.push(step);
    history.pushState({ step }, '');
  }
  const main = STEP_OF[step] || step;
  const i = MAIN_STEPS.indexOf(main);
  $('#stepLabel').textContent = `Schritt ${i + 1} von ${MAIN_STEPS.length}`;
  $('#progressBar').style.width = `${((i + 1) / MAIN_STEPS.length) * 100}%`;
  $('#btnBack').hidden = stack.length <= 1 || step === 'ocr';
  window.scrollTo(0, 0);
  onEnter(step);
}
function current() { return stack[stack.length - 1]; }

function back() {
  if (current() === 'ocr' || stack.length <= 1) return;
  stack.pop();
  show(current(), { push: false });
}
$('#btnBack').addEventListener('click', () => history.back());
window.addEventListener('popstate', () => {
  if (current() === 'ocr' || stack.length <= 1) { history.pushState({}, ''); return; }
  back();
});

function onEnter(step) {
  if (step !== 'table') closeKeypad();
  if (step === 'name') focusLater('#inName');
  if (step === 'radius') focusLater('#inRadius');
  if (step === 'diameter') focusLater('#inDiameter');
  if (step === 'source') warmUp().catch(() => {}); // Erkennung schon mal laden
  if (step === 'crop') requestAnimationFrame(drawCrop);
  if (step === 'table') renderTable();
  if (step === 'done') renderDone();
}
function focusLater(sel) { setTimeout(() => $(sel).focus(), 150); }

// ---------- Schritte 1–3: Eingaben ----------
$('#inName').value = state.name;
$('#inRadius').value = state.radius;
$('#inDiameter').value = state.diameter;

const validators = {
  name() {
    const v = $('#inName').value.trim();
    if (!v) return ['#errName', 'Bitte einen Namen eingeben.'];
    state.name = v;
    return null;
  },
  radius() {
    const n = parseUserNumber($('#inRadius').value);
    if (n === null || n <= 0) return ['#errRadius', 'Bitte eine Zahl größer 0 eingeben, z. B. 21.'];
    state.radius = $('#inRadius').value.trim();
    return null;
  },
  diameter() {
    const n = parseUserNumber($('#inDiameter').value);
    if (n === null || n <= 0) return ['#errDiameter', 'Bitte eine Zahl größer 0 eingeben, z. B. 15.'];
    state.diameter = $('#inDiameter').value.trim();
    return null;
  },
  table() {
    const pts = state.points;
    if (pts.length < 2) return ['#errTable', 'Es werden mindestens 2 Punkte gebraucht.'];
    for (let i = 0; i < pts.length; i++) {
      for (const k of ['x', 'y', 'z']) {
        if (parseUserNumber(pts[i][k]) === null) {
          return ['#errTable', `P${i}: ${k.toUpperCase()} fehlt oder ist keine Zahl.`];
        }
      }
    }
    return null;
  },
};
const NEXT = { name: 'radius', radius: 'diameter', diameter: 'source', table: 'done' };

function goNext() {
  const step = current();
  document.querySelectorAll('.error').forEach((e) => { e.textContent = ''; });
  const err = validators[step]?.();
  if (err) { $(err[0]).textContent = err[1]; return; }
  saveState();
  show(NEXT[step]);
}
document.querySelectorAll('[data-next]').forEach((b) => b.addEventListener('click', goNext));
['#inName', '#inRadius', '#inDiameter'].forEach((sel) => {
  $(sel).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); goNext(); } });
});

// ---------- Schritt 4: Quelle ----------
$('#btnManual').addEventListener('click', () => {
  if (!state.points.length) {
    state.points = Array.from({ length: 4 }, () => ({ x: '', y: '', z: '', unsure: {} }));
  }
  state.warnings = [];
  state.stepModel = null;
  saveState();
  show('table');
});

// ---------- STEP-Datei (3D-Modell) ----------
function pointsFromModel(model) {
  return toDrawingFrame(model).map((p) => ({ x: String(p.x), y: String(p.y), z: String(p.z), unsure: {} }));
}
async function loadStep(file) {
  $('#errSource').textContent = '';
  if (!/\.(stp|step|stpz|zip|gz)$/i.test(file.name)) {
    $('#errSource').textContent = `Bitte eine STEP-Datei wählen (Endung .stp oder .step) – gewählt: „${file.name}“.`;
    return;
  }
  try {
    const r = parseStep(await readStepText(file));
    let model = r.modelPoints;
    // Startende: das mit dem kürzeren ersten geraden Stück (wie in Zeichnung 15385003).
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const n = model.length;
    if (d(model[n - 1], model[n - 2]) < d(model[0], model[1])) model = [...model].reverse();
    state.stepModel = model;
    state.points = pointsFromModel(model);
    const warnings = [`Aus der STEP-Datei${r.name ? ` „${r.name}“` : ''} berechnet – exakte Werte, keine Texterkennung. Falls P0 am falschen Ende liegt: „Richtung umkehren“.`];
    const entered = { radius: parseUserNumber(state.radius), diameter: parseUserNumber(state.diameter) };
    if (entered.radius !== r.radius) {
      warnings.push(`Biegeradius laut STEP-Datei: ${fmtPlain(r.radius)} mm (eingegeben war ${state.radius || '–'}) – Wert aus der Datei übernommen.`);
      state.radius = fmtPlain(r.radius);
      $('#inRadius').value = state.radius;
    }
    if (entered.diameter !== r.diameter) {
      warnings.push(`Durchmesser laut STEP-Datei: ${fmtPlain(r.diameter)} mm (eingegeben war ${state.diameter || '–'}) – Wert aus der Datei übernommen.`);
      state.diameter = fmtPlain(r.diameter);
      $('#inDiameter').value = state.diameter;
    }
    state.warnings = [...warnings, ...r.warnings];
    saveState();
    show('table');
  } catch (e) {
    console.error(e);
    $('#errSource').textContent = e.message || 'Die STEP-Datei konnte nicht gelesen werden.';
  }
}
$('#inStep').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (f) loadStep(f);
});
$('#btnReverse').addEventListener('click', () => {
  if (!state.stepModel) return;
  state.stepModel = [...state.stepModel].reverse();
  state.points = pointsFromModel(state.stepModel);
  saveState();
  renderTable();
});

let srcCanvas = null; // gedrehtes Originalbild
let sel = null;       // Auswahl in Bildpixeln {x,y,w,h}

async function loadImage(file) {
  $('#errSource').textContent = '';
  try {
    let bmp;
    try {
      bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      bmp = await new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => res(img);
        img.onerror = rej;
        img.src = URL.createObjectURL(file);
      });
    }
    const w = bmp.width, h = bmp.height;
    const scale = Math.min(1, 4000 / Math.max(w, h)); // sehr große Fotos verkleinern
    srcCanvas = document.createElement('canvas');
    srcCanvas.width = Math.round(w * scale);
    srcCanvas.height = Math.round(h * scale);
    srcCanvas.getContext('2d').drawImage(bmp, 0, 0, srcCanvas.width, srcCanvas.height);
    sel = null;
    show('crop');
  } catch (e) {
    console.error(e);
    $('#errSource').textContent = 'Das Bild konnte nicht geöffnet werden.';
  }
}
for (const id of ['#inCamera', '#inGallery']) {
  $(id).addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) loadImage(f);
  });
}

// ---------- Schritt 4b: Zuschneiden ----------
const cropCanvas = $('#cropCanvas');
let view = { scale: 1 };
let drag = null;

function drawCrop() {
  if (!srcCanvas) return;
  const wrapW = cropCanvas.parentElement.clientWidth || 340;
  const maxH = Math.max(260, window.innerHeight * 0.58);
  const scale = Math.min(wrapW / srcCanvas.width, maxH / srcCanvas.height);
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(srcCanvas.width * scale), ch = Math.round(srcCanvas.height * scale);
  cropCanvas.style.width = `${cw}px`;
  cropCanvas.style.height = `${ch}px`;
  cropCanvas.style.margin = '0 auto';
  cropCanvas.width = Math.round(cw * dpr);
  cropCanvas.height = Math.round(ch * dpr);
  view = { scale, dpr };
  const ctx = cropCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(srcCanvas, 0, 0, cw, ch);
  if (sel) {
    const r = { x: sel.x * scale, y: sel.y * scale, w: sel.w * scale, h: sel.h * scale };
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.rect(0, 0, cw, ch);
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#4fc3f7';
    ctx.lineWidth = 3;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  }
}
function toImg(e) {
  const b = cropCanvas.getBoundingClientRect();
  const x = Math.min(Math.max(e.clientX - b.left, 0), b.width);
  const y = Math.min(Math.max(e.clientY - b.top, 0), b.height);
  return { x: x / view.scale, y: y / view.scale };
}
cropCanvas.addEventListener('pointerdown', (e) => {
  cropCanvas.setPointerCapture(e.pointerId);
  drag = toImg(e);
});
cropCanvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = toImg(e);
  sel = { x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) };
  drawCrop();
});
const endDrag = () => {
  drag = null;
  if (sel && (sel.w < 20 || sel.h < 20)) { sel = null; drawCrop(); }
};
cropCanvas.addEventListener('pointerup', endDrag);
cropCanvas.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => { if (current() === 'crop') drawCrop(); });

$('#btnRotate').addEventListener('click', () => {
  const c = document.createElement('canvas');
  c.width = srcCanvas.height;
  c.height = srcCanvas.width;
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(srcCanvas, 0, 0);
  srcCanvas = c;
  sel = null;
  drawCrop();
});
$('#btnCropReset').addEventListener('click', () => { sel = null; drawCrop(); });

$('#btnRecognize').addEventListener('click', async () => {
  const rect = sel
    ? { x: Math.round(sel.x), y: Math.round(sel.y), w: Math.round(sel.w), h: Math.round(sel.h) }
    : { x: 0, y: 0, w: srcCanvas.width, h: srcCanvas.height };
  show('ocr');
  const bar = $('#ocrBar');
  const status = $('#ocrStatus');
  try {
    const res = await readTableFromImage(srcCanvas, rect, (p, text) => {
      bar.style.width = `${Math.round(p * 100)}%`;
      status.textContent = text;
    });
    state.points = res.points.map((p) => ({
      x: p.x === null ? '' : String(p.x),
      y: p.y === null ? '' : String(p.y),
      z: p.z === null ? '' : String(p.z),
      unsure: p.unsure,
    }));
    state.warnings = res.warnings;
    state.stepModel = null;
    if (!state.points.length) {
      state.points = Array.from({ length: 4 }, () => ({ x: '', y: '', z: '', unsure: {} }));
    }
    saveState();
    stack.pop(); // "ocr" nicht im Zurück-Verlauf behalten
    show('table');
  } catch (e) {
    console.error(e);
    stack.pop();
    show('crop', { push: false });
    alert('Die Texterkennung konnte nicht gestartet werden. Beim allerersten Start braucht die App einmal Internet, um alles zu laden.');
  }
});

// ---------- Schritt 5: Tabelle ----------
// Die Tabellenfelder nutzen ein eigenes Zahlenfeld (unten am Bildschirm) statt der
// Handy-Tastatur: dort gibt es überall eine Minus-Taste – auch auf dem iPhone, dessen
// Zahlentastatur kein Minus hat.
let active = null;   // aktuell bearbeitetes Feld (input-Element)
let fresh = false;   // erste Eingabe ersetzt den alten Wert (wie in Excel)
let keepSign = false; // Minus wurde vor der ersten Ziffer gedrückt

function renderTable() {
  $('#btnReverse').hidden = !state.stepModel;
  const tbody = $('#ptTable tbody');
  tbody.innerHTML = '';
  const radius = parseUserNumber(state.radius) ?? 0;
  const n = state.points.length;
  state.points.forEach((p, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="name">P${i}</td>`;
    for (const k of ['x', 'y', 'z']) {
      const td = document.createElement('td');
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.readOnly = true;          // keine Handy-Tastatur
      inp.inputMode = 'none';
      inp.value = p[k] ?? '';
      inp.dataset.i = i;
      inp.dataset.k = k;
      inp.setAttribute('aria-label', `P${i} ${k.toUpperCase()}`);
      markCell(inp, p);
      td.appendChild(inp);
      tr.appendChild(td);
    }
    const r = document.createElement('td');
    r.className = 'r';
    r.textContent = fmtPlain(bendRadiusFor(i, n, radius));
    tr.appendChild(r);
    const del = document.createElement('td');
    del.className = 'del';
    del.innerHTML = `<button type="button" aria-label="P${i} löschen">✕</button>`;
    del.firstChild.addEventListener('click', () => {
      closeKeypad();
      state.stepModel = null;
      state.points.splice(i, 1);
      saveState();
      renderTable();
    });
    tr.appendChild(del);
    tbody.appendChild(tr);
  });

  const w = $('#warnings');
  w.innerHTML = '';
  for (const msg of state.warnings || []) {
    const d = document.createElement('div');
    d.className = 'warn';
    d.textContent = msg;
    w.appendChild(d);
  }
}
function markCell(inp, p) {
  const k = inp.dataset.k;
  const empty = parseUserNumber(inp.value) === null;
  inp.classList.toggle('missing', empty);
  inp.classList.toggle('unsure', !empty && !!p.unsure?.[k]);
}
function cellInputs() { return [...document.querySelectorAll('#ptTable input')]; }

function activate(inp) {
  if (active) active.classList.remove('active');
  active = inp;
  fresh = true;
  keepSign = false;
  inp.classList.add('active');
  $('#keypad').hidden = false;
  document.body.classList.add('keypad-open');
  $('#kpLabel').textContent = inp.getAttribute('aria-label');
  // Feld oberhalb des Zahlenfelds sichtbar halten
  const kpH = $('#keypad').offsetHeight;
  const r = inp.getBoundingClientRect();
  if (r.bottom > window.innerHeight - kpH - 12 || r.top < 70) {
    window.scrollBy({ top: r.top - (window.innerHeight - kpH) / 2, behavior: 'smooth' });
  }
}
function closeKeypad() {
  if (active) active.classList.remove('active');
  active = null;
  $('#keypad').hidden = true;
  document.body.classList.remove('keypad-open');
}
function setActiveValue(v) {
  active.value = v;
  const p = state.points[+active.dataset.i];
  p[active.dataset.k] = v;
  if (p.unsure) p.unsure[active.dataset.k] = false;
  markCell(active, p);
  saveState();
}
function moveNext() {
  const all = cellInputs();
  const next = all[all.indexOf(active) + 1];
  if (next) activate(next); else closeKeypad();
}
function pressKey(key) {
  if (!active) return;
  let v = active.value;
  if (key === 'next') { moveNext(); return; }
  if (key === 'done') { closeKeypad(); return; }
  if (key === 'minus') {
    // Minus schaltet das Vorzeichen um – egal ob vor oder nach den Ziffern getippt.
    v = v.startsWith('-') ? v.slice(1) : `-${v}`;
    keepSign = fresh && v.startsWith('-');
    setActiveValue(v);
    return;
  }
  if (key === 'back') {
    v = fresh ? '' : v.slice(0, -1);
    fresh = false;
    keepSign = false;
    setActiveValue(v);
    return;
  }
  if (fresh) v = keepSign ? '-' : '';
  fresh = false;
  keepSign = false;
  if (key === ',') {
    if (v.includes('.') || v.includes(',')) return;
    v += (v === '' || v === '-') ? '0,' : ',';
  } else {
    v += key;
  }
  setActiveValue(v);
}

$('#ptTable').addEventListener('click', (e) => {
  if (e.target.dataset?.k) activate(e.target);
});
// Tasten (Finger: pointerdown, damit es auch bei schnellem Tippen sofort reagiert)
$('#keypad').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('button[data-key]');
  if (!b) return;
  e.preventDefault();
  pressKey(b.dataset.key);
});
// Echte Tastatur (z. B. am PC) funktioniert auch
document.addEventListener('keydown', (e) => {
  if (!active || current() !== 'table') return;
  const map = { Backspace: 'back', Enter: 'next', Tab: 'next', Escape: 'done', '-': 'minus', ',': ',', '.': ',' };
  const key = /^[0-9]$/.test(e.key) ? e.key : map[e.key];
  if (!key) return;
  e.preventDefault();
  pressKey(key);
});
// Tippen außerhalb der Tabelle/des Zahlenfelds schließt es
document.addEventListener('pointerdown', (e) => {
  if (!active) return;
  if (e.target.closest('#keypad') || e.target.closest('#ptTable')) return;
  closeKeypad();
});

$('#btnAddRow').addEventListener('click', () => {
  state.stepModel = null;
  state.points.push({ x: '', y: '', z: '', unsure: {} });
  saveState();
  renderTable();
  const inputs = cellInputs();
  activate(inputs[inputs.length - 3]);
});

// ---------- Schritt 6: Fertig ----------
let csvText = '';
let csvName = '';

function renderDone() {
  csvText = buildCsv({
    name: state.name,
    radius: parseUserNumber(state.radius),
    diameter: parseUserNumber(state.diameter),
    points: state.points.map((p) => ({ x: parseUserNumber(p.x), y: parseUserNumber(p.y), z: parseUserNumber(p.z) })),
  });
  csvName = fileNameFor(state.name);
  $('#fileName').textContent = csvName;
  $('#csvPreview').textContent = csvText;
  const file = makeFile();
  $('#btnShare').hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
}
function makeFile() {
  return new File([csvText], csvName, { type: 'text/csv' });
}
$('#btnDownload').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([csvText], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = csvName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});
$('#btnShare').addEventListener('click', async () => {
  try {
    await navigator.share({ files: [makeFile()], title: csvName });
  } catch (e) {
    if (e.name !== 'AbortError') alert('Teilen hat nicht geklappt. Bitte „Auf dem Handy speichern“ verwenden.');
  }
});
$('#btnNew').addEventListener('click', () => {
  if (!confirm('Neues Bauteil anfangen? Die aktuellen Eingaben werden gelöscht.')) return;
  Object.assign(state, newState());
  saveState();
  $('#inName').value = $('#inRadius').value = $('#inDiameter').value = '';
  stack = [];
  show('name');
});

// ---------- Offline ----------
function updateOnline() { $('#offlineBadge').hidden = navigator.onLine; }
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
updateOnline();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      reg.update();
      // Beim Zurückkehren in die App nach Updates schauen
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update(); });
    })
    .catch((e) => console.warn('Service Worker:', e));
  // Neue Version installiert → einmal neu laden (Eingaben bleiben gespeichert)
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
}

// Start
history.replaceState({ step: 'name' }, '');
stack = ['name'];
show('name', { push: false });
