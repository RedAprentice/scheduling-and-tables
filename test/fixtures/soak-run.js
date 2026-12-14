// Soak run: polls and ops against a live server; prints heap growth as one JSON line.
import http from 'node:http';
import fs from 'node:fs/promises';
import { startServer } from '../../server/server.js';
import { DEFAULTS } from '../../server/config.js';
import { nullLog } from '../../server/log.js';
import { tempDataDir, listBackups } from '../helpers.js';

const POLLS = 50_000;
const OPS = 2_000;
const IN_FLIGHT = 50;
const OPS_EVERY = POLLS / OPS;

const dir = await tempDataDir();
const server = await startServer({ dataDir: dir, config: { ...DEFAULTS }, log: nullLog, port: 0 });
const agent = new http.Agent({ keepAlive: true, maxSockets: IN_FLIGHT });

function call(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const headers = { Host: `127.0.0.1:${server.port}` };
    const payload = body === undefined ? null : Buffer.from(body);
    if (payload) Object.assign(headers, { 'Content-Length': payload.length, 'Content-Type': 'application/json', 'X-Board': '1' });
    const req = http.request({ host: '127.0.0.1', port: server.port, method, path: urlPath, headers, agent }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function check(promise) {
  const res = await promise;
  if (res.status !== 200) throw new Error(`unexpected status ${res.status}: ${res.text}`);
  return res;
}

let itemId;
const setNotes = (n) => check(call('POST', '/api/ops', JSON.stringify({
  ops: [{ op: 'set', id: itemId, field: 'notes', value: n % 2 ? 'b' : 'a' }],
})));
const poll = (name) => check(call('GET', `/api/version?client=${name}`));

/** Runs task(i) for i in [0, count) with at most IN_FLIGHT running at once. */
async function pool(count, task) {
  let next = 0;
  const worker = async () => {
    while (next < count) await task(next++);
  };
  await Promise.all(Array.from({ length: IN_FLIGHT }, worker));
}

const settle = () => { global.gc(); global.gc(); };

try {
  itemId = JSON.parse((await check(call('GET', '/api/tasks'))).text).data.items[0].id;
  for (let i = 0; i < 1000; i++) await poll(`warm${i % 20}`);
  for (let i = 0; i < 100; i++) await setNotes(i);
  settle();
  const before = process.memoryUsage().heapUsed;

  await pool(POLLS, async (i) => {
    await poll(`c${i}`);
    if (i % OPS_EVERY === 0) await setNotes(i / OPS_EVERY);
  });
  settle();
  const after = process.memoryUsage().heapUsed;

  const backups = (await listBackups(dir)).length;
  console.log(JSON.stringify({ heapGrowthBytes: after - before, clients: server.lifecycle.size(), backups }));
} finally {
  agent.destroy();
  await server.close();
  await fs.rm(dir, { recursive: true, force: true });
}
