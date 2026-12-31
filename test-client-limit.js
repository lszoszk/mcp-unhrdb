// Offline test: the paragraph API limits searches per client address, so the
// HTTP server must pass on the address nginx gives it (X-Real-IP). Runs the
// server against a stand-in API with the same rule (120 per address).
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const LIMIT = 120;
const seen = { search: [], uhri: [] };
const perClient = new Map();
const api = http.createServer((req, res) => {
  const ip = req.headers['x-real-ip'];
  const isSearch = req.url.startsWith('/api/search');
  (isSearch ? seen.search : seen.uhri).push(ip);
  const n = (perClient.get(ip) || 0) + 1;
  if (isSearch) perClient.set(ip, n);
  res.writeHead(isSearch && n > LIMIT ? 429 : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ hits: [], total: 0, results: [], records: [] }));
}).listen(0, '127.0.0.1');
await once(api, 'listening');

const base = `http://127.0.0.1:${api.address().port}/api`;
const port = 20000 + Math.floor(Math.random() * 20000);
const server = spawn('node', ['src/http.js'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', MCP_AUTH_TOKEN: '', UNHRDB_API_BASE: base, UHRI_API_BASE: base },
  stdio: ['ignore', 'ignore', 'pipe'],
});
await once(server.stderr, 'data');

async function call(ip, name, args) {
  const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(ip && { 'x-real-ip': ip }) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return JSON.parse((await r.text()).match(/^data: (.*)$/m)[1]).result;
}
const search = (ip) => call(ip, 'search_paragraphs', { query: 'housing' });

try {
  const first = [];
  for (let i = 0; i < LIMIT; i += 20) first.push(...await Promise.all(Array.from({ length: 20 }, () => search('192.0.2.1'))));
  assert.equal(first.filter((r) => r.isError).length, 0, 'the first client gets its 120 searches');
  assert.equal((await search('192.0.2.1')).isError, true, 'the first client is then refused');
  assert.notEqual((await search('192.0.2.2')).isError, true, 'a second client still gets answers');

  await Promise.all(Array.from({ length: 40 }, (_, i) => search(`198.51.100.${i}`)));
  assert.equal(new Set(seen.search.slice(-40)).size, 40, 'parallel requests keep their own address');

  await search('');
  assert.equal(seen.search.at(-1), undefined, 'no address, no header');
  await call('192.0.2.1', 'search_recommendations', { query: 'housing' });
  assert.deepEqual([...new Set(seen.uhri)], [undefined], 'the UHRI+ API, which has no such limit, gets no address');
  console.log('client limit test passed');
} finally {
  server.kill();
  api.close();
}
