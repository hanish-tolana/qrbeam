// Heliogram user interface. All logic that does not touch the page lives in protocol.js and qr.js.
import { describeCode } from './codes.js';
import { setupMaker } from './maker.js';
import { initSuite, takeSharedFiles } from './suite.js';
import { initFx, capsule, countUp, initSegmented, haptic, viewTransition, reducedMotion } from './fx.js';
import {
  DENSITIES,
  MAX_FILE_BYTES,
  META_INDEX,
  SOFT_LIMIT_BYTES,
  Receiver,
  buildTransfer,
  chunkSizeFor,
  decodeFrame,
  finishTransfer,
  formatBytes,
  preparePayload,
  sanitizeFileName,
  secondsPerLoop,
  utf8Encode,
} from './protocol.js';
import { QUIET_ZONE, qrMatrix } from './qr.js';
import { bracketPose, coverMap, pushOut, restSquare } from './geometry.js';

initFx();

if (location.protocol === 'app:') document.documentElement.classList.add('is-desktop');

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

const $ = (id) => document.getElementById(id);
const PLAIN_QR_MAX_BYTES = 800;

// ------------------------------------------------------------------ small helpers

/** "about 12 seconds", "about 3 minutes", or "less than a second". */
function aboutDuration(seconds) {
  return seconds < 1 ? 'less than a second' : `about ${formatDuration(seconds)}`;
}

function formatDuration(seconds) {
  if (seconds < 60) {
    const s = Math.round(seconds);
    return `${s} second${s === 1 ? '' : 's'}`;
  }
  const m = Math.round(seconds / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

function clock(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function plural(n, word) {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Moves focus to `el` when the focused control has just been hidden, so keyboard users don't lose their place. */
function rescueFocus(el) {
  const a = document.activeElement;
  if (!a || a === document.body || !a.getClientRects().length || a.closest('.capsule')) el.focus({ preventScroll: true });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    capsule.show('Copied', { tone: 'ok' });
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'visually-hidden';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) capsule.show('Copied', { tone: 'ok' });
    else capsule.show('Could not copy. Select the text and copy it yourself.', { tone: 'warn', duration: 4000 });
  }
}

/** Keeps the screen on while beaming or scanning, where the browser allows it. */
const wake = {
  lock: null,
  wanted: false,
  pending: false,
  async request() {
    this.wanted = true;
    if (!('wakeLock' in navigator) || this.lock || this.pending) return;
    this.pending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      // release() may have been called while the request was pending: don't keep the screen on then.
      if (!this.wanted) {
        lock.release().catch(() => {});
        return;
      }
      this.lock = lock;
      lock.addEventListener('release', () => {
        if (this.lock === lock) this.lock = null;
      });
    } catch {
      /* not allowed right now; harmless */
    } finally {
      this.pending = false;
    }
  },
  release() {
    this.wanted = false;
    this.lock?.release().catch(() => {});
    this.lock = null;
  },
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wake.wanted) wake.request();
});

/** Draws a QR matrix on a canvas with whole-pixel modules and a white quiet zone. */
function drawQr(canvas, matrix, maxCssPx) {
  const dpr = window.devicePixelRatio || 1;
  const modules = matrix.size + QUIET_ZONE * 2;
  const scale = Math.max(1, Math.floor((maxCssPx * dpr) / modules));
  const px = modules * scale;
  if (canvas.width !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  canvas.style.width = `${px / dpr}px`;
  canvas.style.height = `${px / dpr}px`;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = '#000';
  const n = matrix.size;
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!matrix.modules[r * n + c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && matrix.modules[r * n + c]) c++;
      ctx.fillRect((start + QUIET_ZONE) * scale, (r + QUIET_ZONE) * scale, (c - start) * scale, scale);
    }
  }
}

function setIcon(button, id) {
  button.querySelector('use')?.setAttribute('href', `#${id}`);
}

// ------------------------------------------------------------------ mode: Send / Receive

let mode = 'send';
const modeSeg = initSegmented($('mode'), (value) => setMode(value));

function setMode(next) {
  if (next === mode) return;
  mode = next;
  if (next === 'receive' && send.transfer && !send.paused) setPaused(true);
  if (next !== 'receive') stopCamera();
  if (next === 'make' && send.transfer && !send.paused) setPaused(true);
  viewTransition(() => {
    $('panel-send').hidden = next !== 'send';
    $('panel-receive').hidden = next !== 'receive';
    $('panel-make').hidden = next !== 'make';
    if (next === 'receive') {
      brackets.relax(true);
      drawRing();
    } else if (next === 'send' && send.transfer) {
      drawCurrent();
    }
  });
}

// ------------------------------------------------------------------ send: compose

const send = {
  kind: 'text',
  file: null,
  payload: null,
  transfer: null,
  pos: 0,
  timer: 0,
  paused: false,
  fps: 8,
  density: 'medium',
  cache: new Map(),
  plainBytes: null,
  lastIndex: -1,
};

const textEl = $('text');
const fileEl = $('file');
const dropzone = $('dropzone');
const kindSeg = initSegmented($('kind'), (value) => setKind(value));
initSegmented($('density'), (value) => setDensity(value));

function setKind(kind) {
  send.kind = kind;
  $('text-input').hidden = kind !== 'text';
  $('file-input').hidden = kind !== 'file';
  validateCompose();
}

function estimateLoop(bytes) {
  const total = Math.max(1, Math.ceil(bytes / chunkSizeFor(send.density)));
  return secondsPerLoop(total, send.fps);
}

