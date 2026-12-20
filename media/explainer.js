// QR Beam explainer: every element is set from the time t in render(t). No timers.
// The QR codes and numbers come from media/frames.js (real frames made by make-frames.mjs).
(() => {
  const QB = window.QB;
  const info = QB.info;
  const owner = new URLSearchParams(location.search).get('owner') || 'hanish-tolana';
  const $ = (id) => document.getElementById(id);
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 3);
  /** 0 → 1 → 0 envelope: in at a, out at b, with fades of d seconds. */
  const envelope = (t, a, b, d = 0.3) => clamp((t - a) / d) * (1 - clamp((t - (b - d)) / d));
  /** Step response of the app's bracket spring (stiffness 320, damping 26): overshoots a little. */
  const springStep = (tau) => {
    if (tau <= 0) return 0;
    const w = Math.sqrt(320);
    const z = 26 / (2 * w);
    const wd = w * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w * tau) * (Math.cos(wd * tau) + ((z * w) / wd) * Math.sin(wd * tau));
  };

  // ---------------------------------------------------------------- timeline (seconds)
  const T_BEAM = 4.6; // the sender starts showing codes
  const T_SMALL = 14.05; // laptop shrinks to the left, phone comes in
  const T_LOCK = 15.0; // brackets lock on
  const T_RX = 15.2; // first code received
  const T_OUT = 30.25; // devices leave
  const T_END = 33.6; // end card
  const FPS = info.fps;
  const N = info.total;
  const S = QB.frames.length; // frames in one loop (data + info frames)

  // ---------------------------------------------------------------- QR frames → canvases
  const QUIET = 4;
  const frames = QB.frames.map((f) => {
    const bin = atob(f.bits);
    const n = f.size;
    const dim = n + QUIET * 2;
    const small = document.createElement('canvas');
    small.width = dim;
    small.height = dim;
    const sctx = small.getContext('2d');
    const img = sctx.createImageData(dim, dim);
    img.data.fill(255);
    for (let i = 0; i < n * n; i++) {
      if (!(bin.charCodeAt(i >> 3) & (128 >> (i & 7)))) continue;
      const p = ((Math.floor(i / n) + QUIET) * dim + (i % n) + QUIET) * 4;
      img.data[p] = img.data[p + 1] = img.data[p + 2] = 0;
    }
    sctx.putImageData(img, 0, 0);
    return { index: f.index, size: n, dim, small };
  });

  const posAt = (t) => Math.max(0, Math.floor((t - T_BEAM) * FPS));
  const frameAt = (t) => frames[posAt(t) % S];

  // Which codes the phone has at time t: it reads the code on screen 8 times a second, misses a few
  // in the first loop (as real cameras do) and picks them up on the next loop.
  const MISSED_FIRST_LOOP = new Set([2, 5, 9, 12, 16]);
  const arrivals = new Array(N).fill(Infinity);
  let metaAt = Infinity;
  for (let k = 0; k < S * 3; k++) {
    if (k < S && MISSED_FIRST_LOOP.has(k)) continue;
    const time = T_RX + k / FPS;
    const f = frameAt(time + 0.001);
    if (f.index === 0xffff) metaAt = Math.min(metaAt, time);
    else arrivals[f.index] = Math.min(arrivals[f.index], time);
    if (metaAt < Infinity && arrivals.every((a) => a < Infinity)) break;
  }
  const T_DONE = Math.max(metaAt, ...arrivals);
  const T_SHEET = T_DONE + 0.45;
  window.SCENE_INFO = { T_DONE, T_SHEET };

  // ---------------------------------------------------------------- static text from the real numbers
  const loopText = `One loop takes about ${Math.round(info.loopSeconds)} seconds at ${FPS} codes/s`;
  $('l-name').textContent = info.name;
  $('l-summary').textContent = `${info.size} · ${N} QR codes`;
  $('l-total').textContent = String(N);
  $('l-looptime').textContent = loopText;
  $('l-fps').textContent = `${FPS} codes/s`;
  $('p-file-name').textContent = info.name;
  $('p-file-size').textContent = `${info.size} · PNG image`;
  $('example-text').textContent = `${info.size} image · ${N} codes · one loop ≈ ${Math.round(info.loopSeconds)} s at ${FPS} codes/s`;
  $('url').innerHTML = '';
  const b = document.createElement('b');
  b.textContent = owner;
  $('url').append(b, '.github.io/qrbeam');

  // ---------------------------------------------------------------- liquid glass lens (same as app/fx.js)
  const SVG_NS = 'http://www.w3.org/2000/svg';
  let defs = null;
  let lensId = 0;
  function lensMap(w, h, radius, bezel) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    const d = img.data;
    const hw = w / 2;
    const hh = h / 2;
    const r = Math.max(0, radius);
    for (let y = 0; y < h; y++) {
      const py = y + 0.5 - hh;
      const qy = Math.abs(py) - (hh - r);
      for (let x = 0; x < w; x++) {
        const px = x + 0.5 - hw;
        const qx = Math.abs(px) - (hw - r);
        const ox = Math.max(qx, 0);
        const oy = Math.max(qy, 0);
        const dist = -(Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r);
        let dx = 0;
        let dy = 0;
        if (dist >= 0 && dist < bezel) {
          let nx;
          let ny;
          if (ox > 0 || oy > 0) {
            nx = ox * Math.sign(px);
            ny = oy * Math.sign(py);
          } else if (qx > qy) {
            nx = Math.sign(px);
            ny = 0;
          } else {
            nx = 0;
            ny = Math.sign(py);
          }
          const len = Math.hypot(nx, ny) || 1;
          const tt = 1 - dist / bezel;
          const k = 1 - Math.sqrt(1 - tt * tt);
          dx = (-nx / len) * k;
          dy = (-ny / len) * k;
        }
        const i = (y * w + x) * 4;
        d[i] = 128 + dx * 127;
        d[i + 1] = 128 + dy * 127;
        d[i + 2] = 128;
        d[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL('image/png');
  }
  function applyLens(el) {
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    if (w < 8 || h < 8) return;
    const radius = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, h / 2, w / 2);
    const bezel = Math.max(6, Math.min(Math.min(h, w) * 0.32, 40));
    const strength = Math.min(26, bezel * 0.9);
    if (!defs) {
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.style.position = 'absolute';
      defs = document.createElementNS(SVG_NS, 'defs');
      svg.append(defs);
      document.body.append(svg);
    }
    const id = `lens-${++lensId}`;
    const f = document.createElementNS(SVG_NS, 'filter');
    const set = (node, attrs) => Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, String(v)));
    set(f, { id, x: 0, y: 0, width: w, height: h, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
    const im = document.createElementNS(SVG_NS, 'feImage');
    set(im, { href: lensMap(w, h, radius, bezel), x: 0, y: 0, width: w, height: h, result: 'map', preserveAspectRatio: 'none' });
    f.append(im);
    const ch = [
      ['R', strength, '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'],
      ['G', strength * 0.93, '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0'],
      ['B', strength * 0.86, '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0'],
    ];
    for (const [c, s, m] of ch) {
      const dm = document.createElementNS(SVG_NS, 'feDisplacementMap');
      set(dm, { in: 'SourceGraphic', in2: 'map', scale: (s * 2).toFixed(1), xChannelSelector: 'R', yChannelSelector: 'G', result: `d${c}` });
      const cm = document.createElementNS(SVG_NS, 'feColorMatrix');
      set(cm, { in: `d${c}`, type: 'matrix', values: m, result: `c${c}` });
      f.append(dm, cm);
    }
    const b1 = document.createElementNS(SVG_NS, 'feBlend');
    set(b1, { in: 'cR', in2: 'cG', mode: 'screen', result: 'rg' });
    const b2 = document.createElementNS(SVG_NS, 'feBlend');
    set(b2, { in: 'rg', in2: 'cB', mode: 'screen' });
    f.append(b1, b2);
    defs.append(f);
    el.style.setProperty('--lens', `url(#${id})`);
    el.classList.add('lensing');
  }

  // ---------------------------------------------------------------- drawing helpers
  const lq = $('l-qr').getContext('2d');
  lq.imageSmoothingEnabled = false;
  let lastPos = -1;
  function drawLaptopQr(f, pos) {
    if (pos === lastPos) return;
    lastPos = pos;
    lq.drawImage(f.small, 0, 0, 425, 425);
  }

  const cam = $('p-cam').getContext('2d');
  /** The phone's camera picture: the computer screen with the code on it, slightly tilted and moving. */
  function drawCamera(t, f) {
    const W = 324;
    const g = cam.createLinearGradient(0, 0, W, W);
    g.addColorStop(0, '#2c2623');
    g.addColorStop(1, '#141011');
    cam.fillStyle = g;
    cam.fillRect(0, 0, W, W);
    const dx = Math.sin(t * 0.9) * 6;
    const dy = Math.cos(t * 0.7) * 4;
    const rot = ((-6 + Math.sin(t * 0.5) * 2) * Math.PI) / 180;
    const cx = W / 2 + dx;
    const cy = W / 2 + dy;
    cam.save();
    cam.translate(cx, cy);
    cam.rotate(rot);
    // the computer screen around the code
    cam.fillStyle = '#0c0a0d';
    cam.fillRect(-150, -128, 300, 256);
    const glow = cam.createRadialGradient(0, 0, 40, 0, 0, 170);
    glow.addColorStop(0, 'rgba(255,138,61,0.35)');
    glow.addColorStop(1, 'rgba(255,138,61,0)');
    cam.fillStyle = glow;
    cam.fillRect(-150, -128, 300, 256);
    const size = 214;
    cam.fillStyle = '#fff';
    cam.fillRect(-size / 2 - 6, -size / 2 - 6, size + 12, size + 12);
    cam.imageSmoothingEnabled = true;
    cam.drawImage(f.small, -size / 2, -size / 2, size, size);
    cam.restore();
    // soft lens vignette
    const v = cam.createRadialGradient(W / 2, W / 2, W * 0.35, W / 2, W / 2, W * 0.75);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, 'rgba(0,0,0,0.45)');
    cam.fillStyle = v;
    cam.fillRect(0, 0, W, W);
    // corners of the code's module area, as a QR reader would report them
    const half = (size * (f.size / f.dim)) / 2;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    return [
      [-half, -half],
      [half, -half],
      [half, half],
      [-half, half],
    ].map(([x, y]) => ({ x: cx + x * c - y * s, y: cy + x * s + y * c }));
  }

  const restSquare = (w, h, k = 0.58) => {
    const s = Math.min(w, h) * k;
    const x0 = (w - s) / 2;
    const y0 = (h - s) / 2;
    return [
      { x: x0, y: y0 },
      { x: x0 + s, y: y0 },
      { x: x0 + s, y: y0 + s },
      { x: x0, y: y0 + s },
    ];
  };
  const pushOut = (pts, by) => {
    const cx = pts.reduce((a, p) => a + p.x, 0) / 4;
    const cy = pts.reduce((a, p) => a + p.y, 0) / 4;
    return pts.map((p) => {
      const d = Math.hypot(p.x - cx, p.y - cy) || 1;
      return { x: p.x + ((p.x - cx) / d) * by, y: p.y + ((p.y - cy) / d) * by };
    });
  };
  const brEls = [...document.querySelectorAll('#p-br .br')];
  function placeBrackets(pts) {
    pts.forEach((a, i) => {
      const next = pts[(i + 1) % 4];
      const prev = pts[(i + 3) % 4];
      const len = Math.max(10, Math.min(30, Math.min(Math.hypot(next.x - a.x, next.y - a.y), Math.hypot(prev.x - a.x, prev.y - a.y)) * 0.22));
      const el = brEls[i];
      el.style.transform = `translate(${a.x.toFixed(1)}px, ${a.y.toFixed(1)}px)`;
      el.style.setProperty('--a1', `${Math.atan2(next.y - a.y, next.x - a.x).toFixed(4)}rad`);
      el.style.setProperty('--a2', `${Math.atan2(prev.y - a.y, prev.x - a.x).toFixed(4)}rad`);
      el.style.setProperty('--len', `${len.toFixed(1)}px`);
    });
  }

  const ring = $('p-ring').getContext('2d');
  /** The segmented progress ring, drawn like the app's: one segment per code. */
  function drawRing(t) {
    const size = 200;
    ring.setTransform(2, 0, 0, 2, 0, 0);
    ring.clearRect(0, 0, size, size);
    const thick = 12;
    const radius = size / 2 - thick / 2 - 6;
    const c = size / 2;
    const step = (Math.PI * 2) / N;
    const gap = Math.min(4 / radius, step * 0.3);
    const round = step * radius > thick * 2.4;
    ring.lineCap = round ? 'round' : 'butt';
    const inset = round ? thick / 2 / radius : 0;
    const start = -Math.PI / 2;
    const grad = ring.createConicGradient(start, c, c);
    grad.addColorStop(0, '#ff8a00');
    grad.addColorStop(0.55, '#ff2d78');
    grad.addColorStop(1, '#7c3aed');
    for (let i = 0; i < N; i++) {
      const a = start + i * step + gap / 2 + inset;
      const e = start + (i + 1) * step - gap / 2 - inset;
      ring.beginPath();
      ring.arc(c, c, radius, a, Math.max(a + 0.001, e));
      ring.strokeStyle = arrivals[i] <= t ? grad : 'rgba(120,120,128,0.26)';
      ring.lineWidth = thick;
      ring.stroke();
    }
    ring.save();
    for (let i = 0; i < N; i++) {
      const age = (t - arrivals[i]) / 0.65;
      if (age < 0 || age >= 1) continue;
      const a = start + i * step + gap / 2 + inset;
      const e = start + (i + 1) * step - gap / 2 - inset;
      ring.globalAlpha = 1 - age;
      ring.shadowColor = '#ff8a00';
      ring.shadowBlur = 18;
      ring.beginPath();
      ring.arc(c, c, radius, a, Math.max(a + 0.001, e));
      ring.strokeStyle = '#fff3e6';
      ring.lineWidth = thick + 6 * (1 - age);
      ring.stroke();
    }
    ring.restore();
  }

  // ---------------------------------------------------------------- render(t)
  const hook = $('hook');
  const laptop = $('laptop');
  const phone = $('phone');
  const caps = [...document.querySelectorAll('.cap')].map((el) => ({ el, a: Number(el.dataset.in), b: Number(el.dataset.out) }));
  const rest = restSquare(324, 324);

  function render(t) {
    // 1. hook
    const hookOut = 1 - clamp((t - 4.15) / 0.4);
    hook.style.opacity = String(hookOut);
    const l2 = clamp((t - 0.55) / 0.3);
    const l3 = clamp((t - 1.15) / 0.3);
    hook.querySelector('.l2').style.opacity = String(l2);
    hook.querySelector('.l2').style.transform = `translateY(${Math.round(24 * (1 - easeOut(l2)))}px)`;
    hook.querySelector('.l3').style.opacity = String(l3);
    hook.querySelector('.l3').style.transform = `translateY(${Math.round(24 * (1 - easeOut(l3)))}px)`;

    // 2. laptop window
    const pos = posAt(t);
    const f = frames[pos % S];
    drawLaptopQr(f, pos);
    const meta = f.index === 0xffff;
    $('l-counter').classList.toggle('meta', meta);
    $('l-kind').textContent = meta ? 'info frame: name, size, checksum' : 'frame';
    if (!meta) $('l-num').textContent = String(f.index + 1);
    else {
      // keep the last data frame number while the info frame shows
      let p = pos;
      while (p > 0 && frames[p % S].index === 0xffff) p--;
      $('l-num').textContent = frames[p % S].index === 0xffff ? '1' : String(frames[p % S].index + 1);
    }
    $('l-loop').style.transform = `scaleX(${((pos % S) + 1) / S})`;
    const age = t >= T_BEAM ? (((t - T_BEAM) * FPS) % 1) / FPS : 1;
    const pulse = 1 - clamp(age / 0.42);
    $('l-glow').style.opacity = String(0.5 + 0.45 * pulse);
    $('l-glow').style.transform = `scale(${1 + 0.07 * pulse})`;

    const small = t >= T_SMALL;
    laptop.classList.toggle('small', small);
    if (!small) {
      const a = clamp((t - T_BEAM) / 0.55) * (1 - clamp((t - (T_SMALL - 0.35)) / 0.35));
      laptop.style.opacity = String(a);
      laptop.style.transform = `translateY(${Math.round(40 * (1 - easeOut((t - T_BEAM) / 0.6)))}px)`;
    } else {
      const a = clamp((t - T_SMALL) / 0.45) * (1 - clamp((t - T_OUT) / 0.4));
      laptop.style.opacity = String(a);
      laptop.style.transform = `translateX(${Math.round(-40 * (1 - easeOut((t - T_SMALL) / 0.6)))}px) scale(0.7)`;
    }

    // 3. phone
    const pa = clamp((t - T_SMALL) / 0.5) * (1 - clamp((t - T_OUT) / 0.4));
    phone.style.opacity = String(pa);
    phone.style.transform = `translateX(${Math.round(70 * (1 - easeOut((t - T_SMALL) / 0.65)))}px)`;
    if (pa > 0) {
      const corners = drawCamera(t, f);
      const locked = t >= T_LOCK && t < T_DONE + 0.3;
      let pts = rest;
      if (t >= T_LOCK) {
        const target = pushOut(corners, 7);
        const u = t < T_DONE + 0.3 ? springStep(t - T_LOCK) : 1 - springStep(t - (T_DONE + 0.3));
        pts = rest.map((p, i) => ({ x: p.x + (target[i].x - p.x) * u, y: p.y + (target[i].y - p.y) * u }));
      }
      placeBrackets(pts);
      $('p-br').classList.toggle('locked', locked);
      $('p-pill').classList.toggle('locked', locked);
      const got = arrivals.filter((a) => a <= t).length;
      const done = t >= T_DONE;
      $('p-pill-text').textContent = done ? 'Received' : t < T_LOCK ? 'Looking for QR Beam codes' : got ? `Locked on · ${got} of ${N}` : 'Locked on';
      $('p-pct').textContent = `${done ? 100 : Math.floor((got / N) * 100)}%`;
      $('p-count').textContent = `${got} of ${N} codes`;
      $('p-status').textContent = done ? 'Received and checked.' : got ? `Receiving “${info.name}” (${info.size}). Keep the camera steady.` : 'Looking for QR Beam codes…';
      drawRing(t);

      // result sheet
      const st = t - T_SHEET;
      $('p-dim').style.opacity = String(clamp(st / 0.3));
      const rise = st <= 0 ? 0 : clamp(springStep(st * 0.8), 0, 1.04);
      $('p-sheet').style.transform = `translateY(${Math.round(540 * (1 - rise))}px)`;
      const pop = clamp(springStep(st - 0.15), 0, 1.06);
      $('p-badge').style.transform = `scale(${(0.4 + 0.6 * pop).toFixed(3)})`;
      $('p-badge').style.opacity = String(clamp((st - 0.15) / 0.2));
      $('p-badge-ring').style.strokeDashoffset = String(176 * (1 - easeOut((st - 0.25) / 0.7)));
      $('p-badge-check').style.strokeDashoffset = String(44 * (1 - easeOut((st - 0.55) / 0.45)));
    }

    // example numbers
    $('example').style.opacity = String(envelope(t, 25.3, 30.3, 0.35));

    // 4. privacy beat
    const off = envelope(t, 30.5, T_END, 0.35);
    $('offline').style.opacity = String(off);
    ['chip-1', 'chip-2', 'chip-3'].forEach((id, i) => {
      const k = clamp((t - 30.75 - i * 0.18) / 0.35);
      $(id).style.opacity = String(k);
      $(id).style.transform = `translateY(${Math.round(30 * (1 - easeOut(k)))}px)`;
    });

    // 5. end card
    const e = clamp((t - T_END) / 0.5);
    $('end').style.opacity = String(e);
    $('end').style.transform = `translateY(${Math.round(30 * (1 - easeOut(e)))}px)`;

    // captions
    for (const c of caps) c.el.style.opacity = String(envelope(t, c.a, c.b, 0.25));
  }

  // Lenses need final sizes, so wait for the fonts before measuring.
  document.fonts.ready.then(() => {
    document.querySelectorAll('.liquid').forEach(applyLens);
    render(0);
    window.render = render;
    window.SCENE = { width: 1920, height: 1080, duration: 38, fps: 30 };
  });
})();
