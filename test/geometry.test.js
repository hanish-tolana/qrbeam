// Lock-on brackets: jsQR's corner points → viewfinder coordinates → bracket arms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DENSITIES, buildTransfer, chunkSizeFor } from '../app/protocol.js';
import { QUIET_ZONE, qrMatrix, rasterize } from '../app/qr.js';
import { bracketPose, coverMap, pushOut, restSquare } from '../app/geometry.js';

const jsQR = (() => {
  const code = readFileSync(new URL('../app/vendor/jsQR.js', import.meta.url), 'utf8');
  const mod = { exports: {} };
  vm.runInThisContext(`(function (module, exports) {${code}\n})`)(mod, mod.exports);
  return mod.exports.default || mod.exports;
})();

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);

test('jsQR reports the four corners of a beamed code where they really are', () => {
  const t = buildTransfer({ data: new Uint8Array(300).fill(7), kind: 'text', size: 300, crc: 1, compressed: false, chunkSize: chunkSizeFor('medium') });
  const d = DENSITIES.medium;
  const matrix = qrMatrix(t.frames[0], d.version, d.ecc);
  const scale = 4;
  const img = rasterize(matrix, scale);
  const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
  assert.ok(code);
  const lo = QUIET_ZONE * scale;
  const hi = (QUIET_ZONE + matrix.size) * scale;
  const { topLeftCorner: tl, topRightCorner: tr, bottomRightCorner: br, bottomLeftCorner: bl } = code.location;
  for (const [p, x, y, name] of [
    [tl, lo, lo, 'top-left'],
    [tr, hi, lo, 'top-right'],
    [br, hi, hi, 'bottom-right'],
    [bl, lo, hi, 'bottom-left'],
  ]) {
    near(p.x, x, scale * 1.5, `${name} x`);
    near(p.y, y, scale * 1.5, `${name} y`);
  }
});

test('coverMap matches object-fit: cover for a wide camera in a 4:3 box', () => {
  // 1280×720 frame shown in an 800×600 box: scale 600/720, 1280*0.8333 = 1066.7 wide, cropped 133.3 each side.
  const [c, tl] = coverMap([{ x: 640, y: 360 }, { x: 0, y: 0 }], 1280, 720, 800, 600);
  near(c.x, 400, 1e-9, 'centre x');
  near(c.y, 300, 1e-9, 'centre y');
  near(tl.x, -133.333, 0.001, 'cropped left edge');
  near(tl.y, 0, 1e-9, 'top edge');
});

test('coverMap works for a downscaled scan of the frame and for mirrored front cameras', () => {
  // The scanner works on an 800×450 copy of a 1280×720 frame; same aspect, so the same place on screen.
  const a = coverMap([{ x: 320, y: 90 }], 1280 * 0.625, 720 * 0.625, 375, 500)[0];
  const b = coverMap([{ x: 512, y: 144 }], 1280, 720, 375, 500)[0];
  near(a.x, b.x, 1e-9, 'x');
  near(a.y, b.y, 1e-9, 'y');
  const m = coverMap([{ x: 100, y: 50 }], 400, 300, 400, 300, true)[0];
  assert.deepEqual(m, { x: 300, y: 50 });
});

test('pushOut moves corners away from the centre by the given distance', () => {
  const out = pushOut(restSquare(200, 200, 0.5), Math.SQRT2 * 10);
  assert.deepEqual(
    out.map((p) => [Math.round(p.x), Math.round(p.y)]),
    [
      [40, 40],
      [160, 40],
      [160, 160],
      [40, 160],
    ],
  );
});

test('bracketPose points the arms along the edges, even for a rotated code', () => {
  const square = bracketPose(restSquare(400, 300, 0.5));
  near(square[0].a1, 0, 1e-9, 'top-left arm → right');
  near(square[0].a2, Math.PI / 2, 1e-9, 'top-left arm → down');
  near(square[2].a1, Math.PI, 1e-9, 'bottom-right arm → left');
  near(square[0].len, 33, 1e-9, '22% of a 150 px edge');

  const r = Math.PI / 6;
  const rot = restSquare(400, 400, 0.5).map((p) => {
    const dx = p.x - 200;
    const dy = p.y - 200;
    return { x: 200 + dx * Math.cos(r) - dy * Math.sin(r), y: 200 + dx * Math.sin(r) + dy * Math.cos(r) };
  });
  const pose = bracketPose(rot);
  near(pose[0].a1, r, 1e-9, 'rotated top edge');
  near(pose[0].a2, r + Math.PI / 2, 1e-9, 'rotated left edge');

  const tiny = bracketPose(restSquare(40, 40, 0.5));
  assert.equal(tiny[0].len, 14, 'arms never shorter than 14 px');
  const huge = bracketPose(restSquare(2000, 2000, 0.9));
  assert.equal(huge[0].len, 46, 'arms never longer than 46 px');
});