function validateCompose() {
  const warn = $('send-warning');
  let ok = false;
  let message = '';
  let level = 'warn';
  if (send.kind === 'text') {
    const bytes = utf8Encode(textEl.value).length;
    const chars = [...textEl.value].length;
    let line = `${plural(chars, 'character')} · ${formatBytes(bytes)}`;
    if (bytes > 0) {
      const codes = Math.max(1, Math.ceil(bytes / chunkSizeFor(send.density)));
      line += ` · up to ${plural(codes, 'QR code')}`;
      if (bytes <= PLAIN_QR_MAX_BYTES) line += ' · also fits in one ordinary QR code';
    }
    $('text-count').textContent = line;
    ok = bytes > 0 && bytes <= MAX_FILE_BYTES;
    if (bytes > MAX_FILE_BYTES) {
      message = 'That is more than 5 MB of text, which is too much to send with QR codes.';
      level = 'danger';
    } else if (bytes > SOFT_LIMIT_BYTES) {
      message = `That is a lot of text. One loop takes ${aboutDuration(estimateLoop(bytes))} (less if it compresses well).`;
    }
  } else {
    const f = send.file;
    $('file-info').hidden = !f;
    dropzone.hidden = !!f;
    if (f) {
      $('file-name').textContent = f.name;
      $('file-size').textContent = `${formatBytes(f.size)}${f.type ? ` · ${f.type}` : ''}`;
      if (f.size === 0) {
        message = 'This file is empty.';
        level = 'danger';
      } else if (f.size > MAX_FILE_BYTES) {
        message = `This file is ${formatBytes(f.size)}. Heliogram can send files up to 5 MB.`;
        level = 'danger';
      } else {
        ok = true;
        if (f.size > SOFT_LIMIT_BYTES) {
          message = `Large file: one loop takes ${aboutDuration(estimateLoop(f.size))} at the current settings (less if it compresses well). Heliogram works best for files under 300 KB.`;
        }
      }
    }
  }
  warn.hidden = !message;
  // A status region: rewrite it only when the message changes, so screen readers don't hear it on every keystroke.
  if (warn.textContent !== message) warn.textContent = message;
  warn.className = `notice ${level}`;
  $('start-send').disabled = !ok;
}

textEl.addEventListener('input', validateCompose);

function chooseFile(file) {
  send.file = file || null;
  validateCompose();
}

// A file sent here from another app's Share menu.
takeSharedFiles('heliogram').then(([file, ...more]) => {
  if (!file) return;
  modeSeg.select('send');
  setMode('send');
  kindSeg.select('file');
  setKind('file');
  chooseFile(file);
  capsule.show(more.length ? `${file.name} is ready. Files are sent one at a time.` : `${file.name} is ready to send`, { tone: 'ok' });
}).catch(() => {});

fileEl.addEventListener('change', () => chooseFile(fileEl.files[0]));
$('file-clear').addEventListener('click', () => {
  const previous = send.file;
  fileEl.value = '';
  chooseFile(null);
  dropzone.focus?.();
  capsule.show('File removed', { tone: 'info', action: { label: 'Undo', onClick: () => chooseFile(previous) } });
});

const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('over');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('over'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('over');
  const file = e.dataTransfer?.files?.[0];
  if (file) chooseFile(file);
});
// A file dropped anywhere but the drop zone must not make the browser open it in place of the app.
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e) || dropzone.contains(e.target)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'none';
});
document.addEventListener('drop', (e) => {
  if (hasFiles(e) && !dropzone.contains(e.target)) e.preventDefault();
});
// Dragging a file over the Send panel while "Text" is selected switches to "File".
$('panel-send').addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || send.kind === 'file' || !$('compose').offsetParent) return;
  kindSeg.select('file');
  setKind('file');
});

// ------------------------------------------------------------------ send: beaming

const beamEl = $('beam');
const beamCanvas = $('beam-canvas');
const stage = $('stage');

function frameBytes(index) {
  return index === META_INDEX ? send.transfer.meta : send.transfer.frames[index];
}

function frameMatrix(index) {
  let m = send.cache.get(index);
  if (!m) {
    const d = DENSITIES[send.density];
    m = qrMatrix(frameBytes(index), d.version, d.ecc);
    send.cache.set(index, m);
    if (send.cache.size > 600) send.cache.delete(send.cache.keys().next().value);
  }
  return m;
}

function stageSize() {
  if (document.fullscreenElement === stage) return Math.min(window.innerWidth - 24, window.innerHeight - 110) - 20;
  const width = stage.clientWidth - 36 - 20;
  return Math.max(160, Math.min(width, window.innerHeight * 0.6, 560));
}

function drawCurrent() {
  const t = send.transfer;
  if (!t || beamEl.hidden) return;
  const index = t.schedule[send.pos];
  drawQr(beamCanvas, frameMatrix(index), stageSize());
  const meta = index === META_INDEX;
  $('counter').classList.toggle('meta', meta);
  $('frame-kind').textContent = meta ? 'info frame: name, size, checksum' : 'frame';
  if (!meta) $('frame-num').textContent = String(index + 1);
  $('loop-fill').style.transform = `scaleX(${((send.pos + 1) / t.schedule.length).toFixed(4)})`;
  if (index !== send.lastIndex) pulse();
  send.lastIndex = index;
}

/** Soft glow that breathes out from the code on every new frame. */
function pulse() {
  if (reducedMotion() || send.paused) return;
  const dur = Math.min(420, 900 / send.fps);
  $('beam-glow').animate(
    [
      { opacity: 0.95, transform: 'scale(1.07)' },
      { opacity: 0.5, transform: 'scale(1)' },
    ],
    { duration: dur, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  );
}

function tick() {
  send.timer = 0;
  if (send.paused || !send.transfer) return;
  const started = performance.now();
  drawCurrent();
  send.pos = (send.pos + 1) % send.transfer.schedule.length;
  // Making a code takes a few milliseconds: leave that out of the wait, so the speed shown is the speed you get.
  send.timer = setTimeout(tick, Math.max(0, 1000 / send.fps - (performance.now() - started)));
}

function updateBeamSummary() {
  const p = send.payload;
  const t = send.transfer;
  if (!p || !t) return;
  $('beam-what').textContent = p.kind === 'file' ? p.name : 'Text';
  const zipped = p.compressed ? ` · compressed to ${formatBytes(p.data.length)}` : '';
  $('beam-summary').textContent = `${formatBytes(p.size)}${zipped} · ${plural(t.total, 'QR code')}`;
  $('frame-total').textContent = String(t.total);
  $('loop-time').textContent = `One loop takes ${aboutDuration(secondsPerLoop(t.total, send.fps))} at ${send.fps} codes/s`;
}

function rebuildTransfer() {
  const p = send.payload;
  send.transfer = buildTransfer({
    data: p.data,
    kind: p.kind,
    name: p.name,
    mime: p.mime,
    size: p.size,
    crc: p.crc,
    compressed: p.compressed,
    chunkSize: chunkSizeFor(send.density),
  });
  send.cache.clear();
  send.pos = 0;
  send.lastIndex = -1;
  $('frame-num').textContent = '1';
  updateBeamSummary();
}

function setPaused(paused) {
  send.paused = paused;
  const btn = $('pause');
  btn.querySelector('span').textContent = paused ? 'Resume' : 'Pause';
  setIcon(btn, paused ? 'i-play' : 'i-pause');
  beamEl.classList.toggle('paused', paused);
  $('beam-state').textContent = paused ? 'Paused' : 'Beaming';
  $('beam-dot').classList.toggle('live', !paused);
  $('beam-live').textContent = paused ? 'Paused.' : 'Beaming.';
  clearTimeout(send.timer);
  send.timer = 0;
  if (paused) wake.release();
  else {
    wake.request();
    tick();
  }
}

/** Shows the beaming view for the current send.transfer and starts the loop. */
function showBeam() {
  const vt = viewTransition(() => {
    $('compose').hidden = true;
    beamEl.hidden = false;
    const plainCard = $('plain-qr-card');
    const bytes = send.plainBytes;
    plainCard.hidden = !bytes;
    if (bytes) {
      const plain = qrMatrix(bytes, 0, bytes.length > 400 ? 'L' : 'M');
      drawQr($('plain-canvas'), plain, Math.max(150, Math.min(240, plainCard.clientWidth - 60)));
    }
    send.lastIndex = -1;
    drawCurrent();
  });
  setPaused(false);
  // Start beaming (or Undo) was just hidden: keyboard users carry on from the beam controls.
  (vt?.updateCallbackDone ?? Promise.resolve()).then(() => rescueFocus($('pause')));
  (vt?.finished ?? Promise.resolve()).then(() => stage.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }));
}

