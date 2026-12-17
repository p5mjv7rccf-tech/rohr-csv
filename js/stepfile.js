// Liest eine STEP-Datei als Text – auch wenn sie gepackt (ZIP, GZIP) oder in UTF-16 gespeichert ist.
// Manche Programme und Messenger verschicken STEP-Dateien so.

async function inflate(bytes, format) {
  const ds = new DecompressionStream(format);
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzipStep(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // Ende des zentralen Verzeichnisses suchen
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Die ZIP-Datei ist beschädigt.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let n = 0; n < count && dv.getUint32(p, true) === 0x02014b50; n++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    entries.push({ name, method, csize, local });
    p += 46 + nlen + xlen + clen;
  }
  const e = entries.find((x) => /\.(stp|step)$/i.test(x.name)) || entries.find((x) => !x.name.endsWith('/'));
  if (!e) throw new Error('In der ZIP-Datei ist keine STEP-Datei.');
  const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
  const data = buf.subarray(start, start + e.csize);
  if (e.method === 0) return data;
  if (e.method === 8) return inflate(data, 'deflate-raw');
  throw new Error('Diese ZIP-Datei ist mit einem unbekannten Verfahren gepackt.');
}

export async function readStepText(file) {
  let buf = new Uint8Array(await file.arrayBuffer());
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) buf = await unzipStep(buf);
  else if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = await inflate(buf, 'gzip');
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  // UTF-16 ohne Kennung: jedes zweite Byte 0
  if (buf.length > 100 && buf[1] === 0 && buf[3] === 0 && buf[5] === 0) return new TextDecoder('utf-16le').decode(buf);
  return new TextDecoder('latin1').decode(buf);
}
