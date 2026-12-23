// Heliogram transfer protocol. Pure logic: no DOM, runs in browsers, workers and Node.
//
// Every QR code ("frame") carries raw bytes:
//   offset 0  2 bytes  magic "QB"
//   offset 2  1 byte   format version (1)
//   offset 3  4 bytes  session id (random, one per transfer)
//   offset 7  2 bytes  total data frames (uint16, big-endian)
//   offset 9  2 bytes  frame index (uint16, big-endian); 0xFFFF = metadata frame
//   offset 11 ...      payload (a slice of the data, or metadata JSON)

export const MAGIC = [0x51, 0x42]; // "QB"
export const FORMAT_VERSION = 1;
export const HEADER_SIZE = 11;
export const META_INDEX = 0xffff;
export const MAX_DATA_FRAMES = 0xfffe;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const SOFT_LIMIT_BYTES = 300 * 1024;
/** One metadata frame is shown after every N - 1 data frames. */
export const META_EVERY = 5;

/** QR settings for each density. `capacity` = bytes that fit in byte mode at that version/ECC. */
export const DENSITIES = {
  small: { version: 10, ecc: 'M', capacity: 213, label: 'Small' },
  medium: { version: 15, ecc: 'M', capacity: 412, label: 'Medium' },
  large: { version: 22, ecc: 'L', capacity: 1003, label: 'Large' },
};

export function chunkSizeFor(density) {
  const d = DENSITIES[density];
  if (!d) throw new Error(`Unknown density: ${density}`);
  return d.capacity - HEADER_SIZE;
}

// ---------------------------------------------------------------- CRC-32

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Standard CRC-32 (IEEE 802.3), as used by zip and PNG. */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- helpers

const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8');

export function utf8Encode(text) {
  return utf8.encode(text);
}

export function utf8Decode(bytes) {
  return utf8Decoder.decode(bytes);
}