async function startBeam() {
  const btn = $('start-send');
  btn.disabled = true;
  try {
    let bytes;
    let name = '';
    let mime = '';
    if (send.kind === 'text') {
      bytes = utf8Encode(textEl.value);
    } else {
      bytes = new Uint8Array(await send.file.arrayBuffer());
      name = send.file.name;
      mime = send.file.type;
    }
    const prepared = await preparePayload(bytes);
    send.payload = { ...prepared, kind: send.kind, name, mime };
    send.plainBytes = send.kind === 'text' && bytes.length <= PLAIN_QR_MAX_BYTES ? bytes : null;
    rebuildTransfer();
    showBeam();
  } catch (err) {
    const warn = $('send-warning');
    warn.hidden = false;
    warn.className = 'notice danger';
    warn.textContent = `Could not prepare the transfer: ${err.message || err}`;
  } finally {
    btn.disabled = false;
    if ($('compose').hidden === false) validateCompose();
  }
}

function stopBeam() {
  const saved = { payload: send.payload, transfer: send.transfer, density: send.density, plainBytes: send.plainBytes };
  clearTimeout(send.timer);
  send.timer = 0;
  send.transfer = null;
  send.payload = null;
  send.cache.clear();
  wake.release();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  const vt = viewTransition(() => {
    beamEl.hidden = true;
    $('compose').hidden = false;
    validateCompose();
  });
  (vt?.updateCallbackDone ?? Promise.resolve()).then(() => $('start-send').focus({ preventScroll: true }));
  capsule.show('Stopped beaming', {
    tone: 'info',
    action: {
      label: 'Undo',
      onClick: () => {
        // The capsule stays up after switching to Receive: bring the beam back where it can be seen.
        if (mode !== 'send') {
          modeSeg.select('send');
          setMode('send');
        }
        // Same session as before, so a receiver that is part-way through simply carries on.
        send.payload = saved.payload;
        send.plainBytes = saved.plainBytes;
        if (saved.density === send.density) {
          send.transfer = saved.transfer;
          send.pos = 0;
          updateBeamSummary();
        } else rebuildTransfer();
        showBeam();
      },
    },
  });
}

$('start-send').addEventListener('click', startBeam);
$('stop-send').addEventListener('click', stopBeam);
$('pause').addEventListener('click', () => setPaused(!send.paused));

const speedEl = $('speed');
function syncSpeed() {
  send.fps = Number(speedEl.value);
  const pct = ((send.fps - Number(speedEl.min)) / (Number(speedEl.max) - Number(speedEl.min))) * 100;
  speedEl.style.setProperty('--pct', `${pct}%`);
  $('speed-out').textContent = `${send.fps} codes/s`;
}
speedEl.addEventListener('input', () => {
  syncSpeed();
  updateBeamSummary();
  validateCompose();
});

const DENSITY_HINTS = {
  small: 'Easiest to scan, for older or blurry cameras. Fewer bytes per code.',
  medium: 'Balanced. Works with most phone cameras.',
  large: 'Fastest. Needs a sharp camera and a steady hand.',
};

function setDensity(value) {
  send.density = value;
  $('density-hint').textContent = DENSITY_HINTS[value];
  validateCompose();
  if (!send.transfer) return;
  rebuildTransfer();
  drawCurrent();
  capsule.show('Code size changed. The receiver switches over by itself.', { tone: 'info' });
}

const fsBtn = $('fullscreen');
if (!document.fullscreenEnabled) fsBtn.hidden = true;
fsBtn.addEventListener('click', () => stage.requestFullscreen().catch(() => capsule.show('Full screen is not available here.', { tone: 'warn' })));
$('exit-fullscreen').addEventListener('click', () => document.exitFullscreen().catch(() => {}));
document.addEventListener('fullscreenchange', () => {
  stage.classList.toggle('is-fullscreen', document.fullscreenElement === stage);
  drawCurrent();
});

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (send.transfer) drawCurrent();
    drawRing();
  }, 120);
});

// ------------------------------------------------------------------ receive: lock-on brackets

const viewfinder = $('viewfinder');
const video = $('video');

/**
 * Four corner brackets that spring onto the QR code the decoder found (its corner points, mapped to
 * the viewfinder), and relax back to a centred square when no code is in view.
 */
