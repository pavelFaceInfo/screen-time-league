// In-memory stand-ins for the Apps Script services Code.gs uses.
// Enough fidelity to run the real Code.gs under Node's vm module.
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

class Range {
  constructor(sheet, row, col, nrows, ncols) { Object.assign(this, { sheet, row, col, nrows, ncols }); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nrows; r++) {
      const line = [];
      for (let c = 0; c < this.ncols; c++) {
        const v = (this.sheet.data[this.row - 1 + r] || [])[this.col - 1 + c];
        line.push(v === undefined ? '' : v);
      }
      out.push(line);
    }
    return out;
  }
  setValues(vals) {
    if (vals.length !== this.nrows || vals[0].length !== this.ncols) throw new Error('setValues dimension mismatch');
    vals.forEach((line, r) => line.forEach((v, c) => {
      const rr = this.row - 1 + r;
      while (this.sheet.data.length <= rr) this.sheet.data.push([]);
      this.sheet.data[rr][this.col - 1 + c] = v;
    }));
    return this;
  }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
}

class Sheet {
  constructor(name) { this.name = name; this.data = []; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some((v) => v !== '' && v !== undefined)) return i + 1;
    return 0;
  }
  getLastColumn() { return Math.max(0, ...this.data.map((r) => r.length)); }
  getRange(a, b, c, d) {
    if (typeof a === 'string') return new Range(this, 1, 1, 1, 1); // only used for formats
    return new Range(this, a, b, c || 1, d || 1);
  }
  getDataRange() { return new Range(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  appendRow(row) { this.data[this.getLastRow()] = row.slice(); }
  setFrozenRows() {}
}

class Spreadsheet {
  constructor(tz) { this.sheets = {}; this.tz = tz; }
  getId() { return 'ss-1'; }
  getSheetByName(n) { return this.sheets[n] || null; }
  insertSheet(n) { return (this.sheets[n] = new Sheet(n)); }
  getSpreadsheetTimeZone() { return this.tz; }
}

function formatDate(date, tz, fmt) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date).map((p) => [p.type, p.value]));
  if (fmt === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
  if (fmt === 'yyyy') return parts.year;
  throw new Error('fmt not mocked: ' + fmt);
}

/**
 * fetchImpl(url, options) → {code, body}. Default: real HTTP via curl (UrlFetchApp is synchronous).
 */
export const realFetch = (url, opt) => {
    const args = ['-sS', '-X', (opt.method || 'get').toUpperCase(), url, '-w', '\n%{http_code}', '--max-time', '180'];
    if (opt.contentType) args.push('-H', 'content-type: ' + opt.contentType);
    for (const [k, v] of Object.entries(opt.headers || {})) args.push('-H', `${k}: ${v}`);
    let input;
    if (opt.payload) { args.push('--data-binary', '@-'); input = opt.payload; }
    const out = execFileSync('curl', args, { input, maxBuffer: 64 << 20 }).toString();
    const i = out.lastIndexOf('\n');
    return { code: Number(out.slice(i + 1)), body: out.slice(0, i) };
};

export function createGas({ tz = 'Europe/Bucharest', props = {}, fetchImpl, drive = {}, forms = {} } = {}) {
  const ss = new Spreadsheet(tz);
  const store = { ...props };
  const logs = [];
  const fetchCalls = [];
  const doFetch = fetchImpl || realFetch;

  const ctx = {
    console,
    Logger: { log: (m) => logs.push(String(m)) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in store ? store[k] : null),
        setProperty: (k, v) => { store[k] = v; },
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      formatDate,
      getUuid: () => crypto.randomUUID(),
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }),
    },
    UrlFetchApp: {
      fetch: (url, opt) => {
        fetchCalls.push({ url, opt });
        const r = doFetch(url, opt);
        return { getResponseCode: () => r.code, getContentText: () => r.body };
      },
    },
    DriveApp: {
      getFileById: (id) => {
        const f = drive[id];
        if (!f) throw new Error('no drive file ' + id);
        return {
          getBlob: () => ({ getBytes: () => f.bytes, getContentType: () => f.contentType }),
          getUrl: () => 'https://drive.google.com/file/d/' + id,
        };
      },
    },
    FormApp: {
      ItemType: { FILE_UPLOAD: 'FILE_UPLOAD', TEXT: 'TEXT', DATE: 'DATE' },
      openById: (id) => forms[id],
    },
  };
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(here, '..', 'Code.gs'), 'utf8');
  // `const` at top level is not exposed on the context, so re-export what tests need.
  vm.runInContext(code + `
    ;globalThis.__exports = { EXTRACTION_PROMPT, EXTRACTION_SCHEMA, Q_NAME, Q_DATE, Q_SCREENSHOT, DAILY_SHEET,
      PLAYERS_SHEET, IOS_LOG_SHEET, DAILY_HEADERS, PLAYERS_HEADERS, IOS_LOG_HEADERS };`, ctx, { filename: 'Code.gs' });

  // Sheets as setup() would create them (setup itself needs FormApp.create/ScriptApp, not mocked).
  const ex = ctx.__exports;
  for (const [n, h] of [[ex.DAILY_SHEET, ex.DAILY_HEADERS], [ex.PLAYERS_SHEET, ex.PLAYERS_HEADERS], [ex.IOS_LOG_SHEET, ex.IOS_LOG_HEADERS]]) {
    ss.insertSheet(n).appendRow(h);
  }
  return { ctx, ss, store, logs, fetchCalls, ex };
}

/** Build a fake FormResponse like FormApp returns. */
export function fakeFormResponse({ id, email, name, date, fileId, timestamp }) {
  const item = (title, type) => ({ getTitle: () => title, getType: () => type });
  const items = [];
  if (name !== undefined) items.push({ getItem: () => item('Your name (optional — leave empty to reuse your previous name)', 'TEXT'), getResponse: () => name });
  if (date !== undefined) items.push({ getItem: () => item('Which day is this screenshot for?', 'DATE'), getResponse: () => date });
  if (fileId) items.push({ getItem: () => item('Screen Time screenshot', 'FILE_UPLOAD'), getResponse: () => [fileId] });
  return {
    getId: () => id,
    getRespondentEmail: () => email,
    getItemResponses: () => items,
    getTimestamp: () => timestamp || new Date(),
  };
}
