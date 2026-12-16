/**
 * Clasament Screen Time — Google Apps Script backend.
 *
 * Bind this script to the Google Sheet (Extensions → Apps Script), run setup()
 * once, then deploy as a Web App (Execute as: Me, Who has access: Anyone).
 *
 * Sheets it manages:
 *   Daily   — one row per (date, player, device): the data everything reads.
 *   Players — email → display name (filled by the iOS form / shortcut).
 *   IosLog  — audit trail of every iOS screenshot that was processed.
 *
 * HTTP API (all requests carry `token`, compared with the API_TOKEN script property):
 *   GET  ?action=data&token=…                     → { ok, rows:[{date, player, minutes, source, device}] }
 *   POST {action:"upsert", token, rows:[…]}       → Android app / iOS manual shortcut
 *   POST {action:"ios_screenshot", token, player, date?, image_base64, media_type?}
 *                                                 → iOS shortcut that sends a screenshot
 *
 * Script properties (Project Settings → Script properties):
 *   API_TOKEN          shared secret baked into the apps (setup() generates one)
 *   ANTHROPIC_API_KEY  needed only for the iOS screenshot path
 *   FORM_ID            written by setup()
 */

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DAILY_SHEET = 'Daily';
const PLAYERS_SHEET = 'Players';
const IOS_LOG_SHEET = 'IosLog';
const DAILY_HEADERS = ['date', 'player', 'minutes', 'screen_on_minutes', 'unlocks', 'source', 'device', 'updated_at'];
const PLAYERS_HEADERS = ['email', 'name', 'updated_at'];
const IOS_LOG_HEADERS = ['processed_at', 'response_id', 'email', 'player', 'date', 'minutes', 'total_text', 'view',
  'date_label', 'confidence', 'status', 'notes', 'file_url'];

const FORM_TITLE = 'Clasament Screen Time — iPhone daily report';
const Q_NAME = 'Your name (optional — leave empty to reuse your previous name)';
const Q_DATE = 'Which day is this screenshot for?';
const Q_SCREENSHOT = 'Screen Time screenshot';

const CLAUDE_MODEL = 'claude-haiku-5-5';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

// Shared with the test harness (tests/gas_harness.mjs), which loads this file as-is.
const EXTRACTION_PROMPT = [
  'This image should be an iPhone/iPad Screen Time screenshot (Settings → Screen Time → See All App & Website Activity).',
  'Read the TOTAL screen time for a single day: the big number at the top of the "Day" view',
  '(for example "5h 23m" or "47m"), shown above the hourly bar chart.',
  '',
  'Rules:',
  '- If the "Week" tab is selected, or the big number is labelled "Daily Average", set view to "week".',
  '  A weekly average is NOT a daily total.',
  '- Never add up per-app rows or category values; only read the overall total.',
  '- total_text: the total exactly as printed (e.g. "5h 23m"). Empty string if there is none.',
  '- total_minutes: that total converted to whole minutes (hours*60 + minutes). 0 if unreadable.',
  '- date_label: the day the screen shows, exactly as printed (e.g. "Today", "Yesterday, 13 December",',
  '  "Monday, 9 December"). Empty string if not visible.',
  '- is_screen_time_screenshot: false for anything that is not an Apple Screen Time screen.',
  '- confidence: "low" if the number is cropped, blurry or ambiguous.',
  '- notes: one short sentence about anything unusual; empty string otherwise.',
].join('\n');

const EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    is_screen_time_screenshot: { type: 'boolean' },
    view: { type: 'string', enum: ['day', 'week', 'unknown'] },
    total_text: { type: 'string' },
    total_minutes: { type: 'integer' },
    date_label: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    notes: { type: 'string' },
  },
  required: ['is_screen_time_screenshot', 'view', 'total_text', 'total_minutes', 'date_label', 'confidence', 'notes'],
  additionalProperties: false,
};