const brackets = {
  root: $('brackets'),
  els: [...document.querySelectorAll('#brackets .br')],
  pos: null,
  target: null,
  locked: false,
  lastSeen: 0,
  raf: 0,
  last: 0,

  rest() {
    return restSquare(viewfinder.clientWidth, viewfinder.clientHeight);
  },

  lock(points) {
    // The arms sit just outside the code.
    this.target = pushOut(points, 10);
    this.lastSeen = performance.now();
    if (!this.locked) {
      this.locked = true;
      this.root.classList.add('locked');
      viewfinder.classList.add('locked');
      $('vf-status').classList.add('locked');
      updateVfStatus();
    }
    this.animate();
  },

  relax(immediate = false) {
    this.target = this.rest();
    if (this.locked) {
      this.locked = false;
      this.root.classList.remove('locked');
      viewfinder.classList.remove('locked');
      $('vf-status').classList.remove('locked');
      updateVfStatus();
    }
    if (immediate || !this.pos) this.pos = this.target.map((p) => ({ x: p.x, y: p.y, vx: 0, vy: 0 }));
    this.animate();
  },

  /** Called for every scanned camera image: relaxes after a short while without a code. */
  missed() {
    if (this.locked && performance.now() - this.lastSeen > 450) this.relax();
  },

  animate() {
    if (!this.target) return;
    if (!this.pos) this.pos = this.target.map((p) => ({ x: p.x, y: p.y, vx: 0, vy: 0 }));
    if (reducedMotion()) {
      this.pos = this.target.map((p) => ({ x: p.x, y: p.y, vx: 0, vy: 0 }));
      this.render();
      return;
    }
    if (this.raf) return;
    this.last = performance.now();
    const step = (now) => {
      const dt = Math.min(0.033, (now - this.last) / 1000);
      this.last = now;
      let moving = false;
      this.pos.forEach((p, i) => {
        const t = this.target[i];
        // Stiff, slightly under-damped spring: snaps on with a small overshoot.
        const k = 320;
        const c = 26;
        p.vx += (-k * (p.x - t.x) - c * p.vx) * dt;
        p.vy += (-k * (p.y - t.y) - c * p.vy) * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (Math.abs(p.vx) > 2 || Math.abs(p.vy) > 2 || Math.abs(p.x - t.x) > 0.4 || Math.abs(p.y - t.y) > 0.4) moving = true;
      });
      if (!moving) this.pos = this.target.map((p) => ({ x: p.x, y: p.y, vx: 0, vy: 0 }));
      this.render();
      this.raf = moving ? requestAnimationFrame(step) : 0;
    };
    this.raf = requestAnimationFrame(step);
  },

  render() {
    bracketPose(this.pos).forEach((b, i) => {
      const el = this.els[i];
      el.style.transform = `translate(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px)`;
      el.style.setProperty('--a1', `${b.a1.toFixed(4)}rad`);
      el.style.setProperty('--a2', `${b.a2.toFixed(4)}rad`);
      el.style.setProperty('--len', `${b.len.toFixed(1)}px`);
    });
  },
};

new ResizeObserver(() => {
  if (!brackets.locked) brackets.relax(true);
}).observe(viewfinder);

/** Maps corner points from a source image (camera frame) to the viewfinder, which shows it with object-fit: cover. */
function mapToViewfinder(corners, srcW, srcH) {
  return coverMap(corners, srcW, srcH, viewfinder.clientWidth, viewfinder.clientHeight, video.classList.contains('mirror'));
}

// ------------------------------------------------------------------ receive: segmented progress ring

const ringCanvas = $('rx-ring');
const ring = { arrivals: new Map(), raf: 0, shownPct: 0, targetPct: 0 };

function drawRing() {
  const size = ringCanvas.clientWidth;
  if (!size) return;
  const dpr = window.devicePixelRatio || 1;
  const px = Math.round(size * dpr);
  if (ringCanvas.width !== px) {
    ringCanvas.width = px;
    ringCanvas.height = px;
  }
  const ctx = ringCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const r = rx.receiver;
  const n = r.total || 48;
  const thick = Math.max(8, size * 0.055);
  const radius = size / 2 - thick / 2 - 8;
  const c = size / 2;
  const step = (Math.PI * 2) / n;
  const gap = n <= 160 ? Math.min(4 / radius, step * 0.3) : 0;
  const start0 = -Math.PI / 2;

  let grad;
  if (typeof ctx.createConicGradient === 'function') {
    grad = ctx.createConicGradient(start0, c, c);
    grad.addColorStop(0, cssVar('--hue-1') || '#ff8a00');
    grad.addColorStop(0.55, cssVar('--hue-2') || '#ff2d78');
    grad.addColorStop(1, cssVar('--hue-3') || '#7c3aed');
  } else {
    grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#ff8a00');
    grad.addColorStop(1, '#ff2d78');
  }
  const track = cssVar('--fill') || 'rgba(128,128,128,0.25)';
  // Round ends only when segments are long enough; the inset cancels the cap so gaps stay visible.
  const round = step * radius > thick * 2.4;
  ctx.lineCap = round ? 'round' : 'butt';
  const capInset = round ? thick / 2 / radius : 0;

  const arc = (from, to, style, width) => {
    ctx.beginPath();
    ctx.arc(c, c, radius, from, to);
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  };

  // Track, then received segments. Runs of neighbours are drawn as one arc when there is no gap.
  const now = performance.now();
  let flashing = false;
  for (let i = 0; i < n; i++) {
    const got = !!(r.total && r.chunks[i]);
    const a = start0 + i * step + gap / 2 + capInset;
    const b = start0 + (i + 1) * step - gap / 2 - capInset;
    if (gap === 0 && i > 0 && got === !!(r.total && r.chunks[i - 1])) continue;
    let j = i;
    if (gap === 0) while (j + 1 < n && !!(r.total && r.chunks[j + 1]) === got) j++;
    const end = gap === 0 ? start0 + (j + 1) * step : b;
    arc(a, Math.max(a + 0.001, end), got ? grad : track, thick);
  }
  // Fresh arrivals glow for a moment.
  if (!reducedMotion()) {
    ctx.save();
    for (const [i, t0] of ring.arrivals) {
      const t = (now - t0) / 650;
      if (t >= 1) {
        ring.arrivals.delete(i);
        continue;
      }
      flashing = true;
      const a = start0 + i * step + gap / 2 + capInset;
      const b = start0 + (i + 1) * step - gap / 2 - capInset;
      ctx.globalAlpha = 1 - t;
      ctx.shadowColor = cssVar('--hue-1') || '#ff8a00';
      ctx.shadowBlur = 18;
      arc(a, Math.max(a + 0.001, b), '#fff3e6', thick + 6 * (1 - t));
    }
    ctx.restore();
  } else ring.arrivals.clear();

  // Percent counts toward its target.
  if (ring.shownPct !== ring.targetPct) {
    ring.shownPct = reducedMotion() ? ring.targetPct : ring.shownPct + Math.max(1, Math.round((ring.targetPct - ring.shownPct) * 0.25)) * Math.sign(ring.targetPct - ring.shownPct);
    if (Math.abs(ring.targetPct - ring.shownPct) < 1) ring.shownPct = ring.targetPct;
    $('rx-percent').textContent = `${ring.shownPct}%`;
  }
  const busy = flashing || ring.shownPct !== ring.targetPct;
  if (busy && !ring.raf) {
    ring.raf = requestAnimationFrame(() => {
      ring.raf = 0;
      drawRing();
    });
  }
}

