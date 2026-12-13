// LIVE test: sends screenshots through the real Code.gs form path to the Claude API.
// Costs a few cents per run. Usage:
//   node backend/tests/live_extraction.mjs [fixtures-dir ...]
// Default dirs: fixtures/synthetic and fixtures/real (if present). Each dir needs expected.json:
//   { "submitted_at": "2026-12-14T09:45:00+02:00",
//     "cases": { "file.png": { "ok": true, "minutes": 323, "date": "2026-12-13" }, "bad.png": { "ok": false } } }
// Credentials: $ANTHROPIC_API_KEY, else the first sk-ant-api… in a ~/Secrets file named *anthropic*/*claude*,
// else the `ant auth login` profile (short-lived token sent as a Bearer header instead of x-api-key).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createGas, fakeFormResponse, realFetch } from './gas_mocks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function findKey() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY.trim();
  const dir = path.join(os.homedir(), 'Secrets');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  for (const f of fs.existsSync(dir) ? walk(dir) : []) {
    if (!/anthropic|claude/i.test(f)) continue;
    const m = fs.readFileSync(f, 'utf8').match(/sk-ant-api[A-Za-z0-9_\-]+/);
    if (m) return m[0];
  }
  return null;
}

let key = findKey();
let fetchImpl; // default: real HTTP with the x-api-key header Code.gs sends
if (!key) {
  try {
    const token = execFileSync('ant', ['auth', 'print-credentials', '--access-token']).toString().trim();
    key = 'unused-in-bearer-mode';
    fetchImpl = (url, opt) => {
      const headers = { ...opt.headers, authorization: 'Bearer ' + token };
      delete headers['x-api-key'];
      return realFetch(url, { ...opt, headers });
    };
    console.log('Using the `ant auth login` profile (Bearer token).');
  } catch {
    console.error('No credentials: set ANTHROPIC_API_KEY, put a key in ~/Secrets/anthropic_api_key.txt, or run `ant auth login`.');
    process.exit(2);
  }
}

const dirs = process.argv.slice(2).length ? process.argv.slice(2)
  : ['synthetic', 'real'].map((d) => path.join(here, 'fixtures', d)).filter((d) => fs.existsSync(path.join(d, 'expected.json')));

let pass = 0, fail = 0;
for (const dir of dirs) {
  const spec = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
  const submittedAt = new Date(spec.submitted_at || Date.now());
  for (const [file, exp] of Object.entries(spec.cases)) {
    const bytes = fs.readFileSync(path.join(dir, file));
    const contentType = /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png';
    const g = createGas({ props: { ANTHROPIC_API_KEY: key }, fetchImpl, drive: { f: { bytes, contentType } } });
    const t0 = Date.now();
    let res, err;
    try {
      res = g.ctx.processFormResponse_(fakeFormResponse({ id: file, email: 'tester@example.com', name: 'Tester',
        date: exp.form_date || '', fileId: 'f', timestamp: submittedAt }));
    } catch (e) { err = e; }
    const log = g.ss.getSheetByName('IosLog').data[1] || [];
    const problems = [];
    if (err) problems.push('threw: ' + err.message);
    else {
      if (res.ok !== exp.ok) problems.push(`ok=${res.ok} expected ${exp.ok} (${res.reason || ''})`);
      if (exp.ok && res.minutes !== exp.minutes) problems.push(`minutes=${res.minutes} expected ${exp.minutes}`);
      if (exp.ok && exp.date && res.date !== exp.date) problems.push(`date=${res.date} expected ${exp.date}`);
    }
    const tag = problems.length ? 'FAIL' : 'PASS';
    problems.length ? fail++ : pass++;
    console.log(`${tag} ${path.basename(dir)}/${file} (${((Date.now() - t0) / 1000).toFixed(1)}s) ` +
      `→ status=${log[10]} minutes=${log[5]} text="${log[6]}" view=${log[7]} label="${log[8]}" conf=${log[9]} notes="${log[11]}"`);
    problems.forEach((p) => console.log('     ' + p));
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
