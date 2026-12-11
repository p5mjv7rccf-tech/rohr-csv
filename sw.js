// Service Worker: speichert die komplette App (inkl. Texterkennung) auf dem Handy,
// damit sie danach ohne Internet funktioniert.
const VERSION = 'rohr-csv-v2';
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
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'vendor/tesseract.min.js',
  'vendor/worker.min.js',
  'vendor/core/tesseract-core-lstm.wasm.js',
  'vendor/core/tesseract-core-simd-lstm.wasm.js',
  'vendor/core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'vendor/lang/eng.traineddata.gz',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Erst aus dem Speicher, sonst aus dem Netz.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((hit) => hit || fetch(event.request)),
  );
});