// ------------------------------------------------------------------ receive: camera and decoding

const rx = {
  stream: null,
  scanning: false,
  /** Bumped whenever the camera is (re)started or stopped, so stale starts and scan loops can tell. */
  gen: 0,
  receiver: new Receiver(),
  decoder: null,
  deviceId: '',
  hits: [],
  clockTimer: 0,
  lastPlain: '',
  resultUrl: '',
  item: null,
  finishing: false,
  /** '' while receiving, then 'checking', 'ok' or 'failed' once every code is in. */
  outcome: '',
  /** What screen readers have been told about the current transfer (see announceProgress). */
  said: { session: null, meta: false, step: 0, waiting: false },
  elapsed: 0,
};

function loadJsQR() {
  if (globalThis.jsQR) return Promise.resolve(globalThis.jsQR);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/jsQR.js';
    s.onload = () => resolve(globalThis.jsQR);
    s.onerror = () => reject(new Error('Could not load the QR reader.'));
    document.head.append(s);
  });
}

function cornersOf(location) {
  if (!location) return null;
  return [location.topLeftCorner, location.topRightCorner, location.bottomRightCorner, location.bottomLeftCorner].map((p) => ({ x: p.x, y: p.y }));
}

/** Decodes ImageData in a worker when possible, otherwise on the main thread. */
function createDecoder() {
  let worker = null;
  let seq = 0;
  const waiting = new Map();
  try {
    worker = new Worker('decoder-worker.js');
    worker.onmessage = (e) => {
      const done = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      done?.(e.data.result);
    };
    worker.onerror = () => {
      worker = null;
      for (const done of waiting.values()) done(null);
      waiting.clear();
    };
  } catch {
    worker = null;
  }
  return {
    async decode(image) {
      if (worker) {
        const id = ++seq;
        const buffer = image.data.buffer;
        return new Promise((resolve) => {
          waiting.set(id, resolve);
          worker.postMessage({ id, width: image.width, height: image.height, buffer }, [buffer]);
        });
      }
      const jsQR = await loadJsQR();
      const code = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' });
      return code ? { bytes: Uint8Array.from(code.binaryData), text: code.data, corners: cornersOf(code.location) } : null;
    },
  };
}

const ERRORS = {
  insecure: () => ({
    title: 'The camera needs a secure page',
    text: 'Browsers only allow the camera on https:// pages. This page was opened over plain http.',
    steps: [`Open https://${location.host}${location.pathname} instead.`, 'Or use the hosted version or the desktop app (links at the bottom of the page).'],
  }),
  unsupported: () => ({
    title: "This browser can't use the camera",
    text: 'Heliogram needs camera access to read the codes.',
    steps: ['Try a recent version of Chrome, Edge, Firefox or Safari.', 'On iPhone and iPad, open the page in Safari.'],
  }),
  NotAllowedError: () => ({
    title: 'Camera access is blocked',
    text: 'Heliogram needs the camera to read the codes. The picture never leaves this device.',
    steps: document.documentElement.classList.contains('is-desktop')
      ? ['Open your system settings, go to Privacy (Camera) and allow Heliogram.', 'Then press Try again.']
      : ['Click the camera or lock icon in the address bar and choose Allow.', "On a phone, open the browser's site settings and allow Camera.", 'Then press Try again.'],
  }),
  NotFoundError: () => ({
    title: 'No camera found',
    text: 'To receive on this device it needs a camera. A computer needs a webcam.',
    steps: ['Connect a webcam, then press Try again.', 'Or swap roles: send from this device and receive on your phone.'],
  }),
  NotReadableError: () => ({
    title: 'The camera is busy',
    text: 'Another app or tab is using the camera right now.',
    steps: ['Close video calls, camera apps or other tabs that use the camera.', 'Then press Try again.'],
  }),
};
ERRORS.SecurityError = ERRORS.NotAllowedError;
ERRORS.OverconstrainedError = ERRORS.NotFoundError;
ERRORS.AbortError = ERRORS.NotReadableError;

function showRxError(kind, err) {
  const info = (ERRORS[kind] || (() => ({ title: 'The camera could not start', text: err?.message || 'Something went wrong while starting the camera.', steps: ['Press Try again.', 'If it keeps happening, reload the page.'] })))();
  $('rx-error-title').textContent = info.title;
  $('rx-error-text').textContent = info.text;
  $('rx-error-steps').replaceChildren(
    ...info.steps.map((s) => {
      const li = document.createElement('li');
      li.textContent = s;
      return li;
    }),
  );
  $('rx-error').hidden = false;
  $('rx-idle').hidden = true;
  setLive(false);
  $('rx-status').textContent = info.title;
  $('rx-retry').focus({ preventScroll: true });
}

function setLive(live) {
  viewfinder.classList.toggle('live', live);
  viewfinder.classList.toggle('idle', !live);
  $('vf-status').hidden = !live;
  $('rx-tools').hidden = !live;
}

function stopStream() {
  if (rx.stream) for (const track of rx.stream.getTracks()) track.stop();
  rx.stream = null;
  video.srcObject = null;
}

function stopCamera() {
  rx.gen++;
  rx.scanning = false;
  stopStream();
  clearInterval(rx.clockTimer);
  rx.clockTimer = 0;
  wake.release();
  setLive(false);
  brackets.relax();
  if ($('rx-error').hidden) $('rx-idle').hidden = false;
  if (!rx.receiver.complete) $('rx-status').textContent = rx.receiver.total ? 'Camera stopped. Start it again to carry on where you left off.' : 'Start the camera to begin.';
}

async function populateCameras() {
  const select = $('camera-select');
  let cams = [];
  try {
    cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  } catch {
    cams = [];
  }
  $('camera-pick').hidden = cams.length < 2;
  select.replaceChildren(
    ...cams.map((c, i) => {
      const o = document.createElement('option');
      o.value = c.deviceId;
      o.textContent = c.label || `Camera ${i + 1}`;
      o.selected = c.deviceId === rx.deviceId;
      return o;
    }),
  );
}