// ---------------------------------------------------------------------------
// One-time setup
// ---------------------------------------------------------------------------

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  ensureSheet_(ss, DAILY_SHEET, DAILY_HEADERS);
  ensureSheet_(ss, PLAYERS_SHEET, PLAYERS_HEADERS);
  ensureSheet_(ss, IOS_LOG_SHEET, IOS_LOG_HEADERS);
  // Keep dates as plain text so Sheets never reinterprets them.
  ss.getSheetByName(DAILY_SHEET).getRange('A:A').setNumberFormat('@');
  ss.getSheetByName(IOS_LOG_SHEET).getRange('E:E').setNumberFormat('@');

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_TOKEN')) {
    props.setProperty('API_TOKEN', Utilities.getUuid().replace(/-/g, '').slice(0, 20));
  }

  let form;
  const formId = props.getProperty('FORM_ID');
  if (formId) {
    form = FormApp.openById(formId);
  } else {
    form = FormApp.create(FORM_TITLE);
    form.setDescription(
      'Open Settings → Screen Time → See All App & Website Activity, pick the "Day" tab, select the day ' +
      '(yesterday is best — it is complete), take a screenshot and upload it here. One submission per day.');
    form.setCollectEmail(true);
    form.addTextItem().setTitle(Q_NAME).setRequired(false);
    form.addDateItem().setTitle(Q_DATE).setRequired(true);
    form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());
    props.setProperty('FORM_ID', form.getId());
  }

  // Triggers: on submit + an hourly sweep that retries anything that failed.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['onFormSubmit', 'processPendingResponses'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('onFormSubmit').forForm(form).onFormSubmit().create();
  ScriptApp.newTrigger('processPendingResponses').timeBased().everyHours(1).create();

  Logger.log('API_TOKEN: ' + props.getProperty('API_TOKEN'));
  Logger.log('Form (edit): ' + form.getEditUrl());
  Logger.log('Form (share): ' + form.getPublishedUrl());
  Logger.log('NEXT: in the form editor add a "File upload" question titled exactly "' + Q_SCREENSHOT +
    '" (1 file, images only). Apps Script cannot create file-upload questions.');
}

/** The bound spreadsheet, also inside triggers and the web app. */
function ss_() {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const first = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  if (first.join('') === '') {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

// ---------------------------------------------------------------------------
// HTTP entry points
// ---------------------------------------------------------------------------

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    checkToken_(p.token);
    const action = p.action || 'data';
    if (action === 'data') return json_({ ok: true, rows: readDaily_() });
    if (action === 'ping') return json_({ ok: true, now: new Date().toISOString() });
    throw new Error('Unknown action: ' + action);
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    checkToken_(body.token);
    if (body.action === 'upsert') {
      const n = upsertDaily_(body.rows || []);
      return json_({ ok: true, upserted: n });
    }
    if (body.action === 'ios_screenshot') {
      return json_(handleShortcutScreenshot_(body));
    }
    throw new Error('Unknown action: ' + body.action);
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function checkToken_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (expected && token !== expected) throw new Error('Bad token');
}

// ---------------------------------------------------------------------------
// Daily sheet
// ---------------------------------------------------------------------------

function tz_() {
  return ss_().getSpreadsheetTimeZone();
}

function normDate_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, tz_(), 'yyyy-MM-dd');
  const s = String(v || '').trim();
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) throw new Error('Bad date: ' + s);
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

function normPlayer_(v) {
  const s = String(v || '').trim().replace(/\s+/g, ' ');
  if (!s) throw new Error('Missing player');
  if (s.length > 60) throw new Error('Player name too long');
  return s;
}

function numOrBlank_(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return isFinite(n) ? Math.round(n) : '';
}

function readDaily_() {
  const sh = ss_().getSheetByName(DAILY_SHEET);
  const values = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (r[0] === '' || r[1] === '') continue;
    out.push({
      date: normDate_(r[0]),
      player: String(r[1]),
      minutes: Number(r[2]) || 0,
      source: String(r[5] || ''),
      device: String(r[6] || ''),
    });
  }
  return out;
}

/**
 * Insert or replace rows keyed by (date, player case-insensitive, device).
 * Re-sending the same day overwrites it, so clients can resend freely.
 */
