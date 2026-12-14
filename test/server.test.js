import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { startServer, listenOnFirstFreePort } from '../server/server.js';
import { DEFAULTS } from '../server/config.js';
import { nullLog } from '../server/log.js';
import { tempDataDir, request, freePort, listBackups } from './helpers.js';

const JSON_HEADERS = { 'X-Board': '1', 'Content-Type': 'application/json' };

async function withServer(overrides, fn, onIdle) {
  const dataDir = await tempDataDir();
  const server = await startServer({ dataDir, config: { ...DEFAULTS, ...overrides }, port: 0, onIdle });
  try {
    await fn(server, dataDir);
  } finally {
    await server.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('ping identifies the app', async () => {
  await withServer({}, async ({ port }) => {
    const res = await request(port, { path: '/api/ping' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { app: 'scheduling-and-tables', pid: process.pid, port });
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });
});

test('version is a heartbeat', async () => {
  await withServer({}, async ({ port, lifecycle }) => {
    const res = await request(port, { path: '/api/version?client=a' });
    assert.equal(typeof res.json.version, 'string');
    assert.equal(lifecycle.size(), 1);
  });
});

test('tasks returns the file data', async () => {
  await withServer({}, async ({ port }) => {
    const res = await request(port, { path: '/api/tasks' });
    assert.equal(res.json.data.items.length, 4);
  });
});

test('config exposes poll interval and stale days', async () => {
  await withServer({}, async ({ port }) => {
    const res = await request(port, { path: '/api/config' });
    assert.deepEqual(res.json, { pollMs: 2000, staleDays: 7 });
  });
});

test('foreign Host header is refused', async () => {
  await withServer({}, async ({ port }) => {
    const bad = await request(port, { path: '/api/ping', headers: { Host: `evil.test:${port}` } });
    assert.equal(bad.status, 403);
    assert.deepEqual(bad.json, { error: 'forbidden host' });
    const good = await request(port, { path: '/api/ping', headers: { Host: `localhost:${port}` } });
    assert.equal(good.status, 200);
  });
});

test('ops require X-Board and JSON content type', async () => {
  await withServer({}, async ({ port }) => {
    const body = JSON.stringify({ ops: [] });
    const noHeader = await request(port, {
      method: 'POST', path: '/api/ops', headers: { 'Content-Type': 'application/json' }, body,
    });
    assert.equal(noHeader.status, 403);
    assert.deepEqual(noHeader.json, { error: 'missing X-Board header' });
    const text = await request(port, {
      method: 'POST', path: '/api/ops', headers: { 'X-Board': '1', 'Content-Type': 'text/plain' }, body,
    });
    assert.equal(text.status, 415);
  });
});

test('ops apply valid changes and reject invalid ones', async () => {
  await withServer({}, async ({ port }, dataDir) => {
    const first = (await request(port, { path: '/api/tasks' })).json.data.items[0];
    const ok = await request(port, {
      method: 'POST', path: '/api/ops', headers: JSON_HEADERS,
      body: JSON.stringify({ ops: [{ op: 'set', id: first.id, field: 'title', value: 'Changed title' }] }),
    });
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.json.version, 'string');
    assert.ok(Array.isArray(ok.json.added));
    const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'tasks.json'), 'utf8'));
    assert.equal(onDisk.items.find((item) => item.id === first.id).title, 'Changed title');

    const bad = await request(port, {
      method: 'POST', path: '/api/ops', headers: JSON_HEADERS,
      body: JSON.stringify({ ops: [{ op: 'set', id: first.id, field: 'color', value: 'red' }] }),
    });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.json, { error: 'unknown field "color"' });

    const garbage = await request(port, {
      method: 'POST', path: '/api/ops', headers: JSON_HEADERS, body: '{nope',
    });
    assert.equal(garbage.status, 400);
    assert.deepEqual(garbage.json, { error: 'request body is not valid JSON' });
  });
});

test('oversized ops body is refused', async () => {
  await withServer({}, async ({ port }) => {
    const res = await request(port, {
      method: 'POST', path: '/api/ops', headers: JSON_HEADERS, body: 'x'.repeat(Math.floor(1.1 * 1024 * 1024)),
    });
    assert.equal(res.status, 413);
  });
});

test('static files cannot escape public/', async () => {
  await withServer({}, async ({ port }) => {
    assert.equal((await request(port, { path: '/..%2f..%2fpackage.json' })).status, 404);
    assert.equal((await request(port, { path: '/%2e%2e/package.json' })).status, 404);
    assert.equal((await request(port, { path: '/..%2fserver%2fserver.js' })).status, 404);
    assert.equal((await request(port, { path: '/..%5cserver%5cserver.js' })).status, 404);
    assert.equal((await request(port, { path: '/..\\server\\server.js' })).status, 404);
    assert.equal((await request(port, { path: '/%E0%A4%A' })).status, 400);
    const js = await request(port, { path: '/js/model.js' });
    assert.equal(js.status, 200);
    assert.ok(js.headers['content-type'].startsWith('text/javascript'));
    assert.equal((await request(port, { method: 'POST', path: '/js/model.js' })).status, 405);
    assert.equal((await request(port, { path: '/api/nope' })).status, 404);
  });
});