async function startCamera(deviceId = '') {
  $('rx-error').hidden = true;
  if (!window.isSecureContext) return showRxError('insecure');
  if (!navigator.mediaDevices?.getUserMedia) return showRxError('unsupported');
  const gen = ++rx.gen;
  stopStream();
  $('rx-status').textContent = 'Starting the camera…';
  const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
  const videoConstraints = deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: { ideal: 'environment' }, ...size };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
  } catch (err) {
    if (gen !== rx.gen) return; // stopped or restarted meanwhile
    // The chosen camera is gone (e.g. unplugged): let Try again fall back to the default camera.
    if (deviceId && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) rx.deviceId = '';
    return showRxError(err?.name, err);
  }
  if (gen !== rx.gen) {
    // Stopped, started again or left Receive while the camera was starting: don't leave this one running.
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  await attachStream(stream, deviceId);
  populateCameras();
}

/** Starts scanning from a camera stream. */
async function attachStream(stream, deviceId = '') {
  const gen = ++rx.gen;
  rx.stream = stream;
  const track = stream.getVideoTracks()[0];
  // An unplugged camera, or one another app takes over, ends its track: say so instead of freezing on the last picture.
  track?.addEventListener(
    'ended',
    () => {
      if (gen !== rx.gen) return;
      stopCamera();
      rescueFocus($('start-camera'));
      capsule.show('The camera stopped. Press Start camera to carry on.', { tone: 'warn', duration: 5000 });
    },
    { once: true },
  );
  const settings = track?.getSettings ? track.getSettings() : {};
  rx.deviceId = settings.deviceId || deviceId;
  // Front cameras show a mirror image, like a mirror; back cameras and test streams don't.
  video.classList.toggle('mirror', settings.facingMode === 'user');
  video.srcObject = stream;
  try {
    await video.play();
  } catch {
    /* autoplay of a muted stream is allowed; ignore odd failures */
  }
  if (gen !== rx.gen) return; // stopped while the video was starting
  $('rx-idle').hidden = true;
  $('rx-error').hidden = true;
  setLive(true);
  rescueFocus($('stop-camera'));
  announce('Camera on. Point it at the beaming screen.');
  if (!rx.decoder) rx.decoder = createDecoder();
  rx.scanning = true;
  wake.request();
  clearInterval(rx.clockTimer);
  rx.clockTimer = setInterval(updateStats, 500);
  brackets.relax(true);
  renderProgress();
  scheduleScan(gen);
}

/** Receives from any MediaStream instead of the camera, e.g. a canvas.captureStream() (used to test without a camera). */
export function useStream(stream) {
  resetReceive();
  return attachStream(stream);
}

const scanCanvas = document.createElement('canvas');
const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

// One scan loop per camera start: a loop whose `gen` is out of date ends itself, so a callback still
// pending from before Stop or a camera switch doesn't start a second loop next to the new one.
function scheduleScan(gen) {
  if (!rx.scanning || gen !== rx.gen) return;
  if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(() => scanOnce(gen));
  else requestAnimationFrame(() => scanOnce(gen));
}

async function scanOnce(gen) {
  if (!rx.scanning || gen !== rx.gen) return;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw && vh) {
    const scale = Math.min(1, 800 / Math.max(vw, vh));
    const w = Math.round(vw * scale);
    const h = Math.round(vh * scale);
    if (scanCanvas.width !== w || scanCanvas.height !== h) {
      scanCanvas.width = w;
      scanCanvas.height = h;
    }
    scanCtx.drawImage(video, 0, 0, w, h);
    await processImageData(scanCtx.getImageData(0, 0, w, h));
  }
  scheduleScan(gen);
}

/**
 * The receive pipeline for one camera image: decode QR → move the brackets → feed the frame to the
 * receiver → update the UI. Exported so the transfer can be tested without a camera.
 */
export async function processImageData(image) {
  if (!rx.decoder) rx.decoder = createDecoder();
  const gen = rx.gen;
  const { width, height } = image;
  const code = await rx.decoder.decode(image);
  if (gen !== rx.gen) return 'stale'; // the camera was stopped or restarted while this image was decoding
  if (code?.corners) brackets.lock(mapToViewfinder(code.corners, width, height));
  else brackets.missed();
  return handleCode(code);
}

function handleCode(code) {
  if (!code) return 'none';
  if (rx.receiver.complete) return 'done'; // already received; ignore anything else until "Receive another"
  const frame = decodeFrame(code.bytes);
  if (!frame) {
    if (code.text && code.text !== rx.lastPlain) {
      showPlain(code.text);
    }
    return 'plain';
  }
  const now = performance.now();
  rx.hits.push(now);
  while (rx.hits.length && now - rx.hits[0] > 2000) rx.hits.shift();

  const result = rx.receiver.accept(frame);
  if (result.type === 'other-session') {
    if ($('rx-other').hidden) announce('A different transfer is showing on the other screen. Use Switch to it to follow it.');
    $('rx-other').hidden = false;
  } else if (result.type === 'switched') {
    $('rx-other').hidden = true;
    ring.arrivals.clear();
    capsule.show('Switched to the new transfer', { tone: 'info' });
  }
  if ((result.type === 'new' || result.type === 'complete' || result.type === 'switched') && !frame.isMeta) ring.arrivals.set(frame.index, now);
  renderProgress();
  if (result.type === 'complete') finish();
  return result.type;
}

$('rx-switch').addEventListener('click', () => {
  rx.receiver.switchToPending();
  ring.arrivals.clear();
  $('rx-other').hidden = true;
  rescueFocus(rx.scanning ? $('stop-camera') : $('start-camera'));
  renderProgress();
  if (rx.receiver.complete) finish();
});

$('rx-plain-copy').addEventListener('click', () => {
  const found = describeCode(rx.lastPlain);
  copyText(found.kind === 'wifi' && found.password ? found.password : rx.lastPlain);
});

/** Shows what an ordinary code holds. A web link is shown in full before it can be opened. */
function showPlain(text) {
  rx.lastPlain = text;
  const found = describeCode(text);
  $('rx-plain-text').textContent = found.kind === 'wifi' ? `Wi-Fi network: ${found.ssid}${found.password ? `\nPassword: ${found.password}` : ''}` : text;
  $('rx-plain-open').hidden = found.kind !== 'link';
  if (found.kind === 'link') $('rx-plain-open').href = found.href;
  else $('rx-plain-open').removeAttribute('href');
  $('rx-plain').hidden = false;
  capsule.show('Found an ordinary QR code', { tone: 'info' });
}

