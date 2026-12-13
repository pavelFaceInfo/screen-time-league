// Offline tests for Code.gs. Run: node --test backend/tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGas, fakeFormResponse } from './gas_mocks.mjs';

const TOKEN = 'secret123';
const post = (g, body) => JSON.parse(g.ctx.doPost({ postData: { contents: JSON.stringify(body) } }).text);
const get = (g, params) => JSON.parse(g.ctx.doGet({ parameter: params }).text);
const dailyRows = (g) => g.ss.getSheetByName('Daily').data.slice(1);
const iosLog = (g) => g.ss.getSheetByName('IosLog').data.slice(1);

/** A canned Claude response carrying `extraction` as its structured-output text. */
function claudeReturns(extraction, extra = {}) {
  return () => ({
    code: 200,
    body: JSON.stringify({
      stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(extraction) }],
      ...extra,
    }),
  });
}
const goodX = {
  is_screen_time_screenshot: true, view: 'day', total_text: '5h 23m', total_minutes: 323,
  date_label: 'Yesterday, 13 December', confidence: 'high', notes: '',
};

test('token is enforced on GET and POST', () => {
  const g = createGas({ props: { API_TOKEN: TOKEN } });
  assert.equal(get(g, { action: 'data', token: 'nope' }).ok, false);
  assert.equal(post(g, { action: 'upsert', token: 'nope', rows: [] }).error, 'Bad token');
  assert.equal(get(g, { action: 'data', token: TOKEN }).ok, true);
});

test('upsert inserts, overwrites same day/player/device, keeps devices apart', () => {
  const g = createGas({ props: { API_TOKEN: TOKEN } });
  let r = post(g, { action: 'upsert', token: TOKEN, rows: [
    { date: '2026-12-10', player: 'Ana', minutes: 100, screen_on_minutes: 130, unlocks: 40, source: 'android', device: 'pixel' },
    { date: '2026-12-11', player: 'Ana', minutes: 200, source: 'android', device: 'pixel' },
  ] });
  assert.deepEqual(r, { ok: true, upserted: 2 });
  // Same day again, different case/whitespace in name → overwrite, not a new row.
  post(g, { action: 'upsert', token: TOKEN, rows: [{ date: '2026-12-10', player: '  ana ', minutes: 111, source: 'android', device: 'pixel' }] });
  // Second device for the same player/day → separate row.
  post(g, { action: 'upsert', token: TOKEN, rows: [{ date: '2026-12-10', player: 'Ana', minutes: 5, source: 'android', device: 'tablet' }] });
  const rows = dailyRows(g);
  assert.equal(rows.length, 3);
  assert.equal(rows[0][2], 111);
  assert.equal(rows[0][1], 'ana', 'latest spelling wins');
  const data = get(g, { action: 'data', token: TOKEN }).rows;
  assert.deepEqual(data.map((d) => [d.date, d.minutes, d.device]), [['2026-12-10', 111, 'pixel'], ['2026-12-11', 200, 'pixel'], ['2026-12-10', 5, 'tablet']]);
});

test('upsert de-duplicates within one request and validates input', () => {
  const g = createGas({ props: { API_TOKEN: TOKEN } });
  post(g, { action: 'upsert', token: TOKEN, rows: [
    { date: '2026-12-10', player: 'Bo', minutes: 1, device: 'd' },
    { date: '2026-12-10', player: 'Bo', minutes: 2, device: 'd' },
  ] });
  assert.equal(dailyRows(g).length, 1, 'duplicates in one request collapse');
  assert.equal(dailyRows(g)[0][2], 2, 'last one wins');
  assert.match(post(g, { action: 'upsert', token: TOKEN, rows: [{ date: 'yesterday', player: 'Bo', minutes: 1 }] }).error, /Bad date/);
  assert.match(post(g, { action: 'upsert', token: TOKEN, rows: [{ date: '2026-12-10', player: '', minutes: 1 }] }).error, /Missing player/);
  assert.match(post(g, { action: 'upsert', token: TOKEN, rows: [{ date: '2026-12-10', player: 'X', minutes: 2000 }] }).error, /Bad minutes/);
  assert.match(post(g, { action: 'upsert', token: TOKEN, rows: [{ date: '2026-12-10', player: 'X', minutes: -1 }] }).error, /Bad minutes/);
});

