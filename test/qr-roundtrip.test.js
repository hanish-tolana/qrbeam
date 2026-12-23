// End-to-end without a camera: frame bytes → QR code (qrcode-generator) → pixels → jsQR → frame bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  DENSITIES,
  Receiver,
  buildTransfer,
  chunkSizeFor,
  decodeFrame,
  finishTransfer,
  preparePayload,
  utf8Encode,
} from '../app/protocol.js';
import { qrMatrix, rasterize } from '../app/qr.js';

// jsQR ships as a browser/UMD bundle; load it with a CommonJS-style wrapper.
const jsQR = (() => {
  const code = readFileSync(new URL('../app/vendor/jsQR.js', import.meta.url), 'utf8');
  const mod = { exports: {} };
  vm.runInThisContext(`(function (module, exports) {${code}\n})`)(mod, mod.exports);
  return mod.exports.default || mod.exports;
})();

function scan(frameBytes, density, scale = 4) {
  const d = DENSITIES[density];
  const matrix = qrMatrix(frameBytes, d.version, d.ecc);
  assert.equal(matrix.size, 17 + 4 * d.version, 'fixed QR version per density');
  const img = rasterize(matrix, scale);
  const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
  assert.ok(code, `jsQR found the ${density} code`);
  return Uint8Array.from(code.binaryData);
}

function randomBytes(n, seed) {
  const out = new Uint8Array(n);
  let x = seed >>> 0 || 1; // xorshift32: incompressible test data
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

for (const density of Object.keys(DENSITIES)) {
  test(`full-size frames survive QR encode → decode exactly (${density})`, async () => {
    // all 256 byte values, a full payload, plus the metadata frame
    const original = randomBytes(chunkSizeFor(density) * 2 + 17, 99);
    const p = await preparePayload(original);
    const t = buildTransfer({ ...p, kind: 'file', name: 'scan-me.bin', mime: 'application/octet-stream', chunkSize: chunkSizeFor(density) });
    assert.equal(t.frames[0].length, DENSITIES[density].capacity, 'first frame is completely full');

    const rx = new Receiver();
    for (const frame of [t.meta, ...t.frames]) {
      const decoded = scan(frame, density);
      assert.deepEqual(decoded, frame, 'bytes match exactly');
      assert.ok(decodeFrame(decoded));
      rx.accept(decoded);
    }
    assert.ok(rx.complete);
    const item = await finishTransfer(rx);
    assert.deepEqual(item.bytes, original);
  });
}

test('every byte value 0-255 survives byte mode', () => {
  const bytes = new Uint8Array(256).map((_, i) => i);
  const matrix = qrMatrix(bytes, 0, 'M');
  const img = rasterize(matrix, 3);
  const code = jsQR(img.data, img.width, img.height);
  assert.deepEqual(Uint8Array.from(code.binaryData), bytes);
});

test('the ordinary "any camera" QR holds plain UTF-8 text', () => {
  const text = 'Wi-Fi: Café Ünïcode ✓ https://example.com/?q=1';
  const matrix = qrMatrix(utf8Encode(text), 0, 'M');
  const img = rasterize(matrix, 4);
  const code = jsQR(img.data, img.width, img.height);
  assert.equal(code.data, text);
  assert.equal(decodeFrame(Uint8Array.from(code.binaryData)), null, 'not mistaken for a Heliogram frame');
});