$('rx-picture').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) readPicture(file);
});

/** Looks for a QR code in a picture: at a few sizes, because very large photos read better when made smaller. */
async function readPicture(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    capsule.show('That picture could not be opened', { tone: 'warn' });
    return;
  }
  const jsQR = await loadJsQR();
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  let code = null;
  const longest = Math.max(bitmap.width, bitmap.height);
  for (const side of [1000, 500, 300, 2000].map((n) => Math.min(longest, n))) {
    const k = side / longest;
    c.width = Math.max(1, Math.round(bitmap.width * k));
    c.height = Math.max(1, Math.round(bitmap.height * k));
    ctx.fillStyle = '#fff'; // see-through pictures get a white background
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bitmap, 0, 0, c.width, c.height);
    code = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
    if (code) break;
  }
  bitmap.close();
  if (!code) capsule.show('No QR code found in that picture', { tone: 'warn' });
  else if (decodeFrame(Uint8Array.from(code.binaryData))) capsule.show('That is one part of an animated transfer. Use the camera to receive it.', { tone: 'warn', duration: 5000 });
  else showPlain(new TextDecoder().decode(Uint8Array.from(code.binaryData)));
}

function updateVfStatus() {
  const r = rx.receiver;
  let text;
  if (r.complete) text = 'Received';
  else if (brackets.locked && r.total) text = `Locked on · ${r.received} of ${r.total}`;
  else if (brackets.locked) text = 'Locked on';
  else if (r.total) text = `Point back at the screen · ${r.received} of ${r.total}`;
  else text = 'Looking for Heliogram codes';
  $('vf-status-text').textContent = text;
}

let progressQueued = false;
function renderProgress() {
  if (progressQueued) return;
  progressQueued = true;
  requestAnimationFrame(() => {
    progressQueued = false;
    const r = rx.receiver;
    const pct = Math.floor(r.progress * 100);
    ring.targetPct = pct;
    $('rx-bar').setAttribute('aria-valuenow', String(pct));
    $('rx-frames').textContent = r.total ? `${r.received} / ${r.total}` : '–';
    const status = $('rx-status');
    let text;
    if (!r.total) text = rx.scanning ? 'Looking for Heliogram codes… Point the camera at the other screen.' : 'Start the camera to begin.';
    else if (r.complete) text = rx.outcome === 'ok' ? 'Received and checked.' : rx.outcome === 'failed' ? 'The transfer failed the check. Nothing was saved.' : 'Checking the received data…';
    else if (!r.meta && r.received === r.total) text = 'Almost done: waiting for the info code.';
    else if (r.meta)
      // The cleaned name: the raw one may hold bidi controls that scramble the line ("a\u202Efdp.exe" shows as "aexe.pdf").
      text = r.meta.kind === 'file' ? `Receiving “${sanitizeFileName(r.meta.name)}” (${formatBytes(r.meta.size)}). Keep the camera steady.` : `Receiving text (${formatBytes(r.meta.size)}). Keep the camera steady.`;
    else text = 'Receiving… Keep the camera steady.';
    if (status.textContent !== text) status.textContent = text;
    announceProgress(r);
    updateVfStatus();
    drawRing();
    updateStats();
  });
}

// Screen readers hear how a transfer is going at a few steps, never once per code: when codes start to
// arrive, what is coming, every 25 % and when only the info code is missing. Success and failure are told
// by the status capsule and the result sheet.
const announcer = document.createElement('p');
announcer.className = 'visually-hidden';
announcer.setAttribute('aria-live', 'polite');
document.querySelector('.rx-side').append(announcer);

function announce(text) {
  if (announcer.textContent !== text) announcer.textContent = text;
}

function announceProgress(r) {
  if (!r.total || r.complete) return;
  const said = rx.said;
  const parts = [];
  if (said.session !== r.session) {
    if (!said.session) parts.push('Receiving started.');
    Object.assign(said, { session: r.session, meta: false, step: 0, waiting: false });
  }
  if (r.meta && !said.meta) {
    said.meta = true;
    parts.push(r.meta.kind === 'file' ? `File “${sanitizeFileName(r.meta.name)}”, ${formatBytes(r.meta.size)}.` : `Text, ${formatBytes(r.meta.size)}.`);
  }
  const step = Math.floor((r.received / r.total) * 4);
  if (r.received < r.total && step > said.step) {
    said.step = step;
    parts.push(`${step * 25}% received.`);
  }
  if (!r.meta && r.received === r.total && !said.waiting) {
    said.waiting = true;
    parts.push('All codes received. Waiting for the info code.');
  }
  if (parts.length) announce(parts.join(' '));
}

function updateStats() {
  const now = performance.now();
  while (rx.hits.length && now - rx.hits[0] > 2000) rx.hits.shift();
  $('rx-rate').textContent = `${(rx.hits.length / 2).toFixed(1)} codes/s`;
  const r = rx.receiver;
  $('rx-time').textContent = r.complete ? clock(rx.elapsed) : r.startedAt ? clock(Date.now() - r.startedAt) : '0:00';
}

// ------------------------------------------------------------------ receive: result

const sheet = $('rx-done');

