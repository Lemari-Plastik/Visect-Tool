import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Logger } from './logger.js';

/**
 * Parse a standard .env file into a key-value record.
 * Supports comments (#), blank lines, export prefix, and single/double quotes.
 */
export function parseEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = cleaned.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = cleaned.slice(0, eqIndex).trim();
    let value = cleaned.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    result[key] = value;
  }

  return result;
}

export function loadEnvFile(envFilePath: string, baseDir: string): Record<string, string> {
  const resolved = resolve(baseDir, envFilePath);
  if (!existsSync(resolved)) {
    throw new Error(`Environment file not found: ${resolved}`);
  }
  const content = readFileSync(resolved, 'utf8');
  return parseEnvContent(content);
}

/**
 * Section 3.3: Warn (do not fail) if current Node version drifts from .nvmrc or package.json engines.node.
 */
export function checkNodeVersionHint(projectDir: string, logger?: Logger): string | null {
  const currentMajor = Number(process.versions.node.split('.')[0]);

  const nvmrcPath = join(projectDir, '.nvmrc');
  if (existsSync(nvmrcPath)) {
    const raw = readFileSync(nvmrcPath, 'utf8').trim();
    const match = raw.match(/^v?(\d+)/);
    if (match) {
      const expectedMajor = Number(match[1]);
      if (Number.isFinite(expectedMajor) && expectedMajor !== currentMajor) {
        const msg = `Node version drift detected: .nvmrc specifies "${raw}", but running Node ${process.version}.`;
        logger?.warn(msg);
        return msg;
      }
    }
  }

  const pkgPath = join(projectDir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { engines?: { node?: string } };
      const nodeEngine = pkg.engines?.node;
      if (nodeEngine) {
        const minMatch = nodeEngine.match(/>=\s*v?(\d+)/);
        if (minMatch) {
          const minMajor = Number(minMatch[1]);
          if (Number.isFinite(minMajor) && currentMajor < minMajor) {
            const msg = `Node version drift detected: package.json engines.node is "${nodeEngine}", but running Node ${process.version}.`;
            logger?.warn(msg);
            return msg;
          }
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  return null;
}

export function parseViewport(spec: string): { width: number; height: number } {
  const match = spec.trim().match(/^(\d+)x(\d+)$/i);
  if (!match) {
    throw new Error(`Invalid viewport "${spec}". Expected format: WIDTHxHEIGHT (e.g., 1280x720).`);
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 100 || height < 100 || width > 7680 || height > 4320) {
    throw new Error(`Viewport dimensions out of range: ${width}x${height}`);
  }
  return { width, height };
}

export function parseMockRouteFlag(spec: string): {
  pattern: string;
  body?: string;
  filePath?: string;
  status?: number;
} {
  const eqIndex = spec.indexOf('=');
  if (eqIndex <= 0) {
    throw new Error(
      `Invalid --mock-route "${spec}". Expected format: <urlPattern>=<filePath|jsonBody> or <urlPattern>=<status>:<filePath|jsonBody>.`,
    );
  }

  const pattern = spec.slice(0, eqIndex).trim();
  const rhs = spec.slice(eqIndex + 1).trim();

  let status: number | undefined;
  let target = rhs;

  const statusMatch = rhs.match(/^(\d{3}):(.*)$/s);
  if (statusMatch) {
    status = Number(statusMatch[1]);
    target = statusMatch[2] ?? '';
  }

  if (existsSync(target)) {
    return { pattern, filePath: resolve(target), status };
  }

  return { pattern, body: target, status };
}
