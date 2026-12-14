import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createStore, StoreError } from '../server/store.js';
import { tempDataDir, listBackups } from './helpers.js';

const EXAMPLE_PATH = new URL('../data/tasks.example.json', import.meta.url);

async function withDir(options, fn) {
  const dir = await tempDataDir(options);
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const file = (dir) => path.join(dir, 'tasks.json');
const readFile = (dir) => fs.readFile(file(dir), 'utf8');
const newestBackup = async (dir) => {
  const names = await listBackups(dir);
  return fs.readFile(path.join(dir, 'backups', names.at(-1)), 'utf8');
};
const setTitle = (id, value) => [{ op: 'set', id, field: 'title', value }];

test('init creates an empty file without a backup', async () => {
  await withDir({ example: false }, async (dir) => {
    await createStore({ dataDir: dir }).init();
    assert.equal(await readFile(dir), '{\n  "schemaVersion": 1,\n  "items": []\n}\n');
    assert.deepEqual(await listBackups(dir), []);
  });
});

test('init backs up an existing file once', async () => {
  await withDir({}, async (dir) => {
    const raw = await readFile(dir);
    await createStore({ dataDir: dir }).init();
    const names = await listBackups(dir);
    assert.equal(names.length, 1);
    assert.equal(await newestBackup(dir), raw);
  });
});

test('applyOps writes and backs up the previous content', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    const before = await readFile(dir);
    const backupsBefore = (await listBackups(dir)).length;
    const result = await store.applyOps(setTitle('ex1001', 'Renamed'));
    assert.equal((await listBackups(dir)).length, backupsBefore + 1);
    assert.equal(result.data.items.find(i => i.id === 'ex1001').title, 'Renamed');
    assert.match(await readFile(dir), /"title": "Renamed"/);
    assert.equal(await newestBackup(dir), before);
    await assert.rejects(fs.stat(`${file(dir)}.tmp`), { code: 'ENOENT' });
    assert.equal(result.version, (await store.read()).version);
  });
});

test('an outside edit during a write is merged, not lost', async () => {
  await withDir({}, async (dir) => {
    const attempts = [];
    let armed = false;
    const afterTmpWrite = async (attempt) => {
      if (!armed) return;
      attempts.push(attempt);
      if (attempt !== 1) return;
      const data = JSON.parse(await readFile(dir));
      data.items.find(i => i.id === 'ex1002').notes = 'outside';
      await fs.writeFile(file(dir), JSON.stringify(data, null, 2) + '\n');
    };
    const store = createStore({ dataDir: dir, afterTmpWrite });
    await store.init();
    await store.applyOps(setTitle('ex1001', 'First'));
    const lastKnown = await readFile(dir);
    armed = true;
    await store.applyOps(setTitle('ex1001', 'Renamed'));
    const backups = await Promise.all((await listBackups(dir))
      .map(name => fs.readFile(path.join(dir, 'backups', name), 'utf8')));
    assert.ok(backups.includes(lastKnown), 'last known content was backed up');
    const data = JSON.parse(await readFile(dir));
    assert.equal(data.items.find(i => i.id === 'ex1001').title, 'Renamed');
    assert.equal(data.items.find(i => i.id === 'ex1002').notes, 'outside');
    assert.deepEqual(attempts, [1, 2]);
  });
});

test('an outside write during the backup is retried, not overwritten', async () => {
  await withDir({}, async (dir) => {
    const attempts = [];
    const afterBackup = async (attempt) => {
      attempts.push(attempt);
      if (attempt !== 1) return;
      const data = JSON.parse(await readFile(dir));
      data.items.find(i => i.id === 'ex1002').notes = 'outside during backup';
      await fs.writeFile(file(dir), JSON.stringify(data, null, 2) + '\n');
    };
    const store = createStore({ dataDir: dir, afterBackup });
    await store.init();
    const before = await readFile(dir);
    await store.applyOps(setTitle('ex1001', 'Renamed'));
    const backups = await Promise.all((await listBackups(dir))
      .map(name => fs.readFile(path.join(dir, 'backups', name), 'utf8')));
    const data = JSON.parse(await readFile(dir));
    assert.equal(data.items.find(i => i.id === 'ex1001').title, 'Renamed');
    assert.equal(data.items.find(i => i.id === 'ex1002').notes, 'outside during backup');
    assert.deepEqual(attempts, [1, 2]);
    assert.equal(backups.filter(text => text === before).length, 2, 'init and first attempt, not repeated');
    assert.ok(backups.some(text => text.includes('outside during backup')), 'outside text backed up');
  });
});

test('gives up after 3 changing attempts', async () => {
  await withDir({}, async (dir) => {
    let count = 0;
    const afterTmpWrite = async () => {
      count += 1;
      await fs.appendFile(file(dir), ' '.repeat(count));
    };
    const store = createStore({ dataDir: dir, afterTmpWrite });
    await store.init();
    await assert.rejects(store.applyOps(setTitle('ex1001', 'Renamed')), (err) => {
      assert.ok(err instanceof StoreError);
      assert.equal(err.status, 409);
      assert.equal(err.message, 'tasks.json kept changing; try again');
      return true;
    });
    assert.equal(count, 3);
    await assert.rejects(fs.stat(`${file(dir)}.tmp`), { code: 'ENOENT' });
  });
});

