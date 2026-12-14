import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './server/config.js';
import { createLog } from './server/log.js';

const APP = 'scheduling-and-tables';
const REPO = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when the board server answers /api/ping with 200 (not 503 while stopping). */
export function ping(port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/ping?client=launcher', agent: false, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        try {
          const sameApp = JSON.parse(Buffer.concat(chunks).toString('utf8')).app === APP;
          resolve(res.statusCode === 200 && sameApp);
        } catch { resolve(false); }
      });
      res.on('error', () => resolve(false));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

async function livePort(dataDir) {
  try {
    const record = JSON.parse(await fs.readFile(path.join(dataDir, '.server.json'), 'utf8'));
    return Number.isInteger(record.port) && (await ping(record.port)) ? record.port : null;
  } catch {
    return null;
  }
}

/** Reuses a running board server or spawns one detached; resolves its URL. */
export async function ensureServer({ repoDir, dataDir, timeoutMs = 5000 }) {
  const existing = await livePort(dataDir);
  if (existing !== null) return { url: `http://127.0.0.1:${existing}/`, started: false };
  const script = path.join(repoDir, 'server', 'server.js');
  spawn(process.execPath, [script, '--data', dataDir], {
    detached: true, windowsHide: true, stdio: 'ignore', cwd: repoDir,
  }).unref();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(100);
    const port = await livePort(dataDir);
    if (port !== null) return { url: `http://127.0.0.1:${port}/`, started: true };
  }
  throw new Error('server did not start within 5 s; see logs/server.log');
}

/** Opens the URL in the given browser, or the default one via cmd start. */
export function openPage(url, browserPath) {
  const child = browserPath
    ? spawn(browserPath, [url], { detached: true, stdio: 'ignore' })
    : spawn('cmd.exe', ['/d', '/c', 'start', '""', url], {
      windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: true,
    });
  child.unref();
}

async function main() {
  const dataDir = path.join(REPO, 'data');
  const log = createLog(path.join(REPO, 'logs', 'launcher.log'));
  try {
    const config = loadConfig(dataDir);
    const { url } = await ensureServer({ repoDir: REPO, dataDir });
    openPage(url, config.browser);
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    log.error('launcher failed', err);
    console.error('Press Enter to close.');
    process.stdin.resume();
    process.stdin.once('data', () => process.exit(1));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
