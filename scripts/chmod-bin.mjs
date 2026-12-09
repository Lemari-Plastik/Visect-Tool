import { chmodSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const binPath = resolve(process.cwd(), 'dist', 'cli.js');
if (existsSync(binPath) && process.platform !== 'win32') {
  chmodSync(binPath, 0o755);
}
