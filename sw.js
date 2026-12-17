// Service Worker: speichert die komplette App (inkl. Texterkennung) auf dem Handy,
// damit sie danach ohne Internet funktioniert.
const VERSION = 'rohr-csv-v9';
// Große Dateien der Texterkennung: eigener Speicher, wird nur bei neuer VENDOR-Nummer neu geladen
const VENDOR = 'rohr-csv-vendor-2';
const VENDOR_FILES = [
  'vendor/paddle/paddle.js',
  'vendor/paddle/ort-wasm-simd-threaded.mjs',
  'vendor/paddle/ort-wasm-simd-threaded.wasm',
  'vendor/paddle/PP-OCRv6_tiny_det.ort',
  'vendor/paddle/PP-OCRv6_tiny_rec.ort',
  'vendor/paddle/ppocrv6_tiny_dict.txt',
  'vendor/paddle/PP-OCRv6_small_rec.ort',
  'vendor/paddle/ppocrv6_dict.txt',
  'vendor/tesseract.min.js',
  'vendor/worker.min.js',
  'vendor/core/tesseract-core-lstm.wasm.js',
  'vendor/core/tesseract-core-simd-lstm.wasm.js',
  'vendor/core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'vendor/lang/eng.traineddata.gz',
];
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/style.css',
  'js/app.js',
  'js/csv.js',
  'js/parse.js',
  'js/preprocess.js',
  'js/ocr.js',
  'js/grid.js',
  'js/pipeline.js',
  'js/step.js',
  'js/stepfile.js',
  'js/assemble.js',
  'js/paddle-io.js',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    await (await caches.open(VERSION)).addAll(FILES);
    const v = await caches.open(VENDOR);
    for (const f of VENDOR_FILES) if (!(await v.match(f))) await v.add(f);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== VENDOR).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// App-Dateien: zuerst aus dem Netz (damit Updates sofort ankommen), ohne Internet aus
// dem Speicher. Texterkennung (vendor/, ~35 MB): immer aus dem Speicher.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.url.includes('/vendor/')) {
    event.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch(req, { cache: 'no-cache', signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await caches.match(req, { ignoreSearch: true });
      return hit || Response.error();
    }
  })());
});