test('an outside change backs up the last known content', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    const oldRaw = await readFile(dir);
    const backupsBefore = (await listBackups(dir)).length;
    const v1 = await store.version();
    const data = JSON.parse(oldRaw);
    data.items[0].notes = 'edited outside, longer text';
    await fs.writeFile(file(dir), JSON.stringify(data, null, 2) + '\n');
    const v2 = await store.version();
    assert.notEqual(v2, v1);
    assert.equal((await listBackups(dir)).length, backupsBefore + 1);
    assert.equal(await newestBackup(dir), oldRaw);
    assert.equal(await store.version(), v2);
  });
});

test('invalid JSON blocks writes and leaves the file alone', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    await fs.writeFile(file(dir), 'not json');
    const result = await store.read();
    assert.match(result.error, /^tasks\.json is not valid JSON/);
    await assert.rejects(store.applyOps(setTitle('ex1001', 'x')), (err) => {
      assert.equal(err.status, 409);
      assert.equal(err.message, result.error);
      return true;
    });
    assert.equal(await readFile(dir), 'not json');
  });
});

test('empty and missing file report errors and recover', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    await fs.writeFile(file(dir), '');
    assert.match((await store.read()).error, /^tasks\.json is not valid JSON/);
    await fs.rm(file(dir));
    assert.equal(await store.version(), 'missing');
    assert.equal((await store.read()).error, 'tasks.json not found');
    await assert.rejects(store.applyOps(setTitle('ex1001', 'x')), (err) => {
      assert.equal(err.status, 409);
      assert.equal(err.message, 'tasks.json not found');
      return true;
    });
    await fs.copyFile(EXAMPLE_PATH, file(dir));
    const back = await store.read();
    assert.ok(back.data);
    assert.equal(back.error, undefined);
  });
});

test('schema-breaking content survives a write; defaults and ids are added', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    const data = JSON.parse(await readFile(dir));
    data.items.push({ title: 'x', status: 'wip', color: 'red' });
    await fs.writeFile(file(dir), JSON.stringify(data, null, 2) + '\n');
    await store.applyOps(setTitle('ex1001', 'Renamed'));
    const written = JSON.parse(await readFile(dir));
    const odd = written.items.find(i => i.title === 'x');
    assert.equal(odd.color, 'red');
    assert.equal(odd.status, 'wip');
    assert.equal(odd.focus, 'none');
    assert.match(odd.id, /^[a-z0-9]{6}$/);
  });
});

test('reads BOM and CRLF, writes neither', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    const example = await fs.readFile(EXAMPLE_PATH, 'utf8');
    await fs.writeFile(file(dir), '\uFEFF' + example.replace(/\n/g, '\r\n'));
    const result = await store.read();
    assert.ok(result.data);
    assert.equal(result.data.items.length, JSON.parse(example).items.length);
    await store.applyOps(setTitle('ex1001', 'Renamed'));
    const text = await readFile(dir);
    assert.ok(!text.startsWith('\uFEFF'));
    assert.ok(!text.includes('\r'));
  });
});

test('backups are capped at backupKeep', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir, backupKeep: 5 });
    await store.init();
    for (let i = 0; i < 8; i++) await store.applyOps(setTitle('ex1001', `Title ${i}`));
    const names = await listBackups(dir);
    assert.equal(names.length, 5);
    // The newest backup holds the content before the last write (Title 6).
    assert.match(await newestBackup(dir), /"title": "Title 6"/);
    const oldest = await fs.readFile(path.join(dir, 'backups', names[0]), 'utf8');
    assert.match(oldest, /"title": "Title 2"/);
  });
});

test('rename is retried when Windows reports the file busy', async () => {
  await withDir({}, async (dir) => {
    let calls = 0;
    const rename = async (from, to) => {
      calls += 1;
      if (calls <= 2) throw Object.assign(new Error('busy'), { code: 'EPERM' });
      return fs.rename(from, to);
    };
    const store = createStore({ dataDir: dir, rename });
    await store.init();
    await store.applyOps(setTitle('ex1001', 'Renamed'));
    assert.equal(calls, 3);
    assert.match(await readFile(dir), /"title": "Renamed"/);
  });
});

test('concurrent operations are applied one at a time', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    const ops = Array.from({ length: 20 }, (_, i) => (
      store.applyOps([{ op: 'set', id: 'ex1001', field: 'notes', value: String(i) }])));
    await Promise.all(ops);
    const data = JSON.parse(await readFile(dir));
    assert.equal(data.items.find(i => i.id === 'ex1001').notes, '19');
  });
});

test('a failed operation does not break the queue or leave a tmp file', async () => {
  await withDir({}, async (dir) => {
    const store = createStore({ dataDir: dir });
    await store.init();
    await assert.rejects(store.applyOps(setTitle('nope', 'x')), { status: 400 });
    await store.applyOps(setTitle('ex1001', 'Renamed'));
    await assert.rejects(fs.stat(`${file(dir)}.tmp`), { code: 'ENOENT' });
  });
});
