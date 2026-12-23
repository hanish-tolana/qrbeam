// Ordinary QR codes that any phone camera can read: what goes inside them, and drawing them as SVG.
// Pure logic, no DOM, so Node tests can check it.
import { qrMatrix, QUIET_ZONE } from './qr.js';

const utf8 = (s) => new TextEncoder().encode(s);
const line = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();

/** Wi-Fi codes use \ before the characters that separate fields. */
const wifiEsc = (s) => String(s ?? '').replace(/([\\;,:"])/g, '\\$1');
/** vCard and calendar text (RFC 6350 / RFC 5545). */
const cardEsc = (s) => String(s ?? '').trim().replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/([,;])/g, '\\$1');
const phone = (s) => String(s ?? '').replace(/[^\d+*#]/g, '').replace(/(?!^)\+/g, '');
const stamp = (local) => /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(local || '')?.slice(1).join('').replace(/^(\d{8})(\d{4})$/, '$1T$200') || '';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Builds the text of a code. Returns { text } or { error, field } with a message that says what to fix.
 * kind: link | text | wifi | contact | email | phone | sms | event
 */
export function buildCode(kind, f = {}) {
  const need = (field, message) => ({ error: message, field });
  if (kind === 'link') {
    const raw = line(f.url);
    if (!raw) return need('url', '');
    const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[\w.-]+:\d+(\/|$)/.test(raw) ? raw : `https://${raw}`;
    try {
      const u = new URL(url);
      if (/^https?:$/.test(u.protocol) && !u.hostname.includes('.') && u.hostname !== 'localhost') return need('url', 'This does not look like a web address yet.');
      return { text: url };
    } catch {
      return need('url', 'This does not look like a web address yet.');
    }
  }
  if (kind === 'text') return f.text ? { text: String(f.text) } : need('text', '');
  if (kind === 'wifi') {
    const ssid = String(f.ssid ?? '');
    if (!ssid.trim()) return need('ssid', '');
    const open = f.security === 'none';
    if (!open && !f.password) return need('password', 'Type the Wi-Fi password, or choose “No password”.');
    if (!open && f.security !== 'WEP' && String(f.password).length < 8) return need('password', 'Wi-Fi passwords have at least 8 characters.');
    return { text: `WIFI:T:${open ? 'nopass' : f.security === 'WEP' ? 'WEP' : 'WPA'};S:${wifiEsc(ssid)};${open ? '' : `P:${wifiEsc(f.password)};`}${f.hidden ? 'H:true;' : ''};` };
  }
  if (kind === 'contact') {
    const first = line(f.first);
    const last = line(f.last);
    const org = line(f.org);
    if (!first && !last && !org) return need('first', '');
    if (line(f.email) && !EMAIL.test(line(f.email))) return need('email', 'Check the email address.');
    const rows = ['BEGIN:VCARD', 'VERSION:3.0', `N:${cardEsc(last)};${cardEsc(first)};;;`, `FN:${cardEsc([first, last].filter(Boolean).join(' ') || org)}`];
    if (org) rows.push(`ORG:${cardEsc(org)}`);
    if (line(f.title)) rows.push(`TITLE:${cardEsc(line(f.title))}`);
    if (phone(f.phone)) rows.push(`TEL;TYPE=CELL:${phone(f.phone)}`);
    if (line(f.email)) rows.push(`EMAIL:${line(f.email)}`);
    if (line(f.web)) rows.push(`URL:${/^[a-z]+:/i.test(line(f.web)) ? line(f.web) : `https://${line(f.web)}`}`);
    return { text: [...rows, 'END:VCARD'].join('\r\n') };
  }
  if (kind === 'email') {
    const to = line(f.to);
    if (!to) return need('to', '');
    if (!EMAIL.test(to)) return need('to', 'Check the email address.');
    const q = [['subject', line(f.subject)], ['body', String(f.body ?? '').trim().replace(/\r?\n/g, '\r\n')]].filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
    return { text: `mailto:${to}${q ? `?${q}` : ''}` };
  }
  if (kind === 'phone' || kind === 'sms') {
    const number = phone(f.number);
    if (!number) return need('number', line(f.number) ? 'Type a phone number.' : '');
    if (kind === 'phone') return { text: `tel:${number}` };
    return { text: `SMSTO:${number}:${String(f.message ?? '').trim()}` };
  }
  if (kind === 'event') {
    if (!line(f.name)) return need('name', '');
    const start = stamp(f.start);
    if (!start) return need('start', 'Choose when it starts.');
    const end = stamp(f.end);
    if (end && end <= start) return need('end', 'The end must be after the start.');
    const rows = ['BEGIN:VEVENT', `SUMMARY:${cardEsc(line(f.name))}`, `DTSTART:${start}`];
    if (end) rows.push(`DTEND:${end}`);
    if (line(f.place)) rows.push(`LOCATION:${cardEsc(line(f.place))}`);
    return { text: [...rows, 'END:VEVENT'].join('\r\n') };
  }
  return need('', 'Unknown kind of code.');
}

/** The strongest error correction that still fits, preferring the asked-for level. null when the text is too long. */
export function makeCode(text, level = 'M') {
  const bytes = utf8(text);
  for (const ecc of [level, 'M', 'L'].filter((l, i, a) => a.indexOf(l) === i && 'LMQH'.indexOf(l) <= 'LMQH'.indexOf(level))) {
    try {
      return { ...qrMatrix(bytes, 0, ecc), ecc, bytes: bytes.length };
    } catch {
      /* does not fit at this level: try a weaker one */
    }
  }
  return null;
}

/** Contrast between two #rrggbb colours, 1 to 21 (WCAG). Scanners need a dark code on a light background. */
export function contrast(a, b) {
  const lum = (hex) => {
    const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const inFinder = (n, r, c) => (r < 7 && (c < 7 || c >= n - 7)) || (r >= n - 7 && c < 7);

/** One SVG path for the dark parts, in module units. "round" has soft corners and leaves out the corner marks. */
export function codePath({ size: n, modules }, style = 'square') {
  const q = QUIET_ZONE;
  let d = '';
  if (style !== 'round') {
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!modules[r * n + c]) continue;
        let w = 1;
        while (c + w < n && modules[r * n + c + w]) w += 1;
        d += `M${c + q} ${r + q}h${w}v1h-${w}z`;
        c += w - 1;
      }
    }
    return d;
  }
  // Neighbours run together into soft bars, across and down. Separate dots would leave gaps that confuse scanners.
  const dark = (r, c) => r < n && c < n && modules[r * n + c] && !inFinder(n, r, c);
  for (const down of [false, true]) {
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        const at = (k) => (down ? dark(k, i) : dark(i, k));
        if (!at(j)) continue;
        let len = 1;
        while (at(j + len)) len += 1;
        // A lone square is drawn once, in the first round.
        if (len > 1 || !down) {
          d += down
            ? `M${i + q} ${j + q + 0.5}a.5 .5 0 0 1 1 0v${len - 1}a.5 .5 0 0 1-1 0z`
            : `M${j + q + 0.5} ${i + q}h${len - 1}a.5 .5 0 0 1 0 1h-${len - 1}a.5 .5 0 0 1 0-1z`;
        }
        j += len;
      }
    }
  }
  return d;
}

/** The three corner marks of the round style: ring and centre, with soft corners. */
function cornerMarks({ size: n }) {
  const q = QUIET_ZONE;
  const box = (x, y, s, k) => `M${x + k} ${y}h${s - 2 * k}a${k} ${k} 0 0 1 ${k} ${k}v${s - 2 * k}a${k} ${k} 0 0 1-${k} ${k}h-${s - 2 * k}a${k} ${k} 0 0 1-${k}-${k}v-${s - 2 * k}a${k} ${k} 0 0 1 ${k}-${k}z`;
  return [[q, q], [q + n - 7, q], [q, q + n - 7]].map(([x, y]) => box(x, y, 7, 1.8) + box(x + 1, y + 1, 5, 1) + box(x + 2, y + 2, 3, 0.8)).join('');
}

/** A complete SVG file. Sharp at any size, for print. */
export function codeSvg(matrix, { ink = '#000000', style = 'square', px = 1024 } = {}) {
  const dim = matrix.size + QUIET_ZONE * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${dim} ${dim}"${style === 'round' ? '' : ' shape-rendering="crispEdges"'}><rect width="${dim}" height="${dim}" fill="#fff"/><path fill="${ink}" d="${codePath(matrix, style)}"/>${style === 'round' ? `<path fill="${ink}" fill-rule="evenodd" d="${cornerMarks(matrix)}"/>` : ''}</svg>`;
}

/** What an ordinary code holds, for the reader: a safe web link gets an address to show and open. */
export function describeCode(text) {
  if (/^https?:\/\//i.test(text)) {
    try {
      const u = new URL(text);
      return { kind: 'link', href: u.href, host: u.host };
    } catch {
      return { kind: 'text' };
    }
  }
  const wifi = /^WIFI:/i.test(text);
  if (wifi) {
    const part = (k) => new RegExp(`(?:^|;)${k}:((?:\\\\.|[^;\\\\])*)`, 'i').exec(text.slice(5))?.[1].replace(/\\(.)/g, '$1') || '';
    return { kind: 'wifi', ssid: part('S'), password: part('P') };
  }
  return { kind: 'text' };
}
