// Decodes QR codes off the main thread so the camera preview stays smooth.
/* global jsQR */
importScripts('vendor/jsQR.js');

/** The four corners of the code in image pixels: top-left, top-right, bottom-right, bottom-left. */
function cornersOf(location) {
  if (!location) return null;
  const { topLeftCorner: a, topRightCorner: b, bottomRightCorner: c, bottomLeftCorner: d } = location;
  return [a, b, c, d].map((p) => ({ x: p.x, y: p.y }));
}

self.onmessage = (event) => {
  const { id, width, height, buffer } = event.data;
  let result = null;
  try {
    const code = jsQR(new Uint8ClampedArray(buffer), width, height, { inversionAttempts: 'dontInvert' });
    if (code) result = { bytes: Uint8Array.from(code.binaryData), text: code.data, corners: cornersOf(code.location) };
  } catch {
    result = null;
  }
  self.postMessage({ id, result });
};