function upsertDaily_(rows) {
  if (!Array.isArray(rows)) throw new Error('rows must be an array');
  if (rows.length > 400) throw new Error('Too many rows');
  const clean = rows.map(function (r) {
    const minutes = Number(r.minutes);
    if (!isFinite(minutes) || minutes < 0 || minutes > 1440) throw new Error('Bad minutes: ' + r.minutes);
    return [
      normDate_(r.date),
      normPlayer_(r.player),
      Math.round(minutes),
      numOrBlank_(r.screen_on_minutes),
      numOrBlank_(r.unlocks),
      String(r.source || 'unknown').slice(0, 30),
      String(r.device || 'default').slice(0, 60),
      new Date().toISOString(),
    ];
  });
  if (!clean.length) return 0;

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = ss_().getSheetByName(DAILY_SHEET);
    const values = sh.getDataRange().getValues();
    const index = {};
    for (let i = 1; i < values.length; i++) {
      if (values[i][0] === '') continue;
      index[key_(normDate_(values[i][0]), values[i][1], values[i][6])] = i + 1; // 1-based sheet row
    }
    // Within one request the last row for a key wins.
    const latest = {};
    clean.forEach(function (row) { latest[key_(row[0], row[1], row[6])] = row; });
    const appends = [];
    Object.keys(latest).forEach(function (k) {
      const row = latest[k];
      if (index[k]) sh.getRange(index[k], 1, 1, row.length).setValues([row]);
      else appends.push(row);
    });
    if (appends.length) {
      const start = sh.getLastRow() + 1;
      sh.getRange(start, 1, appends.length, 1).setNumberFormat('@');
      sh.getRange(start, 1, appends.length, appends[0].length).setValues(appends);
    }
    return clean.length;
  } finally {
    lock.releaseLock();
  }
}

function key_(date, player, device) {
  return date + '|' + String(player).trim().toLowerCase() + '|' + String(device || 'default');
}

// ---------------------------------------------------------------------------
// Players (email ↔ name)
// ---------------------------------------------------------------------------

/** Name given → remember it for this email. No name → previous name, else the email. */
function resolvePlayer_(email, enteredName) {
  const name = String(enteredName || '').trim();
  email = String(email || '').trim().toLowerCase();
  const sh = ss_().getSheetByName(PLAYERS_SHEET);
  const values = sh.getDataRange().getValues();
  let rowIdx = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]).trim().toLowerCase() === email) { rowIdx = i; break; }
  }
  if (name) {
    const player = normPlayer_(name);
    if (email) {
      if (rowIdx > 0) sh.getRange(rowIdx + 1, 2, 1, 2).setValues([[player, new Date().toISOString()]]);
      else sh.appendRow([email, player, new Date().toISOString()]);
    }
    return player;
  }
  if (rowIdx > 0 && String(values[rowIdx][1]).trim()) return String(values[rowIdx][1]).trim();
  if (email) return email;
  throw new Error('No name and no email');
}

// ---------------------------------------------------------------------------
// iOS: Claude reads the screenshot
// ---------------------------------------------------------------------------

/** Parse "5h 23m", "47m", "2 hr 5 min", "1h" → minutes, or null. */
function parseDurationText_(text) {
  const s = String(text || '').toLowerCase();
  const h = s.match(/(\d+)\s*(h|hr|hrs|hour|hours|std|ч|godz)\b/);
  const m = s.match(/(\d+)\s*(m|min|mins|minute|minutes)\b/);
  if (!h && !m) return null;
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
}

function getAnthropicKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw new Error('ANTHROPIC_API_KEY script property is not set');
  return key;
}

/** Calls Claude with the image and returns the validated extraction. Throws on anything unusable. */
function extractScreenTime_(base64, mediaType) {
  const body = {
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    output_config: {
      effort: 'medium',
      format: { type: 'json_schema', schema: EXTRACTION_SCHEMA },
    },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType || 'image/png', data: base64 } },
        { type: 'text', text: EXTRACTION_PROMPT },
      ],
    }],
  };
  const res = UrlFetchApp.fetch(ANTHROPIC_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': getAnthropicKey_(),
      'anthropic-version': '2026-10-21',
    },
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code !== 200) throw new Error('Claude API HTTP ' + code + ': ' + text.slice(0, 300));
  const msg = JSON.parse(text);
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined to read the image');
  if (msg.stop_reason === 'max_tokens') throw new Error('Claude response was cut off');
  const block = (msg.content || []).filter(function (b) { return b.type === 'text'; })[0];
  if (!block) throw new Error('Claude returned no text');
  return validateExtraction_(JSON.parse(block.text));
}

