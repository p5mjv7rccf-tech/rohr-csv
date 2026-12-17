// Baut PaddleOCR für die App (offline): ein JS-Bündel + WASM-Laufzeit + Modelle nach vendor/paddle/.
//   node build-paddle.mjs
// Die Modelle werden beim ersten Lauf von bench.mjs heruntergeladen (~/.cache/ppu-paddle-ocr).
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OUT = path.resolve(import.meta.dirname, '../vendor/paddle');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

await build({
  stdin: {
    contents: "export { PaddleOcrService } from 'ppu-paddle-ocr/web'; export * as ort from 'onnxruntime-web';",
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  format: 'esm',
  minify: true,
  target: ['es2020', 'safari15'],
  alias: { 'onnxruntime-web': path.resolve(import.meta.dirname, 'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs') },
  outfile: path.join(OUT, 'paddle.js'),
  logLevel: 'warning',
});

const ortDist = path.resolve(import.meta.dirname, 'node_modules/onnxruntime-web/dist');
for (const f of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) fs.copyFileSync(path.join(ortDist, f), path.join(OUT, f));

const cache = path.join(os.homedir(), '.cache/ppu-paddle-ocr');
const findIn = (name) => {
  for (const d of fs.readdirSync(cache)) { const p = path.join(cache, d, name); if (fs.existsSync(p)) return p; }
  throw new Error(`${name} fehlt – erst "node bench.mjs paddle" laufen lassen`);
};
for (const f of ['PP-OCRv6_tiny_det.ort', 'PP-OCRv6_tiny_rec.ort', 'ppocrv6_tiny_dict.txt', 'PP-OCRv6_small_rec.ort', 'ppocrv6_dict.txt']) fs.copyFileSync(findIn(f), path.join(OUT, f));

fs.writeFileSync(path.join(OUT, 'LICENSES.txt'), [
  'ppu-paddle-ocr – MIT License – https://github.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr',
  'ppu-ocv – MIT License – https://github.com/PT-Perkasa-Pilar-Utama/ppu-ocv',
  'ONNX Runtime Web – MIT License – https://github.com/microsoft/onnxruntime',
  'PP-OCRv6 Modelle (PaddleOCR) – Apache License 2.0 – https://github.com/PaddlePaddle/PaddleOCR',
  '', fs.readFileSync(path.resolve(import.meta.dirname, 'node_modules/ppu-paddle-ocr/LICENSE'), 'utf8'),
].join('\n'));

for (const f of fs.readdirSync(OUT)) console.log(f.padEnd(32), (fs.statSync(path.join(OUT, f)).size / 1e6).toFixed(2), 'MB');
