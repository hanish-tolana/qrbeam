// Geometry for the receiver's lock-on brackets. Pure functions: no DOM, tested in Node.

/**
 * Maps points from a source image (a camera frame) to a box that shows the image with
 * `object-fit: cover`, optionally mirrored horizontally (front cameras).
 * @param {{x:number,y:number}[]} points
 * @returns {{x:number,y:number}[]}
 */
export function coverMap(points, srcW, srcH, dstW, dstH, mirror = false) {
  const s = Math.max(dstW / srcW, dstH / srcH);
  const ox = (dstW - srcW * s) / 2;
  const oy = (dstH - srcH * s) / 2;
  return points.map((p) => {
    const x = ox + p.x * s;
    return { x: mirror ? dstW - x : x, y: oy + p.y * s };
  });
}

/** Moves each corner `by` pixels away from the centre of the four, so brackets sit just outside the code. */
export function pushOut(corners, by) {
  const cx = corners.reduce((a, p) => a + p.x, 0) / corners.length;
  const cy = corners.reduce((a, p) => a + p.y, 0) / corners.length;
  return corners.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const d = Math.hypot(dx, dy) || 1;
    return { x: p.x + (dx / d) * by, y: p.y + (dy / d) * by };
  });
}

/**
 * For corners in order (top-left, top-right, bottom-right, bottom-left), the two arm angles of each
 * bracket (radians, pointing at the neighbouring corners) and an arm length that suits the code's size.
 */
export function bracketPose(corners, { min = 14, max = 46, ratio = 0.22 } = {}) {
  return corners.map((a, i) => {
    const next = corners[(i + 1) % corners.length];
    const prev = corners[(i + corners.length - 1) % corners.length];
    const e1 = Math.hypot(next.x - a.x, next.y - a.y);
    const e2 = Math.hypot(prev.x - a.x, prev.y - a.y);
    return {
      x: a.x,
      y: a.y,
      a1: Math.atan2(next.y - a.y, next.x - a.x),
      a2: Math.atan2(prev.y - a.y, prev.x - a.x),
      len: Math.max(min, Math.min(max, Math.min(e1, e2) * ratio)),
    };
  });
}

/** A centred square (as four corners) covering `fraction` of the shorter side: where brackets rest. */
export function restSquare(w, h, fraction = 0.58) {
  const s = Math.min(w, h) * fraction;
  const x0 = (w - s) / 2;
  const y0 = (h - s) / 2;
  return [
    { x: x0, y: y0 },
    { x: x0 + s, y: y0 },
    { x: x0 + s, y: y0 + s },
    { x: x0, y: y0 + s },
  ];
}
