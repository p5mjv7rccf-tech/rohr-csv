import { parseUserNumber } from './parse.js';
import { buildCsv, fileNameFor, fmtPlain, bendRadiusFor } from './csv.js';
import { readTableFromImage, warmUp } from './ocr.js';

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
  saveState();
  show('table');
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
let lastInput = null;

function renderTable() {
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
      inp.inputMode = 'decimal';
      inp.enterKeyHint = 'next';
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
$('#ptTable').addEventListener('input', (e) => {
  const inp = e.target;
  if (!inp.dataset.k) return;
  const p = state.points[+inp.dataset.i];
  p[inp.dataset.k] = inp.value;
  if (p.unsure) p.unsure[inp.dataset.k] = false;
  markCell(inp, p);
  saveState();
});
$('#ptTable').addEventListener('focusin', (e) => { if (e.target.dataset.k) lastInput = e.target; });
$('#ptTable').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.dataset.k) return;
  e.preventDefault();
  const all = [...document.querySelectorAll('#ptTable input')];
  const next = all[all.indexOf(e.target) + 1];
  if (next) next.focus(); else e.target.blur();
});
$('#btnSign').addEventListener('pointerdown', (e) => e.preventDefault()); // Fokus behalten
$('#btnSign').addEventListener('click', () => {
  if (!lastInput || !document.body.contains(lastInput)) return;
  const v = lastInput.value.trim();
  lastInput.value = v.startsWith('-') ? v.slice(1) : `-${v}`;
  lastInput.dispatchEvent(new Event('input', { bubbles: true }));
  lastInput.focus();
});
$('#btnAddRow').addEventListener('click', () => {
  state.points.push({ x: '', y: '', z: '', unsure: {} });
  saveState();
  renderTable();
  const inputs = document.querySelectorAll('#ptTable input');
  inputs[inputs.length - 3]?.focus();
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
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service Worker:', e));
}

// Start
history.replaceState({ step: 'name' }, '');
stack = ['name'];
show('name', { push: false });