async function finish() {
  if (rx.finishing) return;
  rx.finishing = true;
  rx.outcome = 'checking';
  rx.gen++;
  rx.scanning = false;
  rx.elapsed = rx.receiver.startedAt ? Date.now() - rx.receiver.startedAt : 0;
  stopStream();
  clearInterval(rx.clockTimer);
  wake.release();
  setLive(false);
  $('rx-idle').hidden = false;
  $('rx-other').hidden = true; // "Switch to it" would throw away the finished transfer
  brackets.relax();
  rx.hits = [];
  updateStats();
  $('rx-text-result').hidden = true;
  $('rx-file-result').hidden = true;
  $('rx-done-error').hidden = true;
  $('rx-copy').hidden = true;
  $('rx-download').hidden = true;
  $('rx-share').hidden = true;
  $('done-badge').classList.remove('failed');
  try {
    const item = await finishTransfer(rx.receiver);
    rx.item = item;
    $('rx-done-title').textContent = item.kind === 'text' ? 'Text received' : 'File received';
    $('rx-done-meta').textContent = `${formatBytes(item.bytes.length)} in ${clock(rx.elapsed)} · checksum verified`;
    if (item.kind === 'text') {
      $('rx-text').value = item.text;
      $('rx-text-result').hidden = false;
      $('rx-copy').hidden = false;
    } else {
      if (rx.resultUrl) URL.revokeObjectURL(rx.resultUrl);
      rx.resultUrl = URL.createObjectURL(new Blob([item.bytes], { type: item.mime }));
      $('rx-file-name').textContent = item.name;
      countUp($('rx-file-size'), item.bytes.length, { from: 0, duration: 800, format: (n) => formatBytes(Math.round(n)) });
      const file = new File([item.bytes], item.name, { type: item.mime });
      $('rx-share').hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
      $('rx-file-result').hidden = false;
      $('rx-download').hidden = false;
    }
    haptic(18);
    rx.outcome = 'ok';
    capsule.show('Received and verified', { tone: 'ok' });
  } catch (err) {
    rx.item = null;
    rx.outcome = 'failed';
    $('done-badge').classList.add('failed');
    $('rx-done-title').textContent = 'Transfer failed';
    $('rx-done-meta').textContent = 'Nothing was saved.';
    $('rx-done-error').textContent = err.message || String(err);
    $('rx-done-error').hidden = false;
  } finally {
    rx.finishing = false;
  }
  renderProgress();
  $('rx-show').hidden = false;
  openSheet();
}

function openSheet() {
  if (sheet.open) return;
  if (typeof sheet.showModal === 'function') sheet.showModal();
  else sheet.setAttribute('open', '');
  $('rx-done-title').focus({ preventScroll: true });
}

function closeSheet() {
  if (typeof sheet.close === 'function') sheet.close();
  else sheet.removeAttribute('open');
}

$('rx-close').addEventListener('click', closeSheet);
$('rx-show').addEventListener('click', openSheet);
sheet.addEventListener('click', (e) => {
  if (e.target === sheet) closeSheet(); // click on the dimmed backdrop
});
// The control focused before the sheet opened (the camera's Stop) is gone by now: land on the next useful one.
sheet.addEventListener('close', () => rescueFocus($('rx-show').hidden ? $('start-camera') : $('rx-show')));

$('rx-copy').addEventListener('click', () => copyText($('rx-text').value));

$('rx-download').addEventListener('click', () => {
  if (!rx.resultUrl || !rx.item) return;
  const a = document.createElement('a');
  a.href = rx.resultUrl;
  a.download = rx.item.name;
  document.body.append(a);
  a.click();
  a.remove();
  capsule.show(`Saving “${rx.item.name}”`, { tone: 'ok' });
});

$('rx-share').addEventListener('click', async () => {
  if (!rx.item) return;
  try {
    await navigator.share({ files: [new File([rx.item.bytes], rx.item.name, { type: rx.item.mime })], title: rx.item.name });
  } catch (err) {
    if (err?.name !== 'AbortError') capsule.show('Sharing did not work. Use Download instead.', { tone: 'warn' });
  }
});

function resetReceive() {
  rx.receiver.reset();
  rx.hits = [];
  rx.lastPlain = '';
  rx.item = null;
  rx.outcome = '';
  rx.said = { session: null, meta: false, step: 0, waiting: false };
  rx.elapsed = 0;
  if (rx.resultUrl) URL.revokeObjectURL(rx.resultUrl);
  rx.resultUrl = '';
  ring.arrivals.clear();
  ring.targetPct = 0;
  ring.shownPct = 0;
  $('rx-percent').textContent = '0%';
  $('rx-plain').hidden = true;
  $('rx-other').hidden = true;
  $('rx-show').hidden = true;
  $('rx-text').value = '';
  closeSheet();
  renderProgress();
}

$('start-camera').addEventListener('click', () => {
  if (rx.receiver.complete) resetReceive();
  startCamera(rx.deviceId);
});
$('rx-retry').addEventListener('click', () => startCamera(rx.deviceId));
$('stop-camera').addEventListener('click', () => {
  stopCamera();
  $('start-camera').focus({ preventScroll: true });
});
$('camera-select').addEventListener('change', (e) => startCamera(e.target.value));
$('rx-again').addEventListener('click', () => {
  resetReceive();
  startCamera(rx.deviceId);
});

window.addEventListener('pagehide', () => {
  stopCamera();
});

// ------------------------------------------------------------------ init

setupMaker({ copyText });
setKind('text');
syncSpeed();
$('density-hint').textContent = DENSITY_HINTS[send.density];
setLive(false);
brackets.relax(true);
requestAnimationFrame(drawRing);

const openMode = (value) => {
  const btn = document.querySelector(`#mode [data-value="${value}"]`);
  if (btn && mode !== value) btn.click();
};
const linked = () => {
  const [value, kind] = location.hash.slice(1).split('/');
  if (!['send', 'receive', 'make'].includes(value)) return;
  openMode(value);
  if (kind) document.querySelector(`#mk-kinds [data-kind="${CSS.escape(kind)}"]`)?.click();
};
linked();
addEventListener('hashchange', linked);

initSuite({
  id: 'heliogram',
  commands: () => [
    { label: 'Send text', hint: 'As animated QR codes', words: 'beam share', run: () => { openMode('send'); document.querySelector('#kind [data-value="text"]').click(); textEl.focus(); } },
    { label: 'Send a file', hint: 'Up to 5 MB, no internet', words: 'beam share', run: () => { openMode('send'); document.querySelector('#kind [data-value="file"]').click(); fileEl.click(); } },
    { label: 'Receive with the camera', hint: 'Starts the camera', words: 'scan', run: () => { openMode('receive'); if (!rx.scanning) $('start-camera').click(); } },
    { label: 'Read a QR code from a picture', hint: 'A screenshot or a photo', words: 'scan image decode', run: () => { openMode('receive'); $('rx-picture').click(); } },
    ...[['wifi', 'Wi-Fi'], ['link', 'link'], ['contact', 'contact card'], ['event', 'calendar event']].map(([kind, name]) => ({
      label: `Make a ${name} QR code`, hint: 'Save as PNG or SVG', words: 'create generator', run: () => { openMode('make'); document.querySelector(`#mk-kinds [data-kind="${kind}"]`).click(); },
    })),
  ],
});
