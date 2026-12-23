// The "QR codes" tab: a form for each kind of code, a live preview, and PNG, SVG, copy and print.
import { capsule, haptic } from './fx.js';
import { buildCode, makeCode, contrast, codeSvg } from './codes.js';

const $ = (id) => document.getElementById(id);

export function setupMaker({ copyText }) {
  const panel = $('panel-make');
  const kinds = [...panel.querySelectorAll('[data-kind]')];
  let kind = 'link';
  let current = null; // { matrix, text, ink, style }

  const fieldsOf = () => {
    const out = {};
    for (const el of panel.querySelectorAll(`[data-for="${kind}"] [data-f]`)) out[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value;
    return out;
  };
  const svgText = (px) => codeSvg(current.matrix, { ink: current.ink, style: current.style, px });
  const fileName = (ext) => `qr-${kind}.${ext}`;

  function update() {
    const values = fieldsOf();
    const password = panel.querySelector('[data-for="wifi"] [data-f="password"]');
    password.disabled = values.security === 'none' && kind === 'wifi';
    const built = buildCode(kind, values);
    let error = built.error || '';
    const ink = $('mk-ink').value;
    current = null;
    let matrix = null;
    if (built.text) {
      matrix = makeCode(built.text, $('mk-strong').checked ? 'H' : 'M');
      if (!matrix) error = 'That is too much for one QR code. Shorten it, or use Send to beam it as several codes.';
    }
    for (const el of panel.querySelectorAll('[data-f]')) el.toggleAttribute('aria-invalid', Boolean(built.error) && el.dataset.f === built.field && el.closest('[data-for]').dataset.for === kind);
    const weak = contrast(ink, '#ffffff') < 4;
    if (matrix && weak) error = 'This colour is too light: many cameras will not read the code. Pick a darker one.';
    $('mk-error').textContent = error;
    $('mk-error').hidden = !error;
    const frame = $('mk-frame');
    if (matrix) {
      current = { matrix, text: built.text, ink, style: $('mk-round').checked ? 'round' : 'square' };
      // Parsed as a picture, never as part of the page.
      const img = new Image();
      img.alt = '';
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText(560))}`;
      frame.replaceChildren(img);
      frame.setAttribute('aria-label', `QR code: ${built.text.slice(0, 120)}`);
      $('mk-info').textContent = `${matrix.size} × ${matrix.size} squares. Print it at least ${Math.max(2, Math.ceil(matrix.size * 0.05 * 2) / 2)} cm wide.`;
    } else {
      const empty = document.createElement('span');
      empty.className = 'mk-empty';
      empty.textContent = 'Your code appears here';
      frame.replaceChildren(empty);
      frame.setAttribute('aria-label', 'Your QR code appears here');
      $('mk-info').textContent = '';
    }
    for (const id of ['mk-png', 'mk-svg', 'mk-copy', 'mk-print']) $(id).disabled = !current;
  }

  function setKind(next, focus = false) {
    kind = next;
    for (const b of kinds) {
      const on = b.dataset.kind === next;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    }
    for (const set of panel.querySelectorAll('[data-for]')) set.hidden = set.dataset.for !== next;
    update();
  }

  async function png(px = 1024) {
    // Whole pixels per square, so the edges stay sharp.
    const dim = current.matrix.size + 8;
    const side = dim * Math.max(4, Math.round(px / dim));
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText(side))}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = side;
    c.height = side;
    c.getContext('2d').drawImage(img, 0, 0, side, side);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/png'));
  }

  function save(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    haptic();
    capsule.show(`Saved ${name}`, { tone: 'ok' });
  }

  panel.addEventListener('input', update);
  panel.addEventListener('change', update);
  $('mk-kinds').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (b) setKind(b.dataset.kind);
  });
  $('mk-kinds').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    const i = kinds.findIndex((b) => b.dataset.kind === kind);
    setKind(kinds[(i + step + kinds.length) % kinds.length].dataset.kind, true);
    e.preventDefault();
  });
  $('mk-png').addEventListener('click', async () => save(await png(), fileName('png')));
  $('mk-svg').addEventListener('click', () => save(new Blob([svgText(1024)], { type: 'image/svg+xml' }), fileName('svg')));
  $('mk-copy').addEventListener('click', async () => {
    const { text } = current;
    try {
      // The promise goes in directly: Safari only allows copying a picture straight from the click.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]);
      capsule.show('QR code copied as a picture', { tone: 'ok' });
    } catch {
      copyText(text);
    }
  });
  $('mk-print').addEventListener('click', () => {
    document.documentElement.classList.add('print-code');
    addEventListener('afterprint', () => document.documentElement.classList.remove('print-code'), { once: true });
    window.print();
  });
  setKind('link');
}
