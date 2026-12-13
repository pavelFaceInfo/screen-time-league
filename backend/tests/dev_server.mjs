// Local stand-in for the deployed web app: runs the real Code.gs doGet/doPost over HTTP,
// with an in-memory sheet seeded with demo data. For trying the ranking app without Google.
//   node backend/tests/dev_server.mjs [port]     → http://localhost:8787  (token: dev)
import http from 'node:http';
import { createGas } from './gas_mocks.mjs';

const port = Number(process.argv[2] || 8787);
const g = createGas({ props: { API_TOKEN: 'dev' } });
const players = { Ana: 190, Bogdan: 320, Cristi: 250, Dana: 140, 'eve@gmail.com': 275 };
const rows = [];
const today = new Date();
for (let i = 0; i < 45; i++) {
  const d = new Date(today.getTime() - i * 864e5).toISOString().slice(0, 10);
  for (const [p, base] of Object.entries(players)) {
    if ((p === 'Dana' && i % 3 === 0) || (p === 'eve@gmail.com' && i > 10)) continue; // gaps
    rows.push({ date: d, player: p, minutes: Math.max(10, Math.round(base + 80 * Math.sin(i * 1.7 + base))),
      source: p.includes('@') ? 'ios-form' : 'android', device: 'demo' });
  }
}
g.ctx.upsertDaily_(rows);

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (out) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(out.text);
  };
  if (req.method === 'GET') return send(g.ctx.doGet({ parameter: Object.fromEntries(url.searchParams) }));
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => send(g.ctx.doPost({ postData: { contents: body } })));
}).listen(port, () => console.log(`dev server on http://localhost:${port} (token "dev"), ${rows.length} demo rows`));
