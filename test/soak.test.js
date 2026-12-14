import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('./fixtures/soak-run.js', import.meta.url));

test('50,000 polls and 2,000 ops grow the heap by under 5 MB', { timeout: 300_000 }, () => {
  const stdout = execFileSync(process.execPath, ['--expose-gc', fixture], { encoding: 'utf8', timeout: 290_000, killSignal: 'SIGKILL' });
  const out = JSON.parse(stdout.trim().split('\n').pop());
  assert.ok(out.heapGrowthBytes < 5 * 1024 * 1024, `grew ${out.heapGrowthBytes}`);
  assert.ok(out.clients <= 100, `clients ${out.clients}`);
  assert.ok(out.backups <= 50, `backups ${out.backups}`);
});
