// The QR code maker: what goes into each kind of code, and that the codes really scan.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { buildCode, makeCode, contrast, codeSvg, codePath, describeCode } from '../app/codes.js';
import { rasterize } from '../app/qr.js';

const t = (kind, f) => buildCode(kind, f).text;

describe('what goes inside a code', () => {
  it('links get https:// when it is missing, and odd input is refused', () => {
    assert.equal(t('link', { url: 'example.com/a?b=1' }), 'https://example.com/a?b=1');
    assert.equal(t('link', { url: ' http://example.com ' }), 'http://example.com');
    assert.equal(t('link', { url: 'localhost:8080/x' }), 'https://localhost:8080/x');
    assert.equal(t('link', { url: 'example.com:8443/x' }), 'https://example.com:8443/x');
    assert.ok(buildCode('link', { url: 'hello' }).error);
    assert.equal(buildCode('link', { url: '' }).error, '');
  });
  it('Wi-Fi escapes the separators and handles open and hidden networks', () => {
    assert.equal(t('wifi', { ssid: 'My;Net', password: 'pa:ss,wo"rd\\1', security: 'WPA' }), 'WIFI:T:WPA;S:My\\;Net;P:pa\\:ss\\,wo\\"rd\\\\1;;');
    assert.equal(t('wifi', { ssid: 'Cafe', security: 'none' }), 'WIFI:T:nopass;S:Cafe;;');
    assert.equal(t('wifi', { ssid: 'X', password: '12345678', hidden: true }), 'WIFI:T:WPA;S:X;P:12345678;H:true;;');
    assert.equal(buildCode('wifi', { ssid: 'X', password: 'short' }).field, 'password');
    assert.equal(buildCode('wifi', { ssid: 'X', password: '' }).field, 'password');
  });
  it('contacts are valid vCards', () => {
    const v = t('contact', { first: 'Ada', last: 'Love, lace', org: 'R;D', phone: '+44 (0)20 1234', email: 'ada@example.com', web: 'example.com' });
    assert.deepEqual(v.split('\r\n'), ['BEGIN:VCARD', 'VERSION:3.0', 'N:Love\\, lace;Ada;;;', 'FN:Ada Love\\, lace', 'ORG:R\\;D', 'TEL;TYPE=CELL:+440201234', 'EMAIL:ada@example.com', 'URL:https://example.com', 'END:VCARD']);
    assert.equal(buildCode('contact', { first: 'A', email: 'nope' }).field, 'email');
  });
  it('email, phone, SMS and events', () => {
    assert.equal(t('email', { to: 'a@example.com', subject: 'Hi & bye', body: 'x\ny' }), 'mailto:a@example.com?subject=Hi%20%26%20bye&body=x%0D%0Ay');
    assert.equal(t('phone', { number: '+1 (555) 010-9999' }), 'tel:+15550109999');
    assert.equal(t('sms', { number: '555 0100', message: 'On my way' }), 'SMSTO:5550100:On my way');
    assert.equal(t('event', { name: 'Party', start: '2027-01-02T18:30', end: '2027-01-02T22:00', place: 'Home, 1st floor' }), 'BEGIN:VEVENT\r\nSUMMARY:Party\r\nDTSTART:20270102T183000\r\nDTEND:20270102T220000\r\nLOCATION:Home\\, 1st floor\r\nEND:VEVENT');
    assert.equal(buildCode('event', { name: 'P', start: '2027-01-02T18:30', end: '2027-01-02T18:30' }).field, 'end');
  });
});

describe('the code itself', () => {
  it('is read back exactly by a scanner, accents and emoji included', () => {
    const mod = { exports: {} };
    new Function('module', 'exports', readFileSync(new URL('../app/vendor/jsQR.js', import.meta.url), 'utf8'))(mod, mod.exports);
    const scan = mod.exports.default || mod.exports;
    for (const text of ['https://example.com', 'WIFI:T:WPA;S:Café 👋;P:12345678;;', 'x'.repeat(900)]) {
      for (const level of ['L', 'M', 'Q']) {
        const m = makeCode(text, level);
        const img = rasterize(m, 4);
        const found = scan(img.data, img.width, img.height);
        assert.equal(new TextDecoder().decode(Uint8Array.from(found.binaryData)), text);
      }
    }
  });
  it('drops to weaker error correction rather than failing, and says when nothing fits', () => {
    assert.equal(makeCode('x'.repeat(2500), 'H').ecc, 'L');
    assert.equal(makeCode('short', 'H').ecc, 'H');
    assert.equal(makeCode('x'.repeat(3000), 'L'), null);
  });
  it('the SVG covers exactly the dark squares', () => {
    const m = makeCode('hello');
    const cells = new Set();
    for (const [, x, y, w] of codePath(m).matchAll(/M(\d+) (\d+)h(\d+)/g)) for (let i = 0; i < Number(w); i += 1) cells.add(`${Number(x) + i - 4},${Number(y) - 4}`);
    let dark = 0;
    for (let r = 0; r < m.size; r += 1) for (let c = 0; c < m.size; c += 1) if (m.modules[r * m.size + c]) { dark += 1; assert.ok(cells.has(`${c},${r}`)); }
    assert.equal(cells.size, dark);
    assert.match(codeSvg(m, { ink: '#123456' }), /^<svg [^>]+viewBox="0 0 29 29".*fill="#123456"/);
  });
  it('contrast follows the usual scale', () => {
    assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
    assert.ok(contrast('#ffff00', '#ffffff') < 2);
  });
});

describe('reading an ordinary code', () => {
  it('only offers to open real web links', () => {
    assert.deepEqual(describeCode('https://example.com/x'), { kind: 'link', href: 'https://example.com/x', host: 'example.com' });
    assert.equal(describeCode('javascript:alert(1)').kind, 'text');
    assert.equal(describeCode('hello').kind, 'text');
  });
  it('understands Wi-Fi codes', () => {
    assert.deepEqual(describeCode('WIFI:T:WPA;S:My\\;Net;P:p\\:w;;'), { kind: 'wifi', ssid: 'My;Net', password: 'p:w' });
  });
});
