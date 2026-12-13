// Renders synthetic iOS Screen Time screenshots with headless Chromium.
// They imitate the layout of Settings → Screen Time → See All App & Website Activity
// so the live test can check the Claude extraction against known answers.
// Run: node backend/tests/make_fixtures.mjs   (writes backend/tests/fixtures/synthetic/*.png + expected.json)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'fixtures', 'synthetic');
fs.mkdirSync(outDir, { recursive: true });

const cases = [
  { id: 'day_yesterday_5h23', tab: 'Day', label: 'Yesterday, 13 December', total: '5h 23m', dark: false,
    expect: { ok: true, minutes: 323, date: '2026-12-13' } },
  { id: 'day_today_47m', tab: 'Day', label: 'Today', total: '47m', dark: true,
    expect: { ok: true, minutes: 47, date: '2026-12-14' } },
  { id: 'day_monday_2h5_dark', tab: 'Day', label: 'Monday, 8 December', total: '2h 5m', dark: true,
    expect: { ok: true, minutes: 125, date: '2026-12-08' } },
  { id: 'day_10h_us_format', tab: 'Day', label: 'Friday, December 12', total: '10h 4m', dark: false,
    expect: { ok: true, minutes: 604, date: '2026-12-12' } },
  { id: 'week_avg_reject', tab: 'Week', label: 'This Week', total: '4h 2m', dark: false,
    expect: { ok: false } },
  { id: 'not_screen_time', notScreenTime: true, expect: { ok: false } },
];

const apps = [['Instagram', '#d6249f'], ['YouTube', '#ff0000'], ['WhatsApp', '#25d366'], ['Safari', '#1a8cff'], ['TikTok', '#111']];

function hoursToMinutes(t) {
  const h = /(\d+)h/.exec(t), m = /(\d+)m/.exec(t);
  return (h ? +h[1] * 60 : 0) + (m ? +m[1] : 0);
}

function screenTimeHtml(c) {
  const fg = c.dark ? '#fff' : '#000', bg = c.dark ? '#000' : '#f2f2f7', card = c.dark ? '#1c1c1e' : '#fff';
  const sub = c.dark ? '#8e8e93' : '#6c6c70';
  const total = hoursToMinutes(c.total);
  // App rows that do NOT sum to the total (iOS rows rarely add up exactly) — tempts the model to add them.
  const shares = [0.31, 0.22, 0.12, 0.09, 0.07];
  const fmt = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
  const bars = c.tab === 'Day'
    ? Array.from({ length: 24 }, (_, i) => Math.max(0, Math.round(Math.sin(i / 3.5) * 40 + 30 - (i < 7 ? 60 : 0))))
    : [70, 55, 80, 40, 90, 65, 50];
  const isWeek = c.tab === 'Week';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;background:${bg};color:${fg};font-family:-apple-system,"SF Pro Text","Inter","Helvetica Neue",Arial,sans-serif;width:390px}
  .status{display:flex;justify-content:space-between;padding:14px 28px 6px;font-weight:600;font-size:16px}
  .nav{display:flex;align-items:center;padding:6px 12px;color:#0a84ff;font-size:17px}
  .title{font-weight:600;color:${fg};flex:1;text-align:center;margin-right:60px}
  .seg{margin:8px 16px;background:${c.dark ? '#2c2c2e' : '#e3e3e8'};border-radius:9px;display:flex;padding:2px}
  .seg div{flex:1;text-align:center;padding:6px;font-size:13px;font-weight:600;border-radius:7px}
  .seg .on{background:${c.dark ? '#636366' : '#fff'}}
  .card{background:${card};margin:12px 16px;border-radius:12px;padding:14px 16px}
  .label{font-size:13px;color:${sub};text-transform:uppercase}
  .total{font-size:34px;font-weight:700;margin:2px 0 10px}
  .chart{display:flex;align-items:flex-end;height:90px;gap:${isWeek ? 14 : 3}px;border-bottom:1px solid ${sub}}
  .chart div{flex:1;background:#0a84ff;border-radius:2px 2px 0 0}
  .row{display:flex;align-items:center;padding:10px 0;border-top:1px solid ${c.dark ? '#38383a' : '#e5e5ea'};font-size:16px}
  .icon{width:30px;height:30px;border-radius:7px;margin-right:12px}
  .row span:last-child{margin-left:auto;color:${sub}}
  .cats{display:flex;gap:18px;font-size:12px;color:${sub};margin-top:10px}
  .cats b{display:block;color:${fg};font-size:14px}
  </style></head><body>
  <div class="status"><span>9:41</span><span>●●● 87%</span></div>
  <div class="nav">‹ Screen Time<span class="title">iPhone</span></div>
  <div class="seg"><div class="${isWeek ? 'on' : ''}">Week</div><div class="${isWeek ? '' : 'on'}">Day</div></div>
  <div class="card">
    <div class="label">${c.label}</div>
    ${isWeek ? '<div class="label" style="text-transform:none">Daily Average</div>' : ''}
    <div class="total">${c.total}</div>
    <div class="chart">${bars.map((b) => `<div style="height:${Math.max(2, b)}%"></div>`).join('')}</div>
    <div class="cats"><span>Social<b>${fmt(Math.round(total * 0.45))}</b></span><span>Entertainment<b>${fmt(Math.round(total * 0.25))}</b></span><span>Productivity<b>${fmt(Math.round(total * 0.08))}</b></span></div>
    <div style="font-size:13px;color:${sub};margin-top:8px">Updated today at 09:40</div>
  </div>
  <div class="card"><div class="label">Most Used</div>
    ${apps.map(([n, col], i) => `<div class="row"><div class="icon" style="background:${col}"></div><span>${n}</span><span>${fmt(Math.round(total * shares[i]))}</span></div>`).join('')}
  </div>
  <div class="card"><div class="label">Pickups</div><div class="total" style="font-size:26px">${isWeek ? '68' : '74'}</div></div>
  </body></html>`;
}

function otherScreenHtml() {
  return `<!doctype html><html><body style="margin:0;width:390px;font-family:Arial,sans-serif;background:#f2f2f7">
  <div style="padding:14px 28px;font-weight:600">9:41</div>
  <h1 style="margin:10px 16px;font-size:32px">Battery</h1>
  <div style="background:#fff;margin:12px 16px;border-radius:12px;padding:14px">
    <div style="color:#6c6c70;font-size:13px">LAST 24 HOURS</div>
    <div style="font-size:30px;font-weight:700">Screen Active 3h 12m</div>
    <div style="font-size:15px;margin-top:6px">Battery level 87% · Low Power Mode off</div></div>
  <div style="background:#fff;margin:12px 16px;border-radius:12px;padding:14px;font-size:16px">
    Instagram 41% · YouTube 22% · Home &amp; Lock Screen 9%</div></body></html>`;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stfix-'));
const expected = {};
for (const c of cases) {
  const html = c.notScreenTime ? otherScreenHtml() : screenTimeHtml(c);
  const htmlPath = path.join(tmp, c.id + '.html');
  fs.writeFileSync(htmlPath, html);
  const png = path.join(outDir, c.id + '.png');
  execFileSync('chromium', ['--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=3',
    '--window-size=390,844', `--screenshot=${png}`, 'file://' + htmlPath], { stdio: 'ignore' });
  expected[c.id + '.png'] = c.expect;
  console.log('wrote', png);
}
// All synthetic cases are "submitted" on this instant, so Today/Yesterday resolve deterministically.
fs.writeFileSync(path.join(outDir, 'expected.json'), JSON.stringify({ submitted_at: '2026-12-14T09:45:00+02:00', cases: expected }, null, 2));