/** Deterministic checks on top of the model's answer. */
function validateExtraction_(x) {
  x.ok = false;
  if (!x.is_screen_time_screenshot) { x.reason = 'Not a Screen Time screenshot'; return x; }
  if (x.view === 'week') { x.reason = 'Weekly view (daily average) — please send the Day view'; return x; }
  const fromText = parseDurationText_(x.total_text);
  if (fromText === null) { x.reason = 'Could not find the total on the screenshot'; return x; }
  if (fromText !== x.total_minutes) {
    // The printed text is the ground truth; trust it over the model's arithmetic.
    x.notes = (x.notes ? x.notes + ' ' : '') + '(minutes recomputed from text: ' + x.total_minutes + ' → ' + fromText + ')';
    x.total_minutes = fromText;
  }
  if (x.total_minutes > 1440) { x.reason = 'More than 24h — unreadable'; return x; }
  if (x.confidence === 'low') { x.reason = 'Low confidence: ' + x.notes; return x; }
  x.ok = true;
  return x;
}

/**
 * Turn the screen's date label into yyyy-MM-dd, relative to when it was submitted.
 * Returns null when the label has no usable date.
 */
function dateFromLabel_(label, submittedAt) {
  const s = String(label || '').toLowerCase();
  const base = new Date(submittedAt.getTime());
  if (/\btoday\b/.test(s)) return Utilities.formatDate(base, tz_(), 'yyyy-MM-dd');
  if (/\byesterday\b/.test(s)) return Utilities.formatDate(new Date(base.getTime() - 864e5), tz_(), 'yyyy-MM-dd');
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let day = null, month = null;
  let m = s.match(/(\d{1,2})\s+([a-z]{3})[a-z]*/);           // "9 December"
  if (m && months.indexOf(m[2]) >= 0) { day = +m[1]; month = months.indexOf(m[2]); }
  m = s.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2})\b/);           // "December 9"
  if (day === null && m && months.indexOf(m[1]) >= 0) { day = +m[2]; month = months.indexOf(m[1]); }
  if (day === null) return null;
  const y = Number(Utilities.formatDate(base, tz_(), 'yyyy'));
  let d = new Date(y, month, day, 12);
  if (d.getTime() > base.getTime() + 2 * 864e5) d = new Date(y - 1, month, day, 12); // "December 31" read in January
  return Utilities.formatDate(d, tz_(), 'yyyy-MM-dd');
}

/** Pick the date: the day printed on the screenshot wins over the form answer; flag disagreements. */
function chooseDate_(formDate, extraction, submittedAt) {
  const fromLabel = dateFromLabel_(extraction.date_label, submittedAt);
  if (fromLabel && formDate && fromLabel !== formDate) {
    extraction.notes = (extraction.notes ? extraction.notes + ' ' : '') +
      '(form said ' + formDate + ', screenshot shows ' + fromLabel + ' — used the screenshot)';
  }
  const date = fromLabel || formDate;
  if (!date) throw new Error('No date on the form or the screenshot');
  return date;
}

function logIos_(row) {
  ss_().getSheetByName(IOS_LOG_SHEET).appendRow(row);
}

