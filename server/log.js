import fs from 'node:fs';
import path from 'node:path';

export const nullLog = { info() {}, error() {} };

function rotate(file, keep) {
  fs.rmSync(`${file}.${keep - 1}`, { force: true });
  for (let i = keep - 2; i >= 1; i--) {
    if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
  }
  if (fs.existsSync(file)) fs.renameSync(file, `${file}.1`);
}

/** Sync, size-rotating file log; IO errors are swallowed. */
export function createLog(file, { maxBytes = 1_048_576, keep = 3 } = {}) {
  function write(level, msg, err) {
    try {
      const detail = err ? `: ${err.stack ?? err}` : '';
      const line = `${new Date().toISOString()} ${level} ${msg}${detail}\n`;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      let size = 0;
      try { size = fs.statSync(file).size; } catch { /* no file yet */ }
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate(file, keep);
      fs.appendFileSync(file, line);
    } catch { /* logging must never throw */ }
  }
  return { info: (msg) => write('INFO', msg), error: (msg, err) => write('ERROR', msg, err) };
}
