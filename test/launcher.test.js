import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureServer, ping } from '../launcher.js';
import { startServer } from '../server/server.js';
import { DEFAULTS } from '../server/config.js';
import { tempDataDir, freePort } from './helpers.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = 'scheduling-and-tables';

async function bootDir() {
  const dataDir = await tempDataDir();
  const port = await freePort();
  await fs.writeFile(path.join(dataDir, 'config.json'), JSON.stringify({ port, startupGraceMs: 5000 }));
  return dataDir;
}

async function killRecordedServer(dataDir) {
  try {
    const record = JSON.parse(await fs.readFile(path.join(dataDir, '.server.json'), 'utf8'));
    process.kill(record.pid);
  } catch { /* nothing was started */ }
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test('reuses a running board server', async () => {
  const dataDir = await tempDataDir();
  const server = await startServer({ dataDir, config: { ...DEFAULTS }, port: 0 });
  try {
    const record = { app: APP, pid: process.pid, port: server.port };
    await fs.writeFile(path.join(dataDir, '.server.json'), JSON.stringify(record));
    const result = await ensureServer({ repoDir: REPO, dataDir });
    assert.deepEqual(result, { url: `http://127.0.0.1:${server.port}/`, started: false });
  } finally {
    await server.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('ignores another app on the recorded port and starts the board', async () => {
  const dataDir = await bootDir();
  const other = http.createServer((req, res) => res.end('{}'));
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  const otherPort = other.address().port;
  try {
    await fs.writeFile(path.join(dataDir, '.server.json'), JSON.stringify({ app: APP, pid: 1, port: otherPort }));
    const result = await ensureServer({ repoDir: REPO, dataDir });
    const newPort = Number(new URL(result.url).port);
    assert.equal(result.started, true);
    assert.notEqual(newPort, otherPort);
    assert.equal(await ping(newPort), true);
  } finally {
    await killRecordedServer(dataDir);
    await new Promise((resolve) => other.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('starts the server when .server.json is missing', async () => {
  const dataDir = await bootDir();
  try {
    const result = await ensureServer({ repoDir: REPO, dataDir });
    const record = JSON.parse(await fs.readFile(path.join(dataDir, '.server.json'), 'utf8'));
    assert.equal(result.started, true);
    assert.equal(await ping(record.port), true);
    assert.equal(isAlive(record.pid), true);
  } finally {
    await killRecordedServer(dataDir);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('ping is false for a closed port within about a second', async () => {
  const port = await freePort();
  const began = Date.now();
  assert.equal(await ping(port), false);
  assert.ok(Date.now() - began < 1500);
});

test('ping is false for a 503 from a matching app', async () => {
  const stub = http.createServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ app: APP, stopping: true }));
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal(await ping(stub.address().port), false);
  } finally {
    await new Promise((resolve) => { stub.close(resolve); stub.closeAllConnections(); });
  }
});
