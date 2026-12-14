// apps-script/Code.gs runs in Google Apps Script. Here it runs in node:vm with a fake sheet, cache and lock.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');

function setup(options) {
  const opts = options || {};
  const rows = [];
  const formats = {};
  const store = {};
  const sheet = {
    getLastRow: () => rows.length + 1, // row 1 is the header
    appendRow: (values) => { rows.push(values.slice()); },
    getRange: (r, c) => {
      const range = {
        setNumberFormat: (f) => { formats[r + ':' + c] = f; return range; },
        setValue: (v) => { rows[r - 2][c - 1] = v; return range; }
      };
      return range;
    }
  };
  const ctx = {
    JSON, Math, String, Date, parseInt,
    SpreadsheetApp: { openById: () => ({ getSheetByName: () => sheet }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'sheet-id' }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !opts.lockBusy, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in store ? store[k] : null), put: (k, v) => { store[k] = v; } }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => crypto.createHash('sha256').update(text, 'utf8').digest(),
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64')
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (text) => ({ text, setMimeType() { return this; } })
    }
  };
  vm.runInNewContext(SOURCE, ctx, { filename: 'Code.gs' });
  const post = (data) => JSON.parse(ctx.doPost({ postData: { contents: typeof data === 'string' ? data : JSON.stringify(data) } }).text);
  return { ctx, rows, formats, post };
}

const GUEST = { name: 'Nguyễn Văn A', phone: '0912345678', attend: 'yes', count: '2', guestOf: 'groom', message: 'Chúc mừng!', website: '' };

test('a valid RSVP is stored as one row with the phone kept as text', () => {
  const { rows, formats, post } = setup();
  assert.deepStrictEqual(post(GUEST), { ok: true });
  assert.strictEqual(rows.length, 1);
  const [stt, , name, phone, attend, count, guestOf, message] = rows[0];
  assert.deepStrictEqual([stt, name, phone, attend, count, guestOf, message], [1, 'Nguyễn Văn A', '0912345678', 'Có', 2, 'Nhà trai', 'Chúc mừng!']);
  assert.strictEqual(formats['2:4'], '@');
});

test('the honeypot, a missing name or a bad phone look accepted but store nothing', () => {
  const { rows, post } = setup();
  assert.deepStrictEqual(post({ ...GUEST, website: 'http://spam' }), { ok: true });
  assert.deepStrictEqual(post({ ...GUEST, name: '   ' }), { ok: true });
  assert.deepStrictEqual(post({ ...GUEST, phone: '123' }), { ok: true });
  assert.deepStrictEqual(post({ ...GUEST, phone: 'call me maybe!!' }), { ok: true });
  assert.strictEqual(rows.length, 0);
});

test('fields are capped and unknown choices fall back to safe values', () => {
  const { rows, post } = setup();
  post({ ...GUEST, name: 'x'.repeat(80), message: 'y'.repeat(2000), count: '999', attend: 'maybe', guestOf: 'neighbour' });
  const [, , name, , attend, count, guestOf, message] = rows[0];
  assert.strictEqual(name.length, 40);
  assert.strictEqual(message.length, 1000);
  assert.deepStrictEqual([attend, count, guestOf], ['Có', 10, 'Nhà gái']);
});

test('text that Sheets would run as a formula gets a leading apostrophe', () => {
  const { rows, post } = setup();
  post({ ...GUEST, name: '=HYPERLINK("http://x")', message: '@cmd', phone: '+84 912 345 678' });
  assert.strictEqual(rows[0][2], '\'=HYPERLINK("http://x")');
  assert.strictEqual(rows[0][7], "'@cmd");
  assert.strictEqual(rows[0][3], "'+84 912 345 678");
});

test('the same submission sent twice is stored once', () => {
  const { rows, post } = setup();
  post(GUEST);
  assert.deepStrictEqual(post(GUEST), { ok: true });
  assert.strictEqual(rows.length, 1);
  post({ ...GUEST, message: 'Khác' });
  assert.strictEqual(rows.length, 2);
});

test('more than 20 submissions in one minute: the rest are asked to try again', () => {
  const { ctx, rows, post } = setup();
  const realNow = Date.now;
  ctx.Date.now = () => 60000 * 1000 + 5; // one fixed minute
  try {
    const replies = Array.from({ length: 22 }, (_, i) => post({ ...GUEST, phone: '09123456' + String(i).padStart(2, '0') }));
    assert.strictEqual(rows.length, 20);
    assert.deepStrictEqual(replies.slice(20), [{ ok: false }, { ok: false }]);
  } finally {
    ctx.Date.now = realNow;
  }
});

test('a busy lock or a broken body asks the guest to try again', () => {
  assert.deepStrictEqual(setup({ lockBusy: true }).post(GUEST), { ok: false });
  const { rows, post } = setup();
  assert.deepStrictEqual(post('not json'), { ok: false });
  assert.strictEqual(rows.length, 0);
});

test('the endpoint never answers GET requests', () => {
  assert.doesNotMatch(SOURCE, /function\s+doGet\b/);
});

test('the server phone rule matches the form', () => {
  const { ctx } = setup();
  const form = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'assets', 'js', 'rsvp.js'), 'utf8'), { window: form });
  for (const v of ['0912345678', '+84 912 345 678', '091.234.5678', '12345678', '0912abc678', '']) {
    assert.strictEqual(ctx.isPhone(v), form.WeddingRsvp.isPhone(v), v);
  }
});