test('invalid JSON file gives an error and blocks ops', async () => {
  await withServer({}, async ({ port }, dataDir) => {
    await fs.writeFile(path.join(dataDir, 'tasks.json'), 'not json');
    const tasks = await request(port, { path: '/api/tasks' });
    assert.ok(tasks.json.error.startsWith('tasks.json is not valid JSON'));
    const ops = await request(port, {
      method: 'POST', path: '/api/ops', headers: JSON_HEADERS, body: JSON.stringify({ ops: [] }),
    });
    assert.equal(ops.status, 409);
  });
});

test('bye needs no headers', async () => {
  await withServer({}, async ({ port }) => {
    const res = await request(port, { method: 'POST', path: '/api/bye?client=a' });
    assert.equal(res.status, 204);
  });
});

test('no CORS headers are ever sent', async () => {
  await withServer({}, async ({ port }) => {
    const paths = ['/api/ping', '/api/tasks', '/api/config', '/js/model.js', '/api/nope', '/%E0%A4%A'];
    for (const p of paths) {
      const res = await request(port, { path: p, headers: { Origin: 'http://evil.test' } });
      const corsKeys = Object.keys(res.headers).filter((key) => key.startsWith('access-control-'));
      assert.deepEqual(corsKeys, [], p);
    }
    const bad = await request(port, { path: '/api/ping', headers: { Host: 'evil.test' } });
    assert.equal(bad.headers['access-control-allow-origin'], undefined);
  });
});

test('server reports idle when no page polls, and not while one does', async () => {
  let idleCalls = 0;
  const overrides = { heartbeatMs: 300, byeGraceMs: 100, startupGraceMs: 300, tickMs: 50 };
  await withServer(overrides, async ({ port }) => {
    for (let i = 0; i < 10; i++) {
      await request(port, { path: '/api/version?client=a' });
      await sleep(100);
    }
    assert.equal(idleCalls, 0);
    await sleep(600);
    assert.equal(idleCalls, 1);
  }, () => { idleCalls += 1; });
});

test('NUL byte in a static path is a 404, not a server error', async () => {
  await withServer({}, async ({ port }) => {
    assert.equal((await request(port, { path: '/x%00.js' })).status, 404);
  });
});

test('a launch that skips busy ports takes exactly one start backup', async () => {
  const dataDir = await tempDataDir();
  const busy = net.createServer();
  const base = await freePort();
  await new Promise((resolve) => busy.listen(base, '127.0.0.1', resolve));
  const config = { ...DEFAULTS, port: base, portTries: 3 };
  const server = await listenOnFirstFreePort({ dataDir, config, log: nullLog, onIdle: () => {} });
  try {
    assert.equal(server.port, base + 1);
    assert.equal((await listBackups(dataDir)).length, 1);
  } finally {
    await server.close();
    await new Promise((resolve) => busy.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('a launcher ping keeps the server alive for the heartbeat window after bye', async () => {
  let idleCalls = 0;
  const overrides = { heartbeatMs: 600, byeGraceMs: 20, startupGraceMs: 0, tickMs: 20 };
  await withServer(overrides, async ({ port }) => {
    await request(port, { path: '/api/version?client=page' });
    await request(port, { method: 'POST', path: '/api/bye?client=page' });
    await request(port, { path: '/api/ping?client=launcher' });
    await sleep(250);
    assert.equal(idleCalls, 0);
  }, () => { idleCalls += 1; });
});

test('a ping without a client name is not a heartbeat', async () => {
  await withServer({}, async ({ port, lifecycle }) => {
    await request(port, { path: '/api/ping' });
    assert.equal(lifecycle.size(), 0);
    await request(port, { path: '/api/ping?client=launcher' });
    assert.equal(lifecycle.has('launcher'), true);
  });
});

test('every response forbids framing', async () => {
  await withServer({}, async ({ port }) => {
    for (const urlPath of ['/', '/api/ping']) {
      const res = await request(port, { path: urlPath });
      assert.equal(res.headers['x-frame-options'], 'DENY', urlPath);
      assert.equal(res.headers['content-security-policy'], "frame-ancestors 'none'", urlPath);
    }
    const empty = await request(port, { method: 'POST', path: '/api/bye' });
    assert.equal(empty.headers['x-frame-options'], 'DENY');
  });
});

test('ping answers 503 once shutdown has started', async () => {
  let idleCalls = 0;
  const overrides = { tickMs: 10, startupGraceMs: 30, heartbeatMs: 1000 };
  await withServer(overrides, async ({ port, lifecycle }) => {
    const before = await request(port, { path: '/api/ping' });
    assert.equal(before.status, 200);
    for (let i = 0; i < 200 && !lifecycle.stopping(); i++) await sleep(10);
    assert.equal(idleCalls, 1);
    const after = await request(port, { path: '/api/ping' });
    assert.equal(after.status, 503);
    assert.deepEqual(after.json, { app: 'scheduling-and-tables', stopping: true });
  }, () => { idleCalls += 1; });
});