export function sessionToHex(session) {
  return Array.from(session, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function newSessionId() {
  const id = new Uint8Array(4);
  globalThis.crypto.getRandomValues(id);
  return id;
}

/** Bytes → "binary string" (one char per byte), the input qrcode-generator's byte mode expects. */
export function bytesToBinaryString(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  return s;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** The first `n` UTF-16 units of `s`, without cutting a surrogate pair (an emoji, say) in half. */
function sliceUnits(s, n) {
  let end = Math.max(0, n);
  const c = s.charCodeAt(end - 1);
  if (end < s.length && c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end);
}

// Windows device names, including COM0/LPT0, the superscript forms (COM¹) and the console names.
const RESERVED_WIN = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

/** Makes a received file name safe to save on any OS. */
export function sanitizeFileName(name) {
  let s = String(name ?? '')
    .normalize('NFC')
    // Control characters, and bidi controls that could disguise the extension ("a\u202Efdp.exe" shows as "aexe.pdf").
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (s.length > 120) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 12 ? s.slice(dot) : '';
    s = sliceUnits(s, 120 - ext.length) + ext;
  }
  if (!s) s = 'received-file';
  if (RESERVED_WIN.test(s)) s = `_${s}`;
  return s;
}

// ---------------------------------------------------------------- frames

export function encodeFrame(session, total, index, payload) {
  if (!(session instanceof Uint8Array) || session.length !== 4) throw new Error('session must be 4 bytes');
  if (!Number.isInteger(total) || total < 1 || total > MAX_DATA_FRAMES) throw new Error('bad total');
  if (index !== META_INDEX && (!Number.isInteger(index) || index < 0 || index >= total)) throw new Error('bad index');
  const out = new Uint8Array(HEADER_SIZE + payload.length);
  out[0] = MAGIC[0];
  out[1] = MAGIC[1];
  out[2] = FORMAT_VERSION;
  out.set(session, 3);
  out[7] = total >> 8;
  out[8] = total & 0xff;
  out[9] = index >> 8;
  out[10] = index & 0xff;
  out.set(payload, HEADER_SIZE);
  return out;
}

/**
 * Parses frame bytes. Returns null for anything that is not a valid Heliogram frame
 * (wrong magic, unknown version, truncated, inconsistent numbers).
 */
export function decodeFrame(bytes) {
  if (!bytes || bytes.length <= HEADER_SIZE) return null;
  if (bytes[0] !== MAGIC[0] || bytes[1] !== MAGIC[1]) return null;
  if (bytes[2] !== FORMAT_VERSION) return null;
  const total = (bytes[7] << 8) | bytes[8];
  const index = (bytes[9] << 8) | bytes[10];
  if (total < 1 || total > MAX_DATA_FRAMES) return null;
  if (index !== META_INDEX && index >= total) return null;
  const session = bytes.slice(3, 7);
  return {
    session: sessionToHex(session),
    total,
    index,
    isMeta: index === META_INDEX,
    payload: bytes.slice(HEADER_SIZE),
  };
}

/** Shortens the file name (and as a last resort drops the type) until the metadata JSON fits in one frame. */
export function encodeMeta(meta, maxBytes) {
  let name = meta.name || '';
  for (;;) {
    const json = JSON.stringify({ ...meta, name });
    const bytes = utf8Encode(json);
    if (bytes.length <= maxBytes) return bytes;
    if (!name && meta.mime) {
      // A very long MIME type: drop it (the receiver falls back to application/octet-stream) and fit the name again.
      meta = { ...meta, mime: '' };
      name = meta.name || '';
      continue;
    }
    if (!name) throw new Error('metadata does not fit in one frame');
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : '';
    const base = ext ? name.slice(0, dot) : name;
    name = base.length > 1 ? sliceUnits(base, Math.floor(base.length * 0.75)) + ext : '';
  }
}

export function decodeMeta(payload) {
  let m;
  try {
    m = JSON.parse(utf8Decode(payload));
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object') return null;
  if (m.kind !== 'text' && m.kind !== 'file') return null;
  if (!Number.isInteger(m.size) || m.size < 0 || m.size > MAX_FILE_BYTES) return null;
  if (!Number.isInteger(m.csize) || m.csize < 1) return null;
  if (!Number.isInteger(m.crc) || m.crc < 0 || m.crc > 0xffffffff) return null;
  if (!Number.isInteger(m.total) || m.total < 1 || m.total > MAX_DATA_FRAMES) return null;
  return {
    kind: m.kind,
    name: typeof m.name === 'string' ? m.name : '',
    mime: typeof m.mime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(m.mime) ? m.mime : 'application/octet-stream',
    size: m.size,
    csize: m.csize,
    compressed: m.z === true,
    crc: m.crc,
    total: m.total,
  };
}

/**
 * Builds every frame for a transfer.
 * @param {object} p
 * @param {Uint8Array} p.data       bytes to send (already compressed if p.compressed)
 * @param {'text'|'file'} p.kind
 * @param {string} [p.name] @param {string} [p.mime]
 * @param {number} p.size           size of the original (uncompressed) bytes
 * @param {number} p.crc            CRC-32 of the original bytes
 * @param {boolean} p.compressed
 * @param {number} p.chunkSize      payload bytes per frame
 * @param {Uint8Array} [p.session]
 */
export function buildTransfer(p) {
  const session = p.session || newSessionId();
  const total = Math.max(1, Math.ceil(p.data.length / p.chunkSize));
  if (total > MAX_DATA_FRAMES) throw new Error('too many frames');
  const frames = [];
  for (let i = 0; i < total; i++) {
    frames.push(encodeFrame(session, total, i, p.data.subarray(i * p.chunkSize, (i + 1) * p.chunkSize)));
  }
  const metaBytes = encodeMeta(
    {
      v: FORMAT_VERSION,
      kind: p.kind,
      name: p.kind === 'file' ? p.name || 'file' : '',
      mime: (p.mime || (p.kind === 'text' ? 'text/plain' :'application/octet-stream')).slice(0, 100),
      size: p.size,
      csize: p.data.length,
      z: !!p.compressed,
      crc: p.crc >>> 0,
      total,
    },
    p.chunkSize,
  );
  const meta = encodeFrame(session, total, META_INDEX, metaBytes);
  return { session, sessionHex: sessionToHex(session), total, frames, meta, schedule: buildSchedule(total) };
}

/** Order in which frames are shown in one loop: META, d0, d1, d2, d3, META, d4 ... */
export function buildSchedule(total) {
  const out = [];
  for (let i = 0; i < total; i++) {
    if (i % (META_EVERY - 1) === 0) out.push(META_INDEX);
    out.push(i);
  }
  return out;
}

export function secondsPerLoop(total, fps) {
  return buildScheduleLength(total) / fps;
}

function buildScheduleLength(total) {
  return total + Math.ceil(total / (META_EVERY - 1));
}

// ---------------------------------------------------------------- compression

export function canCompress() {
  return typeof globalThis.CompressionStream === 'function' && typeof globalThis.DecompressionStream === 'function';
}

async function pipeThrough(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

export function deflateRaw(bytes) {
  return pipeThrough(bytes, new CompressionStream('deflate-raw'));
}

/**
 * Inflates raw deflate data, giving up once the output passes `maxBytes`, so a few crafted codes
 * can't unpack into gigabytes and crash the page.
 */
export async function inflateRaw(bytes, maxBytes = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = [];
  let len = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    len += value.length;
    if (len > maxBytes) {
      reader.cancel().catch(() => {});
      throw new Error('inflated data is larger than expected');
    }
    parts.push(value);
  }
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Prepares bytes for sending: compresses when it saves at least 5 %.
 * @returns {Promise<{data: Uint8Array, compressed: boolean, crc: number, size: number}>}
 */
export async function preparePayload(bytes) {
  const crc = crc32(bytes);
  if (canCompress() && bytes.length > 64) {
    try {
      const z = await deflateRaw(bytes);
      if (z.length < bytes.length * 0.95) return { data: z, compressed: true, crc, size: bytes.length };
    } catch {
      /* fall back to uncompressed */
    }
  }
  return { data: bytes, compressed: false, crc, size: bytes.length };
}

// ---------------------------------------------------------------- receiving

/**
 * Collects frames for one transfer at a time. Feed it every decoded frame with accept().
 * Frames may arrive in any order and any number of times.
 */
export class Receiver {
  constructor({ idleSwitchMs = 3000, now = () => Date.now() } = {}) {
    this.idleSwitchMs = idleSwitchMs;
    this.now = now;
    this.reset();
  }

  reset() {
    this.session = null;
    this.total = 0;
    this.chunks = [];
    this.received = 0;
    this.meta = null;
    this.startedAt = 0;
    this.lastFrameAt = 0;
    this.pending = null; // { session, firstSeenAt } of another transfer seen meanwhile
  }

  get complete() {
    return !!this.meta && this.total > 0 && this.received === this.total;
  }

  get progress() {
    return this.total ? this.received / this.total : 0;
  }

  _start(frame) {
    this.reset();
    this.session = frame.session;
    this.total = frame.total;
    this.chunks = new Array(frame.total);
    this.startedAt = this.now();
  }

  /** Drops the current transfer and follows the other one that was seen. */
  switchToPending() {
    if (!this.pending) return false;
    const { frame } = this.pending;
    this._start(frame);
    this._store(frame);
    return true;
  }

  _store(frame) {
    this.lastFrameAt = this.now();
    if (frame.isMeta) {
      if (this.meta) return 'duplicate';
      const meta = decodeMeta(frame.payload);
      if (!meta || meta.total !== this.total) return 'invalid';
      this.meta = meta;
      return 'meta';
    }
    if (this.chunks[frame.index]) return 'duplicate';
    this.chunks[frame.index] = frame.payload;
    this.received++;
    return 'new';
  }

  /**
   * @param {Uint8Array|object} input raw frame bytes, or an already decoded frame
   * @returns {{type: 'ignored'|'new'|'duplicate'|'meta'|'invalid'|'other-session'|'switched'|'complete', frame?: object}}
   */
  accept(input) {
    const frame = input instanceof Uint8Array ? decodeFrame(input) : input;
    if (!frame) return { type: 'ignored' };
    if (this.complete && frame.session === this.session) return { type: 'duplicate', frame };

    let switched = false;
    if (!this.session) {
      this._start(frame);
    } else if (frame.session !== this.session) {
      const idle = this.now() - this.lastFrameAt > this.idleSwitchMs;
      if (!idle && !this.complete) {
        if (!this.pending || this.pending.frame.session !== frame.session) {
          this.pending = { frame, firstSeenAt: this.now() };
        }
        return { type: 'other-session', frame };
      }
      this._start(frame);
      switched = true;
    } else if (frame.total !== this.total) {
      return { type: 'invalid', frame };
    }

    const result = this._store(frame);
    if (this.complete) return { type: 'complete', frame };
    if (switched) return { type: 'switched', frame };
    return { type: result, frame };
  }

  /** Concatenated payload bytes, once complete. */
  assemble() {
    if (!this.complete) throw new Error('transfer not complete');
    let len = 0;
    for (const c of this.chunks) len += c.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

/**
 * Turns a completed Receiver into the received item, checking size and CRC-32.
 * @returns {Promise<{kind: 'text'|'file', name: string, mime: string, bytes: Uint8Array, text?: string}>}
 */
export async function finishTransfer(receiver) {
  const meta = receiver.meta;
  const integrityError = () => new Error('The received data did not pass the integrity check. Please try again.');
  let bytes = receiver.assemble();
  if (bytes.length !== meta.csize) throw new Error('The received data has the wrong size. Please try again.');
  if (meta.compressed) {
    if (!canCompress()) throw new Error('This browser cannot unpack compressed data. Please update your browser.');
    try {
      bytes = await inflateRaw(bytes, meta.size);
    } catch {
      throw integrityError(); // damaged deflate data, or it unpacks to more than the stated size
    }
  }
  if (bytes.length !== meta.size || crc32(bytes) !== meta.crc) throw integrityError();
  const item = {
    kind: meta.kind,
    name: meta.kind === 'file' ? sanitizeFileName(meta.name) : 'text.txt',
    mime: meta.mime,
    bytes,
  };
  if (meta.kind === 'text') item.text = utf8Decode(bytes);
  return item;
}
