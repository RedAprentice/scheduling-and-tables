import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore, StoreError } from './store.js';
import { createLifecycle } from './lifecycle.js';
import { loadConfig } from './config.js';
import { createLog, nullLog } from './log.js';

const APP = 'scheduling-and-tables';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY = 1024 * 1024;
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

const sendJson = (res, status, value) => send(res, status, JSON.stringify(value));
const sendError = (res, status, message) => sendJson(res, status, { error: message });

function sendEmpty(res, status) {
  res.writeHead(status, SECURITY_HEADERS);
  res.end();
}

/** Collects the body; resolves null when it exceeds MAX_BODY (rest is discarded). */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () => resolve(size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Starts the board server on 127.0.0.1; port 0 picks a free one. */
export async function startServer({
  dataDir, config, publicDir = path.join(ROOT, 'public'), log = nullLog,
  port = config.port, onIdle = () => {},
}) {
  const store = createStore({ dataDir, backupKeep: config.backupKeep, log });
  const lifecycle = createLifecycle({
    heartbeatMs: config.heartbeatMs,
    byeGraceMs: config.byeGraceMs,
    startupGraceMs: config.startupGraceMs,
    tickMs: config.tickMs,
    maxClients: config.maxClients,
    onIdle,
  });
  const root = path.resolve(publicDir);
  let boundPort = port;
  let ready = Promise.resolve();

  async function handleOps(req, res) {
    if (req.headers['x-board'] !== '1') return sendError(res, 403, 'missing X-Board header');
    const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return sendError(res, 415, 'content type must be application/json');
    const text = await readBody(req);
    if (text === null) return sendError(res, 413, 'request body too large');
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return sendError(res, 400, 'request body is not valid JSON');
    }
    try {
      return sendJson(res, 200, await store.applyOps(body?.ops));
    } catch (err) {
      if (err instanceof StoreError) return sendError(res, err.status, err.message);
      log.error('POST /api/ops failed', err);
      return sendError(res, 500, 'internal error');
    }
  }

  async function handleApi(req, res, url) {
    const route = `${req.method} ${url.pathname}`;
    const client = url.searchParams.get('client');
    if (route === 'GET /api/ping') {
      if (lifecycle.stopping()) return sendJson(res, 503, { app: APP, stopping: true });
      if (client === 'launcher') lifecycle.seen(client);
      return sendJson(res, 200, { app: APP, pid: process.pid, port: boundPort });
    }
    if (route === 'GET /api/version') {
      if (client) lifecycle.seen(client);
      return sendJson(res, 200, { version: await store.version() });
    }
    if (route === 'GET /api/tasks') return sendJson(res, 200, await store.read());
    if (route === 'GET /api/config') return sendJson(res, 200, { pollMs: config.pollMs, staleDays: config.staleDays });
    if (route === 'POST /api/ops') return handleOps(req, res);
    if (route === 'POST /api/bye') {
      if (client) lifecycle.bye(client);
      return sendEmpty(res, 204);
    }
    return sendError(res, 404, 'not found');
  }

  async function handleStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method not allowed');
    let relative;
    try {
      relative = decodeURIComponent(url.pathname);
    } catch {
      return sendError(res, 400, 'bad request path');
    }
    if (relative.includes('\0')) return sendError(res, 404, 'not found');
    if (relative === '/') relative = '/index.html';
    const resolved = path.resolve(root, `.${relative}`);
    if (!resolved.startsWith(root + path.sep)) return sendError(res, 404, 'not found');
    const type = TYPES[path.extname(resolved).toLowerCase()];
    if (!type) return sendError(res, 404, 'not found');
    let content;
    try {
      content = await fs.readFile(resolved);
    } catch (err) {
      const notAFile = ['ENOENT', 'EISDIR', 'ENOTDIR', 'ERR_INVALID_ARG_VALUE'].includes(err.code);
      if (notAFile) return sendError(res, 404, 'not found');
      throw err;
    }
    return send(res, 200, req.method === 'HEAD' ? '' : content, type);
  }

  async function handle(req, res) {
    await ready;
    const host = req.headers.host;
    const allowedHost = host === `127.0.0.1:${boundPort}` || host === `localhost:${boundPort}`;
    if (!allowedHost) return sendError(res, 403, 'forbidden host');
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
    return handleStatic(req, res, url);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      log.error(`${req.method} ${req.url} failed`, err);
      if (res.headersSent) res.destroy();
      else sendError(res, 500, 'internal error');
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  boundPort = server.address().port;
  ready = store.init();
  try {
    await ready;
  } catch (err) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    throw err;
  }
  lifecycle.start();

  return {
    port: boundPort,
    store,
    lifecycle,
    async close() {
      lifecycle.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Tries config.port upward; the store is initialised only after a port binds. */
export async function listenOnFirstFreePort({ dataDir, config, log, onIdle }) {
  for (let i = 0; i < config.portTries; i++) {
    try {
      return await startServer({ dataDir, config, log, port: config.port + i, onIdle });
    } catch (err) {
      const lastTry = i === config.portTries - 1;
      if (err.code !== 'EADDRINUSE' || lastTry) throw err;
    }
  }
  throw new Error('no port tried');
}

async function removeRecordIfOurs(recordFile) {
  try {
    const record = JSON.parse(await fs.readFile(recordFile, 'utf8'));
    if (record.pid === process.pid) await fs.rm(recordFile, { force: true });
  } catch { /* no record, or not readable: leave it */ }
}

async function main() {
  const dataFlag = process.argv.indexOf('--data');
  const dataDir = path.resolve(dataFlag > 0 ? process.argv[dataFlag + 1] : path.join(ROOT, 'data'));
  const log = createLog(path.join(ROOT, 'logs', 'server.log'));
  process.on('uncaughtException', (err) => {
    log.error('uncaught error', err);
    process.exit(1);
  });
  process.on('unhandledRejection', (err) => {
    log.error('unhandled rejection', err);
    process.exit(1);
  });
  const config = loadConfig(dataDir);
  for (const warning of config.warnings) log.info(`config: ${warning}`);
  const recordFile = path.join(dataDir, '.server.json');
  let running = null;
  const onIdle = async () => {
    log.info('no clients; exiting');
    await removeRecordIfOurs(recordFile);
    await running?.close();
    process.exit(0);
  };
  running = await listenOnFirstFreePort({ dataDir, config, log, onIdle });
  const record = { app: APP, pid: process.pid, port: running.port, started: new Date().toISOString() };
  await fs.writeFile(recordFile, JSON.stringify(record));
  log.info(`listening on 127.0.0.1:${running.port}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    createLog(path.join(ROOT, 'logs', 'server.log')).error('server failed to start', err);
    process.exit(1);
  });
}
