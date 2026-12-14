import { test, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, DEFAULTS } from '../server/config.js';

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-config-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const writeConfig = (text) => fs.writeFileSync(path.join(dir, 'config.json'), text);

test('defaults when there is no config.json', () => {
  const c = loadConfig(dir);
  assert.equal(c.port, 47821);
  assert.equal(c.pollMs, 2000);
  assert.equal(c.heartbeatMs, 60000);
  assert.equal(c.browser, null);
  assert.deepEqual(c.warnings, []);
  assert.ok(Object.isFrozen(c));
  assert.ok(Object.isFrozen(DEFAULTS));
});

test('config.json overrides known keys and warns on the rest', () => {
  writeConfig('{"port": 48000, "colour": "x", "pollMs": "fast"}');
  const c = loadConfig(dir);
  assert.equal(c.port, 48000);
  assert.equal(c.pollMs, 2000);
  assert.deepEqual(c.warnings, ['unknown config key "colour"', 'config key "pollMs" must be a number']);
});

test('browser accepts a string or null, and warns on other types', () => {
  writeConfig('{"browser": "C:/x/firefox.exe"}');
  assert.equal(loadConfig(dir).browser, 'C:/x/firefox.exe');
  writeConfig('{"browser": 5}');
  const c = loadConfig(dir);
  assert.equal(c.browser, null);
  assert.deepEqual(c.warnings, ['config key "browser" must be a string or null']);
});

test('BOM is stripped', () => {
  writeConfig('\uFEFF{"port": 48001}');
  assert.equal(loadConfig(dir).port, 48001);
});

test('invalid config.json throws', () => {
  writeConfig('{nope');
  assert.throws(() => loadConfig(dir), /config.json is not valid JSON: /);
});

test('overrides win over config.json', () => {
  writeConfig('{"port": 48000}');
  assert.equal(loadConfig(dir, { port: 0 }).port, 0);
  assert.equal(loadConfig(dir, { heartbeatMs: 50 }).heartbeatMs, 50);
});
