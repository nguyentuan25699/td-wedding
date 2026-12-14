// RSVP endpoint: appends one row per submission to the Google Sheet.
// Setup (once):
//   1. Create a Google Sheet, rename its first tab to "RSVP", and put this header in row 1:
//      STT | Thời gian | Họ và tên | Số điện thoại | Tham dự | Số người | Khách của | Lời nhắn
//   2. Extensions > Apps Script: paste this file.
//   3. Project Settings > Script Properties: add SHEET_ID = the id in the sheet's URL.
//   4. Deploy > New deployment > Web app: Execute as Me, Who has access: Anyone. Copy the /exec URL into config.js (rsvp.url).
// Updating later: Deploy > Manage deployments > Edit > Version: New version. The /exec URL stays the same.
// There is deliberately no doGet: the URL is public, so it must never return sheet data.

const SHEET_NAME = 'RSVP';
const MAX_NAME = 40;
const MAX_PHONE = 15;
const MAX_MESSAGE = 1000;
const MAX_COUNT = 10;
const RATE_PER_MINUTE = 20; // all guests together; a real rush of 200 guests stays far below this
const DUPLICATE_SECONDS = 600; // the same submission again within 10 minutes is not stored twice
const LOCK_WAIT_MS = 10000;

// Replies { ok: true } when the row is stored, and also for bots (honeypot, invalid fields, repeats),
// so they learn nothing. Replies { ok: false } only when a real guest should try again (busy or error).
function doPost(e) {
  try {
    const row = cleanRow(JSON.parse(e.postData.contents));
    if (!row) return reply({ ok: true });

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(LOCK_WAIT_MS)) return reply({ ok: false });
    try {
      const cache = CacheService.getScriptCache();
      const seenKey = 'seen:' + fingerprint(row);
      if (cache.get(seenKey)) return reply({ ok: true });
      if (!takeSlot(cache, Date.now())) return reply({ ok: false });
      writeRow(row);
      cache.put(seenKey, '1', DUPLICATE_SECONDS);
    } finally {
      lock.releaseLock();
    }
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false });
  }
}

// Checks and caps every field again on the server, because the URL can be called without the form.
// Returns null for the honeypot or anything the form itself would never send.
function cleanRow(data) {
  if (!data || typeof data !== 'object') return null;
  if (clip(data.website, 100)) return null; // honeypot: a person never fills it
  const name = clip(data.name, MAX_NAME);
  const phone = clip(data.phone, MAX_PHONE);
  if (!name || !isPhone(phone)) return null;
  return {
    name: name,
    phone: phone,
    attend: data.attend === 'no' ? 'no' : 'yes',
    count: Math.min(MAX_COUNT, Math.max(1, parseInt(data.count, 10) || 1)),
    guestOf: data.guestOf === 'groom' ? 'groom' : 'bride',
    message: clip(data.message, MAX_MESSAGE)
  };
}

// Same rule as isPhone in assets/js/rsvp.js: 9–15 characters of digits, spaces, + . or -, with at least 9 digits
function isPhone(value) {
  return /^[0-9+\s.-]{9,15}$/.test(value) && value.replace(/\D/g, '').length >= 9;
}

function clip(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

// A value starting with = + - @ gets a leading apostrophe, so Sheets never runs it as a formula.
function safeCell(text) {
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

// Counts submissions per clock minute for all guests together. The caller holds the script lock.
function takeSlot(cache, now) {
  const key = 'rate:' + Math.floor(now / 60000);
  const used = parseInt(cache.get(key), 10) || 0;
  if (used >= RATE_PER_MINUTE) return false;
  cache.put(key, String(used + 1), 120);
  return true;
}

function fingerprint(row) {
  const text = [row.name, row.phone, row.attend, row.count, row.guestOf, row.message].join('|');
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}

// The caller holds the script lock, so the row number and the phone cell belong to this submission.
function writeRow(row) {
  const sheet = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SHEET_ID'))
    .getSheetByName(SHEET_NAME);
  sheet.appendRow([
    sheet.getLastRow(), // header is row 1, so the first guest gets 1
    new Date(),
    safeCell(row.name),
    '',
    row.attend === 'no' ? 'Không' : 'Có',
    row.count,
    row.guestOf === 'groom' ? 'Nhà trai' : 'Nhà gái',
    safeCell(row.message)
  ]);
  // Phone goes in after the row: as plain text, so Sheets keeps the leading 0 (appendRow turns it into a number)
  sheet.getRange(sheet.getLastRow(), 4)
    .setNumberFormat('@')
    .setValue(safeCell(row.phone));
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
