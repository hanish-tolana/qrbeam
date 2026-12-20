// Turns bytes into a QR module matrix using the vendored qrcode-generator. No DOM.
import qrcode from './vendor/qrcode.mjs';
import { bytesToBinaryString } from './protocol.js';

/**
 * @param {Uint8Array} bytes raw bytes, stored 1:1 in byte mode
 * @param {number} version QR version 1-40, or 0 to pick the smallest that fits
 * @param {'L'|'M'|'Q'|'H'} ecc error correction level
 * @returns {{size: number, modules: Uint8Array}} size×size matrix, 1 = dark
 */
export function qrMatrix(bytes, version, ecc) {
  const qr = qrcode(version, ecc);
  qr.addData(bytesToBinaryString(bytes), 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  const modules = new Uint8Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) modules[r * size + c] = qr.isDark(r, c) ? 1 : 0;
  }
  return { size, modules };
}

/** Quiet zone (white border) in modules, as the QR standard asks for. */
export const QUIET_ZONE = 4;

/**
 * Renders a matrix to an RGBA pixel buffer (used by tests; the app draws on a canvas instead).
 * @returns {{width: number, height: number, data: Uint8ClampedArray}}
 */
export function rasterize(matrix, scale = 4, quiet = QUIET_ZONE) {
  const dim = (matrix.size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (!matrix.modules[r * matrix.size + c]) continue;
      for (let y = 0; y < scale; y++) {
        let p = (((r + quiet) * scale + y) * dim + (c + quiet) * scale) * 4;
        for (let x = 0; x < scale; x++, p += 4) {
          data[p] = 0;
          data[p + 1] = 0;
          data[p + 2] = 0;
        }
      }
    }
  }
  return { width: dim, height: dim, data };
}