test('dates stored as Date objects are read back as yyyy-MM-dd in the sheet timezone', () => {
  const g = createGas({ props: { API_TOKEN: TOKEN } });
  g.ss.getSheetByName('Daily').appendRow([new Date('2026-12-09T23:30:00Z'), 'Cy', 50, '', '', 'android', 'p', '']);
  // 23:30 UTC = 01:30 next day in Bucharest
  assert.equal(get(g, { action: 'data', token: TOKEN }).rows[0].date, '2026-12-10');
});

test('parseDurationText_ handles iOS formats', () => {
  const { ctx } = createGas();
  assert.equal(ctx.parseDurationText_('5h 23m'), 323);
  assert.equal(ctx.parseDurationText_('47m'), 47);
  assert.equal(ctx.parseDurationText_('2h'), 120);
  assert.equal(ctx.parseDurationText_('2 hr 5 min'), 125);
  assert.equal(ctx.parseDurationText_('12 hours 1 minute'), 721);
  assert.equal(ctx.parseDurationText_('0m'), 0);
  assert.equal(ctx.parseDurationText_(''), null);
  assert.equal(ctx.parseDurationText_('lots'), null);
});

test('dateFromLabel_ resolves relative and absolute labels', () => {
  const { ctx } = createGas();
  const at = new Date('2026-12-14T09:00:00+02:00');
  assert.equal(ctx.dateFromLabel_('Today', at), '2026-12-14');
  assert.equal(ctx.dateFromLabel_('Yesterday, 13 December', at), '2026-12-13');
  assert.equal(ctx.dateFromLabel_('Monday, 8 December', at), '2026-12-08');
  assert.equal(ctx.dateFromLabel_('Monday, December 8', at), '2026-12-08');
  assert.equal(ctx.dateFromLabel_('Wed, Dec 10', at), '2026-12-10');
  assert.equal(ctx.dateFromLabel_('', at), null);
  assert.equal(ctx.dateFromLabel_('Saturday', at), null);
  // A late-December screen read in early January belongs to the previous year.
  assert.equal(ctx.dateFromLabel_('Wednesday, 31 December', new Date('2027-01-02T10:00:00+02:00')), '2026-12-31');
});

test('validateExtraction_ rejects weekly view, non screen-time, low confidence; trusts printed text', () => {
  const { ctx } = createGas();
  assert.equal(ctx.validateExtraction_({ ...goodX }).ok, true);
  assert.equal(ctx.validateExtraction_({ ...goodX, view: 'week' }).ok, false);
  assert.equal(ctx.validateExtraction_({ ...goodX, is_screen_time_screenshot: false }).ok, false);
  assert.equal(ctx.validateExtraction_({ ...goodX, confidence: 'low' }).ok, false);
  assert.equal(ctx.validateExtraction_({ ...goodX, total_text: '' }).ok, false);
  const fixed = ctx.validateExtraction_({ ...goodX, total_minutes: 330 });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.total_minutes, 323);
});

test('players: name is remembered per email, falls back to email', () => {
  const g = createGas();
  assert.equal(g.ctx.resolvePlayer_('Me@Mail.com', ''), 'me@mail.com');
  assert.equal(g.ctx.resolvePlayer_('me@mail.com', 'Dana'), 'Dana');
  assert.equal(g.ctx.resolvePlayer_('ME@mail.com', ''), 'Dana');
  assert.equal(g.ctx.resolvePlayer_('me@mail.com', 'Dana B'), 'Dana B', 'rename updates mapping');
  assert.equal(g.ss.getSheetByName('Players').data.length, 2, 'one mapping row');
});

test('form submission → Claude → Daily row (screenshot date wins over form date)', () => {
  const g = createGas({
    props: { ANTHROPIC_API_KEY: 'k' },
    fetchImpl: claudeReturns(goodX),
    drive: { f1: { bytes: [1, 2, 3], contentType: 'image/png' } },
  });
  const resp = fakeFormResponse({ id: 'r1', email: 'dana@x.com', name: 'Dana', date: '2026-12-12', fileId: 'f1',
    timestamp: new Date('2026-12-14T09:00:00+02:00') });
  const out = g.ctx.processFormResponse_(resp);
  assert.equal(out.ok, true);
  assert.deepEqual(dailyRows(g).map((r) => r.slice(0, 3).concat(r[5], r[6])), [['2026-12-13', 'Dana', 323, 'ios-form', 'ios']]);
  assert.match(iosLog(g)[0][11], /form said 2026-12-12/);

  // Request shape sent to the Anthropic API
  const call = g.fetchCalls[0];
  const body = JSON.parse(call.opt.payload);
  assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(call.opt.headers['x-api-key'], 'k');
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.messages[0].content[0].source.data, 'AQID');
  assert.equal(body.messages[0].content[0].source.media_type, 'image/png');
});

