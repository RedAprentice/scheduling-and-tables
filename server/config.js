import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject } from '../public/js/model.js';

export const DEFAULTS = Object.freeze({
  port: 47821, portTries: 10, pollMs: 2000, heartbeatMs: 60000, byeGraceMs: 5000,
  startupGraceMs: 120000, tickMs: 5000, staleDays: 7, backupKeep: 50, maxClients: 100,
  browser: null,
});

const typeName = (key) => (key === 'browser' ? 'string or null' : typeof DEFAULTS[key]);

function hasDefaultType(key, value) {
  if (key === 'browser') return value === null || typeof value === 'string';
  return typeof value === typeof DEFAULTS[key];
}

/** Reads <dataDir>/config.json over DEFAULTS, then applies overrides. */
export function loadConfig(dataDir, overrides = {}) {
  const warnings = [];
  const config = { ...DEFAULTS };
  let text = null;
  try {
    text = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (text !== null) {
    let parsed;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (err) {
      throw new Error(`config.json is not valid JSON: ${err.message}`);
    }
    if (!isPlainObject(parsed)) throw new Error('config.json is not valid JSON: expected an object');
    for (const [key, value] of Object.entries(parsed)) {
      if (!Object.hasOwn(DEFAULTS, key)) warnings.push(`unknown config key "${key}"`);
      else if (!hasDefaultType(key, value)) warnings.push(`config key "${key}" must be a ${typeName(key)}`);
      else config[key] = value;
    }
  }
  return Object.freeze({ ...config, ...overrides, warnings });
}
