import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DENSITIES,
  HEADER_SIZE,
  META_INDEX,
  Receiver,
  buildSchedule,
  buildTransfer,
  chunkSizeFor,
  crc32,
  decodeFrame,
  decodeMeta,
  deflateRaw,
  encodeFrame,
  encodeMeta,
  finishTransfer,
  inflateRaw,
  preparePayload,
  sanitizeFileName,
  secondsPerLoop,
  utf8Decode,
  utf8Encode,
} from '../app/protocol.js';

const SESSION = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);

function randomBytes(n, seed = 1) {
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

function shuffle(arr, seed = 7) {
  const a = arr.slice();
  let x = seed;
  for (let i = a.length - 1; i > 0; i--) {
    x = (x * 1664525 + 1013904223) >>> 0;
    const j = x % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function transferOf(bytes, { kind = 'file', name = 'photo.jpg', mime = 'image/jpeg', density = 'medium', session } = {}) {
  const p = await preparePayload(bytes);
  return buildTransfer({ ...p, kind, name, mime, chunkSize: chunkSizeFor(density), session });
}

test('CRC-32 known vectors', () => {
  assert.equal(crc32(utf8Encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
  assert.equal(crc32(utf8Encode('The quick brown fox jumps over the lazy dog')), 0x414fa339);
});

test('frame header encodes and decodes', () => {
  const payload = new Uint8Array([1, 2, 3, 250, 0]);
  const bytes = encodeFrame(SESSION, 300, 299, payload);
  assert.equal(bytes.length, HEADER_SIZE + payload.length);
  assert.deepEqual([...bytes.slice(0, 3)], [0x51, 0x42, 1]);
  const f = decodeFrame(bytes);
  assert.equal(f.session, 'deadbeef');
  assert.equal(f.total, 300);
  assert.equal(f.index, 299);
  assert.equal(f.isMeta, false);
  assert.deepEqual([...f.payload], [...payload]);

  const m = decodeFrame(encodeFrame(SESSION, 5, META_INDEX, payload));
  assert.equal(m.isMeta, true);
  assert.equal(m.index, META_INDEX);
});

test('encodeFrame rejects bad arguments', () => {
  assert.throws(() => encodeFrame(new Uint8Array(3), 1, 0, new Uint8Array(1)));
  assert.throws(() => encodeFrame(SESSION, 0, 0, new Uint8Array(1)));
  assert.throws(() => encodeFrame(SESSION, 3, 3, new Uint8Array(1)));
});

test('wrong magic, version, truncated and inconsistent frames are rejected', () => {
  const good = encodeFrame(SESSION, 4, 1, new Uint8Array([9, 9]));
  assert.ok(decodeFrame(good));

  const badMagic = good.slice();
  badMagic[0] = 0x58;
  assert.equal(decodeFrame(badMagic), null);

  const badVersion = good.slice();
  badVersion[2] = 2;
  assert.equal(decodeFrame(badVersion), null);

  assert.equal(decodeFrame(good.slice(0, HEADER_SIZE)), null, 'header only, no payload');
  assert.equal(decodeFrame(good.slice(0, 5)), null);
  assert.equal(decodeFrame(new Uint8Array(0)), null);
  assert.equal(decodeFrame(null), null);
  assert.equal(decodeFrame(utf8Encode('https://example.com/hello')), null);

  const indexTooBig = good.slice();
  indexTooBig[10] = 4; // index 4 of total 4
  assert.equal(decodeFrame(indexTooBig), null);

  const zeroTotal = good.slice();
  zeroTotal[7] = 0;
  zeroTotal[8] = 0;
  assert.equal(decodeFrame(zeroTotal), null);
});

test('metadata round trip and validation', () => {
  const meta = { v: 1, kind: 'file', name: 'report.pdf', mime: 'application/pdf', size: 1000, csize: 900, z: true, crc: 123456, total: 3 };
  const bytes = encodeMeta(meta, 400);
  const back = decodeMeta(bytes);
  assert.deepEqual(back, {
    kind: 'file',
    name: 'report.pdf',
    mime: 'application/pdf',
    size: 1000,
    csize: 900,
    compressed: true,
    crc: 123456,
    total: 3,
  });
  assert.equal(decodeMeta(utf8Encode('not json')), null);
  assert.equal(decodeMeta(utf8Encode(JSON.stringify({ ...meta, kind: 'exe' }))), null);
  assert.equal(decodeMeta(utf8Encode(JSON.stringify({ ...meta, size: -1 }))), null);
  assert.equal(decodeMeta(utf8Encode(JSON.stringify({ ...meta, size: 6 * 1024 * 1024 }))), null);
  assert.equal(decodeMeta(utf8Encode(JSON.stringify({ ...meta, mime: '<script>' }))).mime, 'application/octet-stream');
});

test('long file names are shortened so metadata fits in one frame, keeping the extension', () => {
  const name = `${'very-long-name-'.repeat(40)}.tar.gz`;
  const max = chunkSizeFor('small');
  const bytes = encodeMeta({ v: 1, kind: 'file', name, mime: 'application/gzip', size: 10, csize: 10, z: false, crc: 1, total: 1 }, max);
  assert.ok(bytes.length <= max);
  const m = decodeMeta(bytes);
  assert.ok(m.name.endsWith('.gz'));
  assert.ok(m.name.length < name.length);
});

test('schedule interleaves a metadata frame every 5th frame', () => {
  assert.deepEqual(buildSchedule(1), [META_INDEX, 0]);
  assert.deepEqual(buildSchedule(9), [META_INDEX, 0, 1, 2, 3, META_INDEX, 4, 5, 6, 7, META_INDEX, 8]);
  for (const total of [1, 2, 4, 5, 37, 400]) {
    const s = buildSchedule(total);
    assert.deepEqual(
      s.filter((i) => i !== META_INDEX),
      Array.from({ length: total }, (_, i) => i),
    );
    assert.equal(secondsPerLoop(total, 10), s.length / 10);
  }
});

test('chunk + reassemble with shuffled and duplicated frames (file)', async () => {
  const original = randomBytes(25_000, 42); // random data does not compress
  const t = await transferOf(original, { density: 'small' });
  assert.ok(t.total > 100);
  const all = [t.meta, ...t.frames];
  const stream = shuffle([...all, ...all.slice(0, 50), t.meta, t.meta], 3);
  const rx = new Receiver();
  let last;
  for (const f of stream) {
    last = rx.accept(f);
    if (last.type === 'complete') break;
  }
  assert.equal(last.type, 'complete');
  assert.equal(rx.received, t.total);
  const item = await finishTransfer(rx);
  assert.equal(item.kind, 'file');
  assert.equal(item.name, 'photo.jpg');
  assert.equal(item.mime, 'image/jpeg');
  assert.deepEqual(item.bytes, original);
});

test('text is compressed when it helps and comes back identical', async () => {
  const text = 'Hello from Heliogram! Ünïcödé ✓ 你好 👋\n'.repeat(200);
  const original = utf8Encode(text);
  const p = await preparePayload(original);
  assert.equal(p.compressed, true);
  assert.ok(p.data.length < original.length / 4);
  const t = await transferOf(original, { kind: 'text', name: '', mime: '' });
  const rx = new Receiver();
  for (const f of shuffle([...t.frames, t.meta], 11)) rx.accept(f);
  assert.ok(rx.complete);
  const item = await finishTransfer(rx);
  assert.equal(item.kind, 'text');
  assert.equal(item.text, text);
});

test('data frames arriving before metadata still count; completion waits for metadata', async () => {
  const t = await transferOf(randomBytes(3000, 5), { density: 'medium' });
  const rx = new Receiver();
  for (const f of t.frames) assert.notEqual(rx.accept(f).type, 'complete');
  assert.equal(rx.received, t.total);
  assert.equal(rx.complete, false);
  assert.equal(rx.accept(t.meta).type, 'complete');
});

test('duplicates are reported and do not double count', async () => {
  const t = await transferOf(randomBytes(2000, 9));
  const rx = new Receiver();
  assert.equal(rx.accept(t.frames[0]).type, 'new');
  assert.equal(rx.accept(t.frames[0]).type, 'duplicate');
  assert.equal(rx.received, 1);
  assert.equal(rx.accept(t.meta).type, 'meta');
  assert.equal(rx.accept(t.meta).type, 'duplicate');
});

test('garbage and non-QR-Beam codes are ignored', () => {
  const rx = new Receiver();
  assert.equal(rx.accept(utf8Encode('WIFI:S:home;T:WPA;P:secret;;')).type, 'ignored');
  assert.equal(rx.accept(new Uint8Array([0x51, 0x42])).type, 'ignored');
  assert.equal(rx.session, null);
});

test('a frame with a conflicting total in the same session is rejected', () => {
  const rx = new Receiver();
  rx.accept(encodeFrame(SESSION, 10, 0, new Uint8Array([1])));
  assert.equal(rx.accept(encodeFrame(SESSION, 11, 1, new Uint8Array([1]))).type, 'invalid');
  assert.equal(rx.received, 1);
});

test('session switch: another transfer waits while the current one is active, then takes over when idle', async () => {
  let now = 1000;
  const rx = new Receiver({ idleSwitchMs: 3000, now: () => now });
  const a = await transferOf(randomBytes(4000, 1), { session: new Uint8Array([1, 1, 1, 1]) });
  const b = await transferOf(randomBytes(4000, 2), { session: new Uint8Array([2, 2, 2, 2]) });

  rx.accept(a.frames[0]);
  now += 500;
  assert.equal(rx.accept(b.frames[0]).type, 'other-session');
  assert.equal(rx.session, '01010101');
  assert.equal(rx.pending.frame.session, '02020202');

  now += 3500; // A has been silent for longer than idleSwitchMs
  assert.equal(rx.accept(b.frames[1]).type, 'switched');
  assert.equal(rx.session, '02020202');
  assert.equal(rx.received, 1);
  for (const f of [...b.frames, b.meta]) rx.accept(f);
  assert.ok(rx.complete);
  assert.deepEqual((await finishTransfer(rx)).bytes, randomBytes(4000, 2));
});

test('switchToPending follows the other transfer immediately', async () => {
  const rx = new Receiver();
  const a = await transferOf(randomBytes(1000, 1), { session: new Uint8Array([1, 2, 3, 4]) });
  const b = await transferOf(randomBytes(1000, 2), { session: new Uint8Array([5, 6, 7, 8]) });
  rx.accept(a.frames[0]);
  rx.accept(b.meta);
  assert.equal(rx.switchToPending(), true);
  assert.equal(rx.session, '05060708');
  assert.ok(rx.meta, 'the pending frame (meta) is kept after switching');
  assert.equal(rx.switchToPending(), false);
});

test('corrupted data fails the integrity check', async () => {
  const original = randomBytes(1500, 77);
  const t = await transferOf(original, { density: 'small' });
  const frames = t.frames.map((f) => f.slice());
  frames[2][HEADER_SIZE + 5] ^= 0xff; // flip a byte inside a payload
  const rx = new Receiver();
  for (const f of [...frames, t.meta]) rx.accept(f);
  assert.ok(rx.complete);
  await assert.rejects(() => finishTransfer(rx), /integrity/);
});

test('every frame of every density fits its QR capacity', async () => {
  for (const density of Object.keys(DENSITIES)) {
    const t = await transferOf(randomBytes(5000, 3), { density, name: 'x'.repeat(300) + '.bin' });
    for (const f of [t.meta, ...t.frames]) assert.ok(f.length <= DENSITIES[density].capacity, `${density}: ${f.length}`);
  }
});

test('file names are sanitized', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), '_.._etc_passwd');
  assert.equal(sanitizeFileName('C:\\Windows\\evil.exe'), 'C__Windows_evil.exe');
  assert.equal(sanitizeFileName('a<b>c:d"e|f?g*h.txt'), 'a_b_c_d_e_f_g_h.txt');
  assert.equal(sanitizeFileName('  ...hidden  '), 'hidden');
  assert.equal(sanitizeFileName(''), 'received-file');
  assert.equal(sanitizeFileName('\u0000\u0007'), 'received-file');
  assert.equal(sanitizeFileName('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFileName('nul'), '_nul');
  const long = sanitizeFileName(`${'a'.repeat(300)}.jpeg`);
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.jpeg'));
  assert.equal(sanitizeFileName('Fotó 2026 ✓.png'), 'Fotó 2026 ✓.png');
});

test('utf8 helpers round trip', () => {
  const s = 'naïve café — 日本語 🚀';
  assert.equal(utf8Decode(utf8Encode(s)), s);
});

const hasLoneSurrogate = (s) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);

test('file names: bidi controls are removed and shortening never splits an emoji', () => {
  assert.equal(sanitizeFileName('invoice\u202Efdp.exe'), 'invoicefdp.exe');
  assert.equal(sanitizeFileName('a\u2066b\u2069\u200Ec\u200F.txt'), 'abc.txt');
  for (let pad = 100; pad < 125; pad++) {
    const s = sanitizeFileName(`${'a'.repeat(pad)}${'🚀'.repeat(20)}.png`);
    assert.ok(s.length <= 120 && s.endsWith('.png'), s);
    assert.ok(!hasLoneSurrogate(s), `pad ${pad}`);
  }
  for (let pad = 0; pad < 4; pad++) {
    const bytes = encodeMeta({ v: 1, kind: 'file', name: `${'x'.repeat(pad)}${'😀'.repeat(150)}.txt`, mime: 'text/plain', size: 1, csize: 1, z: false, crc: 1, total: 1 }, chunkSizeFor('small'));
    const m = decodeMeta(bytes);
    assert.ok(m.name.endsWith('.txt'));
    assert.ok(!hasLoneSurrogate(m.name), `pad ${pad}: ${JSON.stringify(m.name)}`);
  }
});

test('file names: every Windows device name is defused, ordinary look-alikes are kept', () => {
  for (const name of ['COM0', 'lpt0.txt', 'COM¹.txt', 'lpt³', 'CONIN$', 'conout$.log', 'Aux.tar.gz']) {
    assert.equal(sanitizeFileName(name), `_${name}`, name);
  }
  for (const name of ['COM10.txt', 'console.log', 'auxiliary.txt', 'CONIN.txt', 'nul2']) {
    assert.equal(sanitizeFileName(name), name, name);
  }
});

test('compressed data that unpacks to more than the stated size is rejected without unpacking it all', async () => {
  const big = new Uint8Array(6 * 1024 * 1024); // 6 MB of zeros deflates to a few KB
  const z = await deflateRaw(big);
  assert.ok(z.length < 20_000);
  await assert.rejects(() => inflateRaw(z, 1000), /larger than expected/);
  assert.equal((await inflateRaw(z)).length, big.length, 'no limit by default');

  const t = buildTransfer({ data: z, kind: 'file', name: 'bomb.bin', size: 1000, crc: 0, compressed: true, chunkSize: chunkSizeFor('large') });
  const rx = new Receiver();
  for (const f of [t.meta, ...t.frames]) rx.accept(f);
  assert.ok(rx.complete);
  await assert.rejects(() => finishTransfer(rx), /integrity/);
});

test('damaged compressed data gives the integrity message, not a raw decompressor error', async () => {
  const t = await transferOf(utf8Encode('compress me please '.repeat(500)), { kind: 'text', name: '', mime: '' });
  assert.equal(t.total, 1);
  const frame = t.frames[0].slice();
  frame[HEADER_SIZE] ^= 0xff; // break the first deflate block header
  const rx = new Receiver();
  rx.accept(t.meta);
  rx.accept(frame);
  assert.ok(rx.complete);
  await assert.rejects(() => finishTransfer(rx), /integrity check/);
});

test('a very long MIME type on a big file at the smallest code size still fits: the type is dropped, the name kept', () => {
  const mime = `application/${'x'.repeat(88)}`; // 100 characters, the most the sender keeps
  const meta = { v: 1, kind: 'file', name: 'slides.pptx', mime, size: 5242880, csize: 5242880, z: false, crc: 4294967295, total: 25956 };
  const bytes = encodeMeta(meta, chunkSizeFor('small'));
  assert.ok(bytes.length <= chunkSizeFor('small'));
  const m = decodeMeta(bytes);
  assert.equal(m.name, 'slides.pptx');
  assert.equal(m.mime, 'application/octet-stream');
  assert.equal(decodeMeta(encodeMeta({ ...meta, size: 10, csize: 10, crc: 1, total: 1 }, chunkSizeFor('small'))).mime, mime, 'kept when it fits');
});