/** Shared by the form trigger and the Shortcut endpoint. */
function processIosImage_(opts) {
  // opts: {responseId, email, enteredName, formDate, base64, mediaType, submittedAt, fileUrl, source}
  const player = resolvePlayer_(opts.email, opts.enteredName);
  let x;
  try {
    x = extractScreenTime_(opts.base64, opts.mediaType);
  } catch (err) {
    logIos_([new Date().toISOString(), opts.responseId, opts.email, player, opts.formDate || '', '', '', '', '', '',
      'error', String(err.message || err), opts.fileUrl || '']);
    throw err;
  }
  let date = opts.formDate || '';
  let status = x.ok ? 'ok' : 'rejected';
  if (x.ok) {
    try {
      date = chooseDate_(opts.formDate, x, opts.submittedAt);
      upsertDaily_([{ date: date, player: player, minutes: x.total_minutes, source: opts.source, device: 'ios' }]);
    } catch (err) {
      status = 'rejected';
      x.reason = String(err.message || err);
    }
  }
  logIos_([new Date().toISOString(), opts.responseId, opts.email, player, date, x.total_minutes, x.total_text, x.view,
    x.date_label, x.confidence, status, x.ok && status === 'ok' ? x.notes : (x.reason || x.notes), opts.fileUrl || '']);
  return { ok: status === 'ok', player: player, date: date, minutes: x.total_minutes, total_text: x.total_text,
    reason: status === 'ok' ? '' : x.reason };
}

// --- Google Form path -------------------------------------------------------

function onFormSubmit(e) {
  processFormResponse_(e.response);
}

function processFormResponse_(response) {
  let enteredName = '', formDate = '', fileId = '';
  response.getItemResponses().forEach(function (ir) {
    const title = ir.getItem().getTitle();
    const ans = ir.getResponse();
    if (title === Q_NAME) enteredName = String(ans || '');
    else if (title === Q_DATE) formDate = ans ? normDate_(ans) : '';
    else if (ir.getItem().getType() === FormApp.ItemType.FILE_UPLOAD) fileId = Array.isArray(ans) ? ans[0] : ans;
  });
  if (!fileId) throw new Error('Response ' + response.getId() + ' has no screenshot');
  const file = DriveApp.getFileById(fileId);
  const blob = file.getBlob();
  return processIosImage_({
    responseId: response.getId(),
    email: response.getRespondentEmail(),
    enteredName: enteredName,
    formDate: formDate,
    base64: Utilities.base64Encode(blob.getBytes()),
    mediaType: normalizeMediaType_(blob.getContentType()),
    submittedAt: response.getTimestamp(),
    fileUrl: file.getUrl(),
    source: 'ios-form',
  });
}

function normalizeMediaType_(t) {
  t = String(t || '').toLowerCase();
  if (t === 'image/jpg') return 'image/jpeg';
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].indexOf(t) >= 0) return t;
  throw new Error('Unsupported image type ' + t + ' (HEIC? set the iPhone camera format to "Most Compatible" — screenshots are PNG)');
}

/** Hourly: retry form responses that never got an 'ok'/'rejected' row (e.g. API outage). */
function processPendingResponses() {
  const formId = PropertiesService.getScriptProperties().getProperty('FORM_ID');
  if (!formId) return;
  const logValues = ss_().getSheetByName(IOS_LOG_SHEET).getDataRange().getValues();
  const done = {};
  const attempts = {};
  for (let i = 1; i < logValues.length; i++) {
    const id = logValues[i][1], status = logValues[i][10];
    if (status === 'ok' || status === 'rejected') done[id] = true;
    else attempts[id] = (attempts[id] || 0) + 1;
  }
  const weekAgo = Date.now() - 7 * 864e5;
  FormApp.openById(formId).getResponses(new Date(weekAgo)).forEach(function (r) {
    const id = r.getId();
    if (done[id] || (attempts[id] || 0) >= 3) return;
    try { processFormResponse_(r); } catch (err) { Logger.log(id + ': ' + err); }
  });
}

// --- iOS Shortcut path ------------------------------------------------------

function handleShortcutScreenshot_(body) {
  if (!body.image_base64) throw new Error('image_base64 missing');
  const b64 = String(body.image_base64).replace(/^data:[^,]+,/, '').replace(/\s+/g, '');
  if (b64.length > 7 * 1024 * 1024) throw new Error('Image too large');
  const result = processIosImage_({
    responseId: 'shortcut-' + Utilities.getUuid(),
    email: body.email || '',
    enteredName: body.player,
    formDate: body.date ? normDate_(body.date) : '',
    base64: b64,
    mediaType: normalizeMediaType_(body.media_type || 'image/png'),
    submittedAt: new Date(),
    fileUrl: '',
    source: 'ios-shortcut',
  });
  return result;
}