test('form submission without name reuses mapping; weekly screenshot is rejected and logged', () => {
  const g = createGas({
    props: { ANTHROPIC_API_KEY: 'k' },
    fetchImpl: claudeReturns({ ...goodX, view: 'week', date_label: '' }),
    drive: { f1: { bytes: [1], contentType: 'image/jpg' } },
  });
  g.ctx.resolvePlayer_('eve@x.com', 'Eve');
  const out = g.ctx.processFormResponse_(fakeFormResponse({ id: 'r2', email: 'eve@x.com', name: '', date: '2026-12-13', fileId: 'f1' }));
  assert.equal(out.ok, false);
  assert.equal(out.player, 'Eve');
  assert.equal(dailyRows(g).length, 0);
  assert.equal(iosLog(g)[0][10], 'rejected');
  assert.equal(JSON.parse(g.fetchCalls[0].opt.payload).messages[0].content[0].source.media_type, 'image/jpeg');
});

test('API failure is logged as error and rethrown (hourly sweep retries it)', () => {
  const g = createGas({
    props: { ANTHROPIC_API_KEY: 'k' },
    fetchImpl: () => ({ code: 529, body: '{"type":"error","error":{"type":"overloaded_error"}}' }),
    drive: { f1: { bytes: [1], contentType: 'image/png' } },
  });
  assert.throws(() => g.ctx.processFormResponse_(fakeFormResponse({ id: 'r3', email: 'a@x.com', date: '2026-12-13', fileId: 'f1' })), /HTTP 529/);
  assert.equal(iosLog(g)[0][10], 'error');
});

test('refusal and HEIC are surfaced clearly', () => {
  const g = createGas({ props: { ANTHROPIC_API_KEY: 'k' }, fetchImpl: claudeReturns(goodX, { stop_reason: 'refusal' }),
    drive: { f1: { bytes: [1], contentType: 'image/png' }, f2: { bytes: [1], contentType: 'image/heic' } } });
  assert.throws(() => g.ctx.processFormResponse_(fakeFormResponse({ id: 'a', email: 'a@x.com', date: '2026-12-13', fileId: 'f1' })), /declined/);
  assert.throws(() => g.ctx.processFormResponse_(fakeFormResponse({ id: 'b', email: 'a@x.com', date: '2026-12-13', fileId: 'f2' })), /HEIC/);
});

test('shortcut screenshot endpoint', () => {
  const g = createGas({ props: { API_TOKEN: TOKEN, ANTHROPIC_API_KEY: 'k' },
    fetchImpl: claudeReturns({ ...goodX, date_label: 'Today', total_text: '47m', total_minutes: 47 }) });
  const r = post(g, { action: 'ios_screenshot', token: TOKEN, player: 'Finn', image_base64: 'data:image/png;base64,AQID' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.minutes, 47);
  assert.equal(dailyRows(g)[0][5], 'ios-shortcut');
});

test('hourly sweep retries only unfinished responses, max 3 attempts', () => {
  let calls = 0;
  const g = createGas({ props: { ANTHROPIC_API_KEY: 'k', FORM_ID: 'form1' },
    fetchImpl: (...a) => { calls++; return claudeReturns(goodX)(...a); },
    drive: { f1: { bytes: [1], contentType: 'image/png' } },
    forms: { form1: { getResponses: () => [
      fakeFormResponse({ id: 'done', email: 'a@x.com', date: '2026-12-13', fileId: 'f1' }),
      fakeFormResponse({ id: 'failed-once', email: 'b@x.com', date: '2026-12-13', fileId: 'f1' }),
      fakeFormResponse({ id: 'failed-3x', email: 'c@x.com', date: '2026-12-13', fileId: 'f1' }),
    ] } } });
  const log = g.ss.getSheetByName('IosLog');
  log.appendRow(['t', 'done', '', '', '', '', '', '', '', '', 'ok', '', '']);
  log.appendRow(['t', 'failed-once', '', '', '', '', '', '', '', '', 'error', '', '']);
  for (let i = 0; i < 3; i++) log.appendRow(['t', 'failed-3x', '', '', '', '', '', '', '', '', 'error', '', '']);
  g.ctx.processPendingResponses();
  assert.equal(calls, 1);
  assert.equal(dailyRows(g).length, 1);
});
