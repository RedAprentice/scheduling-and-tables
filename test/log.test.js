import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLog, nullLog } from '../server/log.js';

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-log-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

test('writes timestamped lines', () => {
  const file = path.join(dir, 'sub', 'server.log');
  const log = createLog(file);
  log.info('hello');
  log.error('bad', new Error('boom'));
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^\d{4}-\d\d-\d\dT[\d:.]+Z INFO hello$/m);
  assert.match(text, /^\d{4}-\d\d-\d\dT[\d:.]+Z ERROR bad: Error: boom/m);
});

test('rotates at maxBytes and keeps 3 files', () => {
  const file = path.join(dir, 'server.log');
  const log = createLog(file, { maxBytes: 200, keep: 3 });
  for (let i = 0; i < 50; i++) log.info(`line number ${i} padding`);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['server.log', 'server.log.1', 'server.log.2']);
  for (const f of fs.readdirSync(dir)) assert.ok(fs.statSync(path.join(dir, f)).size <= 200);
  assert.match(fs.readFileSync(file, 'utf8'), /line number 49 padding/);
});

test('never throws on IO errors, and nullLog is silent', () => {
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, 'x');
  const log = createLog(path.join(blocker, 'server.log'));
  assert.doesNotThrow(() => log.info('x'));
  assert.doesNotThrow(() => log.error('x', new Error('y')));
  assert.doesNotThrow(() => { nullLog.info('a'); nullLog.error('b'); });
});
