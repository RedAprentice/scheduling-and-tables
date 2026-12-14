import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const EXAMPLE = new URL('../data/tasks.example.json', import.meta.url);

/** Makes a temp data dir, seeded from the example file unless example is false. */
export async function tempDataDir({ example = true } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'taskboard-'));
  if (example) await fs.copyFile(EXAMPLE, path.join(dir, 'tasks.json'));
  return dir;
}

/** Sorted backup file names in <dir>/backups. */
export async function listBackups(dir) {
  try {
    const names = await fs.readdir(path.join(dir, 'backups'));
    return names.sort((a, b) => a.replace(/\.json$/, '').localeCompare(b.replace(/\.json$/, '')));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/** Sends one HTTP request to 127.0.0.1:<port>; Host defaults to 127.0.0.1:<port>. */
export function request(port, { method = 'GET', path: urlPath, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(body);
    const allHeaders = { Host: `127.0.0.1:${port}`, ...headers };
    if (payload) allHeaders['Content-Length'] = payload.length;
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: allHeaders, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

/** A port nothing is listening on right now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}
