import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SCHEMA_VERSION, normalize, serialize, assignMissingIds, validateOps, applyOps, newId,
} from '../public/js/model.js';
import { nullLog } from './log.js';

const MAX_ATTEMPTS = 3;
const RENAME_TRIES = 10;
const RENAME_DELAY_MS = 50;
const BUSY_CODES = ['EPERM', 'EBUSY', 'EACCES'];
const NOT_FOUND = 'tasks.json not found';

export class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'StoreError';
    this.status = status;
  }
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const versionOf = (st) => `${st.mtimeMs}-${st.size}`;
const backupKey = (name) => name.replace(/\.json$/, '');

/** Text and version from one handle, or null when the file is missing. */
async function readFileAndVersion(file) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const st = await handle.stat();
    const raw = await handle.readFile('utf8');
    return { raw, version: versionOf(st), mtimeMs: st.mtimeMs };
  } finally {
    await handle.close();
  }
}

function parseFile({ raw, mtimeMs }) {
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    return { error: `tasks.json is not valid JSON: ${err.message}` };
  }
  try {
    return { data: normalize(parsed, new Date(mtimeMs).toISOString()) };
  } catch (err) {
    return { error: err.message };
  }
}

/** File-backed task store: atomic writes, backups, merge-on-conflict. */
export function createStore({
  dataDir, backupKeep = 50, log = nullLog, now = () => new Date(),
  rename = fs.rename, afterTmpWrite = async () => {}, afterBackup = async () => {},
}) {
  const file = path.join(dataDir, 'tasks.json');
  const tmpFile = `${file}.tmp`;
  const backupDir = path.join(dataDir, 'backups');
  let known = null; // {version, raw} as last seen
  let queue = Promise.resolve();

  async function pruneBackups() {
    const names = (await fs.readdir(backupDir))
      .filter(name => /^tasks-.*\.json$/.test(name))
      .sort((a, b) => backupKey(a).localeCompare(backupKey(b)));
    for (const name of names.slice(0, Math.max(0, names.length - backupKeep))) {
      await fs.rm(path.join(backupDir, name), { force: true });
    }
  }

  async function backup(raw) {
    await fs.mkdir(backupDir, { recursive: true });
    const stamp = now().toISOString().replace(/:/g, '');
    for (let n = 0; ; n++) {
      const name = `tasks-${stamp}${n === 0 ? '' : `-${n}`}.json`;
      try {
        await fs.writeFile(path.join(backupDir, name), raw, { flag: 'wx' });
        break;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
    await pruneBackups();
  }

  async function read() {
    const found = await readFileAndVersion(file);
    if (found === null) {
      known = { version: 'missing', raw: null };
      return { version: 'missing', error: NOT_FOUND };
    }
    known = { version: found.version, raw: found.raw };
    const parsed = parseFile(found);
    return { version: found.version, ...parsed };
  }

  async function init() {
    await fs.mkdir(backupDir, { recursive: true });
    const found = await readFileAndVersion(file);
    if (found === null) {
      await fs.writeFile(file, serialize({ schemaVersion: SCHEMA_VERSION, items: [] }));
    } else {
      await backup(found.raw);
    }
    await read();
  }

  async function version() {
    let current = 'missing';
    try {
      current = versionOf(await fs.stat(file));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (known !== null && known.version === current) return current;
    if (known?.raw != null) {
      await backup(known.raw);
      log.info('tasks.json changed outside the page; backed up the last known content');
    }
    return (await read()).version;
  }

  async function renameWithRetry() {
    for (let i = 1; ; i++) {
      try {
        await rename(tmpFile, file);
        return;
      } catch (err) {
        const retryable = BUSY_CODES.includes(err.code) && i < RENAME_TRIES;
        if (!retryable) throw err;
        await sleep(RENAME_DELAY_MS);
      }
    }
  }

  async function attemptWrite(ops, attempt, saved) {
    const found = await readFileAndVersion(file);
    if (found === null) throw new StoreError(409, NOT_FOUND);
    const hasKnownText = known?.raw != null;
    const changedOutside = hasKnownText && known.version !== found.version;
    if (changedOutside) {
      if (!saved.has(known.raw)) await backup(known.raw);
      saved.add(known.raw);
      log.info('tasks.json changed outside the page; backed up the last known content');
      known = { version: found.version, raw: found.raw };
    }
    const parsed = parseFile(found);
    if (parsed.error) throw new StoreError(409, parsed.error);
    const invalid = validateOps(parsed.data, ops);
    if (invalid) throw new StoreError(400, invalid);
    const applied = applyOps(parsed.data, ops, { now: now().toISOString(), makeId: newId });
    const data = assignMissingIds(applied.data);
    await fs.writeFile(tmpFile, serialize(data));
    const newVersion = versionOf(await fs.stat(tmpFile));
    await afterTmpWrite(attempt);
    if (!saved.has(found.raw)) await backup(found.raw);
    saved.add(found.raw);
    await afterBackup(attempt);
    let current = 'missing';
    try {
      current = versionOf(await fs.stat(file));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (current !== found.version) return null;
    await renameWithRetry();
    known = { version: newVersion, raw: serialize(data) };
    return { version: newVersion, data, added: applied.added };
  }

  async function doApply(ops) {
    const saved = new Set(); // texts already backed up by this call
    try {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const result = await attemptWrite(ops, attempt, saved);
        if (result) return result;
      }
      throw new StoreError(409, 'tasks.json kept changing; try again');
    } catch (err) {
      if (!(err instanceof StoreError)) log.error('applyOps failed', err);
      throw err;
    } finally {
      await fs.rm(tmpFile, { force: true });
    }
  }

  function enqueueApply(ops) {
    const result = queue.then(() => doApply(ops));
    queue = result.catch(() => {});
    return result;
  }

  return { init, version, read, applyOps: enqueueApply };
}
